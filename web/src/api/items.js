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
import { API_BASE } from './mode'
import { ApiError, defaultErrorCode, defaultErrorMessage } from './errors'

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

/** PATCH /api/items/batch：{ itemIds, changes: { ownerId?, reviewerId?, stageId?, dueDate? } }，整批原子提交。 */
export function batchUpdateItems(payload) {
  return http.patch(endpoints.items.batchUpdate(), payload)
}

/** POST /api/items/:id/cancel { reason, downstreamAction?: 'detach'|'retain' } */
export function cancelItem(itemId, payload) {
  return http.post(endpoints.items.cancel(itemId), payload)
}

/** POST /api/items/:id/reopen { reason }（仅已完成 → 待开始） */
export function reopenItem(itemId, payload) {
  return http.post(endpoints.items.reopen(itemId), payload)
}

/** POST /api/items/:id/block { reason, waitingOn?, releaseCondition? } */
export function blockItem(itemId, payload) {
  return http.post(endpoints.items.block(itemId), payload)
}

/** POST /api/items/:id/unblock { evidence }：填写解除依据并解除阻塞。 */
export function unblockItem(itemId, payload) {
  return http.post(endpoints.items.unblock(itemId), payload)
}

/**
 * 勾选/取消一条验收条件（保留旧契约）。
 * PATCH /api/items/:id/acceptance { acceptanceId | id, done: boolean }
 */
export function updateAcceptance(itemId, payload) {
  return http.patch(endpoints.items.acceptance(itemId), payload)
}

/**
 * 整组保存验收条件（新增/改文/删除/排序一次原子提交）。
 * PUT /api/items/:id/acceptance { acceptance: [{ id?, text }, ...] }
 * 带 id 的行保留已满足状态，省略 id 的行新建；未出现在数组中的旧行会被删除。
 */
export function replaceAcceptance(itemId, acceptance) {
  return http.put(endpoints.items.acceptance(itemId), { acceptance })
}

/** POST /api/items/:id/deliverables { version, name, size, notes, status? } */
export function addDeliverable(itemId, payload) {
  return http.post(endpoints.items.deliverables(itemId), payload)
}

/** FR-17：multipart 上传真实成果附件（file + name? + notes?），版本由服务端生成。 */
export function uploadDeliverable(itemId, formData) {
  return http.post(endpoints.items.deliverablesUpload(itemId), formData)
}

function attachmentFileName(header) {
  if (!header) return ''
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim().replace(/^"|"$/g, ''))
    } catch (error) {
      // 回退到普通 filename 参数
    }
  }
  return header.match(/filename="?([^";]+)"?/i)?.[1] || ''
}

/**
 * FR-17：独立鉴权下载成果附件。返回 { blob, fileName }；失败抛出与 http 相同形状的 ApiError。
 * 不复用 http.get，因为附件是二进制且需要读取 Content-Disposition。
 */
export async function downloadDeliverable(deliverableId) {
  let response
  try {
    response = await fetch(`${API_BASE}${endpoints.items.deliverableFile(deliverableId)}`, {
      credentials: 'include',
      headers: { Accept: '*/*' },
    })
  } catch (error) {
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: '无法连接服务器，请检查网络或服务是否已启动',
    })
  }
  if (!response.ok) {
    let payload = null
    try {
      payload = await response.json()
    } catch (error) {
      payload = null
    }
    const errorBody = payload && typeof payload === 'object' ? payload.error : null
    throw new ApiError({
      status: response.status,
      code: (errorBody && errorBody.code) || defaultErrorCode(response.status),
      message: (errorBody && errorBody.message) || defaultErrorMessage(response.status),
      details: (errorBody && errorBody.details) || null,
    })
  }
  const blob = await response.blob()
  return { blob, fileName: attachmentFileName(response.headers.get('content-disposition')) }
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
