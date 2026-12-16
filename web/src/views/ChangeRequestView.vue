<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import {
  approveChange,
  createChange,
  getChange,
  listChanges,
  listPlanVersions,
  rebaseChange,
  rejectChange,
  reviseChange,
} from '@/api/changes'
import { getProject, listProjectItems, listProjects } from '@/api/projects'
import { getItem } from '@/api/items'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const router = useRouter()
const { user } = useAuth()
const { notifyError, notifySuccess } = useToast()

const projects = ref([])
const projectId = ref('')
const project = ref(null)
const projectItems = ref([])
const itemsLoading = ref(false)

const changes = ref([])
const activeId = ref('')
const cur = ref(null)
const listLoading = ref(false)
const listError = ref('')
const detailLoading = ref(false)

const onlyMine = ref(false)
const opinion = ref('')
const decisionError = ref('')
const deciding = ref('')
const rebasing = ref(false)
const planVersions = ref([])

const createOpen = ref(false)
const createForm = ref({ title: '', reason: '', itemIds: [], dueDate: '', stageId: '', dependencies: {} })
const originalDependencies = ref({})
const dependenciesLoading = ref({})
const dependencyErrors = ref({})
const createError = ref('')
const creating = ref(false)

const STATUS_META = {
  pending: { status: 'pending', label: '待审批' },
  approved: { status: 'approved', label: '已批准' },
  rejected: { status: 'rejected', label: '已拒绝' },
  revise: { status: 'recheck', label: '需修改' },
}

function statusMeta(status) {
  return STATUS_META[status] || { status: 'todo', label: status }
}

function personName(person) {
  if (!person) return '未指派'
  return person.shortName || person.name || '未知'
}

function fmtDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const two = (n) => String(n).padStart(2, '0')
  return `${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

function fmtDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const two = (n) => String(n).padStart(2, '0')
  return `${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

function memberName(userId) {
  const member = (project.value?.members || []).find((m) => m.user?.id === userId)
  return member ? personName(member.user) : userId ? '成员' : '未指派'
}

function stageName(stageId) {
  if (!stageId) return '—'
  return (project.value?.stages || []).find((s) => s.id === stageId)?.name || '—'
}

const projectName = computed(() => project.value?.name || '')
const projectStages = computed(() => project.value?.stages || [])
const canDecide = computed(() => {
  if (!cur.value || cur.value.status !== 'pending' || !user.value || project.value?.status === 'archived') return false
  if (project.value?.role === 'owner') return true
  return (cur.value.reviewers || []).some((r) => r.id === user.value.id)
})

const baselineReview = computed(() => cur.value?.baselineReview || null)
const currentVersion = computed(() => cur.value?.currentVersion ?? planVersions.value[0]?.version ?? 0)
const canRebase = computed(() => {
  if (!cur.value || cur.value.status !== 'pending' || !baselineReview.value?.pending) return false
  if (!user.value || project.value?.status === 'archived' || project.value?.role === 'viewer') return false
  return project.value?.role === 'owner' || cur.value.applicant?.id === user.value.id
})

function dependencyText(ids) {
  const list = Array.isArray(ids) ? ids : []
  if (!list.length) return '无前置'
  return list.map((id) => projectItems.value.find((it) => it.id === id)?.code || id).join('、')
}

function dependencyPairText(pairs) {
  return (pairs || [])
    .map((pair) => `${dependencyText([pair.itemId])} → ${dependencyText([pair.dependsOnItemId])}`)
    .join('、')
}

function differenceText(d) {
  if (d.field === 'item') return '已不在当前计划'
  if (d.field === 'planVersion') return `v${d.before} → v${d.current}`
  const before = d.before ?? '—'
  const current = d.current ?? '—'
  if (d.field === 'ownerId' || d.field === 'reviewerId') return `${memberName(before)} → ${memberName(current)}`
  if (d.field === 'stageId') return `${stageName(before)} → ${stageName(current)}`
  if (d.field === 'dependsOn') return `${dependencyText(before)} → ${dependencyText(current)}`
  if (d.field === 'dueDate' || d.field === 'startDay' || d.field === 'endDay') {
    return `${fmtDate(before)} → ${fmtDate(current)}`
  }
  return `${before} → ${current}`
}

function differenceField(field) {
  return {
    planVersion: '计划版本',
    status: '状态',
    stageId: '阶段',
    ownerId: '负责人',
    reviewerId: '验收人',
    dueDate: '截止日期',
    startDay: '开始日',
    endDay: '结束日',
    dependsOn: '前置依赖',
    item: '事项',
  }[field] || field
}

const visibleChanges = computed(() => {
  if (!onlyMine.value || project.value?.role === 'owner') return changes.value
  const me = user.value?.id
  return changes.value.filter((c) => (c.reviewers || []).some((r) => r.id === me))
})

const beforeItems = computed(() => {
  const map = new Map()
  for (const entry of cur.value?.before?.items || []) map.set(entry.id || entry.itemId, entry)
  return map
})

const afterItems = computed(() => {
  const map = new Map()
  for (const entry of cur.value?.after?.items || []) map.set(entry.itemId, entry)
  return map
})

const affectedRows = computed(() => {
  if (!cur.value) return []
  return (cur.value.affectedItems || []).map((item) => {
    const before = beforeItems.value.get(item.id) || {}
    const afterEntry = afterItems.value.get(item.id) || {}
    const patch = afterEntry.changes || {}
    const after = afterEntry.after || {}
    const oldDeps = Array.isArray(before.dependsOn) ? before.dependsOn : []
    const newDeps = Array.isArray(after.dependsOn) ? after.dependsOn : oldDeps
    const addedDeps = newDeps.filter((id) => !oldDeps.includes(id))
    const removedDeps = oldDeps.filter((id) => !newDeps.includes(id))
    return {
      id: item.id,
      code: item.code,
      title: item.title,
      status: after.status || item.status,
      oldDue: fmtDate(before.dueDate),
      newDue: patch.dueDate !== undefined ? fmtDate(patch.dueDate) : fmtDate(before.dueDate),
      oldOwner: memberName(before.ownerId),
      newOwner: patch.ownerId !== undefined ? memberName(patch.ownerId) : memberName(before.ownerId),
      oldStage: stageName(before.stageId),
      newStage: patch.stageId !== undefined ? stageName(patch.stageId) : stageName(before.stageId),
      hasOwner: patch.ownerId !== undefined,
      hasStage: patch.stageId !== undefined,
      hasDepPatch: Array.isArray(patch.dependsOnItemIds),
      addedDepsText: dependencyText(addedDeps),
      removedDepsText: dependencyText(removedDeps),
      addedDepsCount: addedDeps.length,
      removedDepsCount: removedDeps.length,
      oldDepsText: dependencyText(oldDeps),
      newDepsText: dependencyText(newDeps),
    }
  })
})

const affectedNote = computed(() => {
  if (!cur.value) return ''
  const count = affectedRows.value.length
  return `${count} 项 · 批准后按快照写入计划`
})

async function loadProjects() {
  try {
    const data = await listProjects()
    projects.value = data?.items || []
    const queryProject = typeof route.query.project === 'string' ? route.query.project : ''
    // 兼容旧通知里的 /changes/:id：没有 project 查询参数时由变更单反查所属项目。
    let targetProject = queryProject
    // 旧地址 /changes/:id 的同页跳转与带查询参数的地址都以变更单实际所属项目为准。
    if (typeof route.params.changeId === 'string' && route.params.changeId) {
      try {
        const legacyTarget = await getChange(route.params.changeId)
        targetProject = String(legacyTarget?.projectId || '')
      } catch (error) {
        notifyError(error)
        targetProject = queryProject
      }
    }
    const exists = projects.value.some((p) => p.id === targetProject)
    projectId.value = exists ? targetProject : projects.value[0]?.id || ''
    if (projectId.value) {
      await loadProject()
      await loadList()
    }
  } catch (error) {
    notifyError(error)
  }
}

async function loadProject() {
  planVersions.value = []
  try {
    project.value = await getProject(projectId.value)
    try {
      const versions = await listPlanVersions(projectId.value)
      planVersions.value = versions?.versions || []
    } catch (error) {
      // 版本记录不可用时仍允许处理变更；不把版本查询失败当成致命错误。
      planVersions.value = []
    }
    await loadProjectItems()
  } catch (error) {
    project.value = null
    notifyError(error)
  }
}

async function loadProjectItems() {
  itemsLoading.value = true
  try {
    const data = await listProjectItems(projectId.value, { pageSize: 100 })
    projectItems.value = data?.items || []
  } catch (error) {
    projectItems.value = []
    notifyError(error)
  } finally {
    itemsLoading.value = false
  }
}

async function loadList() {
  if (!projectId.value) {
    changes.value = []
    cur.value = null
    return
  }
  listLoading.value = true
  listError.value = ''
  try {
    const data = await listChanges({
      project: projectId.value,
      status: onlyMine.value ? 'pending' : undefined,
      pageSize: 100,
    })
    changes.value = data?.items || []
    const queryId = typeof route.query.change === 'string'
      ? route.query.change
      : (typeof route.params.changeId === 'string' ? route.params.changeId : '')
    const preferred = visibleChanges.value.find((c) => c.id === activeId.value)
      || visibleChanges.value.find((c) => c.id === queryId || c.code === queryId)
      || visibleChanges.value[0]
    if (preferred) {
      await selectChange(preferred.id, { replaceQuery: false })
    } else {
      activeId.value = ''
      cur.value = null
    }
  } catch (error) {
    listError.value = error?.message || '变更列表加载失败'
    notifyError(error)
  } finally {
    listLoading.value = false
  }
}

async function selectChange(id, options = {}) {
  if (!id) return
  activeId.value = id
  if (options.replaceQuery !== false) {
    router.replace({ name: 'changes', query: { ...route.query, project: projectId.value, change: id } })
  }
  const fromList = changes.value.find((c) => c.id === id)
  if (fromList) cur.value = fromList
  detailLoading.value = true
  try {
    cur.value = await getChange(id)
  } catch (error) {
    if (!fromList) {
      cur.value = null
      notifyError(error)
    }
  } finally {
    detailLoading.value = false
    opinion.value = ''
    decisionError.value = ''
  }
}

async function onProjectChange() {
  activeId.value = ''
  cur.value = null
  opinion.value = ''
  await router.replace({
    name: 'changes',
    query: { ...route.query, project: projectId.value, change: undefined },
  })
  await loadProject()
  await loadList()
}

async function applyFilter() {
  await loadList()
}

async function decide(kind) {
  if (!cur.value || deciding.value) return
  const reason = opinion.value.trim()
  if (kind !== 'approve' && !reason) {
    decisionError.value = '退回或拒绝时必须填写理由'
    return
  }
  if (kind === 'approve' && baselineReview.value?.stale) {
    decisionError.value = '计划基线已变化，请先重新核对变更差异，再决定是否批准'
    return
  }
  deciding.value = kind
  decisionError.value = ''
  try {
    let updated
    if (kind === 'approve') updated = await approveChange(cur.value.id, reason ? { reason } : {})
    else if (kind === 'revise') updated = await reviseChange(cur.value.id, { reason })
    else updated = await rejectChange(cur.value.id, { reason })
    if (updated) {
      cur.value = updated
      const index = changes.value.findIndex((c) => c.id === updated.id)
      if (index >= 0) changes.value.splice(index, 1, updated)
      else changes.value.unshift(updated)
    }
    opinion.value = ''
    notifySuccess(kind === 'approve' ? '已批准并应用' : kind === 'revise' ? '已退回修改' : '已拒绝')
    if (kind === 'approve') await loadProject()
    await loadListQuietly()
  } catch (error) {
    decisionError.value = error?.message || '审批失败'
    if (error?.code === 'plan_baseline_changed' && cur.value) {
      const details = error.details || {}
      const differences = Array.isArray(details.differences) ? details.differences : []
      cur.value = {
        ...cur.value,
        currentVersion: details.currentVersion ?? cur.value.currentVersion,
        baselineReview: {
          ...(cur.value.baselineReview || {}),
          legacy: false,
          pending: cur.value.status === 'pending',
          stale: true,
          baselineVersion: details.baselineVersion ?? cur.value.baselineVersion,
          currentVersion: details.currentVersion ?? cur.value.currentVersion,
          differences,
        },
      }
    }
    notifyError(error)
  } finally {
    deciding.value = ''
  }
}

async function rebaseCurrent() {
  if (!cur.value || rebasing.value || !canRebase.value) return
  rebasing.value = true
  decisionError.value = ''
  try {
    const updated = await rebaseChange(cur.value.id)
    if (updated) {
      cur.value = updated
      const index = changes.value.findIndex((c) => c.id === updated.id)
      if (index >= 0) changes.value.splice(index, 1, updated)
    }
    opinion.value = ''
    notifySuccess('已按当前计划重新核对申请基线')
    await loadProject()
    await loadListQuietly()
  } catch (error) {
    decisionError.value = error?.message || '重新核对基线失败'
    notifyError(error)
  } finally {
    rebasing.value = false
  }
}

async function loadListQuietly() {
  try {
    await loadList()
  } catch (error) {
    // 静默刷新失败不覆盖当前详情
  }
}

function openCreate() {
  if (!projectId.value) return
  createForm.value = { title: '', reason: '', itemIds: [], dueDate: '', stageId: '', dependencies: {} }
  originalDependencies.value = {}
  dependenciesLoading.value = {}
  dependencyErrors.value = {}
  createError.value = ''
  createOpen.value = true
  if (!projectItems.value.length) loadProjectItems()
}

function dependencyIdsOf(detail) {
  return (Array.isArray(detail?.dependsOn) ? detail.dependsOn : [])
    .map((dep) => (typeof dep === 'string' ? dep : dep?.id))
    .filter(Boolean)
}

function sameDependencySet(a = [], b = []) {
  if (a.length !== b.length) return false
  const left = [...a].sort()
  const right = [...b].sort()
  return left.every((id, index) => id === right[index])
}

function hasDependencyChange(itemId) {
  const current = createForm.value.dependencies[itemId]
  const original = originalDependencies.value[itemId] || []
  return Array.isArray(current) && !sameDependencySet(current, original)
}

const hasAnyDependencyChange = computed(() => createForm.value.itemIds.some((id) => hasDependencyChange(id)))

function isOriginalDependency(itemId, depId) {
  return (originalDependencies.value[itemId] || []).includes(depId)
}

async function toggleItem(id) {
  const list = createForm.value.itemIds
  const index = list.indexOf(id)
  if (index >= 0) {
    list.splice(index, 1)
    const dependencies = { ...createForm.value.dependencies }
    delete dependencies[id]
    createForm.value.dependencies = dependencies
    const original = { ...originalDependencies.value }
    delete original[id]
    originalDependencies.value = original
    const loading = { ...dependenciesLoading.value }
    delete loading[id]
    dependenciesLoading.value = loading
    const errors = { ...dependencyErrors.value }
    delete errors[id]
    dependencyErrors.value = errors
    return
  }
  list.push(id)
  // 后端 dependsOnItemIds 是「完整前置集合」。编辑前先读取当前完整集合，
  // 避免只提交新追加的一条而把事项原有依赖意外替换掉。
  dependenciesLoading.value = { ...dependenciesLoading.value, [id]: true }
  try {
    const detail = await getItem(id)
    if (!createForm.value.itemIds.includes(id)) return
    const current = dependencyIdsOf(detail)
    createForm.value.dependencies = { ...createForm.value.dependencies, [id]: current }
    originalDependencies.value = { ...originalDependencies.value, [id]: [...current] }
  } catch (error) {
    if (createForm.value.itemIds.includes(id)) {
      dependencyErrors.value = { ...dependencyErrors.value, [id]: error?.message || '读取现有前置依赖失败' }
      notifyError(error)
    }
  } finally {
    if (dependenciesLoading.value[id]) {
      const loading = { ...dependenciesLoading.value }
      delete loading[id]
      dependenciesLoading.value = loading
    }
  }
}

function createDependencyOptions(itemId) {
  const chosen = createForm.value.dependencies[itemId] || []
  return projectItems.value.filter((it) => it.id !== itemId
    && it.status !== 'cancelled'
    && !chosen.includes(it.id))
}

function addCreateDependency(itemId, event) {
  const depId = event?.target?.value
  if (!depId || !Array.isArray(createForm.value.dependencies[itemId])) return
  const dependencies = { ...createForm.value.dependencies }
  dependencies[itemId] = [...(dependencies[itemId] || []), depId]
  createForm.value.dependencies = dependencies
  if (event?.target) event.target.value = ''
}

function removeCreateDependency(itemId, depId) {
  const dependencies = { ...createForm.value.dependencies }
  dependencies[itemId] = (dependencies[itemId] || []).filter((id) => id !== depId)
  createForm.value.dependencies = dependencies
}

function createItemLabel(itemId) {
  const item = projectItems.value.find((it) => it.id === itemId)
  return item ? `${item.code} ${item.title}` : itemId
}

async function submitCreate() {
  const title = createForm.value.title.trim()
  const reason = createForm.value.reason.trim()
  if (!title) {
    createError.value = '请填写变更标题'
    return
  }
  if (!reason) {
    createError.value = '请填写变更原因'
    return
  }
  if (!createForm.value.itemIds.length) {
    createError.value = '请至少选择一个受影响事项'
    return
  }
  if (createForm.value.itemIds.some((id) => dependenciesLoading.value[id])) {
    createError.value = '正在读取事项的当前前置依赖，请稍候再提交'
    return
  }
  if (createForm.value.itemIds.some((id) => dependencyErrors.value[id])) {
    createError.value = '部分事项的现有前置依赖读取失败，请取消后重试或重新勾选该事项'
    return
  }
  creating.value = true
  createError.value = ''
  try {
    const items = createForm.value.itemIds.map((itemId) => {
      const patch = { itemId }
      if (createForm.value.dueDate) patch.dueDate = createForm.value.dueDate
      if (createForm.value.stageId) patch.stageId = createForm.value.stageId
      const dependencies = createForm.value.dependencies[itemId]
      const original = originalDependencies.value[itemId] || []
      if (Array.isArray(dependencies) && !sameDependencySet(dependencies, original)) {
        patch.dependsOnItemIds = [...dependencies]
      }
      return patch
    })
    const created = await createChange({
      projectId: projectId.value,
      title,
      reason,
      items,
    })
    createOpen.value = false
    notifySuccess(`变更 ${created?.code || ''} 已提交审批`)
    if (created) {
      changes.value = [created, ...changes.value]
      activeId.value = created.id
      cur.value = created
      await router.replace({
        name: 'changes',
        query: { ...route.query, project: projectId.value, change: created.id },
      })
    }
    await loadListQuietly()
  } catch (error) {
    createError.value = error?.message || '提交失败'
    notifyError(error)
  } finally {
    creating.value = false
  }
}

async function canonicalizeLegacyChange(id) {
  if (route.params.changeId === id && projectId.value && activeId.value === id) {
    await router.replace({
      name: 'changes',
      query: { ...route.query, project: projectId.value, change: id },
    })
  }
}

onMounted(async () => {
  await loadProjects()
  const legacyId = typeof route.params.changeId === 'string' ? route.params.changeId : ''
  if (legacyId) await canonicalizeLegacyChange(legacyId)
})

async function openLegacyChange(id) {
  activeId.value = ''
  await loadProjects()
  await canonicalizeLegacyChange(id)
}

// 已在本页时再打开旧地址（同一组件实例复用，onMounted 不会重跑）。
watch(() => route.params.changeId, (id) => {
  if (typeof id === 'string' && id) openLegacyChange(id)
})
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <h1 class="page-title">计划变更</h1>
        <p class="page-sub">变更先申请、后生效：审批通过才写入计划并生成计划版本，同时通知所有受影响事项的负责人。</p>
      </div>
      <div class="page-actions">
        <select v-model="projectId" class="field proj-select" @change="onProjectChange">
          <option v-if="!projects.length" value="">暂无项目</option>
          <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn" :class="{ 'is-on': onlyMine }" @click="onlyMine = !onlyMine; applyFilter()">
          <Icon name="filter" :size="14" />
          仅看待我审批
        </button>
        <button class="btn btn--primary" :disabled="!projectId || project?.role === 'viewer' || project?.status === 'archived'" @click="openCreate">
          <Icon name="plus" :size="14" />
          发起变更
        </button>
      </div>
    </div>

    <div class="cols">
      <!-- 列表 -->
      <section class="panel list">
        <header class="panel-head">
          <h3 class="panel-title">{{ projectName || '变更申请' }}</h3>
          <span class="panel-note">{{ visibleChanges.length }} 条</span>
        </header>
        <div class="panel-body panel-body--flush">
          <div v-if="listLoading && !changes.length" class="cr-empty">加载中…</div>
          <div v-else-if="listError" class="cr-empty">{{ listError }}</div>
          <div v-else-if="!visibleChanges.length" class="cr-empty">暂无变更申请。</div>
          <template v-else>
            <button
              v-for="c in visibleChanges"
              :key="c.id"
              class="cr"
              :class="{ 'is-active': activeId === c.id }"
              @click="selectChange(c.id)"
            >
              <div class="cr-top">
                <span class="cr-id num">{{ c.code }}</span>
                <StatusPill :status="statusMeta(c.status).status" :label="statusMeta(c.status).label" />
              </div>
              <div class="cr-title">{{ c.title }}</div>
              <div class="cr-meta">
                <PersonAvatar :name="personName(c.applicant)" :size="18" />
                {{ personName(c.applicant) }}
                <i class="sep" />
                {{ fmtDateTime(c.createdAt) }}
              </div>
            </button>
          </template>
        </div>
      </section>

      <!-- 详情 -->
      <section v-if="cur" class="panel detail">
        <header class="dt-head">
          <div>
            <div class="dt-line">
              <span class="num dt-id">{{ cur.code }}</span>
              <StatusPill :status="statusMeta(cur.status).status" :label="statusMeta(cur.status).label" />
              <span class="dt-from">
                <PersonAvatar :name="personName(cur.applicant)" :size="18" />
                {{ personName(cur.applicant) }} 于 {{ fmtDateTime(cur.createdAt) }} 发起
              </span>
            </div>
            <h2 class="dt-title">{{ cur.title }}</h2>
            <div class="pv-bar">
              <span class="pv-pill">当前计划 <b class="pv-current">v{{ currentVersion }}</b></span>
              <span v-if="cur.status === 'pending' && cur.baselineVersion !== null && cur.baselineVersion !== undefined" class="pv-pill">
                申请基线 <b class="pv-baseline">v{{ cur.baselineVersion }}</b>
              </span>
              <span v-if="cur.status === 'pending' && cur.baselineVersion === null" class="pv-pill pv-pill--muted">历史申请 · 未记录基线</span>
              <span v-if="cur.status === 'approved' && cur.appliedVersion !== null && cur.appliedVersion !== undefined" class="pv-pill pv-pill--ok">
                已应用为 <b class="pv-applied">v{{ cur.appliedVersion }}</b>
              </span>
              <span v-if="cur.status === 'pending' && baselineReview?.stale" class="pv-pill pv-pill--warn">基线已变化</span>
              <span v-else-if="cur.status === 'pending' && baselineReview && !baselineReview.legacy" class="pv-pill pv-pill--ok">基线与当前计划一致</span>
            </div>
          </div>
          <div class="dt-actions">
            <span v-if="detailLoading" class="dt-loading">刷新中…</span>
          </div>
        </header>

        <div class="dt-body scroll-y">
          <!-- 计划基线核对 -->
          <div v-if="cur.baselineReview?.stale" class="baseline-alert" role="alert">
            <Icon name="alert" :size="17" />
            <div class="baseline-alert-body">
              <b v-if="cur.baselineReview.baselineVersion !== cur.baselineReview.currentVersion">计划基线已变化：申请基于 v{{ cur.baselineReview.baselineVersion }}，当前计划为 v{{ cur.baselineReview.currentVersion }}</b>
              <b v-else>计划基线已变化：申请基于 v{{ cur.baselineReview.baselineVersion }} 快照，但相关事项已被直接修改</b>
              <p>审批通过前需要重新核对变更内容，系统不会自动覆盖其他人的计划修改。</p>
              <ul class="baseline-diffs">
                <li v-for="(d, index) in cur.baselineReview.differences" :key="index" class="baseline-diff-item">
                  <span class="bd-kind">{{ differenceField(d.field) }}</span>
                  <b><template v-if="d.code">{{ d.code }} · </template>{{ d.title || '历史快照' }}</b>
                  <span class="bd-change">{{ differenceText(d) }}</span>
                </li>
              </ul>
              <div class="baseline-actions">
                <button v-if="canRebase" class="btn btn--sm btn--primary btn-rebase" :disabled="rebasing || !!deciding" @click="rebaseCurrent">
                  {{ rebasing ? '核对中…' : '按当前计划重新核对' }}
                </button>
                <span v-else class="baseline-hint">等待申请人或项目 owner 重新核对后才能批准。</span>
              </div>
            </div>
          </div>
          <div v-else-if="cur.status === 'pending' && cur.baselineReview?.legacy" class="baseline-legacy">
            <Icon name="info" :size="14" />
            历史申请未记录计划基线，审批时不会进行版本差异核对。
          </div>

          <!-- 前后对比 -->
          <section class="block">
            <h3 class="bh">变更内容</h3>
            <div class="diff">
              <div class="df-card df-old">
                <span class="df-cap">原计划快照</span>
                <b class="df-text">{{ cur.before?.text || '—' }}</b>
                <span class="df-sub">{{ beforeItems.size }} 个事项</span>
              </div>
              <Icon name="arrowRight" :size="18" class="df-arrow" />
              <div class="df-card df-new">
                <span class="df-cap">拟调整</span>
                <b class="df-text">{{ cur.after?.text || '—' }}</b>
                <span class="df-sub">批准后立即生效</span>
              </div>
              <div class="df-reason">
                <span class="df-cap">原因</span>
                <p>{{ cur.reason || '—' }}</p>
              </div>
            </div>
          </section>

          <!-- 受影响事项 -->
          <section class="block">
            <h3 class="bh">
              受影响事项
              <span class="bh-note">{{ affectedNote }}</span>
            </h3>
            <div class="table">
              <div class="tr th">
                <span>事项</span>
                <span>负责人</span>
                <span>原计划</span>
                <span>新计划</span>
                <span>状态</span>
              </div>
              <div v-if="!affectedRows.length" class="tr">
                <span class="td-empty">暂无受影响事项快照</span>
              </div>
              <div v-for="a in affectedRows" :key="a.code" class="tr">
                <span class="td-item">
                  <i class="num">{{ a.code }}</i>
                  {{ a.title }}
                </span>
                <span class="td-user">
                  <PersonAvatar :name="a.newOwner" :size="20" />
                  {{ a.newOwner }}
                </span>
                <span class="num muted">{{ a.oldDue }}</span>
                <span class="num td-new">
                  {{ a.newDue }}
                  <em v-if="a.hasStage && a.newStage !== a.oldStage" class="td-stage">{{ a.newStage }}</em>
                  <em v-if="a.hasDepPatch" class="td-stage td-deps">
                    <span v-if="a.addedDepsCount" class="dep-added">+ 前置 {{ a.addedDepsText }}</span>
                    <span v-if="a.removedDepsCount" class="dep-removed">− 前置 {{ a.removedDepsText }}</span>
                    <span v-if="!a.addedDepsCount && !a.removedDepsCount" class="dep-same">依赖不变</span>
                  </em>
                </span>
                <StatusPill :status="a.status" />
              </div>
            </div>
          </section>

          <!-- 影响分析 -->
          <section class="block">
            <h3 class="bh">影响分析</h3>
            <div class="impact">
              <div class="im-card">
                <span class="im-cap">影响摘要</span>
                <p class="im-strong">{{ cur.impact || '未记录影响摘要' }}</p>
                <p class="im-txt">{{ cur.after?.text || '' }}</p>
              </div>
              <div class="im-card im-card--warn">
                <span class="im-cap">审批人</span>
                <div class="im-res">
                  <PersonAvatar
                    v-for="r in cur.reviewers"
                    :key="r.id"
                    :name="personName(r)"
                    :size="22"
                  />
                  <span>{{ cur.reviewers?.length ? cur.reviewers.map(personName).join('、') : '项目 owner' }}</span>
                </div>
                <p class="im-txt">项目 owner 或指定审批人可以批准、退回或拒绝。</p>
              </div>
              <div class="im-card">
                <span class="im-cap">决议记录</span>
                <template v-if="cur.decidedBy">
                  <div class="im-res">
                    <PersonAvatar :name="personName(cur.decidedBy)" :size="22" />
                    <span>{{ personName(cur.decidedBy) }}</span>
                  </div>
                  <p class="im-txt">
                    {{ fmtDateTime(cur.decidedAt) }}
                    <template v-if="cur.decisionReason">· {{ cur.decisionReason }}</template>
                  </p>
                </template>
                <p v-else class="im-txt">{{ cur.status === 'pending' ? '尚未处理。' : '无决议记录。' }}</p>
              </div>
            </div>
          </section>

          <!-- 已生效计划版本 -->
          <section v-if="planVersions.length" class="block version-history">
            <h3 class="bh">
              计划版本
              <span class="bh-note">共 {{ planVersions.length }} 个已生效版本，当前 v{{ currentVersion }}</span>
            </h3>
            <div class="pv-history">
              <article
                v-for="v in planVersions"
                :key="v.id"
                class="pv-entry"
                :class="{ 'is-current': v.version === currentVersion }"
              >
                <div class="pv-entry-head">
                  <span class="pv-tag">v{{ v.version }}</span>
                  <b class="pv-entry-title">{{ v.changeCode || v.summary?.code }} · {{ v.changeTitle || v.summary?.title }}</b>
                  <span class="pv-entry-by">
                    <PersonAvatar :name="personName(v.createdBy)" :size="18" />
                    {{ personName(v.createdBy) }} · {{ fmtDateTime(v.createdAt) }}
                  </span>
                  <span v-if="v.version === currentVersion" class="pv-latest">当前</span>
                </div>
                <p class="pv-summary">
                  {{ v.summary?.itemCount ?? v.snapshot?.length ?? 0 }} 个事项快照
                  <template v-if="v.summary?.appliedItems?.length"> · 应用 {{ v.summary.appliedItems.join('、') }}</template>
                  <template v-if="v.summary?.addedDependencies?.length"> · 新增依赖 {{ dependencyPairText(v.summary.addedDependencies) }}</template>
                  <template v-if="v.summary?.removedDependencies?.length"> · 移除依赖 {{ dependencyPairText(v.summary.removedDependencies) }}</template>
                </p>
                <details class="pv-details">
                  <summary>查看版本快照</summary>
                  <div class="pv-snap">
                    <div v-for="it in v.snapshot" :key="it.id" class="pv-snap-row">
                      <span class="num pv-snap-code">{{ it.code }}</span>
                      <span class="pv-snap-title">{{ it.title }}</span>
                      <StatusPill :status="it.status" />
                      <span>{{ memberName(it.ownerId) }}</span>
                      <span class="num">{{ fmtDate(it.dueDate) }}</span>
                      <span class="pv-snap-deps">前置：{{ dependencyText(it.dependsOn) }}</span>
                    </div>
                  </div>
                </details>
              </article>
            </div>
          </section>
        </div>

        <!-- 审批栏 -->
        <footer class="dt-foot">
          <div class="ft-reviewers">
            <span class="ft-cap">审批人</span>
            <PersonAvatar v-for="r in cur.reviewers" :key="r.id" :name="personName(r)" :size="24" />
            <span class="ft-names">
              {{ cur.reviewers?.length ? cur.reviewers.map(personName).join('、') : '项目 owner' }}
            </span>
          </div>
          <div class="ft-opinion">
            <input
              v-model="opinion"
              class="field"
              placeholder="审批意见（批准可选，退回/拒绝必填）"
              :disabled="cur.status !== 'pending' || !canDecide || !!deciding"
            />
          </div>
          <div class="ft-actions">
            <button
              class="btn btn--sm"
              :disabled="cur.status !== 'pending' || !canDecide || !!deciding"
              @click="decide('revise')"
            >
              {{ deciding === 'revise' ? '处理中…' : '退回' }}
            </button>
            <button
              class="btn btn--sm"
              :disabled="cur.status !== 'pending' || !canDecide || !!deciding"
              @click="decide('reject')"
            >
              {{ deciding === 'reject' ? '处理中…' : '拒绝' }}
            </button>
            <button
              class="btn btn--sm btn--primary"
              :disabled="cur.status !== 'pending' || !canDecide || !!deciding || baselineReview?.stale"
              @click="decide('approve')"
              :title="baselineReview?.stale ? '计划基线已变化，请先重新核对变更差异' : ''"
            >
              {{ deciding === 'approve' ? '应用中…' : '批准并应用' }}
            </button>
          </div>
        </footer>

        <div v-if="decisionError" class="decided decided--error">
          <Icon name="alert" :size="13" />
          {{ decisionError }}
        </div>
        <div v-else-if="cur.status === 'pending' && !canDecide" class="decided decided--info">
          <Icon name="lock" :size="13" />
          {{ project?.status === 'archived' ? '项目已归档，变更申请仅可查阅；解除归档后才能发起或审批。' : '当前账号不是项目 owner 或指定审批人，仅可查看。' }}
        </div>
      </section>

      <section v-else class="panel detail panel--empty">
        <div v-if="listLoading" class="state-panel">加载中…</div>
        <div v-else-if="listError" class="state-panel state-panel--error">{{ listError }}</div>
        <div v-else class="state-panel">选择左侧变更申请查看详情，或发起一个新的变更。</div>
      </section>
    </div>

    <!-- 发起变更 -->
    <div v-if="createOpen" class="modal-mask" @click.self="createOpen = false">
      <div class="modal">
        <div class="mo-head">
          <h3>发起变更</h3>
          <button class="mo-close" @click="createOpen = false"><Icon name="x" :size="16" /></button>
        </div>
        <div class="mo-body">
          <label class="label">变更标题</label>
          <input v-model="createForm.title" class="field" placeholder="例如：内测范围调整" />
          <label class="label">变更原因</label>
          <textarea v-model="createForm.reason" class="field" rows="3" placeholder="说明为什么需要调整计划" />

          <label class="label">受影响事项（至少一项）</label>
          <div v-if="itemsLoading" class="pick-empty">事项加载中…</div>
          <div v-else-if="!projectItems.length" class="pick-empty">该项目暂无可调整的事项。</div>
          <div v-else class="pick-list">
            <label v-for="it in projectItems" :key="it.id" class="pick">
              <input
                type="checkbox"
                :checked="createForm.itemIds.includes(it.id)"
                @change="toggleItem(it.id)"
              />
              <span class="pick-code num">{{ it.code }}</span>
              <span class="pick-title">{{ it.title }}</span>
              <StatusPill :status="it.status" />
            </label>
          </div>

          <div v-if="createForm.itemIds.length && !itemsLoading" class="dep-builder">
            <label class="label">前置依赖调整（可选）</label>
            <p class="dep-builder-hint">已列出现有前置，可移除或新增；依赖调整在提交后进入待审批，批准时才写入计划。</p>
            <div v-for="itemId in createForm.itemIds" :key="itemId" class="dep-builder-row">
              <span class="dep-builder-item">{{ createItemLabel(itemId) }}</span>
              <span v-if="dependenciesLoading[itemId]" class="dep-builder-status">正在读取现有前置依赖…</span>
              <span v-else-if="dependencyErrors[itemId]" class="dep-builder-error" role="alert">{{ dependencyErrors[itemId] }}</span>
              <template v-else>
                <span
                  v-for="depId in (createForm.dependencies[itemId] || [])"
                  :key="depId"
                  class="dep-chip"
                  :class="{ 'is-original': isOriginalDependency(itemId, depId) }"
                >
                  <span class="dep-chip-mark">{{ isOriginalDependency(itemId, depId) ? '已有' : '+' }}</span>
                  {{ createItemLabel(depId) }}
                  <button type="button" class="dep-chip-x" :aria-label="`移除前置 ${createItemLabel(depId)}`" @click="removeCreateDependency(itemId, depId)">×</button>
                </span>
              </template>
              <select
                class="field create-dep-select"
                :disabled="dependenciesLoading[itemId] || !!dependencyErrors[itemId] || !Array.isArray(createForm.dependencies[itemId])"
                @change="addCreateDependency(itemId, $event)"
              >
                <option value="">添加前置依赖…</option>
                <option v-for="opt in createDependencyOptions(itemId)" :key="opt.id" :value="opt.id">{{ opt.code }} {{ opt.title }}</option>
              </select>
            </div>
            <p v-if="hasAnyDependencyChange" class="dep-builder-note">依赖调整将在提交后进入待审批，批准时统一校验并生效。</p>
          </div>

          <div class="mo-grid">
            <div>
              <label class="label">统一调整截止日期（可选）</label>
              <input v-model="createForm.dueDate" type="date" class="field" />
            </div>
            <div>
              <label class="label">统一调整阶段（可选）</label>
              <select v-model="createForm.stageId" class="field">
                <option value="">不调整</option>
                <option v-for="s in projectStages" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
          </div>
          <p v-if="createError" class="form-error">{{ createError }}</p>
        </div>
        <div class="mo-foot">
          <button class="btn" @click="createOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="creating" @click="submitCreate">
            {{ creating ? '提交中…' : '提交审批' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cols {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.list {
  min-height: 0;
  overflow: hidden;
}

.cr {
  display: block;
  width: 100%;
  text-align: left;
  padding: 13px 16px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
}

.cr:hover {
  background: var(--bg-hover);
}

.cr.is-active {
  background: var(--brand-soft);
  border-left-color: var(--brand);
}

.cr-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cr-id {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
}

.cr-title {
  margin-top: 7px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--txt);
}

.cr-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 9px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.detail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.dt-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 22px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.dt-line {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.dt-id {
  font-size: 11.5px;
  color: var(--txt-2);
}

.dt-from {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.dt-title {
  margin-top: 7px;
  font-size: 17px;
  font-weight: 500;
}

.dt-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 16px 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bh {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 13.5px;
  font-weight: 500;
}

.bh-note {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--txt-3);
}

.diff {
  display: grid;
  grid-template-columns: 1fr 24px 1fr 1.15fr;
  gap: 12px;
  align-items: stretch;
}

.df-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
}

.df-old {
  opacity: 0.72;
}

.df-new {
  border-color: var(--info-line);
  background: var(--bg-card-2);
}

.df-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.df-card b {
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 400;
  letter-spacing: 0.4px;
}

.df-new b {
  color: var(--brand);
}

.df-sub {
  font-size: 10.5px;
  color: var(--txt-3);
}

.df-arrow {
  align-self: center;
  color: var(--txt-3);
}

.df-reason {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.df-reason p {
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

.table {
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  overflow: hidden;
}

.tr {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px 86px 86px 82px;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.tr:last-child {
  border-bottom: 0;
}

.th {
  background: var(--bg-sunken);
  font-size: 11px;
  color: var(--txt-3);
}

.td-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}

.td-item i {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-style: normal;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.td-user {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-new {
  color: var(--brand);
}

.impact {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.im-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card-2);
}

.im-card--warn {
  border-color: var(--warn-line);
  background: var(--warn-bg);
}

.im-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.im-chain {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--txt-3);
}

.pc {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--hairline);
  color: var(--txt-2);
}

.im-ms {
  display: flex;
  align-items: center;
  gap: 8px;
}

.im-badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.im-res {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.im-txt {
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.dt-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 22px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
  flex: 0 0 auto;
}

.ft-reviewers {
  display: flex;
  align-items: center;
  gap: 7px;
}

.ft-cap {
  font-size: 11.5px;
  color: var(--txt-3);
}

.ft-names {
  font-size: 11.5px;
  color: var(--txt-2);
}

.ft-opinion {
  flex: 1 1 auto;
}

.ft-opinion .field {
  height: 34px;
  font-size: 12px;
}

.ft-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.decided {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 22px;
  font-size: 11.5px;
  color: var(--st-done-fg);
  background: var(--st-done-bg);
  border-top: 1px solid var(--ok-line);
}

/* 真实接口交互 */
.proj-select {
  width: 180px;
  height: 32px;
  padding: 0 10px;
}

.btn.is-on {
  border-color: var(--brand);
  color: var(--brand);
  background: var(--brand-soft);
}

.cr-empty {
  padding: 26px 16px;
  font-size: 12px;
  color: var(--txt-3);
  text-align: center;
}

.detail.panel--empty {
  align-items: center;
  justify-content: center;
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--error {
  color: var(--st-block-fg);
}

.dt-loading {
  font-size: 11px;
  color: var(--txt-3);
}

.df-card .df-text {
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.7;
  letter-spacing: 0;
}

.td-empty {
  grid-column: 1 / -1;
  padding: 6px 0;
  font-size: 11.5px;
  color: var(--txt-3);
}

.td-stage {
  display: block;
  margin-top: 2px;
  font-size: 10px;
  font-style: normal;
  color: var(--txt-3);
}

.im-strong {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--txt);
}

.decided--error {
  color: var(--st-block-fg);
  background: var(--st-block-bg);
  border-top-color: var(--st-block-fg);
}

.decided--info {
  color: var(--txt-3);
  background: var(--bg-sunken);
  border-top-color: var(--line);
}

.form-error {
  margin-top: 8px;
  padding: 7px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 11.5px;
  line-height: 1.6;
}

.field:disabled {
  opacity: 0.6;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 事项多选 */
.pick-list {
  display: flex;
  flex-direction: column;
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
}

.pick {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  cursor: pointer;
}

.pick:last-child {
  border-bottom: 0;
}

.pick:hover {
  background: var(--bg-hover);
}

.pick input {
  accent-color: var(--brand);
}

.pick-code {
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.pick-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}

.pick-empty {
  padding: 14px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-lg);
  font-size: 11.5px;
  color: var(--txt-3);
  text-align: center;
}

/* 弹层 */
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  background: var(--overlay);
}

.modal {
  width: 580px;
  max-width: calc(100vw - 48px);
  max-height: calc(100vh - 80px);
  overflow: auto;
  border-radius: var(--r-2xl);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
}

.mo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
  border-bottom: 1px solid var(--line);
}

.mo-head h3 {
  font-size: 14px;
  font-weight: 500;
}

.mo-close {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.mo-close:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.mo-body {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mo-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.mo-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 18px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
}

/* FR-09：计划版本、基线核对与依赖预览 */
.pv-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 9px;
}

.pv-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 99px;
  border: 1px solid var(--line-2);
  background: var(--bg-sunken);
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--txt-2);
}

.pv-pill b {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--txt);
}

