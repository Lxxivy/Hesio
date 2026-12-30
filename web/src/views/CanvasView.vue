<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useAuth } from '@/composables/useAuth'
import { notifyError, notifySuccess } from '@/composables/useToast'
import { canvasApi, itemsApi, projectsApi } from '@/api'

/**
 * 项目自由画布（FR-06 第 5 视图）。
 *
 * - 画布只是展示层：item 节点实时反映工作事项业务数据（标题/状态/负责人/截止/阻塞/依赖数），
 *   拖拽只保存 x/y 坐标；资料卡（note）用来整理文档、链接、参考说明，不进入事项列表或依赖图。
 * - 布局保存在服务端（canvas_nodes），团队成员共享同一张画布；viewer 与归档项目只读。
 * - 公共筛选（负责人 / 类型 / 阶段 / 仅我负责 / 有阻塞 / 检索词）走 URL query，与看板、时间轴、
 *   关系图、列表共享；筛选只作用于工作事项节点，资料卡保持原位。缩放比例是本机视图配置。
 */
const route = useRoute()
const router = useRouter()
const auth = useAuth()
const me = computed(() => auth.user.value)

const projectId = computed(() => String(route.params.projectId || 'hesio'))
const project = ref(null)
const items = ref([])
const nodes = ref([])
const loading = ref(true)
const loadError = ref('')
let loadSeq = 0

const TYPE_LABEL = { task: '任务', issue: '问题', decision: '决策', milestone: '里程碑' }
const TYPE_KEYS = ['task', 'issue', 'decision', 'milestone']
const STATUS_RANK = { todo: 0, doing: 1, review: 2, done: 3, draft: 4 }
const COLOR_OPTIONS = [
  { id: 'slate', name: '石墨' },
  { id: 'amber', name: '琥珀' },
  { id: 'blue', name: '雾蓝' },
  { id: 'green', name: '松绿' },
  { id: 'rose', name: '玫瑰' },
  { id: 'violet', name: '紫藤' },
]
const NODE_WIDTH = 252
const GRID_X = 288
const GRID_Y = 208
const GRID_START = 48
const MAX_X = 3740
const MAX_Y = 3720

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/* ---------- URL 公共筛选（与列表/看板/时间轴/关系图共享） ---------- */
function qStr(key) {
  const value = route.query[key]
  if (Array.isArray(value)) return String(value[0] ?? '').trim()
  return String(value ?? '').trim()
}

const ownerFilter = computed(() => qStr('owner'))
const typeFilter = computed(() => (TYPE_KEYS.includes(qStr('type')) ? qStr('type') : ''))
const stageFilter = computed(() => qStr('stage'))
const blockedOnly = computed(() => qStr('blocked') === '1')
const onlyMine = computed(() => Boolean(me.value?.id) && ownerFilter.value === me.value.id)
const keyword = ref(qStr('q'))
let keywordTimer = null

const hasFilters = computed(
  () =>
    Boolean(ownerFilter.value || typeFilter.value || stageFilter.value || keyword.value.trim() || qStr('q')) ||
    blockedOnly.value ||
    qStr('mine') === '1',
)

function sameQuery(a, b) {
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  return ak.every((key) => String(a[key] ?? '') === String(b[key] ?? ''))
}

function setQuery(patch) {
  const next = { ...route.query }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') delete next[key]
    else next[key] = String(value)
  }
  if (sameQuery(next, route.query)) return
  router.replace({ path: route.path, query: next }).catch(() => {})
}

function toggleMine() {
  setQuery({ owner: onlyMine.value ? null : me.value?.id || null, mine: null })
}

function toggleBlocked() {
  setQuery({ blocked: blockedOnly.value ? null : '1' })
}

function clearFilters() {
  clearTimeout(keywordTimer)
  keywordTimer = null
  keyword.value = ''
  setQuery({ owner: null, type: null, stage: null, mine: null, blocked: null, q: null, new: null })
}

function onKeywordInput() {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(applyKeyword, 260)
}

function applyKeyword() {
  clearTimeout(keywordTimer)
  keywordTimer = null
  const next = keyword.value.trim()
  if (next === qStr('q')) return
  setQuery({ q: next || null })
}

watch(
  () => qStr('q'),
  (value) => {
    if (value !== keyword.value.trim()) keyword.value = value
  },
)

onBeforeUnmount(() => {
  clearTimeout(keywordTimer)
  endDragListeners()
})

/* ---------- 视图专属配置：缩放（本机） ---------- */
const zoom = ref(1)
const viewKey = computed(() => `hesio:canvas-view:${projectId.value}`)

function loadZoom() {
  zoom.value = 1
  try {
    const raw = localStorage.getItem(viewKey.value)
    const parsed = raw ? JSON.parse(raw) : null
    const value = Number(parsed?.zoom)
    if (Number.isFinite(value) && value >= 0.6 && value <= 1.4) zoom.value = Math.round(value * 20) / 20
  } catch {
    zoom.value = 1
  }
}

function zoomBy(delta) {
  zoom.value = Math.round(clamp(zoom.value + delta, 0.6, 1.4) * 20) / 20
}

function resetZoom() {
  zoom.value = 1
}

watch(zoom, (value) => {
  try {
    localStorage.setItem(viewKey.value, JSON.stringify({ zoom: value }))
  } catch {
    /* 隐私模式或配额已满时忽略，不影响使用 */
  }
})

/* ---------- 数据加载 ---------- */
const archived = computed(() => project.value?.status === 'archived' || serverArchived.value)
const serverArchived = ref(false)
const canWrite = computed(() => Boolean(project.value) && project.value.role !== 'viewer')
const canEdit = computed(() => canWrite.value && !archived.value)
const readOnlyReason = computed(() => {
  if (archived.value) return '项目已归档 · 画布只读'
  if (project.value && !canWrite.value) return '只读观察者 · 不能拖动或编辑画布'
  return ''
})

function normalizeNode(raw) {
  return {
    ...raw,
    x: Number(raw?.x) || 0,
    y: Number(raw?.y) || 0,
    z: Number(raw?.z) || 0,
    title: raw?.title || '',
    body: raw?.body || '',
    linkUrl: raw?.linkUrl || '',
    color: raw?.color || 'slate',
  }
}

async function fetchAllItems() {
  let current = 1
  let total = Infinity
  const collected = []
  while (collected.length < total && current <= 50) {
    const data = await itemsApi.listItems({ project: projectId.value, page: current, pageSize: 100 })
    const batch = Array.isArray(data?.items) ? data.items : []
    total = Number(data?.total ?? batch.length)
    collected.push(...batch)
    if (!batch.length) break
    current += 1
  }
  return collected
}

