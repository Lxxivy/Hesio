/**
 * FR-12 项目数据导出 / 备份 / 恢复 API。
 *
 * - 导出与备份是带 Content-Disposition 的附件下载：用原生 fetch 读取二进制并解析文件名，
 *   错误仍按统一 { error: { code, message } } 结构转为带 status/code 的 Error。
 * - 恢复以原始文本原样 POST（不做 JSON.parse → stringify 往返），
 *   否则 48.0 之类的小数会被改写成 48，导致服务端 SHA-256 校验失败。
 */
import { API_BASE } from './mode'
import { http } from './request'
import { endpoints } from './endpoints'

function parseFilename(disposition, fallback) {
  if (!disposition) return fallback
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition)
  return plain ? plain[1] : fallback
}

async function download(path, query, fallbackName) {
  const params = new URLSearchParams()
  Object.entries(query || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
  })
  const qs = params.toString()
  let response
  try {
    response = await fetch(`${API_BASE}${path}${qs ? `?${qs}` : ''}`, {
      credentials: 'include',
      headers: { Accept: 'application/json, text/csv, application/octet-stream' },
    })
  } catch {
    throw new Error('无法连接服务器，请检查网络或服务是否已启动')
  }
  if (!response.ok) {
    let message = `下载失败（HTTP ${response.status}）`
    let code = 'download_failed'
    try {
      const data = await response.json()
      if (data?.error?.message) message = data.error.message
      if (data?.error?.code) code = data.error.code
    } catch {
      /* keep default message */
    }
    const err = new Error(message)
    err.status = response.status
    err.code = code
    throw err
  }
  const blob = await response.blob()
  const filename = parseFilename(response.headers.get('Content-Disposition'), fallbackName)
  return { blob, filename, contentType: response.headers.get('Content-Type') || '' }
}

/** GET /projects/:id/export?format=json|csv → { blob, filename, contentType } */
export function exportProject(projectId, format = 'json') {
  return download(endpoints.projectData.export(projectId), { format }, `hesio-export-${projectId}.${format === 'csv' ? 'csv' : 'json'}`)
}

/** GET /projects/:id/backup（owner）→ { blob, filename, contentType } */
export function downloadProjectBackup(projectId) {
  return download(endpoints.projectData.backup(projectId), null, `hesio-backup-${projectId}.json`)
}

/** GET /projects/:id/backup-package（owner）→ 含成果附件本体的 ZIP 备份包 */
export function downloadProjectBackupPackage(projectId) {
  return download(endpoints.projectData.backupPackage(projectId), null, `hesio-backup-package-${projectId}.zip`)
}

/** GET /projects/:id/calendar.ics → 项目事项截止日期日历（RFC 5545，全部未取消状态） */
export function downloadProjectCalendar(projectId) {
  return download(endpoints.projectData.calendar(projectId), { scope: 'all' }, `hesio-calendar-${projectId}.ics`)
}

/**
 * POST /projects/restore，backupText 必须是备份文件的原始文本（或由服务端直接导出的 JSON 字符串）。
 * → { project, restore: { restored, skippedMembers, skippedAgents, ... } }
 */
export async function restoreProjectBackup(backupText) {
  const response = await fetch(`${API_BASE}${endpoints.projectData.restore()}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: backupText,
  })
  let payload = null
  const text = await response.text()
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    const err = new Error(payload?.error?.message || `恢复失败（HTTP ${response.status}）`)
    err.status = response.status
    err.code = payload?.error?.code || 'restore_failed'
    err.details = payload?.error?.details || null
    throw err
  }
  return payload
}

/**
 * POST /projects/restore-package，packageBytes 是用户选择的 Hesio ZIP 备份包原始字节。
 * 必须保留二进制原貌（以 application/zip 发送 ArrayBuffer），不能按文本或 multipart 转码。
 * → { project, restore: { backupPackage: true, restored: { ..., deliverableFiles }, ... } }
 */
export async function restoreProjectBackupPackage(packageBytes) {
  const response = await fetch(`${API_BASE}${endpoints.projectData.restorePackage()}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/zip', Accept: 'application/json' },
    body: packageBytes,
  })
  let payload = null
  const text = await response.text()
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    const err = new Error(payload?.error?.message || `恢复失败（HTTP ${response.status}）`)
    err.status = response.status
    err.code = payload?.error?.code || 'restore_failed'
    err.details = payload?.error?.details || null
    throw err
  }
  return payload
}

/** 预留：Json 结构化恢复入口（非文件场景），同样依赖后端校验和。 */
export function restoreProjectBackupObject(backup) {
  return http.post(endpoints.projectData.restore(), backup)
}
