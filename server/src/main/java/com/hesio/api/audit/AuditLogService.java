package com.hesio.api.audit;

import com.hesio.common.ApiException;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/** Port of modules/audit/service.ts (named AuditLogService to avoid clashing with common.AuditService). */
@Service
public class AuditLogService {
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
                if (!validJsDateOnly(f)) throw ApiException.badRequest("起始日期格式不正确");
                where.add("substr(a.created_at, 1, 10) >= ?");
                params.add(f);
            } else {
                if (!jsDateParseable(f)) throw ApiException.badRequest("起始时间格式不正确");
                where.add("a.created_at >= ?");
                params.add(f);
            }
        }
        if (to != null && !to.trim().isEmpty()) {
            String t = to.trim();
            if (DATE_ONLY.matcher(t).matches()) {
                if (!validJsDateOnly(t)) throw ApiException.badRequest("结束日期格式不正确");
                where.add("substr(a.created_at, 1, 10) <= ?");
                params.add(t);
            } else {
                if (!jsDateParseable(t)) throw ApiException.badRequest("结束时间格式不正确");
                where.add("a.created_at <= ?");
                params.add(t);
            }
        }

        String whereSql = " WHERE " + String.join(" AND ", where);

        List<Map<String, Object>> countRows = jdbc.queryForList(
                "SELECT COUNT(*) AS n FROM audit_log a" + whereSql, params.toArray());
        long total = countRows.isEmpty() || countRows.get(0).get("n") == null
                ? 0L : ((Number) countRows.get(0).get("n")).longValue();

        List<Object> queryParams = new ArrayList<>(params);
        queryParams.add(pageSize);
        queryParams.add((long) (page - 1) * pageSize);
        List<Map<String, Object>> rows = jdbc.queryForList(
                AUDIT_SELECT + whereSql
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

    public List<String> ownedProjectIds(String userId) {
        return jdbc.queryForList(
                "SELECT project_id FROM project_members WHERE user_id = ? AND role = 'owner'",
                String.class, userId);
    }

    private static boolean truthy(Object v) {
        return v != null && !String.valueOf(v).isEmpty();
    }

    /**
     * Mirrors Date.parse(`${value}T00:00:00Z`) for a YYYY-MM-DD value: V8 accepts month
     * 1..12 and day 1..31 (day overflow rolls over), rejects anything outside.
     */
    private static boolean validJsDateOnly(String s) {
        try {
            if (!DATE_ONLY.matcher(s).matches()) return false;
            int month = Integer.parseInt(s.substring(5, 7));
            int day = Integer.parseInt(s.substring(8, 10));
            return month >= 1 && month <= 12 && day >= 1 && day <= 31;
        } catch (Exception e) {
            return false;
        }
    }

    /** Pragmatic port of JS Date.parse acceptance for ISO-8601 style date/time strings. */
    private static boolean jsDateParseable(String s) {
        if (s == null || s.isEmpty()) return false;
        if (s.matches("\\d{4}")) return true;
        try { Instant.parse(s); return true; } catch (Exception ignored) { }
        try { OffsetDateTime.parse(s); return true; } catch (Exception ignored) { }
        try { LocalDateTime.parse(s); return true; } catch (Exception ignored) { }
        try { LocalDate.parse(s); return true; } catch (Exception ignored) { }
        for (DateTimeFormatter format : SPACE_FORMATS) {
            try { LocalDateTime.parse(s, format); return true; } catch (Exception ignored) { }
        }
        return false;
    }
}
