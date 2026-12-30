<script setup>
import { computed, reactive, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import PanelBox from '@/components/PanelBox.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useAuth } from '@/composables/useAuth'
import { useProjectContext } from '@/composables/useProjectContext'
import { auditApi, contributionsApi, itemsApi, projectsApi } from '@/api'

/**
 * 个人工作台（live）：全部数据来自 /api。
 * - 列表范围：当前用户负责的事项（ownerId=me）+ 我作为验收人的待验收事项 + 我的待确认贡献。
 * - 筛选：项目、类型写进 URL query；页签与页码同样在 query 里，刷新可复现。
 * - 侧栏：项目审计动态（owner 才能查看）与里程碑（items.type = milestone）。
 */
const PAGE_SIZE = 5
const TABS = ['todo', 'confirm', 'review', 'block']

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const { selectProject, clearProject } = useProjectContext()

const me = computed(() => auth.user.value)

const state = reactive({
  loading: true,
  error: '',
  projects: [],
  myItems: [],
  reviewItems: [],
  confirmRows: [],
  milestones: [],
  feed: [],
  feedError: '',
  feedProjectName: '',
})

const tab = computed(() =>
  TABS.includes(route.query.tab) ? route.query.tab : 'todo',
)
const projectFilter = computed(() =>
  typeof route.query.project === 'string' ? route.query.project : '',
)
const typeFilter = computed(() =>
  ['task', 'decision', 'issue'].includes(route.query.type) ? route.query.type : '',
)
const page = computed(() => {
  const value = Number(route.query.page)
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1
})

const TYPE_LABEL = { task: '任务', issue: '问题', decision: '决策', milestone: '里程碑' }
const TONE = {
  pending: { label: '待确认', status: 'review' },
  disputed: { label: '有异议', status: 'block' },
}
const AUDIT_LABEL = {
  create: '创建了',
  update: '更新了',
  accept: '验收通过',
  reject: '驳回',
  approve: '批准',
  block: '登记阻塞',
  archive: '归档',
  login: '登录',
  logout: '登出',
}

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

let loadSequence = 0

async function load() {
  const user = me.value
  if (!user) return
  const sequence = ++loadSequence
  const requestedProject = projectFilter.value
  state.loading = true
  state.error = ''
  state.feedError = ''
  try {
    const projectData = await projectsApi.listProjects()
    if (sequence !== loadSequence) return
    const projects = Array.isArray(projectData?.items) ? projectData.items : []
    state.projects = projects
    if (requestedProject && !projects.some((p) => p.id === requestedProject)) {
      throw new Error('项目不存在，或你不在该项目中')
    }
    // 工作台筛选与侧栏“当前项目”保持同一份选择。
    if (requestedProject) selectProject(requestedProject)
    else clearProject()
    const scopeProjects = requestedProject
      ? projects.filter((p) => p.id === requestedProject)
      : projects

    const myQuery = { ownerId: user.id }
    if (requestedProject) myQuery.project = requestedProject
    if (typeFilter.value) myQuery.type = typeFilter.value

    const [myItems, reviewGroups, confirmGroups, milestoneGroups] = await Promise.all([
      fetchAllItems(myQuery),
      Promise.all(
        scopeProjects.map((project) =>
          fetchAllItems({ project: project.id, status: 'review' }),
        ),
      ),
      Promise.all(
        scopeProjects.map((project) =>
          contributionsApi.listContributions({ project: project.id, member: user.id }),
        ),
      ),
      Promise.all(
        scopeProjects.map((project) =>
          fetchAllItems({ project: project.id, type: 'milestone' }),
        ),
      ),
    ])
    if (sequence !== loadSequence) return

    state.myItems = myItems
    state.reviewItems = reviewGroups
      .flat()
      .filter((item) => item?.reviewer?.id === user.id)
    state.confirmRows = confirmGroups
      .flatMap((group) => (Array.isArray(group?.items) ? group.items : []))
      .filter((row) => row.status !== 'confirmed')
    state.milestones = milestoneGroups
      .flat()
      .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')))

    const feedProject =
      scopeProjects.find((p) => p.role === 'owner') || scopeProjects[0] || null
    state.feed = []
    state.feedProjectName = feedProject?.name || ''
    if (feedProject) {
      try {
        const audit = await auditApi.listAuditLogs({
          project: feedProject.id,
          pageSize: 6,
        })
        if (sequence !== loadSequence) return
        state.feed = Array.isArray(audit?.items) ? audit.items : []
      } catch (error) {
        if (sequence !== loadSequence) return
        state.feedError =
          error?.status === 403
            ? '仅项目 owner 可查看审计动态'
            : error?.message || '动态加载失败'
      }
    }
  } catch (error) {
    if (sequence !== loadSequence) return
    state.error = error?.message || '工作台加载失败'
    state.myItems = []
    state.reviewItems = []
    state.confirmRows = []
    state.milestones = []
    state.feed = []
  } finally {
    if (sequence === loadSequence) state.loading = false
  }
}

function changeProjectFilter(projectId) {
  const id = String(projectId || '')
  if (id) selectProject(id)
  else clearProject()
  setQuery({ project: id || null, page: null })
}

watch(
  () => [me.value?.id || '', projectFilter.value, typeFilter.value],
  () => {
    if (me.value) load()
  },
  { immediate: true },
)

const myOpen = computed(() =>
  state.myItems.filter(
    (item) =>
      item.type !== 'milestone' && item.status !== 'done' && item.status !== 'cancelled',
  ),
)
const blockedItems = computed(() =>
  state.myItems.filter((item) => item.type !== 'milestone' && item.blocked),
)
const reviewItems = computed(() =>
  typeFilter.value
    ? state.reviewItems.filter((item) => item.type === typeFilter.value)
    : state.reviewItems,
)

const lists = computed(() => ({
  todo: myOpen.value,
  confirm: state.confirmRows,
  review: reviewItems.value,
  block: blockedItems.value,
}))

const tabs = computed(() => [
  { key: 'todo', label: '我的待办', count: lists.value.todo.length },
  { key: 'confirm', label: '待我确认', count: lists.value.confirm.length },
  { key: 'review', label: '待我验收', count: lists.value.review.length },
  { key: 'block', label: '被阻塞', count: lists.value.block.length },
])

const stats = computed(() => [
  {
    key: 'todo',
    label: '待我推进',
    value: lists.value.todo.length,
    note: `验收中 ${reviewItems.value.length} 件`,
  },
  {
    key: 'confirm',
    label: '待我确认',
    value: state.confirmRows.length,
    note: '贡献记录',
  },
  {
    key: 'review',
    label: '待我验收',
    value: reviewItems.value.length,
    note: '由我给出结论',
  },
  {
    key: 'block',
    label: '我被阻塞',
    value: blockedItems.value.length,
    note: '等待他人补字段',
    alert: true,
  },
])

const activeRows = computed(() => lists.value[tab.value] || [])
const totalRows = computed(() => activeRows.value.length)
const pageCount = computed(() => Math.max(1, Math.ceil(totalRows.value / PAGE_SIZE)))
const pagedRows = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE
  return activeRows.value.slice(start, start + PAGE_SIZE)
})
const rangeLabel = computed(() => {
  if (!totalRows.value) return '0 条'
  const start = (page.value - 1) * PAGE_SIZE + 1
  return `${start}–${Math.min(start + PAGE_SIZE - 1, totalRows.value)} / ${totalRows.value}`
})

