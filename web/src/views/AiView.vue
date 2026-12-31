<script setup>
/**
 * AI 任务提取（FR-AI）：Hesio 的付费能力页面。
 *
 * - 左侧：选择一条讨论 → 负责人「立即分析」→ AI 生成待审核建议；
 *   建议卡片支持负责人采纳（变成正式事项：可改标题/类型/负责人/截止/验收标准/描述）或驳回。
 * - 右侧：官方 AI 额度（按登录用户计，含专业版开通演示支付与额度流水）+ AI 设置
 *   （官方 AI / 自定义 OpenAI 兼容 API、自动提取开关与总结间隔、测试连接）。
 * - AI 只产出「待审核建议」，不经负责人采纳不会创建事项；定时提取按总结间隔扫描有新消息的讨论。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useToast } from '@/composables/useToast'
import { useProjectContext } from '@/composables/useProjectContext'
import { getProject, listProjects } from '@/api/projects'
import { listDiscussions } from '@/api/discussions'
import { listAiKeys } from '@/api/aiKeys'
import {
  approveProposal,
  extractDiscussion,
  getAiSettings,
  getAiWallet,
  listAiProposals,
  listAiRuns,
  rejectProposal,
  saveAiSettings,
  subscribeAiPro,
  testAiProvider,
} from '@/api/ai'

const route = useRoute()
const router = useRouter()
const { notifySuccess } = useToast()
const { selectProject } = useProjectContext()

const TABS = [
  { key: 'pending', label: '待审核' },
  { key: 'approved', label: '已采纳' },
  { key: 'rejected', label: '已驳回' },
  { key: 'runs', label: '运行记录' },
]
const TYPE_OPTIONS = [
  { value: 'task', label: '任务' },
  { value: 'issue', label: '问题' },
  { value: 'milestone', label: '里程碑' },
  { value: 'decision', label: '决策' },
]
const TYPE_LABEL = { task: '任务', issue: '问题', milestone: '里程碑', decision: '决策' }
const ROLE_LABEL = { owner: '负责人', member: '成员', viewer: '只读' }
const INTERVAL_FALLBACK = [15, 30, 60, 120, 360, 1440]

// ---------------- 格式化 ----------------
function asDate(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}
const pad2 = (n) => String(n).padStart(2, '0')
function fmtDateTime(value) {
  const d = asDate(value)
  if (!d) return value ? String(value) : ''
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}
function fmtDate(value) {
  const d = asDate(value)
  if (!d) return value ? String(value) : ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
function normalizeDateInput(value) {
  const s = typeof value === 'string' ? value.trim() : ''
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}
function intervalLabel(minutes) {
  const m = Number(minutes)
  if (!Number.isFinite(m) || m <= 0) return `每 ${minutes} 分钟`
  if (m < 60) return `每 ${m} 分钟`
  if (m === 1440) return '每 24 小时'
  if (m % 60 === 0) return `每 ${m / 60} 小时`
  return `每 ${m} 分钟`
}
function providerLabel(p) {
  if (p === 'personal') return '个人密钥'
  return p === 'custom' ? '自定义 API' : '官方 AI'
}
function runStatusLabel(status) {
  return { success: '成功', empty: '无新建议', failed: '失败' }[status] || status || '已结束'
}
function typeLabel(t) {
  return TYPE_LABEL[t] || '任务'
}
function runStatusClass(status) {
  return ['success', 'empty', 'failed'].includes(status) ? status : 'empty'
}

// ---------------- 路由参数 ----------------
function paramToTab(value) {
  const s = typeof value === 'string' ? value : ''
  if (s === 'approved' || s === 'rejected' || s === 'runs') return s
  return 'pending'
}
function tabToParam(value) {
  return value === 'pending' ? 'review' : value
}

// ---------------- 页面状态 ----------------
const loading = ref(true)
const pageError = ref('')
const projects = ref([])
const projectId = ref('')
const project = ref(null)
const discussions = ref([])
const proposals = ref([])
const counts = reactive({ pending: 0, approved: 0, rejected: 0 })
const runs = ref([])
const settings = ref(null)
const wallet = ref(null)
const walletError = ref('')
const tab = ref('pending')
const selectedDiscussionId = ref('')

const extracting = ref(false)
const extractError = ref('')
const lastRun = ref(null)

const isOwner = computed(() => project.value?.role === 'owner')
const archived = computed(() => project.value?.status === 'archived')
// 归档冻结分析、设置、测试和审核；钱包订阅是账户级能力，不受项目归档影响。
const canManage = computed(() => isOwner.value && !archived.value)
const members = computed(() => (Array.isArray(project.value?.members) ? project.value.members : []))

// ---------------- 设置表单 ----------------
const settingsForm = reactive({
  provider: 'official',
  personalKeyId: '',
  autoEnabled: false,
  intervalMinutes: 30,
  baseUrl: '',
  model: '',
  apiKey: '',
})
const savingSettings = ref(false)
const testing = ref(false)
const testResult = ref(null)
const aiKeys = ref([])
const aiKeysLoading = ref(false)
const aiKeysError = ref('')
const selectedPersonalKey = computed(() => aiKeys.value.find((k) => k.id === settingsForm.personalKeyId) || null)

function applySettingsToForm(st) {
  settingsForm.provider = st?.keySource === 'personal' || st?.personalKeyId
    ? 'personal'
    : (st?.provider === 'custom' ? 'custom' : 'official')
  settingsForm.personalKeyId = st?.keySource === 'personal' ? (st.personalKeyId || '') : ''
  settingsForm.autoEnabled = !!st?.autoEnabled
  settingsForm.intervalMinutes = Number(st?.intervalMinutes) || 30
  settingsForm.baseUrl = st?.baseUrl || ''
  settingsForm.model = st?.model || ''
  settingsForm.apiKey = ''
  testResult.value = null
}

const intervals = computed(() => {
  const base = Array.isArray(settings.value?.limits?.intervalOptions) && settings.value.limits.intervalOptions.length
    ? settings.value.limits.intervalOptions
    : INTERVAL_FALLBACK
  const list = base.map((m) => Number(m)).filter((m) => Number.isFinite(m) && m > 0)
  const current = Number(settingsForm.intervalMinutes)
  if (Number.isFinite(current) && current > 0 && !list.includes(current)) list.push(current)
  return [...new Set(list)].sort((a, b) => a - b).map((m) => ({ value: m, label: intervalLabel(m) }))
})

// ---------------- 额度 / 订阅 ----------------
const confirmSubscribe = ref(false)
const subscribing = ref(false)
const subscribeError = ref('')

// ---------------- 审核编辑器 ----------------
const review = reactive({
  openId: '',
  id: '',
  mode: '',
  title: '',
  type: 'task',
  ownerId: '',
  dueDate: '',
  acceptance: '',
  description: '',
  rejectReason: '',
  error: '',
})
const savingDecision = ref(false)

function closeEditor() {
  review.openId = ''
  review.id = ''
  review.mode = ''
  review.error = ''
}

function memberHas(userId) {
  return !!userId && members.value.some((m) => m?.user?.id === userId)
}

function openApprove(p) {
  review.openId = p.id
  review.id = p.id
  review.mode = 'approve'
  review.title = p.title || ''
  review.type = TYPE_LABEL[p.type] ? p.type : 'task'
  review.ownerId = memberHas(p.suggestedOwnerId) ? p.suggestedOwnerId : ''
  review.dueDate = normalizeDateInput(p.dueDate)
  review.acceptance = Array.isArray(p.acceptance) ? p.acceptance.join('\n') : ''
  review.description = p.description || ''
  review.rejectReason = ''
  review.error = ''
}
function toggleApprove(p) {
  if (review.openId === p.id && review.mode === 'approve') return closeEditor()
  openApprove(p)
}
function openReject(p) {
  review.openId = p.id
  review.id = p.id
  review.mode = 'reject'
  review.rejectReason = ''
  review.error = ''
}
function toggleReject(p) {
  if (review.openId === p.id && review.mode === 'reject') return closeEditor()
  openReject(p)
}

// ---------------- 提示 ----------------
const extractHint = computed(() => {
  const st = settings.value
  const provider = st?.keySource === 'personal'
    ? `你的个人密钥「${st.personalKeyName || '已绑定'}」`
    : (st?.provider === 'custom' ? '自定义 API' : '官方 AI')
  return `使用${provider}分析所选讨论的最近消息。提取出的任务、问题、里程碑或决策先生成待审核建议，由负责人确认后才创建正式事项。`
})

const providerBlocked = computed(() => {
  const st = settings.value
  if (!st) return ''
  if (st.keySource === 'personal') {
    if (!st.personalKeyId) return '尚未选择个人 API 密钥，请负责人在 AI 设置中选择并保存。'
    if (st.personalKeyAvailable === false) return '所选个人 API 密钥不可用或已删除，请重新选择或更新密钥。'
    return ''
  }
  if (st.provider === 'official') {
    if (st.official && st.official.configured === false) return '官方 AI 尚未配置，请联系管理员或改用个人密钥／自定义 API。'
    if (wallet.value && Number(wallet.value.credits) <= 0) {
      return wallet.value.plan === 'pro'
        ? '官方额度已用完，下期续期后恢复，或改用个人密钥／自定义 API。'
        : '官方额度已用完，可开通专业版或改用个人密钥／自定义 API。'
    }
  }
  return ''
})

const planLabel = computed(() => wallet.value?.planName || (wallet.value?.plan === 'pro' ? '专业版' : '免费体验'))

// ---------------- 数据加载 ----------------
let loadSeq = 0

async function loadWallet() {
  try {
    wallet.value = await getAiWallet({ silent: true, loading: false })
    walletError.value = ''
  } catch (e) {
    walletError.value = e?.message || '读取官方额度失败'
  }
}

async function loadPersonalKeys() {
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

function applyProposals(data) {
  proposals.value = Array.isArray(data?.items) ? data.items : []
  const c = data?.counts || {}
  counts.pending = Number.isFinite(c.pending) ? c.pending : (data?.pendingCount ?? 0)
  counts.approved = Number.isFinite(c.approved) ? c.approved : 0
  counts.rejected = Number.isFinite(c.rejected) ? c.rejected : 0
}

function ensureSelectedDiscussion() {
  const list = discussions.value
  const preferredId = selectedDiscussionId.value
  const fromQuery = typeof route.query.discussion === 'string' ? route.query.discussion : ''
  const found = list.find((d) => d.id === preferredId) || list.find((d) => d.id === fromQuery)
  if (found) {
    selectedDiscussionId.value = found.id
    return
  }
  const withMessages = list.find((d) => Number(d.messageCount) > 0)
  selectedDiscussionId.value = (withMessages || list[0])?.id || ''
}

function resetForProject() {
  project.value = null
  discussions.value = []
  proposals.value = []
  runs.value = []
  counts.pending = 0
  counts.approved = 0
  counts.rejected = 0
  settings.value = null
  selectedDiscussionId.value = ''
  closeEditor()
  confirmSubscribe.value = false
  subscribeError.value = ''
  extractError.value = ''
  lastRun.value = null
  testResult.value = null
  aiKeysError.value = ''
}

async function loadProject() {
  const pid = projectId.value
  if (!pid) return
  const seq = ++loadSeq
  loading.value = true
  pageError.value = ''
  try {
    const [detail, st, prop, run, ds] = await Promise.all([
      getProject(pid, { silent: true, loading: false }),
      getAiSettings(pid, { silent: true, loading: false }),
      listAiProposals(pid, {}, { silent: true, loading: false }),
      listAiRuns(pid, { limit: 30 }, { silent: true, loading: false }),
      listDiscussions({ project: pid, pageSize: 100 }, { silent: true, loading: false }),
    ])
    if (seq !== loadSeq) return
    project.value = detail
    settings.value = st
    applySettingsToForm(st)
    applyProposals(prop)
    runs.value = Array.isArray(run?.items) ? run.items : []
    discussions.value = Array.isArray(ds?.items) ? ds.items : []
    ensureSelectedDiscussion()
    if (detail?.role === 'owner') loadPersonalKeys()
  } catch (e) {
    if (seq !== loadSeq) return
    pageError.value = e?.message || '加载 AI 提取数据失败'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/** 静默刷新建议 / 运行记录 / 设置摘要 / 额度，不动正在编辑的设置表单。 */
