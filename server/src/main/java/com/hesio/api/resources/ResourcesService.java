package com.hesio.api.resources;

import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Serializers;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * FR-05 项目资料库：文档 / 决策记录 / 成果，以及和事项、资料之间的双向引用（反向引用）。
 *
 * 访问边界：读取需项目成员（owner/member/viewer）；新建、编辑、删除与关联需 owner/member；
 * 归档项目只读；关联只能在同一项目内建立，资料详情与事项「资料」页都展示另一个方向的引用。
 */
@Service
public class ResourcesService {
    private static final String[] READ_ROLES = ProjectAccessService.READ_ROLES.toArray(new String[0]);
    private static final String[] WRITE_ROLES = ProjectAccessService.WRITE_ROLES.toArray(new String[0]);
    private static final int RESULT_LIMIT = 50;
    private static final String LIKE = " LIKE ? ESCAPE '\\\\'";
    private static final Map<String, String> KINDS = new LinkedHashMap<>();

    static {
        KINDS.put("doc", "文档");
        KINDS.put("decision", "决策记录");
        KINDS.put("outcome", "成果");
    }

    private static final String BASE_SELECT =
            "SELECT r.*, u.id AS u_id, u.name AS u_name, u.short_name AS u_short"
                    + " FROM resources r LEFT JOIN users u ON u.id = r.created_by ";

    private final JdbcTemplate jdbc;
    private final ProjectAccessService access;
    private final AuditService audit;

    public ResourcesService(JdbcTemplate jdbc, ProjectAccessService access, AuditService audit) {
        this.jdbc = jdbc;
        this.access = access;
        this.audit = audit;
    }

    // ------------------------------------------------------------------ queries

