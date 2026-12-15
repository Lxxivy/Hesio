/**
 * API 基础地址。
 *
 * VITE_API_BASE:
 *   - 默认 /api；生产由 Nginx 同源反代，开发由 Vite proxy 转发到 Spring Boot。
 *   - 如需直连（例如临时调试），可设为 http://127.0.0.1:3001/api。
 */
export const API_BASE = String(import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '') || '/api'
