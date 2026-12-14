/**
 * 审计日志 API（只读）。
 * GET /api/audit?projectId=&actor=&action=&from=&to=&page=&pageSize=
 * → { total, items, page, pageSize }
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listAuditLogs(query = {}) {
  return http.get(endpoints.audit(), query)
}
