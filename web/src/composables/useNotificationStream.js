/**
 * 通知实时流（SSE）单例客户端 + 共享未读状态。
 *
 * 设计：
 * - 模块级单例 + 引用计数：TopBar / SearchView 通过 useNotificationRealtime() 订阅，
 *   多个消费者共享同一条 EventSource；仅当最后一个消费者卸载、或登出（user 为空）时关闭连接与计时器。
 * - 手动重连：不依赖 EventSource 自带重连；onerror 一律 close() 后按 2s → 5s → 10s 退避重建，
 *   既避免 401/502 时高速重试，也避免“原生重连 + 自建连接”出现双连接。
 *   连接超时（READY_TIMEOUT_MS 内未收到 ready）同样按失败处理。
 * - ready 事件提供权威 unread；notification 事件按 action 更新 unread 与最近事件。
 * - 所有异步对账（GET /notifications）都带版本快照：返回时若期间已有 SSE 事件 / 本地变更 / 账号切换，
 *   旧结果不得覆盖新状态（applyUnreadSnapshot / applyLocalUnread）。
 * - 重连成功（ready）、浏览器 online、页面 visibilitychange → visible 时向订阅者广播 resync，
 *   并主动拉一次未读数；SearchView 收到 resync 后重新拉取列表对账。
 *
 * 凭据只通过 HttpOnly Cookie（EventSource 的 withCredentials: true）携带，不写进 URL。
 */
import { computed, effectScope, getCurrentScope, onScopeDispose, reactive, readonly, watch } from 'vue'
import { buildNotificationEventsUrl, listNotifications } from '@/api/notifications'
import { useAuth } from '@/composables/useAuth'

const RETRY_DELAYS = [2000, 5000, 10000]
const READY_TIMEOUT_MS = 10000
const NOTIFICATION_ACTIONS = ['created', 'read', 'unread', 'read-all']

const { state: authState } = useAuth()

const state = reactive({
  unread: 0,
  /** disabled（未登录/无消费者）| connecting | live | reconnecting | offline */
  status: 'disabled',
  /** 账号世代：切换/登出/停止时递增，用于丢弃旧账号的在途响应 */
  epoch: 0,
  /** 未读权威版本：每次 SSE / 本地已确认 / accepted 快照改变 unread 时递增 */
  unreadVersion: 0,
  /** 通知列表/状态版本：每次 notification SSE 事件或本地行状态变更时递增 */
  listVersion: 0,
  connectionId: '',
  /** 最近一次流事件摘要（ready / notification），供调试或 UI 展示 */
  lastEvent: null,
})

const publicState = readonly(state)
const unreadRef = computed(() => state.unread)
const statusRef = computed(() => state.status)

const listeners = new Set()
let refCount = 0
let authScope = null
let stopAuthWatch = null
let globalBound = false

let source = null
let generation = 0
let retryTimer = null
let readyTimer = null
let retryAttempt = 0

let unreadRefreshTask = null
let unreadRefreshQueued = false

let snapshotClock = 0
let lastSnapshotClock = 0

/* ------------------------------ 基础工具 ------------------------------ */

function isBrowserOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

/** 宽松解析权威未读数：非法值返回 null（调用方忽略/触发对账），负数归零。 */
function normalizeUnread(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.floor(n))
}

function safeParseJson(text) {
  if (typeof text !== 'string' || !text) return null
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (error) {
    return null
  }
}

function emit(event) {
  listeners.forEach((listener) => {
    try {
      listener(event)
    } catch (error) {
      // 单个订阅者抛错不应影响 SSE 连接与其他订阅者
    }
  })
}

/* ------------------------------ 未读与版本快照 ------------------------------ */

/** SSE ready / notification 带来的权威 unread：无条件采用并推进未读版本。 */
function applyAuthoritativeUnread(value) {
  const next = normalizeUnread(value)
  if (next === null) return false
  state.unread = next
  state.unreadVersion += 1
  return true
}

/**
 * 在发起 GET /notifications 对账前捕获版本快照。
 * clock 单调递增：同一版本下，后发起的快照优先。
 */