watch([pageCount, page], ([count, current]) => {
  if (current > count) setQuery({ page: count === 1 ? null : count })
})

const projectsById = computed(() =>
  Object.fromEntries(state.projects.map((project) => [project.id, project])),
)

function projectName(id) {
  return projectsById.value[id]?.name || id
}

function typeLabel(item) {
  if (item?.tags?.includes('issue')) return '问题'
  return TYPE_LABEL[item?.type] || item?.type || ''
}

function typeTone(item) {
  const label = typeLabel(item)
  return label === '问题' ? 'is-issue' : label === '决策' ? 'is-dec' : ''
}

function fmtDate(value) {
  const text = typeof value === 'string' ? value.slice(0, 10) : ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  return match ? `${match[2]}-${match[3]}` : '未排期'
}

function fmtTime(value) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function todayLabel() {
  const now = new Date()
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()]
  return `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · 周${weekday}`
}

function activeTabLabel() {
  return tabs.value.find((entry) => entry.key === tab.value)?.label || '我的待办'
}

const emptyState = computed(() => {
  switch (tab.value) {
    case 'confirm':
      return {
        text: '没有待你确认的贡献记录',
        hint: '成员提交贡献后，会在这里等待你确认。',
        link: { to: '/contribution', label: '打开贡献确认' },
      }
    case 'review':
      return {
        text: '没有待你验收的事项',
        hint: '事项进入「待验收」且你是验收人时，会出现在这里。',
        link: null,
      }
    case 'block':
      return {
        text: '没有阻塞中的事项',
        hint: '事项被登记阻塞后，会在这里提醒你跟进。',
        link: null,
      }
    default:
      return {
        text: '没有待你推进的事项',
        hint: '从讨论转化一条事项，或直接在看板创建。',
        link: null,
      }
  }
})

