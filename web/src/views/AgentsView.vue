<script setup>
/**
 * AI 协作成员（FR-13）：项目 AI 成员的配置、委派记录与退回入口。
 *
 * 入口：侧栏「AI 协作」→ /agents?project=<id>
 * 能力：
 *   - 查看项目内 AI 成员：职责/角色、职责说明、能力标签、可调用工具、访问权限、委派统计；
 *   - 项目负责人（owner）可新增 / 编辑 / 移除 AI 成员（成员为 project 级 AI 身份，不参与登录）；
 *   - 查看项目全部委派记录（待接受 / 进行中 / 已完成 / 已退回），对未结束的委派可填写原因退回；
 *   - 只读成员（member / viewer）可查看，不显示任何写操作。
 * 委派的发起在事项详情页（POST /items/:itemId/delegate），本页负责「配置成员 + 跟踪退回收尾」。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { listProjects, getProject, listProjectItems } from '@/api/projects'
import {
  getAgentCatalog,
  listProjectAgents,
  createProjectAgent,
  updateProjectAgent,
  removeProjectAgent,
  listProjectDelegations,
  acceptDelegation,
  returnDelegation,
} from '@/api/agents'
import { listAiKeys } from '@/api/aiKeys'
import { notifyError, notifySuccess } from '@/composables/useToast'
import { useProjectContext } from '@/composables/useProjectContext'

const route = useRoute()
const router = useRouter()
const { selectProject } = useProjectContext()

const MAX_CAPABILITIES = 8
const CAPABILITY_MAX = 40

// ---------------- 常量 ----------------
const STATUS_META = {
  pending: { label: '待接受', pill: 'pending' },
  accepted: { label: '进行中', pill: 'doing' },
  completed: { label: '已完成', pill: 'approved' },
  returned: { label: '已退回', pill: 'rejected' },
}
const ACTION_LABEL = {
  delegated: '发起委派',
  accepted: '接受委派',
  completed: '完成委派',
  returned: '退回委派',
}
const SCOPE_FALLBACK = {
  project: { name: '项目协作', description: '可承接项目内事项，读取项目上下文并交付成果' },
  analysis: { name: '仅分析', description: '只做分析与建议输出，不能承接事项' },
  readonly: { name: '只读检索', description: '只能读取被指派的上下文，不产生交付' },
}
const DELEGATION_TABS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待接受' },
  { key: 'accepted', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'returned', label: '已退回' },
]

// ---------------- 页面状态 ----------------
const loading = ref(true)
const pageError = ref('')
const projects = ref([])
const projectId = ref('')
const project = ref(null)
const agents = ref([])
const delegations = ref([])
const itemsById = ref({})
const catalog = ref({ tools: [], accessScopes: [] })
const catalogError = ref('')
const aiKeys = ref([])
const aiKeysLoading = ref(false)
const aiKeysError = ref('')
const detailLoading = ref(false)
const detailError = ref('')
const statusFilter = ref('all')
const delegationsEl = ref(null)

const archived = computed(() => project.value?.status === 'archived')
const isOwner = computed(() => project.value?.role === 'owner' && !archived.value)
// 负责人与普通成员都可以承接/退回本项目的委派（与后端 requireDelegationActor 的 WRITE_ROLES 一致）；查看者只读
const canOperateDelegation = computed(() => ['owner', 'member'].includes(project.value?.role) && !archived.value)

const agentCount = computed(() => agents.value.length)
const configuredCount = computed(() => agents.value.filter((a) => a.configured).length)
const stats = computed(() => {
  const s = { pending: 0, accepted: 0, completed: 0, returned: 0, total: 0 }
  for (const d of delegations.value) {
    if (s[d.status] != null) s[d.status] += 1
  }
  s.total = delegations.value.length
  return s
})
const delegateableCount = computed(() => agents.value.filter((a) => (a.accessScope || 'project') === 'project').length)

const tabCounts = computed(() => {
  const c = { all: stats.value.total }
  for (const t of DELEGATION_TABS) if (t.key !== 'all') c[t.key] = stats.value[t.key] || 0
  return c
})
const visibleDelegations = computed(() => {
  if (statusFilter.value === 'all') return delegations.value
  return delegations.value.filter((d) => d.status === statusFilter.value)
})
const delegationEmptyHint = computed(() => {
  if (!delegations.value.length) return '还没有委派记录。打开任意事项详情，在「AI 协作」面板中把事项委派给 AI 成员。'
  if (statusFilter.value === 'pending') return '没有待接受的委派。'
  if (statusFilter.value === 'accepted') return '没有进行中的委派。'
  if (statusFilter.value === 'completed') return '还没有已完成的委派。'
  if (statusFilter.value === 'returned') return '没有已退回的委派。'
  return '暂无委派记录。'
})

// ---------------- 工具函数 ----------------
const pad2 = (n) => String(n).padStart(2, '0')
function fmtDateTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}
function statusMeta(status) {
  return STATUS_META[status] || { label: status || '未知', pill: 'draft' }
}
function actionLabel(action) {
  return ACTION_LABEL[action] || action || ''
}
function toolMeta(id) {
  return (catalog.value.tools || []).find((t) => t.id === id) || null
}
function toolName(id) {
  return toolMeta(id)?.name || id
}
function toolDesc(id) {
  return toolMeta(id)?.description || ''
}
function scopeMeta(id) {
  return (catalog.value.accessScopes || []).find((s) => s.id === id) || SCOPE_FALLBACK[id] || { name: id || '未知', description: '' }
}
function scopeTone(id) {
  if (id === 'project') return 'is-on'
  if (id === 'readonly') return 'is-off'
  return 'is-mid'
}
function itemLabel(itemId) {
  const it = itemsById.value[itemId]
  if (!it) return '查看事项'
  return `${it.code ? it.code + ' ' : ''}${it.title || '未命名事项'}`
}
function agentActiveCount(agent) {
  const st = agent?.delegationStats || {}
  return (st.pending || 0) + (st.accepted || 0)
}
/** 委派说明里可能追加了「退回原因：…」或交付备注，拆成主说明与补充信息。 */
function noteParts(note) {
  const text = String(note || '')
  const idx = text.indexOf('退回原因：')
  if (idx >= 0) {
    return { main: text.slice(0, idx).replace(/\n+$/, '').trim(), extra: text.slice(idx).trim(), isReturn: true }
  }
  return { main: text.trim(), extra: '', isReturn: false }
}

