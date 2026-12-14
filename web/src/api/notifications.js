/**
 * 通知 API（全局 /api/notifications，仅当前用户）。
 * 列表返回 { total, items, page, pageSize }（队长 2025-11 裁决统一分页形状）。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listNotifications(query = {}) {
  return http.get(endpoints.notifications.list(), query)
}

/** POST /api/notifications/:id/read → { id, read, readAt } */
export function markNotificationRead(notificationId) {
  return http.post(endpoints.notifications.read(notificationId))
}

/** POST /api/notifications/read-all → { updated } */
export function markAllNotificationsRead() {
  return http.post(endpoints.notifications.readAll())
}
