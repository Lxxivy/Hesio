/**
 * AI 任务提取 API。
 *
 * - 设置 / 测试 / 发起分析：仅项目负责人（owner），服务端也会校验。
 * - 待审核建议：GET proposals 返回 { items, counts, pendingCount }；审批仅负责人。
 * - 官方额度：/ai/wallet 按当前登录用户计（跨项目共享）。
 */
import { http, request } from './request'
import { endpoints } from './endpoints'

export function getAiSettings(projectId, options = {}) {
  return http.get(endpoints.ai.settings(projectId), undefined, options)
}

export function saveAiSettings(projectId, payload, options = {}) {
  return request(endpoints.ai.settings(projectId), { method: 'PUT', body: payload, ...options })
}

export function testAiProvider(projectId, payload = {}, options = {}) {
  return http.post(endpoints.ai.test(projectId), payload, options)
}

export function extractDiscussion(projectId, discussionId, options = {}) {
  return http.post(endpoints.ai.extract(projectId), { discussionId }, options)
}

export function listAiProposals(projectId, query = {}, options = {}) {
  return http.get(endpoints.ai.proposals(projectId), query, options)
}

export function listAiRuns(projectId, query = {}, options = {}) {
  return http.get(endpoints.ai.runs(projectId), query, options)
}

export function approveProposal(proposalId, payload = {}, options = {}) {
  return http.post(endpoints.ai.approve(proposalId), payload, options)
}

export function rejectProposal(proposalId, payload = {}, options = {}) {
  return http.post(endpoints.ai.reject(proposalId), payload, options)
}

export function getAiWallet(options = {}) {
  return http.get(endpoints.ai.wallet(), undefined, options)
}

export function subscribeAiPro(plan = 'pro', options = {}) {
  return http.post(endpoints.ai.subscribe(), { plan }, options)
}