// ---------------- 数据加载 ----------------
function syncQuery() {
  const query = { ...route.query }
  if (projectId.value) query.project = projectId.value
  else delete query.project
  router.replace({ query })
}

async function loadCatalog() {
  catalogError.value = ''
  try {
    const res = await getAgentCatalog({ silent: true, loading: false })
    catalog.value = {
      tools: Array.isArray(res?.tools) ? res.tools : [],
      accessScopes: Array.isArray(res?.accessScopes) ? res.accessScopes : [],
    }
  } catch (e) {
    catalogError.value = e?.message || '加载工具与访问权限目录失败'
  }
}

async function loadAiKeys() {
  if (!isOwner.value || aiKeysLoading.value) return
  aiKeysLoading.value = true
  aiKeysError.value = ''
  try {
    const res = await listAiKeys({ silent: true, loading: false })
    aiKeys.value = Array.isArray(res?.items) ? res.items : []
  } catch (e) {
    aiKeysError.value = e?.message || '个人 AI 密钥加载失败'
  } finally {
    aiKeysLoading.value = false
  }
}

async function loadProjectData() {
  const pid = projectId.value
  if (!pid) return
  detailLoading.value = true
  detailError.value = ''
  try {
    const [proj, agentsRes, delegationsRes, itemsRes] = await Promise.all([
      getProject(pid, { silent: true, loading: false }),
      listProjectAgents(pid, { silent: true, loading: false }),
      listProjectDelegations(pid, { silent: true, loading: false }),
      listProjectItems(pid, undefined, { silent: true, loading: false }).catch(() => ({ items: [] })),
    ])
    if (pid !== projectId.value) return
    project.value = proj || null
    agents.value = Array.isArray(agentsRes?.items) ? agentsRes.items : []
    delegations.value = Array.isArray(delegationsRes?.items) ? delegationsRes.items : []
    const map = {}
    const itemList = Array.isArray(itemsRes?.items) ? itemsRes.items : Array.isArray(itemsRes) ? itemsRes : []
    for (const it of itemList) if (it && it.id) map[it.id] = it
    itemsById.value = map
    if (!catalog.value.tools.length && !catalogError.value) loadCatalog()
    if (proj?.role === 'owner' && proj?.status !== 'archived') loadAiKeys()
  } catch (e) {
    if (pid !== projectId.value) return
    detailError.value = e?.message || '加载 AI 协作成员失败'
  } finally {
    if (pid === projectId.value) detailLoading.value = false
  }
}

function resetForProject() {
  project.value = null
  agents.value = []
  delegations.value = []
  itemsById.value = {}
  detailError.value = ''
  statusFilter.value = 'all'
  form.open = false
  removeTarget.value = null
  returnTarget.value = null
}

watch(projectId, (id, old) => {
  if (!id || id === old) return
  selectProject(id)
  resetForProject()
  syncQuery()
  loadProjectData()
})

watch(() => route.query.project, (q) => {
  if (typeof q !== 'string' || !q) return
  const match = projects.value.find((p) => p.id === q || p.key === q)
  if (match && match.id !== projectId.value) projectId.value = match.id
})

// ---------------- 成员表单弹窗 ----------------
const form = reactive({
  open: false,
  mode: 'create', // create | edit
  userId: '',
  name: '',
  roleTitle: '',
  responsibilities: '',
  capabilityText: '',
  toolIds: [],
  apiKeyId: '',
  accessScope: 'project',
  saving: false,
  error: '',
  fieldErrors: {},
})

const parsedCapabilities = computed(() => {
  const seen = new Set()
  for (const part of String(form.capabilityText || '').split(/[,，、;；\n]+/)) {
    const v = part.trim()
    if (v) seen.add(v)
  }
  return [...seen]
})
const scopeOptions = computed(() => {
  const list = Array.isArray(catalog.value.accessScopes) && catalog.value.accessScopes.length
    ? catalog.value.accessScopes
    : Object.entries(SCOPE_FALLBACK).map(([id, v]) => ({ id, ...v }))
  return list
})
const toolOptions = computed(() => (Array.isArray(catalog.value.tools) ? catalog.value.tools : []))
const selectedMemberKey = computed(() => aiKeys.value.find((k) => k.id === form.apiKeyId) || null)

function clearFormErrors() {
  form.error = ''
  form.fieldErrors = {}
  form.saving = false
}
function resetFormFields() {
  form.userId = ''
  form.name = ''
  form.roleTitle = ''
  form.responsibilities = ''
  form.capabilityText = ''
  form.toolIds = []
  form.apiKeyId = ''
  form.accessScope = 'project'
}
function closeForm() {
  if (form.saving) return
  form.open = false
}
function openCreate() {
  if (!isOwner.value) return
  resetFormFields()
  clearFormErrors()
  form.mode = 'create'
  form.open = true
  loadAiKeys()
}
function openEdit(agent) {
  if (!isOwner.value || !agent) return
  resetFormFields()
  clearFormErrors()
  form.mode = 'edit'
  form.userId = agent.id
  form.name = agent.name || ''
  form.roleTitle = agent.roleTitle || ''
  form.responsibilities = agent.responsibilities || ''
  form.capabilityText = Array.isArray(agent.capabilities) ? agent.capabilities.join('，') : ''
  form.toolIds = Array.isArray(agent.tools) ? [...agent.tools] : []
  form.apiKeyId = agent.apiKeyId || ''
  form.accessScope = agent.accessScope || 'project'
  form.open = true
  loadAiKeys()
}
function toggleTool(id) {
  const idx = form.toolIds.indexOf(id)
  if (idx >= 0) form.toolIds.splice(idx, 1)
  else form.toolIds.push(id)
}