    public Map<String, Object> list(String projectRef, AuthUser actor, String q, String kind) {
        ProjectAccess granted = access.requireProjectAccess(projectRef, actor.id, READ_ROLES);
        String pid = String.valueOf(granted.project().get("id"));
        String filterKind = kind == null ? null : kind.trim();
        if (filterKind != null && !filterKind.isEmpty() && !KINDS.containsKey(filterKind)) {
            throw invalid("kind", "资料类型须为 doc、decision 或 outcome");
        }
        String term = q == null ? "" : q.trim();
        if (term.length() > 100) throw invalid("q", "搜索关键词不能超过 100 个字符");

        List<Object> params = new ArrayList<>();
        params.add(pid);
        StringBuilder sql = new StringBuilder(BASE_SELECT).append("WHERE r.project_id = ? ");
        if (filterKind != null && !filterKind.isEmpty()) {
            sql.append("AND r.kind = ? ");
            params.add(filterKind);
        }
        if (!term.isEmpty()) {
            String like = likePattern(term);
            sql.append("AND (r.title").append(LIKE).append(" OR COALESCE(r.summary, '')").append(LIKE)
                    .append(" OR COALESCE(r.content, '')").append(LIKE).append(" OR COALESCE(r.source, '')").append(LIKE).append(") ");
            params.add(like);
            params.add(like);
            params.add(like);
            params.add(like);
        }
        sql.append("ORDER BY r.updated_at DESC, r.id ASC LIMIT ?");
        params.add(RESULT_LIMIT);
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), params.toArray());
        List<Map<String, Object>> resources = new ArrayList<>();
        for (Map<String, Object> row : rows) resources.add(baseDto(row));

        Map<String, Object> counts = new LinkedHashMap<>();
        counts.put("all", 0);
        for (String k : KINDS.keySet()) counts.put(k, 0);
        for (Map<String, Object> c : jdbc.queryForList(
                "SELECT kind, COUNT(*) AS n FROM resources WHERE project_id = ? GROUP BY kind", pid)) {
            int n = ((Number) c.get("n")).intValue();
            counts.put(String.valueOf(c.get("kind")), n);
            counts.put("all", ((Number) counts.get("all")).intValue() + n);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("projectId", pid);
        out.put("role", granted.role());
        putAccess(out, granted, pid);
        out.put("resources", resources);
        out.put("counts", counts);
        return out;
    }

    public Map<String, Object> detail(String resourceId, AuthUser actor) {
        Map<String, Object> row = requireResource(resourceId);
        String pid = String.valueOf(row.get("project_id"));
        ProjectAccess granted = access.requireProjectAccess(pid, actor.id, READ_ROLES);
        return enrichDetail(row, granted);
    }

    /** 事项的「资料」页：返回所有引用该事项的资料（含 linkId 与使用上下文）。 */
    public Map<String, Object> itemResources(String itemId, AuthUser actor) {
        List<Map<String, Object>> itemRows = jdbc.queryForList(
                "SELECT id, project_id, code, title FROM items WHERE id = ?", itemId);
        if (itemRows.isEmpty()) throw ApiException.notFound("事项不存在");
        Map<String, Object> item = itemRows.get(0);
        String pid = String.valueOf(item.get("project_id"));
        ProjectAccess granted = access.requireProjectAccess(pid, actor.id, READ_ROLES);

        List<Map<String, Object>> links = jdbc.queryForList(
                "SELECT l.*, u.id AS lu_id, u.name AS lu_name, u.short_name AS lu_short"
                        + " FROM resource_links l LEFT JOIN users u ON u.id = l.created_by"
                        + " WHERE l.project_id = ? AND l.target_type = 'item' AND l.target_id = ?"
                        + " ORDER BY l.created_at DESC, l.id DESC", pid, itemId);
        List<Map<String, Object>> resources = new ArrayList<>();
        for (Map<String, Object> l : links) {
            List<Map<String, Object>> rr = jdbc.queryForList(BASE_SELECT + "WHERE r.id = ? AND r.project_id = ?",
                    l.get("resource_id"), pid);
            if (rr.isEmpty()) continue;
            Map<String, Object> dto = baseDto(rr.get(0));
            dto.put("linkId", l.get("id"));
            dto.put("context", l.get("context"));
            dto.put("linkedBy", userRef(l, "lu_"));
            dto.put("linkedAt", l.get("created_at"));
            resources.add(dto);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("itemId", itemId);
        out.put("itemCode", item.get("code"));
        out.put("itemTitle", item.get("title"));
        out.put("projectId", pid);
        out.put("role", granted.role());
        putAccess(out, granted, pid);
        out.put("resources", resources);
        return out;
    }

    // ------------------------------------------------------------------ writes

    @Transactional
    public Map<String, Object> create(String projectRef, AuthUser actor, Map<String, Object> body, String ip) {
        ProjectAccess granted = writable(projectRef, actor);
        String pid = String.valueOf(granted.project().get("id"));
        Map<String, Object> input = body == null ? Map.of() : body;
        List<Map<String, Object>> issues = new ArrayList<>();
        String kind = kindField(input, issues);
        String title = textField(input, "title", true, 200, issues);
        String summary = textField(input, "summary", false, 500, issues);
        String content = textField(input, "content", false, 20000, issues);
        String source = textField(input, "source", false, 500, issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String id = Ids.newId("res");
        String now = Ids.nowIso();
        jdbc.update("INSERT INTO resources (id, project_id, kind, title, summary, content, source, created_by, created_at, updated_at)"
                + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, pid, kind, title, summary, content, source, actor.id, now, now);
        Map<String, Object> after = snapshot(id);
        audit.recordDiff(auditEntry(actor, "create", id, title, pid, ip), "新建资料：" + title, null, after, null);
        return detail(id, actor);
    }

    @Transactional
    public Map<String, Object> update(String resourceId, AuthUser actor, Map<String, Object> body, String ip) {
        Map<String, Object> row = requireResource(resourceId);
        String pid = String.valueOf(row.get("project_id"));
        writable(pid, actor);
        Map<String, Object> input = body == null ? Map.of() : body;
        boolean hasKind = input.containsKey("kind");
        boolean hasTitle = input.containsKey("title");
        boolean hasSummary = input.containsKey("summary");
        boolean hasContent = input.containsKey("content");
        boolean hasSource = input.containsKey("source");
        List<Map<String, Object>> issues = new ArrayList<>();
        if (!hasKind && !hasTitle && !hasSummary && !hasContent && !hasSource) {
            issue(issues, "body", "至少提供一个可修改字段：kind、title、summary、content、source");
            throw ApiException.validation(issues);
        }
        String kind = hasKind ? kindField(input, issues) : null;
        String title = hasTitle ? textField(input, "title", true, 200, issues) : null;
        String summary = hasSummary ? textField(input, "summary", false, 500, issues) : null;
        String content = hasContent ? textField(input, "content", false, 20000, issues) : null;
        String source = hasSource ? textField(input, "source", false, 500, issues) : null;
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        Map<String, Object> before = snapshot(resourceId);
        List<String> sets = new ArrayList<>();
        List<Object> params = new ArrayList<>();
        if (hasKind) { sets.add("kind = ?"); params.add(kind); }
        if (hasTitle) { sets.add("title = ?"); params.add(title); }
        if (hasSummary) { sets.add("summary = ?"); params.add(summary); }
        if (hasContent) { sets.add("content = ?"); params.add(content); }
        if (hasSource) { sets.add("source = ?"); params.add(source); }
        sets.add("updated_at = ?");
        String now = Ids.nowIso();
        params.add(now);
        params.add(resourceId);
        jdbc.update("UPDATE resources SET " + String.join(", ", sets) + " WHERE id = ?", params.toArray());
        Map<String, Object> after = snapshot(resourceId);
        String newTitle = String.valueOf(after.get("title"));
        audit.recordDiff(auditEntry(actor, "update", resourceId, newTitle, pid, ip), "编辑资料：" + newTitle, before, after, null);
        return detail(resourceId, actor);
    }

    @Transactional
    public Map<String, Object> delete(String resourceId, AuthUser actor, String ip) {
        Map<String, Object> row = requireResource(resourceId);
        String pid = String.valueOf(row.get("project_id"));
        writable(pid, actor);
        String title = String.valueOf(row.get("title"));
        Integer linkCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM resource_links WHERE resource_id = ? OR (target_type = 'resource' AND target_id = ?)",
                Integer.class, resourceId, resourceId);
        Map<String, Object> before = snapshot(resourceId);
        // 出边由 FK 级联清理；指向本资料的入边是多态引用，必须显式删除。
        jdbc.update("DELETE FROM resource_links WHERE resource_id = ? OR (target_type = 'resource' AND target_id = ?)",
                resourceId, resourceId);
        jdbc.update("DELETE FROM resources WHERE id = ?", resourceId);
        audit.recordDiff(auditEntry(actor, "delete", resourceId, title, pid, ip), "删除资料：" + title, before, null, null);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("id", resourceId);
        out.put("title", title);
        out.put("removedLinks", linkCount == null ? 0 : linkCount);
        return out;
    }

    @Transactional
    public Map<String, Object> link(String resourceId, AuthUser actor, Map<String, Object> body, String ip) {
        Map<String, Object> row = requireResource(resourceId);
        String pid = String.valueOf(row.get("project_id"));
        writable(pid, actor);
        Map<String, Object> input = body == null ? Map.of() : body;
        List<Map<String, Object>> issues = new ArrayList<>();
        Object rawType = input.get("targetType");
        String targetType = null;
        if (rawType == null) issue(issues, "targetType", "关联对象类型须为 item 或 resource");
        else if (!(rawType instanceof String s) || !("item".equals(s.trim()) || "resource".equals(s.trim()))) {
            issue(issues, "targetType", "关联对象类型须为 item 或 resource");
        } else targetType = s.trim();
        String targetId = textField(input, "targetId", true, 64, issues);
        String context = textField(input, "context", false, 500, issues);
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String targetTitle;
        String targetCode = null;
        String storedResourceId;
        String storedTargetId;
        if ("item".equals(targetType)) {
            List<Map<String, Object>> items = jdbc.queryForList(
                    "SELECT id, code, title FROM items WHERE id = ? AND project_id = ?", targetId, pid);
            if (items.isEmpty()) throw ApiException.of(404, "target_not_found", "关联事项不存在或不属于当前项目");
            targetTitle = String.valueOf(items.get(0).get("title"));
            targetCode = String.valueOf(items.get(0).get("code"));
            storedResourceId = resourceId;
            storedTargetId = targetId;
        } else {
            if (resourceId.equals(targetId)) throw ApiException.of(400, "invalid_link", "资料不能关联自身");
            List<Map<String, Object>> targets = jdbc.queryForList(BASE_SELECT + "WHERE r.id = ? AND r.project_id = ?", targetId, pid);
            if (targets.isEmpty()) throw ApiException.of(404, "target_not_found", "关联资料不存在或不属于当前项目");
            targetTitle = String.valueOf(targets.get(0).get("title"));
            // 资料↔资料只存一条无向边：字典序小的资源 id 作为 resource_id。
            if (resourceId.compareTo(targetId) <= 0) {
                storedResourceId = resourceId;
                storedTargetId = targetId;
            } else {
                storedResourceId = targetId;
                storedTargetId = resourceId;
            }
        }
        List<Map<String, Object>> existing = jdbc.queryForList(
                "SELECT id FROM resource_links WHERE resource_id = ? AND target_type = ? AND target_id = ?",
                storedResourceId, targetType, storedTargetId);
        if (!existing.isEmpty()) throw ApiException.of(409, "link_exists", "该对象已关联，不能重复添加");

        String linkId = Ids.newId("rlnk");
        String now = Ids.nowIso();
        try {
            jdbc.update("INSERT INTO resource_links (id, project_id, resource_id, target_type, target_id, context, created_by, created_at)"
                            + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    linkId, pid, storedResourceId, targetType, storedTargetId, context, actor.id, now);
        } catch (DataIntegrityViolationException e) {
            throw ApiException.of(409, "link_exists", "该对象已关联，不能重复添加");
        }
        LinkedHashMap<String, Object> after = new LinkedHashMap<>();
        after.put("id", linkId);
        after.put("resourceId", storedResourceId);
        after.put("targetType", targetType);
        after.put("targetId", storedTargetId);
        after.put("context", context);
        String label = String.valueOf(row.get("title"));
        String message = "item".equals(targetType) ? "关联事项：" + targetCode + " " + targetTitle : "关联资料：" + targetTitle;
        audit.recordDiff(auditEntry(actor, "update", resourceId, label, pid, ip), message, null, after, null);
        return linkDto(linkId);
    }

    @Transactional
    public Map<String, Object> unlink(String linkId, AuthUser actor, String ip) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT l.*, u.id AS lu_id, u.name AS lu_name, u.short_name AS lu_short"
                        + " FROM resource_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?", linkId);
        if (rows.isEmpty()) throw ApiException.notFound("关联不存在");
        Map<String, Object> l = rows.get(0);
        String pid = String.valueOf(l.get("project_id"));
        writable(pid, actor);
        List<Map<String, Object>> rr = jdbc.queryForList(BASE_SELECT + "WHERE r.id = ?", l.get("resource_id"));
        String label = rr.isEmpty() ? "资料" : String.valueOf(rr.get(0).get("title"));
        LinkedHashMap<String, Object> before = new LinkedHashMap<>();
        before.put("id", l.get("id"));
        before.put("resourceId", l.get("resource_id"));
        before.put("targetType", l.get("target_type"));
        before.put("targetId", l.get("target_id"));
        before.put("context", l.get("context"));
        jdbc.update("DELETE FROM resource_links WHERE id = ?", linkId);
        audit.recordDiff(auditEntry(actor, "update", String.valueOf(l.get("resource_id")), label, pid, ip),
                "取消资料关联：" + label, before, null, null);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("id", linkId);
        out.put("resourceId", l.get("resource_id"));
        out.put("targetType", l.get("target_type"));
        out.put("targetId", l.get("target_id"));
        return out;
    }

    // ------------------------------------------------------------------ detail helpers

    private Map<String, Object> enrichDetail(Map<String, Object> row, ProjectAccess granted) {
        String rid = String.valueOf(row.get("id"));
        String pid = String.valueOf(row.get("project_id"));
        String actorId = String.valueOf(granted.role());
        Map<String, Object> out = baseDto(row);
        List<Map<String, Object>> links = jdbc.queryForList(
                "SELECT l.*, u.id AS lu_id, u.name AS lu_name, u.short_name AS lu_short"
                        + " FROM resource_links l LEFT JOIN users u ON u.id = l.created_by"
                        + " WHERE l.resource_id = ? OR (l.target_type = 'resource' AND l.target_id = ?)"
                        + " ORDER BY l.created_at DESC, l.id DESC", rid, rid);
        List<Map<String, Object>> linkedItems = new ArrayList<>();
        List<Map<String, Object>> relatedResources = new ArrayList<>();
        for (Map<String, Object> l : links) {
            String type = String.valueOf(l.get("target_type"));
            if ("item".equals(type)) {
                String iid = String.valueOf(l.get("target_id"));
                List<Map<String, Object>> items = jdbc.queryForList(
                        "SELECT i.id, i.code, i.title, i.type, i.status, i.updated_at, p.name AS project_name"
                                + " FROM items i JOIN projects p ON p.id = i.project_id WHERE i.id = ? AND i.project_id = ?", iid, pid);
                if (items.isEmpty()) continue;
                Map<String, Object> it = items.get(0);
                LinkedHashMap<String, Object> m = new LinkedHashMap<>();
                m.put("linkId", l.get("id"));
                m.put("context", l.get("context"));
                m.put("linkedBy", userRef(l, "lu_"));
                m.put("linkedAt", l.get("created_at"));
                LinkedHashMap<String, Object> card = new LinkedHashMap<>();
                card.put("id", it.get("id"));
                card.put("code", it.get("code"));
                card.put("title", it.get("title"));
                card.put("type", it.get("type"));
                card.put("status", it.get("status"));
                card.put("projectName", it.get("project_name"));
                card.put("updatedAt", it.get("updated_at"));
                m.put("item", card);
                linkedItems.add(m);
            } else {
                String otherId = rid.equals(String.valueOf(l.get("target_id"))) ? String.valueOf(l.get("resource_id")) : String.valueOf(l.get("target_id"));
                List<Map<String, Object>> others = jdbc.queryForList(BASE_SELECT + "WHERE r.id = ? AND r.project_id = ?", otherId, pid);
                if (others.isEmpty()) continue;
                Map<String, Object> other = baseDto(others.get(0));
                Map<String, Object> card = new LinkedHashMap<>();
                card.put("id", other.get("id"));
                card.put("title", other.get("title"));
                card.put("kind", other.get("kind"));
                card.put("kindLabel", other.get("kindLabel"));
                card.put("summary", other.get("summary"));
                card.put("projectId", other.get("projectId"));
                card.put("updatedAt", other.get("updatedAt"));
                LinkedHashMap<String, Object> m = new LinkedHashMap<>();
                m.put("linkId", l.get("id"));
                m.put("context", l.get("context"));
                m.put("linkedBy", userRef(l, "lu_"));
                m.put("linkedAt", l.get("created_at"));
                m.put("resource", card);
                relatedResources.add(m);
            }
        }
        out.put("itemLinkCount", linkedItems.size());
        out.put("resourceLinkCount", relatedResources.size());
        out.put("linkCount", linkedItems.size() + relatedResources.size());
        out.put("linkedItems", linkedItems);
        out.put("relatedResources", relatedResources);
        out.put("role", granted.role());
        putAccess(out, granted, pid);
        return out;
    }

    private Map<String, Object> baseDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        String kind = String.valueOf(row.get("kind"));
        m.put("id", row.get("id"));
        m.put("projectId", row.get("project_id"));
        m.put("kind", kind);
        m.put("kindLabel", KINDS.getOrDefault(kind, kind));
        m.put("title", row.get("title"));
        m.put("summary", row.get("summary"));
        m.put("content", row.get("content"));
        m.put("source", row.get("source"));
        m.put("createdBy", userRef(row, "u_"));
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    private Map<String, Object> linkDto(String linkId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT l.*, u.id AS lu_id, u.name AS lu_name, u.short_name AS lu_short"
                        + " FROM resource_links l LEFT JOIN users u ON u.id = l.created_by WHERE l.id = ?", linkId);
        if (rows.isEmpty()) throw ApiException.notFound("关联不存在");
        Map<String, Object> l = rows.get(0);
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", l.get("id"));
        m.put("projectId", l.get("project_id"));
        m.put("resourceId", l.get("resource_id"));
        m.put("targetType", l.get("target_type"));
        m.put("targetId", l.get("target_id"));
        m.put("context", l.get("context"));
        m.put("createdBy", userRef(l, "lu_"));
        m.put("createdAt", l.get("created_at"));
        return m;
    }

    private Map<String, Object> snapshot(String resourceId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, project_id, kind, title, summary, content, source FROM resources WHERE id = ?", resourceId);
        if (rows.isEmpty()) return null;
        Map<String, Object> r = rows.get(0);
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", r.get("id"));
        m.put("projectId", r.get("project_id"));
        m.put("kind", r.get("kind"));
        m.put("title", r.get("title"));
        m.put("summary", r.get("summary"));
        m.put("content", r.get("content"));
        m.put("source", r.get("source"));
        return m;
    }

    private Map<String, Object> requireResource(String resourceId) {
        List<Map<String, Object>> rows = jdbc.queryForList(BASE_SELECT + "WHERE r.id = ?", resourceId);
        if (rows.isEmpty()) throw ApiException.notFound("资料不存在");
        return rows.get(0);
    }

    private ProjectAccess writable(String projectRef, AuthUser actor) {
        ProjectAccess granted = access.requireProjectAccess(projectRef, actor.id, WRITE_ROLES);
        if ("archived".equals(String.valueOf(granted.project().get("status")))) {
            throw ApiException.of(409, "project_archived", "项目已归档，资料库只读，不能修改资料或引用");
        }
        return granted;
    }

    private void putAccess(Map<String, Object> out, ProjectAccess granted, String pid) {
        boolean archived = "archived".equals(String.valueOf(granted.project().get("status")));
        out.put("archived", archived);
        out.put("canEdit", !archived && ProjectAccessService.WRITE_ROLES.contains(granted.role()));
    }

    private AuditEntry auditEntry(AuthUser actor, String action, String resourceId, String label, String pid, String ip) {
        return AuditEntry.of(actor.id, actor.name, action, label)
                .target("resource", resourceId, label).project(pid).ip(ip);
    }

    private static Map<String, Object> userRef(Map<String, Object> row, String prefix) {
        Object id = row.get(prefix + "id");
        Object name = row.get(prefix + "name");
        if (id == null || name == null) return null;
        LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
        ref.put("id", id);
        ref.put("name", name);
        ref.put("shortName", row.get(prefix + "short") == null ? name : row.get(prefix + "short"));
        return ref;
    }

    // ------------------------------------------------------------------ validation helpers

    private static String kindField(Map<String, Object> input, List<Map<String, Object>> issues) {
        Object raw = input.get("kind");
        if (raw == null) {
            issue(issues, "kind", "资料类型须为 doc、decision 或 outcome");
            return null;
        }
        if (!(raw instanceof String s)) {
            issue(issues, "kind", "资料类型须为 doc、decision 或 outcome");
            return null;
        }
        String kind = s.trim();
        if (!KINDS.containsKey(kind)) {
            issue(issues, "kind", "资料类型须为 doc、decision 或 outcome");
            return null;
        }
        return kind;
    }

    private static String textField(Map<String, Object> input, String key, boolean required, int max, List<Map<String, Object>> issues) {
        Object raw = input.get(key);
        if (raw == null) {
            if (required) issue(issues, key, "不能为空");
            return null;
        }
        if (!(raw instanceof String s)) {
            issue(issues, key, "必须为字符串");
            return null;
        }
        String t = s.trim();
        if (t.isEmpty()) {
            if (required) issue(issues, key, "不能为空");
            return null;
        }
        if (t.length() > max) {
            issue(issues, key, "不能超过 " + max + " 个字符");
            return null;
        }
        return t;
    }

    private static void issue(List<Map<String, Object>> issues, String path, String message) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        issues.add(m);
    }

    private static ApiException invalid(String path, String message) {
        List<Map<String, Object>> issues = new ArrayList<>();
        issue(issues, path, message);
        return ApiException.validation(issues);
    }

    private static String likePattern(String q) {
        StringBuilder sb = new StringBuilder("%");
        for (int i = 0; i < q.length(); i++) {
            char c = q.charAt(i);
            if (c == '\\' || c == '%' || c == '_') sb.append('\\');
            sb.append(c);
        }
        sb.append('%');
        return sb.toString();
    }
}
