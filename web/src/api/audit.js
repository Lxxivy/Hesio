/**
 * 审计日志 API（只读）。
 * GET /api/audit?projectId=&actor=&action=&from=&to=&page=&pageSize=
 * → { total, items, page, pageSize }
 */
import { API_BASE } from './mode'
import { endpoints } from './endpoints'
import { defaultErrorCode, defaultErrorMessage } from './errors'
import { ApiError, http } from './request'

export function listAuditLogs(query = {}) {
  return http.get(endpoints.audit(), query)
}

/**
 * 全量导出当前筛选条件下的审计日志（服务端生成 CSV，带 UTF-8 BOM）。
 * 返回 { blob, filename }；失败抛出与 http 相同形状的 ApiError。
 */
export async function downloadAuditCsv(query = {}) {
  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  })
  const qs = params.toString()
  let response
  try {
    response = await fetch(`${API_BASE}${endpoints.auditExport()}${qs ? `?${qs}` : ''}`, {
      credentials: 'include',
      headers: { Accept: 'text/csv, application/json' },
    })
  } catch (error) {
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: '无法连接服务器，请检查服务是否已启动',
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
  const disposition = response.headers.get('content-disposition') || ''
  const matched = /filename="?([^";]+)"?/i.exec(disposition)
  return { blob, filename: matched ? matched[1] : 'hesio-audit.csv' }
}
