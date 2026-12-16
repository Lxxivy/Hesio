/**
 * 事项 API（全局 /api/items 为权威路径）。
 *
 * 列表：GET /api/items?projectId=&status=&type=&ownerId=&stageId=&blocked=&q=&page=&pageSize=
 *       → { total, items, page, pageSize }
 * 详情：GET /api/items/:id → ItemDto
 * 写操作全部走 PATCH/POST，成功后返回最新 ItemDto（以服务端实现为准）。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listItems(query = {}) {
  return http.get(endpoints.items.list(), query)
}

export function getItem(itemId) {
  return http.get(endpoints.items.detail(itemId))
}

export function createItem(payload) {
  return http.post(endpoints.items.create(), payload)
}

/** PATCH /api/items/:id：更新字段或推进状态（status/reason）。 */
export function updateItem(itemId, payload) {
  return http.patch(endpoints.items.update(itemId), payload)
}

/** POST /api/items/:id/cancel { reason, downstreamAction?: 'detach'|'retain' } */
export function cancelItem(itemId, payload) {
  return http.post(endpoints.items.cancel(itemId), payload)
}

/** POST /api/items/:id/reopen { reason }（仅已完成 → 待开始） */
export function reopenItem(itemId, payload) {
  return http.post(endpoints.items.reopen(itemId), payload)
}

/** POST /api/items/:id/block { reason, waitingOn? } */
export function blockItem(itemId, payload) {
  return http.post(endpoints.items.block(itemId), payload)
}

/** DELETE /api/items/:id/block */
export function unblockItem(itemId) {
  return http.delete(endpoints.items.block(itemId))
}

/** PATCH /api/items/:id/acceptance { acceptance: [{ id, done }] } */
export function updateAcceptance(itemId, payload) {
  return http.patch(endpoints.items.acceptance(itemId), payload)
}

/** POST /api/items/:id/deliverables { version, name, size, notes, status? } */
export function addDeliverable(itemId, payload) {
  return http.post(endpoints.items.deliverables(itemId), payload)
}

/** POST /api/items/:id/dependencies { dependsOnItemId } */
export function addDependency(itemId, payload) {
  return http.post(endpoints.items.dependencies(itemId), payload)
}

/** DELETE /api/items/:id/dependencies { dependsOnItemId } */
export function removeDependency(itemId, payload) {
  return http.delete(endpoints.items.dependencies(itemId), payload)
}

/** GET /api/items/:id/downstream → { items: ItemRef[] } */
export function listDownstream(itemId) {
  return http.get(endpoints.items.downstream(itemId))
}

/**
 * GET /api/items/:id/impact → 全量影响分析（FR-07）
 * 返回阻塞传导（waitingFor / waitingBy）、风险热点、关键路径与排期冲突，只读。
 */
export function getImpact(itemId) {
  return http.get(endpoints.items.impact(itemId))
}

/** POST /api/items/:id/delegate { agentId, note? }（FR-13） */
export function delegateItem(itemId, payload) {
  return http.post(endpoints.items.delegate(itemId), payload)
}
