package com.hesio.api.search;

import com.hesio.api.discussions.DiscussionsService;
import com.hesio.common.ApiException;
import com.hesio.common.Json;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Port of modules/search/service.ts: global, permission-filtered search. */
@Service
public class SearchService {
    private static final int RESULT_LIMIT = 10;
    /** MySQL string literal '\\\\' evaluates to a single backslash escape character. */
    private static final String LIKE = " LIKE ? ESCAPE '\\\\'";

    private final JdbcTemplate jdbc;
    private final ProjectAccessService access;
    private final DiscussionsService discussions;

    public SearchService(JdbcTemplate jdbc, ProjectAccessService access, DiscussionsService discussions) {
        this.jdbc = jdbc;
        this.access = access;
        this.discussions = discussions;
    }

    private static final class Scope {
        final String sql;
        final List<String> params;

        Scope(String sql, List<String> params) {
            this.sql = sql;
            this.params = params;
        }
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

    private static Scope projectScope(String column, List<String> projectIds) {
        if (projectIds.isEmpty()) return new Scope("1 = 0", new ArrayList<>());
        List<String> marks = new ArrayList<>();
        for (int i = 0; i < projectIds.size(); i++) marks.add("?");
        return new Scope(column + " IN (" + String.join(", ", marks) + ")", new ArrayList<>(projectIds));
    }

    private static Scope hiddenScope(String column, List<String> visibleIds) {
        if (visibleIds.isEmpty()) return new Scope("1 = 1", new ArrayList<>());
        List<String> marks = new ArrayList<>();
        for (int i = 0; i < visibleIds.size(); i++) marks.add("?");
        return new Scope(column + " NOT IN (" + String.join(", ", marks) + ")", new ArrayList<>(visibleIds));
    }