function captureSnapshot() {
  snapshotClock += 1
  return {
    epoch: state.epoch,
    unreadVersion: state.unreadVersion,
    listVersion: state.listVersion,
    clock: snapshotClock,
  }
}

/** 应用 GET 返回的 unread 快照；若期间有更新的权威/本地变更则丢弃。 */
function applyUnreadSnapshot(value, snapshot) {
  const next = normalizeUnread(value)
  if (next === null || !snapshot) return false
  if (snapshot.epoch !== state.epoch) return false
  if (snapshot.unreadVersion !== state.unreadVersion) return false
  if (snapshot.clock < lastSnapshotClock) return false
  lastSnapshotClock = snapshot.clock
  if (next === state.unread) return true
  state.unread = next
  state.unreadVersion += 1
  return true
}

/**
 * 应用本地 POST 成功后已确认的 unread（例如全部已读 → 0）。
 * 只要求“通知状态未被更新的 SSE/本地变更推进”；期间单纯的未读快照刷新不阻止该结果。
 */
function applyLocalUnread(value, snapshot) {
  const next = normalizeUnread(value)
  if (next === null || !snapshot) return false
  if (snapshot.epoch !== state.epoch) return false
  if (snapshot.listVersion !== state.listVersion) return false
  if (next === state.unread) return true
  state.unread = next
  state.unreadVersion += 1
  return true
}

/** 本地已成功把某行状态写入（已读/未读/全部已读）：推进列表版本，让在途旧列表响应失效。 */
function noteLocalMutation() {
  state.listVersion += 1
}

/** 兼容旧 `hesio:notifications-changed`（detail.unread）：仅当数值变化时采用。 */
function setUnreadFromLegacy(value) {
  if (!authState.user) return
  const next = normalizeUnread(value)
  if (next === null || next === state.unread) return
  state.unread = next
  state.unreadVersion += 1
}

/* ------------------------------ 未读数对账 ------------------------------ */

/**
 * 后台拉取未读数（GET /notifications?limit=1）并与版本快照对账。
 * - silent：不弹全局错误条；401 仍走统一跳转逻辑。
 * - 同一时刻只保留一个请求；期间的新调用合并为一次尾随刷新，避免 resync 丢失。
 */
function refreshUnread() {
  if (!authState.user || refCount <= 0) return Promise.resolve(false)
  if (unreadRefreshTask) {
    unreadRefreshQueued = true
    return unreadRefreshTask
  }
  const epoch = state.epoch
  const snapshot = captureSnapshot()
  let task
  task = listNotifications({ limit: 1 }, { silent: true })
    .then((data) => {
      if (epoch !== state.epoch) return false
      return applyUnreadSnapshot(data?.unread, snapshot)
    })
    .catch(() => false)
    .finally(() => {
      if (unreadRefreshTask === task) unreadRefreshTask = null
      if (unreadRefreshQueued) {
        unreadRefreshQueued = false
        if (authState.user && refCount > 0) refreshUnread()
      }
    })
  unreadRefreshTask = task
  return task
}

/* ------------------------------ 重连与连接生命周期 ------------------------------ */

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

/** 关闭当前连接并推进 generation：旧连接迟到的回调全部失效。 */
function closeSource() {
  clearReadyTimer()
  if (source) {
    const es = source
    source = null
    es.onerror = null
    try {
      es.close()
    } catch (error) {
      /* 忽略关闭异常 */
    }
  }
  generation += 1
}

function scheduleRetry() {
  clearRetryTimer()
  const index = Math.min(Math.max(retryAttempt - 1, 0), RETRY_DELAYS.length - 1)
  const delay = RETRY_DELAYS[index]
  retryTimer = setTimeout(() => {
    retryTimer = null
    openStream()
  }, delay)
}

/** 连接失败/超时：立即关闭（阻止原生重连）并按 2s/5s/10s 退避重建。 */
function onStreamError(gen, es) {
  if (gen !== generation || es !== source) return
  closeSource()
  retryAttempt += 1
  state.status = isBrowserOnline() ? 'reconnecting' : 'offline'
  scheduleRetry()
}