async function load() {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  try {
    const [projectData, itemList, canvas] = await Promise.all([
      projectsApi.getProject(projectId.value),
      fetchAllItems(),
      canvasApi.getCanvas(projectId.value),
    ])
    if (seq !== loadSeq) return
    project.value = projectData
    items.value = itemList
    nodes.value = Array.isArray(canvas?.nodes) ? canvas.nodes.map(normalizeNode) : []
    serverArchived.value = Boolean(canvas?.archived)
    saveError.value = ''
    lastSavedAt.value = 0
  } catch (error) {
    if (seq !== loadSeq) return
    loadError.value = error?.message || '画布加载失败'
    project.value = null
    items.value = []
    nodes.value = []
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/* ---------- 派生数据：事项实时业务字段 ---------- */
const itemById = computed(() => new Map(items.value.map((item) => [item.id, item])))

function itemData(node) {
  return itemById.value.get(node.itemId) || node.item || {}
}
function itemCode(node) {
  return itemData(node).code || '事项'
}
function itemTitle(node) {
  return itemData(node).title || node.title || '未命名事项'
}
function itemStatus(node) {
  return itemData(node).status || 'todo'
}
function itemType(node) {
  return itemData(node).type || 'task'
}
function itemOwner(node) {
  const data = itemData(node)
  return data.owner?.name || data.ownerName || node.item?.ownerName || '未指派'
}
function dueRaw(node) {
  return String(itemData(node).dueDate || '').trim()
}
function dueLabel(node) {
  const raw = dueRaw(node)
  return raw ? raw.slice(0, 10) : '未设截止'
}
function todayKey() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
const TODAY = todayKey()
function itemOverdue(node) {
  const status = itemStatus(node)
  const due = dueRaw(node).slice(0, 10)
  return (
    Boolean(due) &&
    status !== 'done' &&
    status !== 'draft' &&
    status !== 'cancelled' &&
    due < TODAY
  )
}
function itemBlocked(node) {
  const data = itemData(node)
  return Boolean(data.blocked || node.item?.blocked)
}
function itemTags(node) {
  const tags = itemData(node).tags
  return Array.isArray(tags) ? tags.filter((tag) => String(tag).trim()).slice(0, 2) : []
}
function depCount(node) {
  const deps = itemData(node).dependsOn
  return Array.isArray(deps) ? deps.length : 0
}

const ownerOptions = computed(() => {
  const seen = new Map()
  for (const member of project.value?.members || []) {
    if (member?.user?.id) seen.set(member.user.id, member.user.name || member.user.shortName || '成员')
  }
  if (ownerFilter.value && !seen.has(ownerFilter.value)) {
    const fallback = items.value.find((item) => item.owner?.id === ownerFilter.value)?.owner
    seen.set(ownerFilter.value, fallback?.name || ownerFilter.value)
  }
  return [...seen.entries()].map(([id, name]) => ({ id, name }))
})

const stageList = computed(() =>
  [...(project.value?.stages || [])].sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)),
)

