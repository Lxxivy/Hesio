package com.hesio.api.items;

import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.CalendarDates;
import com.hesio.common.Json;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Items HTTP API — port of modules/items/routes.ts (all under /api).
 */
@RestController
@RequestMapping("/api")
public class ItemsController {

    private static final List<String> READ_ROLES = List.of("owner", "member", "viewer");
    private static final List<String> WRITE_ROLES = List.of("owner", "member");
    private static final List<String> ITEM_STATUSES = List.of("draft", "todo", "doing", "review", "done");
    /** 列表/筛选可读已取消事项；写入变更（PATCH/创建）仍只允许常规状态，取消须走 /cancel。 */
    private static final List<String> ITEM_QUERY_STATUSES = List.of("draft", "todo", "doing", "review", "done", "cancelled");
    private static final List<String> ITEM_TYPES = List.of("task", "milestone", "decision", "issue");
    private static final List<String> DELIVERABLE_STATUSES = List.of("draft", "submitted", "accepted", "rejected");
    private static final List<String> BATCH_EDITABLE_FIELDS = List.of("ownerId", "reviewerId", "stageId", "dueDate");
    private static final int BATCH_ITEM_LIMIT = 50;

    private final ItemsService items;
    private final ImpactService impactService;
    private final NotificationsService notifications;

    public ItemsController(ItemsService items, ImpactService impactService, NotificationsService notifications) {
        this.items = items;
        this.impactService = impactService;
        this.notifications = notifications;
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

    /** Parse a string field (zod string / trim / optional / nullable / nullish). */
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

    /**
     * PUT 验收条件整单替换的请求体校验：acceptance 必填且为 1..50 条的数组；每条必须是对象，
     * text 去首尾空白后 1..500 字符；id 省略或 null 表示新建，否则必须是非空白字符串且请求内不能重复。
     * 其余字段（包括客户端可能回传的 done）一律忽略，勾选状态不接受通过此接口伪造。
     */
    private static List<Map<String, Object>> parseAcceptanceReplace(V v, Map<String, Object> raw) {
        List<?> arr = arrVal(v, "acceptance", raw, "acceptance", true, false);
        if (arr == null) return new ArrayList<>();
        if (arr.size() < 1) v.add("acceptance", "至少需要一条验收条件");
        if (arr.size() > 50) v.add("acceptance", "Too big: expected array to have <=50 items");
        List<Map<String, Object>> out = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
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

            String id = null;
            if (m.get("id") != null) {
                id = str(v, p + ".id", m, "id", false, false, false);
                if (id != null) {
                    if (trimJs(id).isEmpty()) {
                        v.add(p + ".id", "验收条件 ID 不能为空");
                    } else if (!seenIds.add(id)) {
                        v.add(p + ".id", "验收条件 ID 不能重复");
                    }
                }
            }
            LinkedHashMap<String, Object> e = new LinkedHashMap<>();
            e.put("id", id);
            e.put("text", text);
            out.add(e);
        }
        return out;
    }

    // query string helpers (Fastify gives strings, zod coerces only the numeric fields)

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

    // -----------------------------------------------------------------------
    // Request-body parsers
    // -----------------------------------------------------------------------

