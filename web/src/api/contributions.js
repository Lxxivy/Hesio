/**
 * 贡献确认 API（全局 /api/contributions，owner 确认/异议）。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listContributions(query = {}) {
  return http.get(endpoints.contributions.list(), query)
}

export function confirmContribution(contributionId, payload = {}) {
  return http.post(endpoints.contributions.confirm(contributionId), payload)
}

/**
 * POST /api/contributions/:id/dispute
 * t3 契约使用 { note } 且必填；兼容视图层传 { reason } 的写法。
 * @param {{ note?: string, reason?: string }} payload
 */
export function disputeContribution(contributionId, payload = {}) {
  const body = { ...payload }
  if (body.note === undefined && body.reason !== undefined) body.note = body.reason
  return http.post(endpoints.contributions.dispute(contributionId), body)
}
