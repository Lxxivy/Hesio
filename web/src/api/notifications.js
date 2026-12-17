/**
 * 通知 API（全局 /api/notifications，仅当前用户）。
 * 列表返回 { items, unread }，支持 unread=1、kind、projectId 过滤；
 * 每条含 { id, userId, projectId, kind, title, detail, linkTo, read, createdAt, readAt }。
 */
import { API_BASE } from './mode'
import { http } from './request'
import { endpoints } from './endpoints'

/**
 * 构造通知实时流（SSE）的完整 URL。
 * 与 request.js 的 buildUrl 口径一致：endpoints 为绝对 URL 时原样返回；
 * 否则按 API_BASE（默认 /api，可为相对路径或 http(s) 绝对地址）拼接。
 * 凭据只通过同源 HttpOnly Cookie（EventSource withCredentials）携带，不放进 URL。
 */
export function buildNotificationEventsUrl() {
  const path = endpoints.notifications.events()
  if (/^https?:\/\//i.test(path)) return path
  const base = String(API_BASE || '').replace(/\/+$/, '')
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalized}`
}

export function listNotifications(query = {}, options = {}) {
  return http.get(endpoints.notifications.list(), query, options)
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
