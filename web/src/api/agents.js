/**
 * AI 协作成员（FR-13）：成员配置、委派、承接/完成/退回 API。
 *
 * 成员配置（仅项目 owner 可写）：
 *   GET    /api/agents/catalog                         工具/访问权限目录
 *   GET    /api/projects/:id/agents                    项目 AI 成员（含职责/能力/工具/权限/委派统计）
 *   POST   /api/projects/:id/agents                    新增 AI 成员
 *   PATCH  /api/projects/:id/agents/:userId            编辑配置
 *   DELETE /api/projects/:id/agents/:userId            移除成员（有进行中的委派时 409）
 * 委派入口在事项侧：POST /api/items/:id/delegate { agentId, note }（见 items.js）。
 * 承接/完成/退回：POST /api/agent-delegations/:id/(accept|complete|return)；return 可带 { reason }。
 */
import { http } from './request'
import { endpoints } from './endpoints'

/** GET /api/agents?project= → { items: UserPublic[] }（type=agent 的项目成员） */
export function listAgents(query = {}, options = {}) {
  return http.get(endpoints.delegations.agents(), query, options)
}

/** GET /api/agents/catalog → { tools: [{id,name,description}], accessScopes: [{id,name,description}] } */
export function getAgentCatalog(options = {}) {
  return http.get(endpoints.delegations.agentCatalog(), undefined, options)
}

/** GET /api/projects/:projectId/agents → { items: AgentProfile[] } */
export function listProjectAgents(projectId, options = {}) {
  return http.get(endpoints.delegations.projectAgents(projectId), undefined, options)
}

/** POST /api/projects/:projectId/agents → AgentProfile（201） */
export function createProjectAgent(projectId, payload = {}, options = {}) {
  return http.post(endpoints.delegations.projectAgents(projectId), payload, options)
}

/** PATCH /api/projects/:projectId/agents/:userId → AgentProfile */
export function updateProjectAgent(projectId, userId, payload = {}, options = {}) {
  return http.patch(endpoints.delegations.projectAgent(projectId, userId), payload, options)
}

/** DELETE /api/projects/:projectId/agents/:userId → { ok, id } */
export function removeProjectAgent(projectId, userId, options = {}) {
  return http.delete(endpoints.delegations.projectAgent(projectId, userId), undefined, options)
}

/** GET /api/projects/:projectId/delegations?itemId= → { items: Delegation[] } */
export function listProjectDelegations(projectId, query = {}, options = {}) {
  return http.get(endpoints.delegations.list(projectId), query, options)
}

export function acceptDelegation(delegationId, payload = {}, options = {}) {
  return http.post(endpoints.delegations.accept(delegationId), payload, options)
}

export function completeDelegation(delegationId, payload = {}, options = {}) {
  return http.post(endpoints.delegations.complete(delegationId), payload, options)
}

/** @param {{ reason?: string }} payload 退回建议填写原因 */
export function returnDelegation(delegationId, payload = {}, options = {}) {
  return http.post(endpoints.delegations.return(delegationId), payload, options)
}
