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
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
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
                     c.baseline_version, c.applied_version,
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
        Integer baselineVersion = Json.intOrNull(row.get("baseline_version"));
        dto.put("baselineVersion", baselineVersion);
        dto.put("appliedVersion", Json.intOrNull(row.get("applied_version")));
        dto.put("currentVersion", currentPlanVersion(Json.str(row.get("project_id"))));
        dto.put("baselineReview", baselineReview(row));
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

    private static final String[] PLAN_FIELDS = {
            "status", "stageId", "ownerId", "reviewerId", "dueDate", "startDay", "endDay", "dependsOn"
    };

    private List<String> dependenciesOf(String itemId) {
        List<String> out = new ArrayList<>();
        for (Map<String, Object> row : jdbc.queryForList(
                "SELECT depends_on_item_id FROM item_dependencies WHERE item_id = ? ORDER BY depends_on_item_id",
                itemId)) {
            out.add(Json.str(row.get("depends_on_item_id")));
        }
        return out;
    }

    private Map<String, Object> snapshotFromRow(Map<String, Object> row) {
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
        snap.put("dependsOn", dependenciesOf(Json.str(row.get("id"))));
        return snap;
    }

    private Map<String, Object> snapshotItem(String itemId) {
        Map<String, Object> row = items.getItemRow(itemId);
        if (row == null) throw ApiException.badRequest("事项不存在：" + itemId);
        return snapshotFromRow(row);
    }

    private Map<String, Object> currentSnapshotOrNull(String itemId) {
        Map<String, Object> row = items.getItemRow(itemId);
        return row == null ? null : snapshotFromRow(row);
    }

    private int currentPlanVersion(String projectId) {
        Integer v = jdbc.queryForObject(
                "SELECT COALESCE(MAX(version), 0) FROM plan_versions WHERE project_id = ?", Integer.class, projectId);
        return v == null ? 0 : v;
    }

    /** Values in snapshots use API field names, while JSON round trips may turn lists into ArrayLists. */
    @SuppressWarnings("unchecked")
    private static Object normalizedPlanValue(Object value) {
        if (value instanceof List<?> list) {
            List<String> out = new ArrayList<>();
            for (Object o : list) if (o != null) out.add(String.valueOf(o));
            Collections.sort(out);
            return out;
        }
        return value;
    }

    /**
     * Differences between the frozen "before" snapshot and the current project plan. A newer plan
     * version alone is a difference too, even when the affected fields happen to look identical.
     */
    private List<Map<String, Object>> baselineDifferences(Map<String, Object> row) {
        List<Map<String, Object>> out = new ArrayList<>();
        Integer baseline = Json.intOrNull(row.get("baseline_version"));
        if (baseline == null) return out;
        int current = currentPlanVersion(Json.str(row.get("project_id")));
        if (current != baseline) {
            LinkedHashMap<String, Object> d = new LinkedHashMap<>();
            d.put("itemId", null);
            d.put("code", null);
            d.put("title", "计划版本");
            d.put("field", "planVersion");
            d.put("before", baseline);
            d.put("current", current);
            out.add(d);
        }
        Map<String, Object> before = Json.readMap(Json.str(row.get("before_json")));
        for (Object raw : Json.asList(before.get("items"))) {
            Map<String, Object> frozen = Json.asMap(raw);
            String itemId = Json.str(frozen.get("id"));
            if (itemId == null) itemId = Json.str(frozen.get("itemId"));
            Map<String, Object> live = currentSnapshotOrNull(itemId);
            if (live == null) {
                Map<String, Object> d = new LinkedHashMap<>();
                d.put("itemId", itemId);
                d.put("code", frozen.get("code"));
                d.put("title", frozen.get("title"));
                d.put("field", "item");
                d.put("before", "existed");
                d.put("current", null);
                out.add(d);
                continue;
            }
            for (String field : PLAN_FIELDS) {
                if (!frozen.containsKey(field)) continue;
                // Old versioned snapshots predate dependency tracking; only compare it when captured.
                if ("dependsOn".equals(field) && !frozen.containsKey("dependsOn")) continue;
                Object oldValue = normalizedPlanValue(frozen.get(field));
                Object liveValue = normalizedPlanValue(live.get(field));
                if (Objects.equals(oldValue, liveValue)) continue;
                LinkedHashMap<String, Object> d = new LinkedHashMap<>();
                d.put("itemId", itemId);
                d.put("code", frozen.get("code"));
                d.put("title", frozen.get("title"));
                d.put("field", field);
                d.put("before", oldValue);
                d.put("current", liveValue);
                out.add(d);
            }
        }
        return out;
    }

    private Map<String, Object> baselineReview(Map<String, Object> row) {
        Integer baseline = Json.intOrNull(row.get("baseline_version"));
        int current = currentPlanVersion(Json.str(row.get("project_id")));
        boolean pending = "pending".equals(Json.str(row.get("status")));
        List<Map<String, Object>> differences = baseline == null || !pending
                ? new ArrayList<>() : baselineDifferences(row);
        LinkedHashMap<String, Object> review = new LinkedHashMap<>();
        review.put("legacy", baseline == null);
        review.put("pending", pending);
        review.put("stale", pending && !differences.isEmpty());
        review.put("baselineVersion", baseline);
        review.put("currentVersion", current);
        review.put("differences", differences);
        return review;
    }

    private void lockProjectPlan(String projectId) {
        List<Map<String, Object>> projects = jdbc.queryForList(
                "SELECT id FROM projects WHERE id = ? FOR UPDATE", projectId);
        if (projects.isEmpty()) throw ApiException.notFound("项目不存在");
        // Lock all plan rows so concurrent direct edits and plan approvals serialize with this snapshot.
        jdbc.queryForList("SELECT id FROM items WHERE project_id = ? FOR UPDATE", projectId);
    }

    private static List<String> normalizeIdList(Object raw) {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        if (raw instanceof List<?> list) {
            for (Object o : list) {
                if (o instanceof String s && !s.isEmpty()) out.add(s);
            }
        }
        List<String> sorted = new ArrayList<>(out);
        Collections.sort(sorted);
        return sorted;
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

    private static boolean hasDirectedCycle(Map<String, Set<String>> graph) {
        Map<String, Integer> state = new HashMap<>();
        for (String root : graph.keySet()) {
            if (state.getOrDefault(root, 0) != 0) continue;
            Deque<String> nodes = new ArrayDeque<>();
            Deque<java.util.Iterator<String>> edges = new ArrayDeque<>();
            state.put(root, 1);
            nodes.push(root);
            edges.push(graph.getOrDefault(root, Set.of()).iterator());
            while (!nodes.isEmpty()) {
                java.util.Iterator<String> it = edges.peek();
                if (it.hasNext()) {
                    String next = it.next();
                    int st = state.getOrDefault(next, 0);
                    if (st == 1) return true;
                    if (st == 0) {
                        state.put(next, 1);
                        nodes.push(next);
                        edges.push(graph.getOrDefault(next, Set.of()).iterator());
                    }
                } else {
                    String done = nodes.pop();
                    edges.pop();
                    state.put(done, 2);
                }
            }
        }
        return false;
    }

    /**
     * Validate a set of item patches (status/owner/stage plus the complete desired upstream set)
     * against the project's current plan graph. Called both at submission and at approval.
     */
    private void validatePlanPatches(String projectId, Map<String, Map<String, Object>> patches) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, code, status FROM items WHERE project_id = ?", projectId);
        Map<String, String> statusById = new HashMap<>();
        Map<String, String> codeById = new HashMap<>();
        Map<String, Set<String>> graph = new HashMap<>();
        for (Map<String, Object> r : rows) {
            String id = Json.str(r.get("id"));
            statusById.put(id, Json.str(r.get("status")));
            codeById.put(id, Json.str(r.get("code")));
            graph.put(id, new LinkedHashSet<>());
        }
        for (Map<String, Object> r : jdbc.queryForList(
                "SELECT d.item_id, d.depends_on_item_id FROM item_dependencies d"
                        + " JOIN items i ON i.id = d.item_id WHERE i.project_id = ?", projectId)) {
            graph.computeIfAbsent(Json.str(r.get("item_id")), k -> new LinkedHashSet<>())
                    .add(Json.str(r.get("depends_on_item_id")));
        }
        Map<String, String> finalStatus = new HashMap<>(statusById);
        for (Map.Entry<String, Map<String, Object>> e : patches.entrySet()) {
            Map<String, Object> patch = e.getValue();
            if (patch.containsKey("status") && statusById.containsKey(e.getKey())) {
                finalStatus.put(e.getKey(), Json.str(patch.get("status")));
            }
        }
        for (Map.Entry<String, Map<String, Object>> e : patches.entrySet()) {
            String itemId = e.getKey();
            Map<String, Object> patch = e.getValue();
            if (patch.containsKey("ownerId")) {
                items.assertProjectMember(projectId, Json.str(patch.get("ownerId")), "负责人");
            }
            if (patch.containsKey("stageId") && patch.get("stageId") != null) {
                Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM stages WHERE id = ? AND project_id = ?",
                        Integer.class, Json.str(patch.get("stageId")), projectId);
                if (n == null || n == 0) throw ApiException.badRequest("阶段不属于该项目");
            }
            if (!patch.containsKey("dependsOnItemIds")) continue;
            if (!statusById.containsKey(itemId)) throw ApiException.badRequest("事项不存在：" + itemId);
            List<String> desired = normalizeIdList(patch.get("dependsOnItemIds"));
            Set<String> old = new LinkedHashSet<>(graph.getOrDefault(itemId, Set.of()));
            for (String dep : desired) {
                if (Objects.equals(dep, itemId)) throw ApiException.badRequest("事项不能依赖自身");
                if (!statusById.containsKey(dep)) {
                    throw ApiException.badRequest("前置依赖不存在或不属于项目：" + dep);
                }
                if ("cancelled".equals(finalStatus.get(dep)) && !old.contains(dep)) {
                    throw new ApiException(409, "invalid_transition", "已取消的事项不能作为新的前置依赖");
                }
            }
            graph.put(itemId, new LinkedHashSet<>(desired));
        }
        if (hasDirectedCycle(graph)) {
            throw new ApiException(409, "dependency_cycle", "计划中的依赖关系形成环，无法提交");
        }
    }

    private void attachPlanReviewError(List<Map<String, Object>> differences, Map<String, Object> row) {
        Map<String, Object> current = Json.asMap(row);
        LinkedHashMap<String, Object> details = new LinkedHashMap<>();
        details.put("message", "计划基线已变化，请先重新核对变更差异");
        details.put("baselineVersion", Json.intOrNull(row.get("baseline_version")));
        details.put("currentVersion", currentPlanVersion(Json.str(row.get("project_id"))));
        details.put("differences", differences);
        throw ApiException.of(409, "plan_baseline_changed", "计划基线已变化，请先重新核对变更差异", details);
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
        lockProjectPlan(projectId);
        validatePlanPatches(projectId, patches);
        int baselineVersion = currentPlanVersion(projectId);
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
            if (patch.containsKey("dependsOnItemIds")) {
                after.put("dependsOn", normalizeIdList(patch.get("dependsOnItemIds")));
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
                        + "  reason, impact, reviewers_json, baseline_version, applied_version,"
                        + "  decided_by, decided_at, created_at, updated_at)"
                        + " VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)",
                id, projectId, code, title, actor.id, Json.write(before), Json.write(after), reason, impact,
                Json.write(reviewerIds), baselineVersion, now, now);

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

    // ------------------------------------------------------------------ plan versions

    public Map<String, Object> listPlanVersions(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT pv.*, u.name AS u_name, u.short_name AS u_short,"
                        + " c.code AS change_code, c.title AS change_title"
                        + " FROM plan_versions pv"
                        + " LEFT JOIN users u ON u.id = pv.created_by"
                        + " LEFT JOIN change_requests c ON c.id = pv.change_request_id"
                        + " WHERE pv.project_id = ? ORDER BY pv.version DESC", projectId);
        List<Map<String, Object>> versions = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            LinkedHashMap<String, Object> dto = new LinkedHashMap<>();
            dto.put("id", Json.str(row.get("id")));
            dto.put("projectId", Json.str(row.get("project_id")));
            dto.put("version", Json.intOrNull(row.get("version")));
            dto.put("changeRequestId", Json.str(row.get("change_request_id")));
            dto.put("changeCode", Json.str(row.get("change_code")));
            dto.put("changeTitle", Json.str(row.get("change_title")));
            dto.put("summary", Json.readMap(Json.str(row.get("summary_json"))));
            dto.put("snapshot", Json.readList(Json.str(row.get("snapshot_json"))));
            dto.put("createdBy", userRefOf(row, "created_by", "u_name", "u_short"));
            dto.put("createdAt", Json.str(row.get("created_at")));
            versions.add(dto);
        }
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("currentVersion", currentPlanVersion(projectId));
        out.put("total", versions.size());
        out.put("versions", versions);
        return out;
    }

    private List<Map<String, Object>> planSnapshot(String projectId) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> idRow : jdbc.queryForList(
                "SELECT id FROM items WHERE project_id = ? ORDER BY code ASC, id ASC", projectId)) {
            String itemId = Json.str(idRow.get("id"));
            Map<String, Object> full = items.getItemRow(itemId);
            if (full != null) out.add(snapshotFromRow(full));
        }
        return out;
    }

    private int writePlanVersion(Map<String, Object> row, AuthUser actor, int version,
                                 List<String> affected, List<Map<String, Object>> addedDeps,
                                 List<Map<String, Object>> removedDeps) {
        String projectId = Json.str(row.get("project_id"));
        List<Map<String, Object>> snapshot = planSnapshot(projectId);
        LinkedHashMap<String, Object> summary = new LinkedHashMap<>();
        summary.put("changeRequestId", Json.str(row.get("id")));
        summary.put("code", Json.str(row.get("code")));
        summary.put("title", Json.str(row.get("title")));
        summary.put("appliedItems", affected);
        summary.put("addedDependencies", addedDeps);
        summary.put("removedDependencies", removedDeps);
        summary.put("itemCount", snapshot.size());
        jdbc.update("INSERT INTO plan_versions (id, project_id, version, change_request_id,"
                        + " snapshot_json, summary_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                Ids.newId("pv"), projectId, version, Json.str(row.get("id")),
                Json.write(snapshot), Json.write(summary), actor.id, Ids.nowIso());
        return version;
    }

    private static Map<String, Object> withPlanPatch(Map<String, Object> snapshot, Map<String, Object> patch) {
        LinkedHashMap<String, Object> after = new LinkedHashMap<>(snapshot);
        for (String field : new String[]{"status", "stageId", "ownerId", "dueDate", "startDay", "endDay"}) {
            if (patch.containsKey(field)) after.put(field, patch.get(field));
        }
        if (patch.containsKey("dependsOnItemIds")) {
            after.put("dependsOn", normalizeIdList(patch.get("dependsOnItemIds")));
        }
        return after;
    }

    private void auditDependency(AuthUser actor, String projectId, String ip, String itemId, String depId,
                                 String itemCode, String depCode, String changeCode, boolean added) {
        String actionWord = added ? "新增前置依赖" : "移除前置依赖";
        String label = itemCode + " 依赖 " + depCode;
        AuditEntry entry = AuditEntry.of(actor.id, actor.name, "update", label)
                .target("item_dependency", itemId + "->" + depId, label)
                .project(projectId)
                .ip(ip)
                .detail("计划变更 " + changeCode + " " + actionWord);
        audit.record(entry);
    }

    private void replaceDependencies(AuthUser actor, String projectId, String rowId, String rowCode,
                                    String itemId, String itemCode, Map<String, Object> patch,
                                    Map<String, String> codeById, String ip,
                                    List<Map<String, Object>> addedOut, List<Map<String, Object>> removedOut) {
        if (!patch.containsKey("dependsOnItemIds")) return;
        LinkedHashSet<String> desired = new LinkedHashSet<>(normalizeIdList(patch.get("dependsOnItemIds")));
        LinkedHashSet<String> current = new LinkedHashSet<>(dependenciesOf(itemId));
        for (String depId : current) {
            if (desired.contains(depId)) continue;
            jdbc.update("DELETE FROM item_dependencies WHERE item_id = ? AND depends_on_item_id = ?",
                    itemId, depId);
            LinkedHashMap<String, Object> pair = new LinkedHashMap<>();
            pair.put("itemId", itemId);
            pair.put("dependsOnItemId", depId);
            removedOut.add(pair);
            auditDependency(actor, projectId, ip, itemId, depId, itemCode,
                    codeById.getOrDefault(depId, depId), rowCode, false);
        }
        for (String depId : desired) {
            if (current.contains(depId)) continue;
            jdbc.update("INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at)"
                    + " VALUES (?, ?, ?)", itemId, depId, Ids.nowIso());
            LinkedHashMap<String, Object> pair = new LinkedHashMap<>();
            pair.put("itemId", itemId);
            pair.put("dependsOnItemId", depId);
            addedOut.add(pair);
            auditDependency(actor, projectId, ip, itemId, depId, itemCode,
                    codeById.getOrDefault(depId, depId), rowCode, true);
        }
    }

    /**
     * Re-read the project plan into a pending application: the applicant (or an owner) confirms
     * the intended field/dependency edits against the newest baseline. Old decisions are kept.
     */
    @Transactional
    public Map<String, Object> rebaseChangeRequest(AuthUser actor, String idOrCode,
                                                   Map<String, Object> project, String ip) {
        Map<String, Object> probe = getChangeRow(idOrCode);
        String projectId = Json.str(probe.get("project_id"));
        if (!Objects.equals(projectId, Json.str(project.get("id")))) {
            throw ApiException.notFound("变更申请不存在");
        }
        lockProjectPlan(projectId);
        String rowId = Json.str(probe.get("id"));
        Map<String, Object> row = getChangeRow(rowId);
        String applicantId = Json.str(row.get("applicant_id"));
        String role = items.getProjectRole(projectId, actor.id);
        if (!Objects.equals(applicantId, actor.id) && !"owner".equals(role)) {
            throw ApiException.forbidden("只有申请人或项目 owner 可以重新核对变更");
        }
        if (!"pending".equals(Json.str(row.get("status")))) {
            throw ApiException.conflict("只有待审批的变更可以重新核对基线");
        }
        Map<String, Object> oldAfter = Json.readMap(Json.str(row.get("after_json")));
        Map<String, Map<String, Object>> patches = new LinkedHashMap<>();
        for (Object raw : Json.asList(oldAfter.get("items"))) {
            Map<String, Object> entry = Json.asMap(raw);
            Object rawPatch = entry.get("changes");
            if (rawPatch == null) continue;
            String itemId = Json.str(entry.get("itemId"));
            if (itemId != null) patches.put(itemId, Json.asMap(rawPatch));
        }
        if (patches.isEmpty()) throw ApiException.badRequest("变更没有可重新核对的明细");
        for (String itemId : patches.keySet()) {
            Map<String, Object> item = items.getItemRow(itemId);
            if (item == null || !Objects.equals(projectId, Json.str(item.get("project_id")))) {
                throw new ApiException(409, "plan_baseline_changed", "变更涉及的事项已不存在，请重新发起变更");
            }
        }
        validatePlanPatches(projectId, patches);

        List<Map<String, Object>> beforeItems = new ArrayList<>();
        List<Map<String, Object>> afterItems = new ArrayList<>();
        List<String> rootIds = new ArrayList<>();
        for (Map.Entry<String, Map<String, Object>> e : patches.entrySet()) {
            Map<String, Object> snapshot = snapshotItem(e.getKey());
            beforeItems.add(snapshot);
            rootIds.add(e.getKey());
            Map<String, Object> merged = withPlanPatch(snapshot, e.getValue());
            LinkedHashMap<String, Object> entry = new LinkedHashMap<>();
            entry.put("itemId", snapshot.get("id"));
            entry.put("code", snapshot.get("code"));
            entry.put("title", snapshot.get("title"));
            entry.put("changes", e.getValue());
            entry.put("after", merged);
            afterItems.add(entry);
        }
        int downstreamCount = downstreamIds(rootIds).size();
        List<String> codes = new ArrayList<>();
        for (Map<String, Object> snap : beforeItems) codes.add(Json.str(snap.get("code")));
        LinkedHashMap<String, Object> before = new LinkedHashMap<>();
        before.put("items", beforeItems);
        before.put("text", "当前影响 " + beforeItems.size() + " 个事项：" + String.join("、", codes));
        LinkedHashMap<String, Object> after = new LinkedHashMap<>();
        after.put("items", afterItems);
        after.put("text", "计划调整 " + afterItems.size() + " 个事项"
                + (downstreamCount == 0 ? "" : "，并联动 " + downstreamCount + " 个下游事项"));
        String impact = "影响 " + beforeItems.size() + " 个事项，联动下游 " + downstreamCount + " 个事项";
        int newVersion = currentPlanVersion(projectId);
        Integer oldBaseline = Json.intOrNull(row.get("baseline_version"));
        String now = Ids.nowIso();
        jdbc.update("UPDATE change_requests SET before_json = ?, after_json = ?, impact = ?,"
                        + " baseline_version = ?, updated_at = ? WHERE id = ?",
                Json.write(before), Json.write(after), impact, newVersion, now, rowId);
        String label = Json.str(row.get("code")) + " · " + Json.str(row.get("title"));
        audit.record(AuditEntry.of(actor.id, actor.name, "update", label)
                .target("change_request", rowId, label).project(projectId).ip(ip)
                .detail("重新核对计划变更基线：版本 " + (oldBaseline == null ? "旧版" : oldBaseline)
                        + " → " + newVersion + "，涉及 " + patches.size() + " 个事项"));
        return getChangeRequest(rowId);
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
        String rowId = Json.str(row.get("id"));
        // Must serialize before re-reading the row: another approver may have decided while we waited.
        lockProjectPlan(projectId);
        row = getChangeRow(rowId);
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
        String rowCode = Json.str(row.get("code"));
        String rowTitle = Json.str(row.get("title"));
        String applicantId = Json.str(row.get("applicant_id"));
        List<Map<String, Object>> addedDeps = new ArrayList<>();
        List<Map<String, Object>> removedDeps = new ArrayList<>();
        Map<String, String> codeById = new HashMap<>();
        for (Map<String, Object> codeRow : jdbc.queryForList(
                "SELECT id, code FROM items WHERE project_id = ?", projectId)) {
            codeById.put(Json.str(codeRow.get("id")), Json.str(codeRow.get("code")));
        }
        int newVersion = 0;

        if ("approve".equals(decision)) {
            Integer baseline = Json.intOrNull(row.get("baseline_version"));
            if (baseline != null) {
                List<Map<String, Object>> differences = baselineDifferences(row);
                if (!differences.isEmpty()) {
                    LinkedHashMap<String, Object> details = new LinkedHashMap<>();
                    details.put("message", "计划基线已变化，请先重新核对变更差异");
                    details.put("baselineVersion", baseline);
                    details.put("currentVersion", currentPlanVersion(projectId));
                    details.put("differences", differences);
                    throw ApiException.of(409, "plan_baseline_changed",
                            "计划基线已变化，请先重新核对变更差异", details);
                }
            }
            // Validate the complete resulting graph before the first item write; any failure rolls back.
            Map<String, Map<String, Object>> patches = new LinkedHashMap<>();
            for (Object rawEntry : afterEntries) {
                Map<String, Object> entry = Json.asMap(rawEntry);
                Object rawPatch = entry.get("changes");
                if (rawPatch == null) continue;
                patches.put(Json.str(entry.get("itemId")), Json.asMap(rawPatch));
            }
            validatePlanPatches(projectId, patches);
            newVersion = currentPlanVersion(projectId) + 1;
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

                replaceDependencies(actor, projectId, rowId, rowCode, entryItemId,
                        Json.str(updated.get("code")), patch, codeById, ip, addedDeps, removedDeps);
                affected.add(entryItemId);
            }
            String now = Ids.nowIso();
            jdbc.update("UPDATE change_requests SET status = 'approved', applied_version = ?, decided_by = ?,"
                    + " decided_at = ?, updated_at = ? WHERE id = ?", newVersion, actor.id, now, now, rowId);
            writePlanVersion(row, actor, newVersion, new ArrayList<>(affected), addedDeps, removedDeps);
        } else {
            String newStatus = "revise".equals(decision) ? "revise" : "rejected";
            jdbc.update("UPDATE change_requests SET status = ?, decided_by = ?, decided_at = ?, updated_at = ?"
                    + " WHERE id = ?", newStatus, actor.id, Ids.nowIso(), Ids.nowIso(), rowId);
            for (Map<String, Object> item : affectedItems(rowId)) affected.add(Json.str(item.get("id")));
        }

        String auditAction = "approve".equals(decision) ? "approve" : "reject";
        String auditDetail = "approve".equals(decision)
                ? "审批通过计划变更，应用 " + affected.size() + " 个事项，生成计划版本 V" + newVersion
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
