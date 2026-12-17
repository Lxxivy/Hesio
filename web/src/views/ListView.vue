<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useAuth } from '@/composables/useAuth'
import { itemsApi, projectsApi } from '@/api'

/**
 * 项目事项列表视图（FR-06 列表）。
 * - 公共筛选（负责人 / 类型 / 阶段 / 仅我负责 / 有阻塞 / 状态 / 检索词）全部写入 URL query，与看板、时间轴、关系图共享上下文；
 * - 视图专属展示配置（分组 / 排序 / 行密度）只保存在本机 localStorage，按项目隔离，不会污染其他视图。
 */
const route = useRoute()
const router = useRouter()
const auth = useAuth()
const me = computed(() => auth.user.value)

const projectId = computed(() => String(route.params.projectId || 'hesio'))
const project = ref(null)
const items = ref([])
const loading = ref(true)
const loadError = ref('')
let loadSeq = 0

/* ---------- 选项常量 ---------- */
const TYPE_LABEL = { task: '任务', issue: '问题', decision: '决策', milestone: '里程碑' }
const TYPE_KEYS = ['task', 'issue', 'decision', 'milestone']
const STATUS_TABS = [
  { value: '', label: '全部' },
  { value: 'todo', label: '待开始' },
  { value: 'doing', label: '处理中' },
  { value: 'review', label: '待验收' },
  { value: 'done', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
  { value: 'draft', label: '草稿' },
]
const STATUS_ORDER = { todo: 0, doing: 1, review: 2, done: 3, cancelled: 4, draft: 5 }
const SORT_OPTIONS = [
  { value: 'updated_desc', label: '最近更新' },
  { value: 'due_asc', label: '截止日期 近→远' },
  { value: 'due_desc', label: '截止日期 远→近' },
  { value: 'status_asc', label: '状态流转' },
  { value: 'owner_asc', label: '负责人' },
]
const GROUP_OPTIONS = [
  { value: 'none', label: '不分组' },
  { value: 'stage', label: '按阶段' },
  { value: 'status', label: '按状态' },
  { value: 'owner', label: '按负责人' },
]
const DEFAULT_CONFIG = { sort: 'updated_desc', group: 'none', density: 'cozy' }
const SORT_VALUES = SORT_OPTIONS.map((o) => o.value)
const GROUP_VALUES = GROUP_OPTIONS.map((o) => o.value)

/* ---------- URL 公共筛选 ---------- */
function qStr(key) {
  const value = route.query[key]
  if (Array.isArray(value)) return String(value[0] ?? '').trim()
  return String(value ?? '').trim()
}

const ownerFilter = computed(() => qStr('owner'))
const typeFilter = computed(() => (TYPE_KEYS.includes(qStr('type')) ? qStr('type') : ''))
const stageFilter = computed(() => qStr('stage'))
const statusFilter = computed(() => {
  const value = qStr('status')
  return STATUS_TABS.some((s) => s.value && s.value === value) ? value : ''
})
const blockedOnly = computed(() => qStr('blocked') === '1')
const onlyMine = computed(() => Boolean(me.value?.id) && ownerFilter.value === me.value.id)
const keyword = ref(qStr('q'))
let keywordTimer = null

const hasFilters = computed(
  () =>
    Boolean(
      ownerFilter.value ||
        typeFilter.value ||
        stageFilter.value ||
        statusFilter.value ||
        keyword.value.trim() ||
        qStr('q'),
    ) ||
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

function onOwnerChange(event) {
  setQuery({ owner: event.target.value || null, mine: null })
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
  setQuery({
    owner: null,
    type: null,
    stage: null,
    mine: null,
    blocked: null,
    status: null,
    q: null,
    new: null,
  })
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

function submitKeyword() {
  applyKeyword()
}

function clearKeyword() {
  clearTimeout(keywordTimer)
  keywordTimer = null
  keyword.value = ''
  if (qStr('q')) setQuery({ q: null })
}

watch(
  () => qStr('q'),
  (value) => {
    if (value !== keyword.value.trim()) keyword.value = value
  },
)

onBeforeUnmount(() => clearTimeout(keywordTimer))

/* ---------- 视图专属展示配置（localStorage，按项目隔离） ---------- */
const config = reactive({ ...DEFAULT_CONFIG })
const configKey = computed(() => `hesio:list-config:${projectId.value}`)

function loadConfig() {
  Object.assign(config, DEFAULT_CONFIG)
  try {
    const raw = localStorage.getItem(configKey.value)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (parsed && SORT_VALUES.includes(parsed.sort)) config.sort = parsed.sort
    if (parsed && GROUP_VALUES.includes(parsed.group)) config.group = parsed.group
    if (parsed && ['cozy', 'compact'].includes(parsed.density)) config.density = parsed.density
  } catch {
    /* 损坏的本机配置回落到默认值 */
  }
}

function setConfig(key, value) {
  if (key === 'sort' && SORT_VALUES.includes(value)) config.sort = value
  else if (key === 'group' && GROUP_VALUES.includes(value)) config.group = value
  else if (key === 'density' && ['cozy', 'compact'].includes(value)) config.density = value
}

watch(configKey, () => loadConfig(), { flush: 'sync' })
watch(
  () => ({ ...config }),
  (value) => {
    try {
      localStorage.setItem(configKey.value, JSON.stringify(value))
    } catch {
      /* 隐私模式或配额已满时忽略，不影响查看 */
    }
  },
)
loadConfig()

/* ---------- 数据加载 ---------- */
const canWrite = computed(() => Boolean(project.value) && project.value.role !== 'viewer' && project.value.status !== 'archived')
const selectedIds = ref([])
const selectedSet = computed(() => new Set(selectedIds.value))
const batchDialog = ref(null)
const batch = reactive({
  open: false,
  submitting: false,
  error: '',
  notice: '',
  ownerId: '',
  reviewerId: '',
  stageId: '',
  dueMode: '',
  dueDate: '',
})

function serverQuery() {
  const query = { project: projectId.value }
  if (ownerFilter.value) query.ownerId = ownerFilter.value
  if (typeFilter.value) query.type = typeFilter.value
  if (stageFilter.value) query.stageId = stageFilter.value
  if (blockedOnly.value) query.blocked = 'true'
  if (qStr('q')) query.q = qStr('q')
  return query
}

async function fetchAllItems(query) {
  let current = 1
  let total = Infinity
  const collected = []
  while (collected.length < total && current <= 50) {
    const data = await itemsApi.listItems({ ...query, page: current, pageSize: 100 })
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
  selectedIds.value = []
  batch.notice = ''
  try {
    const [projectData, itemList] = await Promise.all([
      projectsApi.getProject(projectId.value),
      fetchAllItems(serverQuery()),
    ])
    if (seq !== loadSeq) return
    project.value = projectData
    items.value = itemList
  } catch (error) {
    if (seq !== loadSeq) return
    loadError.value = error?.message || '事项列表加载失败'
    project.value = null
    items.value = []
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => [projectId.value, ownerFilter.value, typeFilter.value, stageFilter.value, blockedOnly.value, qStr('q')],
  () => load(),
  { immediate: true },
)

/* ---------- 派生数据 ---------- */
function typeLabel(type) {
  return TYPE_LABEL[type] || type || '事项'
}

function tagsOf(item) {
  return Array.isArray(item.tags) ? item.tags.filter((tag) => String(tag).trim()) : []
}

function visibleTags(item) {
  return tagsOf(item).slice(0, 3)
}

function hiddenTagCount(item) {
  return Math.max(0, tagsOf(item).length - 3)
}

function todayKey() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}
const TODAY = todayKey()

function dateKey(item) {
  const raw = String(item?.dueDate || '').trim()
  if (!raw) return ''
  const head = raw.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(head) ? head : raw
}

function formatDue(due) {
  const raw = String(due || '').trim()
  if (!raw) return ''
  const head = raw.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(head) ? head : raw
}

function isClosedStatus(item) {
  return item?.status === 'done' || item?.status === 'draft' || item?.status === 'cancelled'
}

function isOverdue(item) {
  const due = dateKey(item)
  return Boolean(due) && !isClosedStatus(item) && due < TODAY
}

function isDueToday(item) {
  const due = dateKey(item)
  return Boolean(due) && !isClosedStatus(item) && due === TODAY
}

function acceptanceList(item) {
  return Array.isArray(item?.acceptance) ? item.acceptance : []
}
function acceptanceTotal(item) {
  return acceptanceList(item).length
}
function acceptanceDone(item) {
  return acceptanceList(item).filter((entry) => entry && entry.done).length
}
function acceptancePercent(item) {
  const total = acceptanceTotal(item)
  return total ? Math.round((acceptanceDone(item) / total) * 100) : 0
}
function acceptanceTitle(item) {
  return acceptanceList(item)
    .map((entry) => `${entry.done ? '✓' : '○'} ${entry.text || ''}`)
    .join('\n')
}

function depCount(item) {
  return Array.isArray(item?.dependsOn) ? item.dependsOn.length : 0
}
function downCount(item) {
  return Array.isArray(item?.downstream) ? item.downstream.length : 0
}
function depTitle(item) {
  return ['前置依赖（完成后本事项才能推进）：']
    .concat((item.dependsOn || []).map((ref) => `${ref.code || ref.id || ''} ${ref.title || ''}`.trim()))
    .join('\n')
}
function downTitle(item) {
  return ['后续受影响（依赖本事项）：']
    .concat((item.downstream || []).map((ref) => `${ref.code || ref.id || ''} ${ref.title || ''}`.trim()))
    .join('\n')
}

const statusCounts = computed(() => {
  const counts = { all: items.value.length }
  for (const tab of STATUS_TABS) if (tab.value) counts[tab.value] = 0
  for (const item of items.value) {
    if (counts[item.status] === undefined) counts[item.status] = 0
    counts[item.status] += 1
  }
  return counts
})

/** 状态筛选在本地完成：切状态 chips 不重新请求，且各状态数量始终对应当前其他筛选条件 */
const afterStatus = computed(() => {
  const status = statusFilter.value
  return status ? items.value.filter((item) => item.status === status) : items.value
})

function timestamp(value) {
  const time = Date.parse(value || '')
  return Number.isNaN(time) ? 0 : time
}
function byCode(a, b) {
  return String(a.code || '').localeCompare(String(b.code || ''), 'zh-CN', { numeric: true })
}
function compareItems(a, b) {
  const tie = () => timestamp(b.updatedAt) - timestamp(a.updatedAt) || byCode(a, b)
  if (config.sort === 'due_asc' || config.sort === 'due_desc') {
    const x = dateKey(a)
    const y = dateKey(b)
    if (x === y) return tie()
    if (!x) return 1
    if (!y) return -1
    return (x < y ? -1 : 1) * (config.sort === 'due_asc' ? 1 : -1)
  }
  if (config.sort === 'status_asc') {
    const diff = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
    return diff || tie()
  }
  if (config.sort === 'owner_asc') {
    const an = a.owner?.name || ''
    const bn = b.owner?.name || ''
    if (!an && !bn) return tie()
    if (!an) return 1
    if (!bn) return -1
    return an.localeCompare(bn, 'zh-CN') || tie()
  }
  return tie()
}

const sortedItems = computed(() => afterStatus.value.slice().sort(compareItems))
const editableItems = computed(() => sortedItems.value.filter((item) => item.status !== 'cancelled'))
const allEditableSelected = computed(
  () => editableItems.value.length > 0 && editableItems.value.every((item) => selectedSet.value.has(item.id)),
)
const someEditableSelected = computed(() => editableItems.value.some((item) => selectedSet.value.has(item.id)))

// 只对当前列表可见且允许批量编辑的事项保持勾选；筛选/排序后自动清理已不可见的选择。
watch(sortedItems, (list) => {
  const allowed = new Set(list.filter((item) => item.status !== 'cancelled').map((item) => item.id))
  const next = selectedIds.value.filter((id) => allowed.has(id))
  if (next.length !== selectedIds.value.length) selectedIds.value = next
})

const stageList = computed(() =>
  [...(project.value?.stages || [])].sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)),
)
const stageNameMap = computed(() => new Map((project.value?.stages || []).map((s) => [s.id, s.name])))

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

const memberOptions = computed(() => {
  const seen = new Map()
  for (const member of project.value?.members || []) {
    if (member?.user?.id) seen.set(member.user.id, member.user.name || member.user.shortName || '成员')
  }
  return [...seen.entries()].map(([id, name]) => ({ id, name }))
})

const groups = computed(() => {
  const list = sortedItems.value
  if (!list.length) return []
  if (config.group === 'none') return [{ key: 'all', label: '', count: list.length, items: list }]

  const buckets = new Map()
  for (const item of list) {
    const key = bucketKey(item)
    if (!buckets.has(key)) buckets.set(key, { key, label: bucketLabel(item, key), items: [] })
    buckets.get(key).items.push(item)
  }
  const order = bucketOrder.value
  const out = []
  const push = (key) => {
    const bucket = buckets.get(key)
    if (!bucket) return
    out.push({ ...bucket, count: bucket.items.length })
    buckets.delete(key)
  }
  for (const key of order) push(key)
  for (const key of [...buckets.keys()]) if (key !== '__none') push(key)
  push('__none')
  return out
})

function bucketKey(item) {
  if (config.group === 'stage') return item.stageId || '__none'
  if (config.group === 'status') return item.status || 'todo'
  if (config.group === 'owner') return item.owner?.id || '__none'
  return 'all'
}

function bucketLabel(item, key) {
  if (config.group === 'stage') {
    return (
      item.stage?.name ||
      stageNameMap.value.get(key) ||
      (key === '__none' ? '未分阶段' : '其他阶段')
    )
  }
  if (config.group === 'status') {
    return STATUS_TABS.find((s) => s.value === key)?.label || key
  }
  if (config.group === 'owner') return item.owner?.name || '未指派'
  return ''
}

const bucketOrder = computed(() => {
  if (config.group === 'stage') return stageList.value.map((stage) => stage.id)
  if (config.group === 'status') return STATUS_TABS.filter((s) => s.value).map((s) => s.value)
  if (config.group === 'owner') {
    const names = new Map()
    for (const item of sortedItems.value) {
      if (item.owner?.id) names.set(item.owner.id, item.owner.name || '')
    }
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')).map(([id]) => id)
  }
  return []
})

const currentSortLabel = computed(
  () => SORT_OPTIONS.find((option) => option.value === config.sort)?.label || '最近更新',
)
const currentGroupLabel = computed(
  () => GROUP_OPTIONS.find((option) => option.value === config.group)?.label || '不分组',
)

/* ---------- 交互 ---------- */
function openItem(item) {
  if (!item?.id) return
  router.push(`/item/${encodeURIComponent(item.id)}`)
}

function goCreate() {
  const query = { ...route.query, new: '1' }
  router.push({ path: `/project/${projectId.value}/board`, query })
}

/* ---------- 列表批量编辑 ---------- */
function toggleSelected(id, checked) {
  if (checked) {
    if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id]
  } else {
    selectedIds.value = selectedIds.value.filter((value) => value !== id)
  }
}

function toggleSelectAll(checked) {
  if (!checked) {
    selectedIds.value = []
    return
  }
  const current = new Set(selectedIds.value)
  for (const item of editableItems.value) current.add(item.id)
  selectedIds.value = [...current]
}

function clearSelection() {
  if (batch.submitting) return
  selectedIds.value = []
}

function openBatchEdit() {
  if (!canWrite.value || !selectedIds.value.length) return
  batch.ownerId = ''
  batch.reviewerId = ''
  batch.stageId = ''
  batch.dueMode = ''
  batch.dueDate = ''
  batch.error = ''
  batch.notice = ''
  batch.open = true
}

function closeBatchEdit() {
  if (batch.submitting) return
  batch.open = false
  batch.error = ''
}

watch(
  () => batch.open,
  async (open) => {
    if (!open) return
    await nextTick()
    batchDialog.value?.focus()
  },
)

function buildBatchChanges() {
  const changes = {}
  if (batch.ownerId) changes.ownerId = batch.ownerId
  if (batch.reviewerId === '__clear__') changes.reviewerId = null
  else if (batch.reviewerId) changes.reviewerId = batch.reviewerId
  if (batch.stageId === '__clear__') changes.stageId = null
  else if (batch.stageId) changes.stageId = batch.stageId
  if (batch.dueMode === '__clear__') changes.dueDate = null
  else if (batch.dueMode === 'set') {
    if (!batch.dueDate) {
      batch.error = '请选择新的截止日期'
      return null
    }
    changes.dueDate = batch.dueDate
  }
  if (!Object.keys(changes).length) {
    batch.error = '请至少选择一项要修改的字段'
    return null
  }
  return changes
}

async function submitBatchEdit() {
  if (batch.submitting) return
  batch.error = ''
  const changes = buildBatchChanges()
  if (!changes) return
  const ids = [...selectedIds.value]
  if (!ids.length) {
    batch.error = '请先选择要编辑的事项'
    return
  }
  batch.submitting = true
  try {
    const result = await itemsApi.batchUpdateItems({ itemIds: ids, changes })
    const count = Number(result?.updatedCount ?? ids.length)
    batch.open = false
    await load()
    batch.notice = `已批量更新 ${count} 个事项`
  } catch (error) {
    batch.error = error?.message || '批量更新失败，请稍后重试'
  } finally {
    batch.submitting = false
  }
}
</script>

<template>
  <div class="page lv-page">
    <ArchivedNotice :project="project" />
    <header class="page-head">
      <div>
        <div class="crumb-line">
          <span>{{ project?.name || '项目' }}</span>
          <i class="sep"></i>
          <span class="muted">
            {{ project?.currentStage?.name ? `${project.currentStage.name}阶段` : '未分阶段' }}
          </span>
        </div>
        <h1 class="page-title">事项列表</h1>
        <p class="page-sub">{{ project?.goal || '按属性检索、排序与分组查看项目事项' }}</p>
      </div>

      <div class="page-actions">
        <div v-if="project?.members?.length" class="avatars members">
          <PersonAvatar
            v-for="member in project.members.slice(0, 6)"
            :key="member.user.id"
            :name="member.user.name"
            :size="24"
          />
          <span v-if="project.members.length > 6" class="more-members num">
            +{{ project.members.length - 6 }}
          </span>
        </div>
        <button v-if="canWrite" class="btn btn--primary" title="在看板中打开新建事项窗口" @click="goCreate">
          <Icon name="plus" :size="14" />
          新建事项
        </button>
      </div>
    </header>

    <div v-if="loadError" class="note note--warn err-bar" role="alert">
      <Icon name="alert" :size="14" />
      <span>{{ loadError }}</span>
      <button class="btn btn--sm err-retry" @click="load">重试</button>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="filters">
        <select
          class="chip select-chip lv-filter-owner"
          :value="ownerFilter"
          aria-label="按负责人筛选"
          @change="onOwnerChange"
        >
          <option value="">全部负责人</option>
          <option v-for="owner in ownerOptions" :key="owner.id" :value="owner.id">
            {{ owner.name }}
          </option>
        </select>
        <select
          class="chip select-chip lv-filter-type"
          :value="typeFilter"
          aria-label="按类型筛选"
          @change="setQuery({ type: $event.target.value || null })"
        >
          <option value="">全部类型</option>
          <option value="task">任务</option>
          <option value="issue">问题</option>
          <option value="decision">决策</option>
          <option value="milestone">里程碑</option>
        </select>
        <select
          class="chip select-chip lv-filter-stage"
          :value="stageFilter"
          aria-label="按阶段筛选"
          @change="setQuery({ stage: $event.target.value || null })"
        >
          <option value="">全部阶段</option>
          <option v-for="stage in stageList" :key="stage.id" :value="stage.id">
            {{ stage.name }}
          </option>
        </select>
        <button type="button" class="chip" :class="{ 'is-active': onlyMine }" :aria-pressed="onlyMine" @click="toggleMine">
          仅我负责
        </button>
        <button type="button" class="chip" :class="{ 'is-active': blockedOnly }" :aria-pressed="blockedOnly" @click="toggleBlocked">
          有阻塞
        </button>
        <button v-if="hasFilters" type="button" class="chip lv-clear-filters" @click="clearFilters">
          清除筛选
        </button>
      </div>

      <div class="toolbar-right">
        <span class="toolbar-note num" aria-live="polite">
          {{ loading ? '加载中…' : `共 ${statusCounts.all} 项 · 当前 ${sortedItems.length} 项` }}
        </span>
        <button type="button" class="btn btn--sm" :disabled="loading" title="重新加载列表" @click="load">
          <Icon name="refresh" :size="13" :class="{ 'lv-spin': loading }" />
          刷新
        </button>
      </div>
    </div>

    <div class="controls">
      <label class="search-box">
        <Icon name="search" :size="14" />
        <input
          v-model="keyword"
          class="lv-search"
          type="search"
          placeholder="检索事项标题、编号、标签或描述…"
          aria-label="检索事项"
          @input="onKeywordInput"
          @keydown.enter.prevent="submitKeyword"
        />
        <button v-if="keyword" type="button" class="search-clear" aria-label="清空检索" @click="clearKeyword">
          <Icon name="x" :size="12" />
        </button>
      </label>

      <div class="controls-right">
        <label class="ctl">
          <span class="ctl-label">分组</span>
          <select
            class="chip select-chip lv-group"
            :value="config.group"
            aria-label="分组方式"
            @change="setConfig('group', $event.target.value)"
          >
            <option v-for="option in GROUP_OPTIONS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="ctl">
          <span class="ctl-label">排序</span>
          <select
            class="chip select-chip lv-sort"
            :value="config.sort"
            aria-label="排序方式"
            @change="setConfig('sort', $event.target.value)"
          >
            <option v-for="option in SORT_OPTIONS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <div class="segment density-toggle" role="group" aria-label="行密度">
          <button
            v-for="option in [{ value: 'cozy', label: '舒适' }, { value: 'compact', label: '紧凑' }]"
            :key="option.value"
            type="button"
            class="seg-btn"
            :class="{ 'is-active': config.density === option.value }"
            :aria-pressed="config.density === option.value"
            @click="setConfig('density', option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
    </div>

    <div class="status-bar" role="tablist" aria-label="按状态快速筛选">
      <button
        v-for="tab in STATUS_TABS"
        :key="tab.value || 'all'"
        type="button"
        role="tab"
        class="status-chip"
        :class="[`status-chip--${tab.value || 'all'}`, { 'is-active': statusFilter === tab.value }]"
        :aria-selected="statusFilter === tab.value"
        @click="setQuery({ status: tab.value || null })"
      >
        <StatusPill v-if="tab.value" :status="tab.value" />
        <span v-else class="status-all-label">全部</span>
        <span class="status-num num">{{ statusCounts[tab.value || 'all'] || 0 }}</span>
      </button>
      <span class="status-tip">分组、排序与密度为本视图专属配置，保存在本机</span>
    </div>

    <div v-if="canWrite && sortedItems.length" class="lv-batch-bar" :class="{ 'has-selection': selectedIds.length }">
      <div class="lv-batch-info">
        <span class="lv-batch-count">已选择 <strong class="num">{{ selectedIds.length }}</strong> / {{ editableItems.length }} 项</span>
        <span v-if="!selectedIds.length" class="lv-batch-hint">勾选事项后可批量修改负责人、验收人、阶段或截止日期。已取消事项不可批量编辑。</span>
        <span v-else class="lv-batch-hint">仅更新所选事项；未选择的字段保持不变。</span>
      </div>
      <div class="lv-batch-actions">
        <button v-if="selectedIds.length" type="button" class="btn btn--sm btn--ghost" :disabled="batch.submitting" @click="clearSelection">取消选择</button>
        <button type="button" class="btn btn--sm btn--primary lv-batch-open" :disabled="!selectedIds.length" @click="openBatchEdit">
          <Icon name="edit" :size="13" />
          批量编辑
        </button>
      </div>
    </div>
    <p v-if="batch.notice" class="note note--info lv-batch-notice" role="status">
      <Icon name="check" :size="14" />
      {{ batch.notice }}
    </p>

    <div v-if="loading && !items.length" class="panel lv-state" aria-live="polite">
      <Icon name="clock" :size="18" />
      <span>正在加载事项…</span>
    </div>

    <div v-else-if="loadError && !items.length" class="panel lv-state lv-state--error">
      <Icon name="alert" :size="18" />
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn--sm" @click="load">重试</button>
    </div>

    <div v-else-if="!sortedItems.length" class="panel empty lv-empty">
      <Icon name="layers" :size="24" />
      <template v-if="hasFilters">
        <p class="lv-empty-title">没有符合当前筛选的事项</p>
        <p class="muted">可以调整关键词、负责人、类型、阶段或状态条件后再试。</p>
        <button type="button" class="btn btn--sm" @click="clearFilters">清除筛选</button>
      </template>
      <template v-else>
        <p class="lv-empty-title">项目还没有事项</p>
        <p class="muted">新建事项后，会同时出现在看板、时间轴、关系图和列表中。</p>
        <button v-if="canWrite" type="button" class="btn btn--primary btn--sm" @click="goCreate">
          <Icon name="plus" :size="13" />
          新建第一个事项
        </button>
      </template>
    </div>

    <div v-else class="table-wrap" :class="`density-${config.density}`">
      <div class="list-inner" :class="{ 'is-grouped': config.group !== 'none' }">
        <section v-for="group in groups" :key="group.key" class="lv-group-block" :data-group="group.key">
          <header v-if="config.group !== 'none'" class="group-head">
            <span class="group-title">
              <StatusPill v-if="config.group === 'status'" :status="group.key" dot />
              <template v-else>{{ group.label }}</template>
            </span>
            <span class="group-count num">{{ group.count }} 项</span>
          </header>

          <table class="lv-table" :aria-label="group.label ? `${group.label} 事项` : '事项列表'">
            <thead>
              <tr>
                <th v-if="canWrite" class="col-pick" scope="col">
                  <input
                    type="checkbox"
                    class="lv-check lv-check--head"
                    :checked="allEditableSelected"
                    :indeterminate.prop="someEditableSelected && !allEditableSelected"
                    :disabled="!editableItems.length"
                    aria-label="选择当前列表全部可编辑事项"
                    title="全选当前列表可编辑事项"
                    @change="toggleSelectAll($event.target.checked)"
                  />
                </th>
                <th class="col-main" scope="col">事项</th>
                <th class="col-status" scope="col">状态</th>
                <th class="col-owner" scope="col">负责人</th>
                <th class="col-stage" scope="col">阶段</th>
                <th class="col-due" scope="col">截止日期</th>
                <th class="col-acc" scope="col">验收进度</th>
                <th class="col-deps" scope="col">依赖</th>
                <th class="col-rev" scope="col">验收人</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in group.items"
                :key="item.id"
                class="lv-row"
                :class="{ 'is-cancelled': item.status === 'cancelled', 'is-selected': selectedSet.has(item.id) }"
                tabindex="0"
                :data-item-id="item.id"
                @click="openItem(item)"
                @keydown.enter="openItem(item)"
                @keydown.space.prevent="openItem(item)"
              >
                <td v-if="canWrite" class="col-pick" @click.stop @keydown.stop>
                  <input
                    type="checkbox"
                    class="lv-check"
                    :checked="selectedSet.has(item.id)"
                    :disabled="item.status === 'cancelled'"
                    :aria-label="`选择 ${item.code || item.title}`"
                    :title="item.status === 'cancelled' ? '已取消事项不可批量编辑' : `选择 ${item.code || item.title}`"
                    @change="toggleSelected(item.id, $event.target.checked)"
                  />
                </td>
                <td class="col-main">
                  <div class="item-line">
                    <span class="lv-code num">{{ item.code }}</span>
                    <span class="lv-type" :class="`type-${item.type}`">{{ typeLabel(item.type) }}</span>
                    <span
                      v-for="tag in visibleTags(item)"
                      :key="tag"
                      class="lv-tag"
                      :title="tagsOf(item).join('、')"
                    >{{ tag }}</span>
                    <span v-if="hiddenTagCount(item)" class="lv-tag more" :title="tagsOf(item).join('、')">
                      +{{ hiddenTagCount(item) }}
                    </span>
                  </div>
                  <div class="title-line">
                    <router-link class="lv-title" :to="`/item/${encodeURIComponent(item.id)}`" @click.stop>
                      {{ item.title }}
                    </router-link>
                    <Icon name="chevronRight" :size="13" class="lv-go" />
                  </div>
                </td>

                <td class="col-status">
                  <div class="status-cell">
                    <StatusPill :status="item.status" dot />
                    <span v-if="item.blocked" class="lv-blocked" :title="item.blockReason || '已登记阻塞'">
                      <Icon name="block" :size="11" />阻塞
                    </span>
                  </div>
                </td>

                <td class="col-owner">
                  <span v-if="item.owner" class="person">
                    <PersonAvatar :name="item.owner.name" :size="20" />
                    <span class="person-name">{{ item.owner.name }}</span>
                  </span>
                  <span v-else class="muted">未指派</span>
                </td>

                <td class="col-stage">
                  <span :class="{ muted: !item.stage }">{{ item.stage?.name || '未分阶段' }}</span>
                </td>

                <td class="col-due">
                  <template v-if="dateKey(item)">
                    <span
                      class="due-date num"
                      :class="{
                        'is-overdue': isOverdue(item),
                        'is-today': isDueToday(item),
                        'is-done': item.status === 'done' || item.status === 'cancelled',
                      }"
                    >{{ formatDue(item.dueDate) }}</span>
                    <span v-if="isOverdue(item)" class="due-flag">逾期</span>
                    <span v-else-if="isDueToday(item)" class="due-flag today">今天</span>
                  </template>
                  <span v-else class="muted">—</span>
                </td>

                <td class="col-acc">
                  <div v-if="acceptanceTotal(item)" class="acc" :title="acceptanceTitle(item)">
                    <div class="acc-top">
                      <span class="num">{{ acceptanceDone(item) }}/{{ acceptanceTotal(item) }}</span>
                      <span class="acc-pct num">{{ acceptancePercent(item) }}%</span>
                    </div>
                    <div class="acc-bar">
                      <i
                        :style="{ width: `${acceptancePercent(item)}%` }"
                        :class="{ 'is-complete': acceptanceDone(item) === acceptanceTotal(item) }"
                      ></i>
                    </div>
                  </div>
                  <span v-else class="muted" title="尚未设置验收标准">—</span>
                </td>

                <td class="col-deps">
                  <span v-if="depCount(item)" class="dep-pill" :title="depTitle(item)">
                    <Icon name="link" :size="11" />{{ depCount(item) }}
                  </span>
                  <span v-if="downCount(item)" class="dep-pill down" :title="downTitle(item)">
                    <Icon name="arrowRight" :size="11" />{{ downCount(item) }}
                  </span>
                  <span v-if="!depCount(item) && !downCount(item)" class="muted" title="无依赖关系">—</span>
                </td>

                <td class="col-rev">
                  <span v-if="item.reviewer" class="person" :title="`验收人：${item.reviewer.name}`">
                    <span class="person-name">{{ item.reviewer.name }}</span>
                  </span>
                  <span v-else class="muted">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <p class="list-foot">
          共 {{ sortedItems.length }} 项
          <template v-if="config.group !== 'none'"> · {{ groups.length }} 个分组（{{ currentGroupLabel }}）</template>
          <template v-else> · {{ currentGroupLabel }}</template>
          · 排序：{{ currentSortLabel }}
          · 展示配置已保存在本机（仅列表视图）
        </p>
      </div>
    </div>
  </div>

  <div v-if="batch.open" class="lv-batch-mask" @click.self="closeBatchEdit">
    <section
      ref="batchDialog"
      class="lv-batch-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lv-batch-title"
      tabindex="-1"
      @keydown.esc.stop="closeBatchEdit"
    >
      <header class="lv-modal-head">
        <div>
          <h3 id="lv-batch-title" class="lv-modal-title">批量编辑事项</h3>
          <p class="lv-modal-sub">已选择 {{ selectedIds.length }} 项。仅填写需要修改的字段，其他内容保持不变。</p>
        </div>
        <button type="button" class="btn btn--sm btn--ghost lv-modal-close" aria-label="关闭批量编辑" :disabled="batch.submitting" @click="closeBatchEdit">
          <Icon name="x" :size="14" />
        </button>
      </header>
      <div class="lv-modal-body">
        <p class="note note--info lv-batch-tip">
          将修改 <strong class="num">{{ selectedIds.length }}</strong> 个事项；任一事项不满足权限、状态或字段校验时，整批不会保存。已取消事项不可批量编辑。
        </p>
        <div class="lv-batch-grid">
          <label class="lv-batch-field">
            <span>负责人</span>
            <select v-model="batch.ownerId" class="field" :disabled="batch.submitting" aria-label="批量修改负责人">
              <option value="">不修改负责人</option>
              <option v-for="member in memberOptions" :key="member.id" :value="member.id">{{ member.name }}</option>
            </select>
          </label>
          <label class="lv-batch-field">
            <span>验收人</span>
            <select v-model="batch.reviewerId" class="field" :disabled="batch.submitting" aria-label="批量修改验收人">
              <option value="">不修改验收人</option>
              <option value="__clear__">清空验收人</option>
              <option v-for="member in memberOptions" :key="member.id" :value="member.id">{{ member.name }}</option>
            </select>
          </label>
          <label class="lv-batch-field">
            <span>阶段</span>
            <select v-model="batch.stageId" class="field" :disabled="batch.submitting" aria-label="批量修改阶段">
              <option value="">不修改阶段</option>
              <option value="__clear__">清空阶段（未分阶段）</option>
              <option v-for="stage in stageList" :key="stage.id" :value="stage.id">{{ stage.name }}</option>
            </select>
          </label>
          <label class="lv-batch-field">
            <span>截止日期</span>
            <select v-model="batch.dueMode" class="field" :disabled="batch.submitting" aria-label="批量修改截止日期方式">
              <option value="">不修改截止日期</option>
              <option value="__clear__">清空截止日期</option>
              <option value="set">设为新截止日期</option>
            </select>
          </label>
          <label v-if="batch.dueMode === 'set'" class="lv-batch-field lv-batch-field--wide">
            <span>新截止日期</span>
            <input v-model="batch.dueDate" type="date" class="field" :disabled="batch.submitting" aria-label="新的截止日期" />
          </label>
        </div>
        <p v-if="batch.error" class="note note--warn lv-batch-error" role="alert">{{ batch.error }}</p>
      </div>
      <footer class="lv-modal-foot">
        <span class="lv-modal-foot-hint">更新会为每个事项写入审计日志。</span>
        <div class="lv-modal-foot-actions">
          <button type="button" class="btn btn--sm" :disabled="batch.submitting" @click="closeBatchEdit">取消</button>
          <button type="button" class="btn btn--sm btn--primary lv-batch-submit" :disabled="batch.submitting" @click="submitBatchEdit">
            {{ batch.submitting ? '正在更新…' : '确认批量更新' }}
          </button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.lv-page {
  min-width: 0;
}

