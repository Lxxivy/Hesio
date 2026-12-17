package com.hesio.api.items;

import com.hesio.common.ApiException;
import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import com.hesio.common.ProjectAccessService;
import org.springframework.dao.DataAccessException;
import org.springframework.core.io.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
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

/**
 * Items domain service — port of modules/items/service.ts.
 *
 * <p>Input maps use the legacy camelCase field names. {@link #updateItem} treats a key as
 * "provided" when it is present in the map (even when its value is {@code null}), mirroring
 * the legacy {@code input.x !== undefined} checks. Callers must therefore only include keys
 * they really want to change.</p>
 */
@Service
public class ItemsService {

    private static final String ITEM_SELECT =
            "SELECT i.*, "
                    + "s.stage_key AS st_key, s.name AS st_name, s.sort_order AS st_order, "
                    + "s.start_date AS st_start, s.end_date AS st_end, "
                    + "p.code AS parent_code, p.title AS parent_title, p.status AS parent_status, p.type AS parent_type, "
                    + "o.id AS u_owner_id, o.name AS u_owner_name, o.short_name AS u_owner_short, "
                    + "rv.id AS u_reviewer_id, rv.name AS u_reviewer_name, rv.short_name AS u_reviewer_short "
                    + "FROM items i "
                    + "LEFT JOIN stages s ON s.id = i.stage_id "
                    + "LEFT JOIN items p ON p.id = i.parent_id "
                    + "LEFT JOIN users o ON o.id = i.owner_id "
                    + "LEFT JOIN users rv ON rv.id = i.reviewer_id";

    private final JdbcTemplate jdbc;
    private final AuditService audit;
    private final NotificationsService notifications;
    private final ProjectAccessService access;
    private final DeliverableStorage deliverableStorage;