async function refreshAll() {
  const pid = projectId.value
  if (!pid) return
  try {
    const [prop, run, st] = await Promise.all([
      listAiProposals(pid, {}, { silent: true, loading: false }),
      listAiRuns(pid, { limit: 30 }, { silent: true, loading: false }),
      getAiSettings(pid, { silent: true, loading: false }),
    ])
    if (pid !== projectId.value) return
    applyProposals(prop)
    runs.value = Array.isArray(run?.items) ? run.items : []
    settings.value = st
  } catch {
    // 静默刷新失败不打断当前操作，页面保留上一份数据
  }
  await loadWallet()
}

// ---------------- 同步 URL ----------------
function syncQuery() {
  const query = { ...route.query }
  if (projectId.value) query.project = projectId.value
  else delete query.project
  query.tab = tabToParam(tab.value)
  router.replace({ query })
}

watch(projectId, (id, old) => {
  if (!id || id === old) return
  selectProject(id)
  resetForProject()
  syncQuery()
  loadProject()
})
watch(tab, () => { syncQuery() })
watch(() => route.query, (q) => {
  const nextTab = paramToTab(q.tab)
  if (nextTab !== tab.value) tab.value = nextTab
  if (typeof q.project === 'string' && q.project) {
    const match = projects.value.find((p) => p.id === q.project || p.key === q.project)
    if (match && match.id !== projectId.value) projectId.value = match.id
  }
  if (typeof q.discussion === 'string' && q.discussion && discussions.value.some((d) => d.id === q.discussion)) {
    selectedDiscussionId.value = q.discussion
  }
})