.crumb-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.members {
  align-items: center;
  margin-right: 4px;
}

.more-members {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-left: -6px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 10px;
  color: var(--txt-3);
}

.err-bar {
  align-items: center;
  flex: 0 0 auto;
}

.err-retry {
  margin-left: auto;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  flex: 0 0 auto;
}

.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.select-chip {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--txt-2);
}

.select-chip:hover {
  border-color: var(--line-2);
}

.select-chip option {
  background: var(--bg-card);
  color: var(--txt);
}

.toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.toolbar-note {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}

.lv-spin {
  animation: lv-spin 0.9s linear infinite;
}

@keyframes lv-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ---------- 检索与展示设置 ---------- */
.controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  flex: 0 0 auto;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 260px;
  max-width: 420px;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  color: var(--txt-3);
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.search-box:focus-within {
  border-color: var(--line-2);
  color: var(--txt-2);
}

.lv-search {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--txt);
  font-size: 12.5px;
  font-family: inherit;
}

.lv-search::placeholder {
  color: var(--txt-3);
}

.lv-search::-webkit-search-cancel-button {
  display: none;
}

.search-clear {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: 0 0 auto;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.search-clear:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.controls-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.ctl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
}

.density-toggle .seg-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  font-size: 11.5px;
  color: var(--txt-3);
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.density-toggle .seg-btn:hover {
  color: var(--txt-2);
}