function matchesKeyword(item) {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return true
  const haystack = [item.code, item.title, item.description, item.owner?.name, ...(Array.isArray(item.tags) ? item.tags : [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return haystack.includes(q)
}

function itemMatchesFilter(item) {
  if (!item) return true
  if (ownerFilter.value && item.owner?.id !== ownerFilter.value) return false
  if (typeFilter.value && item.type !== typeFilter.value) return false
  if (stageFilter.value && (item.stageId || item.stage?.id) !== stageFilter.value) return false
  if (blockedOnly.value && !item.blocked) return false
  return matchesKeyword(item)
}

/** 筛选只作用于工作事项节点；资料卡是画布私有资料，始终按原位显示。 */
const visibleNodes = computed(() =>
  nodes.value.filter((node) => (node.kind === 'note' ? true : itemMatchesFilter(itemById.value.get(node.itemId)))),
)
const hiddenItemCount = computed(() => {
  const shownItems = visibleNodes.value.filter((node) => node.kind === 'item').length
  const totalItems = nodes.value.filter((node) => node.kind === 'item').length
  return Math.max(0, totalItems - shownItems)
})

const placedItemIds = computed(() => new Set(nodes.value.filter((node) => node.kind === 'item').map((node) => node.itemId)))
const unplacedItems = computed(() => items.value.filter((item) => !placedItemIds.value.has(item.id)))
const placedCount = computed(() => nodes.value.filter((node) => node.kind === 'item').length)
const noteCount = computed(() => nodes.value.filter((node) => node.kind === 'note').length)

/* ---------- 世界尺寸与定位 ---------- */
const worldW = computed(() => {
  let max = 1120
  for (const node of nodes.value) max = Math.max(max, Math.round(node.x + NODE_WIDTH + 140))
  return max
})
const worldH = computed(() => {
  let max = 640
  for (const node of nodes.value) max = Math.max(max, Math.round(node.y + 280))
  return max
})
const scaledW = computed(() => Math.round(worldW.value * zoom.value))
const scaledH = computed(() => Math.round(worldH.value * zoom.value))

function nodeStyle(node) {
  return {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${NODE_WIDTH}px`,
    zIndex: draggingId.value === node.id ? 900 : 10 + (Number(node.z) || 0),
  }
}

/* ---------- 保存状态 ---------- */
const saving = ref(false)
const saveError = ref('')
const lastSavedAt = ref(0)
const busy = ref(false)

function clockOf(timestamp) {
  const d = new Date(timestamp)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}
const saveLabel = computed(() => {
  if (saving.value) return '保存中…'
  if (saveError.value) return '保存失败'
  if (lastSavedAt.value) return `已保存 ${clockOf(lastSavedAt.value)}`
  return '布局实时保存'
})
const saveIcon = computed(() => (saving.value ? 'refresh' : saveError.value ? 'alert' : 'check'))

/**
 * 提交坐标。失败时按 rollbacks 恢复拖动前的位置，并把原因与后续操作展示在画布上方。
 */
async function persistPositions(positions, rollbacks = []) {
  saving.value = true
  saveError.value = ''
  try {
    await canvasApi.updateCanvasLayout(projectId.value, positions)
    lastSavedAt.value = Date.now()
    return true
  } catch (error) {
    for (const item of rollbacks) {
      item.node.x = item.x
      item.node.y = item.y
    }
    const reason = error?.message || '网络异常'
    saveError.value = `布局保存失败：${reason}。${
      rollbacks.length ? '已恢复拖动前的位置，' : ''
    }请确认网络连接与项目编辑权限后重试。`
    notifyError('布局保存失败，已恢复原位')
    return false
  } finally {
    saving.value = false
  }
}

/* ---------- 拖拽（Pointer Events） ---------- */
const draggingId = ref(null)
let drag = null

function endDragListeners() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
}

function openItem(node) {
  if (!node?.itemId) return
  router.push(`/item/${encodeURIComponent(node.itemId)}`)
}

function onNodeEnter(node) {
  if (node.kind === 'item') openItem(node)
}

function onNodePointerDown(event, node) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (event.target.closest('a, button, input, textarea, select')) return
  if (!canEdit.value) return
  event.preventDefault()
  drag = {
    node,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    ox: node.x,
    oy: node.y,
    lastX: node.x,
    lastY: node.y,
    moved: false,
  }
  draggingId.value = node.id
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
}

function onPointerMove(event) {
  if (!drag) return
  if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return
  const dx = (event.clientX - drag.startX) / zoom.value
  const dy = (event.clientY - drag.startY) / zoom.value
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  drag.moved = true
  const nx = clamp(Math.round(drag.ox + dx), 0, MAX_X)
  const ny = clamp(Math.round(drag.oy + dy), 0, MAX_Y)
  drag.node.x = nx
  drag.node.y = ny
  drag.lastX = nx
  drag.lastY = ny
}

async function onPointerUp(event) {
  if (!drag) return
  if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return
  const d = drag
  drag = null
  draggingId.value = null
  endDragListeners()
  if (!d.moved) {
    if (d.node.kind === 'item') openItem(d.node)
    return
  }
  if (d.lastX === d.ox && d.lastY === d.oy) return
  const ok = await persistPositions([{ id: d.node.id, x: d.lastX, y: d.lastY }], [{ node: d.node, x: d.ox, y: d.oy }])
  if (ok) notifySuccess('位置已保存（仅调整展示布局）')
}

function onPointerCancel() {
  if (!drag) return
  const d = drag
  drag = null
  draggingId.value = null
  endDragListeners()
  d.node.x = d.ox
  d.node.y = d.oy
  if (d.moved) notifyError('拖动已取消，节点恢复原位')
}

/* ---------- 整理布局 / 放入事项 ---------- */
function codeCompare(a, b) {
  return String(a.code || '').localeCompare(String(b.code || ''), 'zh-CN', { numeric: true })
}

function nextFreeSlot() {
  const boxes = nodes.value.map((node) => ({
    x: node.x,
    y: node.y,
    w: NODE_WIDTH,
    h: node.kind === 'item' ? 156 : 196,
  }))
  const gap = 12
  for (let row = 0; row < 18; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const x = GRID_START + col * GRID_X
      const y = GRID_START + row * GRID_Y
      if (x + NODE_WIDTH > 3980 || y + 210 > 3980) continue
      const clash = boxes.some(
        (b) => x < b.x + b.w + gap && x + NODE_WIDTH + gap > b.x && y < b.y + b.h + gap && y + 210 + gap > b.y,
      )
      if (!clash) return { x, y }
    }
  }
  return { x: GRID_START, y: GRID_START }
}

async function arrangeNodes() {
  if (!canEdit.value || busy.value || saving.value) return
  const ordered = nodes.value.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'item' ? -1 : 1
    if (a.kind === 'item') {
      const rank = (STATUS_RANK[itemStatus(a)] ?? 9) - (STATUS_RANK[itemStatus(b)] ?? 9)
      if (rank) return rank
      return codeCompare(itemData(a), itemData(b))
    }
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  })
  const positions = []
  const rollbacks = []
  ordered.forEach((node, index) => {
    const nx = GRID_START + (index % 4) * GRID_X
    const ny = GRID_START + Math.floor(index / 4) * GRID_Y
    if (node.x === nx && node.y === ny) return
    positions.push({ id: node.id, x: nx, y: ny })
    rollbacks.push({ node, x: node.x, y: node.y })
    node.x = nx
    node.y = ny
  })
  if (!positions.length) {
    notifySuccess('画布已经按网格排列，无需整理')
    return
  }
  const ok = await persistPositions(positions, rollbacks)
  if (ok) notifySuccess(`已整理 ${positions.length} 个节点的位置（不改变任何业务属性）`)
}

async function placeItem(item) {
  if (!canEdit.value || busy.value) return
  busy.value = true
  saveError.value = ''
  try {
    const slot = nextFreeSlot()
    const node = await canvasApi.createCanvasNode(projectId.value, {
      kind: 'item',
      itemId: item.id,
      x: slot.x,
      y: slot.y,
    })
    nodes.value.push(normalizeNode(node))
    lastSavedAt.value = Date.now()
    notifySuccess(`${item.code || '事项'} 已放入画布`)
  } catch (error) {
    saveError.value = `放入画布失败：${error?.message || '请稍后重试'}。事项本身不受影响。`
    notifyError('放入画布失败')
  } finally {
    busy.value = false
  }
}

async function placeAll() {
  if (!canEdit.value || busy.value) return
  const pending = unplacedItems.value.slice()
  if (!pending.length) return
  busy.value = true
  saveError.value = ''
  let okCount = 0
  try {
    for (const item of pending) {
      const slot = nextFreeSlot()
      const node = await canvasApi.createCanvasNode(projectId.value, {
        kind: 'item',
        itemId: item.id,
        x: slot.x,
        y: slot.y,
      })
      nodes.value.push(normalizeNode(node))
      okCount += 1
    }
    lastSavedAt.value = Date.now()
    notifySuccess(`已把 ${okCount} 个工作事项放入画布`)
  } catch (error) {
    saveError.value = `放入画布中断（已放入 ${okCount} 项）：${error?.message || '请稍后重试'}。可点击重试继续放入剩余事项。`
    notifyError('部分事项未能放入画布')
  } finally {
    busy.value = false
  }
}

/* ---------- 资料卡新建 / 编辑 ---------- */
const noteForm = reactive({
  open: false,
  mode: 'create',
  nodeId: null,
  title: '',
  body: '',
  linkUrl: '',
  color: 'amber',
  error: '',
  saving: false,
})

function openCreateNote() {
  if (!canEdit.value) return
  Object.assign(noteForm, {
    open: true,
    mode: 'create',
    nodeId: null,
    title: '',
    body: '',
    linkUrl: '',
    color: 'amber',
    error: '',
    saving: false,
  })
}

function openEditNote(node) {
  if (!canEdit.value) return
  Object.assign(noteForm, {
    open: true,
    mode: 'edit',
    nodeId: node.id,
    title: node.title || '',
    body: node.body || '',
    linkUrl: node.linkUrl || '',
    color: node.color || 'slate',
    error: '',
    saving: false,
  })
}

function closeNoteForm() {
  if (noteForm.saving) return
  noteForm.open = false
  noteForm.error = ''
}

async function submitNote() {
  if (noteForm.saving) return
  const title = noteForm.title.trim()
  const body = noteForm.body.trim()
  const linkUrl = noteForm.linkUrl.trim()
  if (!title) {
    noteForm.error = '请填写资料卡标题'
    return
  }
  if (title.length > 80) {
    noteForm.error = '资料卡标题不能超过 80 个字符'
    return
  }
  if (body.length > 2000) {
    noteForm.error = '资料卡说明不能超过 2000 个字符'
    return
  }
  if (linkUrl && !/^https?:\/\/[^\s]+$/i.test(linkUrl)) {
    noteForm.error = '链接需以 http:// 或 https:// 开头，或留空'
    return
  }
  noteForm.saving = true
  noteForm.error = ''
  try {
    if (noteForm.mode === 'create') {
      const slot = nextFreeSlot()
      const created = await canvasApi.createCanvasNode(projectId.value, {
        kind: 'note',
        title,
        body,
        linkUrl,
        color: noteForm.color,
        x: slot.x,
        y: slot.y,
      })
      nodes.value.push(normalizeNode(created))
      notifySuccess('资料卡已创建并保存在画布上')
    } else {
      const updated = await canvasApi.updateCanvasNode(projectId.value, noteForm.nodeId, {
        title,
        body,
        linkUrl,
        color: noteForm.color,
      })
      const index = nodes.value.findIndex((node) => node.id === updated.id)
      if (index >= 0) nodes.value[index] = normalizeNode(updated)
      notifySuccess('资料卡已更新')
    }
    lastSavedAt.value = Date.now()
    noteForm.open = false
  } catch (error) {
    noteForm.error = `${error?.message || '保存失败'}。资料卡内容未变更，请修正后重试。`
  } finally {
    noteForm.saving = false
  }
}

/* ---------- 移出事项 / 删除资料卡 ---------- */
const removeTarget = ref(null)
const removeError = ref('')
const removing = ref(false)

function askRemove(node) {
  if (!canEdit.value) return
  removeError.value = ''
  removeTarget.value = node
}

function closeRemove() {
  if (removing.value) return
  removeTarget.value = null
  removeError.value = ''
}

async function confirmRemove() {
  const node = removeTarget.value
  if (!node || removing.value) return
  removing.value = true
  removeError.value = ''
  try {
    await canvasApi.deleteCanvasNode(projectId.value, node.id)
    nodes.value = nodes.value.filter((entry) => entry.id !== node.id)
    lastSavedAt.value = Date.now()
    removeTarget.value = null
    notifySuccess(node.kind === 'item' ? '已从画布移出，事项仍保留在项目中' : '资料卡已删除')
  } catch (error) {
    removeError.value = `${error?.message || '操作失败'}。节点仍保留在原位，请稍后重试。`
  } finally {
    removing.value = false
  }
}

/* ---------- 小工具 ---------- */
function linkText(url) {
  const raw = String(url || '')
  try {
    const parsed = new URL(raw)
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : ''
    const text = `${parsed.hostname}${path}`
    return text.length > 34 ? `${text.slice(0, 33)}…` : text
  } catch {
    return raw
  }
}

function shortTime(iso) {
  const time = Date.parse(iso || '')
  if (Number.isNaN(time)) return ''
  const d = new Date(time)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`
}

function typeLabel(type) {
  return TYPE_LABEL[type] || '事项'
}

function nodeAria(node) {
  if (node.kind === 'item') return `工作事项 ${itemCode(node)} ${itemTitle(node)}，按回车查看详情`
  return `资料卡 ${node.title || ''}`
}

function noteColorName(color) {
  return COLOR_OPTIONS.find((option) => option.id === color)?.name || '石墨'
}

/*
 * 项目切换时重置视图状态再加载。必须放在 setup 末尾注册：immediate 回调会同步执行，
 * 而它要清理的 drag / noteForm / removeTarget 等状态在文件后半段才声明（否则触发 TDZ）。
 */
watch(
  projectId,
  () => {
    endDragListeners()
    drag = null
    draggingId.value = null
    noteForm.open = false
    removeTarget.value = null
    loadZoom()
    load()
  },
  { immediate: true },
)
</script>

<template>
  <div class="page cv-page">
    <ArchivedNotice :status="archived ? 'archived' : (project?.status || '')" />
    <header class="page-head">
      <div>
        <div class="crumb-line">
          <span>{{ project?.name || '项目' }}</span>
          <i class="sep"></i>
          <span class="muted">
            {{ project?.currentStage?.name ? `${project.currentStage.name}阶段` : '未分阶段' }}
          </span>
        </div>
        <h1 class="page-title">自由画布</h1>
        <p class="page-sub">{{ project?.goal || '在自由画布上空间化整理工作事项、文档与资料；拖拽只改变展示位置' }}</p>
      </div>

      <div class="page-actions">
        <div v-if="project?.members?.length" class="avatars members">
          <PersonAvatar
            v-for="member in project.members.slice(0, 6)"
            :key="member.user.id"
            :name="member.user.name"
            :size="24"
          />
          <span v-if="project.members.length > 6" class="more-members num">+{{ project.members.length - 6 }}</span>
        </div>
        <span v-if="project && !canEdit" class="cv-readonly-tag">
          <Icon name="lock" :size="12" />
          {{ archived ? '归档只读' : '只读观察' }}
        </span>
        <button v-if="canEdit" type="button" class="btn btn--primary cv-add-note" @click="openCreateNote">
          <Icon name="plus" :size="14" />
          新建资料卡
        </button>
      </div>
    </header>

    <div v-if="loadError" class="note note--warn err-bar" role="alert">
      <Icon name="alert" :size="14" />
      <span>{{ loadError }}</span>
      <button class="btn btn--sm err-retry" @click="load">重试</button>
    </div>

    <div class="toolbar cv-toolbar">
      <ProjectViewTabs />

      <div class="filters cv-filters">
        <select
          class="chip select-chip cv-filter-owner"
          :value="ownerFilter"
          aria-label="按负责人筛选画布事项"
          @change="setQuery({ owner: $event.target.value || null, mine: null })"
        >
          <option value="">全部负责人</option>
          <option v-for="owner in ownerOptions" :key="owner.id" :value="owner.id">{{ owner.name }}</option>
        </select>
        <select
          class="chip select-chip cv-filter-type"
          :value="typeFilter"
          aria-label="按类型筛选画布事项"
          @change="setQuery({ type: $event.target.value || null })"
        >
          <option value="">全部类型</option>
          <option value="task">任务</option>
          <option value="issue">问题</option>
          <option value="decision">决策</option>
          <option value="milestone">里程碑</option>
        </select>
        <select
          class="chip select-chip cv-filter-stage"
          :value="stageFilter"
          aria-label="按阶段筛选画布事项"
          @change="setQuery({ stage: $event.target.value || null })"
        >
          <option value="">全部阶段</option>
          <option v-for="stage in stageList" :key="stage.id" :value="stage.id">{{ stage.name }}</option>
        </select>
        <button
          type="button"
          class="chip cv-filter-mine"
          :class="{ 'is-active': onlyMine }"
          :aria-pressed="onlyMine"
          @click="toggleMine"
        >
          仅我负责
        </button>
        <button
          type="button"
          class="chip cv-filter-blocked"
          :class="{ 'is-active': blockedOnly }"
          :aria-pressed="blockedOnly"
          @click="toggleBlocked"
        >
          有阻塞
        </button>
        <button v-if="hasFilters" type="button" class="chip cv-clear-filters" @click="clearFilters">清除筛选</button>
      </div>

      <div class="toolbar-right">
        <span class="toolbar-note num" aria-live="polite">
          {{ loading ? '加载中…' : `画布节点 ${nodes.length} · 当前显示 ${visibleNodes.length}` }}
        </span>
        <button type="button" class="btn btn--sm cv-refresh" :disabled="loading" title="重新加载画布与事项" @click="load">
          <Icon name="refresh" :size="13" :class="{ 'cv-spin': loading }" />
          刷新
        </button>
      </div>
    </div>

    <div v-if="saveError" class="note note--warn cv-alert" role="alert">
      <Icon name="alert" :size="14" />
      <span>{{ saveError }}</span>
      <button type="button" class="btn btn--sm cv-alert-close" @click="saveError = ''">知道了</button>
    </div>

    <div v-if="project" class="cv-controls">
      <label class="search-box cv-search">
        <Icon name="search" :size="14" />
        <input
          v-model="keyword"
          class="cv-search-input"
          type="search"
          placeholder="检索事项标题、编号、标签或负责人…"
          aria-label="检索画布上的事项"
          @input="onKeywordInput"
          @keydown.enter.prevent="applyKeyword"
        />
        <button v-if="keyword" type="button" class="search-clear" aria-label="清空检索" @click="clearFilters">
          <Icon name="x" :size="12" />
        </button>
      </label>

      <div class="cv-controls-right">
        <span v-if="!canEdit" class="cv-readonly">
          <Icon name="lock" :size="12" />
          {{ readOnlyReason }}
        </span>
        <span v-else class="cv-save" :class="{ 'is-saving': saving, 'is-error': Boolean(saveError) }" role="status" aria-live="polite">
          <Icon :name="saveIcon" :size="13" :class="{ 'cv-spin': saving }" />
          {{ saveLabel }}
        </span>
        <div class="segment cv-zoom" role="group" aria-label="画布缩放">
          <button type="button" class="seg-btn cv-zoom-out" aria-label="缩小画布" title="缩小" @click="zoomBy(-0.1)">−</button>
          <button type="button" class="seg-btn cv-zoom-val num" title="恢复 100%" @click="resetZoom">{{ Math.round(zoom * 100) }}%</button>
          <button type="button" class="seg-btn cv-zoom-in" aria-label="放大画布" title="放大" @click="zoomBy(0.1)">+</button>
        </div>
        <button
          v-if="canEdit"
          type="button"
          class="btn btn--sm cv-arrange"
          :disabled="!nodes.length || saving || busy"
          title="按状态与编号网格排列所有节点，仅调整展示坐标，不修改任何业务属性"
          @click="arrangeNodes"
        >
          <Icon name="grid" :size="13" />
          整理布局
        </button>
      </div>
    </div>

    <div v-if="!loading && project && unplacedItems.length" class="cv-tray" aria-label="未在画布上的工作事项">
      <span class="cv-tray-label">
        <Icon name="layers" :size="13" />
        未上画布
        <b class="num">{{ unplacedItems.length }}</b>
      </span>
      <div class="cv-tray-list">
        <button
          v-for="item in unplacedItems"
          :key="item.id"
          type="button"
          class="cv-tray-chip"
          :disabled="!canEdit || busy"
          :title="canEdit ? '点击放入画布（只增加展示节点，不修改事项）' : '只读：不能放入画布'"
          @click="placeItem(item)"
        >
          <span class="cv-tray-code num">{{ item.code }}</span>
          <span class="cv-tray-title">{{ item.title }}</span>
          <Icon v-if="canEdit" name="plus" :size="12" />
        </button>
      </div>
      <button
        v-if="canEdit && unplacedItems.length > 1"
        type="button"
        class="btn btn--sm cv-place-all"
        :disabled="busy"
        @click="placeAll"
      >
        <Icon name="plus" :size="13" />
        {{ busy ? '放入中…' : `全部放入（${unplacedItems.length}）` }}
      </button>
    </div>

    <section class="cv-shell" aria-label="自由画布工作区">
      <div v-if="loading" class="cv-state">
        <Icon name="refresh" :size="18" class="cv-spin" />
        <span>正在加载画布…</span>
      </div>
      <div v-else-if="!project" class="cv-state cv-state--err">
        <Icon name="alert" :size="18" />
        <span>{{ loadError || '画布暂不可用' }}</span>
      </div>
      <div v-else class="cv-viewport">
        <div class="cv-zoom-box" :style="{ width: `${scaledW}px`, height: `${scaledH}px` }">
          <div
            class="cv-world"
            :style="{ width: `${worldW}px`, height: `${worldH}px`, transform: `scale(${zoom})` }"
          >
            <article
              v-for="node in visibleNodes"
              :key="node.id"
              class="cv-node"
              :class="[
                node.kind === 'item' ? 'cv-node--item' : `cv-node--note cv-note-${node.color || 'slate'}`,
                {
                  'is-editable': canEdit,
                  'is-dragging': draggingId === node.id,
                },
              ]"
              :style="nodeStyle(node)"
              :data-node-id="node.id"
              :data-kind="node.kind"
              :data-item-id="node.itemId || ''"
              :data-x="node.x"
              :data-y="node.y"
              :data-color="node.kind === 'note' ? node.color : ''"
              tabindex="0"
              :aria-label="nodeAria(node)"
              @pointerdown="onNodePointerDown($event, node)"
              @keydown.enter.prevent="onNodeEnter(node)"
            >
              <!-- 工作事项节点：业务数据实时取自事项 -->
              <template v-if="node.kind === 'item'">
                <header class="cv-item-head">
                  <span class="cv-grip" aria-hidden="true">
                    <Icon name="more" :size="13" />
                  </span>
                  <span class="cv-code num">{{ itemCode(node) }}</span>
                  <span class="cv-type-tag" :class="'is-' + itemType(node)">{{ typeLabel(itemType(node)) }}</span>
                  <span class="cv-spacer"></span>
                  <StatusPill :status="itemStatus(node)" dot />
                  <button
                    v-if="canEdit"
                    type="button"
                    class="cv-icon-btn cv-remove-item"
                    title="从画布移出（不删除事项）"
                    aria-label="从画布移出事项"
                    @pointerdown.stop
                    @click.stop="askRemove(node)"
                  >
                    <Icon name="x" :size="12" />
                  </button>
                </header>
                <h3 class="cv-item-title">{{ itemTitle(node) }}</h3>
                <div v-if="itemTags(node).length" class="cv-item-tags">
                  <span v-for="tag in itemTags(node)" :key="tag" class="cv-mini-tag">#{{ tag }}</span>
                </div>
                <div v-if="itemBlocked(node) || itemOverdue(node) || depCount(node)" class="cv-flags">
                  <span v-if="itemBlocked(node)" class="cv-flag cv-flag--blocked">
                    <Icon name="block" :size="11" />
                    阻塞
                  </span>
                  <span v-if="itemOverdue(node)" class="cv-flag cv-flag--overdue">
                    <Icon name="clock" :size="11" />
                    已逾期
                  </span>
                  <span v-if="depCount(node)" class="cv-flag">
                    <Icon name="link" :size="11" />
                    前置 {{ depCount(node) }}
                  </span>
                </div>
                <footer class="cv-item-foot">
                  <span class="cv-owner">
                    <PersonAvatar :name="itemOwner(node)" :size="18" />
                    <span>{{ itemOwner(node) }}</span>
                  </span>
                  <span class="cv-due" :class="{ 'is-overdue': itemOverdue(node) }">
                    <Icon name="calendar" :size="12" />
                    {{ dueLabel(node) }}
                  </span>
                </footer>
              </template>

              <!-- 资料卡：画布私有的文档 / 链接 / 参考资料 -->
              <template v-else>
                <header class="cv-note-head">
                  <span class="cv-note-badge">
                    <Icon name="file" :size="12" />
                    资料卡 · {{ noteColorName(node.color) }}
                  </span>
                  <span class="cv-spacer"></span>
                  <template v-if="canEdit">
                    <button
                      type="button"
                      class="cv-icon-btn cv-edit-note"
                      title="编辑资料卡"
                      aria-label="编辑资料卡"
                      @pointerdown.stop
                      @click.stop="openEditNote(node)"
                    >
                      <Icon name="edit" :size="12" />
                    </button>
                    <button
                      type="button"
                      class="cv-icon-btn cv-delete-note"
                      title="删除资料卡"
                      aria-label="删除资料卡"
                      @pointerdown.stop
                      @click.stop="askRemove(node)"
                    >
                      <Icon name="x" :size="12" />
                    </button>
                  </template>
                </header>
                <h3 class="cv-note-title">{{ node.title }}</h3>
                <p v-if="node.body" class="cv-note-body">{{ node.body }}</p>
                <a
                  v-if="node.linkUrl"
                  class="cv-note-link"
                  :href="node.linkUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="node.linkUrl"
                  @pointerdown.stop
                >
                  <Icon name="link" :size="12" />
                  <span>{{ linkText(node.linkUrl) }}</span>
                </a>
                <footer class="cv-note-foot">
                  <span>{{ node.createdByName || '成员' }} · {{ shortTime(node.updatedAt || node.createdAt) }}</span>
                </footer>
              </template>
            </article>
          </div>
        </div>

        <div v-if="!nodes.length" class="cv-empty">
          <div class="cv-empty-icon"><Icon name="canvas" :size="26" /></div>
          <h2>画布还是空的</h2>
          <p v-if="canEdit">
            把工作事项放入画布，或新建资料卡整理文档与链接，然后自由摆放分组。拖动只改变展示位置，不会修改负责人、截止日期、依赖或验收。
          </p>
          <p v-else>当前项目画布暂无内容。只读成员可以查看共享布局，但不能拖拽、新增或编辑节点。</p>
          <div v-if="canEdit" class="cv-empty-actions">
            <button v-if="unplacedItems.length" type="button" class="btn btn--primary cv-empty-place" @click="placeAll">
              <Icon name="plus" :size="14" />
              放入全部事项（{{ unplacedItems.length }}）
            </button>
            <button type="button" class="btn cv-empty-note" @click="openCreateNote">
              <Icon name="file" :size="14" />
              新建资料卡
            </button>
          </div>
        </div>

        <div v-else-if="!visibleNodes.length" class="cv-empty cv-empty--filter">
          <div class="cv-empty-icon"><Icon name="filter" :size="24" /></div>
          <h2>当前筛选下没有可显示的事项节点</h2>
          <p>筛选只作用于工作事项节点，资料卡始终保持原位；画布上的坐标不会被重置。</p>
          <div class="cv-empty-actions">
            <button type="button" class="btn btn--primary cv-empty-clear" @click="clearFilters">清除筛选</button>
          </div>
        </div>
      </div>
    </section>

    <div v-if="project" class="cv-foot">
      <span>
        <Icon name="layers" :size="12" />
        事项节点 {{ placedCount }} · 资料卡 {{ noteCount }} · 未上画布 {{ unplacedItems.length }}
      </span>
      <span class="cv-foot-hint">
        事项卡片实时反映业务数据，资料卡仅用于组织资料
        <template v-if="hiddenItemCount"> · 当前筛选隐藏了 {{ hiddenItemCount }} 个事项节点</template>
        <template v-if="canEdit"> · 拖动只改展示坐标，不改变业务属性</template>
      </span>
    </div>

    <!-- 新建 / 编辑资料卡 -->
    <div v-if="noteForm.open" class="modal-mask" @click.self="closeNoteForm">
      <div class="modal cv-note-modal" role="dialog" aria-modal="true" :aria-label="noteForm.mode === 'create' ? '新建资料卡' : '编辑资料卡'">
        <header class="cv-modal-head">
          <div>
            <h2 class="cv-modal-title">{{ noteForm.mode === 'create' ? '新建资料卡' : '编辑资料卡' }}</h2>
            <p class="cv-modal-sub">资料卡只在自由画布中展示，用于整理文档、链接与参考说明，不会创建事项或依赖。</p>
          </div>
          <button type="button" class="cv-icon-btn" aria-label="关闭" :disabled="noteForm.saving" @click="closeNoteForm">
            <Icon name="x" :size="14" />
          </button>
        </header>

        <div class="cv-form">
          <label class="cv-field">
            <span class="cv-field-label">标题 <em>*</em></span>
            <input
              v-model="noteForm.title"
              class="cv-note-title-input"
              type="text"
              maxlength="80"
              placeholder="例如：评审纪要、接口文档、设计规范…"
              autocomplete="off"
              @keydown.enter.prevent
            />
            <span class="cv-field-hint num">{{ noteForm.title.trim().length }} / 80</span>
          </label>

          <label class="cv-field">
            <span class="cv-field-label">说明</span>
            <textarea
              v-model="noteForm.body"
              class="cv-note-body-input"
              rows="4"
              maxlength="2000"
              placeholder="补充文档要点、待确认问题或参考资料说明（可选）"
            ></textarea>
            <span class="cv-field-hint num">{{ noteForm.body.trim().length }} / 2000</span>
          </label>

          <label class="cv-field">
            <span class="cv-field-label">资料链接</span>
            <input
              v-model="noteForm.linkUrl"
              class="cv-note-link-input"
              type="url"
              maxlength="500"
              placeholder="https://…（可选，仅允许 http/https 链接）"
              autocomplete="off"
              @keydown.enter.prevent
            />
          </label>

          <div class="cv-field">
            <span class="cv-field-label">卡片颜色</span>
            <div class="cv-swatches" role="group" aria-label="资料卡颜色">
              <button
                v-for="option in COLOR_OPTIONS"
                :key="option.id"
                type="button"
                class="cv-swatch"
                :class="[`cv-swatch--${option.id}`, { 'is-active': noteForm.color === option.id }]"
                :aria-pressed="noteForm.color === option.id"
                :data-color="option.id"
                :title="option.name"
                @click="noteForm.color = option.id"
              >
                <span class="cv-swatch-dot"></span>
                {{ option.name }}
              </button>
            </div>
          </div>

          <div v-if="noteForm.error" class="note note--warn cv-modal-error" role="alert">
            <Icon name="alert" :size="14" />
            <span>{{ noteForm.error }}</span>
          </div>
        </div>

        <footer class="cv-modal-foot">
          <button type="button" class="btn cv-note-cancel" :disabled="noteForm.saving" @click="closeNoteForm">取消</button>
          <button type="button" class="btn btn--primary cv-note-save" :disabled="noteForm.saving" @click="submitNote">
            <Icon :name="noteForm.saving ? 'refresh' : 'check'" :size="14" :class="{ 'cv-spin': noteForm.saving }" />
            {{ noteForm.saving ? '保存中…' : noteForm.mode === 'create' ? '创建资料卡' : '保存修改' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 移出事项 / 删除资料卡 确认 -->
    <div v-if="removeTarget" class="modal-mask" @click.self="closeRemove">
      <div class="modal confirm-modal cv-confirm-modal" role="dialog" aria-modal="true" :aria-label="removeTarget.kind === 'item' ? '从画布移出事项' : '删除资料卡'">
        <h2 class="cv-modal-title">{{ removeTarget.kind === 'item' ? '从画布移出这个事项？' : '删除这张资料卡？' }}</h2>
        <p v-if="removeTarget.kind === 'item'" class="cv-confirm-text">
          将把 <b>{{ itemCode(removeTarget) }} {{ itemTitle(removeTarget) }}</b> 从画布展示中移出。事项本身、依赖关系、验收记录与历史都不会被删除，可随时从「未上画布」重新放入。
        </p>
        <p v-else class="cv-confirm-text">
          将删除资料卡 <b>「{{ removeTarget.title }}」</b> 及其说明与链接。此操作只影响画布资料，不会影响任何工作事项。
        </p>
        <div v-if="removeError" class="note note--warn cv-modal-error" role="alert">
          <Icon name="alert" :size="14" />
          <span>{{ removeError }}</span>
        </div>
        <footer class="cv-modal-foot">
          <button type="button" class="btn cv-confirm-cancel" :disabled="removing" @click="closeRemove">取消</button>
          <button type="button" class="btn btn--primary cv-confirm-ok" :disabled="removing" @click="confirmRemove">
            <Icon :name="removing ? 'refresh' : 'check'" :size="14" :class="{ 'cv-spin': removing }" />
            {{ removing ? '处理中…' : removeTarget.kind === 'item' ? '移出画布' : '删除资料卡' }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cv-page {
  /* 与列表页保持同一版心头图：工具栏换行、画布占据主视线 */
}

.members .more-members {
  font-size: 11px;
  color: var(--txt-3);
}

.cv-readonly-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt-2);
  font-size: 12px;
  white-space: nowrap;
}

.cv-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  flex: 0 0 auto;
}

.cv-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cv-toolbar .toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.cv-toolbar .toolbar-note {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}

.cv-toolbar .select-chip {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--line);
  color: var(--txt-2);
}

.cv-alert {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 12px;
  border-radius: var(--r-lg);
  font-size: 12.5px;
}

.cv-alert > span {
  flex: 1;
  min-width: 0;
}

.cv-alert-close {
  flex: none;
}

.cv-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.cv-search {
  flex: 0 1 340px;
  min-width: 240px;
}

.cv-search-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  color: var(--txt);
  font-size: 13px;
}

.cv-search-input::placeholder {
  color: var(--txt-3);
}

.cv-controls-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.cv-save,
.cv-readonly {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--txt-3);
  white-space: nowrap;
}

