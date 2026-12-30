<script setup>
import { computed, reactive, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { itemsApi, projectsApi } from '@/api'

/**
 * 项目时间轴（live）：按项目 / 阶段的日期窗口 + 里程碑渲染。
 * 切换窗口只改 URL query（window=all|<stageId>），刷新后保持同一窗口。
 */
const STATUSES = ['todo', 'doing', 'review', 'done', 'cancelled']
const STATUS_LABEL = {
  todo: '待开始',
  doing: '处理中',
  review: '待验收',
  done: '已完成',
  cancelled: '已取消',
}

const route = useRoute()
const router = useRouter()

const projectId = computed(() => String(route.params.projectId || 'hesio'))
const state = reactive({
  loading: true,
  error: '',
  project: null,
  items: [],
})

const windowKey = computed(() =>
  typeof route.query.window === 'string' ? route.query.window : 'all',
)
const statusFilter = computed(() =>
  STATUSES.includes(route.query.status) ? route.query.status : '',
)
const compact = computed(() => route.query.density === 'compact')
const DAY = computed(() => (compact.value ? 22 : 34))

function setQuery(patch) {
  const next = { ...route.query }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '' || value === false) {
      delete next[key]
    } else {
      next[key] = String(value)
    }
  }
  router.replace({ path: route.path, query: next })
}

