package com.hesio.api.changes;

import com.hesio.api.items.ItemsService;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.api.notifications.NotificationsService.NotifyInput;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Plan change requests. Port of modules/changes/service.ts.
 */
@Service
public class ChangesService {
    private static final String CHANGE_SELECT = """
              SELECT c.id, c.project_id, c.code, c.title, c.applicant_id, c.status,
                     c.before_json, c.after_json, c.reason, c.impact, c.reviewers_json,
                     c.decided_by, c.decided_at, c.created_at, c.updated_at,
                     ap.name AS ap_name, ap.short_name AS ap_short,
                     db.name AS db_name, db.short_name AS db_short
                FROM change_requests c
                LEFT JOIN users ap ON ap.id = c.applicant_id
                LEFT JOIN users db ON db.id = c.decided_by
            """;

    private static final Pattern CHANGE_CODE = Pattern.compile("^CR-(\\d+)$", Pattern.CASE_INSENSITIVE);

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final ItemsService items;
    private final NotificationsService notifications;

    public ChangesService(JdbcTemplate jdbc, AuditService audit, ItemsService items,
                          NotificationsService notifications) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.items = items;
        this.notifications = notifications;
    }

    // ------------------------------------------------------------------ DTO mapping

    private static List<String> readReviewerIds(Map<String, Object> row) {
        List<String> out = new ArrayList<>();
        for (Object o : Json.readList(Json.str(row.get("reviewers_json")))) {
            if (o instanceof String s) out.add(s);
        }
        return out;
    }

    private static Map<String, Object> userRefOf(Map<String, Object> row, String idKey, String nameKey,
                                                  String shortKey) {
        String uid = Json.str(row.get(idKey));
        String name = Json.str(row.get(nameKey));
        if (uid == null || uid.isEmpty() || name == null || name.isEmpty()) return null;
        Object shortRaw = row.get(shortKey);
        String shortName = shortRaw == null ? name : String.valueOf(shortRaw);
        LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
        ref.put("id", uid);
        ref.put("name", name);
        ref.put("shortName", shortName);
        return ref;
    }

    private List<Map<String, Object>> resolveUsers(List<String> ids) {
        LinkedHashSet<String> unique = new LinkedHashSet<>();
        for (String id : ids) {
            if (id != null && !id.isEmpty()) unique.add(id);
        }
        List<Map<String, Object>> out = new ArrayList<>();
        if (unique.isEmpty()) return out;
        String placeholders = String.join(", ", Collections.nCopies(unique.size(), "?"));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, name, short_name FROM users WHERE id IN (" + placeholders + ")", unique.toArray());
        Map<String, Map<String, Object>> byId = new HashMap<>();
        for (Map<String, Object> r : rows) byId.put(Json.str(r.get("id")), r);
        for (String id : unique) {
            Map<String, Object> r = byId.get(id);
            if (r == null) continue;
            LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
            ref.put("id", Json.str(r.get("id")));
            ref.put("name", Json.str(r.get("name")));
            ref.put("shortName", Json.str(r.get("short_name")));
            out.add(ref);
        }
        return out;
    }

    private List<Map<String, Object>> affectedItems(String changeId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT i.id, i.code, i.title, i.status, i.type FROM change_request_items ci"
                        + " JOIN items i ON i.id = ci.item_id WHERE ci.change_request_id = ?"
                        + " ORDER BY i.code ASC", changeId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
            ref.put("id", r.get("id"));
            ref.put("code", r.get("code"));
            ref.put("title", r.get("title"));
            ref.put("status", r.get("status"));
            ref.put("type", r.get("type"));
            out.add(ref);
        }
        return out;
    }

    private String decisionReason(String changeId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT detail FROM audit_log WHERE target_type = 'change_request' AND target_id = ?"
                        + " AND action IN ('approve', 'reject') ORDER BY created_at DESC, id DESC LIMIT 1",
                changeId);
        if (rows.isEmpty()) return null;
        return Json.str(rows.get(0).get("detail"));
    }

    private Map<String, Object> toChangeDto(Map<String, Object> row) {
        String id = Json.str(row.get("id"));
        List<String> reviewerIds = readReviewerIds(row);

        LinkedHashMap<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", id);
        dto.put("code", Json.str(row.get("code")));
        dto.put("projectId", Json.str(row.get("project_id")));
        dto.put("title", Json.str(row.get("title")));
        dto.put("applicant", userRefOf(row, "applicant_id", "ap_name", "ap_short"));
        dto.put("status", Json.str(row.get("status")));
        dto.put("before", Json.readMap(Json.str(row.get("before_json"))));
        dto.put("after", Json.readMap(Json.str(row.get("after_json"))));
        dto.put("reason", Json.str(row.get("reason")));
        dto.put("impact", Json.str(row.get("impact")));
        dto.put("reviewers", resolveUsers(reviewerIds));
        dto.put("affectedItems", affectedItems(id));
        dto.put("decisionReason", decisionReason(id));
        dto.put("decidedBy", userRefOf(row, "decided_by", "db_name", "db_short"));
        dto.put("decidedAt", Json.str(row.get("decided_at")));
        dto.put("createdAt", Json.str(row.get("created_at")));
        dto.put("updatedAt", Json.str(row.get("updated_at")));
        return dto;
    }

    // ------------------------------------------------------------------ reads

    public Map<String, Object> getChangeRow(String idOrCode) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                CHANGE_SELECT + " WHERE c.id = ? OR c.code = ? LIMIT 1", idOrCode, idOrCode);
        if (rows.isEmpty()) throw ApiException.notFound("变更申请不存在");
        return rows.get(0);
    }

    public Map<String, Object> getChangeRequest(String idOrCode) {
        return toChangeDto(getChangeRow(idOrCode));
    }

    public Map<String, Object> listChangeRequests(String projectId, String status, Integer page, Integer pageSize) {
        int p = page == null ? 1 : Math.max(page, 1);
        int ps = pageSize == null ? 20 : Math.min(Math.max(pageSize, 1), 100);

        StringBuilder where = new StringBuilder("WHERE c.project_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(projectId);
        if (status != null && !status.isEmpty()) {
            where.append(" AND c.status = ?");
            params.add(status);
        }

        Integer total = jdbc.queryForObject(
                "SELECT COUNT(*) AS n FROM change_requests c " + where, Integer.class, params.toArray());

        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(ps);
        pageParams.add((p - 1) * ps);
        List<Map<String, Object>> rows = jdbc.queryForList(
                CHANGE_SELECT + " " + where + " ORDER BY c.created_at DESC, c.code DESC LIMIT ? OFFSET ?",
                pageParams.toArray());

        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) items.add(toChangeDto(row));

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("total", total == null ? 0 : total);
        out.put("items", items);
        out.put("page", p);
        out.put("pageSize", ps);
        return out;
    }

    // ------------------------------------------------------------------ create

    private Map<String, Object> snapshotItem(String itemId) {
        Map<String, Object> row = items.getItemRow(itemId);
        if (row == null) throw ApiException.badRequest("事项不存在：" + itemId);
        LinkedHashMap<String, Object> snap = new LinkedHashMap<>();
        snap.put("id", row.get("id"));
        snap.put("code", row.get("code"));
        snap.put("title", row.get("title"));
        snap.put("type", row.get("type"));
        snap.put("status", row.get("status"));
        snap.put("stageId", row.get("stage_id"));
        snap.put("ownerId", row.get("owner_id"));
        snap.put("reviewerId", row.get("reviewer_id"));
        snap.put("dueDate", row.get("due_date"));
        snap.put("startDay", Json.intOrNull(row.get("start_day")));
        snap.put("endDay", Json.intOrNull(row.get("end_day")));
        return snap;
    }

    /** Recursively collect downstream item ids (roots themselves are not subtracted). */
    private List<String> downstreamIds(List<String> itemIds) {
        LinkedHashSet<String> found = new LinkedHashSet<>();
        for (String itemId : itemIds) {
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "WITH RECURSIVE reach(id) AS ("
                            + " SELECT item_id FROM item_dependencies WHERE depends_on_item_id = ?"
                            + " UNION"
                            + " SELECT d.item_id FROM item_dependencies d JOIN reach r ON d.depends_on_item_id = r.id"
                            + ") SELECT DISTINCT id FROM reach", itemId);
            for (Map<String, Object> row : rows) found.add(Json.str(row.get("id")));
        }
        return new ArrayList<>(found);
    }

    private Map<String, List<Map<String, Object>>> ownerIdsForItems(List<String> itemIds) {
        Map<String, List<Map<String, Object>>> byOwner = new LinkedHashMap<>();
        if (itemIds.isEmpty()) return byOwner;
        String placeholders = String.join(", ", Collections.nCopies(itemIds.size(), "?"));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, code, title, status, type, owner_id FROM items WHERE id IN (" + placeholders
                        + ") ORDER BY id ASC", itemIds.toArray());
        for (Map<String, Object> row : rows) {
            String ownerId = Json.str(row.get("owner_id"));
            if (ownerId == null || ownerId.isEmpty()) continue;
            List<Map<String, Object>> list = byOwner.get(ownerId);
            if (list == null) {
                list = new ArrayList<>();
                byOwner.put(ownerId, list);
            }
            LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
            ref.put("id", row.get("id"));
            ref.put("code", row.get("code"));
            ref.put("title", row.get("title"));
            ref.put("status", row.get("status"));
            ref.put("type", row.get("type"));
            list.add(ref);
        }
        return byOwner;
    }

    private String nextChangeCode(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT code FROM change_requests WHERE project_id = ?", projectId);
        long max = 0;
        for (Map<String, Object> row : rows) {
            String code = Json.str(row.get("code"));
            if (code == null) continue;
            Matcher m = CHANGE_CODE.matcher(code);
            if (!m.matches()) continue;
            try {
                long n = Long.parseLong(m.group(1));
                if (n > max) max = n;
            } catch (NumberFormatException ignored) {
                // out-of-range numeric suffix: ignore like a non-matching code
            }
        }
        return String.format(Locale.ROOT, "CR-%02d", max + 1);
    }

    @Transactional
    public Map<String, Object> createChangeRequest(AuthUser actor, Map<String, Object> project,
                                                   Map<String, Object> input, String ip) {
        String title = jsTrim(Json.str(input.get("title")));
        String reason = jsTrim(Json.str(input.get("reason")));
        if (title.isEmpty()) throw ApiException.badRequest("变更标题不能为空");
        if (reason.isEmpty()) throw ApiException.badRequest("变更必须填写理由");

        LinkedHashMap<String, Map<String, Object>> patches = new LinkedHashMap<>();
        for (Object raw : Json.asList(input.get("items"))) {
            Map<String, Object> patch = Json.asMap(raw);
            String itemId = Json.str(patch.get("itemId"));
            if (!patches.containsKey(itemId)) patches.put(itemId, patch);
        }
        if (patches.isEmpty()) throw ApiException.badRequest("变更至少需要一个受影响事项");

        String projectId = Json.str(project.get("id"));
        List<Map<String, Object>> beforeItems = new ArrayList<>();
        List<String> beforeIds = new ArrayList<>();
        for (String itemId : patches.keySet()) {
            Map<String, Object> snapshot = snapshotItem(itemId);
            List<Map<String, Object>> projRows = jdbc.queryForList(
                    "SELECT project_id FROM items WHERE id = ?", itemId);
            String itemProject = projRows.isEmpty() ? null : Json.str(projRows.get(0).get("project_id"));
            if (!Objects.equals(itemProject, projectId)) {
                throw ApiException.badRequest("变更只能影响同一项目内的事项");
            }
            beforeItems.add(snapshot);
            beforeIds.add(Json.str(snapshot.get("id")));
        }

        List<String> downstream = downstreamIds(beforeIds);

        List<Map<String, Object>> afterItems = new ArrayList<>();
        for (Map<String, Object> snapshot : beforeItems) {
            Map<String, Object> patch = patches.get(Json.str(snapshot.get("id")));
            LinkedHashMap<String, Object> after = new LinkedHashMap<>(snapshot);
            for (String field : new String[]{"status", "stageId", "ownerId", "dueDate", "startDay", "endDay"}) {
                if (patch.containsKey(field)) after.put(field, patch.get(field));
            }
            LinkedHashMap<String, Object> entry = new LinkedHashMap<>();
            entry.put("itemId", snapshot.get("id"));
            entry.put("code", snapshot.get("code"));
            entry.put("title", snapshot.get("title"));
            entry.put("changes", patch);
            entry.put("after", after);
            afterItems.add(entry);
        }

        LinkedHashSet<String> reviewerSet = new LinkedHashSet<>();
        Object rawReviewers = input.get("reviewers");
        if (rawReviewers instanceof List<?> rl) {
            for (Object o : rl) {
                if (o instanceof String s) reviewerSet.add(s);
            }
        }
        List<String> reviewerIds = new ArrayList<>(reviewerSet);
        for (String reviewerId : reviewerIds) {
            List<Map<String, Object>> exists = jdbc.queryForList(
                    "SELECT 1 AS ok FROM users WHERE id = ?", reviewerId);
            if (exists.isEmpty()) throw ApiException.badRequest("审批人不存在：" + reviewerId);
        }

        String code = nextChangeCode(projectId);
        String id = Ids.newId("chg");
        String now = Ids.nowIso();

        List<String> beforeCodes = new ArrayList<>();
        for (Map<String, Object> snapshot : beforeItems) beforeCodes.add(Json.str(snapshot.get("code")));
        LinkedHashMap<String, Object> before = new LinkedHashMap<>();
        before.put("items", beforeItems);
        before.put("text", "当前影响 " + beforeItems.size() + " 个事项：" + String.join("、", beforeCodes));

        LinkedHashMap<String, Object> after = new LinkedHashMap<>();
        after.put("items", afterItems);
        after.put("text", "计划调整 " + afterItems.size() + " 个事项"
                + (downstream.isEmpty() ? "" : "，并联动 " + downstream.size() + " 个下游事项"));

        String impact = "影响 " + beforeItems.size() + " 个事项，联动下游 " + downstream.size() + " 个事项";

        jdbc.update("INSERT INTO change_requests"
                        + " (id, project_id, code, title, applicant_id, status, before_json, after_json,"
                        + "  reason, impact, reviewers_json, decided_by, decided_at, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, NULL, NULL, ?, ?)",
                id, projectId, code, title, actor.id, Json.write(before), Json.write(after), reason, impact,
                Json.write(reviewerIds), now, now);

        for (Map<String, Object> snapshot : beforeItems) {
            jdbc.update("INSERT INTO change_request_items (change_request_id, item_id) VALUES (?, ?)",
                    id, snapshot.get("id"));
        }

        LinkedHashMap<String, Object> extra = new LinkedHashMap<>();
        extra.put("reason", reason);
        extra.put("reviewers", reviewerIds);
        extra.put("affected", beforeIds);
        String targetLabel = code + " · " + title;
        AuditEntry entry = AuditEntry.of(actor.id, actor.name, "create", targetLabel)
                .target("change_request", id, targetLabel)
                .project(projectId)
                .ip(ip);
        audit.recordDiff(entry, "发起计划变更", before, after, extra);

        List<String> recipientIds;
        if (!reviewerIds.isEmpty()) {
            recipientIds = reviewerIds;
        } else {
            String ownerId = Json.str(project.get("owner_id"));
            recipientIds = ownerId == null || ownerId.isEmpty() ? List.of() : List.of(ownerId);
        }
        for (String userId : recipientIds) {
            if (Objects.equals(userId, actor.id)) continue;
            String role = items.getProjectRole(projectId, userId);
            if (role == null || role.isEmpty()) continue;
            notifications.notify(new NotifyInput(userId, "change", "待审批变更 " + code + "：" + title)
                    .detail(actor.name + " 提交了计划变更：" + reason)
                    .linkTo("/changes?project=" + projectId + "&change=" + id)
                    .projectId(projectId));
        }

        return getChangeRequest(id);
    }

    // ------------------------------------------------------------------ decide

    private void assertCanDecide(Map<String, Object> row, AuthUser actor, List<String> reviewerIds) {
        if (!"pending".equals(Json.str(row.get("status")))) {
            throw ApiException.conflict("该变更已处理，不能重复审批");
        }
        String role = items.getProjectRole(Json.str(row.get("project_id")), actor.id);
        boolean isReviewer = reviewerIds.contains(actor.id);
        if (!"owner".equals(role) && !isReviewer) {
            throw ApiException.forbidden("只有项目 owner 或指定审批人可以处理变更");
        }
    }

    @Transactional
    public Map<String, Object> decideChangeRequest(AuthUser actor, String idOrCode, Map<String, Object> input,
                                                   String ip) {
        Map<String, Object> row = getChangeRow(idOrCode);
        String projectId = Json.str(row.get("project_id"));
        Map<String, Object> project = Json.asMap(input.get("project"));
        if (!Objects.equals(projectId, Json.str(project.get("id")))) {
            throw ApiException.notFound("变更申请不存在");
        }
        List<String> reviewerIds = readReviewerIds(row);
        assertCanDecide(row, actor, reviewerIds);

        String decision = Json.str(input.get("decision"));
        Object rawReason = input.get("reason");
        String reason = rawReason == null ? "" : jsTrim(Json.str(rawReason));
        if (!"approve".equals(decision) && reason.isEmpty()) {
            throw ApiException.badRequest("驳回或要求修改时必须填写理由");
        }

        Map<String, Object> after = Json.readMap(Json.str(row.get("after_json")));
        List<Object> afterEntries = Json.asList(after.get("items"));
        List<String> affected = new ArrayList<>();
        String rowId = Json.str(row.get("id"));
        String rowCode = Json.str(row.get("code"));
        String rowTitle = Json.str(row.get("title"));
        String applicantId = Json.str(row.get("applicant_id"));

        if ("approve".equals(decision)) {
            for (Object rawEntry : afterEntries) {
                Map<String, Object> afterEntry = Json.asMap(rawEntry);
                Object rawPatch = afterEntry.get("changes");
                if (rawPatch == null) continue;
                Map<String, Object> patch = Json.asMap(rawPatch);
                String entryItemId = Json.str(afterEntry.get("itemId"));

                Map<String, Object> itemRow = items.getItemRow(entryItemId);
                if (itemRow == null || !Objects.equals(Json.str(itemRow.get("project_id")), projectId)) continue;

                Map<String, Object> update = new LinkedHashMap<>();
                update.put("reason", "计划变更 " + rowCode + " 审批通过");
                boolean hasServiceField = false;
                if (patch.containsKey("status") && !Objects.equals(patch.get("status"), itemRow.get("status"))) {
                    update.put("status", patch.get("status"));
                    hasServiceField = true;
                }
                if (patch.containsKey("stageId")) {
                    update.put("stageId", patch.get("stageId"));
                    hasServiceField = true;
                }
                if (patch.containsKey("ownerId")) {
                    update.put("ownerId", patch.get("ownerId"));
                    hasServiceField = true;
                }
                if (patch.containsKey("dueDate")) {
                    update.put("dueDate", patch.get("dueDate"));
                    hasServiceField = true;
                }

                String previousOwner = Json.str(itemRow.get("owner_id"));
                Map<String, Object> updated = itemRow;
                if (hasServiceField) {
                    Map<String, Object> dto = items.updateItem(actor, itemRow, update, ip);
                    if (dto != null && dto.get("owner") != null) {
                        notifications.notifyItemAssigned(actor, dto, previousOwner);
                    }
                    updated = items.requireItem(entryItemId);
                }

                if (patch.containsKey("startDay") || patch.containsKey("endDay")) {
                    Object curStart = updated.get("start_day");
                    Object curEnd = updated.get("end_day");
                    LinkedHashMap<String, Object> beforeTimeline = new LinkedHashMap<>();
                    beforeTimeline.put("startDay", curStart);
                    beforeTimeline.put("endDay", curEnd);
                    Object newStart = patch.containsKey("startDay") ? patch.get("startDay") : curStart;
                    Object newEnd = patch.containsKey("endDay") ? patch.get("endDay") : curEnd;
                    String updatedId = Json.str(updated.get("id"));
                    jdbc.update("UPDATE items SET start_day = ?, end_day = ?, updated_at = ? WHERE id = ?",
                            newStart, newEnd, Ids.nowIso(), updatedId);

                    LinkedHashMap<String, Object> afterTimeline = new LinkedHashMap<>();
                    afterTimeline.put("startDay", newStart);
                    afterTimeline.put("endDay", newEnd);
                    LinkedHashMap<String, Object> extra = new LinkedHashMap<>();
                    extra.put("changeRequestId", rowId);
                    String updatedCode = Json.str(updated.get("code"));
                    String updatedTitle = Json.str(updated.get("title"));
                    String itemLabel = updatedCode + " · " + updatedTitle;
                    AuditEntry timelineEntry = AuditEntry.of(actor.id, actor.name, "update", itemLabel)
                            .target("item", updatedId, itemLabel)
                            .project(projectId)
                            .ip(ip);
                    audit.recordDiff(timelineEntry, "计划变更 " + rowCode + " 应用时间轴调整",
                            beforeTimeline, afterTimeline, extra);
                }

                affected.add(entryItemId);
            }
            jdbc.update("UPDATE change_requests SET status = 'approved', decided_by = ?, decided_at = ?,"
                    + " updated_at = ? WHERE id = ?", actor.id, Ids.nowIso(), Ids.nowIso(), rowId);
        } else {
            String newStatus = "revise".equals(decision) ? "revise" : "rejected";
            jdbc.update("UPDATE change_requests SET status = ?, decided_by = ?, decided_at = ?, updated_at = ?"
                    + " WHERE id = ?", newStatus, actor.id, Ids.nowIso(), Ids.nowIso(), rowId);
            for (Map<String, Object> item : affectedItems(rowId)) affected.add(Json.str(item.get("id")));
        }

        String auditAction = "approve".equals(decision) ? "approve" : "reject";
        String auditDetail = "approve".equals(decision)
                ? "审批通过计划变更，应用 " + affected.size() + " 个事项"
                : ("revise".equals(decision) ? "要求修改" : "驳回") + "计划变更：" + reason;
        String targetLabel = rowCode + " · " + rowTitle;
        audit.record(AuditEntry.of(actor.id, actor.name, auditAction, targetLabel)
                .target("change_request", rowId, targetLabel)
                .project(projectId)
                .ip(ip)
                .detail(auditDetail));

        Map<String, Object> updatedDto = getChangeRequest(rowId);

        if ("approve".equals(decision)) {
            notifyApplied(row, actor, affected);
        } else if (applicantId != null && !applicantId.isEmpty() && !applicantId.equals(actor.id)) {
            notifications.notify(new NotifyInput(applicantId, "change",
                    rowCode + " " + ("revise".equals(decision) ? "需要修改" : "已被驳回"))
                    .detail(reason)
                    .linkTo("/changes?project=" + projectId + "&change=" + rowId)
                    .projectId(projectId));
        }

        return updatedDto;
    }

    /** Notify owners of every affected item plus all recursive downstream owners. */
    private void notifyApplied(Map<String, Object> row, AuthUser actor, List<String> affected) {
        String rowId = Json.str(row.get("id"));
        String rowCode = Json.str(row.get("code"));
        String rowTitle = Json.str(row.get("title"));

        List<String> roots;
        if (!affected.isEmpty()) {
            roots = affected;
        } else {
            roots = new ArrayList<>();
            for (Map<String, Object> item : affectedItems(rowId)) roots.add(Json.str(item.get("id")));
        }
        LinkedHashSet<String> all = new LinkedHashSet<>(roots);
        all.addAll(downstreamIds(roots));

        Map<String, List<Map<String, Object>>> byOwner = ownerIdsForItems(new ArrayList<>(all));
        for (Map.Entry<String, List<Map<String, Object>>> en : byOwner.entrySet()) {
            String ownerId = en.getKey();
            if (ownerId.equals(actor.id)) continue;
            List<Map<String, Object>> its = en.getValue();
            StringBuilder preview = new StringBuilder();
            int limit = Math.min(3, its.size());
            for (int i = 0; i < limit; i++) {
                if (i > 0) preview.append("、");
                preview.append(Json.str(its.get(i).get("code"))).append(" ").append(Json.str(its.get(i).get("title")));
            }
            String detail = rowTitle + " 影响 " + its.size() + " 个你负责的事项：" + preview
                    + (its.size() > 3 ? " 等" : "");
            String linkTo = "/items/" + its.get(0).get("id");
            notifications.notify(new NotifyInput(ownerId, "change", "计划变更 " + rowCode + " 已生效")
                    .detail(detail)
                    .linkTo(linkTo)
                    .projectId(Json.str(row.get("project_id"))));
        }
    }

    // ------------------------------------------------------------------ helpers

    private static String jsTrim(String s) {
        if (s == null) return "";
        int start = 0;
        int end = s.length();
        while (start < end && isJsSpace(s.charAt(start))) start++;
        while (end > start && isJsSpace(s.charAt(end - 1))) end--;
        return s.substring(start, end);
    }

    private static boolean isJsSpace(char c) {
        return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '\uFEFF';
    }
}
