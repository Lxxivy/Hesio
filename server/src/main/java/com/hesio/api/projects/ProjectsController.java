package com.hesio.api.projects;

import com.hesio.api.items.ItemsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Projects HTTP API — port of modules/projects/routes.ts (all under /api).
 *
 * Guard order is intentionally legacy-compatible: membership/role is checked
 * against the raw :projectId first (no project existence lookup, matching the
 * old requireProjectRole preHandler), and only then does the handler resolve
 * the project (404 项目不存在).
 */
@RestController
@RequestMapping("/api")
public class ProjectsController {

    private static final List<String> READ_ROLES = List.of("owner", "member", "viewer");
    private static final List<String> WRITE_ROLES = List.of("owner", "member");
    private static final List<String> OWNER_ROLES = List.of("owner");
    private static final List<String> PROJECT_STATUSES = List.of("active", "archived");
    private static final List<String> MEMBER_ROLES = List.of("owner", "member", "viewer");
    private static final List<String> ITEM_STATUSES = List.of("draft", "todo", "doing", "review", "done");
    private static final List<String> ITEM_QUERY_STATUSES = List.of("draft", "todo", "doing", "review", "done", "cancelled");
    private static final List<String> ITEM_TYPES = List.of("task", "milestone", "decision");
    private static final List<String> AUDIT_ACTIONS = List.of(
            "create", "update", "accept", "reject", "approve", "block", "archive", "login", "logout");
    private static final Pattern DATE = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}$");
    private static final Pattern PROJECT_KEY = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9-]{0,23}$");

    private final ProjectsService projects;
    private final ItemsService items;
    private final ProjectAccessService access;

    public ProjectsController(ProjectsService projects, ItemsService items, ProjectAccessService access) {
        this.projects = projects;
        this.items = items;
        this.access = access;
    }

    // -----------------------------------------------------------------------
    // Hand-written zod-equivalent validation
    // -----------------------------------------------------------------------

    private static final class V {
        final List<Map<String, Object>> issues = new ArrayList<>();

        void add(String path, String message) {
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("path", path);
            m.put("message", message);
            issues.add(m);
        }

        void fail() {
            if (!issues.isEmpty()) throw ApiException.validation(issues);
        }
    }

    private static String jsType(Object v) {
        if (v == null) return "null";
        if (v instanceof String) return "string";
        if (v instanceof Boolean) return "boolean";
        if (v instanceof Number) return "number";
        if (v instanceof List<?>) return "array";
        if (v instanceof Map<?, ?>) return "object";
        return "object";
    }

    private static boolean isJsSpace(char c) {
        return c <= 0x20 || c == 0xA0 || c == 0xFEFF || c == 0x1680
                || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029
                || c == 0x202F || c == 0x205F || c == 0x3000;
    }

    private static String trimJs(String s) {
        int start = 0;
        int end = s.length();
        while (start < end && isJsSpace(s.charAt(start))) start++;
        while (end > start && isJsSpace(s.charAt(end - 1))) end--;
        return s.substring(start, end);
    }

    private static String typeMsg(String expected, boolean has) {
        return "Invalid input: expected " + expected + ", received " + (has ? "null" : "undefined");
    }

    private static String str(V v, String path, Map<String, Object> o, String key,
                              boolean required, boolean nullable, boolean trim) {
        boolean has = o.containsKey(key);
        Object raw = o.get(key);
        if (raw == null) {
            if (has) {
                if (!nullable) v.add(path, typeMsg("string", true));
            } else if (required) {
                v.add(path, typeMsg("string", false));
            }
            return null;
        }
        if (!(raw instanceof String s)) {
            v.add(path, "Invalid input: expected string, received " + jsType(raw));
            return null;
        }
        return trim ? trimJs(s) : s;
    }

    private static void checkLen(V v, String path, String s, int min, String minMsg, int max) {
        if (s == null) return;
        if (s.length() < min) {
            v.add(path, minMsg != null ? minMsg
                    : "Too small: expected string to have >=" + min + " characters");
        }
        if (max > 0 && s.length() > max) {
            v.add(path, "Too big: expected string to have <=" + max + " characters");
        }
    }

    private static String invalidOption(List<String> allowed) {
        StringBuilder sb = new StringBuilder("Invalid option: expected one of ");
        for (int i = 0; i < allowed.size(); i++) {
            if (i > 0) sb.append("|");
            sb.append('"').append(allowed.get(i)).append('"');
        }
        return sb.toString();
    }

    private static String enumVal(V v, String path, Map<String, Object> o, String key,
                                  boolean required, boolean nullable, List<String> allowed) {
        String s = str(v, path, o, key, required, nullable, false);
        if (s != null && !allowed.contains(s)) {
            v.add(path, invalidOption(allowed));
            return null;
        }
        return s;
    }

    private static Boolean boolVal(V v, String path, Map<String, Object> o, String key,
                                   boolean required, boolean nullable) {
        boolean has = o.containsKey(key);
        Object raw = o.get(key);
        if (raw == null) {
            if (has) {
                if (!nullable) v.add(path, typeMsg("boolean", true));
            } else if (required) {
                v.add(path, typeMsg("boolean", false));
            }
            return null;
        }
        if (!(raw instanceof Boolean b)) {
            v.add(path, "Invalid input: expected boolean, received " + jsType(raw));
            return null;
        }
        return b;
    }

    private static List<?> arrVal(V v, String path, Map<String, Object> o, String key,
                                  boolean required, boolean nullable) {
        boolean has = o.containsKey(key);
        Object raw = o.get(key);
        if (raw == null) {
            if (has) {
                if (!nullable) v.add(path, typeMsg("array", true));
            } else if (required) {
                v.add(path, typeMsg("array", false));
            }
            return null;
        }
        if (!(raw instanceof List<?> l)) {
            v.add(path, "Invalid input: expected array, received " + jsType(raw));
            return null;
        }
        return l;
    }

    private static List<Object> tagList(V v, Map<String, Object> raw) {
        List<?> arr = arrVal(v, "tags", raw, "tags", false, false);
        if (arr == null) return new ArrayList<>();
        if (arr.size() > 20) v.add("tags", "Too big: expected array to have <=20 items");
        List<Object> out = new ArrayList<>();
        for (int i = 0; i < arr.size(); i++) {
            Object item = arr.get(i);
            String p = "tags." + i;
            if (!(item instanceof String s)) {
                v.add(p, "Invalid input: expected string, received " + jsType(item));
                continue;
            }
            String t = trimJs(s);
            if (t.length() < 1) v.add(p, "Too small: expected string to have >=1 characters");
            if (t.length() > 50) v.add(p, "Too big: expected string to have <=50 characters");
            out.add(t);
        }
        return out;
    }

    private static List<Object> dependsOnList(V v, Map<String, Object> raw) {
        List<?> arr = arrVal(v, "dependsOn", raw, "dependsOn", false, false);
        if (arr == null) return new ArrayList<>();
        if (arr.size() > 50) v.add("dependsOn", "Too big: expected array to have <=50 items");
        List<Object> out = new ArrayList<>();
        for (int i = 0; i < arr.size(); i++) {
            Object item = arr.get(i);
            String p = "dependsOn." + i;
            if (!(item instanceof String s)) {
                v.add(p, "Invalid input: expected string, received " + jsType(item));
                continue;
            }
            if (s.length() < 1) v.add(p, "Too small: expected string to have >=1 characters");
            out.add(s);
        }
        return out;
    }

    private static List<Object> parseAcceptance(V v, Map<String, Object> raw) {
        List<?> arr = arrVal(v, "acceptance", raw, "acceptance", true, false);
        if (arr == null) return new ArrayList<>();
        if (arr.size() < 1) v.add("acceptance", "至少需要一条验收条件");
        if (arr.size() > 50) v.add("acceptance", "Too big: expected array to have <=50 items");
        List<Object> out = new ArrayList<>();
        for (int i = 0; i < arr.size(); i++) {
            Object item = arr.get(i);
            String p = "acceptance." + i;
            if (!(item instanceof Map<?, ?> mRaw)) {
                v.add(p, "Invalid input: expected object, received " + jsType(item));
                continue;
            }
            @SuppressWarnings("unchecked")
            Map<String, Object> m = (Map<String, Object>) mRaw;
            String text = str(v, p + ".text", m, "text", true, false, true);
            if (text != null) checkLen(v, p + ".text", text, 1, null, 500);
            Boolean done = boolVal(v, p + ".done", m, "done", false, false);
            LinkedHashMap<String, Object> e = new LinkedHashMap<>();
            e.put("text", text);
            e.put("done", done != null ? done : false);
            out.add(e);
        }
        return out;
    }

    private static String queryStr(V v, String key, String raw, int min, Integer max) {
        if (raw == null) return null;
        if (raw.length() < min) {
            v.add(key, "Too small: expected string to have >=" + min + " characters");
            return null;
        }
        if (max != null && raw.length() > max) {
            v.add(key, "Too big: expected string to have <=" + max + " characters");
            return null;
        }
        return raw;
    }

    private static String queryEnum(V v, String key, String raw, List<String> allowed) {
        if (raw == null) return null;
        if (!allowed.contains(raw)) {
            v.add(key, invalidOption(allowed));
            return null;
        }
        return raw;
    }

    private static Integer queryNum(V v, String key, String raw, int def, int min, Integer max) {
        if (raw == null) return def;
        String t = raw.strip();
        double d;
        if (t.isEmpty()) {
            d = 0;
        } else {
            try {
                d = Double.parseDouble(t);
            } catch (Exception e) {
                v.add(key, "Invalid input: expected number, received NaN");
                return null;
            }
        }
        if (Double.isNaN(d)) {
            v.add(key, "Invalid input: expected number, received NaN");
            return null;
        }
        if (Double.isInfinite(d)) {
            v.add(key, "Invalid input: expected number, received Infinity");
            return null;
        }
        if (d != Math.floor(d)) {
            v.add(key, "Invalid input: expected int, received number");
            return null;
        }
        if (d < min) {
            v.add(key, "Too small: expected number to be >=" + min);
            return null;
        }
        if (max != null && d > max) {
            v.add(key, "Too big: expected number to be <=" + max);
            return null;
        }
        return (int) d;
    }

    private static Map<String, Object> emptyIfNull(Map<String, Object> body) {
        return body == null ? new LinkedHashMap<>() : body;
    }

    // -----------------------------------------------------------------------
    // Request-body parsers
    // -----------------------------------------------------------------------

    private static Map<String, Object> parseCreateProjectBody(Map<String, Object> raw) {
        V v = new V();
        Map<String, Object> out = new LinkedHashMap<>();

        String key = str(v, "key", raw, "key", false, true, true);
        if (key != null && !PROJECT_KEY.matcher(key).matches()) v.add("key", "项目代号应为字母数字");
        out.put("key", key);

        String name = str(v, "name", raw, "name", true, false, true);
        if (name != null) checkLen(v, "name", name, 1, "项目名称不能为空", 100);
        out.put("name", name);

        String goal = str(v, "goal", raw, "goal", false, true, false);
        checkLen(v, "goal", goal, 0, null, 2000);
        out.put("goal", goal);

        String description = str(v, "description", raw, "description", false, true, false);
        checkLen(v, "description", description, 0, null, 20000);
        out.put("description", description);

        String color = str(v, "color", raw, "color", false, true, false);
        checkLen(v, "color", color, 0, null, 32);
        out.put("color", color);

        String startDate = str(v, "startDate", raw, "startDate", false, true, false);
        if (startDate != null && !DATE.matcher(startDate).matches()) v.add("startDate", "日期格式应为 YYYY-MM-DD");
        out.put("startDate", startDate);

        String dueDate = str(v, "dueDate", raw, "dueDate", false, true, false);
        if (dueDate != null && !DATE.matcher(dueDate).matches()) v.add("dueDate", "日期格式应为 YYYY-MM-DD");
        out.put("dueDate", dueDate);

        List<?> stagesArr = arrVal(v, "stages", raw, "stages", false, false);
        List<String> stagesOut = null;
        if (stagesArr != null) {
            if (stagesArr.size() < 1) v.add("stages", "Too small: expected array to have >=1 items");
            if (stagesArr.size() > 20) v.add("stages", "Too big: expected array to have <=20 items");
            stagesOut = new ArrayList<>();
            for (int i = 0; i < stagesArr.size(); i++) {
                Object item = stagesArr.get(i);
                String p = "stages." + i;
                if (!(item instanceof String s)) {
                    v.add(p, "Invalid input: expected string, received " + jsType(item));
                    continue;
                }
                String t = trimJs(s);
                if (t.length() < 1) v.add(p, "Too small: expected string to have >=1 characters");
                if (t.length() > 50) v.add(p, "Too big: expected string to have <=50 characters");
                stagesOut.add(t);
            }
        }
        out.put("stages", stagesOut);

        v.fail();
        return out;
    }

    private static Map<String, Object> parseUpdateProjectBody(Map<String, Object> raw) {
        V v = new V();
        Map<String, Object> out = new LinkedHashMap<>();

        if (raw.containsKey("name")) {
            String name = str(v, "name", raw, "name", false, false, true);
            checkLen(v, "name", name, 1, null, 100);
            out.put("name", name);
        }
        if (raw.containsKey("goal")) {
            String goal = str(v, "goal", raw, "goal", false, true, false);
            checkLen(v, "goal", goal, 0, null, 2000);
            out.put("goal", goal);
        }
        if (raw.containsKey("description")) {
            String desc = str(v, "description", raw, "description", false, true, false);
            checkLen(v, "description", desc, 0, null, 20000);
            out.put("description", desc);
        }
        if (raw.containsKey("color")) {
            String color = str(v, "color", raw, "color", false, true, false);
            checkLen(v, "color", color, 0, null, 32);
            out.put("color", color);
        }
        if (raw.containsKey("status")) {
            out.put("status", enumVal(v, "status", raw, "status", false, false, PROJECT_STATUSES));
        }
        if (raw.containsKey("startDate")) {
            String startDate = str(v, "startDate", raw, "startDate", false, true, false);
            if (startDate != null && !DATE.matcher(startDate).matches()) v.add("startDate", "日期格式应为 YYYY-MM-DD");
            out.put("startDate", startDate);
        }
        if (raw.containsKey("dueDate")) {
            String dueDate = str(v, "dueDate", raw, "dueDate", false, true, false);
            if (dueDate != null && !DATE.matcher(dueDate).matches()) v.add("dueDate", "日期格式应为 YYYY-MM-DD");
            out.put("dueDate", dueDate);
        }
        if (raw.containsKey("currentStage")) {
            String cs = str(v, "currentStage", raw, "currentStage", false, true, false);
            checkLen(v, "currentStage", cs, 1, null, 0);
            out.put("currentStage", cs);
        }
        // 归档前的结项处置清单由 ProjectsService 做结构、阻断项与跟进人成员资格的完整校验，
        // 使清单校验与「当前仍有哪些阻断项」在同一事务内完成。
        if (raw.containsKey("closeout")) out.put("closeout", raw.get("closeout"));

        v.fail();
        return out;
    }

    private static Map<String, Object> parseMemberBody(Map<String, Object> raw) {
        V v = new V();
        String userId = str(v, "userId", raw, "userId", true, false, false);
        if (userId != null) checkLen(v, "userId", userId, 1, "必须指定用户", 0);
        String role = enumVal(v, "role", raw, "role", false, false, MEMBER_ROLES);
        v.fail();
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("userId", userId);
        out.put("role", role != null ? role : "member");
        return out;
    }

    private static String parseMemberRoleBody(Map<String, Object> raw) {
        V v = new V();
        String role = enumVal(v, "role", raw, "role", true, false, MEMBER_ROLES);
        v.fail();
        return role;
    }

    /** Project-scoped createItemBody (stageId and ownerId are optional + nullable). */
    private static Map<String, Object> parseProjectCreateItemBody(Map<String, Object> raw) {
        V v = new V();
        Map<String, Object> out = new LinkedHashMap<>();

        String title = str(v, "title", raw, "title", true, false, true);
        if (title != null) checkLen(v, "title", title, 1, "标题不能为空", 200);
        out.put("title", title);

        String type = enumVal(v, "type", raw, "type", false, false, ITEM_TYPES);
        out.put("type", type != null ? type : "task");
        String status = enumVal(v, "status", raw, "status", false, false, ITEM_STATUSES);
        out.put("status", status != null ? status : "todo");

        String description = str(v, "description", raw, "description", false, true, false);
        checkLen(v, "description", description, 0, null, 20000);
        out.put("description", description);

        String stageId = str(v, "stageId", raw, "stageId", false, true, false);
        if (stageId != null) checkLen(v, "stageId", stageId, 1, null, 0);
        out.put("stageId", stageId);

        String ownerId = str(v, "ownerId", raw, "ownerId", false, true, false);
        if (ownerId != null) checkLen(v, "ownerId", ownerId, 1, null, 0);
        out.put("ownerId", ownerId);

        String reviewerId = str(v, "reviewerId", raw, "reviewerId", false, true, false);
        if (reviewerId != null) checkLen(v, "reviewerId", reviewerId, 1, null, 0);
        out.put("reviewerId", reviewerId);

        String dueDate = str(v, "dueDate", raw, "dueDate", false, true, false);
        if (dueDate != null && !DATE.matcher(dueDate).matches()) v.add("dueDate", "日期格式应为 YYYY-MM-DD");
        out.put("dueDate", dueDate);

        Boolean blocked = boolVal(v, "blocked", raw, "blocked", false, false);
        out.put("blocked", blocked != null ? blocked : false);

        String blockReason = str(v, "blockReason", raw, "blockReason", false, true, false);
        checkLen(v, "blockReason", blockReason, 0, null, 2000);
        out.put("blockReason", blockReason);

        out.put("dependsOn", dependsOnList(v, raw));
        out.put("acceptance", parseAcceptance(v, raw));
        out.put("tags", tagList(v, raw));

        v.fail();
        return out;
    }

    // -----------------------------------------------------------------------
    // Project guard (legacy requireProjectRole semantics)
    // -----------------------------------------------------------------------

    private String guard(String projectId, AuthUser actor, List<String> roles) {
        String role = items.getProjectRole(projectId, actor.id);
        if (role == null) throw new ApiException(403, "forbidden", "你不是该项目成员，无权访问");
        if (!roles.contains(role)) throw new ApiException(403, "forbidden", "当前项目角色无权执行此操作");
        return role;
    }

    // -----------------------------------------------------------------------
    // Endpoints
    // -----------------------------------------------------------------------

    @GetMapping("/projects")
    public Object listProjects() {
        AuthUser actor = AuthContext.require();
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", projects.listProjectsForUser(actor.id));
        return out;
    }

    @PostMapping("/projects")
    public ResponseEntity<Object> createProject(@RequestBody(required = false) Map<String, Object> rawBody,
                                                HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> body = emptyIfNull(rawBody);
        Map<String, Object> parsed = parseCreateProjectBody(body);
        Map<String, Object> input = new LinkedHashMap<>(parsed);
        Map<String, Object> detail = projects.createProject(actor, input, Web.ip(request));
        return ResponseEntity.status(201).body(detail);
    }

    @GetMapping("/projects/{projectId}")
    public Object getProject(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        String role = guard(projectId, actor, READ_ROLES);
        Map<String, Object> detail = projects.getProjectDetail(projectId, role);
        if (detail == null) throw ApiException.notFound("项目不存在");
        return detail;
    }

    @PatchMapping("/projects/{projectId}")
    public Object updateProject(@PathVariable String projectId,
                                @RequestBody(required = false) Map<String, Object> rawBody,
                                HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        Map<String, Object> project = projects.requireProjectRow(projectId);
        Map<String, Object> parsed = parseUpdateProjectBody(emptyIfNull(rawBody));
        return projects.updateProject(actor, project, parsed, Web.ip(request));
    }

    /** 归档前置检查：仅项目负责人可读，返回当前阻断项与最近一次归档的结项处置记录。 */
    @GetMapping("/projects/{projectId}/archive-check")
    public Object getArchiveCheck(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        return projects.getArchiveCheck(projectId);
    }

    @GetMapping("/projects/{projectId}/stages")
    public Object listStages(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, READ_ROLES);
        projects.requireProjectRow(projectId);
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", projects.listStages(projectId));
        return out;
    }

    @GetMapping("/projects/{projectId}/members")
    public Object listMembers(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, READ_ROLES);
        projects.requireProjectRow(projectId);
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", projects.listMembers(projectId));
        return out;
    }

    /**
     * FR-01 邀请成员前的账号检索：仅项目负责人可用，只返回尚未加入本项目的人类账号。
     * 关键词按字面子串匹配用户名 / 姓名 / 简称 / 邮箱（不区分大小写）；不返回 agent 账号。
     */
    @GetMapping("/projects/{projectId}/member-candidates")
    public Object searchMemberCandidates(@PathVariable String projectId,
                                         @RequestParam(required = false) String q,
                                         @RequestParam(required = false) String limit) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        projects.requireProjectRow(projectId);
        V v = new V();
        String keyword = q == null ? "" : trimJs(q);
        if (keyword.isEmpty()) v.add("q", "请输入姓名、用户名或邮箱关键词");
        else if (keyword.length() > 60) v.add("q", "关键词不能超过 60 个字符");
        int max = 8;
        if (limit != null && !limit.isEmpty()) {
            try {
                max = Integer.parseInt(trimJs(limit));
            } catch (NumberFormatException e) {
                v.add("limit", "limit 必须是 1–20 的整数");
            }
            if (max < 1 || max > 20) v.add("limit", "limit 必须是 1–20 的整数");
        }
        v.fail();
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", projects.searchMemberCandidates(projectId, keyword, max));
        return out;
    }

    @PostMapping("/projects/{projectId}/members")
    public ResponseEntity<Object> addMember(@PathVariable String projectId,
                                            @RequestBody(required = false) Map<String, Object> rawBody,
                                            HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        Map<String, Object> project = projects.requireProjectRow(projectId);
        access.assertProjectWritable(project);
        Map<String, Object> parsed = parseMemberBody(emptyIfNull(rawBody));
        List<Map<String, Object>> members = projects.addProjectMember(
                actor, project, (String) parsed.get("userId"), (String) parsed.get("role"), Web.ip(request));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", members);
        return ResponseEntity.status(201).body(out);
    }

    @PatchMapping("/projects/{projectId}/members/{userId}")
    public Object updateMemberRole(@PathVariable String projectId, @PathVariable String userId,
                                   @RequestBody(required = false) Map<String, Object> rawBody,
                                   HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        Map<String, Object> project = projects.requireProjectRow(projectId);
        access.assertProjectWritable(project);
        String role = parseMemberRoleBody(emptyIfNull(rawBody));
        List<Map<String, Object>> members = projects.updateProjectMemberRole(
                actor, project, userId, role, Web.ip(request));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", members);
        return out;
    }

    @DeleteMapping("/projects/{projectId}/members/{userId}")
    public Object removeMember(@PathVariable String projectId, @PathVariable String userId,
                               HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        String role = guard(projectId, actor, OWNER_ROLES);
        Map<String, Object> project = projects.requireProjectRow(projectId);
        access.assertProjectWritable(project);
        List<Map<String, Object>> members = projects.removeProjectMember(
                actor, project, userId, Web.ip(request));
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", members);
        return out;
    }

    @GetMapping("/projects/{projectId}/items")
    public Object listProjectItems(
            @PathVariable String projectId,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String ownerId,
            @RequestParam(required = false) String stageId,
            @RequestParam(required = false) String blocked,
            @RequestParam(required = false) String q,
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String pageSize) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, READ_ROLES);
        projects.requireProjectRow(projectId);

        V v = new V();

        String statusV = queryEnum(v, "status", status, ITEM_QUERY_STATUSES);
        String typeV = queryEnum(v, "type", type, ITEM_TYPES);
        String ownerIdV = queryStr(v, "ownerId", ownerId, 1, null);
        String stageIdV = queryStr(v, "stageId", stageId, 1, null);

        Boolean blockedV = null;
        if (blocked != null) {
            if ("true".equals(blocked) || "1".equals(blocked)) blockedV = true;
            else if ("false".equals(blocked) || "0".equals(blocked)) blockedV = false;
            else v.add("blocked", "Invalid input");
        }

        String qV = q == null ? null : trimJs(q);
        if (qV != null) queryStr(v, "q", qV, 1, 200);
        Integer pageV = queryNum(v, "page", page, 1, 1, null);
        Integer pageSizeV = queryNum(v, "pageSize", pageSize, 20, 1, 100);
        v.fail();

        LinkedHashMap<String, Object> filters = new LinkedHashMap<>();
        filters.put("projectId", projectId);
        filters.put("status", statusV);
        filters.put("type", typeV);
        filters.put("ownerId", ownerIdV);
        filters.put("stageId", stageIdV);
        filters.put("blocked", blockedV);
        filters.put("q", qV);
        filters.put("page", pageV);
        filters.put("pageSize", pageSizeV);
        return items.listProjectItems(projectId, filters);
    }

    @PostMapping("/projects/{projectId}/items")
    public ResponseEntity<Object> createProjectItem(@PathVariable String projectId,
                                                    @RequestBody(required = false) Map<String, Object> rawBody,
                                                    HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, WRITE_ROLES);
        Map<String, Object> project = projects.requireProjectRow(projectId);
        access.assertProjectWritable(project);
        Map<String, Object> parsed = parseProjectCreateItemBody(emptyIfNull(rawBody));

        LinkedHashMap<String, Object> input = new LinkedHashMap<>();
        input.put("title", parsed.get("title"));
        input.put("type", parsed.get("type"));
        input.put("status", parsed.get("status"));
        input.put("description", parsed.get("description"));
        input.put("stageId", parsed.get("stageId"));
        Object ownerId = parsed.get("ownerId");
        input.put("ownerId", ownerId != null ? ownerId : actor.id);
        input.put("reviewerId", parsed.get("reviewerId"));
        input.put("dueDate", parsed.get("dueDate"));
        input.put("tags", parsed.get("tags"));
        input.put("dependsOn", parsed.get("dependsOn"));
        input.put("acceptance", parsed.get("acceptance"));
        input.put("blocked", parsed.get("blocked"));
        input.put("blockReason", parsed.get("blockReason"));

        Map<String, Object> item = items.createItem(actor, project, input, Web.ip(request));
        return ResponseEntity.status(201).body(item);
    }

    @GetMapping("/projects/{projectId}/audit-logs")
    public Object listAuditLogs(@PathVariable String projectId,
                                @RequestParam(required = false) String action,
                                @RequestParam(required = false) String page,
                                @RequestParam(required = false) String pageSize) {
        AuthUser actor = AuthContext.require();
        guard(projectId, actor, OWNER_ROLES);
        projects.requireProjectRow(projectId);

        V v = new V();
        String actionV = queryEnum(v, "action", action, AUDIT_ACTIONS);
        Integer pageV = queryNum(v, "page", page, 1, 1, null);
        Integer pageSizeV = queryNum(v, "pageSize", pageSize, 20, 1, 100);
        v.fail();
        return projects.listAuditLogs(projectId, actionV, pageV, pageSizeV);
    }
}
