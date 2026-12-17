package com.hesio.api.contributions;

import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * 贡献事实汇总：旧版「成员确认/提出异议」服务（modules/contributions/service.ts 的端口）已扩展为 FR-10 证据全流程：
 * 提交证据、按项目客观事实生成草稿、补充、更正与负责人处理异议，全部过程写入 contribution_rows.meta_json 历史。
 */
@Service
public class ContributionsService {
    private static final String CONTRIBUTION_SELECT =
            "SELECT c.id, c.project_id, c.member_id, c.member_name, c.items_json, c.types_json,"
                    + " c.evidence_json, c.meta_json, c.status, c.note, c.sort_order, c.created_at, c.updated_at,"
                    + " u.name AS u_name, u.short_name AS u_short"
                    + " FROM contribution_rows c"
                    + " LEFT JOIN users u ON u.id = c.member_id";

    /** 规范贡献类型：键（API 入参）→ 中文标签（types_json 存储与展示）。顺序固定。 */
    public static final Map<String, String> KIND_LABELS;
    static {
        LinkedHashMap<String, String> m = new LinkedHashMap<>();
        m.put("delivery", "交付");
        m.put("assistance", "协助");
        m.put("decision", "决策");
        m.put("review", "复核");
        KIND_LABELS = java.util.Collections.unmodifiableMap(m);
    }

    /** 历史种子数据里的自由文本类型标签到规范类型的保守映射，仅用于 kinds 派生，不改写旧 types。 */
    private static final Map<String, String> LEGACY_KIND_BY_LABEL;
    static {
        LinkedHashMap<String, String> m = new LinkedHashMap<>();
        m.put("实现与联调", "delivery");
        m.put("开发实现", "delivery");
        m.put("复现与验证", "review");
        m.put("评审", "review");
        m.put("决策结论", "decision");
        m.put("方案与评审", "assistance");
        m.put("交互稿", "assistance");
        LEGACY_KIND_BY_LABEL = java.util.Collections.unmodifiableMap(m);
    }

    private final JdbcTemplate jdbc;
    private final NotificationsService notifications;
    private final AuditService audit;

    public ContributionsService(JdbcTemplate jdbc, NotificationsService notifications, AuditService audit) {
        this.jdbc = jdbc;
        this.notifications = notifications;
        this.audit = audit;
    }

    // ------------------------------------------------------------------ reads / DTO

