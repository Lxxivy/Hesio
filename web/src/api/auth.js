/**
 * 鉴权 API：登录 / 登出 / 当前用户。
 * 成功响应：POST login → { user }；POST logout → 204；GET me → { user }。
 */
import { http } from './request'
import { endpoints } from './endpoints'

/**
 * @param {{ username: string, password: string, remember?: boolean }} credentials
 * @returns {Promise<{ user: import('./types').UserPublic }>}
 */
export function login(credentials) {
  return http.post(endpoints.auth.login(), {
    username: credentials?.username,
    password: credentials?.password,
    remember: credentials?.remember !== false,
  })
}

export function logout() {
  // 会话可能已过期：登出失败不弹全局错误，由 useAuth 清理本地状态
  return http.post(endpoints.auth.logout(), undefined, { silent: true })
}

/**
 * 注册新账号（注册成功即建立会话并自动登录）。
 * @param {{ username: string, name: string, password: string, email?: string }} payload
 * @returns {Promise<{ user: import('./types').UserPublic }>}
 */
export function register(payload) {
  return http.post(endpoints.auth.register(), {
    username: payload?.username,
    name: payload?.name,
    password: payload?.password,
    email: payload?.email || undefined,
  })
}

/**
 * 初始化会话。401 是“未登录”的正常路径，不触发自动跳转与全局错误条。
 * @param {{ signal?: AbortSignal }} [options]
 */
export function me(options = {}) {
  return http.get(endpoints.auth.me(), undefined, {
    authRedirect: false,
    silent: true,
    ...options,
  })
}

/**
 * 修改当前账号的显示姓名和邮箱。省略 name/email 表示不改；email 为 null 或空串表示清空。
 * 姓名变化时服务端同步 shortName（头像缩写与 @ 提及的派生简称）。
 * @param {{ name?: string, email?: string|null }} payload
 * @returns {Promise<{ user: import('./types').UserPublic }>}
 */
export function updateProfile(payload) {
  const body = {}
  if (Object.prototype.hasOwnProperty.call(payload || {}, 'name')) body.name = payload.name
  if (Object.prototype.hasOwnProperty.call(payload || {}, 'email')) body.email = payload.email
  return http.patch(endpoints.auth.updateProfile(), body)
}

/**
 * 当前账号仍有效的登录设备（不含令牌与哈希）。
 * @returns {Promise<{ items: Array<{ id: string, createdAt: string, expiresAt: string, ip?: string|null, userAgent?: string|null, current: boolean }> }>}
 */
export function listSessions() {
  return http.get(endpoints.auth.sessions())
}

/**
 * 撤销指定“其他设备”的会话。当前会话只能通过退出登录结束。
 * @param {string} sessionId 会话业务 id（不是令牌）
 */
export function revokeSession(sessionId) {
  return http.delete(endpoints.auth.revokeSession(sessionId))
}

/**
 * 修改当前账号密码：成功后服务端保留当前会话并撤销其他设备。
 * @param {{ currentPassword: string, newPassword: string }} payload
 * @returns {Promise<{ ok: boolean, revokedOtherSessions: number }>}
 */
export function changePassword(payload) {
  return http.post(endpoints.auth.changePassword(), {
    currentPassword: payload?.currentPassword,
    newPassword: payload?.newPassword,
  })
}
