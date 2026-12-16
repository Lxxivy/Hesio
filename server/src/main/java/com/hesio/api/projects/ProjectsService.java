package com.hesio.api.projects;

import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import com.hesio.common.ProjectAccessService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Projects domain service — port of modules/projects/service.ts.
 */
@Service
public class ProjectsService {

    private static final String PROJECT_SELECT =
            "SELECT p.*, u.name AS u_owner_name, u.short_name AS u_owner_short "
                    + "FROM projects p LEFT JOIN users u ON u.id = p.owner_id";

    private static final List<String> DEFAULT_STAGES = List.of("需求", "设计", "开发", "测试", "发布");

    private final JdbcTemplate jdbc;
    private final AuditService audit;

    public ProjectsService(JdbcTemplate jdbc, AuditService audit) {
        this.jdbc = jdbc;
        this.audit = audit;
    }

    // -----------------------------------------------------------------------
    // Mapping helpers
    // -----------------------------------------------------------------------

    private static Map<String, Object> mapUser(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("username", row.get("username"));
        m.put("name", row.get("name"));
        m.put("shortName", row.get("short_name"));
        m.put("email", row.get("email"));
        m.put("type", row.get("type"));
        m.put("title", row.get("title"));
        m.put("avatarColor", row.get("avatar_color"));
        m.put("createdAt", row.get("created_at"));
        return m;
    }

    private static Map<String, Object> stageDto(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("key", row.get("stage_key"));
        m.put("name", row.get("name"));
        Integer order = Json.intOrNull(row.get("sort_order"));
        m.put("order", order == null ? 0 : order);
        m.put("startDate", row.get("start_date"));
        m.put("endDate", row.get("end_date"));
        return m;
    }

    public List<Map<String, Object>> listStages(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM stages WHERE project_id = ? ORDER BY sort_order ASC, id ASC", projectId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) out.add(stageDto(r));
        return out;
    }