// ---------------- 提取 ----------------
async function runExtraction() {
  if (!isOwner.value || extracting.value || !selectedDiscussionId.value) return
  extracting.value = true
  extractError.value = ''
  lastRun.value = null
  try {
    const res = await extractDiscussion(projectId.value, selectedDiscussionId.value, { silent: true, loading: false })
    lastRun.value = res?.run || null
    const n = Array.isArray(res?.proposals) ? res.proposals.length : 0
    if (n > 0) {
      notifySuccess(`AI 已生成 ${n} 条待审核建议，并已通知负责人`)
      tab.value = 'pending'
    } else {
      notifySuccess('分析完成，这次没有新的建议')
    }
    await refreshAll()
  } catch (e) {
    extractError.value = e?.message || 'AI 分析失败，请稍后重试'
    await refreshAll()
  } finally {
    extracting.value = false
  }
}

// ---------------- 审核 ----------------
async function submitApprove() {
  if (savingDecision.value) return
  const title = review.title.trim()
  if (!title) {
    review.error = '事项标题不能为空'
    return
  }
  if (!review.ownerId) {
    review.error = '请选择负责人'
    return
  }
  savingDecision.value = true
  review.error = ''
  try {
    const payload = {
      title,
      type: review.type,
      ownerId: review.ownerId,
      description: review.description.trim(),
      dueDate: review.dueDate || null,
      acceptance: review.acceptance.split('\n').map((s) => s.trim()).filter(Boolean),
    }
    const res = await approveProposal(review.id, payload, { silent: true, loading: false })
    const code = res?.item?.code || ''
    const itemTitle = res?.item?.title || title
    closeEditor()
    notifySuccess(code ? `已创建事项 ${code}：${itemTitle}` : `已创建事项：${itemTitle}`)
    await refreshAll()
  } catch (e) {
    review.error = e?.message || '创建事项失败'
  } finally {
    savingDecision.value = false
  }
}

async function submitReject() {
  if (savingDecision.value) return
  savingDecision.value = true
  review.error = ''
  try {
    const reason = review.rejectReason.trim()
    const payload = reason ? { reason } : {}
    await rejectProposal(review.id, payload, { silent: true, loading: false })
    closeEditor()
    notifySuccess('已驳回这条建议')
    await refreshAll()
  } catch (e) {
    review.error = e?.message || '驳回失败'
  } finally {
    savingDecision.value = false
  }
}

// ---------------- 设置 ----------------
async function saveSettings() {
  if (!isOwner.value || savingSettings.value) return
  testResult.value = null
  const provider = settingsForm.provider
  const payload = {
    provider,
    autoEnabled: !!settingsForm.autoEnabled,
    intervalMinutes: Number(settingsForm.intervalMinutes),
  }
  if (provider === 'custom') {
    payload.baseUrl = settingsForm.baseUrl.trim()
    payload.model = settingsForm.model.trim()
    const key = settingsForm.apiKey.trim()
    if (!payload.baseUrl || !payload.model) {
      testResult.value = { ok: false, text: '请填写自定义 API 的 Base URL 与模型名称' }
      return
    }
    if (key) payload.apiKey = key
    else if (!settings.value?.hasApiKey) {
      testResult.value = { ok: false, text: '请填写自定义 API 的 API Key' }
      return
    }
  } else if (provider === 'personal') {
    if (!settingsForm.personalKeyId) {
      testResult.value = { ok: false, text: '请选择一把已保存的个人 API 密钥' }
      return
    }
    payload.personalKeyId = settingsForm.personalKeyId
  }
  savingSettings.value = true
  try {
    const res = await saveAiSettings(projectId.value, payload, { silent: true, loading: false })
    if (res && typeof res === 'object') {
      settings.value = res
      applySettingsToForm(res)
    }
    notifySuccess('AI 设置已保存')
  } catch (e) {
    testResult.value = { ok: false, text: e?.message || '保存失败' }
  } finally {
    savingSettings.value = false
  }
}

async function testConnection() {
  if (!isOwner.value || testing.value) return
  testing.value = true
  testResult.value = null
  try {
    const body = { provider: settingsForm.provider }
    if (settingsForm.provider === 'custom') {
      body.baseUrl = settingsForm.baseUrl.trim()
      body.model = settingsForm.model.trim()
      const key = settingsForm.apiKey.trim()
      if (key) body.apiKey = key
    } else if (settingsForm.provider === 'personal') {
      if (!settingsForm.personalKeyId) {
        testResult.value = { ok: false, text: '请选择一把已保存的个人 API 密钥' }
        return
      }
      body.personalKeyId = settingsForm.personalKeyId
    }
    const res = await testAiProvider(projectId.value, body, { silent: true, loading: false })
    testResult.value = { ok: true, text: `连接成功 · ${res?.model || ''} · ${res?.latencyMs ?? 0} ms` }
  } catch (e) {
    testResult.value = { ok: false, text: e?.message || '连接测试失败' }
  } finally {
    testing.value = false
  }
}

// ---------------- 订阅 ----------------
function openSubscribe() {
  subscribeError.value = ''
  confirmSubscribe.value = true
}
async function subscribe() {
  if (subscribing.value) return
  subscribing.value = true
  subscribeError.value = ''
  try {
    const w = await subscribeAiPro('pro', { silent: true, loading: false })
    if (w && typeof w === 'object') wallet.value = w
    confirmSubscribe.value = false
    notifySuccess('已开通专业版（演示环境模拟支付）')
  } catch (e) {
    subscribeError.value = e?.message || '开通失败，请稍后重试'
  } finally {
    subscribing.value = false
  }
}

// ---------------- 列表派生 ----------------
const visibleProposals = computed(() => {
  if (tab.value === 'runs') return []
  return proposals.value.filter((p) => p.status === tab.value)
})
function tabCount(key) {
  if (key === 'pending') return counts.pending
  if (key === 'approved') return counts.approved
  if (key === 'rejected') return counts.rejected
  return runs.value.length
}
const emptyHint = computed(() => {
  if (tab.value === 'pending') return isOwner.value ? '还没有待审核建议。选择一条讨论，点击「立即分析」。' : '还没有待审核建议。'
  if (tab.value === 'approved') return '还没有采纳过建议。'
  if (tab.value === 'rejected') return '还没有驳回记录。'
  return '还没有分析记录。'
})

