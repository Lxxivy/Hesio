package com.hesio.api.notifications;

import java.util.Map;

/**
 * 通知变更领域事件：仅在通知真正写入或已读状态真正变化后由 {@link NotificationsService} 发布。
 * 监听器在所在事务提交后（无事务时立即）将其交给实时通道；回滚的事务不会产生推送。
 *
 * @param userId       收件用户 id（服务端按当前登录用户/通知归属确定，不能由客户端传入）
 * @param action       created / read / unread / read-all
 * @param notification 受影响通知的最新 DTO；read-all 时为 null
 * @param updated      read-all 实际更新的行数；其余动作时为 null
 */
public record NotificationChangeEvent(String userId, String action, Map<String, Object> notification, Integer updated) {
    public static final String CREATED = "created";
    public static final String READ = "read";
    public static final String UNREAD = "unread";
    public static final String READ_ALL = "read-all";

    public static NotificationChangeEvent created(String userId, Map<String, Object> notification) {
        return new NotificationChangeEvent(userId, CREATED, notification, null);
    }

    public static NotificationChangeEvent read(String userId, Map<String, Object> notification) {
        return new NotificationChangeEvent(userId, READ, notification, null);
    }

    public static NotificationChangeEvent unread(String userId, Map<String, Object> notification) {
        return new NotificationChangeEvent(userId, UNREAD, notification, null);
    }

    public static NotificationChangeEvent readAll(String userId, int updated) {
        return new NotificationChangeEvent(userId, READ_ALL, null, updated);
    }
}