function validateForm() {
  const issues = {}
  const name = form.name.trim()
  const roleTitle = form.roleTitle.trim()
  const responsibilities = form.responsibilities.trim()
  if (!name) issues.name = '名称不能为空'
  else if (name.length > 40) issues.name = '名称不能超过 40 个字符'
  if (roleTitle.length > 60) issues.roleTitle = '角色/职责不能超过 60 个字符'
  if (responsibilities.length > 500) issues.responsibilities = '职责说明不能超过 500 个字符'
  const caps = parsedCapabilities.value
  if (caps.length > MAX_CAPABILITIES) issues.capabilities = `能力标签最多 ${MAX_CAPABILITIES} 个（当前 ${caps.length} 个）`
  else if (caps.some((c) => c.length > CAPABILITY_MAX)) issues.capabilities = `单个能力标签不能超过 ${CAPABILITY_MAX} 个字符`
  if (!scopeOptions.value.some((s) => s.id === form.accessScope)) issues.accessScope = '请选择访问权限'
  return issues
}

async function saveMember() {
  if (form.saving || !projectId.value) return
  form.error = ''
  form.fieldErrors = {}
  const localIssues = validateForm()
  if (Object.keys(localIssues).length) {
    form.fieldErrors = localIssues
    return
  }
  const payload = {
    name: form.name.trim(),
    roleTitle: form.roleTitle.trim(),
    responsibilities: form.responsibilities.trim(),
    capabilities: parsedCapabilities.value,
    tools: [...form.toolIds],
    apiKeyId: form.apiKeyId || null,
    accessScope: form.accessScope,
  }
  form.saving = true
  try {
    if (form.mode === 'create') {
      const res = await createProjectAgent(projectId.value, payload)
      notifySuccess(`已新增 AI 成员「${res?.name || payload.name}」`)
    } else {
      const res = await updateProjectAgent(projectId.value, form.userId, payload)
      notifySuccess(`已保存「${res?.name || payload.name}」的配置`)
    }
    form.open = false
    await loadProjectData()
  } catch (e) {
    const details = Array.isArray(e?.details) ? e.details : []
    const map = {}
    for (const d of details) {
      if (d && d.path && !map[d.path]) map[d.path] = d.message || '填写有误'
    }
    if (Object.keys(map).length) {
      form.fieldErrors = map
      form.error = ''
    } else {
      form.error = e?.message || '保存失败，请稍后重试'
    }
  } finally {
    form.saving = false
  }
}

// ---------------- 移除成员 ----------------
const removeTarget = ref(null)
const removing = ref(false)
const removeError = ref('')
const removeActiveCount = computed(() => agentActiveCount(removeTarget.value))