async function fetchAllItems(query) {
  const collected = []
  let current = 1
  let total = Infinity
  while (collected.length < total && current <= 20) {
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
  state.loading = true
  state.error = ''
  try {
    const [project, items] = await Promise.all([
      projectsApi.getProject(projectId.value),
      fetchAllItems({ project: projectId.value }),
    ])
    state.project = project
    state.items = items
  } catch (error) {
    state.error = error?.message || '时间轴加载失败'
    state.project = null
    state.items = []
  } finally {
    state.loading = false
  }
}

watch(projectId, () => load(), { immediate: true })

// ---------------------------------------------------------------------------
// 日期工具（只处理 YYYY-MM-DD，按本地日历日计算，避免时区偏移）
// ---------------------------------------------------------------------------
function parseDay(value) {
  const text = typeof value === 'string' ? value.slice(0, 10) : ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function dayString(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function addDays(value, days) {
  const date = parseDay(value)
  if (!date) return null
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return dayString(next)
}

function daysBetween(from, to) {
  const a = parseDay(from)
  const b = parseDay(to)
  if (!a || !b) return 0
  return Math.round((b - a) / 86400000)
}

function fmtDate(value) {
  const date = parseDay(value)
  if (!date) return '—'
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')}`
}

const milestones = computed(() =>
  state.items.filter((item) => item.type === 'milestone'),
)
const tasks = computed(() => state.items.filter((item) => item.type !== 'milestone'))

const windowOptions = computed(() => {
  const options = [{ key: 'all', label: '项目全期', start: null, end: null, usable: true }]
  for (const stage of state.project?.stages || []) {
    options.push({
      key: stage.id,
      label: stage.name,
      start: stage.startDate,
      end: stage.endDate,
      usable: Boolean(stage.startDate && stage.endDate),
    })
  }
  return options
})

const selectedWindow = computed(
  () => windowOptions.value.find((option) => option.key === windowKey.value) || windowOptions.value[0],
)

function itemStart(item) {
  const base = state.project?.startDate
  if (item?.startDay !== null && item?.startDay !== undefined && base) {
    return addDays(base, Number(item.startDay))
  }
  return parseDay(item?.dueDate) ? item.dueDate.slice(0, 10) : null
}

function itemEnd(item) {
  const base = state.project?.startDate
  if (item?.endDay !== null && item?.endDay !== undefined && base) {
    return addDays(base, Number(item.endDay))
  }
  return itemStart(item)
}

const rangeInfo = computed(() => {
  let start = selectedWindow.value?.start || state.project?.startDate || null
  let end = selectedWindow.value?.end || state.project?.dueDate || null
  let note = ''

  const dates = []
  for (const item of state.items) {
    for (const value of [itemStart(item), itemEnd(item), item.dueDate]) {
      if (parseDay(value)) dates.push(value.slice(0, 10))
    }
  }
  dates.sort()
  if (!start) start = dates[0] || null
  if (!end) end = dates[dates.length - 1] || null

  if (!start || !end) {
    return { start: null, end: null, note: '项目与事项都没有日期，无法绘制时间轴' }
  }
  if (start > end) {
    const swap = start
    start = end
    end = swap
    note = '窗口起止顺序异常，已自动交换'
  }
  if (windowKey.value !== 'all' && (!selectedWindow.value?.start || !selectedWindow.value?.end)) {
    note = `阶段「${selectedWindow.value?.label || windowKey.value}」未设置日期，已回退到项目范围`
  }
  if (daysBetween(start, end) + 1 > 120) {
    end = addDays(start, 119)
    note = '窗口超过 120 天，已截断为前 120 天'
  }
  return { start, end, note }
})

const dayCount = computed(() =>
  rangeInfo.value.start && rangeInfo.value.end
    ? daysBetween(rangeInfo.value.start, rangeInfo.value.end) + 1
    : 0,
)
const trackWidth = computed(() => dayCount.value * DAY.value)

const dayCells = computed(() => {
  if (!rangeInfo.value.start) return []
  return Array.from({ length: dayCount.value }, (_, index) => {
    const date = parseDay(addDays(rangeInfo.value.start, index))
    const weekday = date.getDay()
    return {
      index,
      md: `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')}`,
      weekday: ['日', '一', '二', '三', '四', '五', '六'][weekday],
      weekend: weekday === 0 || weekday === 6,
    }
  })
})

const rows = computed(() => {
  const range = rangeInfo.value
  if (!range.start || !range.end) return []
  return tasks.value
    .filter((item) => !statusFilter.value || item.status === statusFilter.value)
    .map((item) => {
      const start = itemStart(item)
      const end = itemEnd(item) || start
      if (!start) return null
      if (end < range.start || start > range.end) return null
      const offsetStart = Math.max(0, daysBetween(range.start, start))
      const offsetEnd = Math.min(dayCount.value - 1, daysBetween(range.start, end))
      const left = offsetStart * DAY.value
      const width = Math.max((offsetEnd - offsetStart + 1) * DAY.value - 6, 44)
      return {
        item,
        left,
        width: Math.min(width, Math.max(26, trackWidth.value - left)),
      }
    })
    .filter(Boolean)
    .sort(
      (a, b) =>
        a.left - b.left || String(a.item.code).localeCompare(String(b.item.code)),
    )
})

const milestonePins = computed(() => {
  const range = rangeInfo.value
  if (!range.start || !range.end) return []
  return milestones.value
    .map((item) => {
      const due = itemStart(item)
      if (!due || due < range.start || due > range.end) return null
      return {
        item,
        left: daysBetween(range.start, due) * DAY.value + DAY.value / 2,
      }
    })
    .filter(Boolean)
})

const undatedCount = computed(
  () => tasks.value.filter((item) => !itemStart(item)).length,
)

const todayKey = dayString(new Date())
const todayOffset = computed(() => {
  const range = rangeInfo.value
  if (!range.start || !range.end) return null
  if (todayKey < range.start || todayKey > range.end) return null
  return daysBetween(range.start, todayKey)
})
const todayX = computed(() =>
  todayOffset.value === null ? null : todayOffset.value * DAY.value + DAY.value / 2,
)
const footerNote = computed(() => {
  if (rangeInfo.value.note) return rangeInfo.value.note
  const today = todayOffset.value === null ? '' : '蓝色竖线为「今天」；'
  return `${today}带红色左边界的事项存在阻塞，调整计划需走计划变更流程并通知下游负责人。`
})

const hasVisible = computed(() => rows.value.length > 0 || milestonePins.value.length > 0)
const projectEmpty = computed(() => !state.loading && !state.items.length)
const canWrite = computed(() => state.project && state.project.role !== 'viewer' && state.project.status !== 'archived')

const emptyText = computed(() => {
  if (projectEmpty.value) return '项目还没有事项'
  if (statusFilter.value) return `当前筛选（${STATUS_LABEL[statusFilter.value]}）下没有排期事项`
  if (undatedCount.value) return `有 ${undatedCount.value} 项事项未设置日期，无法画进时间轴`
  return '当前窗口内没有可显示的事项'
})
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="state.project" />
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <i class="p-dot" :style="{ background: state.project?.color || 'var(--brand)' }" />
          <span>{{ state.project?.name || '项目' }}</span>
          <i class="sep" />
          <span class="muted num">
            {{ rangeInfo.start ? `${fmtDate(rangeInfo.start)} → ${fmtDate(rangeInfo.end)}` : '未排期' }}
          </span>
        </div>
        <h1 class="page-title">项目时间轴</h1>
        <p class="page-sub">
          同一份事项数据的计划视图：拖动任务条或调整工期应走计划变更申请，不直接改动计划。
        </p>
      </div>

      <div class="page-actions">
        <select
          class="select"
          :value="selectedWindow.key"
          aria-label="切换时间窗口"
          @change="setQuery({ window: $event.target.value === 'all' ? null : $event.target.value })"
        >
          <option
            v-for="option in windowOptions"
            :key="option.key"
            :value="option.key"
            :disabled="!option.usable"
            :title="option.usable ? '' : '该阶段未设置日期范围'"
          >
            {{ option.label }}
          </option>
        </select>
        <router-link
          v-if="canWrite"
          :to="`/project/${projectId}/board?new=1`"
          class="btn btn--primary"
        >
          <Icon name="plus" :size="14" />
          新建事项
        </router-link>
      </div>
    </div>

    <div v-if="state.error" class="note note--warn err-bar">
      <Icon name="alert" :size="14" />
      <span>{{ state.error }}</span>
      <button class="btn btn--sm err-retry" @click="load">重试</button>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="filters">
        <select
          class="select"
          :value="statusFilter"
          aria-label="按状态筛选"
          @change="setQuery({ status: $event.target.value || null })"
        >
          <option value="">全部状态</option>
          <option v-for="status in STATUSES" :key="status" :value="status">
            {{ STATUS_LABEL[status] }}
          </option>
        </select>
        <div class="segment">
          <button :class="{ 'is-active': !compact }" @click="setQuery({ density: null })">
            舒适
          </button>
          <button :class="{ 'is-active': compact }" @click="setQuery({ density: 'compact' })">
            紧凑
          </button>
        </div>
      </div>

      <div class="legend">
        <span><i class="lg lg--todo" />待开始</span>
        <span><i class="lg lg--doing" />处理中</span>
        <span><i class="lg lg--review" />待验收</span>
        <span><i class="lg lg--done" />已完成</span>
        <span><i class="lg lg--ms" />里程碑</span>
      </div>
    </div>

    <div v-if="state.loading" class="tl card tl--skeleton">
      <div class="tl-skeleton-head">
        <span class="sk" style="width: 180px; height: 12px" />
        <span class="sk" style="width: 60%; height: 12px" />
      </div>
      <div v-for="i in 6" :key="i" class="tl-skeleton-row">
        <span class="sk" style="width: 200px; height: 11px" />
        <span class="sk" :style="{ width: 40 + i * 7 + '%', height: 20 + 'px' }" />
      </div>
    </div>

    <div v-else-if="!hasVisible" class="empty-panel card">
      <Icon name="timeline" :size="22" />
      <p class="empty-title">{{ emptyText }}</p>
      <p class="empty-hint">
        可以切换时间窗口、清除状态筛选，或先给事项补上计划日期。
      </p>
      <div class="empty-actions">
        <button
          v-if="statusFilter"
          class="btn"
          @click="setQuery({ status: null })"
        >
          清除状态筛选
        </button>
        <button
          v-if="selectedWindow.key !== 'all'"
          class="btn"
          @click="setQuery({ window: null })"
        >
          查看项目全期
        </button>
        <template v-if="projectEmpty">
          <router-link
            v-if="canWrite"
            :to="`/project/${projectId}/board?new=1`"
            class="btn btn--primary"
          >
            新建事项
          </router-link>
          <router-link class="btn" to="/discussions">从讨论转化</router-link>
        </template>
      </div>
    </div>

    <div v-else class="tl card">
      <div class="tl-scroll scroll-y">
        <div class="tl-head">
          <div class="tl-label-col">
            <span class="th">事项</span>
          </div>
          <div class="tl-days" :style="{ width: trackWidth + 'px' }">
            <div
              v-for="d in dayCells"
              :key="d.index"
              class="tl-day"
              :class="{ 'is-weekend': d.weekend }"
              :style="{ width: DAY + 'px' }"
            >
              <b>{{ d.md.slice(3) }}</b>
              <i>周{{ d.weekday }}</i>
            </div>
          </div>
        </div>

        <div class="tl-row tl-row--ms">
          <div class="tl-label-col">
            <span class="ms-label">
              <Icon name="flag" :size="13" />
              里程碑
            </span>
          </div>
          <div class="tl-track" :style="{ width: trackWidth + 'px' }">
            <div
              v-for="pin in milestonePins"
              :key="pin.item.id"
              class="ms-pin"
              :class="{
                'is-done': pin.item.status === 'done',
                'is-cancelled': pin.item.status === 'cancelled',
              }"
              :style="{ left: pin.left - 6 + 'px' }"
            >
              <i class="ms-dia" />
              <span class="ms-cap">{{ pin.item.title }}</span>
            </div>
            <span v-if="!milestonePins.length" class="ms-empty">当前窗口内没有里程碑</span>
            <div v-if="todayX !== null" class="today-line" :style="{ left: todayX + 'px' }" />
          </div>
        </div>

        <div
          v-for="row in rows"
          :key="row.item.id"
          class="tl-row"
          :class="{
            'is-blocked': row.item.blocked,
            'is-cancelled': row.item.status === 'cancelled',
          }"
        >
          <div class="tl-label-col">
            <span class="rw-code num">{{ row.item.code }}</span>
            <span class="rw-title" :title="row.item.title">{{ row.item.title }}</span>
            <PersonAvatar v-if="row.item.owner" :name="row.item.owner.name" :size="18" />
          </div>
          <div class="tl-track" :style="{ width: trackWidth + 'px' }">
            <i
              v-for="d in dayCells"
              :key="d.index"
              class="grid-cell"
              :class="{ 'is-weekend': d.weekend }"
              :style="{ left: d.index * DAY + 'px', width: DAY + 'px' }"
            />
            <div v-if="todayX !== null" class="today-line" :style="{ left: todayX + 'px' }" />
            <router-link
              :to="`/item/${row.item.id}`"
              class="tl-bar"
              :class="[`bar--${row.item.status}`, { 'is-blocked': row.item.blocked }]"
              :style="{ left: row.left + 'px', width: row.width + 'px' }"
              :title="row.item.title"
            >
              <span class="tl-bar-txt">{{ row.item.title }}</span>
              <i v-if="row.item.blocked" class="tl-bar-block" />
            </router-link>
          </div>
        </div>
      </div>
    </div>

    <div v-if="!state.loading" class="note note--info tl-note">
      <Icon name="sparkle" :size="14" />
      <span>
        {{ footerNote }}
        <template v-if="undatedCount"> 另有 {{ undatedCount }} 项事项未设置日期，未画入时间轴。</template>
      </span>
    </div>
  </div>
</template>

<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 9px;
  font-size: 12px;
  color: var(--txt-2);
}

