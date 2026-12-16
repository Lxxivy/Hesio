package com.hesio.api.agents;

import com.hesio.common.AuditEntry;
import com.hesio.common.AuditService;
import com.hesio.common.AuthUser;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Writes authorization decisions for UC-09 department assignments.
 *
 * <p>The caller rejects the request by throwing after this method returns. A separate
 * transaction is essential: an audit row written in the caller's transaction would roll back
 * together with the business change and the rejection would leave no trace.</p>
 */
@Service
public class DepartmentDenialAuditor {
    private final AuditService audit;

    public DepartmentDenialAuditor(AuditService audit) {
        this.audit = audit;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(AuthUser actor, String projectId, String targetType, String targetId,
                       String label, String detail, String ip) {
        String safeLabel = label == null ? "部门指派被拒绝" : label;
        if (safeLabel.length() > 500) safeLabel = safeLabel.substring(0, 500);
        audit.record(AuditEntry.of(actor.id, actor.name, "reject", safeLabel)
                .target(targetType, targetId, safeLabel)
                .project(projectId)
                .ip(ip)
                .detail("授权拒绝：" + (detail == null ? "不在授权范围内" : detail)));
    }
}
