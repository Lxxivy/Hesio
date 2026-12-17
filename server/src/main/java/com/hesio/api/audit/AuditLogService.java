package com.hesio.api.audit;

import com.hesio.common.ApiException;
import com.hesio.common.CalendarDates;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/** Port of modules/audit/service.ts (named AuditLogService to avoid clashing with common.AuditService). */
@Service
public class AuditLogService {
    /** Canonical audit action vocabulary; keep in lockstep with the audit_log CHECK constraint. */
    public static final List<String> AUDIT_ACTIONS = List.of(
            "create", "update", "delete", "accept", "reject", "approve",
            "block", "cancel", "reopen", "archive", "login", "logout");
    private static final Map<String, String> ACTION_LABELS = Map.ofEntries(
            Map.entry("create", "新建"), Map.entry("update", "更新"), Map.entry("delete", "删除"),
            Map.entry("accept", "验收通过"), Map.entry("reject", "验收驳回"), Map.entry("approve", "审批通过"),
            Map.entry("block", "登记阻塞"), Map.entry("cancel", "取消事项"), Map.entry("reopen", "重开事项"),
            Map.entry("archive", "归档"), Map.entry("login", "登录"), Map.entry("logout", "登出"));

    private static final String AUDIT_SELECT =
            "SELECT a.id, a.actor_id, a.actor_name, a.action, a.target_type, a.target_id,"
                    + " a.target_label, a.project_id, a.ip, a.detail, a.created_at,"
                    + " u.name AS u_name, u.short_name AS u_short"
                    + " FROM audit_log a"
                    + " LEFT JOIN users u ON u.id = a.actor_id";

    private static final Pattern DATE_ONLY = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final List<DateTimeFormatter> SPACE_FORMATS = List.of(
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS"));
    private static final DateTimeFormatter UTC_MILLIS = new DateTimeFormatterBuilder().appendInstant(3).toFormatter();

    private final JdbcTemplate jdbc;

    public AuditLogService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Map<String, Object> toAuditDto(Map<String, Object> row) {
        if (row == null) return null;
        Object actorId = row.get("actor_id");
        Object userName = row.get("u_name");
        Map<String, Object> actor = null;
        if (truthy(actorId) && truthy(userName)) {
            Map<String, Object> u = new LinkedHashMap<>();
            u.put("id", actorId);
            u.put("name", userName);
            u.put("short_name", row.get("u_short") != null ? row.get("u_short") : userName);
            actor = Serializers.toUserRef(u);
        }

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("actor", actor);
        m.put("action", row.get("action"));
        m.put("targetType", row.get("target_type"));
        m.put("targetId", row.get("target_id"));
        m.put("targetLabel", row.get("target_label"));
        m.put("projectId", row.get("project_id"));
        m.put("ip", row.get("ip"));
        m.put("detail", row.get("detail"));
        m.put("createdAt", row.get("created_at"));
        return m;
    }

    public Map<String, Object> listAuditLogs(List<String> projectIds, String actor, String action,
                                             String from, String to, Integer pageArg, Integer pageSizeArg) {
        int page = Math.max(pageArg == null ? 1 : pageArg, 1);
        int pageSize = Math.min(Math.max(pageSizeArg == null ? 20 : pageSizeArg, 1), 100);

        Map<String, Object> result = new LinkedHashMap<>();
        if (projectIds == null || projectIds.isEmpty()) {
            result.put("total", 0);
            result.put("items", new ArrayList<>());
            result.put("page", page);
            result.put("pageSize", pageSize);
            return result;
        }

        AuditQuery query = buildQuery(projectIds, actor, action, from, to);
        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS n FROM audit_log a" + query.whereSql, query.params.toArray());
        long total = countRows.isEmpty() || countRows.get(0).get("n") == null
                ? 0L : ((Number) countRows.get(0).get("n")).longValue();

        List<Object> queryParams = new ArrayList<>(query.params);
        queryParams.add(pageSize);
        queryParams.add((long) (page - 1) * pageSize);
        List<Map<String, Object>> rows = jdbc.queryForList(
                AUDIT_SELECT + query.whereSql
                        + " ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?",
                queryParams.toArray());

        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) items.add(toAuditDto(row));

        result.put("total", total);
        result.put("items", items);
        result.put("page", page);
        result.put("pageSize", pageSize);
        return result;
    }