.p-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.err-bar {
  align-items: center;
  flex: 0 0 auto;
}

.err-retry {
  margin-left: auto;
}

.select {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt-2);
  font-size: 12px;
}

.select:hover {
  border-color: var(--line-2);
  color: var(--txt);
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
  gap: 8px;
}

.legend {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 11px;
  color: var(--txt-3);
}

.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.lg {
  width: 10px;
  height: 6px;
  border-radius: 2px;
}

.lg--todo { background: var(--st-todo-fg); }
.lg--doing { background: var(--st-doing-fg); }
.lg--review { background: var(--st-review-fg); }
.lg--done { background: var(--st-done-fg); }
.lg--ms {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  background: var(--st-ms-fg);
}

.tl {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.tl-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 14px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 14px), transparent 100%);
}

.tl-head {
  display: flex;
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--bg-card);
  border-bottom: 1px solid var(--line);
}

.tl-label-col {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 252px;
  flex: 0 0 252px;
  padding: 0 14px;
  border-right: 1px solid var(--line);
  background: var(--bg-card);
}

.tl-head .tl-label-col {
  height: 48px;
}

.th {
  font-size: 11.5px;
  color: var(--txt-3);
}

.tl-days {
  position: relative;
  display: flex;
  height: 48px;
  flex: 0 0 auto;
}

