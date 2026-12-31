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

/**
 * 归档前置检查（仅 owner）：返回未完成事项、待处理交付物、可选跟进人与最近一次结项处置记录。
 */
export function getArchiveCheck(projectId) {
  return http.get(endpoints.projects.archiveCheck(projectId))
}

export function listStages(projectId) {
  return http.get(endpoints.projects.stages(projectId))
}

export function listMembers(projectId) {
  return http.get(endpoints.projects.members(projectId))
}

/** FR-01 邀请成员：owner 检索尚未加入项目的人类账号（姓名 / 用户名 / 邮箱子串）。 */
export function searchMemberCandidates(projectId, q, limit = 8) {
  return http.get(endpoints.projects.memberCandidates(projectId), { q, limit })
}

/** FR-01 邀请成员：owner 添加项目成员，payload = { userId, role: 'member' | 'viewer' } → { items }。 */
export function addProjectMember(projectId, payload) {
  return http.post(endpoints.projects.members(projectId), payload)
}

/** FR-01 角色配置：owner 调整成员角色；role=owner 表示转让负责人 → { items }。 */
export function updateProjectMemberRole(projectId, userId, role) {
  return http.patch(`${endpoints.projects.members(projectId)}/${encodeURIComponent(userId)}`, { role })
}

/** FR-01 访问权限撤销：owner 移除成员（负责人需先转让）→ { items }。 */
export function removeProjectMember(projectId, userId) {
  return http.delete(`${endpoints.projects.members(projectId)}/${encodeURIComponent(userId)}`)
}

/**
 * 项目作用域事项列表（契约 §3 的实现路径）：
 * GET /api/projects/:id/items → { total, items, page, pageSize }。
 * 与全局 listItems({ projectId }) 等价，视图二选一即可。
 */
export function listProjectItems(projectId, query = {}, options = {}) {
  return http.get(endpoints.projects.items(projectId), query, options)
}

/** GET /api/projects/:id/audit-logs（owner）→ 分页。 */
export function listProjectAuditLogs(projectId, query = {}) {
  return http.get(endpoints.projects.auditLogs(projectId), query)
}

/** GET /api/projects/:id/delegations（若服务端实现，返回 { items }）。 */
export function listProjectDelegations(projectId) {
  return http.get(endpoints.projects.delegations(projectId))
}