function askRemove(agent) {
  if (!isOwner.value || !agent) return
  removeError.value = ''
  removing.value = false
  removeTarget.value = agent
}
function closeRemove() {
  if (removing.value) return
  removeTarget.value = null
  removeError.value = ''
}
async function confirmRemove() {
  if (removing.value || !removeTarget.value) return
  const target = removeTarget.value
  removing.value = true
  removeError.value = ''
  try {
    await removeProjectAgent(projectId.value, target.id)
    removeTarget.value = null
    notifySuccess(`已移除 AI 成员「${target.name}」`)
    await loadProjectData()
  } catch (e) {
    removeError.value = e?.message || '移除失败，请稍后重试'
    if (e?.code === 'agent_has_active_delegations' || e?.code === 'agent_not_found') loadProjectData()
  } finally {
    removing.value = false
  }
}
function jumpToOpenDelegations() {
  const st = removeTarget.value?.delegationStats || {}
  const first = (st.pending || 0) > 0 ? 'pending' : 'accepted'
  removeTarget.value = null
  removeError.value = ''
  statusFilter.value = first
  if (delegationsEl.value?.scrollIntoView) {
    delegationsEl.value.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
}

// ---------------- 接受 / 退回委派 ----------------
const acceptingId = ref('')
async function accept(d) {
  if (!canOperateDelegation.value || !d || d.status !== 'pending' || acceptingId.value) return
  acceptingId.value = d.id
  try {
    await acceptDelegation(d.id, {})
    notifySuccess('已接受委派，可在事项详情中跟进交付并标记完成')
    await loadProjectData()
  } catch (e) {
    const msg = e?.message || '接受委派失败，请稍后重试'
    notifyError(msg)
    // 409/404 说明状态已被其他成员变更或委派已不存在：刷新列表，避免继续基于过期状态操作
    if (e?.status === 409 || e?.status === 404 || e?.code === 'delegation_not_found' || e?.code === 'invalid_delegation_status') {
      await loadProjectData()
    }
  } finally {
    acceptingId.value = ''
  }
}

const returnTarget = ref(null)
const returnReason = ref('')
const returning = ref(false)
const returnError = ref('')

function openReturn(d) {
  if (!canOperateDelegation.value || !d) return
  returnReason.value = ''
  returnError.value = ''
  returning.value = false
  returnTarget.value = d
}
function closeReturn() {
  if (returning.value) return
  returnTarget.value = null
  returnError.value = ''
}
async function confirmReturn() {
  if (returning.value || !returnTarget.value) return
  const target = returnTarget.value
  returning.value = true
  returnError.value = ''
  try {
    const payload = returnReason.value.trim() ? { reason: returnReason.value.trim() } : {}
    await returnDelegation(target.id, payload)
    notifySuccess('已退回该委派，事项负责人已恢复为委派人')
    returnTarget.value = null
    await loadProjectData()
  } catch (e) {
    const msg = e?.message || '退回失败，请稍后重试'
    if (e?.code === 'invalid_delegation_status' || e?.code === 'delegation_not_found') {
      // 委派状态已被其他成员变更：关闭弹窗并刷新，避免继续基于过期状态操作
      returnError.value = `${msg}，已为你刷新委派记录`
      returnTarget.value = null
      notifyError(msg)
      await loadProjectData()
    } else {
      returnError.value = msg
    }
  } finally {
    returning.value = false
  }
}

// ---------------- 启动 ----------------
onMounted(async () => {
  loadCatalog()
  try {
    const list = await listProjects({}, { silent: true })
    projects.value = Array.isArray(list?.items) ? list.items : []
  } catch (e) {
    pageError.value = e?.message || '加载项目列表失败'
  } finally {
    loading.value = false
  }
  if (!projects.value.length) return
  const q = typeof route.query.project === 'string' ? route.query.project : ''
  const match = q ? projects.value.find((p) => p.id === q || p.key === q) : null
  const target = match ? match.id : projects.value[0].id
  if (target !== projectId.value) projectId.value = target
  else loadProjectData()
})
</script>

<template>
  <div class="page page--scroll agents-page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <p class="kicker">AI 辅助</p>
        <h1 class="page-title">AI 协作成员</h1>
        <p class="page-sub">为项目配置可承接委派的 AI 成员：明确职责、能力范围、可调用工具与访问权限，委派与退回全程留痕。</p>
      </div>
      <div v-if="projects.length" class="page-actions">
        <label class="project-pick">
          <span class="kicker">项目</span>
          <select v-model="projectId" class="field pick" aria-label="选择项目">
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
        <button v-if="project && isOwner" class="btn btn--primary add-btn" @click="openCreate">
          <Icon name="plus" :size="14" />新增 AI 成员
        </button>
      </div>
    </div>

    <div v-if="pageError" class="note note--warn">{{ pageError }}</div>

    <div v-if="loading && !pageError" class="empty">正在加载…</div>
    <div v-else-if="!loading && !projects.length && !pageError" class="empty">
      还没有可访问的项目。先在工作台创建一个项目，再回来配置 AI 协作成员。
    </div>

    <div v-else-if="projects.length" class="agents-body">
      <div v-if="detailError" class="note note--warn agents-alert">
        <span>{{ detailError }}</span>
        <button class="btn btn--sm" @click="loadProjectData()">重试</button>
      </div>
      <div v-if="catalogError" class="note note--info agents-alert">
        <span>工具与访问权限目录加载失败（{{ catalogError }}），下拉选项可能不完整。</span>
        <button class="btn btn--sm" @click="loadCatalog()">重试</button>
      </div>

      <div v-if="detailLoading && !project" class="empty">正在加载项目 AI 成员…</div>

      <template v-else-if="project">
        <!-- 概览 -->
        <div class="stat-row">
          <div class="stat-card">
            <span class="stat-k">AI 成员</span>
            <span class="stat-v">{{ agentCount }}</span>
            <span class="stat-sub">已配置 {{ configuredCount }} 位 · 可承接事项 {{ delegateableCount }} 位</span>
          </div>
          <div class="stat-card">
            <span class="stat-k">待接受委派</span>
            <span class="stat-v">{{ stats.pending }}</span>
            <span class="stat-sub">等待 AI 成员接受后开始处理</span>
          </div>
          <div class="stat-card">
            <span class="stat-k">进行中委派</span>
            <span class="stat-v">{{ stats.accepted }}</span>
            <span class="stat-sub">AI 成员已接受，等待交付</span>
          </div>
          <div class="stat-card">
            <span class="stat-k">已结束委派</span>
            <span class="stat-v">{{ stats.completed + stats.returned }}</span>
            <span class="stat-sub">已完成 {{ stats.completed }} · 已退回 {{ stats.returned }}</span>
          </div>
        </div>

        <!-- 成员列表 -->
        <section class="panel">
          <header class="panel-head">
            <div class="ph-main">
              <h3 class="panel-title">项目 AI 成员</h3>
              <span class="panel-note">AI 成员是项目内的协作身份，不能登录系统；访问权限决定其能否承接事项。</span>
            </div>
            <button class="btn btn--ghost btn--sm" :disabled="detailLoading" @click="loadProjectData()">
              <Icon name="refresh" :size="13" />刷新
            </button>
          </header>
          <div class="panel-body">
            <div v-if="!agents.length" class="empty-block">
              <div class="empty-icon"><Icon name="users" :size="22" /></div>
              <p class="empty-title">这个项目还没有 AI 协作成员</p>
              <p class="empty-desc">
                {{ isOwner ? '新增一位 AI 成员并配置职责与可调用工具后，就可以在事项详情里把事项委派给它。' : '请项目负责人为项目新增 AI 成员；当前你只能查看。' }}
              </p>
              <button v-if="isOwner" class="btn btn--primary" @click="openCreate"><Icon name="plus" :size="14" />新增 AI 成员</button>
            </div>

            <div v-else class="agent-grid">
              <article v-for="a in agents" :key="a.id" class="agent-card">
                <header class="ac-head">
                  <PersonAvatar :name="a.name || 'AI'" :size="40" :tone="a.avatarColor || ''" />
                  <div class="ac-id">
                    <div class="ac-name-line">
                      <h4 class="ac-name">{{ a.name }}</h4>
                      <span class="ac-role">{{ a.roleTitle || 'AI 协作成员' }}</span>
                    </div>
                    <div class="ac-badges">
                      <span class="badge scope-badge" :class="scopeTone(a.accessScope)" :title="scopeMeta(a.accessScope).description">
                        <Icon name="lock" :size="11" />{{ scopeMeta(a.accessScope).name || a.accessScope }}
                      </span>
                      <span class="badge state-badge" :class="a.configured ? 'is-set' : 'is-default'">
                        {{ a.configured ? '已配置' : '默认配置' }}
                      </span>
                      <span
                        v-if="a.apiKeyId"
                        class="badge member-key-badge"
                        :title="`使用个人 AI 密钥：${a.apiKeyName || '已绑定'}；模型 ${a.apiKeyModel || '默认'}，不消耗官方额度`"
                      >
                        <Icon name="lock" :size="11" />个人密钥 · {{ a.apiKeyName || '已绑定' }}
                      </span>
                    </div>
                  </div>
                </header>

                <div class="ac-section">
                  <div class="ac-k">职责说明</div>
                  <p v-if="a.responsibilities" class="ac-resp">{{ a.responsibilities }}</p>
                  <p v-else class="ac-resp is-empty">
                    尚未填写职责说明{{ a.configured ? '。' : '，当前沿用系统默认配置，负责人可编辑完善。' }}
                  </p>
                </div>

                <div class="ac-section">
                  <div class="ac-k">能力范围</div>
                  <div v-if="a.capabilities && a.capabilities.length" class="tag-list">
                    <span v-for="c in a.capabilities" :key="c" class="tag tag--cap">{{ c }}</span>
                  </div>
                  <p v-else class="ac-muted">未设置能力标签</p>
                </div>

                <div class="ac-section">
                  <div class="ac-k">可调用工具</div>
                  <div v-if="a.tools && a.tools.length" class="tag-list">
                    <span v-for="t in a.tools" :key="t" class="tag tag--tool" :title="toolDesc(t)">{{ toolName(t) }}</span>
                  </div>
                  <p v-else class="ac-muted">未指定可调用工具</p>
                </div>

                <footer class="ac-foot">
                  <div class="ac-stats" aria-label="委派统计">
                    <span class="ac-stat"><b>{{ a.delegationStats?.pending ?? 0 }}</b>待接受</span>
                    <span class="ac-stat"><b>{{ a.delegationStats?.accepted ?? 0 }}</b>进行中</span>
                    <span class="ac-stat"><b>{{ a.delegationStats?.completed ?? 0 }}</b>已完成</span>
                    <span class="ac-stat"><b>{{ a.delegationStats?.returned ?? 0 }}</b>已退回</span>
                  </div>
                  <div v-if="isOwner" class="ac-actions">
                    <button class="btn btn--sm" @click="openEdit(a)"><Icon name="edit" :size="12" />编辑配置</button>
                    <button class="btn btn--sm btn--danger" @click="askRemove(a)"><Icon name="x" :size="12" />移除</button>
                  </div>
                </footer>
              </article>
            </div>

            <p v-if="!isOwner && agents.length" class="perm-note">
              <Icon name="lock" :size="12" />仅项目负责人（owner）可以新增、编辑或移除 AI 成员，你当前为只读查看。
            </p>
          </div>
        </section>

        <!-- 委派记录 -->
        <section ref="delegationsEl" class="panel">
          <header class="panel-head">
            <div class="ph-main">
              <h3 class="panel-title">委派记录</h3>
              <span class="panel-note">共 {{ stats.total }} 条；发起委派与确认完成在事项详情页操作，这里可以跟踪进度、接受待处理的委派或退回未结束的委派。</span>
            </div>
          </header>
          <div class="deleg-filters">
            <div class="d-tabs" role="tablist" aria-label="按委派状态筛选">
              <button
                v-for="t in DELEGATION_TABS"
                :key="t.key"
                class="d-tab"
                :class="{ 'is-active': statusFilter === t.key }"
                role="tab"
                :aria-selected="statusFilter === t.key"
                @click="statusFilter = t.key"
              >
                {{ t.label }}<em class="d-tab-n">{{ tabCounts[t.key] ?? 0 }}</em>
              </button>
            </div>
          </div>
          <div class="panel-body panel-body--flush">
            <div v-if="!visibleDelegations.length" class="empty-block empty-block--sm">
              <p class="empty-desc">{{ delegationEmptyHint }}</p>
            </div>
            <div v-else class="dt-wrap">
              <table class="dt">
                <thead>
                  <tr>
                    <th>事项</th>
                    <th>AI 成员</th>
                    <th>状态</th>
                    <th>委派说明</th>
                    <th>发起人</th>
                    <th>最近更新</th>
                    <th class="dt-op-col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="d in visibleDelegations" :key="d.id">
                    <td class="dt-item">
                      <router-link class="item-link" :to="'/item/' + d.itemId">{{ itemLabel(d.itemId) }}</router-link>
                    </td>
                    <td>
                      <span class="dt-agent">
                        <PersonAvatar :name="d.toAgent?.name || 'AI'" :size="20" />
                        <span class="dt-agent-name">{{ d.toAgent?.name || 'AI 成员' }}</span>
                      </span>
                    </td>
                    <td>
                      <span class="pill" :class="'pill--' + statusMeta(d.status).pill">{{ statusMeta(d.status).label }}</span>
                    </td>
                    <td class="dt-note">
                      <template v-if="noteParts(d.note).main || noteParts(d.note).extra">
                        <div class="dt-note-main" :title="d.note">{{ noteParts(d.note).main || '—' }}</div>
                        <div v-if="noteParts(d.note).extra" class="dt-note-extra" :class="{ 'is-return': noteParts(d.note).isReturn }">
                          {{ noteParts(d.note).extra }}
                        </div>
                      </template>
                      <span v-else class="dt-none">—</span>
                    </td>
                    <td>
                      <div class="dt-who">
                        <span>{{ d.fromUser?.name || '—' }}</span>
                        <span class="dt-time">{{ fmtDateTime(d.createdAt) }}</span>
                      </div>
                    </td>
                    <td class="dt-time-cell">
                      <span class="dt-time">{{ fmtDateTime(d.updatedAt) }}</span>
                      <span class="dt-action-hint">{{ actionLabel(d.action) }}</span>
                    </td>
                    <td class="dt-op-col">
                      <div v-if="canOperateDelegation && (d.status === 'pending' || d.status === 'accepted')" class="dt-ops">
                        <button
                          v-if="d.status === 'pending'"
                          class="btn btn--sm btn--primary"
                          :disabled="acceptingId === d.id"
                          @click="accept(d)"
                        >
                          {{ acceptingId === d.id ? '接受中…' : '接受' }}
                        </button>
                        <button class="btn btn--sm btn--ghost" @click="openReturn(d)">退回</button>
                      </div>
                      <router-link v-else class="dt-link" :to="'/item/' + d.itemId">查看事项</router-link>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </template>
    </div>

    <!-- 新增 / 编辑 AI 成员 -->
    <div v-if="form.open" class="modal-mask" @click.self="closeForm">
      <div class="modal agent-modal" role="dialog" aria-modal="true" :aria-label="form.mode === 'create' ? '新增 AI 成员' : '编辑 AI 成员配置'">
        <header class="mo-head">
          <div>
            <h3 class="mo-title">{{ form.mode === 'create' ? '新增 AI 成员' : '编辑 AI 成员配置' }}</h3>
            <p class="mo-sub">
              {{ form.mode === 'create' ? '为项目创建一个 AI 协作身份，并说明它能做什么、可以调用哪些工具。' : '修改后立即生效；已经发出的委派不受影响。' }}
            </p>
          </div>
          <button class="mo-x" type="button" aria-label="关闭" :disabled="form.saving" @click="closeForm"><Icon name="x" :size="16" /></button>
        </header>

        <div class="mo-body">
          <p v-if="form.error" class="form-error">{{ form.error }}</p>

          <div class="form-grid">
            <label class="f-field">
              <span class="label">成员名称 <i class="req">*</i></span>
              <input
                v-model="form.name"
                class="field"
                :class="{ 'is-invalid': form.fieldErrors.name }"
                maxlength="40"
                placeholder="例如：需求分析师小析"
                autocomplete="off"
              />
              <span v-if="form.fieldErrors.name" class="f-err">{{ form.fieldErrors.name }}</span>
            </label>
            <label class="f-field">
              <span class="label">角色 / 职责</span>
              <input
                v-model="form.roleTitle"
                class="field"
                :class="{ 'is-invalid': form.fieldErrors.roleTitle }"
                maxlength="60"
                placeholder="例如：测试验收助手"
              />
              <span v-if="form.fieldErrors.roleTitle" class="f-err">{{ form.fieldErrors.roleTitle }}</span>
              <span v-else class="f-hint">留空时使用默认角色「AI 协作成员」</span>
            </label>

            <label class="f-field f-span">
              <span class="label">职责说明</span>
              <textarea
                v-model="form.responsibilities"
                class="field f-area"
                :class="{ 'is-invalid': form.fieldErrors.responsibilities }"
                rows="3"
                maxlength="500"
                placeholder="描述这位 AI 成员负责的工作、交付物与边界，便于委派人判断是否适合承接。"
              ></textarea>
              <span class="f-foot">
                <span v-if="form.fieldErrors.responsibilities" class="f-err">{{ form.fieldErrors.responsibilities }}</span>
                <span class="f-count">{{ form.responsibilities.length }}/500</span>
              </span>
            </label>

            <div class="f-field f-span">
              <span class="label">能力范围</span>
              <input
                v-model="form.capabilityText"
                class="field"
                :class="{ 'is-invalid': form.fieldErrors.capabilities }"
                placeholder="用逗号或顿号分隔，例如：需求梳理，测试用例设计"
                autocomplete="off"
              />
              <div class="cap-preview">
                <template v-if="parsedCapabilities.length">
                  <span v-for="c in parsedCapabilities" :key="c" class="tag tag--cap">{{ c }}</span>
                  <span class="cap-count" :class="{ 'is-over': parsedCapabilities.length > MAX_CAPABILITIES }">
                    {{ parsedCapabilities.length }}/{{ MAX_CAPABILITIES }}
                  </span>
                </template>
                <span v-else class="f-hint">最多 {{ MAX_CAPABILITIES }} 个能力标签，单个不超过 {{ CAPABILITY_MAX }} 字。</span>
              </div>
              <span v-if="form.fieldErrors.capabilities" class="f-err">{{ form.fieldErrors.capabilities }}</span>
            </div>

            <div class="f-field f-span">
              <span class="label">可调用工具</span>
              <div v-if="toolOptions.length" class="tool-grid">
                <label v-for="t in toolOptions" :key="t.id" class="tool-opt" :class="{ 'is-on': form.toolIds.includes(t.id) }">
                  <input type="checkbox" :checked="form.toolIds.includes(t.id)" @change="toggleTool(t.id)" />
                  <span class="tool-info">
                    <span class="tool-name">{{ t.name }}</span>
                    <span class="tool-desc">{{ t.description }}</span>
                  </span>
                </label>
              </div>
              <p v-else class="f-hint">暂无可选工具（工具目录尚未加载成功，可稍后重试或先不选择）。</p>
              <span v-if="form.fieldErrors.tools" class="f-err">{{ form.fieldErrors.tools }}</span>
            </div>

            <div class="f-field f-span member-key-field">
              <label class="label" for="agent-api-key">调用密钥（可选）</label>
              <select
                id="agent-api-key"
                v-model="form.apiKeyId"
                class="field member-key-select"
                :class="{ 'is-invalid': form.fieldErrors.apiKeyId }"
                :disabled="form.saving"
              >
                <option value="">不绑定个人密钥（使用官方 AI 额度）</option>
                <option
                  v-if="form.apiKeyId && !aiKeys.some((k) => k.id === form.apiKeyId)"
                  :value="form.apiKeyId"
                >
                  当前已绑定的密钥（{{ aiKeysLoading ? '正在核对…' : '列表暂不可用' }}）
                </option>
                <option v-for="k in aiKeys" :key="k.id" :value="k.id">
                  {{ k.name }} · {{ k.model }}
                </option>
              </select>
              <span v-if="selectedMemberKey" class="f-hint member-key-hint">
                将使用你的「{{ selectedMemberKey.name }}」调用 {{ selectedMemberKey.model }}（{{ selectedMemberKey.baseUrl }}），不消耗官方 AI 额度；密钥仅显示掩码 {{ selectedMemberKey.apiKeyMasked }}。
              </span>
              <span v-else class="f-hint member-key-hint">
                选择你个人的密钥后，这位 AI 成员执行任务时使用该服务的模型与额度；不绑定则走官方 AI 设置。
              </span>
              <span v-if="aiKeysError" class="f-err member-key-error">
                {{ aiKeysError }}
                <button type="button" class="member-key-retry" @click="loadAiKeys">重试</button>
              </span>
              <span v-else-if="!aiKeysLoading" class="f-hint member-key-manage">
                还没有可用密钥或需要管理多个密钥？
                <router-link :to="{ path: '/settings', query: { section: 'ai-keys' } }" target="_blank" rel="noopener">
                  前往「设置 → 个人 AI 密钥」
                </router-link>
              </span>
              <span v-if="form.fieldErrors.apiKeyId" class="f-err">{{ form.fieldErrors.apiKeyId }}</span>
            </div>

            <div class="f-field f-span">
              <span class="label">访问权限</span>
              <div class="scope-grid" role="radiogroup" aria-label="访问权限">
                <button
                  v-for="s in scopeOptions"
                  :key="s.id"
                  type="button"
                  class="scope-opt"
                  :class="{ 'is-on': form.accessScope === s.id }"
                  role="radio"
                  :aria-checked="form.accessScope === s.id"
                  @click="form.accessScope = s.id"
                >
                  <span class="scope-opt-name">{{ s.name }}</span>
                  <span class="scope-opt-desc">{{ s.description }}</span>
                </button>
              </div>
              <span v-if="form.accessScope !== 'project'" class="f-hint is-warn">
                只有「项目协作」权限的 AI 成员可以承接事项委派；其他权限用于分析或只读场景。
              </span>
              <span v-if="form.fieldErrors.accessScope" class="f-err">{{ form.fieldErrors.accessScope }}</span>
            </div>
          </div>
        </div>

        <footer class="mo-foot">
          <button class="btn" type="button" :disabled="form.saving" @click="closeForm">取消</button>
          <button class="btn btn--primary" type="button" :disabled="form.saving" @click="saveMember">
            {{ form.saving ? '保存中…' : form.mode === 'create' ? '创建 AI 成员' : '保存配置' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 移除确认 -->
    <div v-if="removeTarget" class="modal-mask" @click.self="closeRemove">
      <div class="modal confirm-modal" role="dialog" aria-modal="true" aria-label="移除 AI 成员">
        <header class="mo-head">
          <h3 class="mo-title">移除 AI 成员「{{ removeTarget.name }}」？</h3>
          <button class="mo-x" type="button" aria-label="关闭" :disabled="removing" @click="closeRemove"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <p class="confirm-text">
            移除后该 AI 成员将不再出现在项目里，也不能再承接新的委派；已有的历史委派记录与审计日志会保留。
          </p>
          <div v-if="removeActiveCount > 0" class="note note--warn">
            该成员还有
            <b>{{ removeActiveCount }}</b>
            条未结束的委派（待接受 {{ removeTarget.delegationStats?.pending ?? 0 }} · 进行中 {{ removeTarget.delegationStats?.accepted ?? 0 }}）。
            请先完成或退回这些委派，再移除成员。
          </div>
          <p v-if="removeError" class="form-error">{{ removeError }}</p>
        </div>
        <footer class="mo-foot">
          <button v-if="removeActiveCount > 0" class="btn mo-left" type="button" @click="jumpToOpenDelegations">查看待处理委派</button>
          <button class="btn" type="button" :disabled="removing" @click="closeRemove">取消</button>
          <button class="btn btn--danger-solid" type="button" :disabled="removing || removeActiveCount > 0" @click="confirmRemove">
            {{ removing ? '移除中…' : '确认移除' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 退回委派 -->
    <div v-if="returnTarget" class="modal-mask" @click.self="closeReturn">
      <div class="modal confirm-modal" role="dialog" aria-modal="true" aria-label="退回委派">
        <header class="mo-head">
          <h3 class="mo-title">退回这条委派？</h3>
          <button class="mo-x" type="button" aria-label="关闭" :disabled="returning" @click="closeReturn"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <p class="confirm-text">
            事项：<b>{{ itemLabel(returnTarget.itemId) }}</b><br />
            AI 成员：<b>{{ returnTarget.toAgent?.name || 'AI 成员' }}</b>（{{ statusMeta(returnTarget.status).label }}）
          </p>
          <p class="confirm-text">
            退回后委派状态变为「已退回」，事项负责人恢复为发起委派的成员（若后续未被改派），并通知发起人。
          </p>
          <label class="f-field">
            <span class="label">退回原因（可选）</span>
            <textarea
              v-model="returnReason"
              class="field f-area"
              rows="3"
              maxlength="300"
              placeholder="例如：需求范围已变化，暂不需要这项分析"
            ></textarea>
            <span class="f-foot">
              <span v-if="returnError" class="f-err">{{ returnError }}</span>
              <span class="f-count">{{ returnReason.length }}/300</span>
            </span>
          </label>
        </div>
        <footer class="mo-foot">
          <button class="btn" type="button" :disabled="returning" @click="closeReturn">取消</button>
          <button class="btn btn--primary" type="button" :disabled="returning" @click="confirmReturn">
            {{ returning ? '退回中…' : '确认退回' }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.agents-page {
  gap: 20px;
}

.project-pick {
  display: flex;
  align-items: center;
  gap: 10px;
}
.project-pick .kicker {
  white-space: nowrap;
}
.pick {
  width: 220px;
  height: 34px;
  font-size: 12.5px;
}
.add-btn {
  flex: 0 0 auto;
  height: 34px;
  padding: 0 14px;
  font-size: 12.5px;
  white-space: nowrap;
}

.agents-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.agents-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* ---------- 概览 ---------- */
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.stat-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  min-width: 0;
}
.stat-k {
  font-size: 11.5px;
  color: var(--txt-3);
  letter-spacing: 0.02em;
}
.stat-v {
  font-size: 26px;
  line-height: 1.15;
  font-weight: 600;
  color: var(--txt);
  font-variant-numeric: tabular-nums;
}
.stat-sub {
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- 面板 ---------- */
.ph-main {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-width: 0;
}
.panel-head .panel-note {
  line-height: 1.5;
}

.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 36px 20px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
}
.empty-block--sm {
  border: none;
  border-radius: 0;
  background: transparent;
  padding: 28px 16px;
}
.empty-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: var(--bg-card-2);
  color: var(--txt-2);
  margin-bottom: 2px;
}
.empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--txt);
}
.empty-desc {
  margin: 0;
  max-width: 460px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-3);
}
.empty-block .btn {
  margin-top: 8px;
}

/* ---------- 成员卡片 ---------- */
.agent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 14px;
}
.agent-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  min-width: 0;
}
.ac-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.ac-id {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ac-name-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.ac-name {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--txt);
  line-height: 1.3;
}
.ac-role {
  font-size: 12px;
  color: var(--brand);
  line-height: 1.4;
}
.ac-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--r-sm);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.scope-badge.is-on {
  color: var(--st-done-fg);
  background: var(--st-done-bg);
}
.scope-badge.is-mid {
  color: var(--st-review-fg);
  background: var(--st-review-bg);
}
.scope-badge.is-off {
  color: var(--st-todo-fg);
  background: var(--st-todo-bg);
}
.state-badge.is-set {
  color: var(--st-done-fg);
  background: var(--st-done-bg);
}
.state-badge.is-default {
  color: var(--st-draft-fg);
  background: var(--st-draft-bg);
}
.member-key-badge {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--brand);
  background: var(--brand-soft);
}

