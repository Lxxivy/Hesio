package com.hesio.api.discussions;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.CalendarDates;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Discussion endpoints. Mirrors the Fastify routes (/api/discussions...) including
 * the zod request validation (status 400 validation_error with [{path, message}]).
 */
@RestController
@RequestMapping("/api")
public class DiscussionsController {
    private static final Object UNDEFINED = new Object();
    private static final String[] READ_ROLES = {"owner", "member", "viewer"};
    private static final String[] WRITE_ROLES = {"owner", "member"};

    private final DiscussionsService discussions;
    private final ProjectAccessService access;
    private final DiscussionEventHub eventHub;

    public DiscussionsController(DiscussionsService discussions, ProjectAccessService access,
                                 DiscussionEventHub eventHub) {
        this.discussions = discussions;
        this.access = access;
        this.eventHub = eventHub;
    }

    // ------------------------------------------------------------------ endpoints

    @GetMapping("/discussions")
    public Map<String, Object> list(HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> query = parseListQuery(req);
        ProjectAccess pa = access.requireProjectAccess((String) query.get("project"), actor, READ_ROLES);
        return discussions.listDiscussions(Json.str(pa.project().get("id")), (String) query.get("q"),
                (Integer) query.get("page"), (Integer) query.get("pageSize"));
    }

    /**
     * 当前登录用户的讨论实时事件流。只订阅自己的频道；收到的事件按项目成员关系在服务端过滤。
     * 命名事件 ready 为连接首帧，discussion 的 data 为
     * {"type":"discussion","action":"created|updated","projectId":...,"discussionId":...,
     *  "discussion":新讨论详情,"message":新增消息}。
     */
    @GetMapping(value = "/discussions/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter events(HttpServletResponse response) {
        AuthUser actor = AuthContext.require();
        // 鉴权、开关与连接上限均在返回 emitter 前处理，错误走全局 JSON 处理而不是半截 SSE。
        SseEmitter emitter = eventHub.open(actor.id);
        response.setContentType("text/event-stream;charset=UTF-8");
        response.setCharacterEncoding("UTF-8");
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        return emitter;
    }

    @PostMapping("/discussions")
    public ResponseEntity<Map<String, Object>> create(@RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> input = parseCreateBody(body);
        ProjectAccess pa = access.requireWritableProjectAccess((String) input.get("projectRef"), actor, WRITE_ROLES);
        Map<String, Object> dto = discussions.createDiscussion(actor, pa.project(), input);
        return ResponseEntity.status(HttpStatus.CREATED).body(dto);
    }