/** 建立唯一一条 EventSource；已有连接时直接返回，杜绝双连接。 */
function openStream() {
  if (refCount <= 0 || !authState.user) return
  if (typeof EventSource === 'undefined') {
    state.status = 'offline'
    return
  }
  if (source) return
  clearRetryTimer()
  closeSource()
  const gen = generation
  let es = null
  try {
    // 同源 Cookie 凭据：不把 token 放进 URL
    es = new EventSource(buildNotificationEventsUrl(), { withCredentials: true })
  } catch (error) {
    retryAttempt += 1
    state.status = isBrowserOnline() ? 'reconnecting' : 'offline'
    scheduleRetry()
    return
  }
  source = es
  state.status = isBrowserOnline() ? (retryAttempt > 0 ? 'reconnecting' : 'connecting') : 'offline'

  es.addEventListener('ready', (event) => onReadyEvent(gen, es, event))
  es.addEventListener('notification', (event) => onNotificationEvent(gen, es, event))
  es.onerror = () => onStreamError(gen, es)

  clearReadyTimer()
  readyTimer = setTimeout(() => {
    readyTimer = null
    if (gen !== generation || es !== source) return
    // 连接建立但迟迟没有 ready（如被代理缓冲）：按失败处理，退避重建
    onStreamError(gen, es)
  }, READY_TIMEOUT_MS)
}

function onReadyEvent(gen, es, event) {
  if (gen !== generation || es !== source) return
  const payload = safeParseJson(event?.data)
  if (!payload) return // 坏 payload：忽略并保留连接（ready 超时计时器仍会兜底）
  clearReadyTimer()
  retryAttempt = 0
  state.status = 'live'
  state.connectionId = typeof payload.connectionId === 'string' ? payload.connectionId : ''
  applyAuthoritativeUnread(payload.unread)
  state.lastEvent = { type: 'ready', at: Date.now() }
  requestResync('ready')
}

function onNotificationEvent(gen, es, event) {
  if (gen !== generation || es !== source) return
  const payload = safeParseJson(event?.data)
  if (!payload) return // 坏 payload：忽略并保留连接
  const action = payload.action
  if (!NOTIFICATION_ACTIONS.includes(action)) return

  const at = Date.now()
  const rawNotification =
    payload.notification && typeof payload.notification === 'object' && !Array.isArray(payload.notification)
      ? payload.notification
      : null
  const notification =
    rawNotification && rawNotification.id !== undefined && rawNotification.id !== null ? rawNotification : null
  const next = normalizeUnread(payload.unread)

  // 只要带合法的权威 unread 就先采用，避免列表对账失败时角标仍旧
  if (next !== null) applyAuthoritativeUnread(next)

  if (action !== 'read-all' && !notification) {
    // 结构不完整：保留连接，丢弃该事件并触发一次列表/未读对账
    state.listVersion += 1
    requestResync('malformed')
    return
  }

  state.listVersion += 1
  state.lastEvent = {
    type: 'notification',
    action,
    at,
    notificationId: notification ? notification.id : null,
  }
  if (next === null) refreshUnread()

  emit({
    type: 'notification',
    action,
    unread: next,
    notification,
    updated: Number.isFinite(Number(payload.updated)) ? Number(payload.updated) : null,
    at,
  })
}

/** 广播对账信号，并顺带刷新一次未读数（SearchView 收到后重新拉列表）。 */
function requestResync(reason) {
  if (!authState.user || refCount <= 0) return
  refreshUnread()
  emit({ type: 'resync', reason, at: Date.now() })
}

function restartConnectionNow() {
  if (refCount <= 0 || !authState.user) return
  clearRetryTimer()
  closeSource()
  openStream()
}

function handleOnline() {
  if (refCount <= 0 || !authState.user) return
  if (state.status !== 'live' && state.status !== 'connecting') {
    retryAttempt = 0
    restartConnectionNow()
  }
  requestResync('online')
}

function handleOffline() {
  if (refCount <= 0 || !authState.user) return
  clearRetryTimer()
  closeSource()
  retryAttempt += 1
  state.status = 'offline'
  // 极少数环境可能不派发 online：仍以 10s 封顶低频探测
  scheduleRetry()
}