    private static Map<String, Object> parseCreateItemBody(Map<String, Object> raw, boolean scoped) {
        V v = new V();
        Map<String, Object> out = new LinkedHashMap<>();
        if (!scoped) {
            String pid = str(v, "projectId", raw, "projectId", false, false, false);
            if (pid != null) checkLen(v, "projectId", pid, 1, "必须指定项目", 0);
            String p = str(v, "project", raw, "project", false, false, false);
            if (p != null) checkLen(v, "project", p, 1, null, 0);
            out.put("projectId", pid);
            out.put("project", p);
        }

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

        String stageId = str(v, "stageId", raw, "stageId", !scoped, scoped, false);
        if (stageId != null) checkLen(v, "stageId", stageId, 1, scoped ? null : "必须指定阶段", 0);
        out.put("stageId", stageId);

        // FR-03：可选的直接上级事项；null 或未传表示顶层。
        String parentId = str(v, "parentId", raw, "parentId", false, true, true);
        if (parentId != null) checkLen(v, "parentId", parentId, 1, "上级事项不能为空", 64);
        out.put("parentId", parentId);

        String ownerId = str(v, "ownerId", raw, "ownerId", !scoped, scoped, false);
        if (ownerId != null) checkLen(v, "ownerId", ownerId, 1, scoped ? null : "必须指定负责人", 0);
        out.put("ownerId", ownerId);

        String reviewerId = str(v, "reviewerId", raw, "reviewerId", false, true, false);
        if (reviewerId != null) checkLen(v, "reviewerId", reviewerId, 1, null, 0);
        out.put("reviewerId", reviewerId);

        String dueDate = str(v, "dueDate", raw, "dueDate", false, true, false);
        if (dueDate != null && !CalendarDates.isValid(dueDate)) v.add("dueDate", "日期须为有效的 YYYY-MM-DD");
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

    private static Map<String, Object> parseUpdateItemBody(Map<String, Object> raw) {
        V v = new V();
        Map<String, Object> out = new LinkedHashMap<>();

        if (raw.containsKey("title")) {
            String title = str(v, "title", raw, "title", false, false, true);
            checkLen(v, "title", title, 1, null, 200);
            out.put("title", title);
        }
        if (raw.containsKey("type")) {
            String type = enumVal(v, "type", raw, "type", false, false, ITEM_TYPES);
            out.put("type", type);
        }
        if (raw.containsKey("status")) {
            String status = enumVal(v, "status", raw, "status", false, false, ITEM_STATUSES);
            out.put("status", status);
        }
        if (raw.containsKey("description")) {
            String desc = str(v, "description", raw, "description", false, true, false);
            checkLen(v, "description", desc, 0, null, 20000);
            out.put("description", desc);
        }
        if (raw.containsKey("stageId")) {
            String sid = str(v, "stageId", raw, "stageId", false, true, false);
            checkLen(v, "stageId", sid, 1, null, 0);
            out.put("stageId", sid);
        }
        if (raw.containsKey("parentId")) {
            String parentId = str(v, "parentId", raw, "parentId", false, true, true);
            if (parentId != null) checkLen(v, "parentId", parentId, 1, "上级事项不能为空", 64);
            out.put("parentId", parentId);
        }
        if (raw.containsKey("ownerId")) {
            String oid = str(v, "ownerId", raw, "ownerId", false, false, false);
            checkLen(v, "ownerId", oid, 1, null, 0);
            out.put("ownerId", oid);
        }
        if (raw.containsKey("reviewerId")) {
            String rid = str(v, "reviewerId", raw, "reviewerId", false, true, false);
            checkLen(v, "reviewerId", rid, 1, null, 0);
            out.put("reviewerId", rid);
        }
        if (raw.containsKey("dueDate")) {
            String dd = str(v, "dueDate", raw, "dueDate", false, true, false);
            if (dd != null && !CalendarDates.isValid(dd)) v.add("dueDate", "日期须为有效的 YYYY-MM-DD");
            out.put("dueDate", dd);
        }
        if (raw.containsKey("tags")) {
            out.put("tags", tagList(v, raw));
        }
        if (raw.containsKey("reason")) {
            String reason = str(v, "reason", raw, "reason", false, false, true);
            checkLen(v, "reason", reason, 0, null, 2000);
            out.put("reason", reason);
        }

        v.fail();
        return out;
    }

    /** Validate the selection of a batch edit request; duplicate ids are rejected instead of silently collapsed. */
    private static List<String> parseBatchItemIds(V v, Map<String, Object> raw) {
        List<String> ids = new ArrayList<>();
        Object rawIds = raw.get("itemIds");
        if (!(rawIds instanceof List<?> list) || list.isEmpty()) {
            v.add("itemIds", "必须选择至少一个事项");
            return ids;
        }
        if (list.size() > BATCH_ITEM_LIMIT) {
            v.add("itemIds", "一次最多批量修改 " + BATCH_ITEM_LIMIT + " 个事项");
        }
        for (int i = 0; i < list.size(); i++) {
            Object value = list.get(i);
            String path = "itemIds[" + i + "]";
            if (!(value instanceof String text)) {
                v.add(path, "Invalid input: expected string, received " + jsType(value));
                continue;
            }
            String id = trimJs(text);
            if (id.isEmpty()) {
                v.add(path, "事项 ID 不能为空");
                continue;
            }
            if (id.length() > 64) {
                v.add(path, "Too big: expected string to have <=64 characters");
                continue;
            }
            if (ids.contains(id)) {
                v.add(path, "同一事项不能重复选择");
                continue;
            }
            ids.add(id);
        }
        return ids;
    }

    /** Parses {dependsOn?, dependsOnItemId?}; returns the effective dependency id. */
    private static String parseDependencyBody(V v, Map<String, Object> raw) {
        String a = str(v, "dependsOn", raw, "dependsOn", false, false, false);
        if (a != null) checkLen(v, "dependsOn", a, 1, null, 0);
        String b = str(v, "dependsOnItemId", raw, "dependsOnItemId", false, false, false);
        if (b != null) checkLen(v, "dependsOnItemId", b, 1, null, 0);
        String eff = a != null ? a : b;
        if (eff == null) v.add("dependsOn", "必须指定依赖事项");
        return eff;
    }

    private static Map<String, Object> emptyIfNull(Map<String, Object> body) {
        return body == null ? new LinkedHashMap<>() : body;
    }

    // -----------------------------------------------------------------------
    // Endpoints
    // -----------------------------------------------------------------------

    @GetMapping("/items")
    public Object listItems(
            @RequestParam(required = false) String project,
            @RequestParam(required = false) String projectId,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String owner,
            @RequestParam(required = false) String ownerId,
            @RequestParam(required = false) String stage,
            @RequestParam(required = false) String stageId,
            @RequestParam(required = false) String blocked,
            @RequestParam(required = false) String q,
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String pageSize) {
        AuthUser actor = AuthContext.require();
        V v = new V();

        String projectV = queryStr(v, "project", project, 1, null);
        String projectIdV = queryStr(v, "projectId", projectId, 1, null);
        String statusV = queryEnum(v, "status", status, ITEM_QUERY_STATUSES);
        String typeV = queryEnum(v, "type", type, ITEM_TYPES);
        String ownerV = queryStr(v, "owner", owner, 1, null);
        String ownerIdV = queryStr(v, "ownerId", ownerId, 1, null);
        String stageV = queryStr(v, "stage", stage, 1, null);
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
        Integer pageSizeV = queryNum(v, "pageSize", pageSize, 50, 1, 200);
        v.fail();

        String effectiveProjectId = projectIdV != null ? projectIdV : projectV;
        LinkedHashMap<String, Object> filters = new LinkedHashMap<>();
        filters.put("projectId", effectiveProjectId);
        filters.put("status", statusV);
        filters.put("type", typeV);
        filters.put("ownerId", ownerIdV != null ? ownerIdV : ownerV);
        filters.put("stageId", stageIdV != null ? stageIdV : stageV);
        filters.put("blocked", blockedV);
        filters.put("q", qV);
        filters.put("page", pageV);
        filters.put("pageSize", pageSizeV);

        if (effectiveProjectId != null) {
            String role = items.getProjectRole(effectiveProjectId, actor.id);
            if (role == null) throw ApiException.forbidden("你不是该项目成员，无权访问");
        }
        return items.listItemsForUser(actor.id, filters);
    }

    @GetMapping("/items/{itemId}")
    public Object getItem(@PathVariable String itemId) {
        AuthUser actor = AuthContext.require();
        items.requireItemAccess(itemId, actor.id, READ_ROLES);
        return items.getItemDto(itemId);
    }

    @PostMapping("/items")
    public ResponseEntity<Object> createItem(@RequestBody(required = false) Map<String, Object> rawBody,
                                             HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> body = parseCreateItemBody(emptyIfNull(rawBody), false);

        String projectId = Json.str(body.get("projectId"));
        if (projectId == null || projectId.isEmpty()) projectId = Json.str(body.get("project"));
        if (projectId == null || projectId.isEmpty()) throw ApiException.badRequest("必须指定项目");

        String role = items.getProjectRole(projectId, actor.id);
        if (role == null) throw ApiException.forbidden("你不是该项目成员，无权创建");
        if ("viewer".equals(role)) throw ApiException.forbidden("查看者无权创建事项");

        Map<String, Object> project = items.getProjectLike(projectId);
        if (project == null) throw ApiException.notFound("项目不存在");
        items.assertProjectWritable(projectId);

        LinkedHashMap<String, Object> input = new LinkedHashMap<>();
        input.put("title", body.get("title"));
        input.put("type", body.get("type"));
        input.put("status", body.get("status"));
        input.put("description", body.get("description"));
        input.put("stageId", body.get("stageId"));
        input.put("parentId", body.get("parentId"));
        input.put("ownerId", body.get("ownerId"));
        input.put("reviewerId", body.get("reviewerId"));
        input.put("dueDate", body.get("dueDate"));
        input.put("tags", body.get("tags"));
        input.put("dependsOn", body.get("dependsOn"));
        input.put("acceptance", body.get("acceptance"));
        input.put("blocked", body.get("blocked"));
        input.put("blockReason", body.get("blockReason"));

        Map<String, Object> item = items.createItem(actor, project, input, Web.ip(request));
        notifications.notifyItemAssigned(actor, item, null);
        return ResponseEntity.status(201).body(item);
    }

    /** 列表批量编辑：仅允许负责人、验收人、阶段与截止日期，整批原子提交。 */
    @PatchMapping("/items/batch")
    public Object batchUpdateItems(@RequestBody(required = false) Map<String, Object> rawBody,
                                   HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> raw = emptyIfNull(rawBody);
        V v = new V();
        for (String key : raw.keySet()) {
            if (!"itemIds".equals(key) && !"changes".equals(key)) {
                v.add(key, "批量编辑不支持该字段");
            }
        }
        List<String> itemIds = parseBatchItemIds(v, raw);

        Map<String, Object> rawChanges = new LinkedHashMap<>();
        Object rawChangesObj = raw.get("changes");
        if (!(rawChangesObj instanceof Map<?, ?> changeMap)) {
            v.add("changes", "必须提供要修改的字段");
        } else {
            for (Map.Entry<?, ?> entry : changeMap.entrySet()) {
                String key = String.valueOf(entry.getKey());
                if (!BATCH_EDITABLE_FIELDS.contains(key)) {
                    v.add("changes." + key, "批量编辑不支持该字段");
                    continue;
                }
                rawChanges.put(key, entry.getValue());
            }
            if (changeMap.isEmpty()) {
                v.add("changes", "至少选择一个要修改的字段");
            }
        }
        v.fail();

        Map<String, Object> changes = parseUpdateItemBody(rawChanges);
        if (changes.isEmpty()) throw ApiException.badRequest("至少选择一个要修改的字段");

        List<Map<String, Object>> rows = new ArrayList<>();
        for (String id : itemIds) {
            rows.add(items.requireItemAccess(id, actor.id, WRITE_ROLES));
        }
        List<Map<String, Object>> updated = items.batchUpdateItems(actor, rows, changes, Web.ip(request));
        LinkedHashMap<String, Object> result = new LinkedHashMap<>();
        result.put("updatedCount", updated.size());
        result.put("items", updated);
        return result;
    }

    @PatchMapping("/items/{itemId}")
    public Object updateItem(@PathVariable String itemId,
                             @RequestBody(required = false) Map<String, Object> rawBody,
                             HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> body = parseUpdateItemBody(emptyIfNull(rawBody));

        String previousStatus = Json.str(row.get("status"));
        String previousOwnerId = Json.str(row.get("owner_id"));

        Map<String, Object> updated = items.updateItem(actor, row, body, Web.ip(request));

        Object newOwner = body.get("ownerId");
        if (newOwner instanceof String no && !no.isEmpty() && !no.equals(previousOwnerId)) {
            notifications.notifyItemAssigned(actor, updated, previousOwnerId);
        }
        Object newStatus = body.get("status");
        if (newStatus instanceof String ns && !ns.isEmpty() && !ns.equals(previousStatus)) {
            notifications.notifyReviewResult(actor, updated, previousStatus, ns, Json.str(body.get("reason")));
        }
        return updated;
    }

    @PostMapping("/items/{itemId}/cancel")
    public Object cancel(@PathVariable String itemId,
                         @RequestBody(required = false) Map<String, Object> rawBody,
                         HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);
        V v = new V();
        String reason = str(v, "reason", raw, "reason", true, false, true);
        if (reason != null) checkLen(v, "reason", reason, 1, "必须填写取消原因", 500);
        String downstream = str(v, "downstreamAction", raw, "downstreamAction", false, false, true);
        if (downstream != null && !"detach".equals(downstream) && !"retain".equals(downstream)) {
            v.add("downstreamAction", "下游依赖处置仅支持 detach 或 retain");
        }
        v.fail();
        return items.cancelItem(actor, row, reason, downstream == null ? "detach" : downstream, Web.ip(request));
    }

