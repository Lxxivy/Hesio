/**
 * 统一 fetch 封装（live / mock 两种模式共用入口）。
 *
 * 约定（docs/design/api-contract.md §1、§2）：
 *   - Cookie Session：credentials: 'include'；同源部署时浏览器自动携带 hesio_session。
 *   - 成功：单资源直接返回对象；列表 { total, items, page, pageSize }；204 返回 null。
 *   - 失败：抛出 ApiError（status / code / message / details），视图用 error.code 分支。
 *   - 401：默认自动跳登录页并带上 redirect（可用 authRedirect:false 关闭，
 *      /auth/me、/auth/login 必须关闭，避免登录页自身被重定向）。
 *   - 全局加载/错误条：通过 setRequestHooks 注入，API 层不依赖任何 UI 组件。
 *   - mock 模式：动态 import('./mock.js')，不进入 live 首屏包。
 */
import { API_BASE, IS_MOCK } from './mode'
import { ApiError, defaultErrorCode, defaultErrorMessage, toApiError } from './errors'

let hooks = {
  onRequestStart: null,
  onRequestEnd: null,
  onError: null,
  onUnauthorized: null,
}

/** 注册请求生命周期钩子；多次调用按字段合并（main.js 注册 loading/error，router 注册 401）。 */
export function setRequestHooks(next = {}) {
  hooks = { ...hooks, ...next }
}

export function setUnauthorizedHandler(handler) {
  hooks.onUnauthorized = handler
}

let unauthorizedInFlight = false

/** 登录成功后调用，允许下一次会话过期时再次自动跳转。 */
export function clearUnauthorizedRedirect() {
  unauthorizedInFlight = false
}

function buildQuery(query) {
  if (!query) return ''
  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return
    if (Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry !== undefined && entry !== null && entry !== '') params.append(key, String(entry))
      })
      return
    }
    params.set(key, String(value))
  })
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

function buildUrl(path, query) {
  const isAbsolute = /^https?:\/\//i.test(path)
  const normalized = path.startsWith('/') ? path : `/${path}`
  // 允许传绝对 URL（例如灰度环境），此时不再拼接 API_BASE。
  const prefix = isAbsolute ? '' : API_BASE
  return `${prefix}${isAbsolute ? path : normalized}${buildQuery(query)}`
}

function notifyUnauthorized(info) {
  if (unauthorizedInFlight) return
  unauthorizedInFlight = true
  try {
    const result = hooks.onUnauthorized ? hooks.onUnauthorized(info) : null
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch (error) {
    // 重定向失败不应覆盖原始 API 错误
  }
}

async function httpRequest(path, options) {
  const { method = 'GET', query, body, headers = {}, signal } = options

  const init = {
    method,
    credentials: 'include',
    headers: { Accept: 'application/json', ...headers },
    signal,
  }

  if (body !== undefined) {
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      init.body = body
    } else {
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
  }

  let response
  try {
    response = await fetch(buildUrl(path, query), init)
  } catch (error) {
    if (error && error.name === 'AbortError') throw error
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: '无法连接服务器，请检查网络或服务是否已启动',
    })
  }

  if (response.status === 204) return null

  const text = await response.text()
  let payload = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch (error) {
      payload = null
    }
  }

  if (!response.ok) {
    const errorBody = payload && typeof payload === 'object' ? payload.error : null
    throw new ApiError({
      status: response.status,
      code: (errorBody && errorBody.code) || defaultErrorCode(response.status),
      message: (errorBody && errorBody.message) || defaultErrorMessage(response.status),
      details: (errorBody && errorBody.details) || null,
    })
  }

  return payload
}

async function mockRequest(path, options) {
  const { mockRequest: dispatch } = await import('./mock.js')
  return dispatch(path, options)
}

/**
 * 发起一次 API 请求。
 *
 * @param {string} path endpoints.js 中的路径（不含 /api 前缀）
 * @param {object} [options]
 * @param {'GET'|'POST'|'PATCH'|'PUT'|'DELETE'} [options.method]
 * @param {object} [options.query] 查询参数；null/undefined/'' 自动跳过
 * @param {any} [options.body] 请求体（FormData 或可 JSON 序列化对象）
 * @param {boolean} [options.authRedirect=true] 401 时是否自动跳登录
 * @param {boolean} [options.silent=false] 是否抑制全局错误条
 * @returns {Promise<any>}
 */
export async function request(path, options = {}) {
  const opts = { method: 'GET', authRedirect: true, silent: false, ...options }

  if (typeof hooks.onRequestStart === 'function') hooks.onRequestStart()
  try {
    const data = IS_MOCK ? await mockRequest(path, opts) : await httpRequest(path, opts)
    return data
  } catch (error) {
    // 主动取消（例如组件卸载）不提示、不算失败
    if (error && error.name === 'AbortError') throw error

    const apiError = toApiError(error)
    if (apiError.status === 401 && opts.authRedirect) {
      notifyUnauthorized({ path, error: apiError })
    }
    if (!opts.silent && typeof hooks.onError === 'function') hooks.onError(apiError)
    throw apiError
  } finally {
    if (typeof hooks.onRequestEnd === 'function') hooks.onRequestEnd()
  }
}

/** 便捷方法：http.get('/items', { page: 1 }) / http.post('/items', body) */
export const http = {
  get: (path, query, options = {}) => request(path, { ...options, query }),
  post: (path, body, options = {}) => request(path, { ...options, method: 'POST', body }),
  patch: (path, body, options = {}) => request(path, { ...options, method: 'PATCH', body }),
  delete: (path, body, options = {}) => request(path, { ...options, method: 'DELETE', body }),
}

export { ApiError }
