/**
 * 自由画布（FR-06）：工作事项节点与资料卡的持久化布局。
 *
 *   GET    /api/projects/:id/canvas                → { projectId, role, archived, nodes }
 *   POST   /api/projects/:id/canvas/nodes          → 201 CanvasNode（{kind:'item',itemId,x?,y?} 或 {kind:'note',title,body?,linkUrl?,color?,x?,y?}）
 *   PATCH  /api/projects/:id/canvas/layout         { positions:[{id,x,y}] } → { ok, updated, received }
 *   PATCH  /api/projects/:id/canvas/nodes/:nodeId  编辑资料卡 { title?, body?, linkUrl?, color? }（事项节点只可改坐标）
 *   DELETE /api/projects/:id/canvas/nodes/:nodeId  移出事项节点 / 删除资料卡
 *
 * 坐标只属于展示布局，不会修改事项的负责人、日期、状态、依赖等业务属性。
 */
import { http } from './request'
import { endpoints } from './endpoints'

/** 读取项目画布节点（坐标 + 关联事项的实时摘要 / 资料卡内容）。 */
export function getCanvas(projectId) {
  return http.get(endpoints.canvas.board(projectId))
}

/** 把工作事项放入画布，或新建一张自由资料卡；返回新节点。 */
export function createCanvasNode(projectId, payload = {}) {
  return http.post(endpoints.canvas.nodes(projectId), payload)
}

/** 批量保存拖拽后的坐标（只改 x/y）。positions: [{ id, x, y }] */
export function updateCanvasLayout(projectId, positions) {
  return http.patch(endpoints.canvas.layout(projectId), { positions })
}

/** 编辑资料卡内容（标题 / 说明 / 链接 / 颜色）。 */
export function updateCanvasNode(projectId, nodeId, payload = {}) {
  return http.patch(endpoints.canvas.node(projectId, nodeId), payload)
}

/** 从画布移出事项节点（事项保留）或删除资料卡。 */
export function deleteCanvasNode(projectId, nodeId) {
  return http.delete(endpoints.canvas.node(projectId, nodeId))
}