// ---------------- 启动 ----------------
onMounted(async () => {
  tab.value = paramToTab(route.query.tab)
  loadWallet()
  try {
    const list = await listProjects({}, { silent: true, loading: false })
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
  else loadProject()
})
</script>

<template>
  <div class="page page--scroll ai-page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <p class="kicker">AI 辅助</p>
        <h1 class="page-title">AI 任务提取</h1>
        <p class="page-sub">AI 分析讨论并生成待审核建议，只有负责人采纳后才会创建正式事项。</p>
      </div>
      <div v-if="projects.length" class="page-actions">
        <label class="project-pick">
          <span class="kicker">项目</span>
          <select v-model="projectId" class="field pick" aria-label="选择项目">
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
      </div>
    </div>

    <div v-if="pageError" class="note note--warn">{{ pageError }}</div>

    <div v-if="loading && !project && !pageError" class="empty">正在加载…</div>
    <div v-else-if="!loading && !project && !pageError" class="empty">
      还没有可访问的项目。项目负责人创建项目后，就可以在这里配置 AI 提取。
    </div>

    <div v-else-if="project" class="ai-grid">
      <!-- 左列：分析 + 审核队列 -->
      <div class="ai-col">
        <section class="panel extract">
          <header class="panel-head">
            <h3 class="panel-title">选择讨论</h3>
            <span class="panel-note">分析只生成待审核建议，不会直接创建事项</span>
          </header>
          <div class="panel-body extract-body">
            <div class="extract-row">
              <select
                v-model="selectedDiscussionId"
                class="field extract-pick"
                aria-label="选择要分析的讨论"
                :disabled="!discussions.length || extracting || !canManage"
              >
                <option v-if="!discussions.length" value="">这个项目还没有讨论</option>
                <option v-for="d in discussions" :key="d.id" :value="d.id">
                  {{ d.title }}（{{ d.messageCount ?? 0 }} 条消息）
                </option>
              </select>
              <button
                v-if="canManage"
                class="btn btn--primary extract-btn"
                :disabled="!selectedDiscussionId || extracting || !!providerBlocked"
                @click="runExtraction"
              >
                <Icon name="sparkle" :size="14" />
                {{ extracting ? 'AI 分析中…' : '立即分析' }}
              </button>
            </div>
              <p v-if="!canManage" class="extract-hint">{{ archived ? '项目已归档，AI 分析与设置已冻结；仍可查看历史建议、运行记录与配置。' : '仅项目负责人可以发起 AI 分析与审核建议；你可以在下方查看建议内容和处理结果。' }}</p>
            <p v-else-if="providerBlocked" class="extract-hint is-warn">{{ providerBlocked }}</p>
            <p v-else class="extract-hint">{{ extractHint }}</p>
            <div v-if="!discussions.length" class="extract-hint">
              这个项目还没有讨论，先到
              <router-link class="text-link" :to="{ path: '/discussions', query: { project: projectId } }">讨论</router-link>
              页发起一条，再回来让 AI 提取。
            </div>
            <p v-if="extractError" class="extract-error">{{ extractError }}</p>
            <div v-if="lastRun" class="extract-result">
              <span class="er-main">
                <Icon name="check" :size="13" />
                {{ lastRun.status === 'empty' ? '分析完成，未发现新建议' : '分析完成' }}
              </span>
              <span>处理 {{ lastRun.messageCount ?? 0 }} 条消息</span>
              <span>生成 <b>{{ lastRun.proposalCount ?? 0 }}</b> 条建议</span>
              <span>{{ lastRun.model || providerLabel(lastRun.provider) }}</span>
              <span>{{ lastRun.latencyMs ?? 0 }} ms</span>
              <span>消耗 {{ lastRun.creditCost ?? 0 }} 次额度</span>
            </div>
          </div>
        </section>

        <section class="panel queue">
          <div class="queue-head">
            <div class="tabs queue-tabs" role="tablist">
              <button
                v-for="t in TABS"
                :key="t.key"
                class="tab"
                :class="{ 'is-active': tab === t.key }"
                role="tab"
                :aria-selected="tab === t.key"
                @click="tab = t.key"
              >
                {{ t.label }}<em class="tab-n">{{ tabCount(t.key) }}</em>
              </button>
            </div>
            <button class="btn btn--ghost btn--sm queue-refresh" title="刷新建议、运行记录与设置" @click="refreshAll()">
              <Icon name="refresh" :size="13" />刷新
            </button>
          </div>

          <div class="queue-body">
            <!-- 运行记录 -->
            <template v-if="tab === 'runs'">
              <div v-if="!runs.length" class="empty">{{ emptyHint }}负责人发起一次分析后，这里会记录触发方式、模型、耗时与额度消耗。</div>
              <div v-for="r in runs" :key="r.id" class="run">
                <span class="run-dot" :class="'is-' + runStatusClass(r.status)"></span>
                <div class="run-main">
                  <div class="run-title">
                    <span class="run-disc">《{{ r.discussionTitle || '讨论' }}》</span>
                    <span class="run-tag">{{ r.trigger === 'schedule' ? '定时自动' : '手动发起' }}</span>
                  </div>
                  <div class="run-meta">
                    <span>{{ fmtDateTime(r.createdAt) }}</span>
                    <span>{{ r.model || providerLabel(r.provider) }}</span>
                    <span>生成 {{ r.proposalCount ?? 0 }} 条</span>
                    <span>消耗 {{ r.creditCost ?? 0 }} 次</span>
                    <span>{{ r.latencyMs ?? 0 }} ms</span>
                    <span>{{ r.messageCount ?? 0 }} 条消息</span>
                    <span v-if="r.createdByName">{{ r.createdByName }}</span>
                  </div>
                  <div v-if="r.error" class="run-error">{{ r.error }}</div>
                </div>
                <span class="run-status" :class="'is-' + runStatusClass(r.status)">{{ runStatusLabel(r.status) }}</span>
              </div>
            </template>

            <!-- 建议列表 -->
            <template v-else>
              <div v-if="!visibleProposals.length" class="empty">
                {{ emptyHint }}
          <span v-if="tab === 'pending' && canManage && discussions.length">AI 提取的内容都只是建议，采纳前不会进入看板。</span>
              </div>

              <article v-for="p in visibleProposals" :key="p.id" class="prop">
                <div class="prop-top">
                  <span class="type-chip" :class="'is-' + (TYPE_LABEL[p.type] ? p.type : 'task')">{{ typeLabel(p.type) }}</span>
                  <span v-if="p.confidence != null" class="prop-conf">置信度 {{ p.confidence }}%</span>
                  <span class="prop-origin">来自讨论《{{ p.discussionTitle || '未命名讨论' }}》</span>
                  <span class="prop-time">{{ fmtDateTime(p.createdAt) }}</span>
                </div>

                <h4 class="prop-title">{{ p.title }}</h4>
                <p v-if="p.description" class="prop-desc">{{ p.description }}</p>

                <div v-if="Array.isArray(p.acceptance) && p.acceptance.length" class="prop-acc">
                  <div class="prop-acc-k">验收标准</div>
                  <ul class="prop-acc-list">
                    <li v-for="(a, i) in p.acceptance" :key="i">{{ a }}</li>
                  </ul>
                </div>

                <p v-if="p.rationale" class="prop-why"><span class="prop-why-k">AI 依据</span>{{ p.rationale }}</p>

                <div class="prop-foot">
                  <div class="prop-suggest">
                    <span class="ps-k">建议负责人</span>
                    <span v-if="p.suggestedOwner" class="ps-v">
                      <PersonAvatar :name="p.suggestedOwner.name || p.suggestedOwner.shortName" :size="18" />
                      {{ p.suggestedOwner.name || p.suggestedOwner.shortName }}
                    </span>
                    <span v-else class="ps-v ps-v--none">{{ p.suggestedOwnerName || '未指定' }}</span>
                    <span class="ps-sep"></span>
                    <span class="ps-k">建议截止</span>
                    <span class="ps-v" :class="{ 'ps-v--none': !p.dueDate }">{{ p.dueDate || '未指定' }}</span>
                  </div>
                <div v-if="p.status === 'pending' && canManage" class="prop-actions">
                    <button class="btn btn--sm" @click="toggleReject(p)">
                      {{ review.openId === p.id && review.mode === 'reject' ? '收起' : '驳回' }}
                    </button>
                    <button class="btn btn--sm btn--primary" @click="toggleApprove(p)">
                      {{ review.openId === p.id && review.mode === 'approve' ? '收起' : '采纳并创建事项' }}
                    </button>
                  </div>
                  <div v-else-if="p.status === 'pending'" class="prop-wait">等待项目负责人审核</div>
                </div>

                <!-- 已采纳 -->
                <div v-if="p.status === 'approved'" class="prop-decision is-ok">
                  <Icon name="check" :size="13" />
                  <span>已采纳并创建事项</span>
                  <router-link v-if="p.createdItemId" class="pd-link" :to="'/item/' + p.createdItemId">
                    {{ p.createdItemCode || '查看事项' }}
                  </router-link>
                  <span v-if="p.createdItemTitle" class="pd-item-title">{{ p.createdItemTitle }}</span>
                  <span class="pd-meta">{{ p.decidedByName || '负责人' }} · {{ fmtDateTime(p.decidedAt) }}</span>
                </div>

                <!-- 已驳回 -->
                <div v-if="p.status === 'rejected'" class="prop-decision is-no">
                  <span>已驳回</span>
                  <span class="pd-meta">{{ p.decidedByName || '负责人' }} · {{ fmtDateTime(p.decidedAt) }}</span>
                  <p v-if="p.decisionNote" class="pd-note">原因：{{ p.decisionNote }}</p>
                </div>

                <!-- 采纳编辑器 -->
                <div v-if="review.openId === p.id && review.mode === 'approve'" class="prop-editor">
                  <div class="pe-head">确认后按下面的内容创建一条正式事项；提交前都可以修改。</div>
                  <div class="pe-grid">
                    <label class="pe-field pe-span">
                      <span class="label">事项标题</span>
                      <input v-model="review.title" class="field" maxlength="120" placeholder="事项标题" />
                    </label>
                    <label class="pe-field">
                      <span class="label">类型</span>
                      <select v-model="review.type" class="field">
                        <option v-for="o in TYPE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
                      </select>
                    </label>
                    <label class="pe-field">
                      <span class="label">负责人</span>
                      <select v-model="review.ownerId" class="field">
                        <option value="" disabled>选择负责人</option>
                        <option v-for="m in members" :key="m.user.id" :value="m.user.id">
                          {{ m.user.name }}{{ m.role === 'owner' ? '（负责人）' : m.role === 'viewer' ? '（只读）' : '' }}
                        </option>
                      </select>
                    </label>
                    <label class="pe-field">
                      <span class="label">截止日期（可选）</span>
                      <input v-model="review.dueDate" type="date" class="field" />
                    </label>
                    <label class="pe-field pe-span">
                      <span class="label">验收标准（每行一条，可留空）</span>
                      <textarea v-model="review.acceptance" class="field pe-area" rows="3" placeholder="例如：给出对比报告与复盘结论"></textarea>
                    </label>
                    <label class="pe-field pe-span">
                      <span class="label">事项描述</span>
                      <textarea v-model="review.description" class="field pe-area" rows="3" placeholder="补充背景、范围与交付说明"></textarea>
                    </label>
                  </div>
                  <div class="pe-foot">
                    <p v-if="review.error" class="pe-error">{{ review.error }}</p>
                    <div class="pe-actions">
                      <button class="btn btn--sm" :disabled="savingDecision" @click="closeEditor">取消</button>
                      <button class="btn btn--sm btn--primary" :disabled="savingDecision" @click="submitApprove">
                        {{ savingDecision ? '正在创建…' : '确认创建事项' }}
                      </button>
                    </div>
                  </div>
                </div>

                <!-- 驳回编辑器 -->
                <div v-if="review.openId === p.id && review.mode === 'reject'" class="prop-editor">
                  <div class="pe-head">驳回后不会创建事项，这条建议会进入「已驳回」，AI 之后也不会重复提出同样的建议。</div>
                  <label class="pe-field">
                    <span class="label">驳回原因（可选，会记录给团队）</span>
                    <textarea
                      v-model="review.rejectReason"
                      class="field pe-area"
                      rows="2"
                      maxlength="280"
                      placeholder="例如：目前不需要，或已有其他安排"
                    ></textarea>
                  </label>
                  <div class="pe-foot">
                    <p v-if="review.error" class="pe-error">{{ review.error }}</p>
                    <div class="pe-actions">
                      <button class="btn btn--sm" :disabled="savingDecision" @click="closeEditor">取消</button>
                      <button class="btn btn--sm btn--primary" :disabled="savingDecision" @click="submitReject">
                        {{ savingDecision ? '正在提交…' : '确认驳回' }}
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            </template>
          </div>
        </section>
      </div>

      <!-- 右列：额度 + 设置 -->
      <aside class="ai-col ai-side">
        <section class="panel wallet">
          <header class="panel-head">
            <div class="wh">
              <span class="wh-icon"><Icon name="sparkle" :size="15" /></span>
              <h3 class="panel-title">官方 AI 额度</h3>
            </div>
            <span class="pill" :class="wallet?.plan === 'pro' ? 'pill--approved' : 'pill--draft'">{{ planLabel }}</span>
          </header>
          <div class="panel-body wallet-body">
            <p v-if="walletError" class="set-result is-fail">{{ walletError }}</p>
            <p v-else-if="!wallet" class="set-last">正在读取额度…</p>
            <template v-else>
              <div class="credit-row">
                <span class="credit-num">{{ wallet.credits }}</span>
                <span class="credit-unit">次可用</span>
                <span class="credit-total">每期 {{ wallet.monthlyCredits }} 次</span>
              </div>
              <p class="wallet-sub">
                使用官方 AI 时，每分析一次讨论消耗 1 次官方额度，由项目负责人账户扣除；切换个人密钥或自定义 API 不消耗官方额度。
              </p>

              <template v-if="wallet.plan !== 'pro'">
                <button class="btn btn--primary wallet-cta" @click="openSubscribe">开通专业版 · ¥{{ wallet.price }}/月</button>
                <p class="wallet-note">
                  新用户赠送 {{ wallet.freeCredits }} 次一次性额度；专业版每月 {{ wallet.proCredits }} 次官方 AI 分析与自动提取。
                </p>
              </template>
              <p v-else class="wallet-sub">
                专业版有效期内自动续期<template v-if="wallet.periodEnd">（至 {{ fmtDate(wallet.periodEnd) }}）</template>；演示环境为模拟支付。
              </p>

              <div v-if="confirmSubscribe" class="confirm-box">
                <p class="confirm-title">确认开通专业版？</p>
                <p class="confirm-text">
                  ¥{{ wallet.price }}/月，每月 {{ wallet.proCredits }} 次官方 AI 分析与自动提取额度。当前是演示环境的模拟支付，不会产生真实扣款。
                </p>
                <p v-if="subscribeError" class="pe-error">{{ subscribeError }}</p>
                <div class="confirm-actions">
                  <button class="btn btn--sm" :disabled="subscribing" @click="confirmSubscribe = false">取消</button>
                  <button class="btn btn--sm btn--primary" :disabled="subscribing" @click="subscribe">
                    {{ subscribing ? '正在开通…' : '确认开通（演示）' }}
                  </button>
                </div>
              </div>

              <div v-if="Array.isArray(wallet.ledger) && wallet.ledger.length" class="ledger">
                <div class="ledger-head">额度流水</div>
                <div v-for="e in wallet.ledger.slice(0, 6)" :key="e.id" class="ledger-row">
                  <span class="ledger-delta" :class="e.delta > 0 ? 'is-plus' : 'is-minus'">{{ e.delta > 0 ? '+' + e.delta : e.delta }}</span>
                  <div class="ledger-main">
                    <div class="ledger-reason">
                      {{ e.reasonLabel || e.reason }}<span v-if="e.balanceAfter != null" class="ledger-bal"> · 余 {{ e.balanceAfter }}</span>
                    </div>
                    <div v-if="e.note" class="ledger-note" :title="e.note">{{ e.note }}</div>
                  </div>
                  <span class="ledger-time">{{ fmtDateTime(e.createdAt) }}</span>
                </div>
              </div>
              <p v-else class="wallet-empty">还没有额度流水。发起一次官方 AI 分析后会出现在这里。</p>
            </template>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">AI 设置</h3>
            <span class="panel-note">{{ canManage ? '仅项目负责人可修改' : (archived ? '项目已归档 · 设置只读' : '只读视图') }}</span>
          </header>
          <div class="panel-body set-body">
            <p v-if="!canManage" class="note note--info">{{ archived ? '项目已归档：AI 设置、连接测试和手动/自动分析均已冻结；解除归档后恢复。' : '只有项目负责人可以修改 AI 设置、测试连接和发起分析。' }}</p>

            <template v-if="settings">
              <div class="set-block">
                <span class="label">分析服务</span>
                <div class="segment set-seg">
                  <button
                    type="button"
                    :class="{ 'is-active': settingsForm.provider === 'official' }"
              :disabled="!canManage"
                    @click="settingsForm.provider = 'official'"
                  >官方 AI</button>
                  <button
                    type="button"
                    :class="{ 'is-active': settingsForm.provider === 'custom' }"
              :disabled="!canManage"
                    @click="settingsForm.provider = 'custom'"
                  >自定义 API</button>
                  <button
                    type="button"
                    :class="{ 'is-active': settingsForm.provider === 'personal' }"
                    :disabled="!canManage"
                    @click="settingsForm.provider = 'personal'"
                  >个人密钥</button>
                </div>
              </div>

              <div v-if="settingsForm.provider === 'official'" class="official-box">
                <div class="kv"><span class="kv-k">模型</span><span class="kv-v">{{ settings.official?.model || 'deepseek-chat' }}</span></div>
                <div class="kv"><span class="kv-k">接口</span><span class="kv-v mono">{{ settings.official?.baseUrl || 'https://api.deepseek.com/v1' }}</span></div>
                <div class="kv">
                  <span class="kv-k">平台密钥</span>
                  <span class="kv-v" :class="{ 'is-warn': settings.official && settings.official.configured === false }">
                    {{ settings.official && settings.official.configured === false ? '未配置' : '已配置' }}
                  </span>
                </div>
                <p v-if="settings.official && settings.official.configured === false" class="set-hint">
                  服务端未设置 HESIO_AI_OFFICIAL_API_KEY，官方 AI 暂不可用，请改用个人密钥、自定义 API 或联系管理员。
                </p>
              </div>

              <template v-else-if="settingsForm.provider === 'custom'">
                <div class="set-field">
                  <label class="label" for="ai-base">Base URL</label>
                  <input
                    id="ai-base"
                    v-model="settingsForm.baseUrl"
                    class="field"
                    type="url"
                    inputmode="url"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="https://api.example.com/v1"
                :disabled="!canManage"
                  />
                </div>
                <div class="set-field">
                  <label class="label" for="ai-model">模型</label>
                  <input
                    id="ai-model"
                    v-model="settingsForm.model"
                    class="field"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="例如 deepseek-chat"
                :disabled="!canManage"
                  />
                </div>
                <div class="set-field">
                  <label class="label" for="ai-key">API Key</label>
                  <input
                    id="ai-key"
                    v-model="settingsForm.apiKey"
                    class="field"
                    type="password"
                    autocomplete="new-password"
                    spellcheck="false"
                    :placeholder="settings.hasApiKey ? `已保存（${settings.apiKeyMasked || '****'}），留空保持不变` : 'sk-…'"
              :disabled="!canManage"
                  />
                  <p class="set-hint">
                    {{ settings.hasApiKey ? '密钥加密存储、保存后不回显；要更换请直接输入新的 Key。' : '密钥加密存储、保存后不回显。支持 OpenAI 兼容的 /chat/completions 接口。' }}
                  </p>
                </div>
              </template>

              <div v-else class="official-box personal-box">
                <div class="set-field">
                  <label class="label" for="ai-personal-key">个人 API 密钥</label>
                  <div class="personal-key-row">
                    <select
                      id="ai-personal-key"
                      v-model="settingsForm.personalKeyId"
                      class="field"
                      :disabled="!canManage || aiKeysLoading"
                    >
                      <option value="">{{ aiKeysLoading ? '正在读取密钥…' : '请选择已保存的个人密钥' }}</option>
                      <option
                        v-if="settingsForm.personalKeyId && !aiKeys.some((k) => k.id === settingsForm.personalKeyId)"
                        :value="settingsForm.personalKeyId"
                      >
                        {{ settings.personalKeyName || '当前已绑定的密钥' }}{{ settings.personalKeyAvailable === false ? '（不可用）' : '' }}
                      </option>
                      <option v-for="k in aiKeys" :key="k.id" :value="k.id">
                        {{ k.name }} · {{ k.model }}
                      </option>
                    </select>
                    <router-link
                      :to="{ path: '/settings', query: { section: 'ai-keys' } }"
                      target="_blank"
                      rel="noopener"
                      class="btn btn--sm personal-manage-link"
                    >管理密钥</router-link>
                  </div>
                  <p v-if="aiKeysError" class="set-hint personal-key-error">
                    {{ aiKeysError }}
                    <button type="button" class="personal-key-retry" @click="loadPersonalKeys">重试</button>
                  </p>
                  <p v-else-if="canManage && !aiKeysLoading && !aiKeys.length" class="set-hint">
                    你还没有个人 API 密钥，<router-link :to="{ path: '/settings', query: { section: 'ai-keys' } }" target="_blank" rel="noopener">前往「设置 → 个人 AI 密钥」添加</router-link>。
                  </p>
                </div>

                <template v-if="settingsForm.personalKeyId">
                  <div class="kv"><span class="kv-k">密钥</span><span class="kv-v">{{ selectedPersonalKey?.name || settings.personalKeyName || '当前已绑定' }}</span></div>
                  <div class="kv"><span class="kv-k">模型</span><span class="kv-v">{{ selectedPersonalKey?.model || settings.model || '—' }}</span></div>
                  <div class="kv"><span class="kv-k">接口</span><span class="kv-v mono">{{ selectedPersonalKey?.baseUrl || settings.baseUrl || '—' }}</span></div>
                  <p v-if="selectedPersonalKey" class="set-hint">
                    密钥仅显示掩码 {{ selectedPersonalKey.apiKeyMasked }}；使用它分析不消耗官方额度，计费由该密钥所属服务商结算。
                  </p>
                  <p v-else-if="canManage && !aiKeysLoading && !aiKeysError && aiKeys.length" class="set-hint personal-key-error">
                    原绑定的密钥已不在你的密钥库中，请重新选择并保存。
                  </p>
                </template>
                <p v-else-if="!canManage || (!aiKeysLoading && aiKeys.length)" class="set-hint">
                  选择一个属于你的 API 密钥后，项目将使用该密钥的服务、模型与额度；不再共享项目级自定义 API 配置。
                </p>
                <p v-if="canManage" class="set-hint">
                  每位成员可添加多把密钥，分别用于不同成员或项目；切换密钥后请点击下方「保存设置」。
                </p>
              </div>

              <div class="set-sep"></div>

              <label class="switch-row">
                <input v-model="settingsForm.autoEnabled" type="checkbox" :disabled="!canManage" />
                <span class="switch-ui" aria-hidden="true"></span>
                <span class="switch-text">
                  自动提取新讨论
                  <em>每隔总结间隔扫描有新消息的讨论，由 AI 自动生成待审核建议并通知负责人。</em>
                </span>
              </label>

              <div class="set-field">
                <label class="label" for="ai-interval">总结间隔</label>
                <select id="ai-interval" v-model.number="settingsForm.intervalMinutes" class="field" :disabled="!canManage">
                  <option v-for="o in intervals" :key="o.value" :value="o.value">{{ o.label }}</option>
                </select>
              </div>

              <div class="set-actions">
                <button class="btn btn--sm" :disabled="!canManage || testing" @click="testConnection">
                  {{ testing ? '测试中…' : '测试连接' }}
                </button>
                <button class="btn btn--sm btn--primary" :disabled="!canManage || savingSettings" @click="saveSettings">
                  {{ savingSettings ? '保存中…' : '保存设置' }}
                </button>
              </div>
              <p v-if="testResult" class="set-result" :class="testResult.ok ? 'is-ok' : 'is-fail'">{{ testResult.text }}</p>

              <p v-if="settings.lastRunAt" class="set-last">
                上次自动运行：{{ fmtDateTime(settings.lastRunAt) }}<template v-if="settings.lastRunStatus"> · {{ runStatusLabel(settings.lastRunStatus) }}</template>
              </p>
              <p v-if="settings.lastError" class="set-result is-fail">上次运行失败：{{ settings.lastError }}</p>
            </template>
            <p v-else class="set-last">正在读取 AI 设置…</p>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.ai-page {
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

.ai-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 20px;
  align-items: start;
}
.ai-col {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

/* ---------- 选择讨论 ---------- */
.extract-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.extract-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.extract-pick {
  flex: 1 1 auto;
  min-width: 0;
}
.extract-btn {
  flex: 0 0 auto;
  height: 40px;
  padding: 0 16px;
  font-size: 12.5px;
}
.extract-hint {
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-3);
}
.extract-hint.is-warn {
  color: var(--warn-fg);
}
.text-link {
  color: var(--brand);
}
.text-link:hover {
  text-decoration: underline;
}
.extract-error {
  padding: 8px 12px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md);
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.6;
}
.extract-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-card-2);
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-2);
}
.extract-result b {
  font-weight: 500;
  color: var(--txt);
}
.er-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ok-fg);
}

