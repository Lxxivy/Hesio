package com.hesio.api.notifications;

import com.hesio.common.ApiException;
import com.hesio.common.AuthUser;
import com.hesio.common.Ids;
import com.hesio.common.Json;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The single write path for notifications (port of modules/notifications/service.ts).
 * Other modules call {@link #notify(NotifyInput)} / {@link #notifyItemAssigned} /
 * {@link #notifyReviewResult} so dedupe and DTO shape stay consistent.
 */
@Service
public class NotificationsService {
    /** `read` is a MySQL reserved word and must stay backticked. */
    private static final String NOTIFICATION_SELECT =
            "SELECT id, user_id, kind, title, detail, link_to, `read`, created_at, read_at FROM notifications";

    private static final DateTimeFormatter JS_ISO =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final JdbcTemplate jdbc;

    public NotificationsService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Cross-module notification payload (mirrors the legacy NotifyInput object). */
    public static class NotifyInput {
        public String userId;
        public String kind;
        public String title;
        public String detail;
        public String linkTo;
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

    /**
     * Create a notification unless an identical one (same user/kind/title/link) exists
     * inside the dedupe window (default 60s). A blank title suppresses the notification.
     */
    @Transactional
    public Map<String, Object> notify(NotifyInput input) {
        if (input == null) return null;
        String title = input.title == null ? "" : input.title.trim();
        if (title.isEmpty()) return null;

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
                "INSERT INTO notifications (id, user_id, kind, title, detail, link_to, `read`, created_at, read_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)",
                id, input.userId, input.kind, title, input.detail, input.linkTo, now);

        Map<String, Object> row = getNotificationRow(id);
        return row == null ? null : toNotificationDto(row);
    }

    /** Current user's notifications: unread first, then newest. */
    public List<Map<String, Object>> listNotifications(String userId, boolean unreadOnly, Integer limit) {
        StringBuilder sql = new StringBuilder(NOTIFICATION_SELECT + " WHERE user_id = ?");
        if (unreadOnly) sql.append(" AND `read` = 0");
        sql.append(" ORDER BY `read` ASC, created_at DESC, id DESC LIMIT ?");
        int safeLimit = Math.min(Math.max(limit == null ? 50 : limit, 1), 100);
        List<Map<String, Object>> rows = jdbc.queryForList(sql.toString(), userId, safeLimit);
        return rows.stream().map(this::toNotificationDto).toList();
    }

    public Map<String, Object> markRead(String userId, String notificationId) {
        Map<String, Object> row = getNotificationRow(notificationId);
        if (row == null || !String.valueOf(row.get("user_id")).equals(userId)) {
            throw ApiException.notFound("通知不存在");
        }
        if (!Json.bool(row.get("read"))) {
            jdbc.update("UPDATE notifications SET `read` = 1, read_at = ? WHERE id = ?", Ids.nowIso(), row.get("id"));
        }
        Map<String, Object> updated = getNotificationRow(String.valueOf(row.get("id")));
        if (updated == null) throw new IllegalStateException("notification disappeared after update");
        return toNotificationDto(updated);
    }

    public int markAllRead(String userId) {
        return jdbc.update(
                "UPDATE notifications SET `read` = 1, read_at = ? WHERE user_id = ? AND `read` = 0",
                Ids.nowIso(), userId);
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
                .linkTo("/items/" + itemDto.get("id")));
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
        if ("done".equals(toStatus)) {
            return notify(new NotifyInput(ownerId, "review", "验收通过：" + itemDto.get("code"))
                    .detail(actor.name + " 验收通过了「" + itemDto.get("title") + "」")
                    .linkTo(linkTo));
        }
        if ("doing".equals(toStatus)) {
            String trimmed = reason == null ? "" : reason.trim();
            String detail = trimmed.isEmpty()
                    ? actor.name + " 驳回了「" + itemDto.get("title") + "」，请修改后重新提交"
                    : actor.name + " 驳回了「" + itemDto.get("title") + "」：" + trimmed;
            return notify(new NotifyInput(ownerId, "review", "验收驳回：" + itemDto.get("code"))
                    .detail(detail)
                    .linkTo(linkTo));
        }
        return null;
    }
}
