package com.hesio.api.ai;

import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * AI discussion extraction: reads a discussion, asks the configured OpenAI-compatible model for
 * an itemised list of actionable proposals, stores them as <em>pending review</em> suggestions,
 * notifies the project owner, and turns accepted proposals into regular items.
 *
 * Proposals never become items on their own — the project owner approves or rejects each one.
 */
@Service
public class AiExtractionService {
    private static final Logger log = LoggerFactory.getLogger(AiExtractionService.class);

    private static final String PROPOSAL_SELECT =
            "SELECT p.*, d.title AS discussion_title, i.code AS created_item_code, i.title AS created_item_title, "
                    + "ub.name AS decided_by_name FROM ai_proposals p "
                    + "LEFT JOIN discussions d ON d.id = p.discussion_id "
                    + "LEFT JOIN items i ON i.id = p.created_item_id "
                    + "LEFT JOIN users ub ON ub.id = p.decided_by";
    private static final String RUN_SELECT =
            "SELECT r.*, d.title AS discussion_title, u.name AS created_by_name FROM ai_runs r "
                    + "LEFT JOIN discussions d ON d.id = r.discussion_id "
                    + "LEFT JOIN users u ON u.id = r.created_by";

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final NotificationsService notifications;
    private final ItemsService items;
    private final ProjectAccessService access;
    private final AiSettingsService settingsService;
    private final AiWalletService wallet;
    private final AiClient client;