.density-toggle .seg-btn.is-active {
  background: var(--bg-card-2);
  color: var(--txt);
}

/* ---------- 状态快捷筛选 ---------- */
.status-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: 0 0 auto;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px;
  border-radius: var(--r-md);
  border: 1px solid transparent;
  font-size: 12px;
  color: var(--txt-2);
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.status-chip:hover {
  background: var(--bg-hover);
  color: var(--txt);
}

.status-chip.is-active {
  background: var(--bg-card-2);
  border-color: var(--line-2);
  color: var(--txt);
}

.status-chip .pill {
  pointer-events: none;
}

.status-all-label {
  padding: 0 2px;
}

.status-num {
  font-size: 11px;
  color: var(--txt-3);
}

.status-chip.is-active .status-num {
  color: var(--txt-2);
}

.status-tip {
  margin-left: auto;
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}

/* ---------- 列表批量编辑 ---------- */
.lv-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 14px;
  flex: 0 0 auto;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.lv-batch-bar.has-selection {
  border-color: var(--line-2);
  background: var(--brand-soft);
}

.lv-batch-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
}

.lv-batch-count {
  font-size: 12px;
  color: var(--txt-2);
  white-space: nowrap;
}

.lv-batch-count strong {
  color: var(--txt);
  font-weight: 600;
}

