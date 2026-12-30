/**
 * 讨论 API（全局 /api/discussions）。
 * 列表/详情/发消息/转事项；转事项成功返回 { item, discussion }。
 */
import { http } from './request'
import { endpoints } from './endpoints'
import { API_BASE } from './mode'

/**
 * 讨论实时流（SSE）的完整 URL，规则与 http 请求一致。
 * 凭据只通过 HttpOnly Cookie（EventSource withCredentials）携带，不放进 URL。
 */
export function buildDiscussionEventsUrl() {
  const path = endpoints.discussions.events()
  if (/^https?:\/\//i.test(path)) return path
  const base = String(API_BASE || '').replace(/\/+$/, '')
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalized}`
}

export function listDiscussions(query = {}, options = {}) {
  return http.get(endpoints.discussions.list(), query, options)
}

/** POST /api/discussions { projectId, title, body? }（t3 额外提供） */
export function createDiscussion(payload) {
  return http.post(endpoints.discussions.create(), payload)
}

export function getDiscussion(discussionId) {
  return http.get(endpoints.discussions.detail(discussionId))
}

/** POST /api/discussions/:id/messages { body } */
export function sendMessage(discussionId, payload) {
  return http.post(endpoints.discussions.messages(discussionId), payload)
}

/**
 * POST /api/discussions/:id/convert
 * { title, type?, owner?, stage?, acceptance?: string[] }
 * 兼容服务端直接返回 ItemDto 的情况，统一归一为 { item, discussion }。
 */
export async function convertDiscussion(discussionId, payload) {
  const data = await http.post(endpoints.discussions.convert(discussionId), payload)
  if (data && data.item) return data
  return { item: data, discussion: null }
}