.ac-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.ac-k {
  font-size: 11px;
  color: var(--txt-3);
  letter-spacing: 0.03em;
}
.ac-resp {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.ac-resp.is-empty,
.ac-muted {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-3);
}
.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tag {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tag--cap {
  color: var(--txt);
  background: var(--bg-card);
  border: 1px solid var(--line-2);
}
.tag--tool {
  color: var(--st-review-fg);
  background: var(--st-review-bg);
  border: 1px solid transparent;
}

.ac-foot {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  margin-top: auto;
  border-top: 1px solid var(--line);
}
.ac-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 11.5px;
  color: var(--txt-3);
}
.ac-stat {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}
.ac-stat b {
  font-size: 13px;
  font-weight: 600;
  color: var(--txt-2);
  font-variant-numeric: tabular-nums;
}
.ac-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}
.btn--danger {
  color: var(--st-block-fg);
}
.btn--danger:hover {
  background: var(--st-block-bg);
}
.btn--danger-solid {
  background: var(--st-block-fg);
  border-color: var(--st-block-fg);
  color: var(--txt-inverse);
}
.btn--danger-solid:hover:not(:disabled) {
  filter: brightness(1.08);
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.perm-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 12px 0 0;
  font-size: 11.5px;
  color: var(--txt-3);
}

