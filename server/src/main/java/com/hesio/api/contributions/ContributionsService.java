package com.hesio.api.contributions;

import com.hesio.api.notifications.NotificationsService;
import com.hesio.common.ApiException;
import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import com.hesio.common.Serializers;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Port of modules/contributions/service.ts. */
@Service
public class ContributionsService {
    private static final String CONTRIBUTION_SELECT =
            "SELECT c.id, c.project_id, c.member_id, c.member_name, c.items_json, c.types_json,"
                    + " c.evidence_json, c.status, c.note, c.sort_order, c.created_at, c.updated_at,"
                    + " u.name AS u_name, u.short_name AS u_short"
                    + " FROM contribution_rows c"
                    + " LEFT JOIN users u ON u.id = c.member_id";

    private final JdbcTemplate jdbc;
    private final NotificationsService notifications;
    private final AuditService audit;

    public ContributionsService(JdbcTemplate jdbc, NotificationsService notifications, AuditService audit) {
        this.jdbc = jdbc;
        this.notifications = notifications;
        this.audit = audit;
    }

    public Map<String, Object> toContributionDto(Map<String, Object> row) {
        if (row == null) return null;
        Object memberId = row.get("member_id");
        Object userName = row.get("u_name");
        Map<String, Object> member = null;
        if (truthy(memberId) && truthy(userName)) {
            Map<String, Object> user = new LinkedHashMap<>();
            user.put("id", memberId);
            user.put("name", userName);
            user.put("short_name", row.get("u_short") != null ? row.get("u_short") : userName);
            member = Serializers.toUserRef(user);
        }

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("projectId", row.get("project_id"));
        m.put("member", member);
        m.put("items", Json.readList(text(row.get("items_json"))));
        m.put("types", Json.readList(text(row.get("types_json"))));
        m.put("evidence", Json.readList(text(row.get("evidence_json"))));
        m.put("status", row.get("status"));
        m.put("note", row.get("note"));
        m.put("createdAt", row.get("created_at"));
        m.put("updatedAt", row.get("updated_at"));
        return m;
    }

    public List<Map<String, Object>> listContributions(String projectId, String memberId, String status) {
        StringBuilder sql = new StringBuilder(CONTRIBUTION_SELECT).append(" WHERE c.project_id = ?");
        List<Object> params = new ArrayList<>();
        params.add(projectId);
        if (truthy(memberId)) {
            sql.append(" AND c.member_id = ?");
            params.add(memberId);
        }
        if (truthy(status)) {
            sql.append(" AND c.status = ?");
            params.add(status);
        }
        sql.append(" ORDER BY c.sort_order ASC, c.member_name ASC, c.created_at ASC");
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), params.toArray());
        return rows.stream().map(this::toContributionDto).toList();
    }

    public Map<String, Object> getContributionRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(CONTRIBUTION_SELECT + " WHERE c.id = ?", id);
        if (rows.isEmpty()) throw ApiException.notFound("贡献记录不存在");
        return rows.get(0);
    }

    public Map<String, Object> getContributionContext(Map<String, Object> row) {
        List<Map<String, Object>> projects = jdbc.queryForList(
                "SELECT name, owner_id FROM projects WHERE id = ?", row.get("project_id"));
        if (projects.isEmpty()) throw ApiException.notFound("项目不存在");
        Map<String, Object> p = projects.get(0);
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("projectId", row.get("project_id"));
        context.put("projectName", p.get("name"));
        context.put("ownerId", p.get("owner_id"));
        return context;
    }

    private void assertCanDecide(Map<String, Object> row, AuthUser actor, String role) {
        if ("owner".equals(role)) return;
        if ("viewer".equals(role)) throw ApiException.forbidden("查看者无权确认贡献");
        if (!Objects.equals(row.get("member_id"), actor.id)) {
            throw ApiException.forbidden("只能确认或异议自己的贡献记录");
        }
    }

    @Transactional
    public Map<String, Object> confirmContribution(AuthUser actor, Map<String, Object> row, String role, String note) {
        assertCanDecide(row, actor, role);
        return applyDecision(actor, row, "confirmed", note == null ? null : note);
    }

    @Transactional
    public Map<String, Object> disputeContribution(AuthUser actor, Map<String, Object> row, String role, String note) {
        assertCanDecide(row, actor, role);
        String trimmed = note == null ? "" : note.trim();
        if (trimmed.isEmpty()) throw ApiException.badRequest("提出异议时必须填写理由");

        Map<String, Object> dto = applyDecision(actor, row, "disputed", trimmed);
        Map<String, Object> context = getContributionContext(row);
        Object ownerId = context.get("ownerId");
        if (truthy(ownerId) && !String.valueOf(ownerId).equals(actor.id)) {
            notifications.notify(new NotificationsService.NotifyInput(
                    String.valueOf(ownerId), "system", "贡献异议：" + row.get("member_name"))
                    .detail(actor.name + " 对「" + context.get("projectName") + "」的贡献记录提出异议：" + trimmed)
                    .linkTo("/contributions?project=" + encodeURIComponent(String.valueOf(row.get("project_id")))));
        }
        return dto;
    }

    private Map<String, Object> applyDecision(AuthUser actor, Map<String, Object> row, String status, String note) {
        if (status.equals(row.get("status")) && (note == null || note.equals(row.get("note")))) {
            return toContributionDto(row);
        }

        String id = String.valueOf(row.get("id"));
        String now = Ids.nowIso();
        jdbc.update("UPDATE contribution_rows SET status = ?, note = ?, updated_at = ? WHERE id = ?",
                status, note, now, id);

        boolean confirmed = "confirmed".equals(status);
        String label = row.get("member_name") + " 的贡献记录";
        String detail;
        if (confirmed) {
            detail = "确认贡献" + ((note != null && !note.isEmpty()) ? "：" + note : "");
        } else {
            detail = "异议贡献：" + (note == null ? "" : note);
        }
        AuditEntry entry = AuditEntry.of(actor.id, actor.name, confirmed ? "accept" : "reject", label)
                .target("contribution", id, label)
                .project(row.get("project_id") == null ? null : String.valueOf(row.get("project_id")))
                .detail(detail);
        audit.record(entry);

        Map<String, Object> updated = getContributionRow(id);
        if (!status.equals(updated.get("status"))) {
            throw ApiException.conflict("贡献状态更新失败，请重试");
        }
        return toContributionDto(updated);
    }

    private static boolean truthy(Object v) {
        return v != null && !String.valueOf(v).isEmpty();
    }

    private static String text(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    /** JS encodeURIComponent equivalent for the project id link. */
    private static String encodeURIComponent(String s) {
        StringBuilder sb = new StringBuilder();
        for (byte b : s.getBytes(StandardCharsets.UTF_8)) {
            int c = b & 0xff;
            boolean unreserved = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.' || c == '!' || c == '~' || c == '*'
                    || c == '\'' || c == '(' || c == ')';
            if (unreserved) {
                sb.append((char) c);
            } else {
                sb.append('%');
                sb.append(Character.toUpperCase(Character.forDigit((c >> 4) & 0xF, 16)));
                sb.append(Character.toUpperCase(Character.forDigit(c & 0xF, 16)));
            }
        }
        return sb.toString();
    }
}