    @PostMapping("/items/{itemId}/reopen")
    public Object reopenItem(@PathVariable String itemId,
                             @RequestBody(required = false) Map<String, Object> rawBody,
                             HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);
        V v = new V();
        String reason = str(v, "reason", raw, "reason", true, false, true);
        if (reason != null) checkLen(v, "reason", reason, 1, "必须填写重开原因", 500);
        v.fail();
        return items.reopenItem(actor, row, reason, Web.ip(request));
    }

    @PostMapping("/items/{itemId}/block")
    public Object blockItem(@PathVariable String itemId,
                            @RequestBody(required = false) Map<String, Object> rawBody,
                            HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);

        V v = new V();
        String reason = str(v, "reason", raw, "reason", true, false, true);
        if (reason != null) checkLen(v, "reason", reason, 1, "必须填写阻塞原因", 2000);
        String waitingOn = str(v, "waitingOn", raw, "waitingOn", false, true, true);
        if (waitingOn != null) checkLen(v, "waitingOn", waitingOn, 0, null, 200);
        String releaseCondition = str(v, "releaseCondition", raw, "releaseCondition", false, true, true);
        if (releaseCondition != null) checkLen(v, "releaseCondition", releaseCondition, 0, null, 1000);
        v.fail();

        return items.blockItem(actor, row, reason, waitingOn, releaseCondition, Web.ip(request));
    }

    @DeleteMapping("/items/{itemId}/block")
    public Object unblockItem(@PathVariable String itemId, HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> dto = items.unblockItem(actor, row, null, Web.ip(request));
        if (dto == null) throw ApiException.conflict("事项当前未被阻塞");
        return dto;
    }

    @PostMapping("/items/{itemId}/unblock")
    public Object unblockItemWithEvidence(@PathVariable String itemId,
                                          @RequestBody(required = false) Map<String, Object> rawBody,
                                          HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);
        V v = new V();
        String evidence = str(v, "evidence", raw, "evidence", true, false, true);
        if (evidence != null) checkLen(v, "evidence", evidence, 1, "必须填写解除依据", 1000);
        v.fail();
        Map<String, Object> dto = items.unblockItem(actor, row, evidence, Web.ip(request));
        if (dto == null) throw ApiException.conflict("事项当前未被阻塞");
        return dto;
    }

    @PatchMapping("/items/{itemId}/acceptance")
    public Object updateAcceptance(@PathVariable String itemId,
                                   @RequestBody(required = false) Map<String, Object> rawBody,
                                   HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);

        V v = new V();
        String acceptanceId = str(v, "acceptanceId", raw, "acceptanceId", false, false, false);
        if (acceptanceId != null) checkLen(v, "acceptanceId", acceptanceId, 1, null, 0);
        String id = str(v, "id", raw, "id", false, false, false);
        if (id != null) checkLen(v, "id", id, 1, null, 0);
        Boolean done = boolVal(v, "done", raw, "done", true, false);
        String effectiveId = acceptanceId != null ? acceptanceId : id;
        if (effectiveId == null) v.add("acceptanceId", "必须指定验收条件");
        v.fail();

        return items.updateAcceptance(actor, row, effectiveId, Boolean.TRUE.equals(done), Web.ip(request));
    }

    /**
     * 原子替换验收条件：按提交顺序保存 1..50 条；带 id 的保留原 id/勾选状态，省略 id 的新建，未出现的旧条件删除。
     * 任一带 id 的条目不存在于当前事项时整单返回 409，不做部分修改。结构变更写一条 item 级审计，
     * 不写 target_type='acceptance'，以免影响验收勾选人的读取。
     */
    @PutMapping("/items/{itemId}/acceptance")
    public Object replaceAcceptance(@PathVariable String itemId,
                                    @RequestBody(required = false) Map<String, Object> rawBody,
                                    HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);

        V v = new V();
        List<Map<String, Object>> acceptance = parseAcceptanceReplace(v, raw);
        v.fail();
        return items.replaceAcceptance(actor, row, acceptance, Web.ip(request));
    }

    @PostMapping("/items/{itemId}/deliverables")
    public ResponseEntity<Object> appendDeliverable(@PathVariable String itemId,
                                                    @RequestBody(required = false) Map<String, Object> rawBody,
                                                    HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        Map<String, Object> raw = emptyIfNull(rawBody);

        V v = new V();
        String name = str(v, "name", raw, "name", true, false, true);
        if (name != null) checkLen(v, "name", name, 1, "成果名称不能为空", 200);
        String version = str(v, "version", raw, "version", false, true, true);
        if (version != null) checkLen(v, "version", version, 1, null, 50);
        String size = str(v, "size", raw, "size", false, true, true);
        if (size != null) checkLen(v, "size", size, 0, null, 50);
        String notes = str(v, "notes", raw, "notes", false, true, false);
        checkLen(v, "notes", notes, 0, null, 2000);
        String status = enumVal(v, "status", raw, "status", false, false, DELIVERABLE_STATUSES);
        v.fail();

        LinkedHashMap<String, Object> input = new LinkedHashMap<>();
        input.put("name", name);
        input.put("version", version);
        input.put("size", size);
        input.put("notes", notes);
        input.put("status", status);

        Map<String, Object> dto = items.appendDeliverable(actor, row, input, Web.ip(request));
        return ResponseEntity.status(201).body(dto);
    }

    /** FR-17：multipart 上传真实成果文件；新版本始终为 submitted，不改变事项状态。 */
    @PostMapping(value = "/items/{itemId}/deliverables/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Object> uploadDeliverable(@PathVariable String itemId,
                                                    @RequestParam(value = "file", required = false) MultipartFile file,
                                                    @RequestParam(value = "name", required = false) String rawName,
                                                    @RequestParam(value = "version", required = false) String rawVersion,
                                                    @RequestParam(value = "notes", required = false) String rawNotes,
                                                    HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        if (file == null || file.isEmpty()) throw ApiException.badRequest("请选择非空的成果文件");
        V v = new V();
        String name = rawName == null ? null : trimJs(rawName);
        if (name != null && !name.isEmpty()) checkLen(v, "name", name, 1, "成果名称不能为空", 200);
        else name = null;
        String version = rawVersion == null ? null : trimJs(rawVersion);
        if (version != null && !version.isEmpty()) checkLen(v, "version", version, 1, null, 50);
        else version = null;
        checkLen(v, "notes", rawNotes, 0, null, 2000);
        v.fail();

        LinkedHashMap<String, Object> input = new LinkedHashMap<>();
        input.put("name", name);
        input.put("version", version);
        input.put("notes", rawNotes == null || rawNotes.isEmpty() ? null : rawNotes);
        Map<String, Object> dto = items.appendDeliverableWithFile(actor, row, file, input, Web.ip(request));
        return ResponseEntity.status(201).body(dto);
    }

    /** FR-17：附件下载独立鉴权，始终以 attachment + nosniff 返回，不内联渲染客户端上传内容。 */
    @GetMapping("/deliverables/{deliverableId}/file")
    public ResponseEntity<Resource> downloadDeliverable(@PathVariable String deliverableId) {
        AuthUser actor = AuthContext.require();
        ItemsService.DeliverableDownload download = items.getDeliverableDownload(actor, deliverableId);
        ContentDisposition disposition = ContentDisposition.attachment()
                .filename(download.fileName(), StandardCharsets.UTF_8).build();
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .contentLength(download.size())
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .body(download.resource());
    }

    @GetMapping("/items/{itemId}/downstream")
    public Object listDownstream(@PathVariable String itemId) {
        AuthUser actor = AuthContext.require();
        items.requireItemAccess(itemId, actor.id, READ_ROLES);
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("items", items.listDownstream(itemId));
        return out;
    }

    /** FR-07：事项位置与影响分析（上下游、等待对象、关键卡口、时间提示）。 */
    @GetMapping("/items/{itemId}/impact")
    public Object itemImpact(@PathVariable String itemId) {
        AuthUser actor = AuthContext.require();
        return impactService.impact(actor, itemId);
    }

    @PostMapping("/items/{itemId}/dependencies")
    public ResponseEntity<Object> addDependency(@PathVariable String itemId,
                                                @RequestBody(required = false) Map<String, Object> rawBody,
                                                HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        V v = new V();
        String dependsOnItemId = parseDependencyBody(v, emptyIfNull(rawBody));
        v.fail();
        Map<String, Object> item = items.addDependency(actor, row, dependsOnItemId, Web.ip(request));
        return ResponseEntity.status(201).body(item);
    }

    @DeleteMapping("/items/{itemId}/dependencies")
    public Object removeDependencyFromBody(@PathVariable String itemId,
                                           @RequestBody(required = false) Map<String, Object> rawBody,
                                           HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        V v = new V();
        String dependsOnItemId = parseDependencyBody(v, emptyIfNull(rawBody));
        v.fail();
        items.removeDependency(actor, row, dependsOnItemId, Web.ip(request));
        items.requireItem(itemId);
        return items.getItemDto(itemId);
    }

    @DeleteMapping("/items/{itemId}/dependencies/{dependsOnItemId}")
    public Object removeDependency(@PathVariable String itemId,
                                   @PathVariable String dependsOnItemId,
                                   HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = items.requireItemAccess(itemId, actor.id, WRITE_ROLES);
        items.removeDependency(actor, row, dependsOnItemId, Web.ip(request));
        items.requireItem(itemId);
        return items.getItemDto(itemId);
    }
}