/* ---------- 委派记录 ---------- */
.deleg-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-card);
}
.d-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: var(--bg-sunken);
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  flex-wrap: wrap;
}
.d-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  font-size: 12px;
  color: var(--txt-3);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.d-tab:hover {
  color: var(--txt-2);
}
.d-tab.is-active {
  background: var(--bg-card-2);
  color: var(--txt);
  font-weight: 500;
}
.d-tab-n {
  font-style: normal;
  font-size: 11px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.d-tab.is-active .d-tab-n {
  color: var(--txt-2);
}

.dt-wrap {
  overflow-x: auto;
}
.dt {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.dt th {
  text-align: left;
  font-weight: 500;
  font-size: 11.5px;
  color: var(--txt-3);
  padding: 10px 14px;
  background: var(--bg-sunken);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
.dt td {
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
  color: var(--txt-2);
}
.dt tbody tr:last-child td {
  border-bottom: none;
}
.dt tbody tr:hover td {
  background: var(--bg-hover);
}
.dt-item {
  min-width: 150px;
  max-width: 240px;
}
.item-link {
  color: var(--txt);
  font-weight: 500;
  text-decoration: none;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.item-link:hover {
  color: var(--brand-hover);
  text-decoration: underline;
}
.dt-agent {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  color: var(--txt);
}
.dt-agent-name {
  font-size: 12.5px;
}
.dt-note {
  min-width: 180px;
  max-width: 300px;
}
.dt-note-main {
  color: var(--txt-2);
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: pre-line;
}
.dt-note-extra {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--txt-3);
  overflow-wrap: anywhere;
}
.dt-note-extra.is-return {
  color: var(--st-block-fg);
}
.dt-none {
  color: var(--txt-3);
}
.dt-who {
  display: flex;
  flex-direction: column;
  gap: 2px;
  white-space: nowrap;
  color: var(--txt-2);
}
.dt-time {
  font-size: 11.5px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dt-time-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  white-space: nowrap;
}
.dt-action-hint {
  font-size: 11px;
  color: var(--txt-3);
}
.dt-op-col {
  text-align: right;
  white-space: nowrap;
  width: 1%;
}
.dt th.dt-op-col {
  text-align: right;
}
.dt-link {
  font-size: 12px;
  color: var(--txt-3);
  text-decoration: none;
}
.dt-link:hover {
  color: var(--txt);
  text-decoration: underline;
}
.dt-ops {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

/* ---------- 弹窗 ---------- */
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 6vh 20px 24px;
  background: var(--overlay);
  overflow-y: auto;
}
.modal {
  width: 100%;
  max-width: 640px;
  background: var(--bg-card);
  border: 1px solid var(--line-2);
  border-radius: var(--r-2xl);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  animation: mo-in 160ms var(--ease);
}
.confirm-modal {
  max-width: 480px;
}
@keyframes mo-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.mo-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
}
.mo-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  color: var(--txt);
  line-height: 1.4;
}
.mo-sub {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}
.mo-x {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--txt-3);
  cursor: pointer;
}
.mo-x:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}
.mo-body {
  padding: 4px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}