const scopeName = computed(
  () => projectsById.value[projectFilter.value]?.name || '全部项目',
)
const canWrite = computed(() => {
  const scope = projectFilter.value
    ? state.projects.find((project) => project.id === projectFilter.value)
    : null
  return scope
    ? scope.role !== 'viewer' && scope.status !== 'archived'
    : state.projects.some((project) => project.role !== 'viewer' && project.status !== 'archived')
})
const archivedScopeProject = computed(() =>
  projectFilter.value ? state.projects.find((project) => project.id === projectFilter.value) || null : null,
)
const createTarget = computed(() => {
  const target =
    projectFilter.value ||
    state.projects.find((project) => project.role !== 'viewer' && project.status !== 'archived')?.id ||
    state.projects[0]?.id
  return target ? `/project/${target}/board?new=1` : null
})

/* 新建项目：POST /api/projects → 通知侧栏刷新项目列表 → 进入新项目看板。 */
const projectDialog = reactive({
  open: false,
  saving: false,
  error: '',
  name: '',
  goal: '',
  startDate: '',
  dueDate: '',
})

function openProjectDialog() {
  projectDialog.open = true
  projectDialog.error = ''
  projectDialog.name = ''
  projectDialog.goal = ''
  projectDialog.startDate = ''
  projectDialog.dueDate = ''
}

function closeProjectDialog() {
  if (projectDialog.saving) return
  projectDialog.open = false
}

async function submitProject() {
  if (projectDialog.saving) return
  const name = projectDialog.name.trim()
  if (!name) {
    projectDialog.error = '请输入项目名称'
    return
  }
  if (projectDialog.startDate && projectDialog.dueDate && projectDialog.dueDate < projectDialog.startDate) {
    projectDialog.error = '计划完成日期不能早于开始日期'
    return
  }
  projectDialog.saving = true
  projectDialog.error = ''
  try {
    const created = await projectsApi.createProject({
      name,
      goal: projectDialog.goal.trim() || undefined,
      startDate: projectDialog.startDate || undefined,
      dueDate: projectDialog.dueDate || undefined,
    })
    projectDialog.open = false
    window.dispatchEvent(new Event('hesio:projects-changed'))
    if (created?.id) {
      await router.push(`/project/${created.id}/board`)
    } else {
      await load()
    }
  } catch (error) {
    projectDialog.error = error?.message || '创建项目失败，请稍后重试'
  } finally {
    projectDialog.saving = false
  }
}

const milestoneDone = computed(
  () => state.milestones.filter((item) => item.status === 'done').length,
)
const upcomingMilestones = computed(() =>
  state.milestones
    .filter((item) => item.status !== 'done' && item.status !== 'cancelled')
    .slice(0, 3),
)
const milestoneProgress = computed(() =>
  state.milestones.length
    ? Math.round((milestoneDone.value / state.milestones.length) * 100)
    : 0,
)

function daysUntil(value) {
  const text = typeof value === 'string' ? value.slice(0, 10) : ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return null
  const target = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target - today) / 86400000)
}

function milestoneNote(item) {
  const days = daysUntil(item.dueDate)
  if (days === null) return '未排期'
  if (days === 0) return '今天到期'
  return days > 0 ? `剩余 ${days} 天` : `已逾期 ${Math.abs(days)} 天`
}