.lv-batch-hint {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--txt-3);
}

.lv-batch-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}

.lv-batch-actions .btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.lv-batch-actions .btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.lv-batch-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  margin: 0;
  font-size: 12px;
}

/* ---------- 列表容器 ---------- */
.table-wrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-card);
}

.list-inner {
  min-width: 1020px;
}

.lv-group-block + .lv-group-block .group-head {
  border-top: 1px solid var(--line);
}

.group-head {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 12px;
  background: var(--bg-card-2);
  border-bottom: 1px solid var(--line);
}

.group-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--txt);
}

.group-count {
  font-size: 11px;
  color: var(--txt-3);
}

.lv-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}

.lv-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 9px 12px;
  text-align: left;
  font-size: 11px;
  font-weight: 500;
  color: var(--txt-3);
  background: var(--bg-card-2);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}

.list-inner.is-grouped .lv-table th {
  top: 38px;
}

.col-main {
  width: auto;
}
.col-pick {
  width: 38px;
  padding-left: 10px !important;
  padding-right: 4px !important;
  text-align: center !important;
}
.col-status {
  width: 122px;
}
.col-owner {
  width: 112px;
}
.col-stage {
  width: 100px;
}
.col-due {
  width: 114px;
}
.col-acc {
  width: 130px;
}
.col-deps {
  width: 80px;
}
.col-rev {
  width: 88px;
}