    public Map<String, Object> toContributionDto(Map<String, Object> row) {
        if (row == null) return null;
        Object memberId = row.get("member_id");
        Object userName = row.get("u_name");
        Map<String, Object> member = null;
        if (truthy(memberId) && truthy(userName)) {
            Map<String, Object> user = new LinkedHashMap<>();
            user.put("id", memberId);
            user.put("name", userName);
            user.put("short_name", row.get("u_short") != null ? row.get("u_short") : userName);
            member = Serializers.toUserRef(user);
        }
        Map<String, Object> meta = metaOf(row);
        List<Object> types = Json.readList(text(row.get("types_json")));

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("projectId", row.get("project_id"));
        m.put("member", member);
        m.put("title", textOrNull(meta.get("title")));
        m.put("summary", textOrNull(meta.get("summary")));
        m.put("source", sourceOf(row, meta));
        m.put("revision", revisionOf(meta));
        m.put("submittedBy", meta.get("submittedBy"));
        m.put("submittedAt", meta.get("submittedAt"));
        m.put("items", contributionItems(row));
        m.put("types", types);
        m.put("kinds", deriveKinds(types));
        m.put("evidence", Json.readList(text(row.get("evidence_json"))));
        m.put("history", historyOf(meta));
        m.put("status", row.get("status"));
        m.put("note", row.get("note"));
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    /**
     * 关联事项在贡献行里以快照 items_json 保存；读取 DTO 时补充实时的可读事项编号，
     * 兼容历史贡献（旧数据只有 itemId），也避免标题被更正后编号与标题不同步。
     */
    private List<Map<String, Object>> contributionItems(Map<String, Object> row) {
        List<Object> stored = Json.readList(text(row.get("items_json")));
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object raw : stored) {
            if (!(raw instanceof Map<?, ?> source)) continue;
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : source.entrySet()) {
                if (entry.getKey() != null) copy.put(String.valueOf(entry.getKey()), entry.getValue());
            }
            Object itemId = copy.get("itemId");
            if (itemId != null) {
                List<String> codes = jdbc.queryForList(
                        "SELECT code FROM items WHERE id = ?", String.class, String.valueOf(itemId));
                if (!codes.isEmpty() && codes.get(0) != null) copy.put("code", codes.get(0));
            }
            out.add(copy);
        }
        return out;
    }

    public List<Map<String, Object>> listContributions(String projectId, String memberId, String status) {
        StringBuilder sql = new StringBuilder(CONTRIBUTION_SELECT).append(" WHERE c.project_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(projectId);
        if (truthy(memberId)) {
            sql.append(" AND c.member_id = ?");
            params.add(memberId);
        }
        if (truthy(status)) {
            sql.append(" AND c.status = ?");
            params.add(status);
        }
        sql.append(" ORDER BY c.sort_order ASC, c.member_name ASC, c.created_at ASC");
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), params.toArray());
        return rows.stream().map(this::toContributionDto).toList();
    }

    public Map<String, Object> getContributionRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(CONTRIBUTION_SELECT + " WHERE c.id = ?", id);
        if (rows.isEmpty()) throw ApiException.notFound("贡献记录不存在");
        return rows.get(0);
    }

    public Map<String, Object> getContributionContext(Map<String, Object> row) {
        return projectInfo(String.valueOf(row.get("project_id")));
    }

    private Map<String, Object> projectInfo(String projectId) {
        List<Map<String, Object>> projects = jdbc.queryForList(
                "SELECT name, owner_id FROM projects WHERE id = ?", projectId);
        if (projects.isEmpty()) throw ApiException.notFound("项目不存在");
        Map<String, Object> p = projects.get(0);
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("projectId", projectId);
        context.put("projectName", p.get("name"));
        context.put("ownerId", p.get("owner_id"));
        return context;
    }

    // ------------------------------------------------------------------ legacy confirm / dispute

    private void assertCanDecide(Map<String, Object> row, AuthUser actor, String role) {
        if ("owner".equals(role)) return;
        if ("viewer".equals(role)) throw ApiException.forbidden("查看者无权确认贡献");
        if (!Objects.equals(row.get("member_id"), actor.id)) {
            throw ApiException.forbidden("只能确认或异议自己的贡献记录");
        }
    }

    @Transactional
    public Map<String, Object> confirmContribution(AuthUser actor, Map<String, Object> row, String role, String note) {
        assertCanDecide(row, actor, role);
        if ("disputed".equals(row.get("status"))) {
            throw ApiException.conflict("贡献记录存在待处理的异议，请由项目负责人先处理异议");
        }
        return applyDecision(actor, row, "confirmed", note);
    }

    @Transactional
    public Map<String, Object> disputeContribution(AuthUser actor, Map<String, Object> row, String role, String note) {
        assertCanDecide(row, actor, role);
        String trimmed = note == null ? "" : note.trim();
        if (trimmed.isEmpty()) throw ApiException.badRequest("提出异议时必须填写理由");

        Map<String, Object> dto = applyDecision(actor, row, "disputed", trimmed);
        Map<String, Object> context = getContributionContext(row);
        Object ownerId = context.get("ownerId");
        if (truthy(ownerId) && !String.valueOf(ownerId).equals(actor.id)) {
            notifyUser(String.valueOf(ownerId), "system", "贡献异议：" + row.get("member_name"),
                    actor.name + " 对「" + context.get("projectName") + "」的贡献记录提出异议：" + trimmed,
                    "/contribution?project=" + encodeURIComponent(String.valueOf(row.get("project_id"))),
                    str(row.get("project_id")));
        }
        // 负责人（或他人）对成员的贡献提出异议时，同步通知贡献成员本人，便于其补充佐证或更正说明。
        Object memberId = row.get("member_id");
        if (truthy(memberId) && !String.valueOf(memberId).equals(actor.id)) {
            notifyUser(String.valueOf(memberId), "system", "贡献异议：" + row.get("member_name"),
                    actor.name + " 对「" + context.get("projectName") + "」的贡献记录提出异议：" + trimmed,
                    "/contribution?project=" + encodeURIComponent(String.valueOf(row.get("project_id"))),
                    str(row.get("project_id")));
        }
        return dto;
    }

    /**
     * 旧确认/异议的状态迁移：幂等（同状态同备注不产生新版本）；产生变化时追加一条确认过程历史并写入审计。
     */
    private Map<String, Object> applyDecision(AuthUser actor, Map<String, Object> row, String status, String note) {
        if (status.equals(row.get("status")) && (note == null || note.equals(row.get("note")))) {
            return toContributionDto(row);
        }
        String id = String.valueOf(row.get("id"));
        String now = Ids.nowIso();
        LinkedHashMap<String, Object> meta = editableMeta(row);
        String type = "confirmed".equals(status) ? "confirm" : "dispute";
        Map<String, Object> event = event(type, actorRef(actor), now, note == null || note.isEmpty() ? null : note);
        appendEvent(meta, event);

        jdbc.update("UPDATE contribution_rows SET status = ?, note = ?, meta_json = ?, updated_at = ? WHERE id = ?",
                status, note, Json.write(meta), now, id);

        boolean confirmed = "confirmed".equals(status);
        String label = row.get("member_name") + " 的贡献记录";
        String detail;
        if (confirmed) {
            detail = "确认贡献" + ((note != null && !note.isEmpty()) ? "：" + note : "");
        } else {
            detail = "异议贡献：" + (note == null ? "" : note);
        }
        AuditEntry entry = AuditEntry.of(actor.id, actor.name, confirmed ? "accept" : "reject", label)
                .target("contribution", id, label)
                .project(row.get("project_id") == null ? null : String.valueOf(row.get("project_id")))
                .detail(detail);
        audit.record(entry);

        Map<String, Object> updated = getContributionRow(id);
        if (!status.equals(updated.get("status"))) {
            throw ApiException.conflict("贡献状态更新失败，请重试");
        }
        return toContributionDto(updated);
    }

    // ------------------------------------------------------------------ FR-10: create evidence manually

    @Transactional
    public Map<String, Object> createContribution(AuthUser actor, String role, Map<String, Object> body) {
        if (actor.isAgent()) throw ApiException.forbidden("AI 协作成员不能提交贡献证据");
        String projectId = str(body.get("projectId"));
        Map<String, Object> context = projectInfo(projectId);
        List<Map<String, Object>> issues = new ArrayList<>();

        String title = validateText(issues, body, "title", true, 2, 120, "证据标题必须为 2–120 个字符", "证据标题不能超过 120 个字符");
        String summary = validateText(issues, body, "summary", false, 0, 1000, null, "证据摘要不能超过 1000 个字符");
        List<String> kinds = validateKinds(issues, body.get("kinds"), body.containsKey("kinds"));
        List<Map<String, Object>> items = validateItems(issues, projectId, body.get("itemIds"), body.containsKey("itemIds"));
        List<Map<String, Object>> evidence = validateEvidence(issues, body.get("evidence"), body.containsKey("evidence"));
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        // 目标贡献成员：缺省本人；替他人提交仅负责人可做，且只能针对本项目的人类成员。
        String requestedMember = optionalString(body.get("memberId"));
        String memberId = requestedMember == null ? actor.id : requestedMember;
        if (!"owner".equals(role) && !memberId.equals(actor.id)) {
            throw ApiException.forbidden("只有项目负责人可以为其他成员提交贡献记录");
        }
        Map<String, Object> target = requireContributor(projectId, memberId, "memberId");
        String memberName = str(target.get("name"));

        String now = Ids.nowIso();
        String id = Ids.newId("ctr");
        LinkedHashMap<String, Object> meta = new LinkedHashMap<>();
        meta.put("version", 1);
        meta.put("source", "manual");
        meta.put("title", title);
        meta.put("summary", summary);
        meta.put("submittedBy", actorRef(actor));
        meta.put("submittedAt", now);
        meta.put("revision", 1);
        List<Object> history = new ArrayList<>();
        history.add(event("submit", actorRef(actor), now, null));
        meta.put("history", history);

        List<Object> typeLabels = kindLabels(kinds);
        insertContribution(id, projectId, memberId, memberName, items, typeLabels, evidence, meta, now);

        String label = memberName + " 的贡献记录";
        audit.record(AuditEntry.of(actor.id, actor.name, "create", label)
                .target("contribution", id, label).project(projectId)
                .detail("提交贡献证据：" + title + "（" + String.join("、", labelsAsStrings(typeLabels)) + "）"));

        if (!actor.id.equals(str(context.get("ownerId")))) {
            notifyUser(str(context.get("ownerId")), "system", "贡献待确认：" + title,
                    actor.name + " 提交了贡献证据「" + title + "」",
                    "/contribution?project=" + encodeURIComponent(projectId), projectId);
        }
        if (!actor.id.equals(memberId)) {
            notifyUser(memberId, "system", "贡献待确认：" + title,
                    actor.name + " 为你提交了贡献证据「" + title + "」，请确认、补充或更正。",
                    "/contribution?project=" + encodeURIComponent(projectId), projectId);
        }
        return toContributionDto(getContributionRow(id));
    }

    // ------------------------------------------------------------------ FR-10: generate from objective project facts

    @Transactional
    public Map<String, Object> generateContribution(AuthUser actor, String role, String projectId, Map<String, Object> body) {
        if (actor.isAgent()) throw ApiException.forbidden("AI 协作成员不能生成贡献证据");
        Map<String, Object> context = projectInfo(projectId);
        String ownerId = str(context.get("ownerId"));
        String requested = optionalString(body.get("memberId"));
        List<Map<String, Object>> targets = new ArrayList<>();
        if ("owner".equals(role)) {
            if (requested != null) {
                targets.add(requireContributor(projectId, requested, "memberId"));
            } else {
                targets.addAll(jdbc.queryForList(
                        "SELECT u.id, u.name, u.short_name, u.username, u.type, pm.role FROM project_members pm"
                                + " JOIN users u ON u.id = pm.user_id"
                                + " WHERE pm.project_id = ? AND u.type = 'human' AND pm.role IN ('owner', 'member')"
                                + " ORDER BY CASE pm.role WHEN 'owner' THEN 0 ELSE 1 END, pm.joined_at ASC, u.name ASC",
                        projectId));
            }
        } else {
            if (requested != null && !requested.equals(actor.id)) {
                throw ApiException.forbidden("只能为自己生成贡献证据");
            }
            targets.add(requireContributor(projectId, actor.id, "memberId"));
        }

        List<Map<String, Object>> created = new ArrayList<>();
        List<Map<String, Object>> skipped = new ArrayList<>();
        for (Map<String, Object> target : targets) {
            String memberId = str(target.get("id"));
            String memberName = str(target.get("name"));
            List<Map<String, Object>> facts = collectFacts(projectId, memberId);
            if (facts.isEmpty()) {
                skipped.add(skip(memberId, memberName, "no_facts"));
                continue;
            }
            Set<String> usedRefs = existingEvidenceRefs(projectId);
            List<Map<String, Object>> fresh = new ArrayList<>();
            for (Map<String, Object> f : facts) {
                if (!usedRefs.contains(str(f.get("ref")))) fresh.add(f);
            }
            if (fresh.isEmpty()) {
                skipped.add(skip(memberId, memberName, "duplicate"));
                continue;
            }

            // 汇总本次新事实：按规范类型顺序输出 types；事项去重保留首次出现顺序。
            Set<String> kindSet = new LinkedHashSet<>();
            LinkedHashMap<String, Map<String, Object>> itemMap = new LinkedHashMap<>();
            List<Object> evidence = new ArrayList<>();
            Map<String, Integer> kindCounts = new LinkedHashMap<>();
            for (Map<String, Object> f : fresh) {
                String kind = str(f.get("kind"));
                kindSet.add(kind);
                kindCounts.merge(kind, 1, Integer::sum);
                if (f.get("item") != null) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> item = (Map<String, Object>) f.get("item");
                    itemMap.putIfAbsent(str(item.get("itemId")), item);
                }
                LinkedHashMap<String, Object> ev = new LinkedHashMap<>();
                ev.put("label", f.get("label"));
                ev.put("ref", f.get("ref"));
                evidence.add(ev);
            }
            List<String> kinds = new ArrayList<>();
            for (String k : KIND_LABELS.keySet()) if (kindSet.contains(k)) kinds.add(k);
            List<Object> types = kindLabels(kinds);
            StringBuilder breakdown = new StringBuilder();
            for (String k : kinds) {
                if (breakdown.length() > 0) breakdown.append("、");
                breakdown.append(KIND_LABELS.get(k)).append(" ").append(kindCounts.getOrDefault(k, 0)).append(" 条");
            }

            String now = Ids.nowIso();
            String id = Ids.newId("ctr");
            String title = "项目事实贡献汇总";
            String summary = "根据已完成事项、验收记录、已批准变更与讨论发言自动生成，请成员确认、补充或更正。";
            LinkedHashMap<String, Object> meta = new LinkedHashMap<>();
            meta.put("version", 1);
            meta.put("source", "generated");
            meta.put("title", title);
            meta.put("summary", summary);
            meta.put("submittedBy", actorRef(actor));
            meta.put("submittedAt", now);
            meta.put("revision", 1);
            List<Object> history = new ArrayList<>();
            history.add(event("submit", actorRef(actor), now, "由项目事实生成：" + breakdown));
            meta.put("history", history);

            insertContribution(id, projectId, memberId, memberName, new ArrayList<>(itemMap.values()), types, evidence, meta, now);
            Map<String, Object> dto = toContributionDto(getContributionRow(id));
            created.add(dto);

            String label = memberName + " 的贡献记录";
            audit.record(AuditEntry.of(actor.id, actor.name, "create", label)
                    .target("contribution", id, label).project(projectId)
                    .detail("由项目事实生成贡献证据：" + title + "（" + String.join("、", labelsAsStrings(types))
                            + "，共 " + evidence.size() + " 条佐证）"));

            String link = "/contribution?project=" + encodeURIComponent(projectId);
            if (!actor.id.equals(memberId)) {
                notifyUser(memberId, "system", "贡献证据草稿已生成：" + memberName,
                        actor.name + " 根据项目事实为你生成了 " + evidence.size() + " 条贡献佐证，请确认、补充或更正。", link, projectId);
            }
            if (!actor.id.equals(ownerId)) {
                notifyUser(ownerId, "system", "贡献待确认：" + title,
                        actor.name + " 提交了贡献证据「" + title + "」", link, projectId);
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("items", created);
        out.put("skipped", skipped);
        return out;
    }

    /**
     * 客观事实清单（每条带稳定 ref 以支持幂等生成）：完成事项→交付、验收通过→复核、已批准变更→决策、讨论发言→协助。
     * 事实归属以事项 owner/reviewer、变更申请人、发言人为准，不调用任何模型，不做主观推断。
     */
    private List<Map<String, Object>> collectFacts(String projectId, String memberId) {
        List<Map<String, Object>> facts = new ArrayList<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT id, code, title FROM items WHERE project_id = ? AND status = 'done' AND owner_id = ? ORDER BY code ASC, id ASC",
                projectId, memberId)) {
            facts.add(fact("delivery", "item:" + r.get("id"),
                    "完成事项 " + r.get("code") + "「" + r.get("title") + "」", itemRef(r)));
        }
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT id, code, title FROM items WHERE project_id = ? AND status = 'done' AND reviewer_id = ? ORDER BY code ASC, id ASC",
                projectId, memberId)) {
            facts.add(fact("review", "review:" + r.get("id"),
                    "验收通过事项 " + r.get("code") + "「" + r.get("title") + "」", itemRef(r)));
        }
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT id, code, title FROM change_requests WHERE project_id = ? AND status = 'approved' AND applicant_id = ? ORDER BY code ASC, id ASC",
                projectId, memberId)) {
            facts.add(fact("decision", "change:" + r.get("id"),
                    "发起并获批变更 " + r.get("code") + "「" + r.get("title") + "」", null));
        }
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT d.id, d.title, COUNT(*) AS cnt FROM messages m JOIN discussions d ON d.id = m.discussion_id"
                        + " WHERE d.project_id = ? AND m.author_id = ? AND m.kind = 'text'"
                        + " GROUP BY d.id, d.title ORDER BY d.title ASC, d.id ASC",
                projectId, memberId)) {
            facts.add(fact("assistance", "discussion:" + r.get("id"),
                    "参与讨论「" + r.get("title") + "」并发言 " + r.get("cnt") + " 次", null));
        }
        return facts;
    }

    private static Map<String, Object> fact(String kind, String ref, String label, Map<String, Object> item) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("kind", kind);
        f.put("ref", ref);
        f.put("label", label);
        f.put("item", item);
        return f;
    }

    private static Map<String, Object> itemRef(Map<String, Object> r) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("itemId", r.get("id"));
        m.put("title", r.get("title"));
        return m;
    }

    private Set<String> existingEvidenceRefs(String projectId) {
        Set<String> refs = new LinkedHashSet<>();
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT evidence_json FROM contribution_rows WHERE project_id = ?", projectId)) {
            for (Object o : Json.readList(text(r.get("evidence_json")))) {
                if (o instanceof Map<?, ?> em) {
                    String ref = str(em.get("ref"));
                    if (ref != null && !ref.isBlank()) refs.add(ref);
                }
            }
        }
        return refs;
    }

    private static Map<String, Object> skip(String memberId, String memberName, String reason) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("memberId", memberId);
        m.put("memberName", memberName);
        m.put("reason", reason);
        return m;
    }

    // ------------------------------------------------------------------ FR-10: supplement / correct / resolve

    @Transactional
    public Map<String, Object> supplementContribution(AuthUser actor, Map<String, Object> row, String role, Map<String, Object> body) {
        assertCanEdit(row, actor, role);
        // 有异议期间不能由补充证据绕开负责人处理：补充会把状态强制回到 pending 并清空异议备注，
        // 必须等负责人通过 /resolve 选择「确认贡献」或「退回补充」后再补充。
        if ("disputed".equals(row.get("status"))) {
            throw ApiException.conflict("贡献记录存在待处理的异议，请由项目负责人先处理异议");
        }
        List<Map<String, Object>> issues = new ArrayList<>();
        String note = validateText(issues, body, "note", true, 1, 1000, "补充贡献证据时必须填写补充说明（1–1000 字）", "补充说明不能超过 1000 个字符");
        List<Map<String, Object>> added = validateEvidence(issues, body.get("evidence"), body.containsKey("evidence"));
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String id = str(row.get("id"));
        String projectId = str(row.get("project_id"));
        String now = Ids.nowIso();
        LinkedHashMap<String, Object> meta = editableMeta(row);
        List<Object> evidence = new ArrayList<>(Json.readList(text(row.get("evidence_json"))));
        evidence.addAll(added);

        LinkedHashMap<String, Object> event = event("supplement", actorRef(actor), now, note);
        event.put("addedEvidence", added);
        appendEvent(meta, event);
        jdbc.update("UPDATE contribution_rows SET evidence_json = ?, status = 'pending', note = NULL, meta_json = ?, updated_at = ? WHERE id = ?",
                Json.write(evidence), Json.write(meta), now, id);

        String title = displayTitle(row, meta);
        audit.record(AuditEntry.of(actor.id, actor.name, "update", row.get("member_name") + " 的贡献记录")
                .target("contribution", id, row.get("member_name") + " 的贡献记录").project(projectId)
                .detail("补充贡献证据：" + note));
        notifyAfterEdit(actor, row, title, "贡献已补充：" + title, "补充了贡献证据：" + note, projectId);
        return toContributionDto(getContributionRow(id));
    }

    @Transactional
    public Map<String, Object> correctContribution(AuthUser actor, Map<String, Object> row, String role, Map<String, Object> body) {
        assertCanEdit(row, actor, role);
        List<Map<String, Object>> issues = new ArrayList<>();
        String note = validateText(issues, body, "note", true, 1, 1000, "更正贡献证据时必须填写更正原因（1–1000 字）", "更正原因不能超过 1000 个字符");
        boolean hasTitle = body.containsKey("title");
        boolean hasSummary = body.containsKey("summary");
        boolean hasKinds = body.containsKey("kinds");
        boolean hasItems = body.containsKey("itemIds");
        boolean hasEvidence = body.containsKey("evidence");
        if (!hasTitle && !hasSummary && !hasKinds && !hasItems && !hasEvidence) {
            issues.add(issue("body", "至少提供一个需要更正的字段（title、summary、kinds、itemIds、evidence）"));
        }
        String newTitle = hasTitle ? validateText(issues, body, "title", true, 2, 120, "证据标题必须为 2–120 个字符", "证据标题不能超过 120 个字符") : null;
        String newSummary = hasSummary ? validateText(issues, body, "summary", false, 0, 1000, null, "证据摘要不能超过 1000 个字符") : null;
        String projectId = str(row.get("project_id"));
        List<String> newKinds = hasKinds ? validateKinds(issues, body.get("kinds"), true) : null;
        List<Map<String, Object>> newItems = hasItems ? validateItems(issues, projectId, body.get("itemIds"), true) : null;
        List<Map<String, Object>> newEvidence = hasEvidence ? validateEvidence(issues, body.get("evidence"), true) : null;
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        LinkedHashMap<String, Object> meta = editableMeta(row);
        List<Map<String, Object>> changes = new ArrayList<>();
        String oldTitle = textOrNull(meta.get("title"));
        String oldSummary = textOrNull(meta.get("summary"));
        List<Object> oldTypes = Json.readList(text(row.get("types_json")));
        List<Object> oldItems = Json.readList(text(row.get("items_json")));
        List<Object> oldEvidence = Json.readList(text(row.get("evidence_json")));

        String finalTitle = oldTitle;
        String finalSummary = oldSummary;
        List<Object> finalTypes = oldTypes;
        List<Map<String, Object>> finalItems = null;
        List<Map<String, Object>> finalEvidence = null;

        if (hasTitle && !Objects.equals(oldTitle, newTitle)) {
            changes.add(change("title", "标题", oldTitle, newTitle));
            finalTitle = newTitle;
        }
        if (hasSummary && !Objects.equals(oldSummary, newSummary)) {
            changes.add(change("summary", "说明", oldSummary, newSummary));
            finalSummary = newSummary;
        }
        if (hasKinds) {
            List<Object> labels = kindLabels(newKinds);
            if (!Json.write(oldTypes).equals(Json.write(labels))) {
                changes.add(change("kinds", "贡献类型", oldTypes, labels));
                finalTypes = labels;
            }
        }
        if (hasItems) {
            List<Object> oldIds = new ArrayList<>();
            for (Object o : oldItems) if (o instanceof Map<?, ?> m) oldIds.add(m.get("itemId"));
            List<Object> newIds = new ArrayList<>();
            for (Map<String, Object> m : newItems) newIds.add(m.get("itemId"));
            if (!Json.write(oldIds).equals(Json.write(newIds))) {
                changes.add(change("itemIds", "关联事项", oldItems, newItems));
                finalItems = newItems;
            }
        }
        if (hasEvidence) {
            if (!Json.write(oldEvidence).equals(Json.write(newEvidence))) {
                changes.add(change("evidence", "佐证", oldEvidence, newEvidence));
                finalEvidence = newEvidence;
            }
        }
        if (changes.isEmpty()) {
            // 提交内容与当前一致：不改版本、不写历史、不发通知。
            return toContributionDto(row);
        }

        String id = str(row.get("id"));
        String now = Ids.nowIso();
        meta.put("title", finalTitle);
        meta.put("summary", finalSummary);
        List<String> changedLabels = new ArrayList<>();
        for (Map<String, Object> c : changes) changedLabels.add(str(c.get("label")));
        LinkedHashMap<String, Object> event = event("correct", actorRef(actor), now, note);
        event.put("changes", changes);
        appendEvent(meta, event);

        boolean wasConfirmed = "confirmed".equals(row.get("status"));
        String newStatus = wasConfirmed ? "pending" : str(row.get("status"));
        Object newNote = wasConfirmed ? null : row.get("note");
        jdbc.update("UPDATE contribution_rows SET types_json = ?, items_json = ?, evidence_json = ?, status = ?, note = ?, meta_json = ?, updated_at = ? WHERE id = ?",
                Json.write(finalTypes),
                Json.write(finalItems != null ? finalItems : oldItems),
                Json.write(finalEvidence != null ? finalEvidence : oldEvidence),
                newStatus, newNote, Json.write(meta), now, id);

        String title = displayTitle(row, meta);
        audit.record(AuditEntry.of(actor.id, actor.name, "update", row.get("member_name") + " 的贡献记录")
                .target("contribution", id, row.get("member_name") + " 的贡献记录").project(projectId)
                .detail("更正贡献证据：" + note + "（" + String.join("、", changedLabels) + "）"));
        notifyAfterEdit(actor, row, title, "贡献已更正：" + title, "更正了贡献证据：" + note + "（" + String.join("、", changedLabels) + "）", projectId);
        return toContributionDto(getContributionRow(id));
    }

    @Transactional
    public Map<String, Object> resolveContribution(AuthUser actor, Map<String, Object> row, String role, Map<String, Object> body) {
        if (!"owner".equals(role)) throw ApiException.forbidden("只有项目负责人可以处理贡献异议");
        List<Map<String, Object>> issues = new ArrayList<>();
        String outcome = null;
        Object rawOutcome = body.get("outcome");
        if (rawOutcome == null) {
            issues.add(issue("outcome", "必须指定处理结果（confirmed 或 pending）"));
        } else if (!(rawOutcome instanceof String) || !List.of("confirmed", "pending").contains((String) rawOutcome)) {
            issues.add(issue("outcome", "处理结果只能为 confirmed 或 pending"));
        } else {
            outcome = (String) rawOutcome;
        }
        String note = validateText(issues, body, "note", true, 1, 2000, "处理异议时必须填写处理说明（1–2000 字）", "处理说明不能超过 2000 个字符");
        if (!issues.isEmpty()) throw ApiException.validation(issues);
        if (!"disputed".equals(row.get("status"))) {
            throw ApiException.conflict("贡献记录当前没有待处理的异议");
        }

        String id = str(row.get("id"));
        String projectId = str(row.get("project_id"));
        String now = Ids.nowIso();
        boolean confirmed = "confirmed".equals(outcome);
        String newStatus = confirmed ? "confirmed" : "pending";
        Object newNote = confirmed ? note : null;
        LinkedHashMap<String, Object> meta = editableMeta(row);
        LinkedHashMap<String, Object> event = event("resolve", actorRef(actor), now, note);
        event.put("outcome", newStatus);
        appendEvent(meta, event);
        jdbc.update("UPDATE contribution_rows SET status = ?, note = ?, meta_json = ?, updated_at = ? WHERE id = ?",
                newStatus, newNote, Json.write(meta), now, id);

        String label = confirmed ? "确认贡献" : "退回补充";
        String title = displayTitle(row, meta);
        audit.record(AuditEntry.of(actor.id, actor.name, confirmed ? "accept" : "update", row.get("member_name") + " 的贡献记录")
                .target("contribution", id, row.get("member_name") + " 的贡献记录").project(projectId)
                .detail("处理贡献异议（" + label + "）：" + note));
        if (!Objects.equals(row.get("member_id"), actor.id)) {
            Map<String, Object> context = projectInfo(projectId);
            notifyUser(str(row.get("member_id")), "system", "贡献异议已处理：" + title + "（" + label + "）",
                    actor.name + " 处理了「" + context.get("projectName") + "」的贡献异议：" + note + "；结果：" + label,
                    "/contribution?project=" + encodeURIComponent(projectId), projectId);
        }
        return toContributionDto(getContributionRow(id));
    }

    // ------------------------------------------------------------------ FR-10 validation helpers

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    private static String optionalString(Object raw) {
        if (raw == null) return null;
        if (!(raw instanceof String)) return null;
        String s = ((String) raw).trim();
        return s.isEmpty() ? null : s;
    }

    /** 校验文本字段并把 trim 后的值返回；违规记入 issues；optional 空串视为 null。 */
    private static String validateText(List<Map<String, Object>> issues, Map<String, Object> body, String field,
                                       boolean required, int min, int max, String tooShortMsg, String tooLongMsg) {
        if (!body.containsKey(field) || body.get(field) == null) {
            if (required) issues.add(issue(field, tooShortMsg));
            return null;
        }
        Object raw = body.get(field);
        if (!(raw instanceof String)) {
            issues.add(issue(field, "必须是字符串"));
            return null;
        }
        String s = ((String) raw).trim();
        if (s.isEmpty()) {
            if (required) {
                issues.add(issue(field, tooShortMsg));
                return null;
            }
            return null;
        }
        if (s.length() < min) {
            issues.add(issue(field, tooShortMsg));
            return null;
        }
        if (s.length() > max) {
            issues.add(issue(field, tooLongMsg));
            return null;
        }
        return s;
    }

    private static List<String> validateKinds(List<Map<String, Object>> issues, Object raw, boolean provided) {
        if (!provided || raw == null) {
            issues.add(issue("kinds", "至少选择一种贡献类型"));
            return null;
        }
        if (!(raw instanceof List<?> list)) {
            issues.add(issue("kinds", "贡献类型必须是数组"));
            return null;
        }
        if (list.isEmpty()) {
            issues.add(issue("kinds", "至少选择一种贡献类型"));
            return null;
        }
        if (list.size() > KIND_LABELS.size()) {
            issues.add(issue("kinds", "贡献类型最多 " + KIND_LABELS.size() + " 种"));
            return null;
        }
        Set<String> seen = new LinkedHashSet<>();
        List<String> out = new ArrayList<>();
        boolean ok = true;
        for (Object o : list) {
            if (!(o instanceof String)) {
                issues.add(issue("kinds", "贡献类型必须为字符串"));
                ok = false;
                continue;
            }
            String k = ((String) o).trim();
            if (!KIND_LABELS.containsKey(k)) {
                issues.add(issue("kinds", "不支持的贡献类型：" + k));
                ok = false;
                continue;
            }
            if (!seen.add(k)) {
                issues.add(issue("kinds", "贡献类型重复：" + k));
                ok = false;
            }
        }
        if (!ok) return null;
        // 规范化顺序：交付、协助、决策、复核。
        for (String k : KIND_LABELS.keySet()) if (seen.contains(k)) out.add(k);
        return out;
    }

    private List<Map<String, Object>> validateItems(List<Map<String, Object>> issues, String projectId, Object raw, boolean provided) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (!provided || raw == null) return out;
        if (!(raw instanceof List<?> list)) {
            issues.add(issue("itemIds", "关联事项必须是数组"));
            return out;
        }
        if (list.size() > 10) {
            issues.add(issue("itemIds", "最多关联 10 个事项"));
            return out;
        }
        LinkedHashSet<String> seen = new LinkedHashSet<>();
        for (Object o : list) {
            String itemId = null;
            if (o instanceof String s) itemId = s.trim();
            else if (o instanceof Map<?, ?> m && m.get("itemId") instanceof String s) itemId = s.trim();
            if (itemId == null || itemId.isEmpty()) {
                issues.add(issue("itemIds", "关联事项标识不能为空"));
                continue;
            }
            if (!seen.add(itemId)) continue;
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT id, title FROM items WHERE id = ? AND project_id = ?", itemId, projectId);
            if (rows.isEmpty()) {
                issues.add(issue("itemIds", "关联事项不存在或不属于该项目：" + itemId));
                continue;
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("itemId", itemId);
            item.put("title", rows.get(0).get("title"));
            out.add(item);
        }
        return out;
    }

    private static List<Map<String, Object>> validateEvidence(List<Map<String, Object>> issues, Object raw, boolean provided) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (!provided || raw == null) return out;
        if (!(raw instanceof List<?> list)) {
            issues.add(issue("evidence", "佐证必须是数组"));
            return out;
        }
        if (list.size() > 10) {
            issues.add(issue("evidence", "最多填写 10 条佐证"));
            return out;
        }
        int i = 0;
        for (Object o : list) {
            i++;
            if (!(o instanceof Map<?, ?> m)) {
                issues.add(issue("evidence", "第 " + i + " 条佐证必须是对象 {label, ref?}"));
                continue;
            }
            Object rawLabel = m.get("label");
            String label = rawLabel instanceof String s ? s.trim() : null;
            if (label == null || label.isEmpty()) {
                issues.add(issue("evidence", "第 " + i + " 条佐证的说明（label）不能为空"));
                continue;
            }
            if (label.length() > 120) {
                issues.add(issue("evidence", "第 " + i + " 条佐证的说明不能超过 120 个字符"));
                continue;
            }
            Object rawRef = m.get("ref");
            String ref = null;
            if (rawRef != null) {
                if (!(rawRef instanceof String rs)) {
                    issues.add(issue("evidence", "第 " + i + " 条佐证的来源标识（ref）必须是字符串"));
                    continue;
                }
                ref = rs.trim();
                if (ref.length() > 300) {
                    issues.add(issue("evidence", "第 " + i + " 条佐证的来源标识不能超过 300 个字符"));
                    continue;
                }
                if (ref.isEmpty()) ref = null;
            }
            Map<String, Object> ev = new LinkedHashMap<>();
            ev.put("label", label);
            if (ref != null) ev.put("ref", ref);
            out.add(ev);
        }
        return out;
    }

    // ------------------------------------------------------------------ FR-10 meta / audit / notify helpers

    private static LinkedHashMap<String, Object> change(String field, String label, Object from, Object to) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("field", field);
        m.put("label", label);
        m.put("from", from);
        m.put("to", to);
        return m;
    }

    private static LinkedHashMap<String, Object> event(String type, Map<String, Object> actor, String at, String note) {
        LinkedHashMap<String, Object> e = new LinkedHashMap<>();
        e.put("id", Ids.newId("cev"));
        e.put("type", type);
        e.put("actor", actor);
        e.put("at", at);
        if (note != null && !note.isEmpty()) e.put("note", note);
        return e;
    }

    private static Map<String, Object> actorRef(AuthUser actor) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", actor.id);
        m.put("name", actor.name);
        m.put("shortName", actor.shortName != null ? actor.shortName : actor.name);
        return m;
    }

    private static Map<String, Object> metaOf(Map<String, Object> row) {
        return Json.readMap(text(row.get("meta_json")));
    }

    /** 可写元数据：旧行没有 meta_json 时以兼容的 legacy 骨架起步；保留已有历史。 */
    private static LinkedHashMap<String, Object> editableMeta(Map<String, Object> row) {
        LinkedHashMap<String, Object> meta = Json.readMap(text(row.get("meta_json")));
        if (meta.isEmpty()) {
            meta.put("version", 1);
            meta.put("source", "legacy");
            meta.put("title", null);
            meta.put("summary", null);
            meta.put("submittedBy", null);
            meta.put("submittedAt", row.get("created_at"));
            meta.put("revision", 1);
            meta.put("history", new ArrayList<Object>());
        }
        if (!(meta.get("history") instanceof List<?>)) meta.put("history", new ArrayList<Object>());
        if (!(meta.get("revision") instanceof Number)) meta.put("revision", 1);
        return meta;
    }

    private static int revisionOf(Map<String, Object> meta) {
        return Json.integer(meta.get("revision"), 1);
    }

    @SuppressWarnings("unchecked")
    private static void appendEvent(LinkedHashMap<String, Object> meta, Map<String, Object> event) {
        List<Object> history;
        if (meta.get("history") instanceof List<?> l) {
            history = new ArrayList<>(l);
        } else {
            history = new ArrayList<>();
        }
        history.add(event);
        meta.put("history", history);
        meta.put("revision", revisionOf(meta) + 1);
    }

    private static List<Object> historyOf(Map<String, Object> meta) {
        if (meta.get("history") instanceof List<?> l) return new ArrayList<>(l);
        return new ArrayList<>();
    }

    private static String sourceOf(Map<String, Object> row, Map<String, Object> meta) {
        String s = textOrNull(meta.get("source"));
        if (s != null) return s;
        return row.get("meta_json") == null ? "legacy" : "manual";
    }

    /** types（中文标签）→ 规范 kinds 键；旧种子自由文本按 LEGACY 映射保守派生，未知的不猜测。 */
    private static List<Object> deriveKinds(List<Object> types) {
        List<Object> out = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (Object o : types) {
            String t = text(o);
            String k = null;
            for (Map.Entry<String, String> e : KIND_LABELS.entrySet()) if (e.getValue().equals(t)) k = e.getKey();
            if (k == null) k = LEGACY_KIND_BY_LABEL.get(t);
            if (k != null && seen.add(k)) out.add(k);
        }
        return out;
    }

    private static List<Object> kindLabels(List<String> kinds) {
        List<Object> out = new ArrayList<>();
        for (String k : KIND_LABELS.keySet()) if (kinds.contains(k)) out.add(KIND_LABELS.get(k));
        return out;
    }

    private static List<String> labelsAsStrings(List<Object> labels) {
        List<String> out = new ArrayList<>();
        for (Object o : labels) out.add(String.valueOf(o));
        return out;
    }

    private static String displayTitle(Map<String, Object> row, Map<String, Object> meta) {
        String t = textOrNull(meta.get("title"));
        return t != null ? t : row.get("member_name") + " 的贡献证据";
    }

    private void insertContribution(String id, String projectId, String memberId, String memberName,
                                    List<?> items, List<?> types, List<?> evidence,
                                    LinkedHashMap<String, Object> meta, String now) {
        Integer maxSort = jdbc.queryForObject(
                "SELECT COALESCE(MAX(sort_order), 0) FROM contribution_rows WHERE project_id = ?", Integer.class, projectId);
        int sortOrder = (maxSort == null ? 0 : maxSort) + 1;
        jdbc.update("INSERT INTO contribution_rows (id, project_id, member_id, member_name, items_json, types_json,"
                        + " evidence_json, meta_json, status, note, sort_order, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)",
                id, projectId, memberId, memberName, Json.write(items), Json.write(types), Json.write(evidence),
                Json.write(meta), sortOrder, now, now);
    }

    private void notifyUser(String userId, String kind, String title, String detail, String linkTo, String projectId) {
        if (!truthy(userId)) return;
        notifications.notify(new NotificationsService.NotifyInput(userId, kind, title)
                .detail(detail).linkTo(linkTo).projectId(projectId).dedupeWindowMs(0L));
    }

    /** 补充/更正后的通知：负责人不是操作人时通知负责人；贡献成员不是操作人时通知成员。 */
    private void notifyAfterEdit(AuthUser actor, Map<String, Object> row, String title, String ownerTitlePrefix,
                                 String actionDetail, String projectId) {
        Map<String, Object> context = projectInfo(projectId);
        String ownerId = str(context.get("ownerId"));
        String memberId = str(row.get("member_id"));
        String link = "/contribution?project=" + encodeURIComponent(projectId);
        if (!actor.id.equals(ownerId)) {
            notifyUser(ownerId, "system", ownerTitlePrefix, actor.name + " " + actionDetail, link, projectId);
        }
        if (!actor.id.equals(memberId)) {
            notifyUser(memberId, "system", "贡献记录已更新：" + title, actor.name + " " + actionDetail, link, projectId);
        }
    }

    /** 目标贡献成员必须属于本项目、是人类成员且角色为 owner/member。 */
    private Map<String, Object> requireContributor(String projectId, String userId, String path) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT u.id, u.name, u.short_name, u.username, u.type, pm.role FROM project_members pm"
                        + " JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND u.id = ?",
                projectId, userId);
        if (rows.isEmpty() || !List.of("owner", "member").contains(str(rows.get(0).get("role")))) {
            throw ApiException.validation(List.of(issue(path, "贡献成员不存在或不属于该项目")));
        }
        Map<String, Object> target = rows.get(0);
        if (!"human".equals(str(target.get("type")))) {
            throw ApiException.badRequest("AI 协作成员不能作为贡献主体");
        }
        return target;
    }

    private void assertCanEdit(Map<String, Object> row, AuthUser actor, String role) {
        if (actor.isAgent()) throw ApiException.forbidden("AI 协作成员不能修改贡献记录");
        if ("owner".equals(role)) return;
        if ("viewer".equals(role)) throw ApiException.forbidden("查看者无权修改贡献记录");
        if (!Objects.equals(row.get("member_id"), actor.id)) {
            throw ApiException.forbidden("只能修改自己的贡献记录");
        }
    }

    // ------------------------------------------------------------------ small utilities

    private static boolean truthy(Object v) {
        return v != null && !String.valueOf(v).isEmpty();
    }

    private static String text(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    private static String textOrNull(Object v) {
        if (v == null) return null;
        String s = String.valueOf(v);
        return s.isEmpty() ? null : s;
    }

    private static String str(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    /** JS encodeURIComponent equivalent for the project id link. */
    private static String encodeURIComponent(String s) {
        StringBuilder sb = new StringBuilder();
        for (byte b : s.getBytes(StandardCharsets.UTF_8)) {
            int c = b & 0xff;
            boolean unreserved = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.' || c == '!' || c == '~' || c == '*' || c == '\'' || c == '(' || c == ')';
            if (unreserved) {
                sb.append((char) c);
            } else {
                sb.append('%');
                sb.append(Character.toUpperCase(Character.forDigit((c >> 4) & 0xF, 16)));
                sb.append(Character.toUpperCase(Character.forDigit(c & 0xF, 16)));
            }
        }
        return sb.toString();
    }
}