function feedLink(entry) {
  if (entry?.targetType === 'item' && entry.targetId) return `/item/${entry.targetId}`
  if (entry?.targetType === 'change_request' && entry.targetId) return '/changes'
  return ''
}
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="archivedScopeProject" />
    <div class="page-head">
      <div>
        <p class="kicker">{{ todayLabel() }}</p>
        <h1 class="page-title">工作台</h1>
        <p class="page-sub">
          {{ state.loading ? '正在同步…' : `${lists.todo.length} 件待你推进 · ${lists.block.length} 件阻塞` }}
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" @click="openProjectDialog">
          <Icon name="plus" :size="14" />
          新建项目
        </button>
        <router-link v-if="canWrite" to="/discussions" class="btn">
          <Icon name="chat" :size="14" />
          从讨论转化
        </router-link>
        <router-link v-if="canWrite && createTarget" :to="createTarget" class="btn btn--primary">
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

    <div class="metrics">
      <button
        v-for="s in stats"
        :key="s.key"
        type="button"
        class="metric"
        :class="{ 'is-alert': s.alert, 'is-active': tab === s.key }"
        @click="setQuery({ tab: s.key, page: null })"
      >
        <span class="metric-k">{{ s.label }}</span>
        <span class="metric-v num">{{ state.loading ? '—' : s.value }}</span>
        <span class="metric-n">{{ s.note }}</span>
      </button>
    </div>

    <div class="cols">
      <PanelBox grow flush class="list-panel">
        <div class="list-head">
          <div class="tabs list-tabs">
            <button
              v-for="t in tabs"
              :key="t.key"
              class="tab"
              :class="{ 'is-active': tab === t.key }"
              @click="setQuery({ tab: t.key, page: null })"
            >
              {{ t.label }}
              <i class="tab-count num">{{ state.loading ? '—' : t.count }}</i>
            </button>
          </div>
          <div class="list-filters">
            <select
              class="select"
              :value="projectFilter"
              aria-label="按项目筛选"
              @change="changeProjectFilter($event.target.value)"
            >
              <option value="">全部项目</option>
              <option v-for="p in state.projects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
            <select
              class="select"
              :value="typeFilter"
              aria-label="按类型筛选"
              @change="setQuery({ type: $event.target.value || null, page: null })"
            >
              <option value="">全部类型</option>
              <option value="task">任务</option>
              <option value="issue">问题</option>
              <option value="decision">决策</option>
            </select>
          </div>
        </div>

        <div class="rows scroll-y">
          <template v-if="state.loading">
            <div v-for="i in 6" :key="i" class="sk-row">
              <span class="sk" style="width: 58px; height: 10px" />
              <div class="sk-row-main">
                <span class="sk" style="width: 46%; height: 11px" />
                <span class="sk" style="width: 30%; height: 9px" />
              </div>
              <span class="sk" style="width: 46px; height: 18px" />
            </div>
          </template>

          <template v-else>
            <template v-if="tab === 'confirm'">
              <router-link
                v-for="row in pagedRows"
                :key="row.id"
                :to="{ path: '/contribution', query: { project: row.projectId, contribution: row.id } }"
                class="wrow"
                :data-contribution-id="row.id"
              >
                <span class="wrow-code num">{{ row.items?.[0]?.code || row.items?.[0]?.itemId || row.id }}</span>
                <div class="wrow-main">
                  <div class="wrow-title">{{ row.items?.[0]?.title || '贡献记录' }}</div>
                  <div class="wrow-meta">
                    <span>{{ projectName(row.projectId) }}</span>
                    <span class="dot">·</span>
                    <span>{{ (row.types || []).join('、') || '贡献' }}</span>
                    <template v-if="row.evidence?.[0]?.count">
                      <span class="dot">·</span>
                      <span class="num">{{ row.evidence[0].count }} 次</span>
                    </template>
                    <template v-if="row.note">
                      <span class="dot">·</span>
                      <span>{{ row.note }}</span>
                    </template>
                  </div>
                </div>
                <div class="wrow-right">
                  <span class="wrow-type">{{ row.member?.name || '—' }}</span>
                  <StatusPill
                    :status="TONE[row.status]?.status || 'review'"
                    :label="TONE[row.status]?.label || row.status"
                  />
                </div>
              </router-link>
            </template>

            <template v-else>
              <router-link
                v-for="it in pagedRows"
                :key="it.id"
                :to="`/item/${it.id}`"
                class="wrow"
                :class="{ 'is-blocked': it.blocked }"
              >
                <span class="wrow-code num">{{ it.code }}</span>
                <div class="wrow-main">
                  <div class="wrow-title">{{ it.title }}</div>
                  <div class="wrow-meta">
                    <span>{{ projectName(it.projectId) }}</span>
                    <span class="dot">·</span>
                    <span>{{ it.stage?.name || '未分阶段' }}</span>
                    <span class="dot">·</span>
                    <span class="num">截止 {{ fmtDate(it.dueDate) }}</span>
                    <template v-if="it.blocked">
                      <span class="dot">·</span>
                      <span class="cl-block">{{ it.blockReason || '已阻塞' }}</span>
                    </template>
                  </div>
                </div>
                <div class="wrow-right">
                  <span class="wrow-type" :class="typeTone(it)">{{ typeLabel(it) }}</span>
                  <div class="avatars">
                    <PersonAvatar v-if="it.owner" :name="it.owner.name" :size="22" />
                  </div>
                  <StatusPill :status="it.status" />
                </div>
              </router-link>
            </template>

            <div v-if="!totalRows" class="empty">
              <span>{{ emptyState.text }}</span>
              <span>{{ emptyState.hint }}</span>
              <div class="empty-actions">
                <button v-if="!state.projects.length" type="button" class="btn btn--sm btn--primary" @click="openProjectDialog">
                  新建项目
                </button>
                <router-link v-if="emptyState.link" :to="emptyState.link.to" class="btn btn--sm">
                  {{ emptyState.link.label }}
                </router-link>
                <router-link v-if="canWrite" to="/discussions" class="btn btn--sm">
                  从讨论转化
                </router-link>
              </div>
            </div>
          </template>
        </div>

        <div v-if="!state.loading && totalRows > PAGE_SIZE" class="pager">
          <span>第 {{ page }} / {{ pageCount }} 页 · {{ rangeLabel }}</span>
          <div class="pager-btns">
            <button
              class="btn btn--sm btn--ghost"
              :disabled="page <= 1"
              @click="setQuery({ page: page - 1 <= 1 ? null : page - 1 })"
            >
              上一页
            </button>
            <button
              class="btn btn--sm btn--ghost"
              :disabled="page >= pageCount"
              @click="setQuery({ page: page + 1 })"
            >
              下一页
            </button>
          </div>
        </div>
      </PanelBox>

      <div class="side">
        <PanelBox title="项目动态" :note="state.feedProjectName">
          <template #action>
            <button class="mini-link" @click="load">刷新</button>
          </template>

          <div v-if="state.loading" class="feed-skeleton">
            <div v-for="i in 3" :key="i" class="sk-feed">
              <span class="sk" style="width: 22px; height: 22px; border-radius: 50%" />
              <div class="sk-row-main">
                <span class="sk" style="width: 74%; height: 10px" />
                <span class="sk" style="width: 42%; height: 9px" />
              </div>
            </div>
          </div>
          <div v-else-if="state.feedError" class="feed-note">{{ state.feedError }}</div>
          <ul v-else-if="state.feed.length" class="feed">
            <li v-for="f in state.feed" :key="f.id">
              <PersonAvatar :name="f.actor?.name || '系统'" :size="22" />
              <div class="feed-txt">
                <p>
                  <component
                    :is="feedLink(f) ? 'router-link' : 'span'"
                    :to="feedLink(f) || undefined"
                    class="feed-link"
                  >
                    <b>{{ f.actor?.name || '系统' }}</b> {{ AUDIT_LABEL[f.action] || f.action }}
                    {{ f.targetLabel || '' }}
                  </component>
                </p>
                <span class="num">{{ fmtTime(f.createdAt) }}</span>
              </div>
            </li>
          </ul>
          <div v-else class="feed-note">暂无动态记录</div>
        </PanelBox>

        <PanelBox title="里程碑" :note="scopeName">
          <div v-if="state.loading" class="feed-skeleton">
            <span class="sk" style="width: 60%; height: 11px" />
            <span class="sk" style="width: 38%; height: 10px; margin-top: 8px" />
          </div>
          <template v-else-if="state.milestones.length">
            <div v-if="upcomingMilestones.length" class="ms-top">
              <span class="ms-id num">{{ upcomingMilestones[0].code }}</span>
              <span class="ms-name">{{ upcomingMilestones[0].title }}</span>
            </div>
            <div v-if="upcomingMilestones.length" class="ms-date">
              <span class="num">{{ fmtDate(upcomingMilestones[0].dueDate) }}</span>
              <span class="dot">·</span>
              <span>{{ milestoneNote(upcomingMilestones[0]) }}</span>
            </div>
            <div class="bar ms-bar"><i :style="{ width: milestoneProgress + '%' }" /></div>
            <div class="ms-foot">
              <span class="num">{{ milestoneDone }} / {{ state.milestones.length }}</span>
              <span>已完成里程碑</span>
            </div>
            <div class="ms-list">
              <div v-for="m in upcomingMilestones" :key="m.id" class="ms-item">
                <i class="ms-dot" :class="{ 'is-done': m.status === 'done' }" />
                <span class="num">{{ m.code }}</span>
                <span class="ms-item-title">{{ m.title }}</span>
                <span class="muted-3">{{ milestoneNote(m) }}</span>
              </div>
            </div>
          </template>
          <div v-else class="feed-note">该项目还没有里程碑</div>
        </PanelBox>
      </div>
    </div>
  </div>

    <div v-if="projectDialog.open" class="modal-mask" @click.self="closeProjectDialog">
      <section class="modal card" role="dialog" aria-modal="true" aria-label="新建项目">
        <header class="modal-head">
          <h3 class="modal-title">新建项目</h3>
          <button class="btn btn--sm btn--ghost" type="button" aria-label="关闭" @click="closeProjectDialog">
            <Icon name="x" :size="14" />
          </button>
        </header>

        <div class="modal-body">
          <div class="form-col">
            <label class="label" for="npj-name">项目名称</label>
            <input
              id="npj-name"
              v-model="projectDialog.name"
              class="field"
              maxlength="60"
              placeholder="例如：Hesio v1.1 迭代"
              :disabled="projectDialog.saving"
              @keydown.enter.prevent="submitProject"
            />
          </div>

          <div class="form-col">
            <label class="label" for="npj-goal">项目目标</label>
            <textarea
              id="npj-goal"
              v-model="projectDialog.goal"
              class="field field--area"
              rows="3"
              maxlength="300"
              placeholder="一句话说明这个项目要达成什么（选填）"
              :disabled="projectDialog.saving"
            />
          </div>

          <div class="form-row">
            <div class="form-col">
              <label class="label" for="npj-start">开始日期</label>
              <input id="npj-start" v-model="projectDialog.startDate" class="field" type="date" :disabled="projectDialog.saving" />
            </div>
            <div class="form-col">
              <label class="label" for="npj-due">计划完成日期</label>
              <input id="npj-due" v-model="projectDialog.dueDate" class="field" type="date" :disabled="projectDialog.saving" />
            </div>
          </div>

          <p class="modal-hint">
            创建后你将成为项目负责人，系统默认生成「需求 → 设计 → 开发 → 测试 → 发布」五个阶段，可在项目内继续调整阶段、成员与里程碑。
          </p>

          <div v-if="projectDialog.error" class="note note--warn">{{ projectDialog.error }}</div>
        </div>

        <footer class="modal-foot">
          <span class="muted-3">项目创建后立即可用</span>
          <div class="modal-actions">
            <button class="btn" type="button" :disabled="projectDialog.saving" @click="closeProjectDialog">取消</button>
            <button class="btn btn--primary" type="button" :disabled="projectDialog.saving" @click="submitProject">
              {{ projectDialog.saving ? '正在创建…' : '创建项目' }}
            </button>
          </div>
        </footer>
      </section>
    </div>
