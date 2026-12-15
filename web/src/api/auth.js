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
