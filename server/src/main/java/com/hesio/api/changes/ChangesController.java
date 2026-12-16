package com.hesio.api.changes;

import com.hesio.common.ApiException;
import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.CalendarDates;
import com.hesio.common.Json;
import com.hesio.common.Maps;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Plan change request endpoints (/api/changes...). Mirrors the Fastify routes and
 * the zod request validation.
 */
@RestController
@RequestMapping("/api")
public class ChangesController {
    private static final Object UNDEFINED = new Object();
    private static final String[] READ_ROLES = {"owner", "member", "viewer"};
    private static final String[] WRITE_ROLES = {"owner", "member"};

    private static final String ITEM_STATUS_OPTIONS = "Invalid option: expected one of "
            + "\"draft\"|\"todo\"|\"doing\"|\"review\"|\"done\"";
    private static final String CHANGE_STATUS_OPTIONS = "Invalid option: expected one of "
            + "\"pending\"|\"approved\"|\"revise\"|\"rejected\"";

    private final ChangesService changes;
    private final ProjectAccessService access;

    public ChangesController(ChangesService changes, ProjectAccessService access) {
        this.changes = changes;
        this.access = access;
    }

    // ------------------------------------------------------------------ endpoints

    @GetMapping("/changes")
    public Map<String, Object> list(HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> query = parseListQuery(req);
        ProjectAccess pa = access.requireProjectAccess((String) query.get("project"), actor, READ_ROLES);
        return changes.listChangeRequests(Json.str(pa.project().get("id")), (String) query.get("status"),
                (Integer) query.get("page"), (Integer) query.get("pageSize"));
    }