/* ---------- 审核队列 ---------- */
.queue {
  overflow: hidden;
}
.queue-head {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
}
.queue-tabs {
  flex: 1 1 auto;
  gap: 22px;
  padding-top: 12px;
  border-bottom: none;
}
.queue-tabs .tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 0 12px;
  font-size: 13px;
}
.tab-n {
  font-style: normal;
  font-size: 11px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.tab.is-active .tab-n {
  color: var(--txt-2);
}
.queue-refresh {
  flex: 0 0 auto;
  margin-bottom: 6px;
}
.queue-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px 20px;
}
.queue-body .empty {
  gap: 6px;
  line-height: 1.65;
  padding: 36px 20px;
}

/* ---------- 建议卡片 ---------- */
.prop {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card-2);
  transition: border-color var(--dur-fast) var(--ease);
}
.prop:hover {
  border-color: var(--line-2);
}
.prop-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--txt-3);
}
.type-chip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--r-sm);
  font-size: 11px;
  background: var(--bg-sunken);
  color: var(--txt-2);
}
.type-chip.is-task {
  color: var(--brand);
  background: var(--brand-soft);
}
.type-chip.is-issue {
  color: var(--type-issue);
  background: var(--st-block-bg);
}
.type-chip.is-milestone {
  color: var(--st-doing-fg);
  background: var(--st-doing-bg);
}
.type-chip.is-decision {
  color: var(--st-dec-fg);
  background: var(--st-dec-bg);
}
.prop-conf {
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
}
.prop-origin {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prop-time {
  flex: 0 0 auto;
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.prop-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.55;
  color: var(--txt);
}
.prop-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
  white-space: pre-line;
}
.prop-acc {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.prop-acc-k {
  font-size: 11px;
  color: var(--txt-3);
}
.prop-acc-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.prop-acc-list li {
  position: relative;
  padding-left: 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--txt-2);
}
.prop-acc-list li::before {
  content: "";
  position: absolute;
  left: 2px;
  top: 8px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--txt-3);
}
.prop-why {
  margin: 0;
  padding: 8px 10px;
  border-left: 2px solid var(--line-2);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: var(--bg-card);
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-3);
}
.prop-why-k {
  margin-right: 8px;
  font-size: 11px;
  color: var(--txt-2);
}
.prop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 12px;
  margin-top: 2px;
}
.prop-suggest {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--txt-2);
}
.ps-k {
  font-size: 11.5px;
  color: var(--txt-3);
}
.ps-v {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--txt);
}
.ps-v--none {
  color: var(--txt-3);
}
.ps-sep {
  width: 1px;
  height: 10px;
  margin: 0 4px;
  background: var(--line-2);
}
.prop-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.prop-wait {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
}
.prop-decision {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  padding-top: 10px;
  border-top: 1px solid var(--hairline-strong);
  font-size: 12px;
  line-height: 1.6;
}
.prop-decision.is-ok {
  color: var(--ok-fg);
}
.prop-decision.is-no {
  color: var(--txt-2);
}
.pd-link {
  color: var(--brand);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.pd-link:hover {
  text-decoration: underline;
}
.pd-item-title {
  color: var(--txt);
}
.pd-meta {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
}
.pd-note {
  flex: 1 0 100%;
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--txt-2);
  white-space: pre-line;
}