.cv-save.is-error {
  color: var(--st-block-fg);
}

.cv-readonly {
  color: var(--txt-2);
  padding: 3px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-pill);
  background: var(--bg-card);
}

.cv-zoom {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-card);
  padding: 1px;
}

.cv-zoom .seg-btn {
  height: 24px;
  min-width: 26px;
  padding: 0 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--txt-2);
  border-radius: var(--r-sm);
}

.cv-zoom .seg-btn:hover {
  color: var(--txt);
  background: var(--bg-hover);
}

.cv-zoom-val {
  min-width: 46px !important;
  font-size: 12px !important;
  color: var(--txt-2);
}

.cv-tray {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-lg);
  background: var(--bg-card);
  min-height: 44px;
}

.cv-tray-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  font-size: 12px;
  color: var(--txt-2);
  white-space: nowrap;
}

.cv-tray-label b {
  color: var(--txt);
  font-weight: 600;
}

.cv-tray-list {
  display: flex;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  padding: 2px 0;
  scrollbar-width: thin;
}

.cv-tray-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  max-width: 250px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-pill);
  background: var(--bg-card-2);
  color: var(--txt-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.cv-tray-chip:hover:not(:disabled) {
  border-color: var(--brand);
  color: var(--txt);
}

.cv-tray-chip:disabled {
  cursor: default;
  opacity: 0.7;
}

.cv-tray-code {
  color: var(--brand);
  font-size: 11px;
  flex: none;
}

.cv-tray-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-place-all {
  flex: none;
}

.cv-shell {
  position: relative;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--canvas);
  overflow: hidden;
}