.tl-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex: 0 0 auto;
  border-right: 1px solid var(--hairline);
}

.tl-day b {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 400;
  color: var(--txt-2);
}

.tl-day i {
  font-size: 9px;
  font-style: normal;
  color: var(--txt-3);
  white-space: nowrap;
}

.tl-day.is-weekend b {
  color: var(--txt-3);
}

.tl-day.is-weekend {
  background: var(--hairline);
}

.tl-row {
  display: flex;
  border-bottom: 1px solid var(--line);
}

.tl-row:hover {
  background: var(--hairline);
}

.tl-row .tl-label-col {
  height: 40px;
}

.tl-row--ms .tl-label-col {
  height: 44px;
}

.tl-row--ms {
  background: var(--bg-sunken);
}

.ms-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--st-ms-fg);
}

.tl-track {
  position: relative;
  height: 40px;
  flex: 0 0 auto;
}

.tl-row--ms .tl-track {
  height: 44px;
}

.grid-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  border-right: 1px solid var(--hairline);
}

.grid-cell.is-weekend {
  background: var(--hairline);
}

.today-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--brand);
  opacity: 0.55;
  z-index: 2;
}

.tl-bar {
  position: absolute;
  top: 9px;
  height: 22px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  font-size: 10.5px;
  overflow: hidden;
  border: 1px solid transparent;
  transition: filter 0.15s, transform 0.15s;
}

