package com.hesio.common;

/** Fluent audit payload (mirrors the legacy AuditInput object). */
public class AuditEntry {
    public String actorId;
    public String actorName;
    public String action;
    public String targetType;
    public String targetId;
    public String targetLabel;
    public String projectId;
    public String ip;
    public String detail;
    public String createdAt;

    public static AuditEntry of(String actorId, String actorName, String action, String targetLabel) {
        AuditEntry e = new AuditEntry();
        e.actorId = actorId;
        e.actorName = actorName == null ? "系统" : actorName;
        e.action = action;
        e.targetLabel = targetLabel;
        return e;
    }

    public AuditEntry actor(String id, String name) { this.actorId = id; this.actorName = name; return this; }
    public AuditEntry target(String type, String id, String label) { this.targetType = type; this.targetId = id; this.targetLabel = label; return this; }
    public AuditEntry project(String projectId) { this.projectId = projectId; return this; }
    public AuditEntry ip(String ip) { this.ip = ip; return this; }
    public AuditEntry detail(String detail) { this.detail = detail; return this; }
    public AuditEntry createdAt(String createdAt) { this.createdAt = createdAt; return this; }
}