.cv-state {
  height: 420px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--txt-2);
  font-size: 13px;
}

.cv-state--err {
  color: var(--warn-fg);
}

.cv-viewport {
  position: relative;
  height: clamp(500px, calc(100vh - 322px), 920px);
  overflow: auto;
  background-color: var(--canvas);
  background-image: radial-gradient(var(--grid-dot, #ffffff12) 1.2px, transparent 1.2px);
  background-size: 24px 24px;
  overscroll-behavior: contain;
}

.cv-zoom-box {
  position: relative;
  min-width: 100%;
  min-height: 100%;
}

.cv-world {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
}

.cv-node {
  position: absolute;
  box-sizing: border-box;
  padding: 11px 13px 12px;
  border-radius: var(--r-xl);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  color: var(--txt);
  text-align: left;
  box-shadow: 0 2px 0 rgba(0, 0, 0, 0.08), 0 8px 22px -16px rgba(0, 0, 0, 0.5);
  outline: none;
  transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.cv-node:hover {
  border-color: var(--line-2);
  box-shadow: 0 2px 0 rgba(0, 0, 0, 0.08), 0 14px 28px -16px rgba(0, 0, 0, 0.62);
}

.cv-node:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}

.cv-node.is-editable {
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.cv-node.cv-node--note.is-editable {
  user-select: text;
}

.cv-node.is-dragging {
  cursor: grabbing;
  transition: none;
  border-color: var(--brand);
  box-shadow: 0 24px 44px -14px rgba(0, 0, 0, 0.62), 0 0 0 1px var(--brand);
  user-select: none;
}

.cv-node--item {
  border-top: 1px solid var(--line-2);
}

.cv-item-head,
.cv-note-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  margin-bottom: 7px;
}

.cv-grip {
  display: inline-flex;
  align-items: center;
  color: var(--txt-3);
  margin-left: -3px;
  flex: none;
}

.cv-code {
  font-size: 11.5px;
  letter-spacing: 0.02em;
  color: var(--brand);
  font-weight: 600;
  white-space: nowrap;
}

.cv-type-tag {
  font-size: 10.5px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-3);
  white-space: nowrap;
}

.cv-type-tag.is-issue {
  background: var(--st-block-bg);
  color: var(--type-issue);
}

.cv-spacer {
  flex: 1;
  min-width: 0;
}

.cv-item-head :deep(.pill),
.cv-item-head :deep(.status-pill) {
  font-size: 11px;
  padding: 2px 7px;
}

.cv-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: var(--r-sm);
  border: none;
  background: transparent;
  color: var(--txt-3);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.cv-icon-btn:hover {
  color: var(--txt);
  background: var(--bg-hover);
}

.cv-icon-btn:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}