    public ItemsService(JdbcTemplate jdbc, AuditService audit, NotificationsService notifications,
                        ProjectAccessService access, DeliverableStorage deliverableStorage) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.notifications = notifications;
        this.access = access;
        this.deliverableStorage = deliverableStorage;
    }

    // -----------------------------------------------------------------------
    // Reads and access control
    // -----------------------------------------------------------------------

    /** Full ITEM_SELECT row (snake_case columns + aliases), or null. */
    public Map<String, Object> getItemRow(String itemId) {
        List<Map<String, Object>> rows = jdbc.queryForList(ITEM_SELECT + " WHERE i.id = ?", itemId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    public Map<String, Object> getProjectLike(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, project_key, current_stage, status FROM projects WHERE id = ?", projectId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /** 所有事项写路径（更新、阻塞、验收、成果、依赖、委派）共用 FR-12 归档保护。 */
    public void assertProjectWritable(String projectId) {
        access.assertProjectWritable(projectId);
    }

    public Map<String, Object> getItemDto(String itemId) {
        Map<String, Object> row = getItemRow(itemId);
        return row == null ? null : toItemDto(row);
    }

    public Map<String, Object> requireItem(String itemId) {
        Map<String, Object> row = getItemRow(itemId);
        if (row == null) throw ApiException.notFound("事项不存在");
        return row;
    }

    public String getProjectRole(String projectId, String userId) {
        if (projectId == null || userId == null) return null;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);
        return rows.isEmpty() ? null : Json.str(rows.get(0).get("role"));
    }

    /** Resolve an item and enforce the caller's project role in one step. Returns the raw row. */
    public Map<String, Object> requireItemAccess(String itemId, String userId, List<String> roles) {
        Map<String, Object> row = getItemRow(itemId);
        if (row == null) throw ApiException.notFound("事项不存在");
        String role = getProjectRole(Json.str(row.get("project_id")), userId);
        if (role == null) throw ApiException.forbidden("你不是该项目成员，无权访问");
        if (!roles.contains(role)) throw ApiException.forbidden("当前项目角色无权执行此操作");
        // WRITE_ROLES 仅 owner/member；只读调用（含 viewer）不受归档影响。
        if (!roles.isEmpty() && !roles.contains("viewer")
                && roles.stream().anyMatch(ProjectAccessService.WRITE_ROLES::contains)) {
            access.assertProjectWritable(Json.str(row.get("project_id")));
        }
        return row;
    }

    public void assertProjectMember(String projectId, String userId, String field) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);
        if (rows.isEmpty()) throw ApiException.badRequest(field + "必须是项目成员");
    }

    private void assertStageInProject(String projectId, String stageId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT 1 FROM stages WHERE id = ? AND project_id = ?", stageId, projectId);
        if (rows.isEmpty()) throw ApiException.badRequest("阶段不属于该项目");
    }

    /**
     * FR-03：直接上级必须存在且属于同一项目；只允许单父级，禁止把自己或自己的后代设为上级。
     * 校验沿候选上级的父链回溯（防御已有脏数据成环），更新/创建事务内执行。
     */
    private void assertValidParent(String projectId, String itemId, String parentId) {
        if (parentId == null) return;
        if (parentId.equals(itemId)) {
            throw new ApiException(409, "hierarchy_cycle", "事项不能成为自己的上级");
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, project_id, parent_id FROM items WHERE id = ?", parentId);
        if (rows.isEmpty()) throw ApiException.badRequest("上级事项不存在：" + parentId);
        if (!Objects.equals(Json.str(rows.get(0).get("project_id")), projectId)) {
            throw ApiException.badRequest("上级事项必须属于同一项目");
        }
        Set<String> visited = new HashSet<>();
        visited.add(itemId);
        String cursor = parentId;
        while (cursor != null) {
            if (!visited.add(cursor)) {
                throw new ApiException(409, "hierarchy_cycle", "不能把事项挂到自己的下级，事项层级不能形成环");
            }
            List<Map<String, Object>> chain = jdbc.queryForList(
                    "SELECT parent_id FROM items WHERE id = ?", cursor);
            if (chain.isEmpty()) break;
            cursor = Json.str(chain.get(0).get("parent_id"));
        }
    }

    // -----------------------------------------------------------------------
    // DTO conversion
    // -----------------------------------------------------------------------

    private static Map<String, Object> userRef(String id, String name, String shortName) {
        if (id == null || id.isEmpty() || name == null || name.isEmpty()
                || shortName == null || shortName.isEmpty()) return null;
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("name", name);
        m.put("shortName", shortName);
        return m;
    }

    private Map<String, Object> deliverableDto(Map<String, Object> d) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", d.get("id"));
        m.put("version", d.get("version"));
        m.put("name", d.get("name"));
        m.put("size", d.get("size"));
        m.put("uploadedBy", userRef(Json.str(d.get("uploaded_by")), Json.str(d.get("u_name")), Json.str(d.get("u_short"))));
        m.put("uploadedAt", d.get("uploaded_at"));
        m.put("status", d.get("status"));
        m.put("notes", d.get("notes"));
        Object originalName = d.get("file_original_name");
        boolean hasFile = originalName != null && !Json.str(originalName).isEmpty();
        m.put("hasFile", hasFile);
        m.put("fileName", hasFile ? originalName : null);
        m.put("fileSize", hasFile ? d.get("file_size") : null);
        m.put("mimeType", hasFile ? d.get("file_mime_type") : null);
        m.put("sha256", hasFile ? d.get("file_sha256") : null);
        return m;
    }

    private List<Map<String, Object>> itemRefs(String sql, String itemId) {
        List<Map<String, Object>> rows = jdbc.queryForList(sql, itemId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("id", r.get("id"));
            m.put("code", r.get("code"));
            m.put("title", r.get("title"));
            m.put("status", r.get("status"));
            m.put("type", r.get("type"));
            out.add(m);
        }
        return out;
    }

    /** Row -> camelCase ItemDto (with nested acceptance / deliverables / deps). */
    public Map<String, Object> toItemDto(Map<String, Object> row) {
        String id = Json.str(row.get("id"));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("id", id);
        out.put("code", row.get("code"));
        out.put("title", row.get("title"));
        out.put("type", row.get("type"));
        out.put("status", row.get("status"));
        out.put("projectId", row.get("project_id"));
        out.put("stageId", row.get("stage_id"));

        String stName = Json.str(row.get("st_name"));
        if (stName != null) {
            LinkedHashMap<String, Object> st = new LinkedHashMap<>();
            st.put("id", row.get("stage_id") == null ? "" : row.get("stage_id"));
            st.put("key", row.get("st_key") == null ? "" : row.get("st_key"));
            st.put("name", stName);
            Integer order = Json.intOrNull(row.get("st_order"));
            st.put("order", order == null ? 0 : order);
            st.put("startDate", row.get("st_start"));
            st.put("endDate", row.get("st_end"));
            out.put("stage", st);
        } else {
            out.put("stage", null);
        }
        String parentId = Json.str(row.get("parent_id"));
        out.put("parentId", parentId);
        Map<String, Object> parent = null;
        if (hasValue(parentId) && row.get("parent_code") != null) {
            LinkedHashMap<String, Object> p = new LinkedHashMap<>();
            p.put("id", parentId);
            p.put("code", row.get("parent_code"));
            p.put("title", row.get("parent_title"));
            p.put("status", row.get("parent_status"));
            p.put("type", row.get("parent_type"));
            parent = p;
        }
        out.put("parent", parent);

        out.put("owner", userRef(Json.str(row.get("owner_id")), Json.str(row.get("u_owner_name")), Json.str(row.get("u_owner_short"))));
        out.put("reviewer", userRef(Json.str(row.get("reviewer_id")), Json.str(row.get("u_reviewer_name")), Json.str(row.get("u_reviewer_short"))));

        // collaborators: keep the order stored in collaborator_ids
        List<Object> rawCollaborators = Json.readList(Json.str(row.get("collaborator_ids")));
        List<Map<String, Object>> collaborators = new ArrayList<>();
        if (!rawCollaborators.isEmpty()) {
            List<Object> collaboratorIds = new ArrayList<>();
            for (Object c : rawCollaborators) {
                if (c != null) collaboratorIds.add(c);
            }
            if (!collaboratorIds.isEmpty()) {
                String placeholders = String.join(",", Collections.nCopies(collaboratorIds.size(), "?"));
                List<Map<String, Object>> userRows = jdbc.queryForList(
                        "SELECT id, name, short_name FROM users WHERE id IN (" + placeholders + ")",
                        collaboratorIds.toArray());
                Map<String, Map<String, Object>> byId = new HashMap<>();
                for (Map<String, Object> u : userRows) byId.put(Json.str(u.get("id")), u);
                for (Object c : rawCollaborators) {
                    Map<String, Object> u = byId.get(Json.str(c));
                    if (u != null) {
                        collaborators.add(userRef(Json.str(u.get("id")), Json.str(u.get("name")), Json.str(u.get("short_name"))));
                    }
                }
            }
        }
        out.put("collaborators", collaborators);
        out.put("startDay", Json.intOrNull(row.get("start_day")));
        out.put("endDay", Json.intOrNull(row.get("end_day")));
        out.put("dueDate", row.get("due_date"));
        out.put("blocked", Json.bool(row.get("blocked")));
        out.put("blockReason", row.get("block_reason"));
        out.put("waitingOn", Json.bool(row.get("blocked")) ? row.get("waiting_on") : null);
        out.put("releaseCondition", Json.bool(row.get("blocked")) ? row.get("block_release_condition") : null);
        out.put("cancelReason", row.get("cancel_reason"));
        out.put("cancelledAt", row.get("cancelled_at"));
        String cancelledBy = Json.str(row.get("cancelled_by"));
        Map<String, Object> cancelActor = null;
        if (hasValue(cancelledBy)) {
            List<Map<String, Object>> who = jdbc.queryForList(
                    "SELECT id, name, short_name FROM users WHERE id = ?", cancelledBy);
            if (!who.isEmpty()) {
                Map<String, Object> u = who.get(0);
                cancelActor = userRef(Json.str(u.get("id")), Json.str(u.get("name")), Json.str(u.get("short_name")));
            }
        }
        out.put("cancelledBy", cancelActor);
        out.put("reopenedAt", row.get("reopened_at"));
        out.put("tags", Json.readList(Json.str(row.get("tags"))));
        out.put("description", row.get("description"));

        List<Map<String, Object>> acceptanceRows = jdbc.queryForList(
                "SELECT id, item_id, text, done, sort_order FROM item_acceptance WHERE item_id = ? ORDER BY sort_order ASC, id ASC",
                id);

        // "last handled by" comes from the append-only audit trail (latest row wins)
        Map<String, Map<String, Object>> doneBy = new HashMap<>();
        if (!acceptanceRows.isEmpty()) {
            List<Object> acceptanceIds = new ArrayList<>();
            for (Map<String, Object> r : acceptanceRows) acceptanceIds.add(r.get("id"));
            String placeholders = String.join(",", Collections.nCopies(acceptanceIds.size(), "?"));
            List<Map<String, Object>> auditRows = jdbc.queryForList(
                    "SELECT a.target_id, a.actor_id, u.name, u.short_name "
                            + "FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id "
                            + "WHERE a.target_type = 'acceptance' AND a.target_id IN (" + placeholders + ") "
                            + "ORDER BY a.created_at ASC, a.id ASC",
                    acceptanceIds.toArray());
            for (Map<String, Object> r : auditRows) {
                String actorId = Json.str(r.get("actor_id"));
                String nm = Json.str(r.get("name"));
                String sn = Json.str(r.get("short_name"));
                if (actorId == null || actorId.isEmpty() || nm == null || nm.isEmpty()
                        || sn == null || sn.isEmpty()) continue;
                LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
                ref.put("id", actorId);
                ref.put("name", nm);
                ref.put("shortName", sn);
                doneBy.put(Json.str(r.get("target_id")), ref);
            }
        }

        List<Map<String, Object>> acceptance = new ArrayList<>();
        for (Map<String, Object> r : acceptanceRows) {
            LinkedHashMap<String, Object> a = new LinkedHashMap<>();
            a.put("id", r.get("id"));
            a.put("text", r.get("text"));
            a.put("done", Json.bool(r.get("done")));
            Integer order = Json.intOrNull(r.get("sort_order"));
            a.put("order", order == null ? 0 : order);
            a.put("doneBy", doneBy.get(Json.str(r.get("id"))));
            acceptance.add(a);
        }
        out.put("acceptance", acceptance);

        List<Map<String, Object>> deliverableRows = jdbc.queryForList(
                "SELECT d.*, u.name AS u_name, u.short_name AS u_short, "
                        + "f.original_name AS file_original_name, f.mime_type AS file_mime_type, "
                        + "f.file_size AS file_size, f.sha256 AS file_sha256 "
                        + "FROM item_deliverables d LEFT JOIN users u ON u.id = d.uploaded_by "
                        + "LEFT JOIN item_deliverable_files f ON f.deliverable_id = d.id "
                        + "WHERE d.item_id = ? ORDER BY d.created_at ASC, d.id ASC",
                id);
        List<Map<String, Object>> deliverables = new ArrayList<>();
        for (Map<String, Object> d : deliverableRows) deliverables.add(deliverableDto(d));
        out.put("deliverables", deliverables);

        out.put("dependsOn", itemRefs(
                "SELECT i.id, i.code, i.title, i.status, i.type FROM item_dependencies d "
                        + "JOIN items i ON i.id = d.depends_on_item_id WHERE d.item_id = ? ORDER BY i.code ASC",
                id));
        out.put("downstream", itemRefs(
                "SELECT i.id, i.code, i.title, i.status, i.type FROM item_dependencies d "
                        + "JOIN items i ON i.id = d.item_id WHERE d.depends_on_item_id = ? ORDER BY i.code ASC",
                id));
        List<Map<String, Object>> unmet = unmetUpstream(id);
        out.put("dependenciesMet", unmet.isEmpty());
        out.put("unmetDependencies", unmet);
        out.put("children", itemRefs(
                "SELECT id, code, title, status, type FROM items WHERE parent_id = ? ORDER BY position ASC, code ASC",
                id));
        out.put("createdAt", row.get("created_at"));
        out.put("updatedAt", row.get("updated_at"));
        return out;
    }

    // -----------------------------------------------------------------------
    // Listing
    // -----------------------------------------------------------------------

    public record Where(String sql, List<Object> params) {}

    private static String s(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    private Where buildItemWhere(Map<String, Object> filters) {
        List<String> where = new ArrayList<>();
        List<Object> params = new ArrayList<>();
        String v;
        if ((v = s(filters.get("projectId"))) != null && !v.isEmpty()) {
            where.add("i.project_id = ?");
            params.add(v);
        }
        if ((v = s(filters.get("status"))) != null && !v.isEmpty()) {
            where.add("i.status = ?");
            params.add(v);
        }
        if ((v = s(filters.get("type"))) != null && !v.isEmpty()) {
            where.add("i.type = ?");
            params.add(v);
        }
        if ((v = s(filters.get("ownerId"))) != null && !v.isEmpty()) {
            where.add("i.owner_id = ?");
            params.add(v);
        }
        if ((v = s(filters.get("stageId"))) != null && !v.isEmpty()) {
            where.add("i.stage_id = ?");
            params.add(v);
        }
        if (filters.get("blocked") != null) {
            where.add("i.blocked = ?");
            params.add(Json.bool(filters.get("blocked")) ? 1 : 0);
        }
        if ((v = s(filters.get("q"))) != null && !v.isEmpty()) {
            where.add("(i.title LIKE ? OR i.code LIKE ? OR i.description LIKE ?)");
            String like = "%" + v + "%";
            params.add(like);
            params.add(like);
            params.add(like);
        }
        return new Where(where.isEmpty() ? "1 = 1" : String.join(" AND ", where), params);
    }

    private static int pageOf(Map<String, Object> filters) {
        Integer p = Json.intOrNull(filters.get("page"));
        return p == null || p < 1 ? 1 : p;
    }

    private static int pageSizeOf(Map<String, Object> filters, int def) {
        Integer ps = Json.intOrNull(filters.get("pageSize"));
        return ps == null || ps < 1 ? def : ps;
    }

    private Map<String, Object> runItemList(Where w, int page, int pageSize) {
        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS total FROM items i WHERE " + w.sql, w.params.toArray());
        long total = 0;
        if (!countRows.isEmpty() && countRows.get(0).get("total") instanceof Number n) total = n.longValue();

        List<Object> args = new ArrayList<>(w.params);
        args.add(pageSize);
        args.add((page - 1) * pageSize);
        List<Map<String, Object>> rows = jdbc.queryForList(
                ITEM_SELECT + " WHERE " + w.sql
                        + " ORDER BY i.position ASC, i.created_at ASC, i.code ASC LIMIT ? OFFSET ?",
                args.toArray());
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> r : rows) items.add(toItemDto(r));

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("total", total);
        out.put("items", items);
        out.put("page", page);
        out.put("pageSize", pageSize);
        return out;
    }

    /** Paginated item list scoped to a single project. */
    public Map<String, Object> listProjectItems(String projectId, Map<String, Object> filters) {
        Map<String, Object> f = filters == null ? new LinkedHashMap<>() : new LinkedHashMap<>(filters);
        f.put("projectId", projectId);
        return runItemList(buildItemWhere(f), pageOf(f), pageSizeOf(f, 20));
    }

    /** Paginated item list across every project the user is a member of. */
    public Map<String, Object> listItemsForUser(String userId, Map<String, Object> filters) {
        Map<String, Object> f = filters == null ? new LinkedHashMap<>() : filters;
        Where w = buildItemWhere(f);
        int page = pageOf(f);
        int pageSize = pageSizeOf(f, 50);
        String join = "JOIN project_members pm ON pm.project_id = i.project_id AND pm.user_id = ?";

        List<Object> countArgs = new ArrayList<>();
        countArgs.add(userId);
        countArgs.addAll(w.params);
        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS total FROM items i " + join + " WHERE " + w.sql, countArgs.toArray());
        long total = 0;
        if (!countRows.isEmpty() && countRows.get(0).get("total") instanceof Number n) total = n.longValue();

        List<Object> args = new ArrayList<>(countArgs);
        args.add(pageSize);
        args.add((page - 1) * pageSize);
        List<Map<String, Object>> rows = jdbc.queryForList(
                ITEM_SELECT + " " + join + " WHERE " + w.sql
                        + " ORDER BY i.position ASC, i.created_at ASC, i.code ASC LIMIT ? OFFSET ?",
                args.toArray());
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> r : rows) items.add(toItemDto(r));

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("total", total);
        out.put("items", items);
        out.put("page", page);
        out.put("pageSize", pageSize);
        return out;
    }

    // -----------------------------------------------------------------------
    // State machine
    // -----------------------------------------------------------------------

    public static final Map<String, List<String>> ALLOWED_TRANSITIONS = Map.of(
            "draft", List.of("todo"),
            "todo", List.of("doing"),
            "doing", List.of("review"),
            "review", List.of("done", "doing"),
            "done", List.of());

    /**
     * Validate a status transition. Illegal transitions are a 409 conflict;
     * rejecting a review back to doing requires a reason (400).
     * Returns the audit action used for the transition.
     */
    public String assertStatusTransition(String from, String to, String reason) {
        List<String> allowed = ALLOWED_TRANSITIONS.getOrDefault(from == null ? "" : from, List.of());
        if (!allowed.contains(to)) {
            throw new ApiException(409, "invalid_transition", "不允许的状态流转：" + from + " → " + to);
        }
        if ("review".equals(from) && "doing".equals(to) && (reason == null || reason.trim().isEmpty())) {
            throw ApiException.badRequest("驳回时必须填写原因");
        }
        if ("review".equals(from) && "done".equals(to)) return "accept";
        if ("review".equals(from) && "doing".equals(to)) return "reject";
        return "update";
    }

    /** FR-08：取消为终态，已取消事项仅可查看，不能再推进、阻塞、验收、追加交付或调整依赖。 */
    public void assertNotCancelled(Map<String, Object> item) {
        if ("cancelled".equals(Json.str(item.get("status")))) {
            throw new ApiException(409, "invalid_transition", "事项已取消，仅可查看，不能再修改或推进");
        }
    }

    /** FR-08：尚未完成的前置事项。已取消且保留的依赖也视为未满足，需由负责人移除或重开。 */
    public List<Map<String, Object>> unmetUpstream(String itemId) {
        return itemRefs(
                "SELECT i.id, i.code, i.title, i.status, i.type FROM item_dependencies d "
                        + "JOIN items i ON i.id = d.depends_on_item_id "
                        + "WHERE d.item_id = ? AND i.status <> 'done' ORDER BY i.code ASC, i.id ASC",
                itemId);
    }

    /** 直接依赖当前事项的下游（包含负责人 id，便于处置通知）。 */
    private List<Map<String, Object>> directDownstream(String itemId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT i.id, i.code, i.title, i.status, i.type, i.owner_id FROM item_dependencies d "
                        + "JOIN items i ON i.id = d.item_id WHERE d.depends_on_item_id = ? "
                        + "ORDER BY i.code ASC, i.id ASC", itemId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("id", r.get("id"));
            m.put("code", r.get("code"));
            m.put("title", r.get("title"));
            m.put("status", r.get("status"));
            m.put("type", r.get("type"));
            m.put("ownerId", r.get("owner_id"));
            out.add(m);
        }
        return out;
    }

    /**
     * FR-08 取消：仅待开始/进行中可取消，必须填写原因。默认解除直接下游对当前事项的依赖边，
     * 保证下游不会永久等待已取消事项；也可显式 retain 以保留历史关系（此时该依赖仍阻止下游开始）。
     * 取消会清空阻塞快照，保留验收/交付物历史，整项操作在事务内留痕并通知干系人。
     */
    @Transactional
    public Map<String, Object> cancelItem(AuthUser actor, Map<String, Object> item, String reason,
                                          String downstreamAction, String ip) {
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        String title = Json.str(item.get("title"));
        String fromStatus = Json.str(item.get("status"));
        if (!"todo".equals(fromStatus) && !"doing".equals(fromStatus)) {
            throw new ApiException(409, "invalid_transition", "仅待开始或进行中的事项可以取消，当前状态：" + fromStatus);
        }
        List<Map<String, Object>> affected = directDownstream(itemId);
        boolean retain = "retain".equals(downstreamAction);
        int detached = 0;
        if (!retain) {
            detached = jdbc.update("DELETE FROM item_dependencies WHERE depends_on_item_id = ?", itemId);
        }
        String now = Ids.nowIso();
        jdbc.update("UPDATE items SET status = 'cancelled', blocked = 0, block_reason = NULL, waiting_on = NULL, block_release_condition = NULL, "
                        + "cancel_reason = ?, cancelled_at = ?, cancelled_by = ?, reopened_at = NULL, updated_at = ? "
                        + "WHERE id = ?", reason, now, actor.id, now, itemId);
        Map<String, Object> updated = requireItem(itemId);
        Map<String, Object> after = itemState(updated);
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("reason", reason);
        extra.put("downstreamAction", retain ? "retain" : "detach");
        extra.put("dependenciesDetached", detached);
        extra.put("affectedDownstream", affected);
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "cancel", code + " · " + title)
                        .target("item", itemId, code + " · " + title)
                        .project(projectId).ip(ip),
                "取消事项（" + fromStatus + " → cancelled）；原因：" + reason, itemState(item), after, extra);
        Map<String, Object> dto = toItemDto(updated);
        dto.put("downstreamAction", retain ? "retain" : "detach");
        dto.put("dependenciesDetached", detached);
        dto.put("affectedDownstream", affected);
        notifications.notifyItemLifecycle(actor, dto, true, reason, affected);
        return dto;
    }

    /**
     * FR-08 重开：仅已完成可重开，必须填写原因；回到待开始并清空取消/阻塞快照。
     * 响应附带最新依赖评估（unmetDependencies / dependenciesMet）与受影响下游，重新开始仍受前置完成约束。
     */
    @Transactional
    public Map<String, Object> reopenItem(AuthUser actor, Map<String, Object> item, String reason, String ip) {
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        String title = Json.str(item.get("title"));
        String fromStatus = Json.str(item.get("status"));
        if (!"done".equals(fromStatus)) {
            throw new ApiException(409, "invalid_transition", "仅已完成的事项可以重开，当前状态：" + fromStatus);
        }
        List<Map<String, Object>> affected = directDownstream(itemId);
        String now = Ids.nowIso();
        jdbc.update("UPDATE items SET status = 'todo', blocked = 0, block_reason = NULL, waiting_on = NULL, block_release_condition = NULL, "
                        + "cancel_reason = NULL, cancelled_at = NULL, cancelled_by = NULL, reopened_at = ?, updated_at = ? "
                        + "WHERE id = ?", now, now, itemId);
        Map<String, Object> updated = requireItem(itemId);
        Map<String, Object> dto = toItemDto(updated);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> unmet = (List<Map<String, Object>>) dto.get("unmetDependencies");
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("reason", reason);
        extra.put("dependenciesMet", unmet == null || unmet.isEmpty());
        extra.put("unmetDependencies", unmet);
        extra.put("affectedDownstream", affected);
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "reopen", code + " · " + title)
                        .target("item", itemId, code + " · " + title)
                        .project(projectId).ip(ip),
                "重开事项（done → todo）；原因：" + reason, itemState(item), itemState(updated), extra);
        dto.put("affectedDownstream", affected);
        notifications.notifyItemLifecycle(actor, dto, false, reason, affected);
        return dto;
    }

    // -----------------------------------------------------------------------
    // Dependency helpers
    // -----------------------------------------------------------------------

    /** True when adding {@code itemId -> dependsOnItemId} would close a dependency cycle. */
    public boolean wouldCreateCycle(String itemId, String dependsOnItemId) {
        if (Objects.equals(itemId, dependsOnItemId)) return true;
        Set<String> seen = new HashSet<>();
        Deque<String> stack = new ArrayDeque<>();
        stack.push(dependsOnItemId);
        while (!stack.isEmpty()) {
            String current = stack.pop();
            if (current == null) continue;
            if (Objects.equals(current, itemId)) return true;
            if (!seen.add(current)) continue;
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT depends_on_item_id AS dep FROM item_dependencies WHERE item_id = ?", current);
            for (Map<String, Object> row : rows) {
                String dep = Json.str(row.get("dep"));
                if (dep != null) stack.push(dep);
            }
        }
        return false;
    }

    public List<Map<String, Object>> listDependencies(String itemId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT item_id, depends_on_item_id FROM item_dependencies WHERE item_id = ? ORDER BY depends_on_item_id ASC",
                itemId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("item_id", r.get("item_id"));
            m.put("depends_on_item_id", r.get("depends_on_item_id"));
            out.add(m);
        }
        return out;
    }

    public List<Map<String, Object>> listDownstream(String itemId) {
        return itemRefs(
                "SELECT i.id, i.code, i.title, i.status, i.type FROM item_dependencies d "
                        + "JOIN items i ON i.id = d.item_id WHERE d.depends_on_item_id = ? ORDER BY i.code ASC",
                itemId);
    }

    private String nextItemCode(Map<String, Object> project) {
        String key = Json.str(project.get("project_key"));
        String prefix = (key == null ? "" : key.toUpperCase(Locale.ROOT)) + "-";
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT MAX(CAST(SUBSTR(code, ?) AS UNSIGNED)) AS max_no FROM items WHERE project_id = ? AND code LIKE ?",
                prefix.length() + 1, project.get("id"), prefix + "%");
        long maxNo = 0;
        if (!rows.isEmpty()) {
            Object v = rows.get(0).get("max_no");
            if (v instanceof Number n) maxNo = n.longValue();
        }
        long next = maxNo + 1;
        return prefix + String.format("%04d", next);
    }

    private Map<String, Object> itemState(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("title", row.get("title"));
        m.put("type", row.get("type"));
        m.put("status", row.get("status"));
        m.put("stageId", row.get("stage_id"));
        m.put("parentId", row.get("parent_id"));
        m.put("ownerId", row.get("owner_id"));
        m.put("reviewerId", row.get("reviewer_id"));
        m.put("description", row.get("description"));
        m.put("dueDate", row.get("due_date"));
        m.put("blocked", Json.bool(row.get("blocked")));
        m.put("blockReason", row.get("block_reason"));
        m.put("waitingOn", row.get("waiting_on"));
        m.put("releaseCondition", row.get("block_release_condition"));
        m.put("tags", Json.readList(Json.str(row.get("tags"))));
        return m;
    }

    private static String rootMessage(Throwable e) {
        Throwable t = e;
        while (t.getCause() != null && t.getCause() != t) t = t.getCause();
        return t.getMessage() == null ? "" : t.getMessage();
    }

    private static boolean hasValue(String v) {
        return v != null && !v.isEmpty();
    }

    // -----------------------------------------------------------------------
    // Mutations (every write appends an audit record)
    // -----------------------------------------------------------------------

    @Transactional
    public Map<String, Object> createItem(AuthUser actor, Map<String, Object> project,
                                          Map<String, Object> input, String ip) {
        String projectId = Json.str(project.get("id"));
        String ownerId = Json.str(input.get("ownerId"));
        assertProjectMember(projectId, ownerId, "负责人");
        String reviewerId = Json.str(input.get("reviewerId"));
        if (hasValue(reviewerId)) assertProjectMember(projectId, reviewerId, "验收人");
        String parentId = Json.str(input.get("parentId"));
        if (hasValue(parentId)) assertValidParent(projectId, null, parentId);
        else parentId = null;

        String stageId;
        if (input.containsKey("stageId")) stageId = Json.str(input.get("stageId"));
        else stageId = Json.str(project.get("current_stage"));
        if (hasValue(stageId)) assertStageInProject(projectId, stageId);
        else stageId = null;

        boolean blocked = Json.bool(input.get("blocked"));
        String blockReason = Json.str(input.get("blockReason"));
        if (blocked && (blockReason == null || blockReason.trim().isEmpty())) {
            throw ApiException.badRequest("登记阻塞时必须填写原因");
        }

        Set<String> dependencyIds = new LinkedHashSet<>();
        Object depRaw = input.get("dependsOn");
        if (depRaw instanceof List<?> dl) {
            for (Object o : dl) if (o != null) dependencyIds.add(String.valueOf(o));
        }
        for (String dependencyId : dependencyIds) {
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT id, project_id, status FROM items WHERE id = ?", dependencyId);
            if (rows.isEmpty()) throw ApiException.badRequest("依赖事项不存在：" + dependencyId);
            if (!Objects.equals(Json.str(rows.get(0).get("project_id")), projectId)) {
                throw ApiException.badRequest("只能依赖同一项目内的事项");
            }
            if ("cancelled".equals(Json.str(rows.get(0).get("status")))) {
                throw new ApiException(409, "invalid_transition", "已取消的事项不能作为新的前置依赖");
            }
        }

        String code = nextItemCode(project);
        String itemId = code;
        String now = Ids.nowIso();
        Object accRaw = input.get("acceptance");
        List<?> acceptance = accRaw instanceof List<?> l ? l : List.of();
        String type = Json.str(input.get("type"));
        if (type == null) type = "task";
        String status = Json.str(input.get("status"));
        if (status == null) status = "todo";
        String title = Json.str(input.get("title"));
        String description = Json.str(input.get("description"));
        String dueDate = Json.str(input.get("dueDate"));
        Object tags = input.get("tags");
        if (tags == null) tags = new ArrayList<>();
        String tagsJson = Json.write(tags);

        try {
            jdbc.update(
                    "INSERT INTO items (id, code, project_id, stage_id, parent_id, title, type, status, owner_id, "
                            + "reviewer_id, description, due_date, blocked, block_reason, collaborator_ids, tags, "
                            + "position, created_at, updated_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 0, ?, ?)",
                    itemId, code, projectId, stageId, parentId, title, type, status, ownerId, reviewerId,
                    description, dueDate, blocked ? 1 : 0, blocked ? blockReason : null, tagsJson, now, now);

            for (int index = 0; index < acceptance.size(); index++) {
                Map<String, Object> entry = Json.asMap(acceptance.get(index));
                jdbc.update(
                        "INSERT INTO item_acceptance (id, item_id, text, done, sort_order, created_at, updated_at) "
                                + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                        Ids.newId("acc"), itemId, Json.str(entry.get("text")),
                        Json.bool(entry.get("done")) ? 1 : 0, index, now, now);
            }
            for (String dependencyId : dependencyIds) {
                jdbc.update(
                        "INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at) VALUES (?, ?, ?)",
                        itemId, dependencyId, now);
            }
        } catch (DataAccessException e) {
            String msg = rootMessage(e).toLowerCase(Locale.ROOT);
            if (msg.contains("dependency cycle")) {
                throw new ApiException(409, "dependency_cycle", "依赖关系形成环，无法创建");
            }
            if (msg.contains("duplicate entry") || msg.contains("unique constraint failed")) {
                throw ApiException.conflict("事项编号冲突，请重试");
            }
            throw e;
        }

        Map<String, Object> row = getItemRow(itemId);
        if (row == null) throw new IllegalStateException("created item could not be read back");
        Map<String, Object> item = toItemDto(row);

        LinkedHashMap<String, Object> extra = new LinkedHashMap<>();
        extra.put("dependsOn", new ArrayList<>(dependencyIds));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "create", code + " · " + title)
                        .target("item", itemId, code + " · " + title)
                        .project(projectId).ip(ip),
                "创建事项", null, itemState(row), extra);
        return item;
    }

    @Transactional
    public Map<String, Object> updateItem(AuthUser actor, Map<String, Object> item,
                                          Map<String, Object> input, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));

        String ownerId = Json.str(input.get("ownerId"));
        if (hasValue(ownerId)) assertProjectMember(projectId, ownerId, "负责人");
        String reviewerId = Json.str(input.get("reviewerId"));
        if (hasValue(reviewerId)) assertProjectMember(projectId, reviewerId, "验收人");
        String stageId = Json.str(input.get("stageId"));
        if (hasValue(stageId)) assertStageInProject(projectId, stageId);
        String parentId = Json.str(input.get("parentId"));
        if (input.containsKey("parentId")) {
            if (!hasValue(parentId)) parentId = null;
            else assertValidParent(projectId, itemId, parentId);
        }

        Map<String, Object> before = itemState(item);
        List<String> sets = new ArrayList<>();
        List<Object> params = new ArrayList<>();
        String auditAction = "update";
        String message = "更新事项";

        String currentStatus = Json.str(item.get("status"));
        Object statusVal = input.get("status");
        boolean statusChanged = input.containsKey("status") && statusVal != null
                && !Objects.equals(String.valueOf(statusVal), currentStatus);
        if (statusChanged) {
            String to = String.valueOf(statusVal);
            String reason = Json.str(input.get("reason"));
            auditAction = assertStatusTransition(currentStatus, to, reason);
            // FR-08：开始条件——待开始 → 进行中前，所有前置依赖必须已完成（含重开后再次开始）。
            if ("todo".equals(currentStatus) && "doing".equals(to)) {
                List<Map<String, Object>> unmet = unmetUpstream(itemId);
                if (!unmet.isEmpty()) {
                    List<String> codes = new ArrayList<>();
                    for (Map<String, Object> u : unmet) codes.add(String.valueOf(u.get("code")));
                    throw ApiException.of(409, "dependencies_unmet",
                            "前置事项尚未完成，暂不能开始：" + String.join("、", codes), unmet);
                }
            }
            message = "状态流转：" + currentStatus + " → " + to;
            if ("review".equals(currentStatus) && "doing".equals(to) && reason != null && !reason.isEmpty()) {
                message += "；驳回原因：" + reason;
            }
            sets.add("status = ?");
            params.add(to);
        }

        if (input.containsKey("title")) {
            sets.add("title = ?");
            params.add(input.get("title"));
        }
        if (input.containsKey("type")) {
            sets.add("type = ?");
            params.add(input.get("type"));
        }
        if (input.containsKey("description")) {
            sets.add("description = ?");
            params.add(input.get("description"));
        }
        if (input.containsKey("stageId")) {
            sets.add("stage_id = ?");
            params.add(input.get("stageId"));
        }
        if (input.containsKey("parentId")) {
            sets.add("parent_id = ?");
            params.add(parentId);
        }
        if (input.containsKey("ownerId")) {
            sets.add("owner_id = ?");
            params.add(input.get("ownerId"));
        }
        if (input.containsKey("reviewerId")) {
            sets.add("reviewer_id = ?");
            params.add(input.get("reviewerId"));
        }
        if (input.containsKey("dueDate")) {
            sets.add("due_date = ?");
            params.add(input.get("dueDate"));
        }
        if (input.containsKey("tags")) {
            sets.add("tags = ?");
            params.add(Json.write(input.get("tags")));
        }

        if (sets.isEmpty()) throw ApiException.badRequest("没有需要更新的字段");

        sets.add("updated_at = ?");
        params.add(Ids.nowIso());
        params.add(itemId);
        jdbc.update("UPDATE items SET " + String.join(", ", sets) + " WHERE id = ?", params.toArray());

        Map<String, Object> updated = requireItem(itemId);
        Map<String, Object> after = itemState(updated);

        Map<String, Object> extra = null;
        if ("review".equals(currentStatus) && "doing".equals(Json.str(input.get("status")))) {
            extra = new LinkedHashMap<>();
            extra.put("reason", input.get("reason"));
        }
        String code = Json.str(item.get("code"));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, auditAction, code + " · " + updated.get("title"))
                        .target("item", itemId, code + " · " + updated.get("title"))
                        .project(projectId).ip(ip),
                message, before, after, extra);
        return toItemDto(updated);
    }

    /**
     * 列表批量编辑：对同一次请求中的每个事项复用单条更新规则，并在同一事务内原子提交。
     * 负责人发生实际变化时，为每个新负责人发送一条分配通知；任一事项校验失败则整批回滚。
     */
    @Transactional
    public List<Map<String, Object>> batchUpdateItems(AuthUser actor, List<Map<String, Object>> rows,
                                                       Map<String, Object> input, String ip) {
        List<Map<String, Object>> updatedItems = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            String previousOwnerId = Json.str(row.get("owner_id"));
            Map<String, Object> updated = updateItem(actor, row, input, ip);
            Object newOwner = input.get("ownerId");
            if (newOwner instanceof String ownerId && !ownerId.isEmpty()
                    && !ownerId.equals(previousOwnerId)) {
                notifications.notifyItemAssigned(actor, updated, previousOwnerId);
            }
            updatedItems.add(updated);
        }
        return updatedItems;
    }

    @Transactional
    public Map<String, Object> blockItem(AuthUser actor, Map<String, Object> item,
                                         String reason, String waitingOn, String releaseCondition, String ip) {
        assertNotCancelled(item);
        if (Json.bool(item.get("blocked"))) throw ApiException.conflict("事项已处于阻塞状态");
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        String title = Json.str(item.get("title"));
        String waiting = (waitingOn == null || waitingOn.isEmpty()) ? null : waitingOn;
        String release = (releaseCondition == null || releaseCondition.isEmpty()) ? null : releaseCondition;
        jdbc.update("UPDATE items SET blocked = 1, block_reason = ?, waiting_on = ?, block_release_condition = ?, updated_at = ? WHERE id = ?",
                reason, waiting, release, Ids.nowIso(), itemId);
        Map<String, Object> updated = requireItem(itemId);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("blocked", true);
        after.put("blockReason", reason);
        after.put("waitingOn", waiting);
        after.put("releaseCondition", release);
        after.put("status", item.get("status"));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "block", code + " · " + title)
                        .target("item", itemId, code + " · " + title)
                        .project(projectId).ip(ip),
                "登记阻塞",
                Maps.of("blocked", false, "blockReason", item.get("block_reason"), "waitingOn", null, "releaseCondition", null),
                after, null);
        Map<String, Object> dto = toItemDto(updated);
        notifications.notifyItemBlocked(actor, dto, true, reason);
        return dto;
    }

    /** Returns null when the item was not blocked (already unblocked). */
    @Transactional
    public Map<String, Object> unblockItem(AuthUser actor, Map<String, Object> item, String evidence, String ip) {
        assertNotCancelled(item);
        if (!Json.bool(item.get("blocked"))) return null;
        String releaseCondition = Json.str(item.get("block_release_condition"));
        if (evidence == null && releaseCondition != null && !releaseCondition.isBlank()) {
            throw ApiException.of(409, "release_evidence_required", "该阻塞登记了解除条件，请填写解除依据后再解除");
        }
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        String title = Json.str(item.get("title"));
        jdbc.update("UPDATE items SET blocked = 0, block_reason = NULL, waiting_on = NULL, block_release_condition = NULL, updated_at = ? WHERE id = ?",
                Ids.nowIso(), itemId);
        Map<String, Object> updated = requireItem(itemId);

        Map<String, Object> extra = null;
        if (evidence != null) {
            extra = new LinkedHashMap<>();
            extra.put("releaseEvidence", evidence);
        }
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", code + " · " + title)
                        .target("item", itemId, code + " · " + title)
                        .project(projectId).ip(ip),
                "解除阻塞",
                Maps.of("blocked", true, "blockReason", item.get("block_reason"), "waitingOn", item.get("waiting_on"),
                        "releaseCondition", releaseCondition),
                Maps.of("blocked", false, "blockReason", null, "waitingOn", null, "releaseCondition", null,
                        "status", item.get("status")),
                extra);
        Map<String, Object> dto = toItemDto(updated);
        notifications.notifyItemBlocked(actor, dto, false, null);
        return dto;
    }

    @Transactional
    public Map<String, Object> updateAcceptance(AuthUser actor, Map<String, Object> item,
                                                String acceptanceId, boolean done, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, item_id, text, done, sort_order FROM item_acceptance WHERE id = ? AND item_id = ?",
                acceptanceId, itemId);
        if (rows.isEmpty()) throw ApiException.notFound("验收条件不存在");
        Map<String, Object> row = rows.get(0);
        String accId = Json.str(row.get("id"));
        String text = Json.str(row.get("text"));

        jdbc.update("UPDATE item_acceptance SET done = ?, updated_at = ? WHERE id = ?",
                done ? 1 : 0, Ids.nowIso(), accId);

        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, done ? "accept" : "update", code + " · " + text)
                        .target("acceptance", accId, code + " · " + text)
                        .project(projectId).ip(ip),
                done ? "勾选验收条件" : "取消验收条件",
                Maps.of("done", Json.bool(row.get("done"))),
                Maps.of("done", done, "by", actor.id),
                null);
        return toItemDto(requireItem(itemId));
    }

    /**
     * 原子替换验收条件（PUT /api/items/{itemId}/acceptance）。
     *
     * <p>entries 由控制器校验并已 trim text；顺序即最终顺序，id 为 null 表示新建。带 id 的条目必须是当前事项
     * 已有条件，保留原 id 与 done 并更新 text / sort_order / updated_at；新条目分配 acc id、done=0。
     * 请求中省略的旧条目按 item_id 范围删除，最终 sort_order 连续为 0..n-1。先锁事项行并完成全部 id 校验，
     * 任一未知 id 整单 409 且不产生部分修改。</p>
     *
     * <p>与旧 PATCH 的勾选不同，本方法只改验收条件结构，不信任请求里的 done；审计只写一条 target_type='item'
     * 的 update（before/after 为完整验收快照），绝不写 target_type='acceptance'，否则 toItemDto 会把它误读为
     * 最近验收人。内容与顺序完全一致的请求为 no-op：不更新任何行、不写审计，直接返回当前 DTO。</p>
     */
    @Transactional
    public Map<String, Object> replaceAcceptance(AuthUser actor, Map<String, Object> item,
                                                 List<Map<String, Object>> entries, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        String title = Json.str(item.get("title"));

        // 锁定事项行，使同一事项的整单替换串行执行，并以锁定时的最新状态复核取消守卫；
        // 验收条件的读写仍严格限定在该 item_id。
        List<Map<String, Object>> locked = jdbc.queryForList(
                "SELECT id, status FROM items WHERE id = ? FOR UPDATE", itemId);
        if (locked.isEmpty()) throw ApiException.notFound("事项不存在");
        assertNotCancelled(locked.get(0));

        List<Map<String, Object>> existingRows = jdbc.queryForList(
                "SELECT id, text, done, sort_order FROM item_acceptance WHERE item_id = ? ORDER BY sort_order ASC, id ASC",
                itemId);
        Map<String, Map<String, Object>> existingById = new LinkedHashMap<>();
        for (Map<String, Object> row : existingRows) existingById.put(Json.str(row.get("id")), row);

        // 先完整校验重复 id 与未知/跨事项 id，再开始任何写操作；缺失的 id 整单 409。
        Set<String> retainedIds = new HashSet<>();
        for (Map<String, Object> entry : entries) {
            String id = Json.str(entry.get("id"));
            if (id == null) continue;
            if (!retainedIds.add(id)) throw ApiException.badRequest("验收条件 ID 不能重复");
            if (!existingById.containsKey(id)) {
                throw ApiException.conflict("验收条件不存在或不属于当前事项");
            }
        }

        List<Map<String, Object>> beforeList = new ArrayList<>();
        for (Map<String, Object> row : existingRows) {
            beforeList.add(acceptanceSnapshot(Json.str(row.get("id")), Json.str(row.get("text")),
                    Json.intOrNull(row.get("sort_order")), Json.bool(row.get("done"))));
        }

        boolean changed = existingRows.size() != entries.size();
        if (!changed) {
            for (int i = 0; i < entries.size(); i++) {
                Map<String, Object> entry = entries.get(i);
                String id = Json.str(entry.get("id"));
                if (id == null || !Objects.equals(id, beforeList.get(i).get("id"))
                        || !Objects.equals(Json.str(entry.get("text")), beforeList.get(i).get("text"))
                        || !Objects.equals(i, beforeList.get(i).get("order"))) {
                    changed = true;
                    break;
                }
            }
        }

        if (changed) {
            String now = Ids.nowIso();
            for (Map<String, Object> row : existingRows) {
                String id = Json.str(row.get("id"));
                if (retainedIds.contains(id)) continue;
                jdbc.update("DELETE FROM item_acceptance WHERE id = ? AND item_id = ?", id, itemId);
            }
            List<Map<String, Object>> afterList = new ArrayList<>();
            for (int i = 0; i < entries.size(); i++) {
                Map<String, Object> entry = entries.get(i);
                String id = Json.str(entry.get("id"));
                String text = Json.str(entry.get("text"));
                boolean done;
                if (id == null) {
                    id = Ids.newId("acc");
                    done = false;
                    jdbc.update(
                            "INSERT INTO item_acceptance (id, item_id, text, done, sort_order, created_at, updated_at) "
                                    + "VALUES (?, ?, ?, 0, ?, ?, ?)",
                            id, itemId, text, i, now, now);
                } else {
                    Map<String, Object> old = existingById.get(id);
                    done = Json.bool(old.get("done"));
                    jdbc.update(
                            "UPDATE item_acceptance SET text = ?, sort_order = ?, updated_at = ? WHERE id = ? AND item_id = ?",
                            text, i, now, id, itemId);
                }
                afterList.add(acceptanceSnapshot(id, text, i, done));
            }

            // 结构编辑只记事项级审计；target_type='acceptance' 是旧 PATCH 勾选/取消勾选的“经手人”来源，不能复用。
            audit.recordDiff(
                    AuditEntry.of(actor.id, actor.name, "update", code + " · 调整验收条件")
                            .target("item", itemId, code + " · " + title)
                            .project(projectId).ip(ip),
                    "调整验收条件",
                    Maps.of("acceptance", beforeList),
                    Maps.of("acceptance", afterList),
                    null);
        }
        return toItemDto(requireItem(itemId));
    }

    /** 验收条件的 item 级审计快照项：id / text / order / done，顺序与 DTO 一致。 */
    private static Map<String, Object> acceptanceSnapshot(String id, String text, Integer order, boolean done) {
        LinkedHashMap<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("id", id);
        snapshot.put("text", text);
        snapshot.put("order", order == null ? 0 : order);
        snapshot.put("done", done);
        return snapshot;
    }

    @Transactional
    public Map<String, Object> appendDeliverable(AuthUser actor, Map<String, Object> item,
                                                 Map<String, Object> input, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));

        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS n FROM item_deliverables WHERE item_id = ?", itemId);
        int count = 0;
        if (!countRows.isEmpty() && countRows.get(0).get("n") instanceof Number n) count = n.intValue();

        String rawVersion = Json.str(input.get("version"));
        String version = rawVersion == null ? "" : rawVersion.trim();
        if (version.isEmpty()) version = "v" + (count + 1);
        String id = Ids.newId("dlv");
        String now = Ids.nowIso();
        String status = Json.str(input.get("status"));
        if (status == null) status = "submitted";
        String name = Json.str(input.get("name"));
        String size = Json.str(input.get("size"));
        String notes = Json.str(input.get("notes"));

        jdbc.update(
                "INSERT INTO item_deliverables (id, item_id, version, name, size, uploaded_by, uploaded_at, "
                        + "status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, itemId, version, name, size, actor.id, now, status, notes, now, now);

        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "create", code + " · " + name)
                        .target("deliverable", id, code + " · " + name)
                        .project(projectId).ip(ip),
                "追加成果版本",
                Maps.of("versionCount", count),
                Maps.of("version", version, "name", name, "status", status),
                null);

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT d.*, u.name AS u_name, u.short_name AS u_short, "
                        + "f.original_name AS file_original_name, f.mime_type AS file_mime_type, "
                        + "f.file_size AS file_size, f.sha256 AS file_sha256 "
                        + "FROM item_deliverables d LEFT JOIN users u ON u.id = d.uploaded_by "
                        + "LEFT JOIN item_deliverable_files f ON f.deliverable_id = d.id WHERE d.id = ?",
                id);
        if (rows.isEmpty()) throw new IllegalStateException("created deliverable could not be read back");
        return deliverableDto(rows.get(0));
    }

    // -----------------------------------------------------------------------
    // FR-17：真实成果附件（上传、下载）
    // -----------------------------------------------------------------------

    public record DeliverableDownload(String fileName, long size, Resource resource) {}

    private static String truncateCodePoints(String value, int max) {
        if (value == null || value.codePointCount(0, value.length()) <= max) return value;
        return value.substring(0, value.offsetByCodePoints(0, max));
    }

    /** 仅保留原始文件名本身（去掉客户端路径与控制字符），绝不用于本地存储路径。 */
    static String safeOriginalName(String raw) {
        String name = raw == null ? "" : raw.replace('\\', '/');
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        name = name.replaceAll("\\p{Cntrl}", "").trim();
        if (name.isEmpty()) name = "成果附件";
        return truncateCodePoints(name, 255);
    }

    private static String humanFileSize(long bytes) {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024L * 1024L) return String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0);
        return String.format(Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0));
    }

    private static String safeMimeType(String raw) {
        if (raw == null) return "application/octet-stream";
        String value = raw.replaceAll("[\\r\\n\\p{Cntrl}]", "").trim();
        if (value.isEmpty()) return "application/octet-stream";
        return truncateCodePoints(value, 100);
    }

    /**
     * 上传真实成果文件并追加一个不可覆盖的 submitted 版本。上传过程本身从不修改事项状态；
     * 保存/写库/审计失败时事务回滚并删除已落盘文件，不留下交付物版本。
     */
    @Transactional
    public Map<String, Object> appendDeliverableWithFile(AuthUser actor, Map<String, Object> item,
                                                         MultipartFile file, Map<String, Object> input, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        if (file == null || file.isEmpty() || file.getSize() <= 0) {
            throw ApiException.badRequest("请选择非空的成果文件");
        }
        if (file.getSize() > DeliverableStorage.MAX_BYTES) {
            throw new ApiException(413, "file_too_large", "成果文件不能超过 20 MB");
        }

        String originalName = safeOriginalName(file.getOriginalFilename());
        String requestedName = Json.str(input.get("name"));
        String name = requestedName == null || requestedName.trim().isEmpty()
                ? truncateCodePoints(originalName, 200) : requestedName.trim();

        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS n FROM item_deliverables WHERE item_id = ?", itemId);
        int count = 0;
        if (!countRows.isEmpty() && countRows.get(0).get("n") instanceof Number n) count = n.intValue();
        String rawVersion = Json.str(input.get("version"));
        String version = rawVersion == null ? "" : rawVersion.trim();
        if (version.isEmpty()) version = "v" + (count + 1);
        String notes = Json.str(input.get("notes"));

        DeliverableStorage.StoredFile stored;
        try (InputStream in = file.getInputStream()) {
            stored = deliverableStorage.store(in);
        } catch (IllegalStateException e) {
            if (e.getMessage() != null && e.getMessage().contains("size limit")) {
                throw new ApiException(413, "file_too_large", "成果文件不能超过 20 MB");
            }
            throw new ApiException(500, "file_storage_error", "成果文件保存失败，请重试", null);
        } catch (IOException e) {
            throw new ApiException(500, "file_storage_error", "成果文件保存失败，请重试", null);
        }

        String storageKey = stored.key();
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int status) {
                    if (status != STATUS_COMMITTED) deliverableStorage.delete(storageKey);
                }
            });
        }

        String id = Ids.newId("dlv");
        String now = Ids.nowIso();
        String status = "submitted";
        String size = humanFileSize(stored.size());
        jdbc.update(
                "INSERT INTO item_deliverables (id, item_id, version, name, size, uploaded_by, uploaded_at, "
                        + "status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, itemId, version, name, size, actor.id, now, status, notes, now, now);
        jdbc.update(
                "INSERT INTO item_deliverable_files (deliverable_id, original_name, mime_type, file_size, "
                        + "sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                id, originalName, safeMimeType(file.getContentType()), stored.size(), stored.sha256(), stored.key(), now);

        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "create", code + " · " + name)
                        .target("deliverable", id, code + " · " + name)
                        .project(projectId).ip(ip),
                "上传成果附件",
                Maps.of("versionCount", count),
                Maps.of("version", version, "name", name, "status", status, "fileName", originalName,
                        "fileSize", stored.size(), "sha256", stored.sha256()),
                null);

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT d.*, u.name AS u_name, u.short_name AS u_short, "
                        + "f.original_name AS file_original_name, f.mime_type AS file_mime_type, "
                        + "f.file_size AS file_size, f.sha256 AS file_sha256 "
                        + "FROM item_deliverables d LEFT JOIN users u ON u.id = d.uploaded_by "
                        + "LEFT JOIN item_deliverable_files f ON f.deliverable_id = d.id WHERE d.id = ?",
                id);
        if (rows.isEmpty()) throw new IllegalStateException("created deliverable could not be read back");
        return deliverableDto(rows.get(0));
    }

    /**
     * 下载鉴权独立于事项详情：先确认附件存在，再验证项目角色（viewer 可读、归档仍可读）；
     * 非项目成员统一得到 404，避免通过不同错误码探测附件是否存在。
     */
    public DeliverableDownload getDeliverableDownload(AuthUser actor, String deliverableId) {
        List<Map<String, Object>> found = jdbc.queryForList(
                "SELECT d.id, d.item_id, d.version, i.project_id FROM item_deliverables d "
                        + "JOIN items i ON i.id = d.item_id WHERE d.id = ?", deliverableId);
        if (found.isEmpty()) throw ApiException.notFound("成果附件不存在");
        String projectId = Json.str(found.get(0).get("project_id"));
        String role = getProjectRole(projectId, actor.id);
        if (role == null) throw ApiException.notFound("成果附件不存在");
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT original_name, file_size, storage_key FROM item_deliverable_files WHERE deliverable_id = ?",
                deliverableId);
        if (rows.isEmpty()) throw ApiException.notFound("成果附件不存在");
        Map<String, Object> row = rows.get(0);
        Resource resource;
        try {
            resource = deliverableStorage.load(Json.str(row.get("storage_key")));
        } catch (IOException e) {
            throw ApiException.notFound("成果文件不存在");
        }
        long size = row.get("file_size") instanceof Number n ? n.longValue() : 0L;
        return new DeliverableDownload(Json.str(row.get("original_name")), size, resource);
    }

    @Transactional
    public Map<String, Object> addDependency(AuthUser actor, Map<String, Object> item,
                                             String dependsOnItemId, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        if (Objects.equals(dependsOnItemId, itemId)) throw ApiException.badRequest("事项不能依赖自身");

        List<Map<String, Object>> targets = jdbc.queryForList(
                "SELECT id, project_id, code, title, status FROM items WHERE id = ?", dependsOnItemId);
        if (targets.isEmpty()) throw ApiException.notFound("依赖事项不存在");
        Map<String, Object> target = targets.get(0);
        if (!Objects.equals(Json.str(target.get("project_id")), projectId)) {
            throw ApiException.badRequest("只能依赖同一项目内的事项");
        }
        if ("cancelled".equals(Json.str(target.get("status")))) {
            throw new ApiException(409, "invalid_transition", "已取消的事项不能作为新的前置依赖");
        }
        List<Map<String, Object>> exists = jdbc.queryForList(
                "SELECT 1 FROM item_dependencies WHERE item_id = ? AND depends_on_item_id = ?",
                itemId, dependsOnItemId);
        if (!exists.isEmpty()) throw ApiException.conflict("依赖关系已存在");
        if (wouldCreateCycle(itemId, dependsOnItemId)) {
            throw new ApiException(409, "dependency_cycle", "依赖关系形成环，无法添加");
        }
        try {
            jdbc.update("INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at) VALUES (?, ?, ?)",
                    itemId, dependsOnItemId, Ids.nowIso());
        } catch (DataAccessException e) {
            String msg = rootMessage(e).toLowerCase(Locale.ROOT);
            if (msg.contains("dependency cycle")) {
                throw new ApiException(409, "dependency_cycle", "依赖关系形成环，无法添加");
            }
            if (msg.contains("duplicate")) throw ApiException.conflict("依赖关系已存在");
            throw e;
        }

        String targetCode = Json.str(target.get("code"));
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", code + " 依赖 " + targetCode)
                        .target("item_dependency", itemId + "->" + dependsOnItemId, code + " 依赖 " + targetCode)
                        .project(projectId).ip(ip),
                "新增依赖", null,
                Maps.of("itemId", itemId, "dependsOnItemId", dependsOnItemId, "code", target.get("code")),
                null); // after: item/dependency/code
        return toItemDto(requireItem(itemId));
    }

    @Transactional
    public void removeDependency(AuthUser actor, Map<String, Object> item,
                                 String dependsOnItemId, String ip) {
        assertNotCancelled(item);
        String itemId = Json.str(item.get("id"));
        String projectId = Json.str(item.get("project_id"));
        String code = Json.str(item.get("code"));
        int changes = jdbc.update(
                "DELETE FROM item_dependencies WHERE item_id = ? AND depends_on_item_id = ?",
                itemId, dependsOnItemId);
        if (changes == 0) throw ApiException.notFound("依赖关系不存在");

        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", code + " 依赖 " + dependsOnItemId)
                        .target("item_dependency", itemId + "->" + dependsOnItemId, code + " 依赖 " + dependsOnItemId)
                        .project(projectId).ip(ip),
                "移除依赖",
                Maps.of("itemId", itemId, "dependsOnItemId", dependsOnItemId),
                null, null);
    }
}
