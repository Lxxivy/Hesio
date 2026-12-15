/**
 * FR-05 项目资料库 API。
 *
 *   GET    /api/projects/:projectId/resources?q=&kind=   → { projectId, role, archived, canEdit, resources, counts }
 *   POST   /api/projects/:projectId/resources            → 201 资料详情
 *   GET    /api/resources/:resourceId                    → 详情 + linkedItems + relatedResources
 *   PATCH  /api/resources/:resourceId                    → 更新 title/summary/content/source/kind
 *   DELETE /api/resources/:resourceId                    → { ok, id, title, removedLinks }
 *   POST   /api/resources/:resourceId/links              → 201 资料↔事项 / 资料↔资料 引用
 *   DELETE /api/resource-links/:linkId                   → 解除引用
 *   GET    /api/items/:itemId/resources                  → 事项所引用的资料
 *
 * 资料是可长期复用的项目知识；引用只建立关系，不改变被引用对象的内容与状态。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function getResources(projectId, query = {}) {
  return http.get(endpoints.resources.list(projectId), query)
}

export function createResource(projectId, payload) {
  return http.post(endpoints.resources.create(projectId), payload)
}

export function getResource(resourceId) {
  return http.get(endpoints.resources.detail(resourceId))
}

export function updateResource(resourceId, payload) {
  return http.patch(endpoints.resources.detail(resourceId), payload)
}

export function deleteResource(resourceId) {
  return http.delete(endpoints.resources.detail(resourceId))
}

export function linkResource(resourceId, payload) {
  return http.post(endpoints.resources.links(resourceId), payload)
}

export function unlinkResource(linkId) {
  return http.delete(endpoints.resources.link(linkId))
}

export function getItemResources(itemId) {
  return http.get(endpoints.resources.itemResources(itemId))
}
