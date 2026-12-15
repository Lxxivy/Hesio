/**
 * 项目 / 阶段 / 成员 API。
 * 列表：GET /api/projects → { items }；阶段、成员同理（contract §1 简单集合）。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listProjects(query = {}, options = {}) {
  return http.get(endpoints.projects.list(), query, options)
}

export function getProject(projectId, options = {}) {
  return http.get(endpoints.projects.detail(projectId), undefined, options)
}

export function createProject(payload) {
  return http.post(endpoints.projects.create(), payload)
}

export function updateProject(projectId, payload) {
  return http.patch(endpoints.projects.update(projectId), payload)
}

export function listStages(projectId) {
  return http.get(endpoints.projects.stages(projectId))
}

export function listMembers(projectId) {
  return http.get(endpoints.projects.members(projectId))
}

/**
 * 项目作用域事项列表（契约 §3 的实现路径）：
 * GET /api/projects/:id/items → { total, items, page, pageSize }。
 * 与全局 listItems({ projectId }) 等价，视图二选一即可。
 */
export function listProjectItems(projectId, query = {}) {
  return http.get(endpoints.projects.items(projectId), query)
}

/** GET /api/projects/:id/audit-logs（owner）→ 分页。 */
export function listProjectAuditLogs(projectId, query = {}) {
  return http.get(endpoints.projects.auditLogs(projectId), query)
}

/** GET /api/projects/:id/delegations（若服务端实现，返回 { items }）。 */
export function listProjectDelegations(projectId) {
  return http.get(endpoints.projects.delegations(projectId))
}
