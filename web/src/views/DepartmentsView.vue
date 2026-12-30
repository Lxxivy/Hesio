<script setup>
/**
 * 部门承接与子事项指派（FR-13 / UC-09）。
 *
 * 入口：侧栏「部门承接」→ /departments?project=<id>
 * 三类角色边界（与后端 DepartmentsService 一致）：
 *  - 全部项目成员（含 viewer）可查看部门配置、承接记录和指派历史；
 *  - 仅项目负责人（owner）管理部门（经理 + 执行成员）并登记父事项承接；
 *  - owner/member 可在此代 AI 部门经理指派，但只能选「该部门承接父事项的直接子事项」
 *    和「该部门当前执行成员」；归档项目全部只读。
 * AI 成员不能登录，因此系统由项目写角色代办，后端仍会校验岗位与事项范围。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { listProjects, getProject, listProjectItems } from '@/api/projects'
import { listProjectAgents } from '@/api/agents'
import {
  listDepartments,
  createDepartment,
  updateDepartment,
  removeDepartment,
  listDepartmentUndertakings,
  createDepartmentUndertaking,
  assignDepartmentChild,
  revokeDepartmentAssignment,
} from '@/api/departments'
import { notifyError, notifySuccess } from '@/composables/useToast'
import { useProjectContext } from '@/composables/useProjectContext'

const route = useRoute()
const router = useRouter()
const { selectProject } = useProjectContext()

const STATUS = {
  todo: '待开始', doing: '进行中', review: '待验收', done: '已完成', cancelled: '已取消',
}
const ROLE_LABEL = { owner: '项目负责人', member: '项目成员', viewer: '只读访客' }
const MAX_DESC = 500
const MAX_NOTE = 500

const loading = ref(true)
const pageError = ref('')
const detailLoading = ref(false)
const detailError = ref('')
const projects = ref([])
const projectId = ref('')
const project = ref(null)
const agents = ref([])
const departments = ref([])
const undertakings = ref([])
const items = ref([])

const archived = computed(() => project.value?.status === 'archived')
const isOwner = computed(() => project.value?.role === 'owner' && !archived.value)
const canAssign = computed(() => ['owner', 'member'].includes(project.value?.role) && !archived.value)
const roleLabel = computed(() => ROLE_LABEL[project.value?.role] || '')
const eligibleAgents = computed(() => agents.value.filter((a) => (a.accessScope || 'project') === 'project'))

const itemsById = computed(() => {
  const m = {}
  for (const it of items.value) if (it?.id) m[it.id] = it
  return m
})
const departmentsById = computed(() => {
  const m = {}
  for (const d of departments.value) if (d?.id) m[d.id] = d
  return m
})
const memberSeats = computed(() => departments.value.reduce((n, d) => n + (d.memberIds?.length || 0), 0))
const assignmentCount = computed(() => undertakings.value.reduce((n, u) => n + activeAssignments(u).length, 0))
const undertakenItemIds = computed(() => new Set(undertakings.value.map((u) => u.itemId)))
const openParentOptions = computed(() =>
  items.value.filter((i) => !['done', 'cancelled'].includes(i.status) && !undertakenItemIds.value.has(i.id)),
)
const noAgents = computed(() => eligibleAgents.value.length === 0)

function fmtDateTime(v) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
function statusLabel(status) {
  return STATUS[status] || status || '未知'
}
function isAssignmentActive(a) {
  return !!a && !a.revokedAt && a.status !== 'revoked'
}
function activeAssignments(u) {
  return (u?.assignments || []).filter(isAssignmentActive)
}
function revokedAssignments(u) {
  return (u?.assignments || []).filter((a) => !isAssignmentActive(a))
}
function oneLine(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > 140 ? `${s.slice(0, 140)}…` : s
}
function itemTitle(item) {
  return `${item.code || ''} ${item.title || '未命名事项'}`.trim()
}
function itemStatusLabel(id) {
  return statusLabel(itemsById.value[id]?.status)
}
function roleTitle(a) {
  return a?.roleTitle || 'AI 协作成员'
}
const projectRoleHint = computed(() => {
  if (!project.value) return ''
  if (archived.value) return '项目已归档，部门、承接与指派信息只读。'
  if (isOwner.value) return '你作为项目负责人可管理部门与登记承接，也可在系统内代部门经理指派其承接范围内的子事项。'
  if (project.value.role === 'member') return '你可查看部门配置，并在系统内代部门经理指派已承接父事项的直接子事项；部门配置和承接登记仅负责人可改。'
  return '你当前只读，可查看部门、承接和指派记录。'
})

// ------------------------------------------------------------------ 数据加载

let loadSeq = 0

function syncQuery() {
  const query = { ...route.query }
  if (projectId.value) query.project = projectId.value
  else delete query.project
  router.replace({ query })
}

async function loadProjectData() {
  const pid = projectId.value
  if (!pid) return
  const seq = ++loadSeq
  detailLoading.value = true
  detailError.value = ''
  try {
    const [proj, agentsRes, departmentsRes, undertakingsRes, itemsRes] = await Promise.all([
      getProject(pid, { silent: true }),
      listProjectAgents(pid),
      listDepartments(pid),
      listDepartmentUndertakings(pid),
      listProjectItems(pid).catch(() => ({ items: [] })),
    ])
    if (seq !== loadSeq) return
    project.value = proj || null
    agents.value = Array.isArray(agentsRes?.items) ? agentsRes.items : []
    departments.value = Array.isArray(departmentsRes?.items) ? departmentsRes.items : []
    undertakings.value = Array.isArray(undertakingsRes?.items) ? undertakingsRes.items : []
    const rawItems = Array.isArray(itemsRes?.items) ? itemsRes.items : Array.isArray(itemsRes) ? itemsRes : []
    items.value = rawItems.slice().sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')))
  } catch (e) {
    if (seq !== loadSeq) return
    detailError.value = e?.message || '加载部门承接数据失败'
  } finally {
    if (seq === loadSeq) detailLoading.value = false
  }
}

function resetProjectData() {
  project.value = null
  agents.value = []
  departments.value = []
  undertakings.value = []
  items.value = []
  detailError.value = ''
  deptForm.open = false
  removeTarget.value = null
  uForm.open = false
  assignForm.open = false
  revokeForm.open = false
}

watch(projectId, (id, old) => {
  if (!id || id === old) return
  selectProject(id)
  resetProjectData()
  syncQuery()
  loadProjectData()
})
watch(() => route.query.project, (q) => {
  if (typeof q !== 'string' || !q) return
  const match = projects.value.find((p) => p.id === q || p.key === q)
  if (match && match.id !== projectId.value) projectId.value = match.id
})

onMounted(async () => {
  try {
    const res = await listProjects()
    projects.value = Array.isArray(res?.items) ? res.items : []
    if (!projects.value.length) return
    const q = typeof route.query.project === 'string' ? route.query.project : ''
    const match = projects.value.find((p) => p.id === q || p.key === q)
    projectId.value = match ? match.id : projects.value[0].id
  } catch (e) {
    pageError.value = e?.message || '加载项目列表失败'
  } finally {
    loading.value = false
  }
})

function applyErrorToForm(target, e) {
  const details = Array.isArray(e?.details) ? e.details : []
  const map = {}
  for (const d of details) if (d?.path && !map[d.path]) map[d.path] = d.message || '填写有误'
  target.fieldErrors = map
  target.error = Object.keys(map).length ? '' : e?.message || '操作失败，请稍后重试'
}
function toastError(e, fallback) {
  notifyError(e?.message || fallback)
}

async function reloadAfter(message, result) {
  notifySuccess(result || message)
  await loadProjectData()
}

// ------------------------------------------------------------------ 部门配置

const deptForm = reactive({
  open: false, mode: 'create', id: '', name: '', description: '', managerAgentId: '',
  memberIds: [], saving: false, error: '', fieldErrors: {},
})

function clearDeptErrors() {
  deptForm.error = ''
  deptForm.fieldErrors = {}
}
function openDeptCreate() {
  if (!isOwner.value) return
  Object.assign(deptForm, {
    open: true, mode: 'create', id: '', name: '', description: '', managerAgentId: '',
    memberIds: [], saving: false, error: '', fieldErrors: {},
  })
  const first = eligibleAgents.value[0]
  if (first) deptForm.managerAgentId = first.id
}
function openDeptEdit(d) {
  if (!isOwner.value || !d) return
  Object.assign(deptForm, {
    open: true, mode: 'edit', id: d.id, name: d.name || '', description: d.description || '',
    managerAgentId: d.managerAgentId || d.manager?.id || '',
    memberIds: Array.isArray(d.memberIds) ? [...d.memberIds] : [],
    saving: false, error: '', fieldErrors: {},
  })
}
function closeDeptForm() {
  if (deptForm.saving) return
  deptForm.open = false
}
const selectableMembers = computed(() => eligibleAgents.value.filter((a) => a.id !== deptForm.managerAgentId))
function toggleDeptMember(id) {
  if (deptForm.saving) return
  const i = deptForm.memberIds.indexOf(id)
  if (i >= 0) deptForm.memberIds.splice(i, 1)
  else deptForm.memberIds.push(id)
}
function onManagerChange() {
  deptForm.memberIds = deptForm.memberIds.filter((id) => id !== deptForm.managerAgentId)
}
async function submitDept() {
  if (deptForm.saving) return
  clearDeptErrors()
  if (!deptForm.name.trim()) {
    deptForm.fieldErrors.name = '部门名称不能为空'
    return
  }
  if (!deptForm.managerAgentId) {
    deptForm.fieldErrors.managerAgentId = '请选择部门经理'
    return
  }
  const payload = {
    name: deptForm.name.trim(),
    description: deptForm.description.trim(),
    managerAgentId: deptForm.managerAgentId,
    memberIds: deptForm.memberIds.filter((id) => id !== deptForm.managerAgentId),
  }
  deptForm.saving = true
  try {
    if (deptForm.mode === 'create') {
      const res = await createDepartment(projectId.value, payload)
      deptForm.open = false
      await reloadAfter('', `已创建部门「${res?.name || payload.name}」`)
    } else {
      const res = await updateDepartment(projectId.value, deptForm.id, payload)
      deptForm.open = false
      await reloadAfter('', `已保存部门「${res?.name || payload.name}」`)
    }
  } catch (e) {
    applyErrorToForm(deptForm, e)
    toastError(e, '保存部门失败')
  } finally {
    deptForm.saving = false
  }
}

const removeTarget = ref(null)
const removeError = ref('')
const removeSaving = ref(false)
function askRemoveDept(d) {
  if (!isOwner.value || !d) return
  removeError.value = ''
  removeTarget.value = d
}
function closeRemove() {
  if (removeSaving.value) return
  removeTarget.value = null
}
async function confirmRemoveDept() {
  if (!removeTarget.value || removeSaving.value) return
  removeSaving.value = true
  removeError.value = ''
  try {
    await removeDepartment(projectId.value, removeTarget.value.id)
    const name = removeTarget.value.name
    removeTarget.value = null
    await reloadAfter('', `已删除部门「${name}」`)
  } catch (e) {
    removeError.value = e?.message || '删除部门失败'
    toastError(e, '删除部门失败')
  } finally {
    removeSaving.value = false
  }
}

// ------------------------------------------------------------------ 承接登记

const uForm = reactive({ open: false, itemId: '', departmentId: '', note: '', saving: false, error: '', fieldErrors: {} })
function openUndertakeCreate() {
  if (!isOwner.value) return
  Object.assign(uForm, {
    open: true, itemId: openParentOptions.value[0]?.id || '', departmentId: departments.value[0]?.id || '',
    note: '', saving: false, error: '', fieldErrors: {},
  })
}
function closeUndertakeForm() {
  if (uForm.saving) return
  uForm.open = false
}
async function submitUndertake() {
  if (uForm.saving) return
  uForm.error = ''
  uForm.fieldErrors = {}
  if (!uForm.itemId) {
    uForm.fieldErrors.itemId = '请选择要交给部门承接的事项'
    return
  }
  if (!uForm.departmentId) {
    uForm.fieldErrors.departmentId = '请选择承接部门'
    return
  }
  uForm.saving = true
  try {
    const res = await createDepartmentUndertaking(uForm.itemId, {
      departmentId: uForm.departmentId, note: uForm.note.trim(),
    })
    uForm.open = false
    await reloadAfter('', `已登记「${res?.itemCode || ''} ${res?.itemTitle || ''}」由「${res?.departmentName || ''}」承接，并通知部门经理`)
  } catch (e) {
    applyErrorToForm(uForm, e)
    toastError(e, '登记承接失败')
  } finally {
    uForm.saving = false
  }
}

// ------------------------------------------------------------------ 子事项指派

const assignForm = reactive({
  open: false, undertaking: null, childItemId: '', assigneeId: '', note: '',
  saving: false, error: '', fieldErrors: {},
})
const assignDepartment = computed(() => departmentsById.value[assignForm.undertaking?.departmentId] || null)
const assignMembers = computed(() => assignDepartment.value?.members || [])
const assignChildOptions = computed(() => {
  const u = assignForm.undertaking
  if (!u) return []
  const assigned = new Set(activeAssignments(u).map((a) => a.childItemId))
  return items.value.filter((i) => i.parentId === u.itemId && !['done', 'cancelled'].includes(i.status) && !assigned.has(i.id))
})
const directChildCount = computed(() => {
  const u = assignForm.undertaking
  if (!u) return 0
  return items.value.filter((i) => i.parentId === u.itemId).length
})
const assignBlockedHint = computed(() => {
  if (!assignDepartment.value) return '所属部门配置已不存在，无法继续指派。'
  if (!assignMembers.value.length) return '该部门还没有执行成员，请先由负责人编辑部门添加执行成员。'
  if (!directChildCount.value) return '父事项下还没有子事项，请先在事项详情中创建直接子事项。'
  if (!assignChildOptions.value.length) return '直接子事项均已指派、完成或取消，没有可继续指派的对象。'
  return ''
})

function openAssign(u) {
  if (!canAssign.value || !u) return
  const children = items.value.filter((i) => i.parentId === u.itemId && !['done', 'cancelled'].includes(i.status) && !activeAssignments(u).some((a) => a.childItemId === i.id))
  const members = departmentsById.value[u.departmentId]?.members || []
  Object.assign(assignForm, {
    open: true, undertaking: u, childItemId: children[0]?.id || '', assigneeId: members[0]?.id || '',
    note: '', saving: false, error: '', fieldErrors: {},
  })
}
function closeAssign() {
  if (assignForm.saving) return
  assignForm.open = false
}
async function submitAssign() {
  if (assignForm.saving || !assignForm.undertaking) return
  assignForm.error = ''
  assignForm.fieldErrors = {}
  if (!assignForm.childItemId) {
    assignForm.fieldErrors.childItemId = '请选择要指派的直接子事项'
    return
  }
  if (!assignForm.assigneeId) {
    assignForm.fieldErrors.assigneeId = '请选择本部门执行成员'
    return
  }
  assignForm.saving = true
  try {
    const res = await assignDepartmentChild(assignForm.undertaking.id, {
      childItemId: assignForm.childItemId, assigneeId: assignForm.assigneeId, note: assignForm.note.trim(),
    })
    const label = `${res?.childCode || ''} ${res?.childTitle || '子事项'}`.trim()
    assignForm.open = false
    await reloadAfter('', `已将「${label}」指派给 ${res?.assignee?.name || '执行成员'}，并通知该成员`)
  } catch (e) {
    applyErrorToForm(assignForm, e)
    toastError(e, '指派子事项失败')
  } finally {
    assignForm.saving = false
  }
}

// ------------------------------------------------------------------ 撤回指派

const revokeForm = reactive({
  open: false, undertaking: null, assignment: null, reason: '',
  saving: false, error: '', fieldErrors: {},
})
function openRevoke(u, a) {
  if (!canAssign.value || !u || !isAssignmentActive(a)) return
  Object.assign(revokeForm, {
    open: true, undertaking: u, assignment: a, reason: '',
    saving: false, error: '', fieldErrors: {},
  })
}
function closeRevoke() {
  if (revokeForm.saving) return
  revokeForm.open = false
}
async function submitRevoke() {
  if (revokeForm.saving || !revokeForm.assignment) return
  revokeForm.error = ''
  revokeForm.fieldErrors = {}
  const reason = revokeForm.reason.trim()
  if (!reason) {
    revokeForm.fieldErrors.reason = '请填写撤回原因'
    return
  }
  revokeForm.saving = true
  try {
    const res = await revokeDepartmentAssignment(revokeForm.assignment.id, { reason })
    const label = `${revokeForm.assignment.childCode || ''} ${revokeForm.assignment.childTitle || '子事项'}`.trim()
    revokeForm.open = false
    await reloadAfter('', res?.ownerRestored
      ? `已撤回对「${label}」的指派，负责人已恢复为 ${res?.previousOwner?.name || '原负责人'}`
      : `已撤回对「${label}」的指派；负责人已被改派，保留当前负责人`)
  } catch (e) {
    applyErrorToForm(revokeForm, e)
    toastError(e, '撤回指派失败')
  } finally {
    revokeForm.saving = false
  }
}

function onProjectSelect(event) {
  projectId.value = event.target.value
}
</script>

<template>
  <div class="page page--scroll dep-page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <p class="kicker">AI 协作</p>
        <h1 class="page-title">部门承接与子事项指派</h1>
        <p class="page-sub">把事项交给由 AI 成员组成的部门：负责人登记承接，部门经理在承接范围内指派执行成员，越权操作会被拒绝并记录。</p>
      </div>
      <div v-if="projects.length" class="page-actions">
        <label class="project-pick">
          <span class="kicker">项目</span>
          <select class="field pick" :value="projectId" aria-label="选择项目" @change="onProjectSelect">
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
        <button v-if="isOwner" class="btn btn--primary" data-action="add-department" @click="openDeptCreate">
          <Icon name="plus" :size="14" />新增部门
        </button>
      </div>
    </div>

    <div v-if="pageError" class="note note--warn">{{ pageError }}</div>
    <div v-if="loading && !pageError" class="empty">正在加载…</div>
    <div v-else-if="!loading && !projects.length && !pageError" class="empty">
      还没有可访问的项目。先在工作台创建项目，再配置 AI 部门承接。
    </div>

    <template v-else-if="projects.length">
      <div v-if="detailError" class="note note--warn dep-alert">
        <span>{{ detailError }}</span>
        <button class="btn btn--sm" @click="loadProjectData()">重试</button>
      </div>
      <div v-if="detailLoading && !project" class="empty">正在加载部门承接数据…</div>

      <div v-else-if="project" class="dep-body">
        <div class="dep-callout">
          <div class="dep-callout__icon"><Icon name="layers" :size="19" /></div>
          <div class="dep-callout__text">
            <strong>{{ project.name }}</strong>
            <span class="dep-role">{{ roleLabel }}</span>
            <p>{{ projectRoleHint }}</p>
          </div>
          <button class="btn btn--ghost btn--sm" :disabled="detailLoading" @click="loadProjectData()">
            <Icon name="refresh" :size="13" />刷新
          </button>
        </div>

        <div class="dep-stats">
          <div class="dep-stat"><span class="dep-stat__k">项目部门</span><b>{{ departments.length }}</b><small>{{ memberSeats }} 个执行岗位</small></div>
          <div class="dep-stat"><span class="dep-stat__k">可承接 AI 成员</span><b>{{ eligibleAgents.length }}</b><small>须具备「项目协作」访问权限</small></div>
          <div class="dep-stat"><span class="dep-stat__k">部门承接事项</span><b>{{ undertakings.length }}</b><small>一项事项至多由一个部门牵头</small></div>
          <div class="dep-stat"><span class="dep-stat__k">子事项指派</span><b>{{ assignmentCount }}</b><small>只可在承接范围内指派</small></div>
        </div>

        <div v-if="!isOwner && !archived && project.role === 'member'" class="note note--info">
          部门配置和承接登记仅项目负责人可修改；你可在下方承接卡片中代部门经理指派直接子事项。
        </div>

        <!-- 部门配置 -->
        <section class="panel dep-panel">
          <header class="panel-head">
            <div>
              <h3 class="panel-title">项目部门与岗位</h3>
              <span class="panel-note">部门经理对承接的事项负责；执行成员才是可被指派子事项的对象。</span>
            </div>
            <button v-if="isOwner && departments.length" class="btn btn--ghost btn--sm" data-action="add-department-inline" @click="openDeptCreate">
              <Icon name="plus" :size="13" />新增部门
            </button>
          </header>
          <div class="panel-body">
            <div v-if="!departments.length" class="dep-empty">
              <div class="dep-empty__icon"><Icon name="layers" :size="24" /></div>
              <p class="dep-empty__title">还没有部门</p>
              <p class="dep-empty__desc">
                {{ isOwner ? '先配置 AI 成员，再组建一个部门并指定经理和执行成员，之后即可把事项交给部门承接。' : '项目负责人尚未配置部门。当前你只能查看。' }}
              </p>
              <button v-if="isOwner" class="btn btn--primary" data-action="add-first-department" @click="openDeptCreate">
                <Icon name="plus" :size="14" />创建第一个部门
              </button>
            </div>
            <div v-else class="dep-grid">
              <article v-for="d in departments" :key="d.id" class="dep-card" :data-department-id="d.id">
                <header class="dep-card__head">
                  <div class="dep-card__title">
                    <span class="dep-card__mark"><Icon name="layers" :size="15" /></span>
                    <h4>{{ d.name }}</h4>
                  </div>
                  <span class="dep-pill">承接中 {{ d.undertakingCount || 0 }}</span>
                </header>
                <p v-if="d.description" class="dep-card__desc">{{ d.description }}</p>
                <p v-else class="dep-card__desc dep-card__desc--muted">未填写部门说明</p>
                <div class="dep-person dep-person--manager">
                  <span class="dep-person__label">经理</span>
                  <span class="dep-person__avatar">{{ (d.manager?.shortName || d.manager?.name || '?').slice(0, 1) }}</span>
                  <span class="dep-person__main">
                    <b>{{ d.manager?.name || d.managerAgentId }}</b>
                    <small>{{ roleTitle(d.manager) }}</small>
                  </span>
                </div>
                <div class="dep-person__label dep-members-label">执行成员 · {{ d.members?.length || 0 }}</div>
                <div v-if="d.members?.length" class="dep-members">
                  <span v-for="m in d.members" :key="m.id" class="dep-member-chip" :title="roleTitle(m)">
                    {{ m.name }}<small>{{ roleTitle(m) }}</small>
                  </span>
                </div>
                <p v-else class="dep-card__empty">尚未配置执行成员，暂时不能指派子事项。</p>
                <footer v-if="isOwner" class="dep-card__foot">
                  <button class="btn btn--ghost btn--sm" :data-action="'edit-department'" @click="openDeptEdit(d)">
                    <Icon name="edit" :size="13" />编辑岗位
                  </button>
                  <button class="btn btn--ghost btn--sm dep-danger" :data-action="'remove-department'" @click="askRemoveDept(d)">
                    <Icon name="x" :size="13" />删除
                  </button>
                </footer>
              </article>
            </div>
          </div>
        </section>

        <!-- 承接与指派 -->
        <section class="panel dep-panel">
          <header class="panel-head">
            <div>
              <h3 class="panel-title">部门承接与子事项指派</h3>
              <span class="panel-note">承接登记会通知部门经理；指派会改写子事项负责人并通知执行成员，整个操作链留痕可查。</span>
            </div>
            <button v-if="isOwner" class="btn btn--primary btn--sm" data-action="add-undertaking" :disabled="!openParentOptions.length || !departments.length" @click="openUndertakeCreate">
              <Icon name="plus" :size="13" />登记承接
            </button>
          </header>
          <div class="panel-body">
            <div v-if="!departments.length" class="dep-hint">
              请先创建至少一个部门并指定执行成员，再登记事项承接。
            </div>
            <div v-else-if="!undertakings.length" class="dep-empty dep-empty--sm">
              <div class="dep-empty__icon"><Icon name="target" :size="22" /></div>
              <p class="dep-empty__title">还没有部门承接的事项</p>
              <p class="dep-empty__desc">
                {{ isOwner
                  ? (openParentOptions.length
                    ? '选择一项待开始、进行中或待验收的事项，指定承接部门；承接后该事项负责人会变为部门经理。随后在父事项下创建子事项并回来指派。'
                    : '当前没有可承接的未完成事项，请先到项目事项列表创建待办事项。')
                  : '项目负责人尚未登记部门承接。' }}
              </p>
              <button v-if="isOwner" class="btn btn--primary btn--sm" data-action="add-first-undertaking" :disabled="!openParentOptions.length" @click="openUndertakeCreate">
                <Icon name="plus" :size="13" />登记第一个承接
              </button>
            </div>
            <div v-else class="dep-undertakings">
              <article v-for="u in undertakings" :key="u.id" class="dep-undertake" :data-undertaking-id="u.id">
                <header class="dep-undertake__head">
                  <div class="dep-undertake__title">
                    <span class="dep-undertake__eyebrow">承接父事项</span>
                    <router-link class="dep-item-link" :to="`/item/${u.itemId}`">
                      <span class="dep-code">{{ u.itemCode }}</span>{{ u.itemTitle }}
                    </router-link>
                    <span class="dep-status" :class="'is-' + (u.itemStatus || 'todo')">{{ statusLabel(u.itemStatus) }}</span>
                  </div>
                  <div class="dep-undertake__dept">
                    <span class="dep-dept-tag"><Icon name="layers" :size="12" />{{ u.departmentName }}</span>
                  </div>
                </header>

                <div class="dep-quote">
                  <div class="dep-quote__people">
                    <span><b>责任经理</b>{{ u.manager?.name || '—' }}<small>{{ roleTitle(u.manager) }}</small></span>
                    <span><b>发起负责人</b>{{ u.requestedBy?.name || '—' }}</span>
                    <span><b>登记时间</b>{{ fmtDateTime(u.createdAt) }}</span>
                  </div>
                  <p v-if="u.note" class="dep-quote__note">“{{ u.note }}”</p>
                </div>

                <div class="dep-assign-head">
                  <div>
                    <h4>子事项指派记录 <span class="dep-assign-count" data-role="active-assignment-count">{{ activeAssignments(u).length }}</span></h4>
                    <p>只可把该父事项的直接子事项指派给「{{ u.departmentName }}」当前执行成员。</p>
                  </div>
                  <button v-if="canAssign" class="btn btn--ghost btn--sm" data-action="assign-child" @click="openAssign(u)">
                    <Icon name="send" :size="13" />指派子事项
                  </button>
                </div>

                <div v-if="u.assignments?.length" class="dep-assign-list">
                  <div v-for="a in u.assignments" :key="a.id" class="dep-assign-row" :class="{ 'is-revoked': !isAssignmentActive(a) }" :data-assignment-id="a.id" :data-assignment-status="isAssignmentActive(a) ? 'active' : 'revoked'">
                    <div class="dep-assign-row__item">
                      <span class="dep-assign-arrow"><Icon name="arrowRight" :size="13" /></span>
                      <div>
                        <router-link :to="`/item/${a.childItemId}`" class="dep-item-link dep-item-link--small">
                          <span class="dep-code">{{ a.childCode }}</span>{{ a.childTitle }}
                        </router-link>
                        <span v-if="!isAssignmentActive(a)" class="dep-revoked-badge">已撤回</span>
                        <div class="dep-assign-meta">
                          {{ statusLabel(a.childStatus) }} · {{ fmtDateTime(a.createdAt) }}
                          <template v-if="a.note"> · 说明：{{ a.note }}</template>
                        </div>
                        <div v-if="!isAssignmentActive(a)" class="dep-revoked-meta">
                          撤回：{{ fmtDateTime(a.revokedAt) }} · 操作人 {{ a.revokedBy?.name || '—' }} · 原因：{{ a.revokeReason || '—' }}
                        </div>
                      </div>
                    </div>
                    <div class="dep-assign-row__who">
                      <span class="dep-person__avatar dep-person__avatar--sm">{{ (a.assignee?.shortName || a.assignee?.name || '?').slice(0, 1) }}</span>
                      <div>
                        <b>{{ a.assignee?.name || a.assigneeId }}</b>
                        <small>执行成员 · {{ roleTitle(a.assignee) }}</small>
                        <small>指派登记人：{{ a.assignedBy?.name || '—' }}</small>
                        <button v-if="canAssign && isAssignmentActive(a)" class="dep-revoke-btn" data-action="revoke-assignment" @click="openRevoke(u, a)">撤回指派</button>
                      </div>
                    </div>
                  </div>
                </div>
                <div v-else class="dep-assign-none">
                  尚未指派子事项。{{ canAssign ? '' : '只有项目负责人或项目成员可以发起指派。' }}
                </div>
              </article>
            </div>
          </div>
        </section>
      </div>
    </template>

    <!-- 新增 / 编辑部门 -->
    <div v-if="deptForm.open" class="dep-modal-mask" @click.self="closeDeptForm">
      <div class="dep-modal" role="dialog" aria-modal="true" :aria-label="deptForm.mode === 'create' ? '新增部门' : '编辑部门岗位'">
        <header class="dep-modal__head">
          <div>
            <h3>{{ deptForm.mode === 'create' ? '新增部门' : '编辑部门岗位' }}</h3>
            <p>经理与执行成员只能从本项目具备「项目协作」权限的 AI 成员中选择。</p>
          </div>
          <button class="dep-modal__x" aria-label="关闭" :disabled="deptForm.saving" @click="closeDeptForm"><Icon name="x" :size="16" /></button>
        </header>
        <div class="dep-modal__body">
          <div v-if="noAgents" class="note note--warn">
            当前没有可任职的 AI 成员。请先到 <router-link to="/agents">AI 协作成员</router-link> 配置成员，访问权限选择「项目协作」。
          </div>
          <label class="dep-field">
            <span>部门名称 <i>*</i></span>
            <input v-model="deptForm.name" class="field" :class="{ 'is-invalid': deptForm.fieldErrors.name }" maxlength="80" placeholder="例如：产品设计部" autocomplete="off" />
            <em v-if="deptForm.fieldErrors.name">{{ deptForm.fieldErrors.name }}</em>
          </label>
          <label class="dep-field">
            <span>部门说明 <small>{{ deptForm.description.length }}/{{ MAX_DESC }}</small></span>
            <textarea v-model="deptForm.description" class="field dep-textarea" rows="2" :maxlength="MAX_DESC" placeholder="这个部门负责哪些专业领域或交付范围？"></textarea>
            <em v-if="deptForm.fieldErrors.description">{{ deptForm.fieldErrors.description }}</em>
          </label>
          <label class="dep-field">
            <span>部门经理 <i>*</i></span>
            <select v-model="deptForm.managerAgentId" class="field" :class="{ 'is-invalid': deptForm.fieldErrors.managerAgentId }" @change="onManagerChange">
              <option value="" disabled>请选择经理</option>
              <option v-for="a in eligibleAgents" :key="a.id" :value="a.id">{{ a.name }} · {{ roleTitle(a) }}</option>
            </select>
            <em v-if="deptForm.fieldErrors.managerAgentId">{{ deptForm.fieldErrors.managerAgentId }}</em>
            <small>经理负责承接事项，并（或其项目代办人）向下指派执行成员。</small>
          </label>
          <div class="dep-field">
            <span>执行成员 <small>已选 {{ deptForm.memberIds.filter((id) => id !== deptForm.managerAgentId).length }} 位</small></span>
            <div v-if="!selectableMembers.length" class="dep-hint">没有其他可选的 AI 成员。可以先保存部门，再到「AI 协作成员」添加执行成员。</div>
            <div v-else class="dep-check-grid">
              <label v-for="a in selectableMembers" :key="a.id" class="dep-check">
                <input type="checkbox" :checked="deptForm.memberIds.includes(a.id)" @change="toggleDeptMember(a.id)" />
                <span class="dep-check__box"><Icon v-if="deptForm.memberIds.includes(a.id)" name="check" :size="12" /></span>
                <span class="dep-check__text"><b>{{ a.name }}</b><small>{{ roleTitle(a) }}</small></span>
              </label>
            </div>
            <em v-if="deptForm.fieldErrors.memberIds">{{ deptForm.fieldErrors.memberIds }}</em>
          </div>
          <div v-if="deptForm.error" class="note note--warn">{{ deptForm.error }}</div>
        </div>
        <footer class="dep-modal__foot">
          <button class="btn btn--ghost" :disabled="deptForm.saving" @click="closeDeptForm">取消</button>
          <button class="btn btn--primary" data-action="submit-department" :disabled="deptForm.saving || noAgents || !deptForm.managerAgentId" @click="submitDept">
            {{ deptForm.saving ? '保存中…' : (deptForm.mode === 'create' ? '创建部门' : '保存岗位') }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 删除确认 -->
    <div v-if="removeTarget" class="dep-modal-mask" @click.self="closeRemove">
      <div class="dep-modal dep-modal--sm" role="dialog" aria-modal="true" aria-label="删除部门">
        <header class="dep-modal__head">
          <div>
            <h3>删除部门「{{ removeTarget.name }}」？</h3>
            <p>执行成员岗位会一并移除。已有承接历史的部门不能删除，需先调整岗位而不是抹去责任记录。</p>
          </div>
        </header>
        <div class="dep-modal__body">
          <div v-if="removeError" class="note note--warn">{{ removeError }}</div>
        </div>
        <footer class="dep-modal__foot">
          <button class="btn btn--ghost" :disabled="removeSaving" @click="closeRemove">取消</button>
          <button class="btn btn--primary dep-btn-danger" data-action="confirm-remove-department" :disabled="removeSaving" @click="confirmRemoveDept">
            {{ removeSaving ? '删除中…' : '确认删除' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 登记承接 -->
    <div v-if="uForm.open" class="dep-modal-mask" @click.self="closeUndertakeForm">
      <div class="dep-modal" role="dialog" aria-modal="true" aria-label="登记部门承接">
        <header class="dep-modal__head">
          <div>
            <h3>登记部门承接</h3>
            <p>选择一项未完成事项交给部门。该事项的负责人会变更为所选部门的经理，并通知经理账号。</p>
          </div>
          <button class="dep-modal__x" aria-label="关闭" :disabled="uForm.saving" @click="closeUndertakeForm"><Icon name="x" :size="16" /></button>
        </header>
        <div class="dep-modal__body">
          <label class="dep-field">
            <span>承接事项 <i>*</i></span>
            <select v-model="uForm.itemId" class="field" :class="{ 'is-invalid': uForm.fieldErrors.itemId }">
              <option v-for="it in openParentOptions" :key="it.id" :value="it.id">{{ itemTitle(it) }} · {{ statusLabel(it.status) }}{{ it.ownerName ? ' · 当前负责人 ' + it.ownerName : '' }}</option>
            </select>
            <em v-if="uForm.fieldErrors.itemId">{{ uForm.fieldErrors.itemId }}</em>
            <small>已完成、已取消或已有承接部门的事项不会出现在列表。</small>
          </label>
          <label class="dep-field">
            <span>承接部门 <i>*</i></span>
            <select v-model="uForm.departmentId" class="field" :class="{ 'is-invalid': uForm.fieldErrors.departmentId }">
              <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }} · 经理 {{ d.manager?.name }} · {{ d.members?.length || 0 }} 位执行成员</option>
            </select>
            <em v-if="uForm.fieldErrors.departmentId">{{ uForm.fieldErrors.departmentId }}</em>
            <small v-if="uForm.departmentId && (departmentsById[uForm.departmentId]?.members?.length || 0) === 0" class="dep-warn-text">所选部门尚无执行成员，可先登记，但随后需补充成员才能指派子事项。</small>
          </label>
          <label class="dep-field">
            <span>承接说明 <small>{{ uForm.note.length }}/{{ MAX_NOTE }}</small></span>
            <textarea v-model="uForm.note" class="field dep-textarea" rows="3" :maxlength="MAX_NOTE" placeholder="交付目标、边界或需要部门经理关注的事项（可选）"></textarea>
            <em v-if="uForm.fieldErrors.note">{{ uForm.fieldErrors.note }}</em>
          </label>
          <div v-if="uForm.error" class="note note--warn">{{ uForm.error }}</div>
        </div>
        <footer class="dep-modal__foot">
          <button class="btn btn--ghost" :disabled="uForm.saving" @click="closeUndertakeForm">取消</button>
          <button class="btn btn--primary" data-action="submit-undertaking" :disabled="uForm.saving" @click="submitUndertake">
            {{ uForm.saving ? '登记中…' : '确认承接并通知经理' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 指派子事项 -->
    <div v-if="assignForm.open" class="dep-modal-mask" @click.self="closeAssign">
      <div class="dep-modal" role="dialog" aria-modal="true" aria-label="指派子事项给部门成员">
        <header class="dep-modal__head">
          <div>
            <h3>指派子事项给执行成员</h3>
            <p v-if="assignForm.undertaking">
              承接父事项「{{ assignForm.undertaking.itemCode }} {{ assignForm.undertaking.itemTitle }}」 ·
              部门「{{ assignForm.undertaking.departmentName }}」经理 {{ assignForm.undertaking.manager?.name }}
            </p>
          </div>
          <button class="dep-modal__x" aria-label="关闭" :disabled="assignForm.saving" @click="closeAssign"><Icon name="x" :size="16" /></button>
        </header>
        <div class="dep-modal__body">
          <div v-if="assignBlockedHint" class="note note--warn">{{ assignBlockedHint }}</div>
          <template v-else>
            <div class="dep-boundary">
              <Icon name="lock" :size="13" />
              <span>可指派范围：父事项的直接子事项（进行中、待开始或待验收）→ 本部门当前执行成员。不可跨部门或越级指派。</span>
            </div>
            <label class="dep-field">
              <span>直接子事项 <i>*</i></span>
              <select v-model="assignForm.childItemId" class="field" :class="{ 'is-invalid': assignForm.fieldErrors.childItemId }">
                <option v-for="it in assignChildOptions" :key="it.id" :value="it.id">{{ itemTitle(it) }} · {{ statusLabel(it.status) }}</option>
              </select>
              <em v-if="assignForm.fieldErrors.childItemId">{{ assignForm.fieldErrors.childItemId }}</em>
              <small>指派成功后会将该子事项负责人改为所选执行成员。</small>
            </label>
            <label class="dep-field">
              <span>本部门执行成员 <i>*</i></span>
              <select v-model="assignForm.assigneeId" class="field" :class="{ 'is-invalid': assignForm.fieldErrors.assigneeId }">
                <option v-for="m in assignMembers" :key="m.id" :value="m.id">{{ m.name }} · {{ roleTitle(m) }}</option>
              </select>
              <em v-if="assignForm.fieldErrors.assigneeId">{{ assignForm.fieldErrors.assigneeId }}</em>
              <small>仅可选择「{{ assignDepartment?.name || '该部门' }}」当前配置的执行成员。</small>
            </label>
            <label class="dep-field">
              <span>指派说明 <small>{{ assignForm.note.length }}/{{ MAX_NOTE }}</small></span>
              <textarea v-model="assignForm.note" class="field dep-textarea" rows="3" :maxlength="MAX_NOTE" placeholder="说明交付要求、输入资料或验收标准（可选）"></textarea>
              <em v-if="assignForm.fieldErrors.note">{{ assignForm.fieldErrors.note }}</em>
            </label>
            <div v-if="assignForm.error" class="note note--warn">{{ assignForm.error }}</div>
          </template>
        </div>
        <footer class="dep-modal__foot">
          <button class="btn btn--ghost" :disabled="assignForm.saving" @click="closeAssign">取消</button>
          <button class="btn btn--primary" data-action="submit-assignment" :disabled="assignForm.saving || !!assignBlockedHint" @click="submitAssign">
            {{ assignForm.saving ? '指派中…' : '确认指派并通知成员' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 撤回指派 -->
    <div v-if="revokeForm.open" class="dep-modal-mask" @click.self="closeRevoke">
      <div class="dep-modal dep-modal--sm" role="dialog" aria-modal="true" aria-label="撤回部门指派">
        <header class="dep-modal__head">
          <div>
            <h3>撤回对「{{ revokeForm.assignment?.childCode }} {{ revokeForm.assignment?.childTitle }}」的指派？</h3>
            <p v-if="revokeForm.undertaking">
              部门「{{ revokeForm.undertaking.departmentName }}」 · 执行成员 {{ revokeForm.assignment?.assignee?.name }}
            </p>
          </div>
          <button class="dep-modal__x" aria-label="关闭" :disabled="revokeForm.saving" @click="closeRevoke"><Icon name="x" :size="16" /></button>
        </header>
        <div class="dep-modal__body">
          <div class="dep-boundary">
            <Icon name="lock" :size="13" />
            <span>
              撤回后原记录保留为历史，同时释放该子事项，可重新指派。仅当负责人仍是这位执行成员时才恢复指派前的负责人（{{ revokeForm.assignment?.previousOwner?.name || '原负责人' }}）；若负责人已被改派，将保留当前负责人。
            </span>
          </div>
          <label class="dep-field">
            <span>撤回原因 <i>*</i><small>{{ revokeForm.reason.length }}/{{ MAX_NOTE }}</small></span>
            <textarea v-model="revokeForm.reason" class="field dep-textarea" rows="3" :maxlength="MAX_NOTE" :class="{ 'is-invalid': revokeForm.fieldErrors.reason }" placeholder="说明为什么需要撤回本次指派，例如：任务方向调整、成员岗位变化" @input="revokeForm.fieldErrors.reason = ''"></textarea>
            <em v-if="revokeForm.fieldErrors.reason">{{ revokeForm.fieldErrors.reason }}</em>
          </label>
          <div v-if="revokeForm.error" class="note note--warn">{{ revokeForm.error }}</div>
        </div>
        <footer class="dep-modal__foot">
          <button class="btn btn--ghost" :disabled="revokeForm.saving" @click="closeRevoke">取消</button>
          <button class="btn btn--primary dep-btn-danger" data-action="submit-revoke" :disabled="revokeForm.saving" @click="submitRevoke">
            {{ revokeForm.saving ? '撤回中…' : '确认撤回指派' }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dep-page { gap: 16px; }
.page-actions { align-items: flex-end; }
.project-pick { display: flex; flex-direction: column; gap: 5px; }
.pick { min-width: 210px; }
.dep-alert { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dep-body { display: flex; flex-direction: column; gap: 16px; }

.dep-callout {
  display: flex; align-items: center; gap: 14px;
  padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--r-xl);
  background: linear-gradient(120deg, var(--bg-card), var(--bg-card-2));
}
.dep-callout__icon {
  flex: 0 0 auto; width: 40px; height: 40px; border-radius: 12px;
  display: grid; place-items: center; background: var(--brand-soft); color: var(--brand);
}
.dep-callout__text { flex: 1; min-width: 0; }
.dep-callout__text strong { font-size: 14px; color: var(--txt); }
.dep-callout__text p { margin: 4px 0 0; font-size: 12px; line-height: 1.65; color: var(--txt-2); }
.dep-role {
  display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: 999px;
  background: var(--brand-soft); color: var(--brand); font-size: 11px; vertical-align: 2px;
}

.dep-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.dep-stat {
  display: flex; flex-direction: column; gap: 4px; padding: 14px 16px;
  border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--bg-card);
}
.dep-stat__k { font-size: 12px; color: var(--txt-2); }
.dep-stat b { font-size: 25px; line-height: 1.1; font-weight: 650; color: var(--txt); font-variant-numeric: tabular-nums; }
.dep-stat small { font-size: 11px; color: var(--txt-3); line-height: 1.5; }

.dep-panel { overflow: hidden; }
.dep-panel .panel-head { align-items: flex-start; gap: 14px; }
.dep-panel .panel-head > div { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dep-panel .panel-note { line-height: 1.55; }

.dep-empty {
  display: flex; flex-direction: column; align-items: center; text-align: center;
  padding: 34px 16px; border: 1px dashed var(--line-2); border-radius: var(--r-xl); background: var(--bg-sunken);
}
.dep-empty--sm { padding: 26px 16px; }
.dep-empty__icon {
  width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center;
  color: var(--brand); background: var(--brand-soft); margin-bottom: 10px;
}
.dep-empty__title { margin: 0; font-size: 14px; font-weight: 600; color: var(--txt); }
.dep-empty__desc { margin: 6px 0 14px; max-width: 580px; font-size: 12px; line-height: 1.75; color: var(--txt-2); }
.dep-hint { padding: 12px 14px; border-radius: var(--r-lg); background: var(--bg-sunken); border: 1px solid var(--line); font-size: 12px; color: var(--txt-2); line-height: 1.7; }

.dep-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(285px, 1fr)); gap: 14px; }
.dep-card {
  display: flex; flex-direction: column; gap: 10px; padding: 15px;
  border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--bg-card-2);
}
.dep-card__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.dep-card__title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dep-card__mark {
  flex: 0 0 auto; width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center;
  color: var(--brand); background: var(--brand-soft);
}
.dep-card__title h4 { margin: 0; font-size: 14px; font-weight: 620; line-height: 1.45; color: var(--txt); word-break: break-word; }
.dep-pill { flex: 0 0 auto; padding: 2px 8px; font-size: 10.5px; border-radius: 999px; background: var(--bg-card); color: var(--txt-2); border: 1px solid var(--line); white-space: nowrap; }
.dep-card__desc { margin: 0; font-size: 12px; line-height: 1.7; color: var(--txt-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.dep-card__desc--muted { color: var(--txt-3); }
.dep-person { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dep-person--manager { padding: 9px 10px; border-radius: var(--r-lg); background: var(--bg-card); border: 1px solid var(--line); }
.dep-person__label { font-size: 11px; color: var(--txt-3); letter-spacing: .02em; }
.dep-person--manager .dep-person__label { flex: 0 0 auto; padding-right: 2px; }
.dep-person__avatar {
  flex: 0 0 auto; width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center;
  background: var(--brand-soft); color: var(--brand); font-size: 12px; font-weight: 650;
}
.dep-person__avatar--sm { width: 26px; height: 26px; font-size: 11px; }
.dep-person__main, .dep-person__main small { display: flex; flex-direction: column; min-width: 0; }
.dep-person__main b { font-size: 12.5px; color: var(--txt); font-weight: 600; }
.dep-person__main small { font-size: 11px; color: var(--txt-3); margin-top: 1px; line-height: 1.45; }
.dep-members-label { margin-top: 2px; }
.dep-members { display: flex; flex-wrap: wrap; gap: 6px; }
.dep-member-chip {
  display: inline-flex; align-items: baseline; gap: 5px; max-width: 100%;
  padding: 4px 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg-card);
  font-size: 11.5px; color: var(--txt); line-height: 1.5;
}
.dep-member-chip small { color: var(--txt-3); font-size: 10.5px; }
.dep-card__empty { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--txt-3); }
.dep-card__foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; padding-top: 8px; border-top: 1px solid var(--line); }
.dep-danger { color: var(--warn-fg, #e2b1ae); }

.dep-undertakings { display: flex; flex-direction: column; gap: 14px; }
.dep-undertake {
  border: 1px solid var(--line); border-radius: var(--r-xl); background: var(--bg-card-2); padding: 15px 16px;
  display: flex; flex-direction: column; gap: 11px;
}
.dep-undertake__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dep-undertake__title { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; min-width: 0; }
.dep-undertake__eyebrow { flex: 0 0 100%; font-size: 11px; color: var(--txt-3); margin-bottom: -2px; letter-spacing: .02em; }
.dep-item-link { color: var(--txt); font-size: 14px; font-weight: 600; text-decoration: none; line-height: 1.5; word-break: break-word; }
.dep-item-link:hover { color: var(--brand); text-decoration: underline; }
.dep-item-link--small { font-size: 12.5px; font-weight: 550; }
.dep-code { display: inline-block; margin-right: 6px; padding: 1px 6px; border-radius: 5px; background: var(--bg-card); border: 1px solid var(--line); font-family: var(--font-mono); font-size: 11px; font-weight: 500; color: var(--txt-2); }
.dep-status { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; line-height: 1.55; background: var(--bg-card); border: 1px solid var(--line); color: var(--txt-2); white-space: nowrap; }
.dep-status.is-doing { color: var(--st-doing-fg, #d9a441); border-color: transparent; background: var(--st-doing-bg, #241f11); }
.dep-status.is-review { color: var(--st-review-fg, #8ba4d0); border-color: transparent; background: var(--st-review-bg, #191f2b); }
.dep-status.is-done { color: var(--st-done-fg, #5cc08c); border-color: transparent; background: var(--st-done-bg, #131f19); }
.dep-dept-tag { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 8px; background: var(--brand-soft); color: var(--brand); font-size: 11.5px; white-space: nowrap; }

.dep-quote { border-left: 2px solid var(--brand); padding: 3px 0 3px 11px; display: flex; flex-direction: column; gap: 6px; }
.dep-quote__people { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.dep-quote__people span { font-size: 11.5px; color: var(--txt-2); }
.dep-quote__people b { margin-right: 6px; color: var(--txt-3); font-weight: 500; }
.dep-quote__people small { margin-left: 4px; color: var(--txt-3); font-size: 10.5px; }
.dep-quote__note { margin: 0; font-size: 12px; line-height: 1.7; color: var(--txt-2); white-space: pre-wrap; overflow-wrap: anywhere; }

.dep-assign-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
.dep-assign-head h4 { margin: 0; display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; color: var(--txt); }
.dep-assign-head p { margin: 3px 0 0; font-size: 11px; line-height: 1.65; color: var(--txt-3); }
.dep-assign-count { display: inline-grid; min-width: 18px; height: 18px; padding: 0 5px; place-items: center; border-radius: 999px; background: var(--bg-card); border: 1px solid var(--line); font-size: 10.5px; color: var(--txt-2); font-weight: 500; }
.dep-assign-list { display: flex; flex-direction: column; gap: 8px; }
.dep-assign-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px 11px; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--bg-card); }
.dep-assign-row.is-revoked { border-style: dashed; background: var(--bg-sunken); }
.dep-revoked-badge { display: inline-block; margin-left: 7px; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 550; color: var(--txt-2); background: var(--bg-card); border: 1px solid var(--line-2); vertical-align: 1px; }
.dep-revoked-meta { margin-top: 4px; font-size: 11px; line-height: 1.65; color: var(--txt-2); overflow-wrap: anywhere; }
.dep-revoke-btn { align-self: flex-start; margin-top: 5px; padding: 3px 9px; border: 1px solid var(--warn-line, #7a4441); border-radius: 7px; background: transparent; color: var(--warn-fg, #e2b1ae); font-size: 11px; line-height: 1.5; cursor: pointer; }
.dep-revoke-btn:hover { background: var(--warn-bg, #3a1f20); }
.dep-assign-row__item { display: flex; gap: 8px; align-items: flex-start; min-width: 0; }
.dep-assign-arrow { flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: var(--brand-soft); color: var(--brand); margin-top: 1px; }
.dep-assign-meta { margin-top: 3px; font-size: 11px; line-height: 1.6; color: var(--txt-3); overflow-wrap: anywhere; }
.dep-assign-row__who { display: flex; align-items: flex-start; gap: 8px; flex: 0 0 auto; min-width: 170px; }
.dep-assign-row__who > div { display: flex; flex-direction: column; gap: 1px; }
.dep-assign-row__who b { font-size: 12px; font-weight: 600; color: var(--txt); }
.dep-assign-row__who small { font-size: 10.5px; line-height: 1.55; color: var(--txt-3); }
.dep-assign-none { padding: 11px 12px; border: 1px dashed var(--line-2); border-radius: var(--r-lg); font-size: 11.5px; color: var(--txt-3); line-height: 1.65; }

/* 弹窗：computed 局部类，避免依赖于其它视图的 scoped 样式 */
.dep-modal-mask {
  position: fixed; inset: 0; z-index: 90; display: flex; align-items: flex-start; justify-content: center;
  padding: 6vh 20px 24px; background: rgba(0, 0, 0, .62); overflow-y: auto;
}
.dep-modal {
  width: 100%; max-width: 640px; max-height: 88vh; background: var(--bg-card); border: 1px solid var(--line-2);
  border-radius: var(--r-2xl); box-shadow: 0 24px 64px rgba(0, 0, 0, .45); display: flex; flex-direction: column;
  overflow: hidden; animation: dep-mo-in 160ms var(--ease);
}
.dep-modal--sm { max-width: 480px; }
@keyframes dep-mo-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
.dep-modal__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 18px 20px 14px; border-bottom: 1px solid var(--line); }
.dep-modal__head h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--txt); line-height: 1.45; overflow-wrap: anywhere; }
.dep-modal__head p { margin: 5px 0 0; font-size: 12px; line-height: 1.65; color: var(--txt-3); }
.dep-modal__x { flex: 0 0 auto; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 7px; background: transparent; color: var(--txt-3); cursor: pointer; }
.dep-modal__x:hover { background: var(--bg-card-2); color: var(--txt); }
.dep-modal__body { padding: 16px 20px; display: flex; flex-direction: column; gap: 13px; overflow-y: auto; }
.dep-modal__foot { display: flex; justify-content: flex-end; gap: 10px; padding: 13px 20px 16px; border-top: 1px solid var(--line); background: var(--bg-sunken); }
.dep-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dep-field > span { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 12px; color: var(--txt-2); font-weight: 550; }
.dep-field > span i { color: var(--warn-fg, #e2a5a1); font-style: normal; margin-left: 2px; }
.dep-field > span small { font-size: 11px; font-weight: 400; color: var(--txt-3); }
.dep-field > small { font-size: 11px; line-height: 1.6; color: var(--txt-3); }
.dep-field em { font-style: normal; font-size: 11.5px; color: var(--warn-fg, #e2a5a1); }
.dep-field .field { width: 100%; box-sizing: border-box; }
.dep-field .field.is-invalid { border-color: var(--warn-line, #7a4441); }
.dep-textarea { resize: vertical; min-height: 62px; line-height: 1.65; font-family: inherit; }
.dep-warn-text { color: var(--warn-fg, #d9a441) !important; }
.dep-check-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 7px; max-height: 188px; overflow-y: auto; padding: 2px; }
.dep-check {
  display: flex; align-items: center; gap: 8px; padding: 8px 9px; border: 1px solid var(--line); border-radius: var(--r-lg);
  background: var(--bg-card-2); cursor: pointer; min-width: 0;
}
.dep-check:hover { border-color: var(--line-2); }
.dep-check input { position: absolute; opacity: 0; pointer-events: none; }
.dep-check__box { flex: 0 0 auto; width: 17px; height: 17px; border-radius: 5px; border: 1px solid var(--line-2); background: var(--bg-card); display: grid; place-items: center; color: var(--txt-inverse); }
.dep-check input:checked + .dep-check__box { background: var(--brand); border-color: var(--brand); }
.dep-check__text { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.dep-check__text b { font-size: 12px; font-weight: 550; color: var(--txt); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dep-check__text small { font-size: 10.5px; color: var(--txt-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dep-boundary { display: flex; gap: 7px; align-items: flex-start; padding: 9px 11px; border-radius: var(--r-lg); background: var(--bg-sunken); border: 1px solid var(--line); font-size: 11.5px; line-height: 1.65; color: var(--txt-2); }
.dep-boundary svg { flex: 0 0 auto; margin-top: 2px; color: var(--brand); }
.dep-btn-danger { background: var(--warn-bg, #3a1f20) !important; color: var(--warn-fg, #f0c0bd) !important; border-color: var(--warn-line, #7a4441) !important; }

@media (max-width: 900px) {
  .dep-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dep-assign-row { flex-direction: column; align-items: stretch; }
  .dep-assign-row__who { min-width: 0; }
}
@media (max-width: 560px) {
  .dep-grid { grid-template-columns: 1fr; }
  .dep-modal-mask { padding: 16px 10px; }
  .dep-modal__foot { flex-wrap: wrap; }
}
</style>