.lv-table td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
  font-size: 12.5px;
  color: var(--txt-2);
  background: var(--bg-card);
}

.density-compact .lv-table td {
  padding-top: 7px;
  padding-bottom: 7px;
}

.density-compact .item-line {
  margin-bottom: 2px;
}

.lv-row {
  cursor: pointer;
  outline: none;
  transition: background var(--dur-fast) var(--ease);
}

.lv-row:hover td {
  background: var(--bg-card-2);
}

.lv-row.is-selected td {
  background: var(--brand-soft);
}

.lv-row.is-selected:hover td {
  background: var(--brand-soft);
}

.lv-row:focus-visible td {
  background: var(--brand-soft);
}

.lv-check {
  width: 14px;
  height: 14px;
  margin: 0;
  vertical-align: middle;
  cursor: pointer;
  /* base.css 对所有 input 重置了 appearance，复选框须显式恢复原生控件外观，否则勾选框不可见 */
  appearance: auto;
  -webkit-appearance: auto;
  accent-color: var(--brand);
}

.lv-check:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.lv-check--head {
  display: block;
  margin: 0 auto;
}

.lv-table tbody tr:last-child td {
  border-bottom: none;
}

/* ---------- 单元格 ---------- */
.item-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 4px;
}

.lv-code {
  font-size: 10.5px;
  color: var(--txt-3);
  letter-spacing: 0.02em;
}

