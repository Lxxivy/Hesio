/**
 * 通知 API（全局 /api/notifications，仅当前用户）。
 * 列表返回 { items, unread }，支持 unread=1、kind、projectId 过滤；
 * 每条含 { id, userId, projectId, kind, title, detail, linkTo, read, createdAt, readAt }。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listNotifications(query = {}) {
  return http.get(endpoints.notifications.list(), query)
}

/** POST /api/notifications/:id/read → 更新后的通知 DTO（重复调用幂等） */
export function markNotificationRead(notificationId) {
  return http.post(endpoints.notifications.read(notificationId))
}

/** POST /api/notifications/:id/unread → 标回未读后的通知 DTO（不影响事项） */
export function markNotificationUnread(notificationId) {
  return http.post(endpoints.notifications.unread(notificationId))
}

/** POST /api/notifications/read-all → { updated } */
export function markAllNotificationsRead() {
  return http.post(endpoints.notifications.readAll())
}

/** GET /api/notifications/subscriptions → { kinds:[{key,label,description}], projects:[{projectId,name,status,role,kinds,pausedKinds,updatedAt}] } */
export function getNotificationSubscriptions() {
  return http.get(endpoints.notifications.subscriptions())
}

/** PUT /api/notifications/subscriptions/:projectId，body { kinds: { assign, review, mention, change, system, blocked } } → { ok, kinds, project } */
export function saveNotificationSubscriptions(projectId, kinds) {
  return http.put(endpoints.notifications.saveSubscriptions(projectId), { kinds })
}