.cv-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.cv-item-title {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.5;
  font-weight: 600;
  color: var(--txt);
  letter-spacing: 0.005em;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.cv-item-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 7px;
}

.cv-mini-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--r-xs);
  color: var(--txt-3);
  background: var(--bg-sunken);
  border: 1px solid var(--line);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cv-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}

.cv-flag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
  white-space: nowrap;
}

.cv-flag--blocked {
  background: var(--warn-bg);
  color: var(--warn-fg);
  border: 1px solid var(--warn-line);
}

.cv-flag--overdue {
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.cv-item-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--txt-2);
}

.cv-owner {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-due {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  color: var(--txt-3);
  white-space: nowrap;
}

.cv-due.is-overdue {
  color: var(--st-block-fg);
}

/* 资料卡配色：用强调色与卡片底色混合，适配全部主题（深色/浅色） */
.cv-node--note {
  --cv-note-accent: #8b93a3;
  border-color: color-mix(in srgb, var(--cv-note-accent) 38%, var(--line));
  background: color-mix(in srgb, var(--cv-note-accent) 9%, var(--bg-card));
  border-top: 3px solid var(--cv-note-accent);
  padding-top: 10px;
}

.cv-note-slate { --cv-note-accent: #8b93a3; }
.cv-note-amber { --cv-note-accent: #d9a441; }
.cv-note-blue { --cv-note-accent: #6b9bff; }
.cv-note-green { --cv-note-accent: #58b98a; }
.cv-note-rose { --cv-note-accent: #d97a8c; }
.cv-note-violet { --cv-note-accent: #a48be0; }

.cv-note-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  line-height: 1;
  color: color-mix(in srgb, var(--cv-note-accent) 72%, var(--txt));
  background: color-mix(in srgb, var(--cv-note-accent) 16%, transparent);
  padding: 4px 7px;
  border-radius: var(--r-pill);
  white-space: nowrap;
}

.cv-note-title {
  margin: 0;
  font-size: 14px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--txt);
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cv-note-body {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-2);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cv-note-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 8px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--cv-note-accent) 14%, var(--bg-card));
  color: color-mix(in srgb, var(--cv-note-accent) 70%, var(--txt));
  font-size: 11.5px;
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-note-link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.cv-note-foot {
  margin-top: 9px;
  font-size: 10.5px;
  color: var(--txt-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cv-empty {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 28px;
  color: var(--txt-2);
  pointer-events: none;
}

.cv-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 16px;
  background: var(--bg-card);
  border: 1px solid var(--line);
  color: var(--brand);
  margin-bottom: 12px;
}

.cv-empty h2 {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
  color: var(--txt);
}

.cv-empty p {
  margin: 0;
  max-width: 440px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-3);
}

.cv-empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  pointer-events: auto;
}

.cv-empty--filter {
  /* 筛选后没有可显示节点时仍可操作「清除筛选」 */
}

.cv-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding: 0 2px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.cv-foot > span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cv-foot-hint {
  text-align: right;
}

.cv-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.cv-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--txt);
}

.cv-modal-sub {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}

.cv-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cv-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  position: relative;
}

