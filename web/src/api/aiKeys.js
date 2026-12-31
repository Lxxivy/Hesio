/**
 * 当前账号的个人 AI 密钥库。
 *
 * 服务端只返回掩码；新建时必须提供 apiKey，编辑时 apiKey 留空表示保留原密钥。
 */
import { http } from './request'
import { endpoints } from './endpoints'

export function listAiKeys(options = {}) {
  return http.get(endpoints.ai.userKeys(), undefined, options)
}

export function createAiKey(payload, options = {}) {
  return http.post(endpoints.ai.userKeys(), payload, options)
}

export function updateAiKey(keyId, payload, options = {}) {
  return http.put(endpoints.ai.userKey(keyId), payload, options)
}

export function deleteAiKey(keyId, options = {}) {
  return http.delete(endpoints.ai.userKey(keyId), undefined, options)
}