</template>

<style scoped>
.metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  background: var(--bg-card);
  flex: 0 0 auto;
  overflow: hidden;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 16px 20px;
  border-right: 1px solid var(--line);
  background: transparent;
  text-align: left;
  transition: background var(--dur-fast) var(--ease);
}

.metric:hover {
  background: var(--bg-hover);
}

.metric:last-child {
  border-right: 0;
}

.metric.is-active {
  background: var(--bg-card-2);
}

.metric-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.metric-v {
  font-size: 22px;
  line-height: 1.3;
  color: var(--txt);
}

.metric-n {
  font-size: 11px;
  color: var(--txt-3);
}

.metric.is-alert .metric-v {
  color: var(--st-block-fg);
}

.err-bar {
  align-items: center;
  flex: 0 0 auto;
}

.err-retry {
  margin-left: auto;
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 16px;
  flex: 1 1 auto;
  min-height: 0;
}

.list-panel {
  overflow: hidden;
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.list-tabs {
  border-bottom: 0;
  gap: 24px;
}

.list-tabs .tab {
  padding: 14px 0 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tab-count {
  font-style: normal;
  font-size: 11px;
  color: var(--txt-3);
}

.list-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.select {
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt-2);
  font-size: 11.5px;
}

.select:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.rows {
  flex: 1 1 auto;
  min-height: 0;
}

.wrow {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
  transition: background var(--dur-fast) var(--ease);
}

.wrow:last-child {
  border-bottom: 0;
}

.wrow:hover {
  background: var(--bg-hover);
}

.wrow.is-blocked {
  border-left-color: var(--st-block-fg);
}

.wrow-code {
  width: 68px;
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-3);
}

