/**
 * FR-13 / UC-09 智能体部门承接与委派 API。
 *
 * - 部门配置：GET/POST /api/projects/:pid/departments，PATCH/DELETE .../:departmentId
 * - 承接记录：GET /api/projects/:pid/department-undertakings
 *              POST /api/items/:itemId/department-undertaking { departmentId, note }
 * - 子事项指派：POST /api/department-undertakings/:id/assignments { childItemId, assigneeId, note }
 * - 撤回指派：POST /api/department-assignments/:id/revoke { reason }
 * 部门读写对所有项目成员可见；配置与承接仅 owner，指派由 owner/member 代办。
 */
import { http } from './request'
import { endpoints } from './endpoints'

const d = endpoints.departments

export function listDepartments(projectId) {
  return http.get(d.list(projectId))
}

export function createDepartment(projectId, payload = {}) {
  return http.post(d.create(projectId), payload)
}

export function updateDepartment(projectId, departmentId, payload = {}) {
  return http.patch(d.update(projectId, departmentId), payload)
}

export function removeDepartment(projectId, departmentId) {
  return http.delete(d.remove(projectId, departmentId))
}

export function listDepartmentUndertakings(projectId) {
  return http.get(d.undertakings(projectId))
}

export function createDepartmentUndertaking(itemId, payload = {}) {
  return http.post(d.undertake(itemId), payload)
}

export function assignDepartmentChild(undertakingId, payload = {}) {
  return http.post(d.assign(undertakingId), payload)
}

export function revokeDepartmentAssignment(assignmentId, payload = {}) {
  return http.post(d.revoke(assignmentId), payload)
}