    public AiExtractionService(JdbcTemplate jdbc, AuditService audit, NotificationsService notifications,
                               ItemsService items, ProjectAccessService access, AiSettingsService settingsService,
                               AiWalletService wallet, AiClient client) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.notifications = notifications;
        this.items = items;
        this.access = access;
        this.settingsService = settingsService;
        this.wallet = wallet;
        this.client = client;
    }

    // -----------------------------------------------------------------------
    // Manual extraction (owner-triggered) & proposals / runs listing
    // -----------------------------------------------------------------------

    public Map<String, Object> extractManual(Map<String, Object> project, String discussionId, AuthUser actor, String ip) {
        String projectId = Json.str(project.get("id"));
        if (discussionId == null || discussionId.isBlank()) throw ApiException.badRequest("必须指定要分析的讨论（discussionId）");
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM discussions WHERE id = ? AND project_id = ?", discussionId, projectId);
        if (rows.isEmpty()) throw ApiException.notFound("讨论不存在");
        return runExtraction(project, rows.get(0), "manual", actor, ip, true);
    }

    public Map<String, Object> listProposals(String projectId, String status, String discussionId) {
        StringBuilder sql = new StringBuilder(PROPOSAL_SELECT + " WHERE p.project_id = ?");
        List<Object> args = new ArrayList<>();
        args.add(projectId);
        if (status != null && !status.isBlank() && !"all".equals(status)) {
            if (!List.of("pending", "approved", "rejected").contains(status)) {
                throw ApiException.badRequest("status 只能是 pending、approved、rejected 或 all");
            }
            sql.append(" AND p.status = ?");
            args.add(status);
        }
        if (discussionId != null && !discussionId.isBlank()) {
            sql.append(" AND p.discussion_id = ?");
            args.add(discussionId);
        }
        sql.append(" ORDER BY p.created_at DESC, p.id DESC LIMIT 200");
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), args.toArray());
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(proposalDto(row));

        LinkedHashMap<String, Object> counts = new LinkedHashMap<>();
        for (String s : List.of("pending", "approved", "rejected")) {
            Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM ai_proposals WHERE project_id = ? AND status = ?", Integer.class, projectId, s);
            counts.put(s, n == null ? 0 : n);
        }
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("total", out.size());
        m.put("items", out);
        m.put("pendingCount", counts.get("pending"));
        m.put("counts", counts);
        return m;
    }

    public Map<String, Object> listRuns(String projectId, Integer limit) {
        int lim = limit == null ? 30 : Math.max(1, Math.min(100, limit));
        List<Map<String, Object>> rows = jdbc.queryForList(
                RUN_SELECT + " WHERE r.project_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT ?", projectId, lim);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> row : rows) out.add(runDto(row));
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("total", out.size());
        m.put("items", out);
        return m;
    }

    // -----------------------------------------------------------------------
    // Review: approve (becomes an item) / reject
    // -----------------------------------------------------------------------

    @Transactional
    public Map<String, Object> approveProposal(String proposalId, AuthUser actor, Map<String, Object> body, String ip) {
        if (body == null) body = Map.of();
        Map<String, Object> p = requireProposalRow(proposalId);
        String projectId = Json.str(p.get("project_id"));
        ProjectAccess pa = access.requireWritableProjectAccess(projectId, actor, "owner");
        Map<String, Object> project = pa.project();

        if (!"pending".equals(Json.str(p.get("status")))) throw ApiException.conflict("该建议已处理，无法重复采纳");

        String title = firstNonBlank(trimToNull(body.get("title")), trimToNull(p.get("title")));
        if (title == null) throw ApiException.badRequest("事项标题不能为空");
        if (title.length() > 200) title = title.substring(0, 200);

        String description;
        if (body.containsKey("description")) description = trimToNull(body.get("description"));
        else description = trimToNull(p.get("description"));
        if (description == null) description = "";
        String dTitle = Json.str(p.get("discussion_title"));
        description = (description + "\n\n—— 由 AI 从讨论《" + (dTitle == null ? "未命名讨论" : dTitle) + "》提取，经项目负责人采纳后创建").trim();

        String type = normalizeType(trimToNull(body.get("type")));
        if (type == null) type = normalizeType(trimToNull(p.get("type")));
        if (type == null) type = "task";

        String ownerId = firstNonBlank(trimToNull(body.get("ownerId")), trimToNull(p.get("suggested_owner_id")));
        if (ownerId == null) throw ApiException.badRequest("请为事项指定负责人（ownerId）");

        String dueDate = body.containsKey("dueDate") ? trimToNull(body.get("dueDate")) : trimToNull(p.get("due_date"));
        if (dueDate != null && !dueDate.matches("\\d{4}-\\d{2}-\\d{2}")) throw ApiException.badRequest("截止日期格式应为 YYYY-MM-DD");
        if (dueDate != null) {
            try {
                LocalDate.parse(dueDate);
            } catch (Exception e) {
                throw ApiException.badRequest("截止日期不是有效日期：" + dueDate);
            }
        }

        Object accRaw = body.containsKey("acceptance") ? body.get("acceptance") : Json.readList(Json.str(p.get("acceptance_json")));
        List<Map<String, Object>> acceptance = normalizeAcceptance(accRaw);

        LinkedHashMap<String, Object> input = new LinkedHashMap<>();
        input.put("title", title);
        input.put("description", description);
        input.put("type", type);
        input.put("ownerId", ownerId);
        if (body.get("stageId") instanceof String sid && !sid.isBlank()) input.put("stageId", sid);
        if (body.get("reviewerId") instanceof String rid && !rid.isBlank()) input.put("reviewerId", rid);
        if (dueDate != null) input.put("dueDate", dueDate);
        input.put("acceptance", acceptance);
        input.put("tags", List.of("AI 提取"));

        Map<String, Object> item = items.createItem(actor, project, input, ip);
        String itemId = Json.str(item.get("id"));
        String code = Json.str(item.get("code"));
        String now = Ids.nowIso();
        int updated = jdbc.update(
                "UPDATE ai_proposals SET status = 'approved', created_item_id = ?, decided_by = ?, decided_at = ?, updated_at = ? "
                        + "WHERE id = ? AND status = 'pending'",
                itemId, actor.id, now, now, proposalId);
        if (updated == 0) throw ApiException.conflict("该建议已处理，无法重复采纳");

        LinkedHashMap<String, Object> before = new LinkedHashMap<>();
        before.put("status", "pending");
        LinkedHashMap<String, Object> after = new LinkedHashMap<>();
        after.put("status", "approved");
        after.put("itemId", itemId);
        after.put("itemCode", code);
        after.put("ownerId", Json.asMap(item.get("owner")).get("id"));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "approve", label("采纳 AI 建议 · " + title))
                        .target("ai_proposal", proposalId, label(title)).project(projectId).ip(ip),
                "采纳 AI 建议并创建事项 " + code, before, after, null);

        notifications.notifyItemAssigned(actor, item, null);

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("proposal", proposalDto(requireProposalRow(proposalId)));
        out.put("item", item);
        return out;
    }

    @Transactional
    public Map<String, Object> rejectProposal(String proposalId, AuthUser actor, Map<String, Object> body, String ip) {
        if (body == null) body = Map.of();
        Map<String, Object> p = requireProposalRow(proposalId);
        String projectId = Json.str(p.get("project_id"));
        access.requireWritableProjectAccess(projectId, actor, "owner");
        if (!"pending".equals(Json.str(p.get("status")))) throw ApiException.conflict("该建议已处理，无法重复驳回");

        String reason = trimToNull(body.get("reason"));
        if (reason == null) reason = trimToNull(body.get("note"));
        if (reason != null && reason.length() > 300) reason = reason.substring(0, 300);
        String now = Ids.nowIso();
        int updated = jdbc.update(
                "UPDATE ai_proposals SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ? "
                        + "WHERE id = ? AND status = 'pending'",
                actor.id, now, reason, now, proposalId);
        if (updated == 0) throw ApiException.conflict("该建议已处理，无法重复驳回");

        LinkedHashMap<String, Object> before = new LinkedHashMap<>();
        before.put("status", "pending");
        LinkedHashMap<String, Object> after = new LinkedHashMap<>();
        after.put("status", "rejected");
        after.put("reason", reason);
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "reject", label("驳回 AI 建议 · " + Json.str(p.get("title"))))
                        .target("ai_proposal", proposalId, label(Json.str(p.get("title")))).project(projectId).ip(ip),
                "驳回 AI 建议" + (reason == null ? "" : "：" + reason), before, after, null);

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("proposal", proposalDto(requireProposalRow(proposalId)));
        return out;
    }

    // -----------------------------------------------------------------------
    // Automatic extraction: called on every scheduler tick
    // -----------------------------------------------------------------------

    public void runDueAuto(Instant now) {
        List<Map<String, Object>> settingRows = jdbc.queryForList("SELECT * FROM ai_settings WHERE auto_enabled = 1");
        for (Map<String, Object> s : settingRows) {
            String projectId = Json.str(s.get("project_id"));
            int interval = Math.max(1, Json.integer(s.get("interval_minutes"), AiSettingsService.DEFAULT_INTERVAL_MINUTES));
            List<Map<String, Object>> pRows = jdbc.queryForList("SELECT * FROM projects WHERE id = ?", projectId);
            if (pRows.isEmpty()) continue;
            Map<String, Object> project = pRows.get(0);
            // FR-12：归档只读，自动提取也必须冻结（不调用模型、不消耗额度、不生成提案/通知）。
            if (ProjectAccessService.isArchived(project)) continue;
            if (ownerIdOf(project) == null) continue;
            int budget = 3;
            List<Map<String, Object>> discussions = jdbc.queryForList(
                    "SELECT d.*, COALESCE(st.last_analyzed_seq, 0) AS _last_seq, st.last_analyzed_at AS _last_at "
                            + "FROM discussions d LEFT JOIN ai_discussion_state st ON st.discussion_id = d.id "
                            + "WHERE d.project_id = ? ORDER BY d.updated_at ASC, d.id ASC", projectId);
            for (Map<String, Object> d : discussions) {
                if (budget <= 0) break;
                String did = Json.str(d.get("id"));
                int lastSeq = Json.integer(d.get("_last_seq"), 0);
                Integer maxSeq = jdbc.queryForObject(
                        "SELECT COALESCE(MAX(seq), 0) FROM messages WHERE discussion_id = ? AND kind = 'text'", Integer.class, did);
                if (maxSeq == null || maxSeq <= lastSeq) continue;
                String lastAt = Json.str(d.get("_last_at"));
                if (lastAt != null && !lastAt.isBlank()) {
                    try {
                        Instant last = Instant.parse(lastAt);
                        if (last.plus(interval, ChronoUnit.MINUTES).isAfter(now)) continue;
                    } catch (Exception ignored) {
                        // malformed timestamp: treat as due
                    }
                }
                budget--;
                try {
                    runExtraction(project, d, "schedule", null, null, false);
                } catch (Exception e) {
                    log.warn("scheduled AI extraction failed for discussion {}: {}", did, e.getMessage());
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Extraction core (shared by manual and scheduled triggers)
    // -----------------------------------------------------------------------

    private Map<String, Object> runExtraction(Map<String, Object> project, Map<String, Object> discussion, String trigger,
                                              AuthUser actor, String ip, boolean throwOnError) {
        String projectId = Json.str(project.get("id"));
        String discussionId = Json.str(discussion.get("id"));
        String dTitle = Json.str(discussion.get("title"));
        String ownerId = ownerIdOf(project);
        Map<String, Object> settings = settingsService.settingsRow(projectId);
        AiSettingsService.ResolvedProvider cfg = settingsService.resolveProvider(settings);
        String now = Ids.nowIso();
        Map<String, Object> state = stateRow(discussionId);
        int lastSeq = state == null ? 0 : Json.integer(state.get("last_analyzed_seq"), 0);

        List<Map<String, Object>> allMsgs = jdbc.queryForList(
                "SELECT m.seq, m.body, m.kind, m.created_at, m.author_id, u.name AS author_name FROM messages m "
                        + "LEFT JOIN users u ON u.id = m.author_id WHERE m.discussion_id = ? ORDER BY m.seq ASC", discussionId);
        int textCount = 0;
        int maxSeq = 0;
        for (Map<String, Object> m : allMsgs) {
            if ("text".equals(Json.str(m.get("kind")))) {
                textCount++;
                maxSeq = Math.max(maxSeq, Json.integer(m.get("seq"), 0));
            }
        }
        int messageCount = textCount;
        int from = Math.max(0, allMsgs.size() - 60);
        List<Map<String, Object>> window = allMsgs.subList(from, allMsgs.size());
        long t0 = System.currentTimeMillis();

        if (!AiSettingsService.isConfigured(cfg)) {
            return failRun(project, discussion, cfg, trigger, actor, 400, "ai_not_configured",
                    AiSettingsService.notConfiguredMessage(cfg), t0, messageCount, lastSeq, throwOnError);
        }
        final ResolvedProviderHolder holder = new ResolvedProviderHolder(cfg);
        if ("official".equals(cfg.provider()) && (ownerId == null || wallet.peekCredits(ownerId) <= 0)) {
            return failRun(project, discussion, cfg, trigger, actor, 402, "ai_quota_exhausted",
                    "官方 AI 额度已用完，请项目负责人开通专业版额度或改用自定义 API", t0, messageCount, lastSeq, throwOnError);
        }

        try {
            List<Map<String, Object>> members = jdbc.queryForList(
                    "SELECT u.id, u.username, u.name, u.short_name, u.avatar_color, pm.role FROM project_members pm "
                            + "JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? "
                            + "ORDER BY FIELD(pm.role, 'owner', 'member', 'viewer'), u.name ASC", projectId);
            List<Map<String, Object>> existingItems = jdbc.queryForList(
                    "SELECT code, title, status FROM items WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT 80", projectId);
            List<Map<String, Object>> pendingRows = jdbc.queryForList(
                    "SELECT title FROM ai_proposals WHERE project_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 60", projectId);
            List<Map<String, Object>> rejectedRows = jdbc.queryForList(
                    "SELECT title, decision_note FROM ai_proposals WHERE project_id = ? AND status = 'rejected' "
                            + "ORDER BY decided_at DESC LIMIT 20", projectId);

            String system = buildSystemPrompt();
            String user = buildUserPrompt(project, discussion, members, existingItems, pendingRows, rejectedRows, window, lastSeq);
            AiClient.ChatResult res;
            try {
                res = client.chat(cfg.baseUrl(), cfg.apiKey(), cfg.model(), system, user, 1800, 75);
            } catch (AiClient.AiCallException e) {
                return failRun(project, discussion, holder.cfg, trigger, actor, e.status, e.code, e.getMessage(),
                        t0, messageCount, lastSeq, throwOnError);
            }

            List<Draft> drafts;
            try {
                drafts = parseDrafts(res.content, members, pendingRows, existingItems);
            } catch (RuntimeException e) {
                return failRun(project, discussion, holder.cfg, trigger, actor, 502, "ai_invalid_output",
                        "AI 返回内容不是有效的建议 JSON：" + shortReason(e.getMessage()), t0, messageCount, lastSeq, throwOnError);
            }
            int latency = (int) Math.min(Integer.MAX_VALUE, System.currentTimeMillis() - t0);

            String runId = Ids.newId("air");
            String status = drafts.isEmpty() ? "empty" : "success";
            String createdAt = Ids.nowIso();
            jdbc.update("INSERT INTO ai_runs (id, project_id, discussion_id, trigger_type, provider, model, status, proposal_count, "
                            + "message_count, prompt_tokens, completion_tokens, credit_cost, latency_ms, error, created_by, created_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)",
                    runId, projectId, discussionId, trigger, holder.cfg.provider(), holder.cfg.model(), status, drafts.size(),
                    messageCount, res.promptTokens, res.completionTokens, latency, actor == null ? null : actor.id, createdAt);

            for (Draft d : drafts) {
                String pid = Ids.newId("aip");
                jdbc.update("INSERT INTO ai_proposals (id, project_id, discussion_id, run_id, title, description, type, acceptance_json, "
                                + "suggested_owner_name, suggested_owner_id, due_date, confidence, rationale, status, created_at, updated_at) "
                                + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
                        pid, projectId, discussionId, runId, d.title, d.description, d.type, Json.write(d.acceptance),
                        d.suggestedOwnerName, d.suggestedOwnerId, d.dueDate, d.confidence, d.rationale, createdAt, createdAt);
            }

            jdbc.update("INSERT INTO ai_discussion_state (discussion_id, last_analyzed_seq, last_analyzed_at, last_success_at, "
                            + "last_status, last_error, last_run_id) VALUES (?, ?, ?, ?, ?, NULL, ?) "
                            + "ON DUPLICATE KEY UPDATE last_analyzed_seq = GREATEST(last_analyzed_seq, VALUES(last_analyzed_seq)), "
                            + "last_analyzed_at = VALUES(last_analyzed_at), last_success_at = VALUES(last_success_at), "
                            + "last_status = VALUES(last_status), last_error = NULL, last_run_id = VALUES(last_run_id)",
                    discussionId, maxSeq, createdAt, createdAt, status, runId);
            jdbc.update("UPDATE ai_settings SET last_run_at = ?, last_run_status = ?, last_error = NULL WHERE project_id = ?",
                    createdAt, status, projectId);

            if ("official".equals(holder.cfg.provider())) {
                wallet.consumeCredit(ownerId, projectId, runId, "分析讨论《" + dTitle + "》");
                jdbc.update("UPDATE ai_runs SET credit_cost = 1 WHERE id = ?", runId);
            }

            // 待审核事项总要「发给负责人」：无论手动触发还是定时触发，负责人都收到站内通知。
            if (!drafts.isEmpty() && ownerId != null) {
                notifications.notify(new NotificationsService.NotifyInput(ownerId, "review",
                                "AI 提取了 " + drafts.size() + " 条待审核事项")
                        .detail("讨论《" + dTitle + "》已由 AI 分析，等待你确认是否转为正式事项。")
                        .linkTo("/ai?project=" + projectId + "&tab=review")
                        .projectId(projectId)
                        .dedupeWindowMs("schedule".equals(trigger) ? 0L : 60_000L));
            }

            LinkedHashMap<String, Object> detail = new LinkedHashMap<>();
            detail.put("message", "AI 分析讨论《" + dTitle + "》生成 " + drafts.size() + " 条待审核建议");
            detail.put("runId", runId);
            detail.put("proposalCount", drafts.size());
            detail.put("provider", holder.cfg.provider());
            detail.put("model", holder.cfg.model());
            detail.put("trigger", trigger);
            audit.record(AuditEntry.of(actor == null ? null : actor.id, actor == null ? "AI 助手" : actor.name, "create",
                            label("AI 分析 · " + dTitle))
                    .target("ai_run", runId, label("AI 分析 · " + dTitle)).project(projectId).ip(ip).detail(Json.write(detail)));

            List<Map<String, Object>> proposalDtos = new ArrayList<>();
            if (!drafts.isEmpty()) {
                List<Map<String, Object>> created = jdbc.queryForList(PROPOSAL_SELECT + " WHERE p.run_id = ? ORDER BY p.created_at ASC, p.id ASC", runId);
                for (Map<String, Object> row : created) proposalDtos.add(proposalDto(row));
            }
            LinkedHashMap<String, Object> out = new LinkedHashMap<>();
            out.put("run", runDto(runRow(runId)));
            out.put("proposals", proposalDtos);
            return out;
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            log.warn("AI extraction error", e);
            return failRun(project, discussion, settingsService.resolveProvider(settings), trigger, actor, 502, "ai_upstream_error",
                    "AI 分析出现内部错误：" + shortReason(e.getMessage()), t0, messageCount, lastSeq, throwOnError);
        }
    }

    private record ResolvedProviderHolder(AiSettingsService.ResolvedProvider cfg) {}

    private static String shortReason(String s) {
        if (s == null) return "未知错误";
        return s.length() > 200 ? s.substring(0, 200) : s;
    }

    private Map<String, Object> failRun(Map<String, Object> project, Map<String, Object> discussion,
                                        AiSettingsService.ResolvedProvider cfg, String trigger, AuthUser actor,
                                        int httpStatus, String code, String message, long t0, int messageCount,
                                        int lastSeq, boolean throwOnError) {
        String projectId = Json.str(project.get("id"));
        String discussionId = Json.str(discussion.get("id"));
        String dTitle = Json.str(discussion.get("title"));
        String now = Ids.nowIso();
        String runId = Ids.newId("air");
        String provider = cfg == null || cfg.provider() == null ? "official" : cfg.provider();
        String model = cfg == null ? null : cfg.model();
        int latency = (int) Math.min(Integer.MAX_VALUE, System.currentTimeMillis() - t0);
        String err = message == null ? "AI 分析失败" : message;
        String stored = err.length() > 900 ? err.substring(0, 900) : err;

        jdbc.update("INSERT INTO ai_runs (id, project_id, discussion_id, trigger_type, provider, model, status, proposal_count, "
                        + "message_count, prompt_tokens, completion_tokens, credit_cost, latency_ms, error, created_by, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, 'failed', 0, ?, 0, 0, 0, ?, ?, ?, ?)",
                runId, projectId, discussionId, trigger, provider, model, messageCount, latency, stored,
                actor == null ? null : actor.id, now);
        jdbc.update("INSERT INTO ai_discussion_state (discussion_id, last_analyzed_seq, last_analyzed_at, last_success_at, "
                        + "last_status, last_error, last_run_id) VALUES (?, ?, ?, NULL, 'failed', ?, ?) "
                        + "ON DUPLICATE KEY UPDATE last_analyzed_at = VALUES(last_analyzed_at), last_status = 'failed', "
                        + "last_error = VALUES(last_error), last_run_id = VALUES(last_run_id)",
                discussionId, lastSeq, now, stored, runId);
        jdbc.update("UPDATE ai_settings SET last_run_at = ?, last_run_status = 'failed', last_error = ? WHERE project_id = ?",
                now, stored, projectId);
        log.info("AI extraction failed ({}): {} — discussion {} ({})", code, stored, discussionId, dTitle);
        if (throwOnError) {
            throw new ApiException(httpStatus, code, err, Map.of("runId", runId));
        }
        return null;
    }

    // -----------------------------------------------------------------------
    // Prompt building
    // -----------------------------------------------------------------------

    private static String buildSystemPrompt() {
        return "你是 Hesio 团队协作平台的「AI 讨论提取助手」。你的任务：阅读一段项目讨论，找出其中已经形成共识、"
                + "可以直接落地为事项的工作，整理成待项目负责人审核的建议。\n\n"
                + "规则：\n"
                + "1. 只提取明确、可执行、尚未创建为事项的工作；不要臆造讨论中不存在的信息。\n"
                + "2. 每条建议包含字段：\n"
                + "   - title：动词开头的短标题，不超过 50 字；\n"
                + "   - description：2–4 句话，说明要做什么、为什么；\n"
                + "   - type：task（任务）、milestone（里程碑）、decision（决策）、issue（问题）四者之一；\n"
                + "   - acceptance：1–3 条可验证的验收标准（字符串数组）；\n"
                + "   - suggestedOwner：只能从下方项目成员中选择姓名或用户名，无法判断时填空字符串；\n"
                + "   - dueDate：仅当讨论中明确出现日期时填 YYYY-MM-DD，否则空字符串；\n"
                + "   - confidence：0–100 的整数，表示你对这条建议的把握程度；\n"
                + "   - rationale：一句话说明依据，可以引用讨论中的说话人。\n"
                + "3. 纯寒暄、没有结论的提问、重复内容、已经出现在「已有事项」或「已有待审核建议」中的工作都不要提取；"
                + "被负责人驳回过的建议不要原样重复提出。\n"
                + "4. 最多 5 条；如果没有可落地的工作，返回 {\"proposals\": []}。\n"
                + "5. 只输出一个 JSON 对象，不要 Markdown 代码块、不要任何额外解释。格式示例：\n"
                + "{\"proposals\":[{\"title\":\"补充压测报告\",\"description\":\"……\",\"type\":\"task\",\"acceptance\":[\"……\"],"
                + "\"suggestedOwner\":\"陈晓豪\",\"dueDate\":\"\",\"confidence\":85,\"rationale\":\"……\"}]}";
    }

    private String buildUserPrompt(Map<String, Object> project, Map<String, Object> discussion,
                                   List<Map<String, Object>> members, List<Map<String, Object>> existingItems,
                                   List<Map<String, Object>> pendingRows, List<Map<String, Object>> rejectedRows,
                                   List<Map<String, Object>> window, int lastSeq) {
        StringBuilder sb = new StringBuilder();
        sb.append("## 项目\n- 名称：").append(nvl(project.get("name"))).append("\n- 目标：").append(nvl(project.get("goal"))).append("\n\n");
        sb.append("## 项目成员（suggestedOwner 只能填这里的姓名或用户名，判断不了就留空）\n");
        if (members.isEmpty()) sb.append("（暂无成员）\n");
        for (Map<String, Object> m : members) {
            sb.append("- ").append(nvl(m.get("name"))).append("（用户名 ").append(nvl(m.get("username")))
                    .append("，短名 ").append(nvl(m.get("short_name"))).append("，角色 ").append(roleLabel(Json.str(m.get("role")))).append("）\n");
        }
        sb.append("\n## 已有事项（不要重复提出）\n");
        if (existingItems.isEmpty()) sb.append("（无）\n");
        for (Map<String, Object> it : existingItems) {
            sb.append("- [").append(nvl(it.get("code"))).append("] ").append(nvl(it.get("title")))
                    .append("（").append(statusLabel(Json.str(it.get("status")))).append("）\n");
        }
        sb.append("\n## 已有待审核的 AI 建议（不要重复提出）\n");
        if (pendingRows.isEmpty()) sb.append("（无）\n");
        for (Map<String, Object> it : pendingRows) sb.append("- ").append(nvl(it.get("title"))).append("\n");
        if (!rejectedRows.isEmpty()) {
            sb.append("\n## 负责人已驳回的旧建议（不要原样重复）\n");
            for (Map<String, Object> it : rejectedRows) {
                sb.append("- ").append(nvl(it.get("title")));
                String note = Json.str(it.get("decision_note"));
                if (note != null && !note.isBlank()) sb.append("（原因：").append(note).append("）");
                sb.append("\n");
            }
        }
        sb.append("\n## 讨论\n- 标题：").append(nvl(discussion.get("title"))).append("\n");
        sb.append("- 状态：").append("closed".equals(Json.str(discussion.get("status"))) ? "已关闭" : "进行中").append("\n");
        if (lastSeq > 0) {
            sb.append("- 上次已分析到发言 #").append(lastSeq).append("；本次请重点查看其后的新发言，同时结合上下文，避免重复已有内容。\n");
        }
        sb.append("\n### 发言记录（按时间顺序）\n");
        if (window.isEmpty()) sb.append("（暂无发言）\n");
        for (Map<String, Object> m : window) {
            String who = "system".equals(Json.str(m.get("kind"))) ? "系统"
                    : (m.get("author_name") == null ? "未知成员" : String.valueOf(m.get("author_name")));
            String body = nvl(m.get("body")).replaceAll("\\s+", " ").trim();
            if (body.length() > 900) body = body.substring(0, 900) + "…";
            sb.append("#").append(m.get("seq")).append(" ").append(who).append("：").append(body).append("\n");
        }
        sb.append("\n请按系统要求只输出 JSON 对象：{\"proposals\": [...]}。若没有可落地的事项，返回 {\"proposals\": []}。\n");
        return sb.toString();
    }

    private static String roleLabel(String role) {
        if ("owner".equals(role)) return "负责人";
        if ("viewer".equals(role)) return "查看者";
        return "成员";
    }

    private static String statusLabel(String s) {
        if (s == null) return "待办";
        return switch (s) {
            case "draft" -> "草稿";
            case "todo" -> "待办";
            case "doing" -> "处理中";
            case "review" -> "待验收";
            case "done" -> "已完成";
            case "cancelled" -> "已取消";
            default -> s;
        };
    }

    private static String nvl(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    // -----------------------------------------------------------------------
    // Parsing the model output into safe drafts
    // -----------------------------------------------------------------------

    private static class Draft {
        String title;
        String description = "";
        String type = "task";
        List<String> acceptance = new ArrayList<>();
        String suggestedOwnerName;
        String suggestedOwnerId;
        String dueDate;
        int confidence = 60;
        String rationale = "";
    }

    private List<Draft> parseDrafts(String content, List<Map<String, Object>> members,
                                    List<Map<String, Object>> pendingRows, List<Map<String, Object>> existingItems) {
        String text = content == null ? "" : content.trim();
        if (text.startsWith("```")) {
            int nl = text.indexOf('\n');
            if (nl >= 0) text = text.substring(nl + 1);
            int fence = text.lastIndexOf("```");
            if (fence >= 0) text = text.substring(0, fence);
        }
        text = text.trim();
        Object parsed;
        try {
            parsed = Json.M.readValue(text, Object.class);
        } catch (Exception e) {
            int s = text.indexOf('{');
            int e2 = text.lastIndexOf('}');
            if (s >= 0 && e2 > s) {
                try {
                    parsed = Json.M.readValue(text.substring(s, e2 + 1), Object.class);
                } catch (Exception e3) {
                    throw new IllegalArgumentException("返回内容不是合法 JSON");
                }
            } else {
                throw new IllegalArgumentException("返回内容不是合法 JSON");
            }
        }
        List<?> rawList;
        if (parsed instanceof Map<?, ?> m) {
            Object p = m.get("proposals");
            if (!(p instanceof List<?> l)) throw new IllegalArgumentException("JSON 顶层应为 {\"proposals\": [...]}");
            rawList = l;
        } else if (parsed instanceof List<?> l) {
            rawList = l;
        } else {
            throw new IllegalArgumentException("JSON 顶层应为 {\"proposals\": [...]}");
        }

        Set<String> pendingTitles = new HashSet<>();
        for (Map<String, Object> r : pendingRows) pendingTitles.add(normTitle(nvl(r.get("title"))));
        Set<String> itemTitles = new HashSet<>();
        for (Map<String, Object> r : existingItems) itemTitles.add(normTitle(nvl(r.get("title"))));

        List<Draft> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Object o : rawList) {
            if (out.size() >= 8) break;
            if (!(o instanceof Map<?, ?>)) continue;
            Map<String, Object> pm = Json.asMap(o);
            String title = textOf(pm.get("title")).replaceAll("\\s+", " ").trim();
            if (title.isEmpty()) continue;
            if (title.length() > 200) title = title.substring(0, 200);
            String key = normTitle(title);
            if (seen.contains(key) || pendingTitles.contains(key) || itemTitles.contains(key)) continue;
            seen.add(key);

            Draft d = new Draft();
            d.title = title;
            String desc = textOf(pm.get("description")).trim();
            d.description = desc.length() > 1500 ? desc.substring(0, 1500) : desc;
            String type = textOf(pm.get("type")).trim().toLowerCase(Locale.ROOT);
            d.type = normalizeType(type) == null ? "task" : normalizeType(type);

            Object accRaw = pm.get("acceptance");
            if (accRaw instanceof List<?> al) {
                for (Object a : al) {
                    String s = a instanceof Map<?, ?> mm ? textOf(Json.asMap(mm).get("text")) : textOf(a);
                    s = s.trim();
                    if (s.isEmpty()) continue;
                    if (s.length() > 200) s = s.substring(0, 200);
                    d.acceptance.add(s);
                    if (d.acceptance.size() >= 6) break;
                }
            }
            String ownerName = textOf(pm.get("suggestedOwner")).trim();
            if (ownerName.isEmpty()) ownerName = textOf(pm.get("suggested_owner")).trim();
            if (!ownerName.isEmpty()) {
                d.suggestedOwnerName = ownerName.length() > 100 ? ownerName.substring(0, 100) : ownerName;
                d.suggestedOwnerId = resolveMember(members, ownerName);
            }
            d.dueDate = normalizeDate(textOf(pm.get("dueDate")));
            int confidence = 60;
            try {
                confidence = (int) Math.round(Double.parseDouble(textOf(pm.get("confidence")).trim()));
            } catch (Exception ignored) {
                // keep the default
            }
            d.confidence = Math.max(0, Math.min(100, confidence));
            String rationale = textOf(pm.get("rationale")).trim();
            d.rationale = rationale.length() > 500 ? rationale.substring(0, 500) : rationale;
            out.add(d);
        }
        return out;
    }

    private static String textOf(Object o) {
        if (o == null) return "";
        if (o instanceof String s) return s;
        if (o instanceof Number || o instanceof Boolean) return String.valueOf(o);
        if (o instanceof Map<?, ?> m) {
            Object t = m.get("name");
            if (t == null) t = m.get("text");
            return t == null ? "" : String.valueOf(t);
        }
        return String.valueOf(o);
    }

    private static String normTitle(String title) {
        return title == null ? "" : title.replaceAll("\\s+", " ").trim().toLowerCase(Locale.ROOT);
    }

    private static String resolveMember(List<Map<String, Object>> members, String ownerName) {
        if (ownerName == null || ownerName.isBlank()) return null;
        String q = ownerName.trim();
        // 1) 精确匹配：姓名 / 用户名 / 简称（忽略大小写）
        for (Map<String, Object> m : members) {
            for (String key : List.of("name", "short_name", "username")) {
                String v = nvl(m.get(key)).trim();
                if (v.length() >= 2 && v.equalsIgnoreCase(q)) return Json.str(m.get("id"));
            }
        }
        // 2) 模型给出的称谓包含成员姓名或用户名（如「负责人 陈晓豪」）；单字简称不参与包含匹配，避免误归属。
        for (Map<String, Object> m : members) {
            for (String key : List.of("name", "username")) {
                String v = nvl(m.get(key)).trim();
                if (v.length() >= 2 && q.length() > v.length() && q.contains(v)) return Json.str(m.get("id"));
            }
        }
        // 3) 反向：模型给出的简称是成员姓名的一部分（至少 2 个字）
        if (q.length() >= 2) {
            for (Map<String, Object> m : members) {
                String name = nvl(m.get("name")).trim();
                if (name.length() > q.length() && name.contains(q)) return Json.str(m.get("id"));
            }
        }
        return null;
    }

    private static String normalizeDate(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.length() >= 10) s = s.substring(0, 10);
        if (!s.matches("\\d{4}-\\d{2}-\\d{2}")) return null;
        try {
            LocalDate.parse(s);
            return s;
        } catch (Exception e) {
            return null;
        }
    }

    private static String normalizeType(String t) {
        if (t == null) return null;
        String s = t.trim().toLowerCase(Locale.ROOT);
        return (s.equals("task") || s.equals("milestone") || s.equals("decision") || s.equals("issue")) ? s : null;
    }

    private static List<Map<String, Object>> normalizeAcceptance(Object raw) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (raw instanceof List<?> list) {
            for (Object o : list) {
                String text;
                if (o instanceof Map<?, ?> mm) text = textOf(Json.asMap(mm).get("text"));
                else text = textOf(o);
                text = text.trim();
                if (text.isEmpty()) continue;
                if (text.length() > 300) text = text.substring(0, 300);
                LinkedHashMap<String, Object> e = new LinkedHashMap<>();
                e.put("text", text);
                e.put("done", false);
                out.add(e);
                if (out.size() >= 8) break;
            }
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // Small DTO helpers
    // -----------------------------------------------------------------------

    private Map<String, Object> stateRow(String discussionId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM ai_discussion_state WHERE discussion_id = ?", discussionId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private String ownerIdOf(Map<String, Object> project) {
        String ownerId = Json.str(project.get("owner_id"));
        if (ownerId != null && !ownerId.isBlank()) return ownerId;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT user_id FROM project_members WHERE project_id = ? AND role = 'owner' LIMIT 1", Json.str(project.get("id")));
        return rows.isEmpty() ? null : Json.str(rows.get(0).get("user_id"));
    }

    private Map<String, Object> requireProposalRow(String proposalId) {
        List<Map<String, Object>> rows = jdbc.queryForList(PROPOSAL_SELECT + " WHERE p.id = ?", proposalId);
        if (rows.isEmpty()) throw ApiException.notFound("AI 建议不存在");
        return rows.get(0);
    }

    private Map<String, Object> runRow(String runId) {
        List<Map<String, Object>> rows = jdbc.queryForList(RUN_SELECT + " WHERE r.id = ?", runId);
        if (rows.isEmpty()) throw new IllegalStateException("AI run disappeared: " + runId);
        return rows.get(0);
    }

    private Map<String, Object> userRef(String userId) {
        if (userId == null || userId.isBlank()) return null;
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT id, name, short_name FROM users WHERE id = ?", userId);
        if (rows.isEmpty()) return null;
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", rows.get(0).get("id"));
        m.put("name", rows.get(0).get("name"));
        m.put("shortName", rows.get(0).get("short_name"));
        return m;
    }

    public Map<String, Object> proposalDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("projectId", row.get("project_id"));
        m.put("discussionId", row.get("discussion_id"));
        m.put("discussionTitle", row.get("discussion_title"));
        m.put("runId", row.get("run_id"));
        m.put("title", row.get("title"));
        m.put("description", row.get("description"));
        m.put("type", row.get("type"));
        List<String> acc = new ArrayList<>();
        for (Object o : Json.readList(Json.str(row.get("acceptance_json")))) acc.add(String.valueOf(o));
        m.put("acceptance", acc);
        m.put("suggestedOwnerName", row.get("suggested_owner_name"));
        m.put("suggestedOwnerId", row.get("suggested_owner_id"));
        m.put("suggestedOwner", userRef(Json.str(row.get("suggested_owner_id"))));
        m.put("dueDate", row.get("due_date"));
        m.put("confidence", Json.integer(row.get("confidence"), 60));
        m.put("rationale", row.get("rationale"));
        m.put("status", row.get("status"));
        m.put("createdItemId", row.get("created_item_id"));
        m.put("createdItemCode", row.get("created_item_code"));
        m.put("createdItemTitle", row.get("created_item_title"));
        m.put("decidedBy", row.get("decided_by"));
        m.put("decidedByName", row.get("decided_by_name"));
        m.put("decidedAt", row.get("decided_at"));
        m.put("decisionNote", row.get("decision_note"));
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    public Map<String, Object> runDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("projectId", row.get("project_id"));
        m.put("discussionId", row.get("discussion_id"));
        m.put("discussionTitle", row.get("discussion_title"));
        m.put("trigger", row.get("trigger_type"));
        m.put("provider", row.get("provider"));
        m.put("model", row.get("model"));
        m.put("status", row.get("status"));
        m.put("proposalCount", Json.integer(row.get("proposal_count"), 0));
        m.put("messageCount", Json.integer(row.get("message_count"), 0));
        m.put("promptTokens", Json.integer(row.get("prompt_tokens"), 0));
        m.put("completionTokens", Json.integer(row.get("completion_tokens"), 0));
        m.put("creditCost", Json.integer(row.get("credit_cost"), 0));
        m.put("latencyMs", Json.integer(row.get("latency_ms"), 0));
        m.put("error", row.get("error"));
        m.put("createdBy", row.get("created_by"));
        m.put("createdByName", row.get("created_by_name"));
        m.put("createdAt", row.get("created_at"));
        return m;
    }

    private static String trimToNull(Object v) {
        if (v == null) return null;
        String s = String.valueOf(v).trim();
        return s.isEmpty() ? null : s;
    }

    private static String firstNonBlank(String a, String b) {
        return a != null && !a.isBlank() ? a : (b != null && !b.isBlank() ? b : null);
    }

    private static String label(String s) {
        if (s == null) return "";
        return s.length() > 480 ? s.substring(0, 480) : s;
    }
}