.mo-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
}
.mo-left {
  margin-right: auto;
}
.form-error {
  margin: 0;
  padding: 8px 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--warn-fg);
  background: var(--warn-bg);
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md);
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.f-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.f-span {
  grid-column: 1 / -1;
}
.req {
  font-style: normal;
  color: var(--st-block-fg);
}
.f-field .field {
  width: 100%;
  box-sizing: border-box;
  font-size: 12.5px;
}
.f-field .field.is-invalid {
  border-color: var(--st-block-fg);
}
.f-area {
  resize: vertical;
  min-height: 76px;
  line-height: 1.65;
  padding-top: 8px;
  padding-bottom: 8px;
  font-family: inherit;
}
.f-hint {
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--txt-3);
}
.f-hint.is-warn {
  color: var(--warn-fg);
}
.member-key-field {
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}
.member-key-select {
  cursor: pointer;
}
.member-key-select:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.member-key-hint {
  overflow-wrap: anywhere;
}
.member-key-manage a {
  color: var(--brand);
  text-decoration: none;
  font-weight: 600;
}
.member-key-manage a:hover {
  text-decoration: underline;
}
.member-key-retry {
  margin-left: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}
.f-err {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--st-block-fg);
}
.f-foot {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.f-count {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.cap-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 22px;
}
.cap-count {
  font-size: 11px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.cap-count.is-over {
  color: var(--st-block-fg);
}

.tool-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.tool-opt {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  cursor: pointer;
  min-width: 0;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.tool-opt:hover {
  border-color: var(--line-2);
}
.tool-opt.is-on {
  border-color: var(--st-review-fg);
  background: var(--st-review-bg);
}
.tool-opt input {
  margin: 2px 0 0;
  flex: 0 0 auto;
  accent-color: var(--brand);
}
.tool-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.tool-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
  line-height: 1.4;
}
.tool-desc {
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-3);
  overflow-wrap: anywhere;
}

.scope-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.scope-opt {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 10px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  font-family: inherit;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.scope-opt:hover {
  border-color: var(--line-2);
}
.scope-opt.is-on {
  border-color: var(--brand);
  background: var(--brand-soft);
}
.scope-opt-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}
.scope-opt-desc {
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-3);
  overflow-wrap: anywhere;
}

.confirm-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--txt-2);
}
.confirm-text b {
  color: var(--txt);
  font-weight: 600;
}

/* ---------- 响应式 ---------- */
@media (max-width: 1100px) {
  .stat-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 720px) {
  .project-pick .kicker {
    display: none;
  }
  .pick {
    width: 160px;
  }
  .agent-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .tool-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .scope-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
