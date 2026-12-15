package com.hesio.common;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.Map;

/** Append-only audit trail; the database rejects UPDATE/DELETE on audit_log. */
@Service
public class AuditService {
    private final JdbcTemplate jdbc;

    public AuditService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public String record(AuditEntry e) {
        String id = Ids.newId("aud");
        jdbc.update(
                "INSERT INTO audit_log (id, actor_id, actor_name, action, target_type, target_id, target_label, project_id, ip, detail, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, e.actorId, e.actorName, e.action, e.targetType, e.targetId, e.targetLabel,
                e.projectId, e.ip, e.detail, e.createdAt != null ? e.createdAt : Ids.nowIso());
        return id;
    }

    /** Audit record whose detail is a JSON object {message, before, after, extra?}. */
    public String recordDiff(AuditEntry e, String message, Object before, Object after, Object extra) {
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("message", message);
        d.put("before", before);
        d.put("after", after);
        if (extra != null) d.put("extra", extra);
        e.detail = Json.write(d);
        return record(e);
    }
}
