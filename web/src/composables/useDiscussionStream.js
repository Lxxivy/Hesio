/**
 * 讨论实时事件流（SSE）客户端：每个讨论页实例一条 EventSource。
 *
 * - ready / discussion 是后端定义的命名事件；凭据仅走同源 HttpOnly Cookie。
 * - onerror 后先 close() 再手动退避重连，避免浏览器原生重连与自建重连并发产生双连接。
 * - 每次 ready、浏览器恢复在线或页面重新可见时调用 onSync，让页面用 REST 对账，弥补断开期间的缺口。
 * - 连接生命周期跟随当前组件 scope；不把服务端事件直接当成 UI 状态，由页面自行去重、过滤和合并。
 */
import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { buildDiscussionEventsUrl } from '@/api/discussions'

const RETRY_DELAYS = [1000, 2000, 5000, 10000]
const READY_TIMEOUT_MS = 10000

function parsePayload(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch (error) {
    return null
  }
}

function isBrowserOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

function safeCall(handler, ...args) {
  if (typeof handler !== 'function') return
  try {
    handler(...args)
  } catch (error) {
    console.error('[discussions] realtime handler failed', error)
  }
}

/**
 * @param {{ onEvent?: (payload: object) => void, onSync?: (reason: string) => void }} handlers
 * @returns {{ state: import('vue').Ref<string>, start: () => void, stop: () => void, reconnect: () => void }}
 * state: idle | connecting | live | reconnecting | offline
 */
export function useDiscussionStream(handlers = {}) {
  const state = ref('idle')
  let source = null
  let generation = 0
  let retryTimer = null
  let readyTimer = null
  let retryAttempt = 0
  let started = false
  let bound = false

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function clearReadyTimer() {
    if (readyTimer) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
  }

  /** 关闭当前连接并推进 generation，使旧连接已排队的回调全部失效。 */
  function closeSource() {
    clearReadyTimer()
    generation += 1
    if (source) {
      const es = source
      source = null
      es.onerror = null
      try {
        es.close()
      } catch (error) {
        /* 连接可能已经关闭，忽略 */
      }
    }
  }

  function scheduleRetry() {
    clearRetryTimer()
    if (!started) return
    const delay = RETRY_DELAYS[Math.min(retryAttempt, RETRY_DELAYS.length - 1)]
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      openStream()
    }, delay)
  }

  function onStreamError(gen, es) {
    if (gen !== generation || es !== source) return
    closeSource()
    state.value = isBrowserOnline() ? 'reconnecting' : 'offline'
    scheduleRetry()
  }

  function openStream() {
    if (!started) return
    if (source) return
    clearRetryTimer()
    if (typeof EventSource === 'undefined') {
      state.value = 'offline'
      return
    }
    closeSource()
    const gen = generation
    let es
    try {
      // 同源 Cookie 凭据：不使用 URL 携带 token
      es = new EventSource(buildDiscussionEventsUrl(), { withCredentials: true })
    } catch (error) {
      state.value = isBrowserOnline() ? 'reconnecting' : 'offline'
      scheduleRetry()
      return
    }
    source = es
    state.value = isBrowserOnline() ? (retryAttempt > 0 ? 'reconnecting' : 'connecting') : 'offline'

    es.addEventListener('ready', (event) => {
      if (gen !== generation || es !== source) return
      const payload = parsePayload(event?.data)
      if (!payload || payload.type !== 'ready') return
      clearReadyTimer()
      retryAttempt = 0
      state.value = 'live'
      safeCall(handlers.onSync, 'ready')
    })
    es.addEventListener('discussion', (event) => {
      if (gen !== generation || es !== source) return
      const payload = parsePayload(event?.data)
      if (!payload || payload.type !== 'discussion') return
      safeCall(handlers.onEvent, payload)
    })
    es.onerror = () => onStreamError(gen, es)

    clearReadyTimer()
    readyTimer = setTimeout(() => {
      readyTimer = null
      if (gen !== generation || es !== source) return
      // 连接打开却没有收到 ready（例如被代理缓冲或接口异常），按失败处理并退避重建。
      onStreamError(gen, es)
    }, READY_TIMEOUT_MS)
  }

  function handleOnline() {
    if (!started) return
    retryAttempt = 0
    clearRetryTimer()
    closeSource()
    openStream()
    safeCall(handlers.onSync, 'online')
  }

  function handleOffline() {
    if (!started) return
    closeSource()
    state.value = 'offline'
    scheduleRetry()
  }

  function handleVisibilityChange() {
    if (!started || typeof document === 'undefined' || document.visibilityState !== 'visible') return
    if (state.value !== 'live' && state.value !== 'connecting') {
      retryAttempt = 0
      clearRetryTimer()
      closeSource()
      openStream()
    } else if (state.value === 'live') {
      safeCall(handlers.onSync, 'visible')
    }
  }

  function bindGlobalListeners() {
    if (bound || typeof window === 'undefined') return
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibilityChange)
    bound = true
  }

  function unbindGlobalListeners() {
    if (!bound || typeof window === 'undefined') return
    window.removeEventListener('online', handleOnline)
    window.removeEventListener('offline', handleOffline)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibilityChange)
    bound = false
  }

  /** 在初始 REST 列表/详情加载完成之后显式调用，避免首次连接与初始加载互相干扰。 */
  function start() {
    if (started) return
    started = true
    retryAttempt = 0
    bindGlobalListeners()
    openStream()
  }

  function stop() {
    started = false
    clearRetryTimer()
    closeSource()
    unbindGlobalListeners()
    state.value = 'idle'
  }

  function reconnect() {
    if (!started) return
    retryAttempt = 0
    clearRetryTimer()
    closeSource()
    openStream()
  }

  if (getCurrentScope()) onScopeDispose(stop)
  return { state, start, stop, reconnect }
}
