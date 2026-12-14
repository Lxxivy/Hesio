/**
 * hash 路由下的登录回跳工具。
 *
 * 守卫把原始地址写进 `#/login?redirect=<fullPath>`；登录成功后从 query
 * 或当前 hash 读回。只接受站内绝对路径，避免 open redirect。
 */

export const DEFAULT_AFTER_LOGIN = '/workbench'

export function normalizeRedirect(value) {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== 'string') return null
  const target = raw.trim()
  if (!target.startsWith('/') || target.startsWith('//')) return null
  // 登录后不应再回登录页（防止 /login?redirect=/login 这类环）
  if (target === '/login' || target.startsWith('/login?')) return null
  return target
}

/** 从 `#/login?redirect=%2Fproject%2Fhesio%2Fboard` 中读出回跳地址。 */
export function readRedirectFromHash(hash = typeof window === 'undefined' ? '' : window.location.hash) {
  const raw = String(hash || '').replace(/^#/, '')
  const queryIndex = raw.indexOf('?')
  if (queryIndex === -1) return null
  const params = new URLSearchParams(raw.slice(queryIndex + 1))
  return normalizeRedirect(params.get('redirect'))
}

/** 守卫使用的登录地址：保留原始 fullPath 供登录后回跳。 */
export function loginLocation(fullPath) {
  const target = normalizeRedirect(fullPath)
  return target ? { name: 'login', query: { redirect: target } } : { name: 'login' }
}