.lv-type {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
  font-size: 10.5px;
  white-space: nowrap;
}

.lv-type.type-decision {
  background: var(--st-dec-bg);
  color: var(--st-dec-fg);
}

.lv-type.type-issue {
  background: var(--st-block-bg);
  color: var(--type-issue);
}

.lv-type.type-milestone {
  background: var(--st-ms-bg);
  color: var(--st-ms-fg);
}

.lv-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  font-size: 10px;
  color: var(--txt-3);
  white-space: nowrap;
}

.title-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.lv-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  color: var(--txt);
  text-decoration: none;
  overflow-wrap: anywhere;
}

.lv-title:hover {
  color: var(--brand);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.lv-go {
  flex: 0 0 auto;
  color: var(--txt-3);
  opacity: 0;
  transform: translateX(-2px);
  transition: opacity var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.lv-row:hover .lv-go,
.lv-row:focus-visible .lv-go {
  opacity: 1;
  transform: none;
  color: var(--txt-2);
}

.status-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.lv-blocked {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--r-xs);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}

.person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  color: var(--txt-2);
}

.person-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.due-date {
  font-size: 11.5px;
  color: var(--txt-2);
  white-space: nowrap;
}

.due-date.is-done {
  color: var(--txt-3);
}

.lv-row.is-cancelled .lv-title,
.lv-row.is-cancelled .lv-code {
  color: var(--txt-2);
}

