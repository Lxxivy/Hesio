/**
 * API 错误对象 —— 与 docs/design/api-contract.md §1.2 对齐。
 *
 * 服务端错误体固定为：
 *   { "error": { "code": "forbidden", "message": "…", "details"?: [...] } }
 *
 * 视图层只应依赖 `error.code` / `error.status` 做逻辑分支，
 * `message` 仅用于展示（README「API 接入」一节有说明）。
 */

export class ApiError extends Error {
  constructor({ status = 0, code = 'unknown_error', message = '请求失败', details = null } = {}) {
    super(message)
    this.name = 'ApiError'
    /** HTTP 状态码；0 表示请求没有到达服务端（网络/代理失败）。 */
    this.status = status
    /** 服务端错误码，如 unauthorized / forbidden / validation_error。 */
    this.code = code
    /** 校验错误明细：[{ path, message }]。 */
    this.details = details
  }

  get isUnauthorized() {
    return this.status === 401
  }

  get isForbidden() {
    return this.status === 403
  }

  get isNotFound() {
    return this.status === 404
  }
}

const STATUS_CODE = {
  400: 'validation_error',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  413: 'payload_too_large',
  429: 'rate_limited',
  500: 'internal_error',
}

const STATUS_MESSAGE = {
  400: '请求参数不合法',
  401: '请先登录',
  403: '当前角色无权执行此操作',
  404: '资源不存在',
  409: '操作冲突，请刷新后重试',
  413: '请求内容过大',
  429: '操作过于频繁，请稍后再试',
  500: '服务器内部错误',
}

export function defaultErrorCode(status) {
  return STATUS_CODE[status] || 'unknown_error'
}

export function defaultErrorMessage(status) {
  return STATUS_MESSAGE[status] || '请求失败，请稍后重试'
}

/**
 * 把任意异常归一化为 ApiError（网络错误 status = 0）。
 * 注意：AbortError 由 request() 单独透传，不进入这里的展示逻辑。
 */
export function toApiError(error) {
  if (error instanceof ApiError) return error
  return new ApiError({
    status: 0,
    code: 'network_error',
    message: '无法连接服务器，请检查网络或服务是否已启动',
  })
}
