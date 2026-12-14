/**
 * AI 协作成员（FR-13）委派/承接 API。
 *
 * 委派入口在事项侧：POST /api/items/:id/delegate { agentId, note }（见 items.js）。
 * 承接/完成/退回：POST /api/agent-delegations/:id/(accept|complete|return)。
 */
import { http } from './request'
import { endpoints } from './endpoints'

/** GET /api/agents?project= → { items: UserPublic[] }（type=agent 的项目成员） */
export function listAgents(query = {}) {
  return http.get(endpoints.delegations.agents(), query)
}

export function acceptDelegation(delegationId, payload = {}) {
  return http.post(endpoints.delegations.accept(delegationId), payload)
}

export function completeDelegation(delegationId, payload = {}) {
  return http.post(endpoints.delegations.complete(delegationId), payload)
}

/** @param {{ reason?: string }} payload 退回建议填写原因 */
export function returnDelegation(delegationId, payload = {}) {
  return http.post(endpoints.delegations.return(delegationId), payload)
}