.pv-pill--ok {
  border-color: var(--ok-line);
  background: var(--st-done-bg);
  color: var(--st-done-fg);
}

.pv-pill--ok b {
  color: var(--st-done-fg);
}

.pv-pill--warn {
  border-color: var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-fg, #8a5a00);
  font-weight: 600;
}

.pv-pill--muted {
  color: var(--txt-3);
}

.baseline-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 13px 14px;
  border: 1px solid var(--warn-line);
  background: var(--warn-bg);
  border-radius: var(--r-lg);
  color: var(--txt);
}

.baseline-alert > svg {
  flex: 0 0 auto;
  margin-top: 1px;
  color: var(--warn-fg, #8a5a00);
}

.baseline-alert-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.baseline-alert-body > b {
  font-size: 12.5px;
  font-weight: 600;
}

.baseline-alert-body > p {
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-2);
}

.baseline-diffs {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 2px 0 0;
  padding: 0;
  list-style: none;
}

.baseline-diff-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--txt-2);
}

.bd-kind {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: var(--bg-card);
  border: 1px solid var(--line);
  font-size: 10px;
  color: var(--txt-3);
}

.bd-change {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-2);
}

.baseline-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 3px;
}

.baseline-hint {
  font-size: 11px;
  color: var(--txt-3);
}