    /**
     * Full, unpaginated CSV of the same filtered audit trail the caller can list.
     * UTF-8 BOM is included for spreadsheet applications; cells beginning with a
     * formula trigger are prefixed with an apostrophe, and RFC 4180 quoting is used.
     */
    public String exportAuditCsv(List<String> projectIds, String actor, String action, String from, String to) {
        StringBuilder out = new StringBuilder("\uFEFF");
        appendCsvRow(out, List.of("记录ID", "时间（UTC）", "操作人", "操作类型", "动作代码", "对象类型",
                "对象ID", "对象", "项目ID", "来源IP", "详情"));
        if (projectIds == null || projectIds.isEmpty()) return out.toString();

        AuditQuery query = buildQuery(projectIds, actor, action, from, to);
        List<Map<String, Object>> rows = jdbc.queryForList(
                AUDIT_SELECT + query.whereSql + " ORDER BY a.created_at DESC, a.id DESC", query.params.toArray());
        for (Map<String, Object> row : rows) {
            String code = text(row.get("action"));
            String actorName = truthy(row.get("u_name")) ? text(row.get("u_name")) : text(row.get("actor_name"));
            appendCsvRow(out, List.of(
                    text(row.get("id")), text(row.get("created_at")), actorName,
                    ACTION_LABELS.getOrDefault(code, code), code, text(row.get("target_type")),
                    text(row.get("target_id")), text(row.get("target_label")), text(row.get("project_id")),
                    text(row.get("ip")), text(row.get("detail"))));
        }
        return out.toString();
    }

    private AuditQuery buildQuery(List<String> projectIds, String actor, String action, String from, String to) {
        List<String> where = new ArrayList<>();
        List<Object> params = new ArrayList<>();

        List<String> marks = new ArrayList<>();
        for (int i = 0; i < projectIds.size(); i++) marks.add("?");
        where.add("a.project_id IN (" + String.join(", ", marks) + ")");
        params.addAll(projectIds);

        if (actor != null && !actor.trim().isEmpty()) {
            String a = actor.trim();
            where.add("(a.actor_id = ? OR a.actor_name LIKE ?)");
            params.add(a);
            params.add("%" + a + "%");
        }
        if (action != null && !action.isEmpty()) {
            where.add("a.action = ?");
            params.add(action);
        }
        if (from != null && !from.trim().isEmpty()) {
            String f = from.trim();
            if (DATE_ONLY.matcher(f).matches()) {
                if (!CalendarDates.isValid(f)) throw ApiException.badRequest("起始日期格式不正确");
                where.add("substr(a.created_at, 1, 10) >= ?");
                params.add(f);
            } else {
                where.add("a.created_at >= ?");
                params.add(utcBoundary(f, "起始时间格式不正确"));
            }
        }
        if (to != null && !to.trim().isEmpty()) {
            String t = to.trim();
            if (DATE_ONLY.matcher(t).matches()) {
                if (!CalendarDates.isValid(t)) throw ApiException.badRequest("结束日期格式不正确");
                where.add("substr(a.created_at, 1, 10) <= ?");
                params.add(t);
            } else {
                where.add("a.created_at <= ?");
                params.add(utcBoundary(t, "结束时间格式不正确"));
            }
        }

        return new AuditQuery(" WHERE " + String.join(" AND ", where), params);
    }

    public List<String> ownedProjectIds(String userId) {
        return jdbc.queryForList(
                "SELECT project_id FROM project_members WHERE user_id = ? AND role = 'owner'",
                String.class, userId);
    }

    private static boolean truthy(Object v) {
        return v != null && !String.valueOf(v).isEmpty();
    }

    /**
     * Normalize an accepted timestamp boundary to the audit table's UTC millisecond
     * representation so lexicographic SQL comparison is a real instant comparison.
     * Date-time values without an offset are treated as UTC; date-only values keep
     * their UTC calendar-day semantics and never reach this method.
     */
    private static String utcBoundary(String raw, String errorMessage) {
        try { return UTC_MILLIS.format(Instant.parse(raw)); } catch (Exception ignored) { }
        try { return UTC_MILLIS.format(OffsetDateTime.parse(raw).toInstant()); } catch (Exception ignored) { }
        try { return UTC_MILLIS.format(LocalDateTime.parse(raw).toInstant(ZoneOffset.UTC)); } catch (Exception ignored) { }
        for (DateTimeFormatter format : SPACE_FORMATS) {
            try { return UTC_MILLIS.format(LocalDateTime.parse(raw, format).toInstant(ZoneOffset.UTC)); } catch (Exception ignored) { }
        }
        throw ApiException.badRequest(errorMessage);
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value);
    }

    private static String csvCell(String value) {
        String s = value == null ? "" : value;
        if (!s.isEmpty() && "=+-@\t\r".indexOf(s.charAt(0)) >= 0) s = "'" + s;
        if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
            return "\"" + s.replace("\"", "\"\"") + "\"";
        }
        return s;
    }

    private static void appendCsvRow(StringBuilder out, List<String> cells) {
        for (int i = 0; i < cells.size(); i++) {
            if (i > 0) out.append(',');
            out.append(csvCell(cells.get(i)));
        }
        out.append("\r\n");
    }

    private record AuditQuery(String whereSql, List<Object> params) {
    }
}
