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

/**
 * FR-10 贡献证据全流程。
 * - createContribution({ projectId, memberId?, title, summary?, kinds, itemIds?, evidence? }) → 201 DTO
 * - generateContributions({ projectId, memberId? }) → { items, skipped }
 * - supplementContribution(id, { note, evidence? }) → DTO（重新待确认）
 * - correctContribution(id, { note, title?, summary?, kinds?, itemIds?, evidence? }) → DTO
 * - resolveContribution(id, { outcome: 'confirmed' | 'pending', note }) → DTO（负责人处理异议）
 */
export function createContribution(payload) {
  return http.post(endpoints.contributions.create(), payload)
}

export function generateContributions(payload) {
  return http.post(endpoints.contributions.generate(), payload)
}

export function supplementContribution(contributionId, payload) {
  return http.post(endpoints.contributions.supplement(contributionId), payload)
}

export function correctContribution(contributionId, payload) {
  return http.post(endpoints.contributions.correct(contributionId), payload)
}

export function resolveContribution(contributionId, payload) {
  return http.post(endpoints.contributions.resolve(contributionId), payload)
}