.baseline-legacy {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-md);
  font-size: 11px;
  color: var(--txt-3);
}

.td-deps {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  white-space: normal;
}

.td-deps .dep-added {
  color: var(--ok-fg, var(--st-done-fg));
}

.td-deps .dep-removed {
  color: var(--st-block-fg);
}

.td-deps .dep-same {
  color: var(--txt-3);
}

.pv-history {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pv-entry {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card-2);
}

.pv-entry.is-current {
  border-color: var(--info-line);
}

.pv-entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.pv-tag {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--brand-soft);
  color: var(--brand);
}

.pv-entry-title {
  flex: 1 1 auto;
  min-width: 100px;
  font-weight: 500;
  color: var(--txt);
}

.pv-entry-by {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.pv-latest {
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--ok-line);
  color: var(--st-done-fg);
  font-size: 10px;
}

.pv-summary {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.65;
  color: var(--txt-3);
}

.pv-details {
  margin-top: 6px;
}

.pv-details summary {
  cursor: pointer;
  font-size: 11px;
  color: var(--brand);
  user-select: none;
}

.pv-snap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
}

.pv-snap-row {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) auto auto 48px;
  align-items: center;
  gap: 8px;
  padding: 5px 7px;
  border-radius: var(--r-sm);
  background: var(--bg-sunken);
  font-size: 10.5px;
  color: var(--txt-2);
}

