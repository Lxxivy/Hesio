/**
 * 登录态（Cookie Session）与项目角色。
 *
 * - 初始化：ensureLoaded() 调用 GET /auth/me；401 视为未登录（不报错）。
 * - 登录：login() 成功后回跳 redirect（hash query）或默认 /workbench。
 * - 登出：logout() 清理本地状态并回登录页。
 * - 角色：hasProjectRole(projectId, roles) 基于 GET /projects 的 role 字段缓存；
 *   守卫与按项目页面可调用 ensureProjectRole(id) 拉取单项目角色。
 *
 * 注意：本模块不静态 import '@/router'（router 守卫要 import 本模块），
 * 需要跳转时动态 import('@/router')，避免循环依赖。
 */
import { computed, reactive } from 'vue'
import * as authApi from '@/api/auth'
import * as projectsApi from '@/api/projects'
import { clearUnauthorizedRedirect } from '@/api/request'
import { DEFAULT_AFTER_LOGIN, normalizeRedirect, readRedirectFromHash } from '@/router/redirect'

const state = reactive({
  user: null,
  initialized: false,
  loading: false,
  error: null,
  projectRolesLoaded: false,
})

/** projectId → 'owner' | 'member' | 'viewer' */
const projectRoles = reactive({})

let pendingMe = null
let pendingRoles = null

function applyUser(user) {
  state.user = user || null
  state.initialized = true
}

function clearProjectRoles() {
  Object.keys(projectRoles).forEach((key) => {
    delete projectRoles[key]
  })
  state.projectRolesLoaded = false
}

/**
 * 初始化 / 刷新当前会话。
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<object|null>} 当前用户或 null
 */
export function ensureLoaded(options = {}) {
  if (state.initialized && !options.force) return Promise.resolve(state.user)
  if (pendingMe && !options.force) return pendingMe

  state.loading = true
  const request = authApi
    .me()
    .then((data) => {
      applyUser(data?.user)
      state.error = null
      return state.user
    })
    .catch((error) => {
      // 401 是“未登录”的正常路径；其他错误保留给页面展示（守卫仍按未登录处理）
      state.user = null
      state.initialized = true
      state.error = error?.status === 401 ? null : error
      return null
    })
    .finally(() => {
      if (pendingMe === request) pendingMe = null
      state.loading = false
    })

  pendingMe = request
  return request
}

/**
 * 登录并回跳。
 * @param {{ username: string, password: string, redirect?: string }} credentials
 */
export async function login(credentials = {}) {
  const result = await authApi.login({
    username: credentials.username,
    password: credentials.password,
    remember: credentials.remember !== false,
  })
  applyUser(result?.user)
  state.error = null
  clearProjectRoles()
  clearUnauthorizedRedirect()

  const target =
    normalizeRedirect(credentials.redirect) || readRedirectFromHash() || DEFAULT_AFTER_LOGIN
  const { default: router } = await import('@/router')
  await router.replace(target)
  return state.user
}

/**
 * 登出。即使接口失败也清理本地状态。
 * @param {{ redirect?: boolean }} [options]
 */
export async function logout(options = {}) {
  const { redirect = true } = options
  try {
    await authApi.logout()
  } catch (error) {
    // 会话可能已过期，登出失败不阻塞本地清理
  } finally {
    clearSession()
    if (redirect) {
      const { default: router } = await import('@/router')
      await router.replace({ name: 'login' })
    }
  }
}

/** 401 处理器使用：清空本地会话，不触发跳转。 */
export function clearSession() {
  state.user = null
  state.initialized = true
  state.error = null
  clearProjectRoles()
}

/**
 * 注册新账号：成功即登录并进入工作台。
 * @param {{ username: string, name: string, password: string, email?: string }} payload
 */
export async function register(payload = {}) {
  const result = await authApi.register({
    username: payload.username,
    name: payload.name,
    password: payload.password,
    email: payload.email,
  })
  applyUser(result?.user)
  state.error = null
  clearProjectRoles()
  clearUnauthorizedRedirect()
  const { default: router } = await import('@/router')
  await router.replace(DEFAULT_AFTER_LOGIN)
  return state.user
}

/**
 * 更新当前账号的显示姓名/邮箱，并即时刷新全局登录态中的用户资料。
 * @param {{ name?: string, email?: string|null }} payload
 */
export async function updateProfile(payload = {}) {
  const result = await authApi.updateProfile(payload)
  applyUser(result?.user)
  return state.user
}

export function setProjectRole(projectId, role) {
  if (!projectId) return
  if (!role) {
    delete projectRoles[projectId]
    return
  }
  projectRoles[projectId] = role
}

/**
 * 拉取当前用户全部项目角色（GET /projects）。
 * @param {{ force?: boolean }} [options]
 */
export function loadProjectRoles(options = {}) {
  if (state.projectRolesLoaded && !options.force) return Promise.resolve(projectRoles)
  if (pendingRoles && !options.force) return pendingRoles

  const request = projectsApi
    .listProjects()
    .then((data) => {
      ;(data?.items || []).forEach((project) => {
        if (project?.id) projectRoles[project.id] = project.role
      })
      state.projectRolesLoaded = true
      return projectRoles
    })
    .finally(() => {
      if (pendingRoles === request) pendingRoles = null
    })

  pendingRoles = request
  return request
}

/** 单个项目角色缺失时补拉（GET /projects/:id）。 */
export async function ensureProjectRole(projectId) {
  if (projectRoles[projectId]) return projectRoles[projectId]
  const project = await projectsApi.getProject(projectId)
  setProjectRole(projectId, project?.role)
  return project?.role || null
}

/**
 * 当前用户是否在指定项目拥有角色。
 * @param {string} projectId
 * @param {string|string[]|null} [roles] 省略/null 表示任意角色；数组为空视为任意角色
 */
export function hasProjectRole(projectId, roles = null) {
  const role = projectRoles[projectId]
  if (!role) return false
  if (roles === null || roles === undefined) return true
  const allowed = Array.isArray(roles) ? roles : [roles]
  return allowed.length === 0 || allowed.includes(role)
}

export function useAuth() {
  return {
    state,
    user: computed(() => state.user),
    isAuthenticated: computed(() => !!state.user),
    initialized: computed(() => state.initialized),
    loading: computed(() => state.loading),
    error: computed(() => state.error),
    projectRoles,
    ensureLoaded,
    login,
    register,
    updateProfile,
    logout,
    clearSession,
    setProjectRole,
    loadProjectRoles,
    ensureProjectRole,
    hasProjectRole,
  }
}
