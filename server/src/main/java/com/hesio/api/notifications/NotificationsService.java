package com.hesio.api.notifications;

import com.hesio.common.ApiException;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The single write path for notifications (port of modules/notifications/service.ts).
 * Other modules call {@link #notify(NotifyInput)} / {@link #notifyItemAssigned} /
 * {@link #notifyReviewResult} so permission checks, subscription filtering, dedupe and DTO shape stay consistent.
 */
@Service
public class NotificationsService {
    private static final Logger log = LoggerFactory.getLogger(NotificationsService.class);

    /** `read` is a MySQL reserved word and must stay backticked. */
    private static final String NOTIFICATION_SELECT =
            "SELECT id, user_id, project_id, kind, title, detail, link_to, `read`, created_at, read_at FROM notifications";

    /** FR-11 六类通知事件（数据库 CHECK 与前端订阅面板共用此目录）。 */
    public static final List<String> KINDS = List.of("assign", "review", "mention", "change", "system", "blocked");

    private static final Map<String, String> KIND_LABELS = Map.of(
            "assign", "事项指派",
            "review", "验收与审核",
            "mention", "@ 提及",
            "change", "计划变更",
            "system", "系统与协作",
            "blocked", "阻塞提醒");

    private static final Map<String, String> KIND_DESCRIPTIONS = Map.of(
            "assign", "事项被指派或转交给我",
            "review", "验收通过 / 驳回，以及 AI 提取的待审核提醒",
            "mention", "讨论消息中被 @ 提及",
            "change", "变更申请被退回、驳回、审批与生效",
            "system", "AI 委派动态、贡献确认与更正等协作通知",
            "blocked", "事项被登记阻塞或解除阻塞");

    private static final DateTimeFormatter JS_ISO =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final JdbcTemplate jdbc;
    private final ApplicationEventPublisher events;

    public NotificationsService(JdbcTemplate jdbc, ApplicationEventPublisher events) {
        this.jdbc = jdbc;
        this.events = events;
    }

    /**
     * 发布通知变更领域事件。监听器在事务提交后（无事务时立即）才投递实时通道；
     * 发布/推送异常只是旁路失败，必须吞掉并记日志，绝不影响通知写入或已读/全部已读接口结果。
     */
    private void publishChange(NotificationChangeEvent event) {
        try {
            events.publishEvent(event);
        } catch (Exception e) {
            log.warn("failed to publish notification change {} for user {}: {}",
                    event.action(), event.userId(), e.toString());
        }
    }

    /** Cross-module notification payload (mirrors the legacy NotifyInput object). */
    public static class NotifyInput {
        public String userId;
        public String kind;
        public String title;
        public String detail;
        public String linkTo;
        public String projectId;
        public Long dedupeWindowMs;

        public NotifyInput(String userId, String kind, String title) {
            this.userId = userId;
            this.kind = kind;
            this.title = title;
        }

        public NotifyInput detail(String v) {
            this.detail = v;
            return this;
        }

        public NotifyInput linkTo(String v) {
            this.linkTo = v;
            return this;
        }

        /** 事件所属项目：用于权限复核、按项目筛选与订阅分发。 */
        public NotifyInput projectId(String v) {
            this.projectId = v;
            return this;
        }

        public NotifyInput dedupeWindowMs(Long v) {
            this.dedupeWindowMs = v;
            return this;
        }
    }

    public Map<String, Object> toNotificationDto(Map<String, Object> row) {
        if (row == null) return null;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("userId", row.get("user_id"));
        m.put("projectId", row.get("project_id"));
        m.put("kind", row.get("kind"));
        m.put("title", row.get("title"));
        m.put("detail", row.get("detail"));
        m.put("linkTo", row.get("link_to"));
        m.put("read", Json.bool(row.get("read")));
        m.put("createdAt", row.get("created_at"));
        m.put("readAt", row.get("read_at"));
        return m;
    }

    public Map<String, Object> getNotificationRow(String id) {
        List<Map<String, Object>> rows = jdbc.queryForList(NOTIFICATION_SELECT + " WHERE id = ?", id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    // -----------------------------------------------------------------------
    // FR-11 订阅与分发：默认订阅；退订的事件不再落库；已离开项目的成员也不再收到该项目通知。
    // -----------------------------------------------------------------------

    private static Map<String, Object> issue(String path, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("path", path);
        m.put("message", message);
        return m;
    }

    /** 当前用户与项目的成员关系（用于按项目订阅与筛选）。 */
    private boolean isProjectMember(String userId, String projectId) {
        Integer n = jdbc.queryForObject(
                "SELECT COUNT(*) FROM project_members WHERE project_id = ? AND user_id = ?",
                Integer.class, projectId, userId);
        return n != null && n > 0;
    }

    /** 没有订阅记录的事件类型默认开启；显式关闭后为 false。 */
    public boolean isSubscribed(String userId, String projectId, String kind) {
        if (userId == null || projectId == null || projectId.isEmpty() || kind == null) return true;
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT enabled FROM notification_subscriptions WHERE user_id = ? AND project_id = ? AND kind = ?",
                userId, projectId, kind);
        if (rows.isEmpty()) return true;
        return Json.bool(rows.get(0).get("enabled"));
    }

    public List<Map<String, Object>> kindCatalog() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (String kind : KINDS) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("key", kind);
            m.put("label", KIND_LABELS.get(kind));
            m.put("description", KIND_DESCRIPTIONS.get(kind));
            out.add(m);
        }
        return out;
    }

    private List<Map<String, Object>> projectSubscriptionEntries(String userId) {
        List<Map<String, Object>> projects = jdbc.queryForList(
                "SELECT p.id AS project_id, p.name AS project_name, p.status AS project_status, pm.role AS role"
                        + " FROM project_members pm JOIN projects p ON p.id = pm.project_id"
                        + " WHERE pm.user_id = ?"
                        + " ORDER BY CASE WHEN p.status = 'archived' THEN 1 ELSE 0 END, p.name, p.id",
                userId);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT project_id, kind, enabled, updated_at FROM notification_subscriptions WHERE user_id = ?",
                userId);
        Map<String, Boolean> switches = new LinkedHashMap<>();
        Map<String, String> updatedAt = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            String key = row.get("project_id") + "|" + row.get("kind");
            switches.put(key, Json.bool(row.get("enabled")));
            String at = row.get("updated_at") == null ? null : String.valueOf(row.get("updated_at"));
            if (at != null && (updatedAt.get(String.valueOf(row.get("project_id"))) == null
                    || at.compareTo(updatedAt.get(String.valueOf(row.get("project_id")))) > 0)) {
                updatedAt.put(String.valueOf(row.get("project_id")), at);
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> p : projects) {
            String pid = String.valueOf(p.get("project_id"));
            Map<String, Object> kinds = new LinkedHashMap<>();
            List<String> paused = new ArrayList<>();
            for (String kind : KINDS) {
                boolean on = switches.getOrDefault(pid + "|" + kind, Boolean.TRUE);
                kinds.put(kind, on);
                if (!on) paused.add(kind);
            }
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("projectId", pid);
            entry.put("name", p.get("project_name"));
            entry.put("status", p.get("project_status"));
            entry.put("role", p.get("role"));
            entry.put("kinds", kinds);
            entry.put("pausedKinds", paused);
            entry.put("updatedAt", updatedAt.get(pid));
            out.add(entry);
        }
        return out;
    }

    /** 当前用户可管理订阅的全部项目（含每个项目六类事件开关、暂停项与最近更新时间）。 */
    public Map<String, Object> listSubscriptions(String userId) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("kinds", kindCatalog());
        out.put("projects", projectSubscriptionEntries(userId));
        return out;
    }

    /** 仅项目成员可读写自己的订阅；非成员按项目不可见处理（404）。 */
    @Transactional
    public Map<String, Object> saveSubscriptions(String userId, String projectId, Map<String, Object> body) {
        if (!isProjectMember(userId, projectId)) {
            throw ApiException.notFound("项目不存在或你不是项目成员");
        }
        Object rawKinds = body == null ? null : body.get("kinds");
        if (!(rawKinds instanceof Map<?, ?> kinds) || kinds.isEmpty()) {
            throw ApiException.validation(List.of(issue("kinds", "kinds 必须是非空的订阅对象")));
        }
        List<Map<String, Object>> issues = new ArrayList<>();
        Map<String, Boolean> updates = new LinkedHashMap<>();
        for (Map.Entry<?, ?> e : kinds.entrySet()) {
            String kind = String.valueOf(e.getKey());
            if (!KINDS.contains(kind)) {
                issues.add(issue("kinds." + kind, "未知的通知事件类型：" + kind));
                continue;
            }
            if (!(e.getValue() instanceof Boolean flag)) {
                issues.add(issue("kinds." + kind, "订阅开关必须是布尔值"));
                continue;
            }
            updates.put(kind, flag);
        }
        if (!issues.isEmpty()) throw ApiException.validation(issues);

        String now = Ids.nowIso();
        for (Map.Entry<String, Boolean> e : updates.entrySet()) {
            jdbc.update(
                    "INSERT INTO notification_subscriptions (user_id, project_id, kind, enabled, updated_at)"
                            + " VALUES (?, ?, ?, ?, ?)"
                            + " ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), updated_at = VALUES(updated_at)",
                    userId, projectId, e.getKey(), e.getValue() ? 1 : 0, now);
        }
        Map<String, Object> project = null;
        for (Map<String, Object> entry : projectSubscriptionEntries(userId)) {
            if (projectId.equals(entry.get("projectId"))) {
                project = entry;
                break;
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("kinds", kindCatalog());
        out.put("project", project);
        return out;
    }

    /**
     * Create a notification unless the recipient is no longer a project member (for project-scoped events),
     * has turned this event type off for the project, or an identical one (same user/kind/title/link)
     * exists inside the dedupe window (default 60s). A blank title suppresses the notification.
     */
    @Transactional
    public Map<String, Object> notify(NotifyInput input) {
        if (input == null) return null;
        String title = input.title == null ? "" : input.title.trim();
        if (title.isEmpty()) return null;

        String projectId = input.projectId == null || input.projectId.isEmpty() ? null : input.projectId;
        if (projectId != null) {
            // 权限与订阅都在写入前判定：不通过则不生成通知，业务操作本身不受影响。
            if (!isProjectMember(input.userId, projectId)) return null;
            if (!isSubscribed(input.userId, projectId, input.kind)) return null;
        }

        long windowMs = input.dedupeWindowMs != null ? input.dedupeWindowMs : 60_000L;
        if (windowMs > 0) {
            String cutoff = JS_ISO.format(Instant.ofEpochMilli(System.currentTimeMillis() - windowMs));
            List<Map<String, Object>> existing = jdbc.queryForList(
                    "SELECT id FROM notifications"
                            + " WHERE user_id = ? AND kind = ? AND title = ?"
                            + " AND COALESCE(link_to, '') = COALESCE(?, '')"
                            + " AND created_at >= ?"
                            + " ORDER BY created_at DESC LIMIT 1",
                    input.userId, input.kind, title, input.linkTo, cutoff);
            if (!existing.isEmpty()) {
                Map<String, Object> row = getNotificationRow(String.valueOf(existing.get(0).get("id")));
                return row == null ? null : toNotificationDto(row);
            }
        }

        String id = Ids.newId("ntf");
        String now = Ids.nowIso();
        jdbc.update(
                "INSERT INTO notifications (id, user_id, project_id, kind, title, detail, link_to, `read`, created_at, read_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)",
                id, input.userId, projectId, input.kind, title, input.detail, input.linkTo, now);

        Map<String, Object> row = getNotificationRow(id);
        if (row == null) return null;
        Map<String, Object> dto = toNotificationDto(row);
        // 仅在真正插入新行后发布；去重命中、空白标题、成员/订阅校验失败都在上方提前返回，不推送。
        publishChange(NotificationChangeEvent.created(input.userId, dto));
        return dto;
    }

    public List<Map<String, Object>> listNotifications(String userId, boolean unreadOnly, Integer limit) {
        return listNotifications(userId, unreadOnly, null, null, limit);
    }

    /** Current user's notifications: unread first, then newest; optionally filtered by kind and/or project. */
    public List<Map<String, Object>> listNotifications(String userId, boolean unreadOnly, String kind, String projectId,
                                                       Integer limit) {
        StringBuilder sql = new StringBuilder(NOTIFICATION_SELECT + " WHERE user_id = ?");
        List<Object> args = new ArrayList<>();
        args.add(userId);
        if (unreadOnly) sql.append(" AND `read` = 0");
        if (kind != null && !kind.isEmpty()) {
            sql.append(" AND kind = ?");
            args.add(kind);
        }
        if (projectId != null && !projectId.isEmpty()) {
            // 仅能筛选自己仍是成员的项目；非成员按空结果处理，避免泄露历史通知。
            if (!isProjectMember(userId, projectId)) return List.of();
            sql.append(" AND project_id = ?");
            args.add(projectId);
        }
        sql.append(" ORDER BY `read` ASC, created_at DESC, id DESC LIMIT ?");
        int safeLimit = Math.min(Math.max(limit == null ? 50 : limit, 1), 100);
        args.add(safeLimit);
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), args.toArray());
        return rows.stream().map(this::toNotificationDto).toList();
    }

    /**
     * 标为已读。仅当本次调用确实把未读行改为已读（影响行数 > 0）才发布实时事件；
     * 幂等重复调用、非本人/不存在通知均不推送，且不改变既有返回值/DTO。
     */
    @Transactional
    public Map<String, Object> markRead(String userId, String notificationId) {
        Map<String, Object> row = getNotificationRow(notificationId);
        if (row == null || !String.valueOf(row.get("user_id")).equals(userId)) {
            throw ApiException.notFound("通知不存在");
        }
        // 条件更新保证并发重复标已读只有一次真正发生状态迁移，事件不会重复。
        int changed = jdbc.update(
                "UPDATE notifications SET `read` = 1, read_at = ? WHERE id = ? AND `read` = 0",
                Ids.nowIso(), row.get("id"));
        Map<String, Object> updated = getNotificationRow(String.valueOf(row.get("id")));
        if (updated == null) throw new IllegalStateException("notification disappeared after update");
        Map<String, Object> dto = toNotificationDto(updated);
        if (changed > 0) publishChange(NotificationChangeEvent.read(userId, dto));
        return dto;
    }

    /** FR-11：已读可回退为未读（仅影响通知已读状态，不改变任何事项状态）。 */
    @Transactional
    public Map<String, Object> markUnread(String userId, String notificationId) {
        Map<String, Object> row = getNotificationRow(notificationId);
        if (row == null || !String.valueOf(row.get("user_id")).equals(userId)) {
            throw ApiException.notFound("通知不存在");
        }
        // 仅已读 -> 未读才算状态迁移；原本未读的幂等调用影响 0 行、不推送。
        int changed = jdbc.update(
                "UPDATE notifications SET `read` = 0, read_at = NULL WHERE id = ? AND `read` = 1",
                row.get("id"));
        Map<String, Object> updated = getNotificationRow(String.valueOf(row.get("id")));
        if (updated == null) throw new IllegalStateException("notification disappeared after update");
        Map<String, Object> dto = toNotificationDto(updated);
        if (changed > 0) publishChange(NotificationChangeEvent.unread(userId, dto));
        return dto;
    }

    /** 全部标已读；仅实际更新了行才广播 read-all 事件（updated 为受影响行数）。 */
    @Transactional
    public int markAllRead(String userId) {
        int updated = jdbc.update(
                "UPDATE notifications SET `read` = 1, read_at = ? WHERE user_id = ? AND `read` = 0",
                Ids.nowIso(), userId);
        if (updated > 0) publishChange(NotificationChangeEvent.readAll(userId, updated));
        return updated;
    }

    public int unreadCount(String userId) {
        Integer n = jdbc.queryForObject(
                "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND `read` = 0",
                Integer.class, userId);
        return n == null ? 0 : n;
    }

    // -----------------------------------------------------------------------
    // Semantic helpers reused by the item routes (assignment / review outcome)
    // -----------------------------------------------------------------------

    public Map<String, Object> notifyItemAssigned(AuthUser actor, Map<String, Object> itemDto, String previousOwnerId) {
        if (itemDto == null) return null;
        Map<String, Object> owner = Json.asMap(itemDto.get("owner"));
        Object rawOwnerId = owner.get("id");
        if (rawOwnerId == null) return null;
        String ownerId = String.valueOf(rawOwnerId);
        if (ownerId.isEmpty()) return null;
        if (ownerId.equals(actor.id)) return null;
        if (previousOwnerId != null && !previousOwnerId.isEmpty() && previousOwnerId.equals(ownerId)) return null;

        String title = "你被指派了事项 " + itemDto.get("code");
        String detail = actor.name + " 将「" + itemDto.get("title") + "」指派给你";
        return notify(new NotifyInput(ownerId, "assign", title)
                .detail(detail)
                .linkTo("/items/" + itemDto.get("id"))
                .projectId(itemDto.get("projectId") == null ? null : String.valueOf(itemDto.get("projectId"))));
    }

    public Map<String, Object> notifyReviewResult(AuthUser actor, Map<String, Object> itemDto,
                                                  String fromStatus, String toStatus, String reason) {
        if (itemDto == null) return null;
        if (!"review".equals(fromStatus)) return null;
        Map<String, Object> owner = Json.asMap(itemDto.get("owner"));
        Object rawOwnerId = owner.get("id");
        if (rawOwnerId == null) return null;
        String ownerId = String.valueOf(rawOwnerId);
        if (ownerId.isEmpty() || ownerId.equals(actor.id)) return null;

        String linkTo = "/items/" + itemDto.get("id");
        String projectId = itemDto.get("projectId") == null ? null : String.valueOf(itemDto.get("projectId"));
        if ("done".equals(toStatus)) {
            return notify(new NotifyInput(ownerId, "review", "验收通过：" + itemDto.get("code"))
                    .detail(actor.name + " 验收通过了「" + itemDto.get("title") + "」")
                    .linkTo(linkTo)
                    .projectId(projectId));
        }
        if ("doing".equals(toStatus)) {
            String trimmed = reason == null ? "" : reason.trim();
            String detail = trimmed.isEmpty()
                    ? actor.name + " 驳回了「" + itemDto.get("title") + "」，请修改后重新提交"
                    : actor.name + " 驳回了「" + itemDto.get("title") + "」：" + trimmed;
            return notify(new NotifyInput(ownerId, "review", "验收驳回：" + itemDto.get("code"))
                    .detail(detail)
                    .linkTo(linkTo)
                    .projectId(projectId));
        }
        return null;
    }

    /**
     * FR-11 阻塞事件：登记阻塞 / 解除阻塞时通知事项负责人；操作者本人不通知自己。
     * 通知失败或负责人已退订 blocked 不影响阻塞操作本身。
     */
    public Map<String, Object> notifyItemBlocked(AuthUser actor, Map<String, Object> itemDto,
                                                 boolean nowBlocked, String reason) {
        if (itemDto == null) return null;
        Map<String, Object> owner = Json.asMap(itemDto.get("owner"));
        Object rawOwnerId = owner.get("id");
        if (rawOwnerId == null) return null;
        String ownerId = String.valueOf(rawOwnerId);
        if (ownerId.isEmpty() || ownerId.equals(actor.id)) return null;

        String code = String.valueOf(itemDto.get("code"));
        String title = String.valueOf(itemDto.get("title"));
        String linkTo = "/items/" + itemDto.get("id");
        String projectId = itemDto.get("projectId") == null ? null : String.valueOf(itemDto.get("projectId"));
        if (nowBlocked) {
            String trimmed = reason == null ? "" : reason.trim();
            String detail = actor.name + " 将「" + title + "」登记为阻塞"
                    + (trimmed.isEmpty() ? "" : "：" + trimmed);
            return notify(new NotifyInput(ownerId, "blocked", "事项被阻塞：" + code)
                    .detail(detail).linkTo(linkTo).projectId(projectId));
        }
        return notify(new NotifyInput(ownerId, "blocked", "阻塞已解除：" + code)
                .detail(actor.name + " 解除了「" + title + "」的阻塞")
                .linkTo(linkTo).projectId(projectId));
    }

    /**
     * FR-08 生命周期事件：取消/重开事项时，以 change 类型通知负责人、验收人及受影响下游的负责人。
     * 操作者本人不通知；各接收人仍受项目成员与 change 订阅开关约束，单个失败不影响其它接收人。
     */
    public void notifyItemLifecycle(AuthUser actor, Map<String, Object> itemDto, boolean cancelled,
                                    String reason, List<Map<String, Object>> affectedDownstream) {
        if (itemDto == null) return;
        Set<String> recipients = new LinkedHashSet<>();
        for (String field : List.of("owner", "reviewer")) {
            Map<String, Object> user = Json.asMap(itemDto.get(field));
            Object id = user == null ? null : user.get("id");
            if (id != null && !String.valueOf(id).isEmpty()) recipients.add(String.valueOf(id));
        }
        if (affectedDownstream != null) {
            for (Map<String, Object> d : affectedDownstream) {
                Object id = d == null ? null : d.get("ownerId");
                if (id != null && !String.valueOf(id).isEmpty()) recipients.add(String.valueOf(id));
            }
        }
        recipients.remove(actor == null ? null : actor.id);
        String code = String.valueOf(itemDto.get("code"));
        String title = String.valueOf(itemDto.get("title"));
        String linkTo = "/items/" + itemDto.get("id");
        String projectId = itemDto.get("projectId") == null ? null : String.valueOf(itemDto.get("projectId"));
        int downstreamCount = affectedDownstream == null ? 0 : affectedDownstream.size();
        String trimmedReason = reason == null ? "" : reason.trim();
        for (String userId : recipients) {
            NotifyInput input;
            if (cancelled) {
                String detail = actor.name + " 取消了「" + title + "」：" + trimmedReason
                        + (downstreamCount > 0 ? "。受影响的下游事项 " + downstreamCount + " 项已按处置方案处理。" : "");
                input = new NotifyInput(userId, "change", "事项已取消：" + code).detail(detail);
            } else {
                String detail = actor.name + " 重开了「" + title + "」：" + trimmedReason
                        + "。事项回到待开始，需重新满足前置条件"
                        + (downstreamCount > 0 ? "；受影响下游 " + downstreamCount + " 项。" : "。");
                input = new NotifyInput(userId, "change", "事项已重开：" + code).detail(detail);
            }
            input.linkTo(linkTo).projectId(projectId);
            notify(input);
        }
    }
}