    public Map<String, Object> search(String q, String projectId, String userId) {
        String term = q == null ? "" : q.trim();
        if (term.isEmpty()) throw ApiException.badRequest("搜索关键词不能为空");
        String like = likePattern(term);
        List<String> visibleProjectIds = (projectId != null && !projectId.isEmpty())
                ? List.of(projectId)
                : access.listMemberProjectIds(userId);

        // ---- matters -------------------------------------------------------
        Scope matterScope = projectScope("i.project_id", visibleProjectIds);
        List<Object> matterParams = new ArrayList<>(matterScope.params);
        matterParams.add(like);
        matterParams.add(like);
        matterParams.add(like);
        matterParams.add(RESULT_LIMIT);
        List<Map<String, Object>> matterRows = jdbc.queryForList(
                "SELECT i.id, i.code, i.title, i.status, i.type, i.project_id, i.updated_at,"
                        + " p.name AS project_name,"
                        + " u.name AS o_name, u.short_name AS o_short, u.id AS o_id"
                        + " FROM items i"
                        + " JOIN projects p ON p.id = i.project_id"
                        + " LEFT JOIN users u ON u.id = i.owner_id"
                        + " WHERE " + matterScope.sql
                        + " AND (i.code" + LIKE + " OR i.title" + LIKE
                        + " OR COALESCE(i.description, '')" + LIKE + ")"
                        + " ORDER BY i.updated_at DESC, i.code ASC"
                        + " LIMIT ?",
                matterParams.toArray());

        List<Map<String, Object>> matters = new ArrayList<>();
        for (Map<String, Object> row : matterRows) {
            Map<String, Object> owner = null;
            Object ownerId = row.get("o_id");
            Object ownerName = row.get("o_name");
            if (truthy(ownerId) && truthy(ownerName)) {
                Map<String, Object> user = new LinkedHashMap<>();
                user.put("id", ownerId);
                user.put("name", ownerName);
                user.put("short_name", row.get("o_short") != null ? row.get("o_short") : ownerName);
                owner = Serializers.toUserRef(user);
            }
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", row.get("id"));
            m.put("code", row.get("code"));
            m.put("title", row.get("title"));
            m.put("status", row.get("status"));
            m.put("type", row.get("type"));
            m.put("projectId", row.get("project_id"));
            m.put("projectName", row.get("project_name"));
            m.put("owner", owner);
            m.put("updatedAt", row.get("updated_at"));
            matters.add(m);
        }

        // ---- discussions ---------------------------------------------------
        Scope discussionScope = projectScope("d.project_id", visibleProjectIds);
        List<Object> discussionParams = new ArrayList<>(discussionScope.params);
        discussionParams.add(like);
        discussionParams.add(like);
        discussionParams.add(like);
        discussionParams.add(RESULT_LIMIT);
        List<Map<String, Object>> discussionRows = jdbc.queryForList(
                "SELECT d.id, d.project_id, d.title, d.topic, d.author_id, d.status,"
                        + " d.converted_item_id, d.created_at, d.updated_at,"
                        + " u.name AS a_name, u.short_name AS a_short,"
                        + " (SELECT COUNT(*) FROM messages m WHERE m.discussion_id = d.id) AS message_count"
                        + " FROM discussions d"
                        + " LEFT JOIN users u ON u.id = d.author_id"
                        + " WHERE " + discussionScope.sql
                        + " AND (d.title" + LIKE + " OR COALESCE(d.topic, '')" + LIKE
                        + " OR EXISTS (SELECT 1 FROM messages mq"
                        + " WHERE mq.discussion_id = d.id"
                        + " AND mq.body" + LIKE + "))"
                        + " ORDER BY d.updated_at DESC"
                        + " LIMIT ?",
                discussionParams.toArray());
        List<Map<String, Object>> discussionItems = new ArrayList<>();
        for (Map<String, Object> row : discussionRows) {
            discussionItems.add(discussions.toDiscussionSummary(row));
        }

        // ---- change requests ----------------------------------------------
        Scope changeScope = projectScope("c.project_id", visibleProjectIds);
        List<Object> changeParams = new ArrayList<>(changeScope.params);
        changeParams.add(like);
        changeParams.add(like);
        changeParams.add(like);
        changeParams.add(RESULT_LIMIT);
        List<Map<String, Object>> changeRows = jdbc.queryForList(
                "SELECT c.id, c.code, c.title, c.status, c.project_id, c.updated_at,"
                        + " p.name AS project_name"
                        + " FROM change_requests c"
                        + " JOIN projects p ON p.id = c.project_id"
                        + " WHERE " + changeScope.sql
                        + " AND (c.code" + LIKE + " OR c.title" + LIKE
                        + " OR COALESCE(c.reason, '')" + LIKE + ")"
                        + " ORDER BY c.created_at DESC"
                        + " LIMIT ?",
                changeParams.toArray());
        List<Map<String, Object>> changes = new ArrayList<>();
        for (Map<String, Object> row : changeRows) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", row.get("id"));
            m.put("code", row.get("code"));
            m.put("title", row.get("title"));
            m.put("status", row.get("status"));
            m.put("projectId", row.get("project_id"));
            m.put("projectName", row.get("project_name"));
            m.put("updatedAt", row.get("updated_at"));
            changes.add(m);
        }

        // ---- resources (FR-05 knowledge library) ---------------------------
        Scope resourceScope = projectScope("r.project_id", visibleProjectIds);
        List<Object> resourceParams = new ArrayList<>(resourceScope.params);
        resourceParams.add(like);
        resourceParams.add(like);
        resourceParams.add(like);
        resourceParams.add(like);
        resourceParams.add(RESULT_LIMIT);
        List<Map<String, Object>> resourceRows = jdbc.queryForList(
                "SELECT r.id, r.project_id, r.title, r.kind, r.summary, r.source, r.updated_at,"
                        + " p.name AS project_name"
                        + " FROM resources r JOIN projects p ON p.id = r.project_id"
                        + " WHERE " + resourceScope.sql
                        + " AND (r.title" + LIKE + " OR COALESCE(r.summary, '')" + LIKE
                        + " OR COALESCE(r.content, '')" + LIKE + " OR COALESCE(r.source, '')" + LIKE + ")"
                        + " ORDER BY r.updated_at DESC, r.id ASC LIMIT ?",
                resourceParams.toArray());
        List<Map<String, Object>> resourceItems = new ArrayList<>();
        for (Map<String, Object> row : resourceRows) {
            Map<String, Object> m = new LinkedHashMap<>();
            String kind = String.valueOf(row.get("kind"));
            m.put("id", row.get("id"));
            m.put("title", row.get("title"));
            m.put("kind", kind);
            m.put("kindLabel", "doc".equals(kind) ? "文档" : "decision".equals(kind) ? "决策记录" : "outcome".equals(kind) ? "成果" : kind);
            m.put("summary", row.get("summary"));
            m.put("source", row.get("source"));
            m.put("projectId", row.get("project_id"));
            m.put("projectName", row.get("project_name"));
            m.put("updatedAt", row.get("updated_at"));
            resourceItems.add(m);
        }