function handleVisibilityChange() {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
  if (refCount <= 0 || !authState.user) return
  if (state.status !== 'live' && state.status !== 'connecting') restartConnectionNow()
  requestResync('visible')
}

/* ------------------------------ 账号生命周期 / 引用计数 ------------------------------ */

function teardownTransport() {
  clearRetryTimer()
  closeSource()
  state.connectionId = ''
}

/** 切换账号 / 登出：断开并清零，推进 epoch 让旧账号所有在途响应失效。 */
function resetForUser(userId) {
  teardownTransport()
  retryAttempt = 0
  unreadRefreshQueued = false
  state.epoch += 1
  state.unread = 0
  state.unreadVersion += 1
  state.listVersion += 1
  state.connectionId = ''
  state.lastEvent = null
  state.status = userId ? (isBrowserOnline() ? 'connecting' : 'offline') : 'disabled'
}

/** 登录态变化时调用：有 user 才建立连接并拉未读；无 user 则只清理。 */
function applyAuthUser() {
  const userId = authState.user?.id || null
  resetForUser(userId)
  if (userId) {
    openStream()
    refreshUnread()
  }
}

function bindGlobalListeners() {
  if (globalBound || typeof window === 'undefined') return
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibilityChange)
  globalBound = true
}

function unbindGlobalListeners() {
  if (!globalBound || typeof window === 'undefined') return
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibilityChange)
  globalBound = false
}

function start() {
  bindGlobalListeners()
  // 独立 effectScope：避免 watcher 被第一个挂载它的组件卸载时连带停止
  authScope = effectScope(true)
  authScope.run(() => {
    stopAuthWatch = watch(
      () => authState.user?.id || null,
      (userId, prev) => {
        if (userId === prev) return
        applyAuthUser()
      },
      { immediate: true },
    )
  })
}

function stop() {
  teardownTransport()
  if (stopAuthWatch) {
    stopAuthWatch()
    stopAuthWatch = null
  }
  if (authScope) {
    authScope.stop()
    authScope = null
  }
  unbindGlobalListeners()
  unreadRefreshQueued = false
  state.epoch += 1
  state.unread = 0
  state.unreadVersion += 1
  state.listVersion += 1
  state.status = 'disabled'
  state.connectionId = ''
  state.lastEvent = null
}

function retain() {
  refCount += 1
  if (refCount === 1) start()
}

function release() {
  if (refCount <= 0) return
  refCount -= 1
  if (refCount === 0) stop()
}

/* ------------------------------ 订阅 ------------------------------ */

/**
 * 订阅实时事件（供 SearchView 等消费）：
 * - { type: 'notification', action, unread, notification, updated, at }
 * - { type: 'resync', reason: 'ready' | 'online' | 'visible' | 'malformed', at }
 * 在组件 setup 中调用时会随当前 scope 自动注销；也返回手动取消函数。
 */
function subscribe(handler) {
  if (typeof handler !== 'function') return () => {}
  listeners.add(handler)
  const off = () => {
    listeners.delete(handler)
  }
  if (getCurrentScope()) onScopeDispose(off)
  return off
}

/**
 * 在组件 setup 中调用：自动 retain/release（随 scope 销毁），返回共享状态与对账工具。
 * 同一时刻无论多少消费者，模块内只维护一条 EventSource。
 */
export function useNotificationRealtime() {
  retain()
  if (getCurrentScope()) onScopeDispose(release)
  return {
    state: publicState,
    unread: unreadRef,
    status: statusRef,
    subscribe,
    refreshUnread,
    captureSnapshot,
    applyUnreadSnapshot,
    applyLocalUnread,
    noteLocalMutation,
    setUnreadFromLegacy,
  }
}

/** 兼容别名：useNotificationStream() 与 useNotificationRealtime() 等价。 */
export const useNotificationStream = useNotificationRealtime

/** 供非组件模块只读访问共享状态（响应式）。 */
export const notificationStreamState = publicState

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    try {
      stop()
    } catch (error) {
      /* 忽略 HMR 清理异常 */
    }
    refCount = 0
  })
}
