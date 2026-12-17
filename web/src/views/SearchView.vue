<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import { search as searchApi } from '@/api/search'
import {
  getNotificationSubscriptions,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
  saveNotificationSubscriptions,
} from '@/api/notifications'
import { useToast } from '@/composables/useToast'
import { useNotificationRealtime } from '@/composables/useNotificationStream'

const route = useRoute()
const router = useRouter()
const { notifyError, notifySuccess } = useToast()

const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const scope = ref('all')
const searching = ref(false)
const searched = ref(false)
const searchError = ref('')
const qInput = ref(null)

const scopes = [
  { key: 'all', label: '全部' },
  { key: 'matters', label: '事项' },
  { key: 'discussions', label: '讨论' },
  { key: 'changes', label: '变更' },
  { key: 'resources', label: '资料' },
  { key: 'people', label: '成员' },
]

const emptyResults = () => ({
  matters: [],
  discussions: [],
  changes: [],
  resources: [],
  people: [],
  hiddenCount: 0,
})
const results = ref(emptyResults())

const groups = computed(() => {
  const all = [
    { key: 'matters', label: '事项', items: results.value.matters || [] },
    { key: 'discussions', label: '讨论', items: results.value.discussions || [] },
    { key: 'changes', label: '变更', items: results.value.changes || [] },
    { key: 'resources', label: '项目资料', items: results.value.resources || [] },
    { key: 'people', label: '成员', items: results.value.people || [] },
  ]
  if (scope.value === 'all') return all.filter((g) => g.items.length)
  return all.filter((g) => g.key === scope.value)
})

const total = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
const hiddenCount = computed(() => Number(results.value.hiddenCount) || 0)

function scopeCount(key) {
  if (key === 'all') {
    return ['matters', 'discussions', 'changes', 'resources', 'people'].reduce(
      (n, k) => n + (results.value[k] || []).length,
      0,
    )
  }
  return (results.value[key] || []).length
}

/** 把文本按关键词切成高亮片段（大小写不敏感）。 */
function segments(text) {
  const source = String(text ?? '')
  const key = q.value.trim()
  if (!key) return [{ text: source, hit: false }]
  const parts = []
  const lower = source.toLowerCase()
  const needle = key.toLowerCase()
  let from = 0
  let idx = lower.indexOf(needle)
  while (idx !== -1) {
    if (idx > from) parts.push({ text: source.slice(from, idx), hit: false })
    parts.push({ text: source.slice(idx, idx + key.length), hit: true })
    from = idx + key.length
    idx = lower.indexOf(needle, from)
  }
  if (from < source.length) parts.push({ text: source.slice(from), hit: false })
  return parts.length ? parts : [{ text: source, hit: false }]
}

function itemLink(hit) {
  return `/item/${hit.id}`
}

function discussionLink(hit) {
  return `/discussions?project=${encodeURIComponent(hit.projectId)}&discussion=${encodeURIComponent(hit.id)}`
}

function changeLink(hit) {
  return `/changes?project=${encodeURIComponent(hit.projectId)}&change=${encodeURIComponent(hit.id)}`
}

function resourceLink(hit) {
  return `/resources/${hit.id}`
}

async function runSearch() {
  const key = q.value.trim()
  searchError.value = ''
  if (!key) {
    results.value = emptyResults()
    searched.value = false
    return
  }
  searching.value = true
  try {
    const data = await searchApi({ q: key, limit: 10 })
    results.value = { ...emptyResults(), ...data }
    searched.value = true
    scope.value = 'all'
    router.replace({ query: { ...route.query, q: key } })
  } catch (err) {
    searchError.value = err?.message || '搜索失败'
    results.value = emptyResults()
    notifyError(err)
  } finally {
    searching.value = false
  }
}

function pickRecent(keyword) {
  q.value = keyword
  runSearch()
}

/* ------------------------------ 通知 ------------------------------ */

// 共享实时客户端（单例引用计数）：SearchView 与 TopBar 共用同一条 SSE 连接与权威未读数
const realtime = useNotificationRealtime()
const streamStatus = realtime.status
const notices = ref([])
const unread = realtime.unread
const notifLoading = ref(false)
const unreadOnly = ref(false)
const kindFilter = ref('')
const markingAll = ref(false)
const pendingNoticeIds = reactive(new Set())

let disposed = false
let loadSerial = 0
let reconcileQueued = false

/** 当前页已收到的 SSE notification 事件计数：用来判断本地 POST 响应是否已被更新的广播超越。 */
let streamTick = 0
const rowStreamTick = new Map()
/** 每个 id 最近一次 read/unread 广播所代表的已读状态（防乱序：迟到的 created 不得回退它）。 */
const rowReadState = new Map()
let readAllStreamTick = 0

const streamStatusText = computed(() => {
  switch (streamStatus.value) {
    case 'live':
      return '实时已连接'
    case 'connecting':
      return '正在连接实时通知…'
    case 'reconnecting':
      return '重连中…'
    case 'offline':
      return '实时通知不可用，可手动刷新'
    case 'disabled':
      return '实时通知未启用，可手动刷新'
    default:
      return '实时通知状态未知'
  }
})

