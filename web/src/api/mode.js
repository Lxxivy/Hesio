/**
 * API 运行模式与基础地址。
 *
 * VITE_API_MODE:
 *   - live（默认）：请求真实服务端；开发期由 vite.config.js 的 /api 代理转发到 server。
 *   - mock：request() 转调 src/api/mock.js，数据来自 src/mock/data.js，保持 12 屏可演示。
 *
 * VITE_API_BASE:
 *   - 默认 /api；生产由 Nginx 同源反代，开发由 Vite proxy 转发。
 *   - 如需直连（例如临时调试），可设为 http://127.0.0.1:3001/api。
 */
const rawMode = String(import.meta.env.VITE_API_MODE || 'live').toLowerCase()

export const API_MODE = rawMode === 'mock' ? 'mock' : 'live'
export const IS_MOCK = API_MODE === 'mock'

export const API_BASE = String(import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '') || '/api'