.due-date.is-overdue {
  color: var(--st-block-fg);
  font-weight: 600;
}

.due-date.is-today {
  color: var(--st-doing-fg);
  font-weight: 600;
}

.due-flag {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
}

.due-flag.today {
  background: var(--st-doing-bg);
  color: var(--st-doing-fg);
}

.acc {
  max-width: 110px;
}

.acc-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--txt-2);
}

.acc-pct {
  color: var(--txt-3);
  font-size: 10.5px;
}

.acc-bar {
  height: 4px;
  margin-top: 4px;
  border-radius: var(--r-pill);
  background: var(--bg-sunken);
  overflow: hidden;
}

.acc-bar > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--brand);
  transition: width var(--dur-slow) var(--ease);
}

.acc-bar > i.is-complete {
  background: var(--st-done-fg);
}

.dep-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 5px;
  margin-right: 3px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
  font-size: 11px;
  white-space: nowrap;
  cursor: help;
}

.dep-pill.down {
  color: var(--txt-3);
}

.list-foot {
  margin: 0;
  padding: 10px 14px;
  border-top: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-3);
}

/* ---------- 加载 / 空 / 错误态 ---------- */
.lv-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex: 1 1 auto;
  min-height: 160px;
  font-size: 13px;
  color: var(--txt-2);
}