const streamStatusTitle = computed(() => {
  switch (streamStatus.value) {
    case 'live':
      return '新通知会自动同步到此列表'
    case 'connecting':
      return '正在建立实时通知连接'
    case 'reconnecting':
      return '连接中断，正在自动重连；恢复后会重新拉取通知'
    case 'offline':
      return '实时连接不可用，可点击“刷新通知”手动同步'
    case 'disabled':
      return '当前未启用实时通知，可手动刷新'
    default:
      return ''
  }
})

const fallbackKinds = [
  { key: 'assign', label: '事项指派' },
  { key: 'review', label: '验收与审核' },
  { key: 'mention', label: '@ 提及' },
  { key: 'change', label: '计划变更' },
  { key: 'system', label: '系统与协作' },
  { key: 'blocked', label: '阻塞提醒' },
]

const noticeList = computed(() =>
  notices.value.filter(
    (n) => (!unreadOnly.value || !n.read) && (!kindFilter.value || n.kind === kindFilter.value),
  ),
)

const noticeEmptyText = computed(() => {
  if (unreadOnly.value) return '没有未读通知'
  if (kindFilter.value) return '该类型下暂无通知'
  return '暂无通知'
})

const kindDot = {
  assign: 'd-change',
  review: 'd-review',
  change: 'd-change',
  mention: 'd-done',
  system: 'd-todo',
  blocked: 'd-block',
  delegation: 'd-review',
}

/** 通知已读状态变化后通知顶栏刷新角标。 */
function emitUnread() {
  window.dispatchEvent(new CustomEvent('hesio:notifications-changed', { detail: { unread: unread.value } }))
}

/* ------------------------------ 通知实时事件与竞态控制 ------------------------------ */

function sameNoticeId(a, b) {
  return a === b || (a !== undefined && a !== null && b !== undefined && b !== null && String(a) === String(b))
}

function normalizeNotice(row) {
  if (!row || typeof row !== 'object') return null
  if (row.id === undefined || row.id === null) return null
  return { ...row, read: Boolean(row.read) }
}