    @GetMapping("/discussions/{discussionId}")
    public Map<String, Object> detail(@PathVariable String discussionId) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = discussions.getDiscussionRow(discussionId);
        access.requireProjectAccess(Json.str(row.get("project_id")), actor, READ_ROLES);
        return discussions.getDiscussion(Json.str(row.get("id")));
    }

    @PostMapping("/discussions/{discussionId}/messages")
    public ResponseEntity<Map<String, Object>> postMessage(@PathVariable String discussionId,
                                                            @RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = discussions.getDiscussionRow(discussionId);
        access.requireWritableProjectAccess(Json.str(row.get("project_id")), actor, WRITE_ROLES);
        String messageBody = parseMessageBody(body);
        Map<String, Object> message = discussions.postMessage(actor, row, Maps.of("body", messageBody));
        return ResponseEntity.status(HttpStatus.CREATED).body(message);
    }

    @PostMapping("/discussions/{discussionId}/convert")
    public ResponseEntity<Map<String, Object>> convert(@PathVariable String discussionId,
                                                        @RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = discussions.getDiscussionRow(discussionId);
        ProjectAccess pa = access.requireWritableProjectAccess(Json.str(row.get("project_id")), actor, WRITE_ROLES);
        Map<String, Object> input = parseConvertBody(body);
        Map<String, Object> result = discussions.convertDiscussion(actor, row, pa.project(), input);
        return ResponseEntity.status(HttpStatus.CREATED).body(result);
    }

    // ------------------------------------------------------------------ validation helpers

    private static final class Issues {
        final List<Map<String, Object>> list = new ArrayList<>();

        boolean any() {
            return !list.isEmpty();
        }

        void add(String path, String message) {
            list.add(Maps.of("path", path, "message", message));
        }

        void typeIssue(String path, String expected, Object raw) {
            add(path, "Invalid input: expected " + expected + ", received " + describe(raw));
        }

        void throwIfAny() {
            if (!list.isEmpty()) throw ApiException.validation(list);
        }
    }

    private static String describe(Object raw) {
        if (raw == UNDEFINED) return "undefined";
        if (raw == null) return "null";
        if (raw instanceof String) return "string";
        if (raw instanceof Boolean) return "boolean";
        if (raw instanceof Number) return "number";
        if (raw instanceof Map) return "object";
        if (raw instanceof List) return "array";
        return "unknown";
    }

    private static Object valueOf(Map<String, Object> body, String key) {
        return body.containsKey(key) ? body.get(key) : UNDEFINED;
    }

    private static Object rawParam(Map<String, String[]> pm, String name) {
        String[] vals = pm.get(name);
        if (vals == null || vals.length == 0) return UNDEFINED;
        if (vals.length == 1) return vals[0] == null ? "" : vals[0];
        return new ArrayList<>(Arrays.asList(vals));
    }

    private static double coerceNumber(Object raw) {
        if (raw instanceof String s) {
            String t = jsTrim(s);
            if (t.isEmpty()) return 0d;
            if (t.equals("Infinity") || t.equals("+Infinity")) return Double.POSITIVE_INFINITY;
            if (t.equals("-Infinity")) return Double.NEGATIVE_INFINITY;
            if (t.matches("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")) {
                try {
                    return Double.parseDouble(t);
                } catch (NumberFormatException e) {
                    return Double.NaN;
                }
            }
            if (t.matches("[+-]?0[xX][0-9a-fA-F]+")) {
                try {
                    boolean neg = t.startsWith("-");
                    String hex = t.replaceFirst("^[+-]?0[xX]", "");
                    double v = (double) Long.parseLong(hex, 16);
                    return neg ? -v : v;
                } catch (NumberFormatException e) {
                    return Double.NaN;
                }
            }
            return Double.NaN;
        }
        if (raw instanceof List || raw instanceof Map) return Double.NaN;
        if (raw instanceof Number n) return n.doubleValue();
        if (raw instanceof Boolean b) return b ? 1d : 0d;
        return Double.NaN;
    }

    /** z.coerce.number().int().min(...).max(...).optional() for a query param. */
    private static Integer coerceIntField(Issues is, String path, Object raw, int min, Integer max) {
        if (raw == UNDEFINED) return null;
        double d = coerceNumber(raw);
        if (Double.isNaN(d)) {
            is.add(path, "Invalid input: expected number, received NaN");
            return null;
        }
        if (Double.isInfinite(d) || d != Math.rint(d)) {
            is.add(path, "Invalid input: expected int, received number");
            return null;
        }
        if (d < min) {
            is.add(path, "Too small: expected number to be >=" + min);
            return null;
        }
        if (max != null && d > max) {
            is.add(path, "Too big: expected number to be <=" + max);
            return null;
        }
        return (int) d;
    }

    private static String trimmedString(Issues is, Map<String, Object> body, String key, String path,
                                        boolean optional, int min, int max) {
        Object raw = valueOf(body, key);
        if (raw == UNDEFINED) {
            if (optional) return null;
            is.typeIssue(path, "string", raw);
            return null;
        }
        if (!(raw instanceof String s)) {
            is.typeIssue(path, "string", raw);
            return null;
        }
        String t = jsTrim(s);
        if (t.length() < min) {
            is.add(path, "Too small: expected string to have >=" + min + " characters");
            return null;
        }
        if (t.length() > max) {
            is.add(path, "Too big: expected string to have <=" + max + " characters");
            return null;
        }
        return t;
    }

    private static String minString(Issues is, Map<String, Object> body, String key, String path) {
        Object raw = valueOf(body, key);
        if (raw == UNDEFINED) return null;
        if (!(raw instanceof String s)) {
            is.typeIssue(path, "string", raw);
            return null;
        }
        if (s.isEmpty()) {
            is.add(path, "Too small: expected string to have >=1 characters");
            return null;
        }
        return s;
    }

    private static Map<String, Object> parseListQuery(HttpServletRequest req) {
        Map<String, String[]> pm = req.getParameterMap();
        Issues is = new Issues();

        String project = null;
        Object rawProject = rawParam(pm, "project");
        if (!(rawProject instanceof String ps)) {
            is.typeIssue("project", "string", rawProject);
        } else if (ps.isEmpty()) {
            is.add("project", "必须指定项目");
        } else {
            project = ps;
        }

        String q = null;
        Object rawQ = rawParam(pm, "q");
        if (rawQ != UNDEFINED) {
            if (rawQ instanceof String sq) q = jsTrim(sq);
            else is.typeIssue("q", "string", rawQ);
        }

        Integer page = coerceIntField(is, "page", rawParam(pm, "page"), 1, null);
        Integer pageSize = coerceIntField(is, "pageSize", rawParam(pm, "pageSize"), 1, 100);
        is.throwIfAny();

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("project", project);
        out.put("q", q);
        out.put("page", page);
        out.put("pageSize", pageSize);
        return out;
    }

    private static void rootObjectIssue() {
        Issues is = new Issues();
        is.add("", "Invalid input: expected object, received undefined");
        is.throwIfAny();
    }

    private static Map<String, Object> parseCreateBody(Map<String, Object> body) {
        if (body == null) rootObjectIssue();
        Issues is = new Issues();

        String projectId = minString(is, body, "projectId", "projectId");
        String project = minString(is, body, "project", "project");
        String title = trimmedString(is, body, "title", "title", false, 1, 200);
        String topic = trimmedString(is, body, "topic", "topic", true, 0, 500);

        String text = null;
        Object rawBody = valueOf(body, "body");
        if (rawBody != UNDEFINED) {
            if (!(rawBody instanceof String s)) {
                is.typeIssue("body", "string", rawBody);
            } else if (s.length() > 20000) {
                is.add("body", "Too big: expected string to have <=20000 characters");
            } else {
                text = s;
            }
        }

        if (!is.any() && projectId == null && project == null) {
            is.add("projectId", "必须指定项目");
        }
        is.throwIfAny();

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("projectRef", projectId != null ? projectId : project);
        out.put("title", title);
        out.put("topic", topic);
        out.put("body", text);
        return out;
    }

    private static String parseMessageBody(Map<String, Object> body) {
        if (body == null) rootObjectIssue();
        Issues is = new Issues();
        String text = trimmedString(is, body, "body", "body", false, 1, 20000);
        is.throwIfAny();
        return text;
    }

    private static Map<String, Object> parseAcceptanceItem(Object raw) {
        if (raw instanceof String s) {
            String t = jsTrim(s);
            if (t.isEmpty() || t.length() > 500) return null;
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("text", t);
            m.put("done", false);
            return m;
        }
        if (raw instanceof Map<?, ?> mm) {
            Object textRaw = mm.containsKey("text") ? mm.get("text") : UNDEFINED;
            if (!(textRaw instanceof String ts)) return null;
            String t = jsTrim(ts);
            if (t.isEmpty() || t.length() > 500) return null;
            boolean done = false;
            if (mm.containsKey("done")) {
                Object d = mm.get("done");
                if (!(d instanceof Boolean b)) return null;
                done = b;
            }
            LinkedHashMap<String, Object> m = new LinkedHashMap<>();
            m.put("text", t);
            m.put("done", done);
            return m;
        }
        return null;
    }

    private static Map<String, Object> parseConvertBody(Map<String, Object> body) {
        if (body == null) rootObjectIssue();
        Issues is = new Issues();

        String title = trimmedString(is, body, "title", "title", true, 1, 200);

        String type = null;
        if (body.containsKey("type")) {
            Object rawType = body.get("type");
            if (rawType instanceof String ts
                    && (ts.equals("task") || ts.equals("milestone") || ts.equals("decision") || ts.equals("issue"))) {
                type = ts;
            } else {
                is.add("type", "Invalid option: expected one of \"task\"|\"milestone\"|\"decision\"|\"issue\"");
            }
        }

        String ownerId = minString(is, body, "ownerId", "ownerId");
        String owner = minString(is, body, "owner", "owner");
        String stageId = minString(is, body, "stageId", "stageId");
        String stage = minString(is, body, "stage", "stage");
        String reviewerId = minString(is, body, "reviewerId", "reviewerId");

        List<Map<String, Object>> acceptance = null;
        Object rawAcc = valueOf(body, "acceptance");
        if (!(rawAcc instanceof List<?> accList)) {
            is.typeIssue("acceptance", "array", rawAcc);
        } else {
            if (accList.isEmpty()) is.add("acceptance", "Too small: expected array to have >=1 items");
            List<Map<String, Object>> parsed = new ArrayList<>();
            for (int i = 0; i < accList.size(); i++) {
                Map<String, Object> norm = parseAcceptanceItem(accList.get(i));
                if (norm == null) is.add("acceptance." + i, "Invalid input");
                else parsed.add(norm);
            }
            acceptance = parsed;
        }

        String dueDate = null;
        if (body.containsKey("dueDate")) {
            Object rawDue = body.get("dueDate");
            if (rawDue == null) {
                dueDate = null;
            } else if (!(rawDue instanceof String ds)) {
                is.typeIssue("dueDate", "string", rawDue);
            } else if (ds.isEmpty()) {
                is.add("dueDate", "Too small: expected string to have >=1 characters");
            } else if (!CalendarDates.isValid(ds)) {
                is.add("dueDate", "日期须为有效的 YYYY-MM-DD");
            } else {
                dueDate = ds;
            }
        }

        List<String> tags = null;
        if (body.containsKey("tags")) {
            Object rawTags = body.get("tags");
            if (!(rawTags instanceof List<?> tl)) {
                is.typeIssue("tags", "array", rawTags);
            } else {
                if (tl.size() > 20) is.add("tags", "Too big: expected array to have <=20 items");
                List<String> parsed = new ArrayList<>();
                for (int i = 0; i < tl.size(); i++) {
                    Object e = tl.get(i);
                    if (!(e instanceof String es)) {
                        is.typeIssue("tags." + i, "string", e);
                        continue;
                    }
                    String t = jsTrim(es);
                    if (t.isEmpty()) {
                        is.add("tags." + i, "Too small: expected string to have >=1 characters");
                        continue;
                    }
                    if (t.length() > 40) {
                        is.add("tags." + i, "Too big: expected string to have <=40 characters");
                        continue;
                    }
                    parsed.add(t);
                }
                tags = parsed;
            }
        }

        if (!is.any() && ownerId == null && owner == null) {
            is.add("ownerId", "必须指定负责人");
        }
        is.throwIfAny();

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("title", title);
        out.put("type", type);
        out.put("ownerId", ownerId != null ? ownerId : owner);
        out.put("stageId", stageId != null ? stageId : stage);
        out.put("reviewerId", reviewerId);
        out.put("acceptance", acceptance);
        out.put("dueDate", dueDate);
        out.put("tags", tags);
        return out;
    }

    // ------------------------------------------------------------------ small utils

    private static String jsTrim(String s) {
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