.lv-empty {
  flex: 1 1 auto;
  gap: 8px;
  border-style: dashed;
  border-color: var(--line-2);
  border-radius: var(--r-xl);
  background: var(--bg-card);
}

.lv-empty-title {
  color: var(--txt);
  font-size: 13.5px;
  font-weight: 500;
}

.lv-batch-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.lv-batch-modal {
  width: min(600px, 100%);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
  outline: none;
}

.lv-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--line);
}

.lv-modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--txt);
}

.lv-modal-sub {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}

.lv-modal-close {
  flex: 0 0 auto;
  padding: 4px;
}

.lv-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 20px;
  overflow-y: auto;
}

.lv-batch-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
}

.lv-batch-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 14px;
}

.lv-batch-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--txt-2);
}

.lv-batch-field--wide {
  grid-column: 1 / -1;
}

.lv-batch-field .field {
  width: 100%;
  height: 34px;
  font-size: 12.5px;
}

.lv-batch-error {
  margin: 0;
  font-size: 12px;
}

.lv-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 12px;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
}

.lv-modal-foot-hint {
  font-size: 11px;
  color: var(--txt-3);
}

.lv-modal-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.lv-modal-foot .btn:disabled,
.lv-modal-close:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 1180px) {
  .status-tip {
    display: none;
  }
}

@media (max-width: 640px) {
  .lv-batch-mask {
    padding: 14px;
  }

  .lv-batch-grid {
    grid-template-columns: 1fr;
  }

  .lv-modal-head,
  .lv-modal-body,
  .lv-modal-foot {
    padding-left: 16px;
    padding-right: 16px;
  }
}
</style>
