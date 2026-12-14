/**
 * 全局加载 / 错误条（非模态，不使用遮罩层）。
 *
 * 用法：
 *   const { state, hasToast, isLoading, notifyError, notifySuccess, dismissToast } = useToast()
 *
 * 约定：
 *   - 错误条固定在页面顶部，自动消失（默认 6s），可手动关闭；
 *   - 请求进行中显示顶部细进度条（由 api/request.js 的 hooks 驱动）；
 *   - 视图内的字段级校验错误仍用面板内行内错误，不走全局条。
 */
import { computed, reactive } from 'vue'

const DEFAULT_HIDE_MS = 6000
const SUCCESS_HIDE_MS = 3000

const state = reactive({
  message: '',
  tone: 'error', // error | success | info
  details: [],
  visible: false,
  sticky: false,
  pending: 0,
})

let hideTimer = null

function clearHideTimer() {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

export function showToast(message, options = {}) {
  if (!message) return
  const { tone = 'error', details = [], autoHide = DEFAULT_HIDE_MS, sticky = false } = options
  clearHideTimer()
  state.message = String(message)
  state.tone = tone
  state.details = Array.isArray(details) ? details : []
  state.visible = true
  state.sticky = sticky
  if (!sticky && autoHide > 0) {
    hideTimer = setTimeout(() => {
      state.visible = false
      hideTimer = null
    }, autoHide)
  }
}

export function dismissToast() {
  clearHideTimer()
  state.visible = false
}

export function notifyError(errorOrMessage, options = {}) {
  const isError = errorOrMessage && typeof errorOrMessage === 'object'
  const message = isError ? errorOrMessage.message : errorOrMessage
  const details = isError && Array.isArray(errorOrMessage.details) ? errorOrMessage.details : []
  showToast(message || '请求失败，请稍后重试', { tone: 'error', details, ...options })
}

export function notifySuccess(message, options = {}) {
  showToast(message, { tone: 'success', autoHide: SUCCESS_HIDE_MS, ...options })
}

export function notifyInfo(message, options = {}) {
  showToast(message, { tone: 'info', autoHide: SUCCESS_HIDE_MS, ...options })
}

export function beginLoading() {
  state.pending += 1
}

export function endLoading() {
  state.pending = Math.max(0, state.pending - 1)
}

export function resetLoading() {
  state.pending = 0
}

export function useToast() {
  return {
    state,
    hasToast: computed(() => state.visible && !!state.message),
    isLoading: computed(() => state.pending > 0),
    showToast,
    dismissToast,
    notifyError,
    notifySuccess,
    notifyInfo,
    beginLoading,
    endLoading,
    resetLoading,
  }
}