.cv-field-label {
  font-size: 12px;
  color: var(--txt-2);
}

.cv-field-label em {
  color: var(--st-block-fg);
  font-style: normal;
}

.cv-field input,
.cv-field textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--line-2);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt);
  padding: 8px 10px;
  font-size: 13px;
  font-family: inherit;
  line-height: 1.5;
  outline: none;
  transition: border-color var(--dur-fast) var(--ease);
}

.cv-field textarea {
  resize: vertical;
  min-height: 92px;
}

.cv-field input:focus,
.cv-field textarea:focus {
  border-color: var(--brand);
}

.cv-field input::placeholder,
.cv-field textarea::placeholder {
  color: var(--txt-3);
}

.cv-field-hint {
  font-size: 10.5px;
  color: var(--txt-3);
  align-self: flex-end;
}

.cv-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cv-swatch {
  --cv-swatch-color: #8b93a3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt-2);
  font-size: 12px;
  cursor: pointer;
}

.cv-swatch--slate { --cv-swatch-color: #8b93a3; }
.cv-swatch--amber { --cv-swatch-color: #d9a441; }
.cv-swatch--blue { --cv-swatch-color: #6b9bff; }
.cv-swatch--green { --cv-swatch-color: #58b98a; }
.cv-swatch--rose { --cv-swatch-color: #d97a8c; }
.cv-swatch--violet { --cv-swatch-color: #a48be0; }

.cv-swatch-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--cv-swatch-color);
  flex: none;
}

.cv-swatch:hover {
  color: var(--txt);
  border-color: var(--line-2);
}

.cv-swatch.is-active {
  color: var(--txt);
  border-color: var(--cv-swatch-color);
  background: color-mix(in srgb, var(--cv-swatch-color) 14%, var(--bg-card));
}

.cv-modal-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  font-size: 12px;
  line-height: 1.5;
}

.cv-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.cv-confirm-text {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--txt-2);
}

.cv-confirm-text b {
  color: var(--txt);
  font-weight: 600;
}

.cv-spin {
  animation: cv-spin 0.9s linear infinite;
}

@keyframes cv-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 900px) {
  .cv-foot {
    flex-direction: column;
    align-items: flex-start;
  }
  .cv-foot-hint {
    text-align: left;
  }
  .cv-tray {
    flex-wrap: wrap;
  }
  .cv-tray-list {
    flex-basis: 100%;
    order: 3;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cv-node,
  .cv-spin {
    transition: none;
    animation: none;
  }
}
</style>
