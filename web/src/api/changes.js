/**
 * 变更申请 API（全局 /api/changes）。
 * 批准 / 退回 / 拒绝均返回最新 ChangeRequestDto；退回、拒绝必须带 reason。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listChanges(query = {}) {
  return http.get(endpoints.changes.list(), query)
}

export function getChange(changeId) {
  return http.get(endpoints.changes.detail(changeId))
}

/**
 * POST /api/changes
 * t3 使用 items[{itemId,stageId?,dueDate?,startDay?,endDay?}]；
 * 兼容旧字段 affectedItems 的调用方。
 */
export function createChange(payload) {
  const body = { ...(payload || {}) }
  if (!body.items && body.affectedItems) body.items = body.affectedItems
  return http.post(endpoints.changes.create(), body)
}

export function approveChange(changeId, payload = {}) {
  return http.post(endpoints.changes.approve(changeId), payload)
}

/** @param {{ reason: string }} payload 退回必须填写理由 */
export function reviseChange(changeId, payload) {
  return http.post(endpoints.changes.revise(changeId), payload)
}

/** @param {{ reason: string }} payload 拒绝必须填写理由 */
export function rejectChange(changeId, payload) {
  return http.post(endpoints.changes.reject(changeId), payload)
}