/* ---------- 审核编辑器 ---------- */
.prop-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 2px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.pe-head {
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-2);
}
.pe-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.pe-span {
  grid-column: 1 / -1;
}
.pe-field {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.pe-field .label {
  margin-bottom: 6px;
  font-size: 11.5px;
}
.pe-field .field {
  height: 36px;
  font-size: 12.5px;
}
.pe-field .pe-area {
  height: auto;
  min-height: 76px;
  padding: 9px 12px;
  line-height: 1.65;
  resize: vertical;
}
.pe-field .field:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.pe-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.pe-error {
  margin: 0;
  flex: 1 1 200px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--warn-fg);
}
.pe-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

/* ---------- 运行记录 ---------- */
.run {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 2px;
  border-bottom: 1px solid var(--line);
}
.run:last-child {
  border-bottom: 0;
}
.run-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--txt-3);
}
.run-dot.is-success {
  background: var(--ok-fg);
}
.run-dot.is-empty {
  background: var(--txt-3);
}
.run-dot.is-failed {
  background: var(--warn-fg);
}
.run-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.run-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 12.5px;
  color: var(--txt);
}
.run-disc {
  font-weight: 500;
}
.run-tag {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 6px;
  border-radius: var(--r-sm);
  background: var(--bg-card-2);
  color: var(--txt-2);
  font-size: 11px;
}
.run-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.run-error {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--warn-fg);
  word-break: break-word;
}
.run-status {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
  padding-top: 1px;
}
.run-status.is-success {
  color: var(--ok-fg);
}
.run-status.is-failed {
  color: var(--warn-fg);
}