.tl-bar:hover {
  filter: brightness(1.18);
  transform: translateY(-1px);
}

.bar--todo {
  background: var(--st-todo-bg);
  color: var(--st-todo-fg);
  border-color: var(--track-todo);
}

.bar--doing {
  background: var(--st-doing-bg);
  color: var(--st-doing-fg);
  border-color: var(--track-doing);
}

.bar--review {
  background: var(--st-review-bg);
  color: var(--st-review-fg);
  border-color: var(--track-review);
}

.bar--done {
  background: var(--st-done-bg);
  color: var(--st-done-fg);
  border-color: var(--ok-line);
}

.bar--draft {
  background: var(--st-draft-bg);
  color: var(--st-draft-fg);
  border-color: var(--line-2);
}

.bar--cancelled {
  background: var(--st-draft-bg);
  color: var(--st-draft-fg);
  border-color: var(--line-2);
  border-style: dashed;
}

.tl-row.is-cancelled .rw-title {
  color: var(--txt-3);
}

.tl-bar-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl-bar-block {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--st-block-fg);
}

.ms-pin {
  position: absolute;
  top: 9px;
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--txt-3);
  z-index: 2;
}

.ms-dia {
  width: 8px;
  height: 8px;
  transform: rotate(45deg);
  border: 1px solid var(--st-ms-fg);
  background: transparent;
  flex: 0 0 auto;
}

.ms-pin.is-done .ms-dia {
  background: var(--st-ms-fg);
}

.ms-pin.is-cancelled .ms-dia {
  border-style: dashed;
  border-color: var(--txt-3);
  background: transparent;
}

.ms-pin.is-cancelled .ms-cap {
  color: var(--txt-3);
}

.ms-cap {
  font-size: 9.5px;
  white-space: nowrap;
  transform: translateY(-11px);
}

.ms-empty {
  position: absolute;
  left: 14px;
  top: 12px;
  font-size: 11px;
  color: var(--txt-3);
}

.rw-code {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.rw-title {
  flex: 1 1 auto;
  font-size: 11.5px;
  color: var(--txt-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl-row.is-blocked .rw-title {
  color: var(--txt);
}

.tl-note {
  flex: 0 0 auto;
}

.empty-panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--txt-3);
  min-height: 0;
}

.empty-title {
  font-size: 13px;
  color: var(--txt-2);
}

.empty-hint {
  font-size: 12px;
  color: var(--txt-3);
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.tl--skeleton {
  flex-direction: column;
  padding: 18px;
  gap: 14px;
}

.tl-skeleton-head {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.tl-skeleton-row {
  display: flex;
  align-items: center;
  gap: 24px;
}

.sk {
  display: inline-block;
  border-radius: var(--r-xs);
  background: linear-gradient(
    90deg,
    var(--bg-card-2) 25%,
    var(--bg-hover) 37%,
    var(--bg-card-2) 63%
  );
  background-size: 400% 100%;
  animation: sk 1.4s ease infinite;
}

@keyframes sk {
  0% {
    background-position: 100% 50%;
  }
  100% {
    background-position: 0 50%;
  }
}
</style>