/** 以 id 去重并归一化 read，避免重复行/字符串布尔值。 */
function normalizeNoticeList(items) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(items) ? items : []) {
    const row = normalizeNotice(raw)
    if (!row) continue
    const key = String(row.id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

/** 某行/全部已读是否在 sinceTick 之后收到过更新的 SSE 广播。 */
function rowTouchedByStream(id, sinceTick) {
  return (rowStreamTick.get(String(id)) || 0) > sinceTick || readAllStreamTick > sinceTick
}

function applyCreatedNotification(incoming) {
  const idx = notices.value.findIndex((it) => sameNoticeId(it.id, incoming.id))
  if (idx === -1) {
    const row = normalizeNotice(incoming)
    const knownRead = rowReadState.get(String(row.id))
    if (knownRead === true) {
      // 极端乱序：read 广播先于 created 到达时，以更新的已读状态为准
      row.read = true
      row.readAt = row.readAt ?? null
    } else if (knownRead === false) {
      row.read = false
      row.readAt = null
    }
    // 新通知未读且最新：直接置顶（符合后端未读优先/最新在前的排序）
    notices.value = [row, ...notices.value]
    return
  }
  const prev = notices.value[idx]
  const merged = { ...prev, ...incoming }
  if (prev.read && incoming.read !== true) {
    // 同 id 的重复/乱序 created 不得把已读行改回未读
    merged.read = true
    merged.readAt = prev.readAt ?? incoming.readAt ?? null
  } else {
    merged.read = Boolean(incoming.read ?? prev.read)
    if (merged.read) merged.readAt = merged.readAt ?? prev.readAt ?? null
  }
  notices.value = notices.value.map((it, i) => (i === idx ? merged : it))
}

function applyReadStateNotification(incoming, read) {
  const now = new Date().toISOString()
  notices.value = notices.value.map((it) => {
    if (!sameNoticeId(it.id, incoming.id)) return it
    return {
      ...it,
      ...incoming,
      read,
      readAt: read ? incoming.readAt || it.readAt || now : null,
    }
  })
}

/** 处理共享实时客户端广播：notification 做行级幂等更新；resync 触发列表对账。 */
function onStreamEvent(event) {
  if (!event || typeof event !== 'object') return
  if (event.type === 'resync') {
    requestReconcile()
    return
  }
  if (event.type !== 'notification') return

  streamTick += 1
  const tick = streamTick
  const incoming =
    event.notification && typeof event.notification === 'object' ? event.notification : null
  if (event.action === 'read-all') {
    readAllStreamTick = tick
    const now = new Date().toISOString()
    notices.value = notices.value.map((it) =>
      it.read ? it : { ...it, read: true, readAt: it.readAt || now },
    )
  } else if (incoming && incoming.id !== undefined && incoming.id !== null) {
    rowStreamTick.set(String(incoming.id), tick)
    if (event.action === 'created') {
      applyCreatedNotification(incoming)
    } else if (event.action === 'read' || event.action === 'unread') {
      rowReadState.set(String(incoming.id), event.action === 'read')
      applyReadStateNotification(incoming, event.action === 'read')
    }
  }
  emitUnread()
}

/** resync（ready/online/visible 等）时对账列表；若已有加载在途，合并为结束后的一次尾随加载。 */
function requestReconcile() {
  if (disposed) return
  if (notifLoading.value) {
    reconcileQueued = true
    return
  }
  loadNotifications()
}

/**
 * 拉取通知列表并对账：
 * - serial：只有最新一次 load 的响应可以写列表（新 load 覆盖旧 load）；
 * - snapshot.listVersion：请求期间收到 SSE / 本地成功变更，则丢弃本次旧列表并立即重新对账；
 * - snapshot 同时用于未读：若期间已有更权威的未读或本地确认结果，旧 unread 不覆盖新值。
 */
async function loadNotifications() {
  if (disposed) return
  const serial = ++loadSerial
  reconcileQueued = false
  const snapshot = realtime.captureSnapshot()
  notifLoading.value = true
  try {
    const data = await listNotifications({ limit: 50 })
    if (disposed || serial !== loadSerial) return
    if (snapshot.epoch !== realtime.state.epoch) return
    if (snapshot.listVersion !== realtime.state.listVersion) {
      // 旧响应：期间已有 SSE 事件或本地状态变更，丢弃并重新对账
      reconcileQueued = true
      return
    }
    notices.value = normalizeNoticeList(data?.items)
    realtime.applyUnreadSnapshot(data?.unread, snapshot)
    emitUnread()
  } catch (err) {
    if (disposed || serial !== loadSerial) return
    notifyError(err)
  } finally {
    if (serial === loadSerial) {
      if (reconcileQueued && !disposed) {
        reconcileQueued = false
        loadNotifications()
      } else {
        notifLoading.value = false
      }
    }
  }
}

/** 非实时连接时，本地操作成功后主动拉一次未读数（实时连接时由 SSE 权威 unread 更新）。 */
function reconcileUnreadAfterMutation() {
  if (realtime.state.status !== 'live') realtime.refreshUnread()
}

async function openNotice(n) {
  if (!n || pendingNoticeIds.has(n.id)) return
  if (!n.read) {
    const id = n.id
    const tickAtStart = streamTick
    const snapshot = realtime.captureSnapshot()
    pendingNoticeIds.add(id)
    try {
      const dto = await markNotificationRead(id)
      if (disposed) return
      if (snapshot.epoch === realtime.state.epoch && !rowTouchedByStream(id, tickAtStart)) {
        // 该行此后没有更新的 SSE 广播：应用服务端返回的 DTO（不手工加减未读数）
        realtime.noteLocalMutation()
        notices.value = notices.value.map((it) => {
          if (!sameNoticeId(it.id, id)) return it
          return {
            ...it,
            ...(dto && typeof dto === 'object' ? dto : {}),
            read: true,
            readAt: (dto && dto.readAt) || it.readAt || new Date().toISOString(),
          }
        })
      }
      reconcileUnreadAfterMutation()
      emitUnread()
    } catch (err) {
      if (!disposed) notifyError(err)
      return
    } finally {
      pendingNoticeIds.delete(id)
    }
  }
  if (n.linkTo) router.push(n.linkTo)
}

/** FR-11：把已读通知标回未读——只影响通知状态，不改变事项。 */
async function markNoticeUnread(n) {
  if (!n || !n.read || pendingNoticeIds.has(n.id)) return
  const id = n.id
  const tickAtStart = streamTick
  const snapshot = realtime.captureSnapshot()
  pendingNoticeIds.add(id)
  try {
    const dto = await markNotificationUnread(id)
    if (disposed) return
    if (snapshot.epoch === realtime.state.epoch && !rowTouchedByStream(id, tickAtStart)) {
      realtime.noteLocalMutation()
      notices.value = notices.value.map((it) => {
        if (!sameNoticeId(it.id, id)) return it
        return {
          ...it,
          ...(dto && typeof dto === 'object' ? dto : {}),
          read: false,
          readAt: null,
        }
      })
    }
    reconcileUnreadAfterMutation()
    emitUnread()
    notifySuccess('已标记为未读')
  } catch (err) {
    if (!disposed) notifyError(err)
  } finally {
    pendingNoticeIds.delete(id)
  }
}

async function markAll() {
  if (markingAll.value) return
  const snapshot = realtime.captureSnapshot()
  const tickAtStart = streamTick
  const ids = new Set(notices.value.map((it) => String(it.id)))
  markingAll.value = true
  try {
    const data = await markAllNotificationsRead()
    if (disposed) return
    if (snapshot.epoch !== realtime.state.epoch) return
    // 仅在请求期间没有更新的 SSE/本地变更时，才把未读确认为 0（SSE read-all 到达时已是 0）
    const appliedZero = realtime.applyLocalUnread(0, snapshot)
    let changed = false
    const next = notices.value.map((it) => {
      // 只标记发起请求时已加载的行；期间新到的 created 行由后续 SSE read-all 决定
      if (!ids.has(String(it.id)) || it.read) return it
      if (rowTouchedByStream(it.id, tickAtStart)) return it
      changed = true
      return { ...it, read: true, readAt: it.readAt || new Date().toISOString() }
    })
    if (changed) {
      notices.value = next
      realtime.noteLocalMutation()
    }
    if (!appliedZero && readAllStreamTick <= tickAtStart && realtime.state.status !== 'live') {
      realtime.refreshUnread()
    }
    unreadOnly.value = false
    emitUnread()
    notifySuccess(`已将 ${data?.updated ?? 0} 条通知标记为已读`)
  } catch (err) {
    if (!disposed) notifyError(err)
  } finally {
    markingAll.value = false
  }
}

function formatAt(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

/* ------------------------------ FR-11 通知订阅 ------------------------------ */

const subPanel = ref(null)
const subLoading = ref(false)
const subSaving = ref(false)
const subKinds = ref([])
const subProjects = ref([])
const subProjectId = ref('')
const subDraft = ref({})
const subError = ref('')
const subSavedAt = ref('')

const subProject = computed(() => subProjects.value.find((p) => p.projectId === subProjectId.value) || null)
const subDirty = computed(() => {
  const current = subProject.value
  if (!current) return false
  return (subKinds.value.length ? subKinds.value : fallbackKinds).some(
    (k) => (current.kinds?.[k.key] !== false) !== (subDraft.value[k.key] !== false),
  )
})
const subOffCount = computed(() =>
  (subKinds.value.length ? subKinds.value : fallbackKinds).filter((k) => subDraft.value[k.key] === false).length,
)

const kindChoices = computed(() => [
  { key: '', label: '全部类型' },
  ...(subKinds.value.length ? subKinds.value : fallbackKinds),
])

function kindLabel(kind) {
  const list = subKinds.value.length ? subKinds.value : fallbackKinds
  return list.find((k) => k.key === kind)?.label || kind
}

function roleLabel(role) {
  return { owner: '负责人', member: '成员', viewer: '只读' }[role] || role || ''
}

function syncDraftFromSelected() {
  const p = subProject.value
  subDraft.value = p ? { ...p.kinds } : {}
  subError.value = ''
  subSavedAt.value = ''
}

async function loadSubscriptions() {
  subLoading.value = true
  subError.value = ''
  try {
    const data = await getNotificationSubscriptions()
    subKinds.value = Array.isArray(data?.kinds) ? data.kinds : []
    subProjects.value = Array.isArray(data?.projects) ? data.projects : []
    if (!subProjects.value.some((p) => p.projectId === subProjectId.value)) {
      subProjectId.value = subProjects.value[0]?.projectId || ''
    }
    syncDraftFromSelected()
  } catch (err) {
    subError.value = err?.message || '加载订阅设置失败'
    notifyError(err)
  } finally {
    subLoading.value = false
  }
}

function toggleSubKind(key) {
  const next = subDraft.value[key] !== false
  subDraft.value = { ...subDraft.value, [key]: !next }
  subError.value = ''
  subSavedAt.value = ''
}

function resetSubDraft() {
  syncDraftFromSelected()
}

async function saveSubscriptions() {
  const project = subProject.value
  if (!project || subSaving.value) return
  const kinds = {}
  for (const k of subKinds.value.length ? subKinds.value : fallbackKinds) {
    kinds[k.key] = subDraft.value[k.key] !== false
  }
  subSaving.value = true
  subError.value = ''
  try {
    const data = await saveNotificationSubscriptions(project.projectId, kinds)
    if (Array.isArray(data?.kinds)) subKinds.value = data.kinds
    if (data?.project) {
      subProjects.value = subProjects.value.map((p) =>
        p.projectId === data.project.projectId ? data.project : p,
      )
      subDraft.value = { ...data.project.kinds }
    }
    subSavedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    notifySuccess(`已保存「${project.name}」的通知订阅`)
  } catch (err) {
    subError.value = err?.message || '保存订阅失败'
    notifyError(err)
  } finally {
    subSaving.value = false
  }
}

function scrollToSubscriptions() {
  subPanel.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/* ------------------------------ 顶栏入口定位 ------------------------------ */

const notifPanel = ref(null)
const notifFocus = ref(false)
let notifTimer = null

function focusSearch() {
  qInput.value?.focus()
  qInput.value?.select?.()
}

function focusNotifications() {
  const el = notifPanel.value
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  notifFocus.value = true
  if (notifTimer) clearTimeout(notifTimer)
  notifTimer = setTimeout(() => {
    notifFocus.value = false
    notifTimer = null
  }, 1800)
}

function onQueryEntry() {
  if (route.query.panel === 'notifications') {
    setTimeout(focusNotifications, 120)
  }
  if (route.query.focus === '1') {
    nextTick(focusSearch)
  }
}

// 订阅共享实时客户端的事件（resync / notification）；订阅本身不建立新连接。
const stopStreamEvents = realtime.subscribe(onStreamEvent)

onMounted(() => {
  loadNotifications()
  loadSubscriptions()
  if (q.value.trim()) runSearch()
  onQueryEntry()
  window.addEventListener('hesio:focus-search', focusSearch)
  window.addEventListener('hesio:focus-notifications', focusNotifications)
})

onBeforeUnmount(() => {
  disposed = true
  loadSerial += 1
  reconcileQueued = false
  stopStreamEvents()
  pendingNoticeIds.clear()
  window.removeEventListener('hesio:focus-search', focusSearch)
  window.removeEventListener('hesio:focus-notifications', focusNotifications)
  if (notifTimer) clearTimeout(notifTimer)
})

watch(
  () => route.query.panel,
  (panel) => {
    if (panel === 'notifications') focusNotifications()
  },
)
watch(
  () => route.query.focus,
  (focus) => {
    if (focus === '1') focusSearch()
  },
)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1 class="page-title">搜索与通知</h1>
        <p class="page-sub">一次搜索覆盖事项、讨论、变更、项目资料与成员；通知可标为已读/未读，并按项目订阅六类事件（含阻塞提醒），只展示你有权查看的内容。</p>
      </div>
      <div class="page-actions">
        <button class="btn" :disabled="notifLoading" @click="loadNotifications">
          <Icon name="refresh" :size="14" />
          刷新通知
        </button>
      </div>
    </div>

    <form class="searchbox" @submit.prevent="runSearch">
      <Icon name="search" :size="16" class="sb-icon" />
      <input
        ref="qInput"
        v-model="q"
        class="sb-input"
        placeholder="搜索事项、讨论、变更、项目资料、成员…（回车搜索）"
        autocomplete="off"
      />
      <span class="sb-kbd num">Enter</span>
      <button class="btn btn--sm btn--primary" type="submit" :disabled="searching">
        {{ searching ? '搜索中…' : '搜索' }}
      </button>
    </form>

    <div class="cols">
      <div class="main">
        <div class="scopes">
          <button
            v-for="s in scopes"
            :key="s.key"
            class="chip"
            :class="{ 'is-on': scope === s.key }"
            @click="scope = s.key"
          >
            {{ s.label }}
            <span v-if="scopeCount(s.key)" class="scope-n num">{{ scopeCount(s.key) }}</span>
          </button>
          <span class="scope-count">
            {{ searched ? `共 ${total} 条结果` : '输入关键词开始搜索' }}
          </span>
        </div>

        <p v-if="hiddenCount" class="hidden-banner">
          <Icon name="lock" :size="13" />
          另有 {{ hiddenCount }} 条结果位于你无权查看的项目，已按权限隐藏。
        </p>
        <p v-if="searchError" class="hidden-banner hidden-banner--error">
          <Icon name="alert" :size="13" />
          {{ searchError }}
        </p>

        <section class="panel">
          <div class="panel-body panel-body--flush">
            <div v-if="searching" class="state-panel">正在搜索「{{ q }}」…</div>

            <template v-else-if="searched">
              <div v-for="g in groups" :key="g.key" class="group">
                <header class="group-head">
                  <span>{{ g.label }}</span>
                  <span class="group-count num">{{ g.items.length }}</span>
                </header>

                <template v-if="g.key === 'matters'">
                  <router-link v-for="hit in g.items" :key="hit.id" class="hit" :to="itemLink(hit)">
                    <span class="hit-type">事项</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span class="hit-code num">{{ hit.code }}</span>
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">
                        {{ hit.projectName }} · {{ hit.status }}
                        <template v-if="hit.owner"> · 负责人 {{ hit.owner.name }}</template>
                      </div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'discussions'">
                  <router-link
                    v-for="hit in g.items"
                    :key="hit.id"
                    class="hit"
                    :to="discussionLink(hit)"
                  >
                    <span class="hit-type">讨论</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">
                        {{ hit.messageCount }} 条消息
                        <template v-if="hit.author"> · 发起人 {{ hit.author.name }}</template>
                        · {{ hit.status === 'closed' ? '已关闭' : '进行中' }}
                      </div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'changes'">
                  <router-link v-for="hit in g.items" :key="hit.id" class="hit" :to="changeLink(hit)">
                    <span class="hit-type">变更</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span class="hit-code num">{{ hit.code }}</span>
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">{{ hit.projectName }} · {{ hit.status }}</div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'resources'">
                  <router-link v-for="hit in g.items" :key="hit.id" class="hit" :to="resourceLink(hit)">
                    <span class="hit-type">资料</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                        <span class="hit-code">{{ hit.kindLabel }}</span>
                      </div>
                      <div class="hit-path">{{ hit.projectName }}</div>
                      <div v-if="hit.summary" class="hit-path hit-resource-summary">
                        {{ hit.summary }}
                      </div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'people'">
                  <div v-for="hit in g.items" :key="hit.id" class="hit hit--static">
                    <span class="hit-type">成员</span>
                    <PersonAvatar :name="hit.name" :size="26" />
                    <div class="hit-main">
                      <div class="hit-title">
                        <span>
                          <template v-for="(seg, i) in segments(hit.name)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                        <span class="hit-code">{{ hit.type === 'agent' ? 'AI 协作成员' : '成员' }}</span>
                      </div>
                      <div class="hit-path">{{ hit.title || hit.email || hit.username }}</div>
                    </div>
                  </div>
                </template>
              </div>

              <div v-if="!total" class="empty">
                <Icon name="search" :size="20" />
                <p>没有匹配「{{ q }}」的结果，换个关键词或切换范围试试。</p>
              </div>
            </template>

            <div v-else class="init">
              <Icon name="search" :size="22" />
              <p>输入关键词后回车，搜索事项标题/编号、讨论与消息内容、成员、变更申请。</p>
              <p class="init-sub">结果按项目权限过滤；无权项目只计入隐藏数量，不返回内容。</p>
            </div>
          </div>
        </section>

        <div class="tip">
          <Icon name="sparkle" :size="13" />
          搜索结果由服务端统一判定权限，归档项目的内容仍可检索但不可编辑。
        </div>
      </div>

      <!-- 通知 -->
      <aside ref="notifPanel" class="side">
        <section
          class="panel"
          :class="{ 'is-focus': notifFocus }"
          data-notifications-panel
          :data-stream-status="streamStatus"
          :data-unread="unread"
        >
          <header class="panel-head nt-head">
            <div class="nt-head-main">
              <h3 class="panel-title">
                事件与通知
                <span class="badge num">{{ unread }}</span>
              </h3>
              <span
                class="nt-stream"
                :class="`is-${streamStatus}`"
                :data-stream-state="streamStatus"
                role="status"
                aria-live="polite"
                :title="streamStatusTitle"
              >
                <i class="nt-stream-dot" aria-hidden="true" />{{ streamStatusText }}
              </span>
            </div>
            <div class="nt-head-actions">
              <button class="link-btn" type="button" @click="scrollToSubscriptions">订阅设置</button>
              <button class="link-btn" type="button" :disabled="!unread || markingAll" @click="markAll">全部已读</button>
            </div>
          </header>
          <div class="seg-seg nt-seg">
            <button class="chip" type="button" :class="{ 'is-on': !unreadOnly }" @click="unreadOnly = false">全部</button>
            <button class="chip" type="button" :class="{ 'is-on': unreadOnly }" @click="unreadOnly = true">未读 {{ unread }}</button>
            <select v-model="kindFilter" class="chip nt-kind-select" aria-label="按通知类型筛选">
              <option v-for="k in kindChoices" :key="k.key" :value="k.key">{{ k.label }}</option>
            </select>
          </div>
          <div class="panel-body panel-body--flush nt-list">
            <div v-if="notifLoading && !notices.length" class="state-panel state-panel--sm">加载通知…</div>
            <div
              v-for="n in noticeList"
              :key="n.id"
              class="nt-row"
              :class="{ 'is-unread': !n.read, 'is-pending': pendingNoticeIds.has(n.id) }"
              :data-kind="n.kind"
              :data-read="n.read ? '1' : '0'"
              :data-notification-id="n.id"
              :data-pending="pendingNoticeIds.has(n.id) ? '1' : '0'"
            >
              <button
                class="nt nt--btn"
                type="button"
                :disabled="pendingNoticeIds.has(n.id)"
                @click="openNotice(n)"
              >
                <span class="nt-dot" :class="kindDot[n.kind] || 'd-todo'" />
                <div class="nt-main">
                  <div class="nt-title">{{ n.title }}</div>
                  <div v-if="n.detail" class="nt-detail">{{ n.detail }}</div>
                  <div class="nt-at">
                    <span class="nt-kind">{{ kindLabel(n.kind) }}</span>
                    · {{ formatAt(n.createdAt) }}
                  </div>
                </div>
              </button>
              <button
                v-if="n.read"
                class="nt-unread-btn"
                type="button"
                :disabled="pendingNoticeIds.has(n.id)"
                :aria-label="`将「${n.title}」标为未读`"
                @click="markNoticeUnread(n)"
              >标为未读</button>
            </div>
            <div v-if="!notifLoading && !noticeList.length" class="state-panel state-panel--sm">
              {{ noticeEmptyText }}
            </div>
          </div>
        </section>

        <section ref="subPanel" class="panel sub-panel">
          <header class="panel-head">
            <h3 class="panel-title">
              通知订阅
              <span class="sub-state" :class="{ 'is-dirty': subDirty }">{{ subDirty ? '有未保存更改' : '已同步' }}</span>
            </h3>
            <button class="link-btn" type="button" :disabled="subLoading" @click="loadSubscriptions">刷新</button>
          </header>
          <div v-if="subLoading && !subProjects.length" class="state-panel state-panel--sm">加载订阅设置…</div>
          <div v-else-if="!subProjects.length" class="state-panel state-panel--sm">
            加入项目后，可按项目设置要接收的通知类型
          </div>
          <div v-else class="panel-body sub-body">
            <label class="sub-row" for="sub-project">
              <span class="label">项目</span>
              <select
                id="sub-project"
                v-model="subProjectId"
                class="input sub-project"
                :disabled="subSaving"
                @change="syncDraftFromSelected"
              >
                <option v-for="p in subProjects" :key="p.projectId" :value="p.projectId">
                  {{ p.name }}{{ p.status === 'archived' ? '（已归档）' : '' }} · {{ roleLabel(p.role) }}
                </option>
              </select>
            </label>
            <p class="sub-note">
              关闭某类事件后，该项目不再为你生成这类通知；已产生的通知仍保留。已读只影响通知本身，不代表事项完成。
            </p>
            <div class="sub-switches">
              <label
                v-for="k in (subKinds.length ? subKinds : fallbackKinds)"
                :key="k.key"
                class="switch-row sub-switch"
                :class="{ 'is-off': subDraft[k.key] === false }"
              >
                <input
                  type="checkbox"
                  :checked="subDraft[k.key] !== false"
                  :disabled="subSaving"
                  :aria-label="`接收「${k.label}」通知`"
                  :data-kind="k.key"
                  @change="toggleSubKind(k.key)"
                />
                <span class="switch-ui" aria-hidden="true"></span>
                <span class="switch-text">
                  {{ k.label }}
                  <em v-if="k.description">{{ k.description }}</em>
                </span>
              </label>
            </div>
            <p v-if="subError" class="sub-error" role="alert">
              <Icon name="alert" :size="12" />
              {{ subError }}
            </p>
            <p v-else-if="subSavedAt" class="sub-ok" role="status">
              <Icon name="check" :size="12" />
              订阅已保存于 {{ subSavedAt }} · 本项目的 {{ subOffCount }} 类通知已暂停
            </p>
            <p v-else-if="subDirty" class="sub-dirty">有未保存的更改，保存后新的通知才会按新订阅分发。</p>
            <p v-if="subProject && subProject.updatedAt" class="sub-meta">
              上次保存：{{ formatAt(subProject.updatedAt) }} · 已暂停 {{ subProject.pausedKinds?.length || 0 }} 类
            </p>
            <div class="sub-actions">
              <button class="btn btn--sm btn--primary" type="button" :disabled="subSaving || !subDirty" @click="saveSubscriptions">
                {{ subSaving ? '保存中…' : '保存订阅' }}
              </button>
              <button class="btn btn--sm" type="button" :disabled="subSaving || !subDirty" @click="resetSubDraft">撤销更改</button>
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">最近搜索</h3>
          </header>
          <div class="panel-body">
            <div class="recent">
              <span
                v-for="t in ['登录态', '验收条件', '依赖', '阻塞', '内测']"
                :key="t"
                class="chip"
                @click="pickRecent(t)"
              >{{ t }}</span>
            </div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.searchbox {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  padding: 0 8px 0 16px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sb-icon {
  color: var(--txt-3);
}

.sb-input {
  flex: 1 1 auto;
  height: 100%;
  font-size: 14px;
  color: var(--txt);
}

.sb-input::placeholder {
  color: var(--txt-3);
}

.sb-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  color: var(--txt-3);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.scopes {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.scope-n {
  margin-left: 4px;
  font-size: 10px;
  opacity: 0.7;
}

.scope-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
}

.hidden-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 13px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  background: var(--bg-sunken);
  font-size: 11.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.hidden-banner--error {
  border-style: solid;
  border-color: var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-sunken);
  font-size: 11px;
  letter-spacing: 0.04em;
  color: var(--txt-3);
}

.group-count {
  font-size: 10.5px;
}

.hit {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
  color: inherit;
}

.hit:hover {
  background: var(--bg-hover);
}

.hit--static {
  cursor: default;
}

.hit--static:hover {
  background: transparent;
}

.hit-type {
  flex: 0 0 auto;
  width: 40px;
  font-size: 10.5px;
  color: var(--txt-3);
  white-space: nowrap;
}

.hit-main {
  flex: 1 1 auto;
  min-width: 0;
}

.hit-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--txt);
  min-width: 0;
}

.hit-code {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.hl {
  font-style: normal;
  color: var(--brand-hover);
  background: var(--brand-soft);
  border-radius: 2px;
  padding: 0 1px;
}

.hit-path {
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}

.hit-resource-summary {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hit-go {
  color: var(--txt-3);
  flex: 0 0 auto;
}

.tip {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.init {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 46px 24px;
  color: var(--txt-3);
  font-size: 12.5px;
  text-align: center;
}

.init-sub {
  font-size: 11px;
  opacity: 0.8;
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 34px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--sm {
  padding: 22px 16px;
  font-size: 11.5px;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.side > * {
  flex: 0 0 auto;
}

.side .panel-body--flush {
  max-height: 330px;
  overflow-y: auto;
}

.badge {
  margin-left: 6px;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.link-btn {
  font-size: 11px;
  color: var(--brand);
}

.link-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.side .panel {
  transition: border-color var(--dur-md) var(--ease), box-shadow var(--dur-md) var(--ease);
}

.side .panel.is-focus {
  border-color: var(--brand);
  box-shadow: 0 0 0 1px var(--brand);
}

.seg-seg {
  display: flex;
  gap: 7px;
  padding: 0 16px 12px;
}

.nt-seg {
  align-items: center;
  flex-wrap: wrap;
}

.nt-kind-select {
  margin-left: auto;
  height: 26px;
  padding: 0 7px;
  font-size: 11px;
  color: var(--txt-2);
}

.nt-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.nt-head {
  align-items: flex-start;
  flex-wrap: wrap;
  row-gap: 6px;
}

.nt-head-main {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}

/* 实时连接状态：小号低对比文字，不抢通知内容的视觉层级 */
.nt-stream {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--txt-3);
  white-space: nowrap;
}

.nt-stream-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--txt-3);
  flex: 0 0 auto;
}

.nt-stream.is-live {
  color: var(--ok-fg);
}

.nt-stream.is-live .nt-stream-dot {
  background: var(--ok-fg);
}

.nt-stream.is-reconnecting,
.nt-stream.is-offline {
  color: var(--warn-fg);
}

.nt-stream.is-reconnecting .nt-stream-dot,
.nt-stream.is-offline .nt-stream-dot {
  background: var(--warn-fg);
}

.nt-row {
  display: flex;
  align-items: flex-start;
  border-bottom: 1px solid var(--line);
}

.nt-row.is-unread {
  background: var(--hairline);
}

.nt {
  display: flex;
  flex: 1 1 auto;
  gap: 11px;
  min-width: 0;
  width: auto;
  padding: 12px 16px;
  background: transparent;
  text-align: left;
}

.nt--btn {
  cursor: pointer;
}

.nt--btn:hover {
  background: var(--bg-hover);
}

.nt--btn:disabled,
.nt-unread-btn:disabled {
  cursor: progress;
  opacity: 0.6;
}

.nt-unread-btn {
  flex: 0 0 auto;
  align-self: center;
  margin: 0 10px 0 0;
  padding: 4px 7px;
  border-radius: var(--r-xs);
  font-size: 10.5px;
  color: var(--brand);
  white-space: nowrap;
}

.nt-unread-btn:hover {
  background: var(--bg-hover);
}

.nt-dot {
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.d-block {
  background: var(--st-block-fg);
}

.d-review {
  background: var(--st-review-fg);
}

.d-change {
  background: var(--st-doing-fg);
}

.d-done {
  background: var(--st-done-fg);
}

.d-todo {
  background: var(--st-todo-fg);
}

.nt-main {
  min-width: 0;
}

.nt-title {
  font-size: 12px;
  color: var(--txt);
}

.nt-detail {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.nt-at {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--txt-3);
  opacity: 0.8;
}

.nt-at .nt-kind {
  font-weight: 500;
  color: var(--txt-2);
}

.sub-state {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  font-size: 10px;
  font-weight: 400;
  color: var(--txt-3);
}

.sub-state.is-dirty {
  border-color: var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-fg);
}

.sub-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sub-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sub-project {
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: var(--r-sm, 6px);
  font-size: 12px;
}

.sub-note {
  font-size: 11px;
  line-height: 1.65;
  color: var(--txt-3);
}

.sub-switches {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}

.sub-switch.is-off .switch-text {
  color: var(--txt-3);
}

.switch-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
}

.switch-row input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.switch-ui {
  position: relative;
  flex: 0 0 auto;
  width: 32px;
  height: 18px;
  margin-top: 1px;
  border: 1px solid var(--line-2);
  border-radius: 999px;
  background: var(--bg-card-2);
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.switch-ui::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--txt-3);
  transition: transform var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.switch-row input:checked + .switch-ui {
  background: var(--brand);
  border-color: var(--brand);
}

.switch-row input:checked + .switch-ui::after {
  transform: translateX(14px);
  background: var(--txt-inverse);
}

.switch-row input:focus-visible + .switch-ui {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 25%, transparent);
}

.switch-row input:disabled ~ * {
  opacity: 0.6;
  cursor: not-allowed;
}

.switch-text {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--txt);
}

.switch-text em {
  display: block;
  margin-top: 2px;
  font-style: normal;
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-3);
}

.sub-error,
.sub-ok,
.sub-dirty,
.sub-meta {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 11px;
  line-height: 1.6;
}

.sub-error {
  color: var(--warn-fg);
}

.sub-ok {
  color: var(--ok-fg);
}

.sub-dirty {
  color: var(--warn-fg);
}

.sub-meta {
  color: var(--txt-3);
}

.sub-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.recent {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.recent .chip {
  cursor: pointer;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