    public List<Map<String, Object>> listMembers(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT pm.role, pm.joined_at, u.id, u.username, u.name, u.short_name, u.email, "
                        + "u.type, u.title, u.avatar_color, u.created_at "
                        + "FROM project_members pm JOIN users u ON u.id = pm.user_id "
                        + "WHERE pm.project_id = ? "
                        + "ORDER BY CASE pm.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, "
                        + "pm.joined_at ASC, u.name ASC",
                projectId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("user", mapUser(r));
            m.put("role", r.get("role"));
            m.put("joinedAt", r.get("joined_at"));
            out.add(m);
        }
        return out;
    }

    public Map<String, Object> getProjectRow(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(PROJECT_SELECT + " WHERE p.id = ?", projectId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /**
     * FR-01 邀请候选：仅在人类账号中按用户名 / 姓名 / 简称 / 邮箱做不区分大小写的子串匹配，
     * 并排除已是项目成员（含 AI 成员）与 agent 账号。调用方（controller）负责限定为项目负责人。
     * 使用 LOCATE 而不是 LIKE，避免关键词中的 % / _ 被当作通配符。
     */
    public List<Map<String, Object>> searchMemberCandidates(String projectId, String keyword, int limit) {
        String needle = keyword.toLowerCase(Locale.ROOT);
        String sql = "SELECT u.id, u.username, u.name, u.short_name, u.email, u.type, u.title, "
                + "u.avatar_color, u.created_at "
                + "FROM users u "
                + "WHERE u.type = 'human' "
                + "AND NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = ? AND pm.user_id = u.id) "
                + "AND (LOCATE(?, LOWER(u.username)) > 0 "
                + "  OR LOCATE(?, LOWER(u.name)) > 0 "
                + "  OR LOCATE(?, LOWER(COALESCE(u.short_name, ''))) > 0 "
                + "  OR LOCATE(?, LOWER(COALESCE(u.email, ''))) > 0) "
                + "ORDER BY (LOWER(u.username) = ? OR LOWER(COALESCE(u.email, '')) = ?) DESC, "
                + "u.name ASC, u.id ASC LIMIT ?";
        List<Map<String, Object>> rows = jdbc.queryForList(sql, projectId, needle, needle, needle, needle,
                needle, needle, limit);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) out.add(mapUser(r));
        return out;
    }

    public Map<String, Object> requireProjectRow(String projectId) {
        Map<String, Object> row = getProjectRow(projectId);
        if (row == null) throw ApiException.notFound("项目不存在");
        return row;
    }

    public Map<String, Object> getProjectDetail(String projectId, String role) {
        Map<String, Object> row = getProjectRow(projectId);
        return row == null ? null : toProjectDetail(row, role);
    }

    private static int countOf(JdbcTemplate jdbc, String sql, Object arg) {
        List<Map<String, Object>> rows = jdbc.queryForList(sql, arg);
        if (rows.isEmpty()) return 0;
        Object v = rows.get(0).get("n");
        return v instanceof Number n ? n.intValue() : 0;
    }

    public Map<String, Object> toProjectSummary(Map<String, Object> row, String role) {
        String projectId = Json.str(row.get("id"));
        List<Map<String, Object>> stages = listStages(projectId);
        String currentStageId = Json.str(row.get("current_stage"));
        Map<String, Object> currentStage = null;
        if (currentStageId != null) {
            for (Map<String, Object> st : stages) {
                if (currentStageId.equals(Json.str(st.get("id")))) {
                    currentStage = st;
                    break;
                }
            }
        }
        int memberCount = countOf(jdbc, "SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?", projectId);
        int itemCount = countOf(jdbc, "SELECT COUNT(*) AS n FROM items WHERE project_id = ?", projectId);

        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("key", row.get("project_key"));
        m.put("name", row.get("name"));
        m.put("goal", row.get("goal"));
        m.put("color", row.get("color"));
        m.put("status", row.get("status"));
        m.put("role", role);
        m.put("currentStage", currentStage);
        m.put("startDate", row.get("start_date"));
        m.put("dueDate", row.get("due_date"));
        m.put("memberCount", memberCount);
        m.put("itemCount", itemCount);
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    public Map<String, Object> toProjectDetail(Map<String, Object> row, String role) {
        Map<String, Object> m = new LinkedHashMap<>(toProjectSummary(row, role));
        String projectId = Json.str(row.get("id"));
        m.put("stages", listStages(projectId));
        m.put("members", listMembers(projectId));
        return m;
    }

    public List<Map<String, Object>> listProjectsForUser(String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT p.*, u.name AS u_owner_name, u.short_name AS u_owner_short, pm.role AS my_role "
                        + "FROM projects p "
                        + "JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ? "
                        + "LEFT JOIN users u ON u.id = p.owner_id "
                        + "ORDER BY p.start_date IS NULL, p.start_date DESC, p.name ASC",
                userId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            String role = Json.str(r.get("my_role"));
            out.add(toProjectSummary(r, role == null ? "viewer" : role));
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // Key / slug helpers
    // -----------------------------------------------------------------------

    private static String normalize(String value) {
        return Normalizer.normalize(value, Normalizer.Form.NFKD).toLowerCase(Locale.ROOT);
    }

    private static String compactKey(String value) {
        String compact = normalize(value).replaceAll("[^a-z0-9]", "");
        if (compact.length() > 8) compact = compact.substring(0, 8);
        if (!compact.isEmpty()) return compact;
        String base36 = Long.toString(System.currentTimeMillis(), 36);
        String tail = base36.length() > 4 ? base36.substring(base36.length() - 4) : base36;
        return "p" + tail;
    }

    private static String slice(String s, int max) {
        return s.length() > max ? s.substring(0, max) : s;
    }

    private String uniqueProjectKey(String key) {
        String candidate = slice(key, 24);
        int n = 1;
        while (!jdbc.queryForList("SELECT 1 FROM projects WHERE project_key = ?", candidate).isEmpty()) {
            n += 1;
            candidate = slice(key, 20) + "-" + n;
        }
        return candidate;
    }

    private String uniqueProjectId(String key) {
        String candidate = key;
        int n = 1;
        while (!jdbc.queryForList("SELECT 1 FROM projects WHERE id = ?", candidate).isEmpty()) {
            n += 1;
            candidate = key + "-" + n;
        }
        return candidate;
    }

    private static String slugifyStage(String name, int index) {
        String slug = normalize(name).replaceAll("[^a-z0-9]+", "-").replaceAll("^-+|-+$", "");
        return slug.isEmpty() ? "stage-" + (index + 1) : slug;
    }

    private static Map<String, Object> projectState(Map<String, Object> row) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("key", row.get("project_key"));
        m.put("name", row.get("name"));
        m.put("goal", row.get("goal"));
        m.put("description", row.get("description"));
        m.put("color", row.get("color"));
        m.put("status", row.get("status"));
        m.put("ownerId", row.get("owner_id"));
        m.put("startDate", row.get("start_date"));
        m.put("dueDate", row.get("due_date"));
        m.put("currentStage", row.get("current_stage"));
        return m;
    }

    // -----------------------------------------------------------------------
    // Mutations
    // -----------------------------------------------------------------------

    @Transactional
    public Map<String, Object> createProject(AuthUser actor, Map<String, Object> input, String ip) {
        String rawKey = Json.str(input.get("key"));
        if (rawKey != null) rawKey = rawKey.trim();
        String name = Json.str(input.get("name"));

        String baseKey;
        if (rawKey != null && !rawKey.isEmpty()) {
            String cleaned = slice(rawKey.replaceAll("[^A-Za-z0-9]", ""), 8);
            baseKey = cleaned.isEmpty() ? compactKey(name) : cleaned;
        } else {
            baseKey = compactKey(name);
        }
        String projectKey = uniqueProjectKey(baseKey);
        String projectId = uniqueProjectId(projectKey);
        String now = Ids.nowIso();

        List<String> stages = new ArrayList<>();
        Object stRaw = input.get("stages");
        if (stRaw instanceof List<?> sl) {
            for (Object o : sl) {
                if (o != null && !String.valueOf(o).trim().isEmpty()) stages.add(String.valueOf(o));
            }
        }
        List<String> stageNames = stages.isEmpty() ? DEFAULT_STAGES : stages;

        jdbc.update(
                "INSERT INTO projects (id, project_key, name, goal, description, color, status, owner_id, "
                        + "current_stage, start_date, due_date, created_at, updated_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, ?)",
                projectId, projectKey, name, input.get("goal"), input.get("description"), input.get("color"),
                actor.id, input.get("startDate"), input.get("dueDate"), now, now);

        Set<String> usedKeys = new HashSet<>();
        List<String> created = new ArrayList<>();
        for (int index = 0; index < stageNames.size(); index++) {
            String stageName = stageNames.get(index);
            String stageKey = slugifyStage(stageName, index);
            while (usedKeys.contains(stageKey)) stageKey = stageKey + "-" + (index + 1);
            usedKeys.add(stageKey);
            String stageId = projectId + ":" + stageKey;
            created.add(stageId);
            jdbc.update(
                    "INSERT INTO stages (id, project_id, stage_key, name, sort_order, start_date, end_date) "
                            + "VALUES (?, ?, ?, ?, ?, NULL, NULL)",
                    stageId, projectId, stageKey, stageName, index);
        }
        jdbc.update("UPDATE projects SET current_stage = ? WHERE id = ?",
                created.isEmpty() ? null : created.get(0), projectId);
        jdbc.update(
                "INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
                projectId, actor.id, now);

        Map<String, Object> row = requireProjectRow(projectId);
        String label = projectKey + " · " + name;
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "create", label)
                        .target("project", projectId, label).project(projectId).ip(ip),
                "创建项目", null, projectState(row), null);
        return toProjectDetail(row, "owner");
    }

    @Transactional
    public Map<String, Object> updateProject(AuthUser actor, Map<String, Object> project,
                                             Map<String, Object> input, String ip) {
        String projectId = Json.str(project.get("id"));
        boolean wasArchived = ProjectAccessService.isArchived(project);
        if (wasArchived) {
            // 归档后只读；负责人仅可提交 {"status":"active"} 解除归档，不能借同一请求夹带其他改动。
            boolean unarchiveOnly = input.size() == 1 && "active".equals(Json.str(input.get("status")));
            if (!unarchiveOnly) {
                throw ApiException.of(409, "project_archived",
                        "项目已归档，仅支持只读查阅；请由项目负责人先解除归档再修改");
            }
        }
        boolean wantArchive = !wasArchived && "archived".equals(Json.str(input.get("status")));
        if (wantArchive) {
            // 归档是一次带前置清单的原子操作：不能借归档请求顺带改名、改负责人或截止日期等。
            List<Map<String, Object>> extraIssues = new ArrayList<>();
            for (String key : input.keySet()) {
                if (!"status".equals(key) && !"closeout".equals(key)) {
                    extraIssues.add(issue(key, "归档请求不能同时修改项目字段；请先保存其他修改，再单独提交归档"));
                }
            }
            if (!extraIssues.isEmpty()) throw ApiException.validation(extraIssues);
            return archiveProject(actor, project, input.get("closeout"), ip);
        }
        if (!wasArchived && input.containsKey("closeout")) {
            throw ApiException.validation(List.of(
                    issue("closeout", "仅当 status 为 archived 的归档请求可以提交结项处置清单")));
        }
        Map<String, Object> before = projectState(project);
        List<String> sets = new ArrayList<>();
        List<Object> params = new ArrayList<>();

        if (input.get("currentStage") != null) {
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT 1 FROM stages WHERE id = ? AND project_id = ?", input.get("currentStage"), projectId);
            if (rows.isEmpty()) throw ApiException.badRequest("阶段不属于该项目");
            sets.add("current_stage = ?");
            params.add(input.get("currentStage"));
        }
        if (input.containsKey("name")) {
            sets.add("name = ?");
            params.add(input.get("name"));
        }
        if (input.containsKey("goal")) {
            sets.add("goal = ?");
            params.add(input.get("goal"));
        }
        if (input.containsKey("description")) {
            sets.add("description = ?");
            params.add(input.get("description"));
        }
        if (input.containsKey("color")) {
            sets.add("color = ?");
            params.add(input.get("color"));
        }
        if (input.containsKey("status")) {
            sets.add("status = ?");
            params.add(input.get("status"));
        }
        if (input.containsKey("startDate")) {
            sets.add("start_date = ?");
            params.add(input.get("startDate"));
        }
        if (input.containsKey("dueDate")) {
            sets.add("due_date = ?");
            params.add(input.get("dueDate"));
        }
        if (sets.isEmpty()) throw ApiException.badRequest("没有需要更新的字段");

        sets.add("updated_at = ?");
        params.add(Ids.nowIso());
        params.add(projectId);
        jdbc.update("UPDATE projects SET " + String.join(", ", sets) + " WHERE id = ?", params.toArray());

        Map<String, Object> updated = requireProjectRow(projectId);
        boolean archived = "archived".equals(Json.str(updated.get("status")));
        String label = Json.str(project.get("project_key")) + " · " + updated.get("name");
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, archived ? "archive" : "update", label)
                        .target("project", projectId, label).project(projectId).ip(ip),
                archived ? "归档项目" : (wasArchived ? "解除项目归档" : "更新项目"),
                before, projectState(updated), null);
        return toProjectDetail(updated, "owner");
    }

    // -----------------------------------------------------------------------
    // FR-12 归档前结项处置清单
    // -----------------------------------------------------------------------

    /** 归档必须逐项处置的阻断项：未完成事项 + 待验收/被驳回待整改的交付物。 */
    private List<Map<String, Object>> archiveBlockers(String projectId) {
        List<Map<String, Object>> out = new ArrayList<>();
        List<Map<String, Object>> items = jdbc.queryForList(
                "SELECT i.id, i.code, i.title, i.status, i.type, i.owner_id, i.due_date, i.blocked, "
                        + "u.name AS owner_name, s.name AS stage_name "
                        + "FROM items i LEFT JOIN users u ON u.id = i.owner_id "
                        + "LEFT JOIN stages s ON s.id = i.stage_id "
                        + "WHERE i.project_id = ? AND i.status NOT IN ('done', 'cancelled') "
                        + "ORDER BY i.position ASC, i.code ASC, i.id ASC",
                projectId);
        for (Map<String, Object> r : items) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("kind", "item");
            m.put("id", r.get("id"));
            m.put("code", r.get("code"));
            m.put("title", r.get("title"));
            m.put("status", r.get("status"));
            m.put("statusLabel", itemStatusLabel(Json.str(r.get("status"))));
            m.put("type", r.get("type"));
            m.put("ownerId", r.get("owner_id"));
            m.put("ownerName", r.get("owner_name"));
            m.put("stageName", r.get("stage_name"));
            m.put("blocked", boolValue(r.get("blocked")));
            m.put("dueDate", r.get("due_date"));
            m.put("itemId", r.get("id"));
            m.put("itemCode", r.get("code"));
            m.put("itemTitle", r.get("title"));
            m.put("version", null);
            out.add(m);
        }
        List<Map<String, Object>> deliverables = jdbc.queryForList(
                "SELECT d.id, d.name, d.version, d.status, d.uploaded_by, "
                        + "i.id AS item_id, i.code AS item_code, i.title AS item_title, "
                        + "u.name AS owner_name "
                        + "FROM item_deliverables d JOIN items i ON i.id = d.item_id "
                        + "LEFT JOIN users u ON u.id = d.uploaded_by "
                        + "WHERE i.project_id = ? AND d.status IN ('submitted', 'rejected') "
                        + "ORDER BY i.code ASC, d.created_at ASC, d.id ASC",
                projectId);
        for (Map<String, Object> r : deliverables) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            String status = Json.str(r.get("status"));
            m.put("kind", "deliverable");
            m.put("id", r.get("id"));
            m.put("code", r.get("item_code"));
            m.put("title", r.get("name"));
            m.put("status", status);
            m.put("statusLabel", "submitted".equals(status) ? "待验收" : "已驳回，待重新提交");
            m.put("type", "deliverable");
            m.put("ownerId", r.get("uploaded_by"));
            m.put("ownerName", r.get("owner_name"));
            m.put("stageName", null);
            m.put("blocked", false);
            m.put("dueDate", null);
            m.put("itemId", r.get("item_id"));
            m.put("itemCode", r.get("item_code"));
            m.put("itemTitle", r.get("item_title"));
            m.put("version", r.get("version"));
            out.add(m);
        }
        return out;
    }

    private static String itemStatusLabel(String status) {
        if (status == null) return "—";
        return switch (status) {
            case "draft" -> "草稿";
            case "todo" -> "待办";
            case "doing" -> "进行中";
            case "review" -> "待验收";
            case "done" -> "已完成";
            case "cancelled" -> "已取消";
            default -> status;
        };
    }

    private static boolean boolValue(Object value) {
        if (value instanceof Boolean b) return b;
        if (value instanceof Number n) return n.intValue() != 0;
        return false;
    }

    /** 当前可用的后续跟进人：具有写入角色的项目成员（包括项目内 AI 协作成员）。 */
    private Map<String, Map<String, Object>> followUpMembers(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT u.id, u.name, u.username, u.type, pm.role "
                        + "FROM project_members pm JOIN users u ON u.id = pm.user_id "
                        + "WHERE pm.project_id = ? AND pm.role IN ('owner', 'member') "
                        + "ORDER BY CASE pm.role WHEN 'owner' THEN 0 ELSE 1 END, u.name ASC",
                projectId);
        Map<String, Map<String, Object>> out = new LinkedHashMap<>();
        for (Map<String, Object> r : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("id", r.get("id"));
            m.put("name", r.get("name"));
            m.put("username", r.get("username"));
            m.put("type", r.get("type"));
            m.put("role", r.get("role"));
            out.put(Json.str(r.get("id")), m);
        }
        return out;
    }

    public Map<String, Object> getArchiveCheck(String projectId) {
        Map<String, Object> project = requireProjectRow(projectId);
        boolean archived = ProjectAccessService.isArchived(project);
        List<Map<String, Object>> blockers = archiveBlockers(projectId);
        int itemCount = 0;
        int deliverableCount = 0;
        for (Map<String, Object> b : blockers) {
            if ("item".equals(b.get("kind"))) itemCount++;
            else deliverableCount++;
        }
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("projectId", projectId);
        out.put("status", project.get("status"));
        out.put("archived", archived);
        out.put("canArchive", !archived);
        out.put("requiresDisposition", !blockers.isEmpty());
        out.put("blockerCount", blockers.size());
        out.put("unfinishedItemCount", itemCount);
        out.put("pendingDeliverableCount", deliverableCount);
        out.put("blockers", blockers);
        out.put("followUpMembers", new ArrayList<>(followUpMembers(projectId).values()));
        out.put("latestRecord", latestArchiveRecord(projectId));
        out.put("generatedAt", Ids.nowIso());
        return out;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> objectMap(Object raw) {
        return (Map<String, Object>) raw;
    }

    private static Map<String, Object> issue(String path, String message) {
        LinkedHashMap<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    private static String blockerKey(String kind, String id) {
        return kind + ":" + id;
    }

    private record CloseoutInput(String note, List<Map<String, Object>> resolutions) {}

    /**
     * 校验 closeout 的结构、处置完整性、跟进人成员资格；只整理数据，不写库。
     * 所有校验错误一次性汇总为 validation_error details，便于前端逐项定位。
     */
    private CloseoutInput validateCloseout(String projectId, Object raw, List<Map<String, Object>> blockers) {
        List<Map<String, Object>> issues = new ArrayList<>();
        List<Map<String, Object>> normalized = new ArrayList<>();
        String note = null;
        List<?> list = null;
        if (raw != null) {
            if (!(raw instanceof Map<?, ?> rawMap)) {
                throw ApiException.validation(List.of(issue("closeout", "Invalid input: expected object, received array or scalar")));
            }
            Map<String, Object> closeout = objectMap(rawMap);
            for (String key : closeout.keySet()) {
                if (!"note".equals(key) && !"resolutions".equals(key)) {
                    issues.add(issue("closeout." + key, "Unrecognized key: " + key));
                }
            }
            if (closeout.containsKey("note") && closeout.get("note") != null) {
                Object rawNote = closeout.get("note");
                if (!(rawNote instanceof String s)) {
                    issues.add(issue("closeout.note", "Invalid input: expected string"));
                } else {
                    String t = s.trim();
                    if (t.length() > 1000) issues.add(issue("closeout.note", "归档说明不能超过 1000 个字符"));
                    else if (!t.isEmpty()) note = t;
                }
            }
            Object rawList = closeout.get("resolutions");
            if (rawList != null) {
                if (!(rawList instanceof List<?> l)) {
                    issues.add(issue("closeout.resolutions", "Invalid input: expected array"));
                } else {
                    list = l;
                }
            }
        }
        if (blockers.isEmpty()) {
            if (list != null && !list.isEmpty()) {
                issues.add(issue("closeout.resolutions", "当前没有待结项的阻断项，不应提交处置项"));
            }
        } else if (list == null || list.isEmpty()) {
            issues.add(issue("closeout.resolutions", "存在未完成事项或待处理交付物，请逐项填写处置方式"));
        }

        Map<String, Map<String, Object>> validBlockers = new LinkedHashMap<>();
        for (Map<String, Object> b : blockers) {
            validBlockers.put(blockerKey(Json.str(b.get("kind")), Json.str(b.get("id"))), b);
        }
        Map<String, Map<String, Object>> members = followUpMembers(projectId);
        Set<String> seen = new HashSet<>();
        if (list != null) {
            for (int i = 0; i < list.size(); i++) {
                String p = "closeout.resolutions[" + i + "]";
                Object item = list.get(i);
                if (!(item instanceof Map<?, ?> mRaw)) {
                    issues.add(issue(p, "Invalid input: expected object"));
                    continue;
                }
                Map<String, Object> m = objectMap(mRaw);
                for (String key : m.keySet()) {
                    if (!Set.of("kind", "id", "disposition", "note", "followUpOwnerId").contains(key)) {
                        issues.add(issue(p + "." + key, "Unrecognized key: " + key));
                    }
                }
                String kind = closeoutString(issues, m, p, "kind", true, 16);
                String id = closeoutString(issues, m, p, "id", true, 64);
                String disposition = closeoutString(issues, m, p, "disposition", true, 16);
                String noteText = closeoutString(issues, m, p, "note", true, 500);
                String followId = closeoutString(issues, m, p, "followUpOwnerId", false, 64);

                if (kind != null && !"item".equals(kind) && !"deliverable".equals(kind)) {
                    issues.add(issue(p + ".kind", "处置项类型只能是 item 或 deliverable"));
                }
                if (disposition != null && !"carry_over".equals(disposition) && !"waived".equals(disposition)) {
                    issues.add(issue(p + ".disposition", "处置方式只能是 carry_over（后续跟进）或 waived（不再推进）"));
                }
                if (noteText != null && noteText.isEmpty()) {
                    issues.add(issue(p + ".note", "请填写处置说明"));
                }
                String followName = null;
                if ("carry_over".equals(disposition)) {
                    if (followId == null || followId.isEmpty()) {
                        issues.add(issue(p + ".followUpOwnerId", "选择后续跟进时必须指定项目内的跟进人"));
                    } else if (members.containsKey(followId)) {
                        followName = Json.str(members.get(followId).get("name"));
                    } else {
                        issues.add(issue(p + ".followUpOwnerId", "跟进人必须是当前项目负责人或具有写入权限的成员"));
                    }
                } else if ("waived".equals(disposition) && followId != null && !followId.isEmpty()) {
                    issues.add(issue(p + ".followUpOwnerId", "不再推进的处置项不应指定跟进人"));
                }
                if (kind != null && id != null && !id.isEmpty()) {
                    String key = blockerKey(kind, id);
                    if (!seen.add(key)) {
                        issues.add(issue(p + ".id", "同一阻断项只能处置一次：" + key));
                    } else if (!validBlockers.containsKey(key)) {
                        issues.add(issue(p + ".id", "该处置项不是当前项目的待结项阻断项：" + key));
                    }
                }
                LinkedHashMap<String, Object> r = new LinkedHashMap<>();
                r.put("kind", kind);
                r.put("id", id);
                r.put("disposition", disposition);
                r.put("note", noteText == null ? "" : noteText.trim());
                r.put("followUpOwnerId", "carry_over".equals(disposition) ? followId : null);
                r.put("followUpOwnerName", followName);
                normalized.add(r);
            }
            for (Map<String, Object> b : blockers) {
                String key = blockerKey(Json.str(b.get("kind")), Json.str(b.get("id")));
                if (!seen.contains(key)) {
                    issues.add(issue("closeout.resolutions", "缺少处置项：" + b.get("code") + " · " + b.get("title")));
                }
            }
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);
        return new CloseoutInput(note, normalized);
    }

    private static String closeoutString(List<Map<String, Object>> issues, Map<String, Object> m,
                                         String path, String key, boolean required, int max) {
        Object v = m.get(key);
        if (v == null) {
            if (required) issues.add(issue(path + "." + key, "缺少必填字段"));
            return null;
        }
        if (!(v instanceof String s)) {
            issues.add(issue(path + "." + key, "Invalid input: expected string"));
            return null;
        }
        String t = s.trim();
        if (required && t.isEmpty()) {
            issues.add(issue(path + "." + key, "不能为空"));
            return null;
        }
        if (t.length() > max) {
            issues.add(issue(path + "." + key, "内容过长，最多 " + max + " 个字符"));
            return null;
        }
        return t;
    }

    private Map<String, Object> archiveProject(AuthUser actor, Map<String, Object> project,
                                                Object rawCloseout, String ip) {
        String projectId = Json.str(project.get("id"));
        Map<String, Object> before = projectState(project);
        List<Map<String, Object>> blockers = archiveBlockers(projectId);
        Map<String, Map<String, Object>> blockerByKey = new LinkedHashMap<>();
        for (Map<String, Object> b : blockers) {
            blockerByKey.put(blockerKey(Json.str(b.get("kind")), Json.str(b.get("id"))), b);
        }
        CloseoutInput closeout = validateCloseout(projectId, rawCloseout, blockers);
        String now = Ids.nowIso();
        String recordId = Ids.newId("arc");
        jdbc.update("INSERT INTO project_archive_records (id, project_id, archived_by, archived_by_name, archived_at, closeout_note, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                recordId, projectId, actor.id, actor.name, now, closeout.note(), now);
        List<Map<String, Object>> auditRows = new ArrayList<>();
        int carry = 0;
        int waived = 0;
        for (Map<String, Object> r : closeout.resolutions()) {
            String key = blockerKey(Json.str(r.get("kind")), Json.str(r.get("id")));
            Map<String, Object> b = blockerByKey.get(key);
            jdbc.update("INSERT INTO project_archive_resolutions (id, archive_id, project_id, blocker_kind, blocker_id, "
                            + "blocker_code, blocker_title, blocker_status, disposition, note, follow_up_owner_id, "
                            + "follow_up_owner_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId("ars"), recordId, projectId, b.get("kind"), b.get("id"), b.get("code"), b.get("title"),
                    b.get("status"), r.get("disposition"), r.get("note"), r.get("followUpOwnerId"),
                    r.get("followUpOwnerName"), now);
            if ("carry_over".equals(r.get("disposition"))) carry++;
            else waived++;
            LinkedHashMap<String, Object> ar = new LinkedHashMap<>();
            ar.put("kind", b.get("kind"));
            ar.put("blockerId", b.get("id"));
            ar.put("code", b.get("code"));
            ar.put("title", b.get("title"));
            ar.put("disposition", r.get("disposition"));
            ar.put("note", r.get("note"));
            ar.put("followUpOwnerId", r.get("followUpOwnerId"));
            ar.put("followUpOwnerName", r.get("followUpOwnerName"));
            auditRows.add(ar);
        }
        jdbc.update("UPDATE projects SET status = 'archived', updated_at = ? WHERE id = ?", now, projectId);
        Map<String, Object> updated = requireProjectRow(projectId);
        String label = Json.str(project.get("project_key")) + " · " + updated.get("name");
        LinkedHashMap<String, Object> extra = new LinkedHashMap<>();
        extra.put("archiveRecordId", recordId);
        extra.put("closeoutNote", closeout.note());
        extra.put("blockerCount", blockers.size());
        extra.put("carryOverCount", carry);
        extra.put("waivedCount", waived);
        extra.put("resolutions", auditRows);
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "archive", label)
                        .target("project", projectId, label).project(projectId).ip(ip),
                blockers.isEmpty() ? "归档项目（无需结项处置）" : "归档项目（已逐项结项处置）",
                before, projectState(updated), extra);
        return toProjectDetail(updated, "owner");
    }

    private Map<String, Object> latestArchiveRecord(String projectId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM project_archive_records WHERE project_id = ? "
                        + "ORDER BY archived_at DESC, created_at DESC, id DESC LIMIT 1", projectId);
        if (rows.isEmpty()) return null;
        Map<String, Object> r = rows.get(0);
        String archiveId = Json.str(r.get("id"));
        List<Map<String, Object>> resolutionRows = jdbc.queryForList(
                "SELECT * FROM project_archive_resolutions WHERE archive_id = ? ORDER BY created_at ASC, blocker_kind DESC, blocker_code ASC, id ASC",
                archiveId);
        List<Map<String, Object>> resolutions = new ArrayList<>();
        int carry = 0;
        int waived = 0;
        for (Map<String, Object> rr : resolutionRows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("kind", rr.get("blocker_kind"));
            m.put("blockerId", rr.get("blocker_id"));
            m.put("code", rr.get("blocker_code"));
            m.put("title", rr.get("blocker_title"));
            m.put("status", rr.get("blocker_status"));
            String disposition = Json.str(rr.get("disposition"));
            m.put("disposition", disposition);
            m.put("note", rr.get("note"));
            if (rr.get("follow_up_owner_id") == null) m.put("followUpOwner", null);
            else {
                LinkedHashMap<String, Object> owner = new LinkedHashMap<>();
                owner.put("id", rr.get("follow_up_owner_id"));
                owner.put("name", rr.get("follow_up_owner_name"));
                m.put("followUpOwner", owner);
            }
            if ("carry_over".equals(disposition)) carry++;
            else if ("waived".equals(disposition)) waived++;
            resolutions.add(m);
        }
        LinkedHashMap<String, Object> archivedBy = new LinkedHashMap<>();
        archivedBy.put("id", r.get("archived_by"));
        archivedBy.put("name", r.get("archived_by_name"));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("id", archiveId);
        out.put("projectId", r.get("project_id"));
        out.put("archivedBy", archivedBy);
        out.put("archivedAt", r.get("archived_at"));
        out.put("note", r.get("closeout_note"));
        out.put("blockerCount", resolutions.size());
        out.put("carryOverCount", carry);
        out.put("waivedCount", waived);
        out.put("resolutions", resolutions);
        return out;
    }

    private void assertUserExists(String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT 1 FROM users WHERE id = ?", userId);
        if (rows.isEmpty()) throw ApiException.notFound("用户不存在");
    }

    private String userType(String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT type FROM users WHERE id = ?", userId);
        return rows.isEmpty() ? null : Json.str(rows.get(0).get("type"));
    }

    /**
     * FR-01 成员管理只面向人类账号：AI 协作成员由 AgentsService 同步维护 project_members 与 project_agents，
     * 若允许从通用成员接口直接加入/改角色/移除，会产生无画像的 AI 成员或孤立的 project_agents 记录。
     */
    private void assertHumanMemberTarget(String userId) {
        if (!"human".equals(userType(userId))) {
            throw ApiException.badRequest("仅支持邀请人类账号；AI 协作成员请在「AI 协作」页管理");
        }
    }

    private String memberRole(String projectId, String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);
        return rows.isEmpty() ? null : Json.str(rows.get(0).get("role"));
    }

    @Transactional
    public List<Map<String, Object>> addProjectMember(AuthUser actor, Map<String, Object> project,
                                                      String userId, String role, String ip) {
        ProjectAccessService.assertWritable(project);
        String projectId = Json.str(project.get("id"));
        assertUserExists(userId);
        assertHumanMemberTarget(userId);

        if (memberRole(projectId, userId) != null) throw ApiException.conflict("该用户已是项目成员");
        if ("owner".equals(role) && !userId.equals(Json.str(project.get("owner_id")))) {
            throw ApiException.conflict("项目已存在负责人，请使用角色变更接口转让");
        }

        jdbc.update("INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
                projectId, userId, role, Ids.nowIso());

        String key = Json.str(project.get("project_key"));
        String label = key + " · " + userId + " (" + role + ")";
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "create", label)
                        .target("project_member", projectId + ":" + userId, label).project(projectId).ip(ip),
                "新增项目成员", null, Maps.of("userId", userId, "role", role), null);
        return listMembers(projectId);
    }

    @Transactional
    public List<Map<String, Object>> updateProjectMemberRole(AuthUser actor, Map<String, Object> project,
                                                             String userId, String role, String ip) {
        ProjectAccessService.assertWritable(project);
        String projectId = Json.str(project.get("id"));
        String existingRole = memberRole(projectId, userId);
        if (existingRole == null) throw ApiException.notFound("该项目中没有此成员");
        if (!"human".equals(userType(userId))) {
            throw ApiException.badRequest("AI 协作成员的职责与权限请在「AI 协作」页管理");
        }
        if (existingRole.equals(role)) throw ApiException.badRequest("角色未发生变化");

        if ("owner".equals(role)) {
            jdbc.update("UPDATE project_members SET role = 'member' WHERE project_id = ? AND user_id = ?",
                    projectId, project.get("owner_id"));
            jdbc.update("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?",
                    role, projectId, userId);
            jdbc.update("UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?",
                    userId, Ids.nowIso(), projectId);
        } else {
            if (userId.equals(Json.str(project.get("owner_id")))) {
                throw ApiException.conflict("不能直接降级负责人，请先转让负责人");
            }
            jdbc.update("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?",
                    role, projectId, userId);
        }

        String key = Json.str(project.get("project_key"));
        String label = key + " · " + userId + " (" + existingRole + " → " + role + ")";
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", label)
                        .target("project_member", projectId + ":" + userId, label).project(projectId).ip(ip),
                "变更项目成员角色",
                Maps.of("userId", userId, "role", existingRole),
                Maps.of("userId", userId, "role", role), null);
        return listMembers(projectId);
    }

    @Transactional
    public List<Map<String, Object>> removeProjectMember(AuthUser actor, Map<String, Object> project,
                                                         String userId, String ip) {
        ProjectAccessService.assertWritable(project);
        String projectId = Json.str(project.get("id"));
        String existingRole = memberRole(projectId, userId);
        if (existingRole == null) throw ApiException.notFound("该项目中没有此成员");
        if (!"human".equals(userType(userId))) {
            throw ApiException.badRequest("AI 协作成员请在「AI 协作」页移除");
        }
        if (userId.equals(Json.str(project.get("owner_id")))) {
            throw ApiException.conflict("不能移除项目负责人，请先转让负责人");
        }

        jdbc.update("DELETE FROM project_members WHERE project_id = ? AND user_id = ?", projectId, userId);

        String key = Json.str(project.get("project_key"));
        String label = key + " · " + userId;
        audit.recordDiff(
                AuditEntry.of(actor.id, actor.name, "update", label)
                        .target("project_member", projectId + ":" + userId, label).project(projectId).ip(ip),
                "移除项目成员",
                Maps.of("userId", userId, "role", existingRole), null, null);
        return listMembers(projectId);
    }

    // -----------------------------------------------------------------------
    // Audit log listing (owner only, guarded in the controller)
    // -----------------------------------------------------------------------

    public Map<String, Object> listAuditLogs(String projectId, String action, int page, int pageSize) {
        StringBuilder where = new StringBuilder("a.project_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(projectId);
        if (action != null && !action.isEmpty()) {
            where.append(" AND a.action = ?");
            params.add(action);
        }

        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS total FROM audit_log a WHERE " + where, params.toArray());
        long total = 0;
        if (!countRows.isEmpty() && countRows.get(0).get("total") instanceof Number n) total = n.longValue();

        List<Object> args = new ArrayList<>(params);
        args.add(pageSize);
        args.add((page - 1) * pageSize);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT a.*, u.name AS actor_display, u.short_name AS actor_short "
                        + "FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id "
                        + "WHERE " + where
                        + " ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?",
                args.toArray());

        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("id", row.get("id"));
            String actorId = row.get("actor_id") == null ? null : String.valueOf(row.get("actor_id"));
            if (actorId != null && !actorId.isEmpty()) {
                String actorName = row.get("actor_name") == null ? null : String.valueOf(row.get("actor_name"));
                Object displayObj = row.get("actor_display");
                Object shortObj = row.get("actor_short");
                String display = displayObj == null ? actorName : String.valueOf(displayObj);
                String shortName;
                if (shortObj != null) {
                    shortName = String.valueOf(shortObj);
                } else {
                    shortName = actorName == null ? null : slice(actorName, 1);
                }
                LinkedHashMap<String, Object> ref = new LinkedHashMap<>();
                ref.put("id", actorId);
                ref.put("name", display);
                ref.put("shortName", shortName);
                m.put("actor", ref);
            } else {
                m.put("actor", null);
            }
            m.put("action", row.get("action"));
            m.put("targetType", row.get("target_type"));
            m.put("targetId", row.get("target_id"));
            m.put("targetLabel", row.get("target_label"));
            m.put("projectId", row.get("project_id"));
            m.put("ip", row.get("ip"));
            m.put("detail", row.get("detail"));
            m.put("createdAt", row.get("created_at"));
            items.add(m);
        }

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("total", total);
        out.put("items", items);
        out.put("page", page);
        out.put("pageSize", pageSize);
        return out;
    }
}