.wrow-main {
  flex: 1 1 auto;
  min-width: 0;
}

.wrow-title {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wrow-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
  overflow: hidden;
}

.dot {
  color: var(--txt-3);
  opacity: 0.6;
}

.cl-block {
  color: var(--st-block-fg);
}

.wrow-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
}

.wrow-type {
  font-size: 11px;
  color: var(--txt-3);
}

.wrow-type.is-issue {
  color: var(--type-issue);
}

.wrow-type.is-dec {
  color: var(--type-dec);
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.pager-btns {
  display: flex;
  gap: 6px;
}

.pager button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow-y: auto;
}

.mini-link {
  font-size: 11.5px;
  color: var(--txt-3);
}

.mini-link:hover {
  color: var(--brand);
}

.feed {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.feed li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.feed-txt p {
  font-size: 12.5px;
  line-height: 1.5;
}

.feed-link {
  transition: color var(--dur-fast) var(--ease);
}

a.feed-link:hover {
  color: var(--brand);
}

.feed-txt b {
  font-weight: 500;
}

.feed-txt span {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.feed-note {
  padding: 8px 0;
  font-size: 12px;
  color: var(--txt-3);
}

.feed-skeleton {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sk-feed {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.ms-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ms-id {
  font-size: 12px;
  color: var(--txt-2);
}

.ms-name {
  font-size: 13px;
}

.ms-date {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--txt-2);
}

.ms-bar {
  margin-top: 12px;
}

.ms-bar > i {
  background: var(--txt-2);
}

.ms-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-3);
}

.ms-list {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ms-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.ms-item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ms-item .muted-3 {
  margin-left: auto;
  font-size: 11px;
  white-space: nowrap;
}

.ms-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1px solid var(--line-2);
  background: transparent;
}

.ms-dot.is-done {
  background: var(--st-done-fg);
  border-color: var(--st-done-fg);
}

.sk-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--line);
}

.sk-row-main {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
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

.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.modal {
  width: min(560px, 100%);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}

.modal-title {
  font-size: 14px;
  font-weight: 500;
}

.modal-body {
  padding: 16px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.modal-body .label {
  display: block;
  margin-bottom: 4px;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.form-col {
  min-width: 0;
}

.modal-body .field {
  height: 34px;
  font-size: 12.5px;
}

.modal-body .field--area {
  height: auto;
  padding: 8px 10px;
  line-height: 1.5;
  resize: vertical;
}

.modal-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}

.modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
}

.modal-actions {
  display: flex;
  gap: 8px;
}

.modal-foot .btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