.pv-snap-code {
  color: var(--txt-3);
}

.pv-snap-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-snap-deps {
  grid-column: 2 / -1;
  color: var(--txt-3);
}

.dep-builder {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
}

.dep-builder .label {
  margin-bottom: 0;
}

.dep-builder-hint,
.dep-builder-note {
  font-size: 10.5px;
  line-height: 1.55;
  color: var(--txt-3);
}

.dep-builder-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding-top: 7px;
  border-top: 1px dashed var(--line);
}

.dep-builder-item {
  flex: 1 1 100%;
  font-size: 11px;
  color: var(--txt-2);
}

.dep-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px 2px 7px;
  border-radius: 99px;
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 10.5px;
}

.dep-chip.is-original {
  border: 1px solid var(--line);
  background: var(--bg-card);
  color: var(--txt-2);
}

.dep-chip-mark {
  font-size: 9.5px;
  font-weight: 600;
  opacity: 0.78;
}

.dep-builder-status {
  color: var(--txt-3);
  font-size: 10.5px;
}

.dep-builder-error {
  color: var(--st-block-fg);
  font-size: 10.5px;
}

.dep-chip-x {
  display: inline-grid;
  place-items: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  color: inherit;
  line-height: 1;
}

.dep-chip-x:hover {
  background: var(--bg-card);
}

.create-dep-select {
  height: 28px;
  max-width: 100%;
  padding: 0 8px;
  font-size: 10.5px;
}

@media (max-width: 1100px) {
  .pv-snap-row {
    grid-template-columns: 56px minmax(0, 1fr) auto;
  }

  .pv-snap-row > :nth-child(n + 4) {
    display: none;
  }
}
</style>
