/**
 * 全局搜索 API。
 * GET /api/search?q=&limit= → { q, matters, discussions, changes, people, hiddenCount, total }
 * viewer 无权内容不以内容返回，只体现在 hiddenCount。
 */
import { http } from './request'
import { endpoints } from './endpoints'

/**
 * @param {string|{ q?: string, limit?: number }} query
 */
export function search(query) {
  const params = typeof query === 'string' ? { q: query } : { ...(query || {}) }
  return http.get(endpoints.search(), params)
}