    @GetMapping("/changes/{changeId}")
    public Map<String, Object> detail(@PathVariable String changeId) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = changes.getChangeRow(changeId);
        access.requireProjectAccess(Json.str(row.get("project_id")), actor, READ_ROLES);
        return changes.getChangeRequest(Json.str(row.get("id")));
    }

    @PostMapping("/changes")
    public ResponseEntity<Map<String, Object>> create(@RequestBody(required = false) Map<String, Object> body,
                                                      HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> input = parseCreateBody(body);
        ProjectAccess pa = access.requireWritableProjectAccess((String) input.get("projectRef"), actor, WRITE_ROLES);
        Map<String, Object> change = changes.createChangeRequest(actor, pa.project(), input, Web.ip(req));
        return ResponseEntity.status(HttpStatus.CREATED).body(change);
    }

    @PostMapping("/changes/{changeId}/approve")
    public Map<String, Object> approve(@PathVariable String changeId,
                                       @RequestBody(required = false) Map<String, Object> body,
                                       HttpServletRequest req) {
        return decide(changeId, "approve", body, req);
    }

    @PostMapping("/changes/{changeId}/revise")
    public Map<String, Object> revise(@PathVariable String changeId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest req) {
        return decide(changeId, "revise", body, req);
    }

    @PostMapping("/changes/{changeId}/reject")
    public Map<String, Object> reject(@PathVariable String changeId,
                                      @RequestBody(required = false) Map<String, Object> body,
                                      HttpServletRequest req) {
        return decide(changeId, "reject", body, req);
    }

    /** Applicant (or project owner) confirms the applications against the newest plan baseline. */
    @PostMapping("/changes/{changeId}/rebase")
    public Map<String, Object> rebase(@PathVariable String changeId, HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = changes.getChangeRow(changeId);
        ProjectAccess pa = access.requireWritableProjectAccess(Json.str(row.get("project_id")), actor, WRITE_ROLES);
        return changes.rebaseChangeRequest(actor, Json.str(row.get("id")), pa.project(), Web.ip(req));
    }

    @GetMapping("/projects/{projectId}/plan-versions")
    public Map<String, Object> planVersions(@PathVariable String projectId) {
        AuthUser actor = AuthContext.require();
        ProjectAccess pa = access.requireProjectAccess(projectId, actor, READ_ROLES);
        return changes.listPlanVersions(Json.str(pa.project().get("id")));
    }

    private Map<String, Object> decide(String changeId, String decision, Map<String, Object> rawBody,
                                       HttpServletRequest req) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> row = changes.getChangeRow(changeId);
        ProjectAccess pa = access.requireWritableProjectAccess(Json.str(row.get("project_id")), actor, READ_ROLES);
        Map<String, Object> body = parseDecisionBody(rawBody);

        Map<String, Object> input = new LinkedHashMap<>();
        input.put("decision", decision);
        input.put("reason", body.containsKey("reason") ? body.get("reason") : body.get("note"));
        input.put("project", pa.project());
        return changes.decideChangeRequest(actor, Json.str(row.get("id")), input, Web.ip(req));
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

    private static String trimmedString(Issues is, Map<String, Object> body, String key, String path,
                                        int min, int max) {
        Object raw = valueOf(body, key);
        if (raw == UNDEFINED) {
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

    private static void rootObjectIssue() {
        Issues is = new Issues();
        is.add("", "Invalid input: expected object, received undefined");
        is.throwIfAny();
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

        String status = null;
        Object rawStatus = rawParam(pm, "status");
        if (rawStatus != UNDEFINED) {
            if (rawStatus instanceof String ss
                    && (ss.equals("pending") || ss.equals("approved") || ss.equals("revise") || ss.equals("rejected"))) {
                status = ss;
            } else {
                is.add("status", CHANGE_STATUS_OPTIONS);
            }
        }

        Integer page = coerceIntField(is, "page", rawParam(pm, "page"), 1, null);
        Integer pageSize = coerceIntField(is, "pageSize", rawParam(pm, "pageSize"), 1, 100);
        is.throwIfAny();

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("project", project);
        out.put("status", status);
        out.put("page", page);
        out.put("pageSize", pageSize);
        return out;
    }

    private static void parseNullableString(Issues is, Map<?, ?> m, String key, String path,
                                            Map<String, Object> patch) {
        if (!m.containsKey(key)) return;
        Object v = m.get(key);
        if (v == null) {
            patch.put(key, null);
            return;
        }
        if (!(v instanceof String s)) {
            is.typeIssue(path, "string", v);
            return;
        }
        if (s.isEmpty()) {
            is.add(path, "Too small: expected string to have >=1 characters");
            return;
        }
        patch.put(key, s);
    }

    private static void parseNullableInt(Issues is, Map<?, ?> m, String key, String path,
                                         Map<String, Object> patch) {
        if (!m.containsKey(key)) return;
        Object v = m.get(key);
        if (v == null) {
            patch.put(key, null);
            return;
        }
        if (!(v instanceof Number n)) {
            is.typeIssue(path, "number", v);
            return;
        }
        double d = n.doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d) || d != Math.rint(d)) {
            is.add(path, "Invalid input: expected int, received number");
            return;
        }
        patch.put(key, n.longValue());
    }

    private static Map<String, Object> parseItemPatch(Object raw, String prefix, Issues is) {
        if (!(raw instanceof Map<?, ?> m)) {
            is.typeIssue(prefix, "object", raw);
            return null;
        }
        LinkedHashMap<String, Object> patch = new LinkedHashMap<>();

        Object rawItemId = m.containsKey("itemId") ? m.get("itemId") : UNDEFINED;
        if (!(rawItemId instanceof String sid)) {
            is.typeIssue(prefix + ".itemId", "string", rawItemId);
        } else if (sid.isEmpty()) {
            is.add(prefix + ".itemId", "Too small: expected string to have >=1 characters");
        } else {
            patch.put("itemId", sid);
        }

        if (m.containsKey("status")) {
            Object v = m.get("status");
            if (v instanceof String s && (s.equals("draft") || s.equals("todo") || s.equals("doing")
                    || s.equals("review") || s.equals("done"))) {
                patch.put("status", s);
            } else {
                is.add(prefix + ".status", ITEM_STATUS_OPTIONS);
            }
        }

        parseNullableString(is, m, "stageId", prefix + ".stageId", patch);

        if (m.containsKey("ownerId")) {
            Object v = m.get("ownerId");
            if (!(v instanceof String s)) {
                is.typeIssue(prefix + ".ownerId", "string", v);
            } else if (s.isEmpty()) {
                is.add(prefix + ".ownerId", "Too small: expected string to have >=1 characters");
            } else {
                patch.put("ownerId", s);
            }
        }

        if (m.containsKey("dueDate")) {
            parseNullableString(is, m, "dueDate", prefix + ".dueDate", patch);
            Object dueDate = patch.get("dueDate");
            if (dueDate instanceof String s && !CalendarDates.isValid(s)) {
                is.add(prefix + ".dueDate", "日期须为有效的 YYYY-MM-DD");
            }
        }
        parseNullableInt(is, m, "startDay", prefix + ".startDay", patch);
        parseNullableInt(is, m, "endDay", prefix + ".endDay", patch);

        if (m.containsKey("dependsOnItemIds")) {
            Object rawDeps = m.get("dependsOnItemIds");
            if (!(rawDeps instanceof List<?> depList)) {
                is.typeIssue(prefix + ".dependsOnItemIds", "array", rawDeps);
            } else {
                if (depList.size() > 100) {
                    is.add(prefix + ".dependsOnItemIds", "Too big: expected array to have <=100 items");
                }
                List<String> deps = new ArrayList<>();
                for (int i = 0; i < depList.size(); i++) {
                    Object d = depList.get(i);
                    if (!(d instanceof String ds)) {
                        is.typeIssue(prefix + ".dependsOnItemIds." + i, "string", d);
                    } else if (ds.isEmpty()) {
                        is.add(prefix + ".dependsOnItemIds." + i,
                                "Too small: expected string to have >=1 characters");
                    } else if (!deps.contains(ds)) {
                        deps.add(ds);
                    }
                }
                patch.put("dependsOnItemIds", deps);
            }
        }
        return patch;
    }

    private static Map<String, Object> parseCreateBody(Map<String, Object> body) {
        if (body == null) rootObjectIssue();
        Issues is = new Issues();

        String projectId = minString(is, body, "projectId", "projectId");
        String project = minString(is, body, "project", "project");
        String title = trimmedString(is, body, "title", "title", 1, 200);
        String reason = trimmedString(is, body, "reason", "reason", 1, 2000);

        List<Map<String, Object>> items = null;
        Object rawItems = valueOf(body, "items");
        if (!(rawItems instanceof List<?> list)) {
            is.typeIssue("items", "array", rawItems);
        } else {
            if (list.isEmpty()) is.add("items", "Too small: expected array to have >=1 items");
            if (list.size() > 100) is.add("items", "Too big: expected array to have <=100 items");
            List<Map<String, Object>> parsed = new ArrayList<>();
            for (int i = 0; i < list.size(); i++) {
                parsed.add(parseItemPatch(list.get(i), "items." + i, is));
            }
            items = parsed;
        }

        List<String> reviewers = null;
        if (body.containsKey("reviewers")) {
            Object rawReviewers = body.get("reviewers");
            if (!(rawReviewers instanceof List<?> rl)) {
                is.typeIssue("reviewers", "array", rawReviewers);
            } else {
                if (rl.size() > 20) is.add("reviewers", "Too big: expected array to have <=20 items");
                List<String> parsed = new ArrayList<>();
                for (int i = 0; i < rl.size(); i++) {
                    Object e = rl.get(i);
                    if (!(e instanceof String s)) {
                        is.typeIssue("reviewers." + i, "string", e);
                        continue;
                    }
                    if (s.isEmpty()) {
                        is.add("reviewers." + i, "Too small: expected string to have >=1 characters");
                        continue;
                    }
                    parsed.add(s);
                }
                reviewers = parsed;
            }
        }

        if (!is.any() && projectId == null && project == null) {
            is.add("projectId", "必须指定项目");
        }
        is.throwIfAny();

        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        out.put("projectRef", projectId != null ? projectId : project);
        out.put("title", title);
        out.put("reason", reason);
        out.put("items", items);
        out.put("reviewers", reviewers);
        return out;
    }

    private static Map<String, Object> parseDecisionBody(Map<String, Object> body) {
        Issues is = new Issues();
        LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        if (body == null) return out;
        for (String key : new String[]{"reason", "note"}) {
            if (!body.containsKey(key)) continue;
            Object v = body.get(key);
            if (!(v instanceof String s)) {
                is.typeIssue(key, "string", v);
                continue;
            }
            String t = jsTrim(s);
            if (t.length() > 2000) {
                is.add(key, "Too big: expected string to have <=2000 characters");
                continue;
            }
            out.put(key, t);
        }
        is.throwIfAny();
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