/* ---------- 官方额度 ---------- */
.wallet-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.wh {
  display: flex;
  align-items: center;
  gap: 8px;
}
.wh-icon {
  display: inline-flex;
  color: var(--brand);
}
.credit-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.credit-num {
  font-size: 32px;
  font-weight: 500;
  line-height: 1.1;
  letter-spacing: -0.01em;
  color: var(--txt);
  font-variant-numeric: tabular-nums;
}
.credit-unit {
  font-size: 12px;
  color: var(--txt-2);
}
.credit-total {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}
.wallet-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-2);
}
.wallet-cta {
  width: 100%;
  height: 36px;
  font-size: 12.5px;
}
.wallet-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-3);
}
.confirm-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-md);
  background: var(--bg-card-2);
}
.confirm-title {
  margin: 0;
  font-size: 12.5px;
  color: var(--txt);
}
.confirm-text {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-2);
}
.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
.ledger {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.ledger-head {
  font-size: 11px;
  color: var(--txt-3);
}
.ledger-row {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  font-size: 12px;
  line-height: 1.5;
}
.ledger-delta {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.ledger-delta.is-plus {
  color: var(--ok-fg);
}
.ledger-delta.is-minus {
  color: var(--txt-2);
}
.ledger-main {
  min-width: 0;
}
.ledger-reason {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}
.ledger-bal {
  color: var(--txt-3);
}
.ledger-note {
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--txt-3);
}
.ledger-time {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.wallet-empty {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-3);
}

/* ---------- AI 设置 ---------- */
.set-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.set-block {
  display: flex;
  flex-direction: column;
}
.set-block .label {
  margin-bottom: 6px;
  font-size: 12px;
}
.set-seg {
  align-self: flex-start;
}
.set-seg > button {
  height: 28px;
  padding: 0 12px;
}
.set-seg > button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.set-field {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.set-field .label {
  margin-bottom: 6px;
  font-size: 11.5px;
}
.set-field .field {
  height: 36px;
  font-size: 12.5px;
}
.set-field .field:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.set-hint {
  margin: 6px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}
.official-box {
  display: flex;
  flex-direction: column;
  padding: 4px 12px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}
.official-box .kv {
  padding: 6px 0;
  font-size: 12px;
}
.official-box .set-hint {
  margin-top: 2px;
  padding-bottom: 2px;
}
.personal-box {
  gap: 1px;
  padding-top: 10px;
}
.personal-box .set-field {
  padding-bottom: 6px;
}
.personal-key-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.personal-key-row .field {
  flex: 1 1 auto;
  min-width: 0;
  height: 36px;
  font-size: 12.5px;
}
.personal-key-row .field:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}
.personal-manage-link {
  flex: 0 0 auto;
  height: 36px;
  text-decoration: none;
  white-space: nowrap;
}
.personal-key-error {
  color: var(--warn-fg);
  overflow-wrap: anywhere;
}
.personal-box .set-hint a {
  color: var(--brand);
}
.personal-key-retry {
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
.kv-v.is-warn {
  color: var(--warn-fg);
}
.mono {
  font-family: var(--font-mono);
  font-size: 11px;
  word-break: break-all;
}
.set-sep {
  height: 1px;
  background: var(--line);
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
  margin-top: 3px;
  font-style: normal;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}
.set-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
.set-result {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-2);
  word-break: break-word;
}
.set-result.is-ok {
  border-color: var(--ok-line);
  background: var(--ok-bg);
  color: var(--ok-fg);
}
.set-result.is-fail {
  border-color: var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-fg);
}
.set-last {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
}

@media (max-width: 1180px) {
  .ai-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 760px) {
  .pe-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