        // ---- people --------------------------------------------------------
        Scope peopleScope = projectScope("pm.project_id", visibleProjectIds);
        List<Object> peopleParams = new ArrayList<>(peopleScope.params);
        peopleParams.add(like);
        peopleParams.add(like);
        peopleParams.add(like);
        peopleParams.add(like);
        peopleParams.add(RESULT_LIMIT);
        List<Map<String, Object>> peopleRows = jdbc.queryForList(
                "SELECT DISTINCT u.id, u.username, u.name, u.short_name, u.email, u.type,"
                        + " u.title, u.avatar_color, u.created_at"
                        + " FROM users u"
                        + " JOIN project_members pm ON pm.user_id = u.id"
                        + " WHERE " + peopleScope.sql
                        + " AND (u.name" + LIKE + " OR u.username" + LIKE
                        + " OR u.short_name" + LIKE + " OR COALESCE(u.title, '')" + LIKE + ")"
                        + " ORDER BY u.name ASC"
                        + " LIMIT ?",
                peopleParams.toArray());
        List<Map<String, Object>> people = new ArrayList<>();
        for (Map<String, Object> row : peopleRows) people.add(Serializers.toUserPublic(row));

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("matters", matters);
        result.put("discussions", discussionItems);
        result.put("changes", changes);
        result.put("resources", resourceItems);
        result.put("people", people);
        result.put("hiddenCount", (projectId != null && !projectId.isEmpty())
                ? 0 : hiddenCount(like, visibleProjectIds));
        return result;
    }

    private int hiddenCount(String like, List<String> visibleProjectIds) {
        Scope items = hiddenScope("project_id", visibleProjectIds);
        long itemCount = count(
                "SELECT COUNT(*) AS n FROM items"
                        + " WHERE " + items.sql
                        + " AND (code" + LIKE + " OR title" + LIKE
                        + " OR COALESCE(description, '')" + LIKE + ")",
                items, like, like, like);

        Scope discussionScope = hiddenScope("project_id", visibleProjectIds);
        long discussionCount = count(
                "SELECT COUNT(*) AS n FROM discussions d"
                        + " WHERE " + discussionScope.sql
                        + " AND (d.title" + LIKE + " OR COALESCE(d.topic, '')" + LIKE
                        + " OR EXISTS (SELECT 1 FROM messages mq"
                        + " WHERE mq.discussion_id = d.id"
                        + " AND mq.body" + LIKE + "))",
                discussionScope, like, like, like);

        Scope changeScope = hiddenScope("project_id", visibleProjectIds);
        long changeCount = count(
                "SELECT COUNT(*) AS n FROM change_requests"
                        + " WHERE " + changeScope.sql
                        + " AND (code" + LIKE + " OR title" + LIKE
                        + " OR COALESCE(reason, '')" + LIKE + ")",
                changeScope, like, like, like);

        Scope resourceScope = hiddenScope("project_id", visibleProjectIds);
        long resourceCount = count(
                "SELECT COUNT(*) AS n FROM resources"
                        + " WHERE " + resourceScope.sql
                        + " AND (title" + LIKE + " OR COALESCE(summary, '')" + LIKE
                        + " OR COALESCE(content, '')" + LIKE + " OR COALESCE(source, '')" + LIKE + ")",
                resourceScope, like, like, like, like);

        return (int) (itemCount + discussionCount + changeCount + resourceCount);
    }

    private long count(String sql, Scope scope, String... likes) {
        List<Object> params = new ArrayList<>(scope.params);
        for (String like : likes) params.add(like);
        List<Map<String, Object>> rows = jdbc.queryForList(sql, params.toArray());
        if (rows.isEmpty() || rows.get(0).get("n") == null) return 0L;
        return ((Number) rows.get(0).get("n")).longValue();
    }

    private static boolean truthy(Object v) {
        return v != null && !String.valueOf(v).isEmpty();
    }
}
