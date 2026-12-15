/**
 * API 层的公共出口。视图/组合式函数统一从 '@/api' 或具体模块导入，
 * 不直接使用 fetch（README「API 接入」有约定）。
 */
export { ApiError, request, http, setRequestHooks, clearUnauthorizedRedirect } from './request'
export { API_BASE } from './mode'
export { endpoints } from './endpoints'

export * as authApi from './auth'
export * as projectsApi from './projects'
export * as itemsApi from './items'
export * as discussionsApi from './discussions'
export * as notificationsApi from './notifications'
export * as changesApi from './changes'
export * as contributionsApi from './contributions'
export * as searchApi from './search'
export * as auditApi from './audit'
export * as agentsApi from './agents'
export * as aiApi from './ai'
export * as canvasApi from './canvas'
export * as dataApi from './data'
