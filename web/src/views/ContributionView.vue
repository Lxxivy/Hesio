<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import {
  listContributions,
  confirmContribution,
  disputeContribution,
  createContribution,
  generateContributions,
  supplementContribution,
  correctContribution,
  resolveContribution,
} from '@/api/contributions'
import { getProject, listProjects, listMembers } from '@/api/projects'
import { listItems } from '@/api/items'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { csvText } from '@/utils/csv'

const route = useRoute()
const router = useRouter()
const { state: auth, user, ensureLoaded } = useAuth()
const { notifyError, notifySuccess, notifyInfo } = useToast()

/** FR-10 规范贡献类型：键用于接口入参/DTO.kinds，中文标签用于 DTO.types/responses. */
const KIND_OPTIONS = [
  { key: 'delivery', label: '交付', hint: '完成并交付工作成果' },
  { key: 'assistance', label: '协助', hint: '参与讨论、评审或支持他人' },
  { key: 'decision', label: '决策', hint: '发起并推动方案或变更获批' },
  { key: 'review', label: '复核', hint: '验收或复核他人成果' },
]
const KIND_LABEL = Object.fromEntries(KIND_OPTIONS.map((k) => [k.key, k.label]))
const SOURCE_LABEL = { manual: '人工提交', generated: '事实生成', legacy: '历史汇总' }
const EVENT_LABEL = { submit: '提交证据', confirm: '确认贡献', dispute: '提出异议', supplement: '补充证据', correct: '更正证据', resolve: '处理异议' }
const OUTCOME_LABEL = { confirmed: '确认贡献', pending: '退回补充' }

const projects = ref([])
const projectId = ref('')
const project = ref(null)
const rows = ref([])
const members = ref([])
const projectItems = ref([])
const loading = ref(false)
const loadError = ref('')
const savingId = ref('')
const busy = ref(false)
const statusFilter = ref('all')
const expanded = ref({})
const focusedContributionId = ref('')
const contributionListEl = ref(null)
let focusScrollRun = 0
let rowsForProject = ''

const disputeTarget = ref(null)
const disputeNote = ref('')
const disputeError = ref('')
const disputeSaving = ref(false)

const createForm = reactive({
  open: false, memberId: '', title: '', summary: '', kinds: [], itemIds: [],
  evidence: [{ label: '', ref: '' }], error: '', saving: false,
})
const generateState = reactive({ open: false, memberId: '', saving: false, error: '', result: null })
const supplementState = reactive({ open: false, target: null, note: '', evidence: [], error: '', saving: false })
const correctState = reactive({
  open: false, target: null, note: '', title: '', summary: '', kinds: [], itemIds: [],
  evidence: [], error: '', saving: false,
})
const resolveState = reactive({ open: false, target: null, outcome: 'confirmed', note: '', error: '', saving: false })

const role = computed(() => project.value?.role || null)
const isOwner = computed(() => role.value === 'owner')
const canWrite = computed(() => (role.value === 'owner' || role.value === 'member') && project.value?.status !== 'archived')
const projectName = computed(() => project.value?.name || '')

function memberUser(m) {
  return m?.user || m || {}
}
const humanMembers = computed(() =>
  members.value
    .filter((m) => {
      const u = memberUser(m)
      return u && u.type !== 'agent' && m.role !== 'viewer' && m.role !== 'agent'
    })
    .map((m) => ({ id: memberUser(m).id, name: memberUser(m).name || memberUser(m).username || '成员', role: m.role }))
    .filter((m) => m.id),
)

const pending = computed(() => rows.value.filter((r) => r.status === 'pending').length)
const confirmed = computed(() => rows.value.filter((r) => r.status === 'confirmed').length)
const disputed = computed(() => rows.value.filter((r) => r.status === 'disputed').length)

const filterOptions = computed(() => [
  { key: 'all', label: '全部', count: rows.value.length },
  { key: 'pending', label: '待确认', count: pending.value },
  { key: 'confirmed', label: '已确认', count: confirmed.value },
  { key: 'disputed', label: '有异议', count: disputed.value },
])
const filteredRows = computed(() => rows.value.filter((r) => statusFilter.value === 'all' || r.status === statusFilter.value))

const itemCount = computed(() => {
  const ids = new Set()
  rows.value.forEach((r) => (r.items || []).forEach((it) => ids.add(it.itemId || it.title)))
  return ids.size
})

function evidenceTotal(row) {
  return (row.evidence || []).reduce((sum, e) => {
    if (e.count !== undefined && e.count !== null) return sum + (Number(e.count) || 0)
    return sum + 1
  }, 0)
}
const totalEvidence = computed(() => rows.value.reduce((sum, r) => sum + evidenceTotal(r), 0))

function canDecideRow(row) {
  if (!row) return false
  if (role.value === 'owner') return true
  if (role.value !== 'member') return false
  return Boolean(row.member?.id && row.member.id === user.value?.id)
}

const canDecideAny = computed(() =>
  rows.value.some((row) => row.status === 'pending' && canDecideRow(row)),
)

function canEditRow(row) {
  if (!row || row.source === 'legacy') return isOwner.value === true && !row.member?.id
  if (role.value === 'owner') return true
  if (role.value !== 'member') return false
  return Boolean(row.member?.id && row.member.id === user.value?.id)
}

const perPerson = computed(() => {
  const map = new Map()
  rows.value.forEach((r) => {
    const key = r.member?.id || r.member?.name || '未署名'
    const prev = map.get(key) || {
      key,
      name: r.member?.name || r.member?.shortName || '未署名',
      rows: 0,
      itemIds: new Set(),
    }
    prev.rows += 1
    ;(r.items || []).forEach((it) => prev.itemIds.add(it.itemId || it.title))
    map.set(key, prev)
  })
  const list = [...map.values()].map((p) => ({
    key: p.key,
    name: p.name,
    n: p.itemIds.size || p.rows,
    rows: p.rows,
  }))
  list.sort((a, b) => b.n - a.n)
  const max = Math.max(1, ...list.map((p) => p.n))
  return list.map((p) => ({ ...p, pct: Math.round((p.n / max) * 100) }))
})

const points = computed(() => {
  const list = []
  if (pending.value) {
    list.push(`当前有 ${pending.value} 条贡献证据待确认，确认后进入项目复盘。`)
  } else {
    list.push('当前没有待确认的贡献证据。')
  }
  if (disputed.value) {
    list.push(`存在 ${disputed.value} 条异议记录，等待项目负责人处理：确认贡献或退回补充。`)
  } else {
    list.push('暂无待处理的贡献异议。')
  }
  if (rows.value.length) {
    list.push(`已记录 ${rows.value.length} 条证据、${totalEvidence.value} 条佐证，覆盖 ${perPerson.value.length} 位成员与 ${itemCount.value} 个事项。`)
  } else {
    list.push('当前项目还没有贡献记录，可人工提交证据或按项目事实生成草稿。')
  }
  return list
})

const statusMeta = {
  pending: { status: 'review', label: '待确认' },
  confirmed: { status: 'done', label: '已确认' },
  disputed: { status: 'block', label: '有异议' },
}
function statusOf(row) {
  return statusMeta[row.status] || statusMeta.pending
}
function sourceLabel(row) {
  return SOURCE_LABEL[row.source] || '贡献记录'
}
function currentKinds(row) {
  return (row.kinds || []).filter((k) => KIND_LABEL[k])
}
function toLocal(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-CN')
}
function eventLabel(ev) {
  if (!ev) return '事件'
  if (ev.type === 'resolve') return `处理异议 · ${OUTCOME_LABEL[ev.outcome] || ev.outcome || ''}`
  return EVENT_LABEL[ev.type] || ev.type || '事件'
}
function formatVal(v) {
  if (v === null || v === undefined || v === '') return '空'
  if (Array.isArray(v)) {
    if (!v.length) return '无'
    return v.map((x) => formatVal(x)).join('、')
  }
  if (typeof v === 'object') {
    if (v.label) return v.label
    if (v.title) return v.title
    return JSON.stringify(v)
  }
  return String(v)
}
function toggleHistory(id) {
  expanded.value = { ...expanded.value, [id]: !expanded.value[id] }
}

function contributionQueryId() {
  const raw = route.query.contribution
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.trim() : ''
}

function clearContributionQuery() {
  if (!Object.prototype.hasOwnProperty.call(route.query, 'contribution')) return
  const query = { ...route.query }
  delete query.contribution
  router.replace({ query, hash: route.hash }).catch(() => {})
}

function clearContributionFocus() {
  focusScrollRun += 1
  focusedContributionId.value = ''
}

function findContributionEl(id) {
  const root = contributionListEl.value
  if (!root || !id) return null
  for (const el of root.querySelectorAll('[data-contribution-id]')) {
    if (el.dataset.contributionId === id) return el
  }
  return null
}

async function applyContributionFocus() {
  const run = ++focusScrollRun
  const targetId = contributionQueryId()
  if (!targetId) {
    focusedContributionId.value = ''
    return
  }
  const pid = projectId.value
  // 只有当前项目的贡献列表完整加载后才能判断目标是否有效；加载中由 loadRows 完成后再次调用。
  if (!pid || loading.value || rowsForProject !== pid) {
    // 目标已切换（例如从其他通知跳来）时，先撤掉旧目标的高亮，避免加载期间误导。
    if (focusedContributionId.value && focusedContributionId.value !== targetId) {
      focusedContributionId.value = ''
    }
    return
  }
  const row = rows.value.find(
    (item) => item?.id !== undefined && item?.id !== null && String(item.id) === targetId,
  )
  if (!row) {
    focusedContributionId.value = ''
    if (run === focusScrollRun) clearContributionQuery()
    return
  }
  focusedContributionId.value = String(row.id)
  statusFilter.value = 'all'
  await nextTick()
  if (run !== focusScrollRun) return
  if (projectId.value !== pid || contributionQueryId() !== targetId) return
  const el = findContributionEl(targetId)
  if (!el || typeof el.scrollIntoView !== 'function') return
  const reduceMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  try {
    el.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' })
  } catch {
    // 老版本浏览器不支持 scrollIntoView 选项；高亮与筛选状态仍然生效。
  }
}

function pickProject(id) {
  if (!id || id === projectId.value) return
  projectId.value = id
  rowsForProject = ''
  clearContributionFocus()
  resetTransient()
  const query = { ...route.query, project: id }
  delete query.contribution
  router.replace({ query, hash: route.hash }).catch(() => {})
  loadRows()
}

async function loadProjects() {
  try {
    const list = await listProjects()
    projects.value = list?.items || []
    const fromQuery = typeof route.query.project === 'string' ? route.query.project : ''
    const validQueryProject = projects.value.some((p) => p.id === fromQuery)
    const fallback = projects.value[0]?.id || ''
    const target = validQueryProject ? fromQuery : fallback
    const changed = target !== projectId.value
    if (changed) {
      projectId.value = target
      rowsForProject = ''
      clearContributionFocus()
    }
    if (!validQueryProject) {
      // 项目缺省/失效时回退到首个可用项目；contribution 可能属于旧项目或已不存在，一并清理。
      const hasContributionQuery = Object.prototype.hasOwnProperty.call(route.query, 'contribution')
      if (hasContributionQuery) clearContributionFocus()
      const next = { ...route.query }
      if (target) next.project = target
      else delete next.project
      delete next.contribution
      if (next.project !== route.query.project || hasContributionQuery) {
        // 等路由先落地，再加载回退项目的贡献，避免把旧项目或失效的定位参数当作有效目标。
        await Promise.resolve(router.replace({ query: next, hash: route.hash })).catch(() => {})
      }
    }
  } catch (err) {
    notifyError(err)
  }
}

async function loadRows() {
  if (!projectId.value) {
    project.value = null
    rows.value = []
    members.value = []
    projectItems.value = []
    rowsForProject = ''
    loading.value = false
    clearContributionFocus()
    if (Object.prototype.hasOwnProperty.call(route.query, 'contribution')) clearContributionQuery()
    return
  }
  loading.value = true
  loadError.value = ''
  const pid = projectId.value
  rowsForProject = ''
  try {
    const [detail, list] = await Promise.all([
      getProject(pid),
      listContributions({ project: pid }),
    ])
    if (pid !== projectId.value) return
    project.value = detail
    rows.value = list?.items || []
    rowsForProject = pid
  } catch (err) {
    if (pid !== projectId.value) return
    loadError.value = err?.message || '贡献数据加载失败'
    rows.value = []
    rowsForProject = ''
    notifyError(err)
  } finally {
    if (pid === projectId.value) loading.value = false
  }
  if (pid !== projectId.value) return
  if (!loadError.value) await applyContributionFocus()
  else focusedContributionId.value = ''
  try {
    const [mem, items] = await Promise.all([
      listMembers(pid),
      listItems({ project: pid, page: 1, pageSize: 100 }),
    ])
    if (pid !== projectId.value) return
    members.value = mem?.items || mem || []
    projectItems.value = items?.items || []
  } catch {
    // 参考数据只服务于表单；失败不阻断贡献列表浏览。
    members.value = []
    projectItems.value = []
  }
}

function upsertRow(next) {
  if (!next?.id) return
  if (rows.value.some((r) => r.id === next.id)) {
    rows.value = rows.value.map((r) => (r.id === next.id ? next : r))
  } else {
    rows.value = [next, ...rows.value]
  }
}

function resetTransient() {
  statusFilter.value = 'all'
  expanded.value = {}
  createForm.open = false
  generateState.open = false
  supplementState.open = false
  correctState.open = false
  resolveState.open = false
  disputeTarget.value = null
}

async function confirmRow(row) {
  if (!canDecideRow(row) || row.status !== 'pending' || savingId.value) return
  savingId.value = row.id
  try {
    const next = await confirmContribution(row.id, {})
    upsertRow(next)
    notifySuccess(`已确认 ${next?.member?.name || row.member?.name || '成员'} 的贡献`)
  } catch (err) {
    notifyError(err)
  } finally {
    savingId.value = ''
  }
}

async function confirmAll() {
  // 只批量确认「待确认」记录；有异议的记录必须由负责人逐条处理，不能绕过异议直接确认。
  const targets = rows.value.filter((r) => r.status === 'pending' && canDecideRow(r))
  if (!targets.length || busy.value) return
  busy.value = true
  let ok = 0
  for (const row of targets) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const next = await confirmContribution(row.id, {})
      upsertRow(next)
      ok += 1
    } catch (err) {
      notifyError(err)
    }
  }
  busy.value = false
  if (ok) notifySuccess(`已确认 ${ok} 条贡献记录`)
}

// ------------------------------------------------------------------ 枚举/表单辅助
function toggleKind(form, key) {
  const i = form.kinds.indexOf(key)
  if (i >= 0) form.kinds.splice(i, 1)
  else form.kinds.push(key)
  form.error = ''
}
function toggleItem(form, id) {
  const i = form.itemIds.indexOf(id)
  if (i >= 0) {
    form.itemIds.splice(i, 1)
  } else {
    if (form.itemIds.length >= 10) {
      form.error = '最多关联 10 个事项'
      return
    }
    form.itemIds.push(id)
  }
  form.error = ''
}
function addEvidenceRow(form, max = 10) {
  if (form.evidence.length >= max) {
    form.error = `最多填写 ${max} 条佐证`
    return
  }
  form.evidence.push({ label: '', ref: '' })
}
function removeEvidenceRow(form, index) {
  form.evidence.splice(index, 1)
}
/** 清洗佐证行：全空行忽略；有说明才保留；返回 { ok, evidence, error }。 */
function collectEvidence(list) {
  const out = []
  for (let i = 0; i < list.length; i += 1) {
    const label = String(list[i].label || '').trim()
    const ref = String(list[i].ref || '').trim()
    if (!label && !ref) continue
    if (!label) return { ok: false, error: `第 ${i + 1} 条佐证缺少说明`, evidence: [] }
    if (label.length > 120) return { ok: false, error: `第 ${i + 1} 条佐证说明不能超过 120 个字符`, evidence: [] }
    if (ref.length > 300) return { ok: false, error: `第 ${i + 1} 条佐证来源标识不能超过 300 个字符`, evidence: [] }
    out.push(ref ? { label, ref } : { label })
  }
  if (out.length > 10) return { ok: false, error: '最多填写 10 条佐证', evidence: [] }
  return { ok: true, evidence: out, error: '' }
}

// ------------------------------------------------------------------ 提交贡献证据
function openCreate() {
  if (!canWrite.value) return
  const selfId = user.value?.id || ''
  const candidates = humanMembers.value
  const selfIsCandidate = candidates.some((m) => m.id === selfId)
  createForm.memberId = isOwner.value ? (selfIsCandidate ? selfId : candidates[0]?.id || '') : selfId
  createForm.title = ''
  createForm.summary = ''
  createForm.kinds = []
  createForm.itemIds = []
  createForm.evidence = [{ label: '', ref: '' }]
  createForm.error = ''
  createForm.open = true
}
function closeCreate() {
  if (createForm.saving) return
  createForm.open = false
}
async function submitCreate() {
  if (createForm.saving) return
  const title = createForm.title.trim()
  const summary = createForm.summary.trim()
  if (title.length < 2 || title.length > 120) {
    createForm.error = '证据标题需为 2–120 个字符'
    return
  }
  if (summary.length > 1000) {
    createForm.error = '证据摘要不能超过 1000 个字符'
    return
  }
  if (!createForm.kinds.length) {
    createForm.error = '至少选择一种贡献类型'
    return
  }
  if (!createForm.memberId) {
    createForm.error = '请选择贡献成员'
    return
  }
  const ev = collectEvidence(createForm.evidence)
  if (!ev.ok) {
    createForm.error = ev.error
    return
  }
  const payload = {
    projectId: projectId.value,
    memberId: createForm.memberId,
    title,
    summary,
    kinds: [...createForm.kinds],
    itemIds: [...createForm.itemIds],
    evidence: ev.evidence,
  }
  createForm.saving = true
  createForm.error = ''
  try {
    const created = await createContribution(payload)
    upsertRow(created)
    statusFilter.value = 'all'
    createForm.open = false
    notifySuccess(`已提交贡献证据「${created?.title || title}」，等待负责人确认`)
  } catch (err) {
    createForm.error = err?.message || '提交贡献证据失败'
  } finally {
    createForm.saving = false
  }
}

// ------------------------------------------------------------------ 按客观事实生成
function openGenerate() {
  if (!canWrite.value) return
  generateState.memberId = isOwner.value ? '' : user.value?.id || ''
  generateState.error = ''
  generateState.result = null
  generateState.open = true
}
function closeGenerate() {
  if (generateState.saving) return
  generateState.open = false
}
async function submitGenerate() {
  if (generateState.saving) return
  generateState.saving = true
  generateState.error = ''
  try {
    const payload = { projectId: projectId.value }
    if (isOwner.value && generateState.memberId) payload.memberId = generateState.memberId
    const res = await generateContributions(payload)
    const items = res?.items || []
    const skipped = res?.skipped || []
    generateState.result = { items, skipped }
    await loadRows()
    if (items.length) notifySuccess(`已根据项目事实生成 ${items.length} 条待确认草稿`)
    else notifyInfo('没有新的可生成事实（已引用的证据不会重复生成）')
  } catch (err) {
    generateState.error = err?.message || '生成贡献草稿失败'
  } finally {
    generateState.saving = false
  }
}
function skipReason(s) {
  if (s.reason === 'no_facts') return '暂无可归属的项目事实'
  if (s.reason === 'duplicate') return '相关事实已全部引用'
  return s.reason || '已跳过'
}

// ------------------------------------------------------------------ 补充 / 更正
function openSupplement(row) {
  if (!canEditRow(row)) return
  supplementState.target = row
  supplementState.note = ''
  supplementState.evidence = []
  supplementState.error = ''
  supplementState.open = true
}
function closeSupplement() {
  if (supplementState.saving) return
  supplementState.open = false
}
async function submitSupplement() {
  const row = supplementState.target
  if (!row || supplementState.saving) return
  const note = supplementState.note.trim()
  if (!note || note.length > 1000) {
    supplementState.error = '请填写 1–1000 字的补充说明'
    return
  }
  const ev = collectEvidence(supplementState.evidence)
  if (!ev.ok) {
    supplementState.error = ev.error
    return
  }
  supplementState.saving = true
  supplementState.error = ''
  try {
    const payload = { note }
    if (ev.evidence.length) payload.evidence = ev.evidence
    const next = await supplementContribution(row.id, payload)
    upsertRow(next)
    supplementState.open = false
    notifySuccess('已补充佐证，记录已重新回到待确认')
  } catch (err) {
    supplementState.error = err?.message || '补充贡献证据失败'
  } finally {
    supplementState.saving = false
  }
}

function openCorrect(row) {
  if (!canEditRow(row)) return
  correctState.target = row
  correctState.note = ''
  correctState.title = row.title || ''
  correctState.summary = row.summary || ''
  correctState.kinds = currentKinds(row)
  correctState.itemIds = (row.items || []).map((it) => it.itemId).filter(Boolean)
  correctState.evidence = (row.evidence || []).map((e) => ({ label: e.label || '', ref: e.ref || '' })).filter((e) => e.label)
  correctState.error = ''
  correctState.open = true
}
function closeCorrect() {
  if (correctState.saving) return
  correctState.open = false
}
async function submitCorrect() {
  const row = correctState.target
  if (!row || correctState.saving) return
  const note = correctState.note.trim()
  const title = correctState.title.trim()
  const summary = correctState.summary.trim()
  if (!note || note.length > 1000) {
    correctState.error = '请填写 1–1000 字的更正原因'
    return
  }
  if (title.length < 2 || title.length > 120) {
    correctState.error = '证据标题需为 2–120 个字符'
    return
  }
  if (summary.length > 1000) {
    correctState.error = '证据摘要不能超过 1000 个字符'
    return
  }
  if (!correctState.kinds.length) {
    correctState.error = '至少选择一种贡献类型'
    return
  }
  const ev = collectEvidence(correctState.evidence)
  if (!ev.ok) {
    correctState.error = ev.error
    return
  }
  const payload = {
    note,
    title,
    summary,
    kinds: [...correctState.kinds],
    itemIds: [...correctState.itemIds],
    evidence: ev.evidence,
  }
  correctState.saving = true
  correctState.error = ''
  const wasConfirmed = row.status === 'confirmed'
  try {
    const next = await correctContribution(row.id, payload)
    upsertRow(next)
    correctState.open = false
    if (next?.revision === row.revision) notifyInfo('未检测到字段变化，记录保持原样')
    else if (wasConfirmed) notifySuccess('已更正证据；已确认记录已退回待确认，负责人会收到通知')
    else notifySuccess('已更正贡献证据，变更明细已写入版本历史')
  } catch (err) {
    correctState.error = err?.message || '更正贡献证据失败'
  } finally {
    correctState.saving = false
  }
}

// ------------------------------------------------------------------ 异议 / 负责人处理
function openDispute(row) {
  if (!canDecideRow(row) || row.status === 'disputed') return
  disputeTarget.value = row
  disputeNote.value = ''
  disputeError.value = ''
}
function closeDispute() {
  if (disputeSaving.value) return
  disputeTarget.value = null
  disputeNote.value = ''
  disputeError.value = ''
}
async function submitDispute() {
  const row = disputeTarget.value
  if (!row || disputeSaving.value) return
  const note = disputeNote.value.trim()
  if (!note) {
    disputeError.value = '提出异议时必须填写理由'
    return
  }
  disputeSaving.value = true
  disputeError.value = ''
  try {
    const next = await disputeContribution(row.id, { note })
    upsertRow(next)
    notifySuccess('异议已提交，等待项目负责人处理')
    disputeTarget.value = null
    disputeNote.value = ''
  } catch (err) {
    disputeError.value = err?.message || '异议提交失败'
    notifyError(err)
  } finally {
    disputeSaving.value = false
  }
}

function openResolve(row) {
  if (!isOwner.value || row.status !== 'disputed') return
  resolveState.target = row
  resolveState.outcome = 'confirmed'
  resolveState.note = ''
  resolveState.error = ''
  resolveState.open = true
}
function closeResolve() {
  if (resolveState.saving) return
  resolveState.open = false
}
async function submitResolve() {
  const row = resolveState.target
  if (!row || resolveState.saving) return
  const note = resolveState.note.trim()
  if (!note || note.length > 2000) {
    resolveState.error = '请填写 1–2000 字的处理说明'
    return
  }
  resolveState.saving = true
  resolveState.error = ''
  try {
    const next = await resolveContribution(row.id, { outcome: resolveState.outcome, note })
    upsertRow(next)
    resolveState.open = false
    notifySuccess(resolveState.outcome === 'confirmed' ? '已确认该贡献并关闭异议' : '已退回补充，记录回到待确认')
  } catch (err) {
    resolveState.error = err?.message || '处理异议失败'
  } finally {
    resolveState.saving = false
  }
}

// ------------------------------------------------------------------ 导出复盘 CSV
function exportCsv() {
  if (!rows.value.length) {
    notifyInfo('当前没有可导出的贡献记录')
    return
  }
  const header = ['项目', '成员', '标题', '摘要', '来源', '修订', '事项', '类型', '事实记录数', '状态', '备注', '佐证', '提交人', '更新时间']
  const text = rows.value.map((r) => [
    projectName.value,
    r.member?.name || '',
    r.title || '',
    r.summary || '',
    sourceLabel(r),
    `v${r.revision || 1}`,
    (r.items || []).map((it) => it.title).join(' / '),
    (r.types || []).join(' / '),
    String(evidenceTotal(r)),
    statusOf(r).label,
    r.note || '',
    (r.evidence || []).map((e) => (e.ref ? `${e.label}（${e.ref}）` : `${e.label}`)).join(' / '),
    r.submittedBy?.name || '',
    r.updatedAt ? toLocal(r.updatedAt) : '',
  ])
  // 复盘 CSV 的多数列可由成员自由填写，统一引号转义并中和表格公式。
  const csv = csvText([header, ...text])
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `贡献确认-${projectName.value || '项目'}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  notifySuccess('已导出当前项目的贡献证据 CSV')
}

watch(
  () => route.query.project,
  (id) => {
    if (!id) {
      // 项目查询被重置时不再保留旧项目的高亮，也清理失去项目上下文的定位参数。
      clearContributionFocus()
      if (Object.prototype.hasOwnProperty.call(route.query, 'contribution')) {
        clearContributionQuery()
      }
      return
    }
    if (typeof id !== 'string' || id === projectId.value) return
    projectId.value = id
    rowsForProject = ''
    clearContributionFocus()
    resetTransient()
    loadRows()
  },
)

watch(
  () => route.query.contribution,
  () => {
    void applyContributionFocus()
  },
)

onMounted(async () => {
  await ensureLoaded()
  if (auth.error) notifyError(auth.error)
  await loadProjects()
  await loadRows()
})
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <Icon name="check" :size="13" />
          贡献事实汇总 · {{ projectName || '全部项目' }}
        </div>
        <h1 class="page-title">贡献确认</h1>
        <p class="page-sub">记录可核验的协作证据：成员可提交、补充或更正证据，也可按项目客观事实生成草稿；负责人确认或处理异议，所有变更留存版本历史。</p>
      </div>
      <div class="page-actions">
        <select v-if="projects.length" class="field proj-select" :value="projectId" @change="pickProject($event.target.value)">
          <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn" @click="loadRows">
          <Icon name="refresh" :size="14" />
          刷新
        </button>
        <button class="btn" @click="exportCsv">
          <Icon name="download" :size="14" />
          导出复盘
        </button>
        <button class="btn" :disabled="!canWrite || !projectId" @click="openGenerate">
          <Icon name="sparkle" :size="14" />
          按事实生成
        </button>
        <button class="btn btn--primary" :disabled="!canWrite || !projectId" @click="openCreate">
          <Icon name="plus" :size="14" />
          提交证据
        </button>
        <button
          class="btn"
          :disabled="busy || !canDecideAny"
          @click="confirmAll"
        >
          <Icon name="check" :size="14" />
          {{ busy ? '确认中…' : '全部确认' }}
        </button>
      </div>
    </div>

    <div class="sum">
      <div class="sum-item">
        <span class="si-n num">{{ pending }}</span>
        <span class="si-k">待确认</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num">{{ confirmed }}</span>
        <span class="si-k">已确认</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num is-warn">{{ disputed }}</span>
        <span class="si-k">存在异议</span>
      </div>
      <i class="sum-div" />
      <div class="sum-item">
        <span class="si-n num">{{ itemCount }}</span>
        <span class="si-k">涉及事项</span>
      </div>
      <div class="sum-note">
        <Icon name="layers" :size="13" />
          历史可追溯 · 补充只追加佐证，更正会记录字段前后差异，处理异议全程留痕
      </div>
    </div>

    <div class="cols">
      <div ref="contributionListEl" class="list scroll-y">
        <div class="ce-toolbar">
          <div class="ce-filters">
            <button
              v-for="f in filterOptions"
              :key="f.key"
              type="button"
              class="ce-chip"
              :class="{ 'is-on': statusFilter === f.key }"
              @click="statusFilter = f.key"
            >
              {{ f.label }} <b>{{ f.count }}</b>
            </button>
          </div>
          <span class="ce-toolbar-note">共 {{ filteredRows.length }} 条 · {{ totalEvidence }} 条佐证</span>
        </div>

        <div v-if="loading" class="panel state-panel">正在加载贡献记录…</div>
        <div v-else-if="loadError" class="panel state-panel state-panel--error">
          {{ loadError }}
          <button class="btn btn--sm" @click="loadRows">重试</button>
        </div>
        <div v-else-if="!rows.length" class="panel state-panel">
          <span>当前项目还没有贡献记录。成员可点击「提交证据」手工记录，或「按事实生成」从已完成事项、验收记录、已批准变更与讨论发言中汇总草稿。</span>
        </div>
        <div v-else-if="!filteredRows.length" class="panel state-panel">
          当前筛选条件下没有贡献记录。
          <button class="btn btn--sm" @click="statusFilter = 'all'">查看全部</button>
        </div>

        <template v-else>
          <section
            v-for="r in filteredRows"
            :key="r.id"
            class="panel item-panel"
            :class="{ 'is-focused': focusedContributionId === String(r.id) }"
            :data-contribution-id="r.id"
            :aria-current="focusedContributionId === String(r.id) ? 'true' : undefined"
          >
            <header class="ip-head">
              <div class="ip-left">
                <PersonAvatar :name="r.member?.name || '未署名'" :size="26" />
                <h3 class="ip-title">{{ r.member?.name || '未署名成员' }}</h3>
                <span v-if="r.member?.shortName && r.member.shortName !== r.member?.name" class="ip-code">{{ r.member.shortName }}</span>
              </div>
              <StatusPill :status="statusOf(r).status" :label="statusOf(r).label" />
            </header>

            <div class="mem">
              <div class="mem-main">
                <div class="ce-headline">
                  <h4 class="ce-title">{{ r.title || '贡献证据（历史汇总）' }}</h4>
                  <span class="ce-source" :class="`ce-source--${r.source || 'legacy'}`">{{ sourceLabel(r) }}</span>
                  <span class="ce-rev num">v{{ r.revision || 1 }}</span>
                </div>
                <p v-if="r.summary" class="ce-summary">{{ r.summary }}</p>

                <div class="mem-items">
                  <span v-for="it in r.items" :key="it.itemId || it.title" class="chip">{{ it.title }}</span>
                  <span v-if="!(r.items || []).length" class="mem-kind">未关联事项</span>
                </div>

                <ul v-if="(r.evidence || []).length" class="ce-ev">
                  <li v-for="(ev, i) in r.evidence" :key="i">
                    <Icon name="file" :size="11" />
                    <span class="ce-ev-label">{{ ev.label || '佐证' }}</span>
                    <code v-if="ev.ref" class="ce-ev-ref">{{ ev.ref }}</code>
                    <em v-if="ev.count !== undefined && ev.count !== null" class="ce-ev-count">× {{ ev.count }}</em>
                  </li>
                </ul>

                <div class="mem-kind">
                  <span v-for="t in (r.types || [])" :key="t" class="ce-type">{{ t }}</span>
                  <span v-if="!(r.types || []).length">协作事实</span>
                  <i class="sep" />
                  {{ evidenceTotal(r) }} 条事实记录
                  <i class="sep" />
                  提交人 {{ r.submittedBy?.name || r.member?.name || '—' }}
                  <i class="sep" />
                  {{ toLocal(r.updatedAt) }}
                </div>

                <div v-if="r.note" class="mem-note">
                  <Icon name="alert" :size="12" />
                  <span><b>{{ r.status === 'disputed' ? '异议说明：' : '确认备注：' }}</b>{{ r.note }}</span>
                </div>

                <div class="ce-history-bar">
                  <button type="button" class="ce-mini" @click="toggleHistory(r.id)">
                    <Icon name="chevronRight" :size="12" :class="{ 'ce-rot': expanded[r.id] }" />
                    变更历史 · {{ (r.history || []).length }} 条
                  </button>
                  <span v-if="r.submittedAt" class="ce-submitted">提交于 {{ toLocal(r.submittedAt) }}</span>
                </div>

                <div v-if="expanded[r.id]" class="ce-timeline-wrap">
                  <p v-if="!(r.history || []).length" class="ce-empty-h">历史汇总记录暂无版本变更；首次确认、补充或更正后会生成版本历史。</p>
                  <ol v-else class="ce-timeline">
                    <li v-for="(ev, idx) in r.history" :key="ev.id || idx">
                      <div class="ce-tl-head">
                        <span class="ce-tl-dot" />
                        <strong>{{ eventLabel(ev) }}</strong>
                        <span class="ce-tl-actor">{{ ev.actor?.name || '系统' }}</span>
                        <time class="ce-tl-time">{{ toLocal(ev.at) }}</time>
                      </div>
                      <p v-if="ev.note" class="ce-tl-note">{{ ev.note }}</p>
                      <ul v-if="(ev.changes || []).length" class="ce-tl-changes">
                        <li v-for="(ch, ci) in ev.changes" :key="ci">
                          <span class="ce-chg-label">{{ ch.label || ch.field }}</span>
                          <span class="ce-chg-from">{{ formatVal(ch.from) }}</span>
                          <Icon name="arrowRight" :size="10" />
                          <span class="ce-chg-to">{{ formatVal(ch.to) }}</span>
                        </li>
                      </ul>
                      <p v-if="(ev.addedEvidence || []).length" class="ce-tl-added">
                        新增佐证：
                        <span v-for="(ae, ai) in ev.addedEvidence" :key="ai" class="ce-added-item">
                          {{ ae.label }}<code v-if="ae.ref">{{ ae.ref }}</code>
                        </span>
                      </p>
                    </li>
                  </ol>
                </div>
              </div>

              <div v-if="canDecideRow(r) || canEditRow(r)" class="mem-right">
                <div class="mem-acts">
                  <button
                    v-if="canDecideRow(r) && r.status === 'pending'"
                    type="button"
                    class="btn btn--sm btn--primary"
                    :disabled="savingId === r.id"
                    @click="confirmRow(r)"
                  >
                    {{ savingId === r.id ? '提交中…' : '确认' }}
                  </button>
                  <button
                    v-if="canDecideRow(r) && r.status !== 'disputed'"
                    type="button"
                    class="btn btn--sm btn--ghost"
                    :disabled="savingId === r.id"
                    @click="openDispute(r)"
                  >
                    异议
                  </button>
                  <button
                    v-if="isOwner && r.status === 'disputed'"
                    type="button"
                    class="btn btn--sm btn--primary"
                    @click="openResolve(r)"
                  >
                    处理异议
                  </button>
                  <button v-if="canEditRow(r) && r.status !== 'disputed'" type="button" class="btn btn--sm" @click="openSupplement(r)">补充</button>
                  <button v-if="canEditRow(r)" type="button" class="btn btn--sm btn--ghost" @click="openCorrect(r)">更正</button>
                </div>
              </div>
            </div>
          </section>
        </template>

        <p v-if="rows.length && role === 'viewer'" class="note">当前为查看者，只能浏览贡献证据，无法提交、确认或提出异议。</p>
        <p v-else-if="rows.length && role === 'member'" class="note">成员可提交本人证据，或确认、补充、更正、异议自己的记录；有异议的记录由项目负责人处理。</p>
        <p v-else-if="rows.length && role === 'owner'" class="note">负责人可代成员提交证据、处理全部异议，并确认已核验的记录；有异议的记录需先处理异议后才能确认。</p>
      </div>

      <!-- 右栏 -->
      <aside class="side">
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">按成员汇总</h3>
            <span class="panel-note">{{ totalEvidence }} 条佐证</span>
          </header>
          <div class="panel-body">
            <div v-for="p in perPerson" :key="p.key" class="pp">
              <PersonAvatar :name="p.name" :size="22" />
              <span class="pp-name">{{ p.name }}</span>
              <div class="bar pp-bar"><i :style="{ width: p.pct + '%' }" /></div>
              <span class="pp-n num">{{ p.n }}</span>
            </div>
            <p v-if="!perPerson.length" class="pp-empty">暂无成员贡献数据</p>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">复盘要点</h3>
          </header>
          <div class="panel-body">
            <ul class="points">
              <li v-for="(p, i) in points" :key="i"><i />{{ p }}</li>
            </ul>
          </div>
        </section>

        <section class="panel">
          <div class="panel-body side-acts">
            <button class="btn btn--primary" :disabled="!rows.length" @click="exportCsv">
              <Icon name="download" :size="14" />
              生成复盘报告
            </button>
            <p class="note">复盘报告按当前确认状态导出，异议说明与完整佐证会随附其中。</p>
          </div>
        </section>
      </aside>
    </div>

    <!-- 提交证据弹层 -->
    <div v-if="createForm.open" class="modal-mask" @click.self="closeCreate">
      <div class="modal ce-modal" role="dialog" aria-label="提交贡献证据">
        <header class="mo-head">
          <h3>提交贡献证据</h3>
          <button type="button" class="mo-close" @click="closeCreate"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">记录一条可核验的协作事实。提交后进入「待确认」，项目负责人会收到通知；负责人为他人代提交时，成员本人也会收到确认提醒。</p>
          <div class="ce-field">
            <span class="label">贡献成员</span>
            <select v-if="isOwner" v-model="createForm.memberId" class="field">
              <option value="" disabled>请选择贡献成员</option>
              <option v-for="m in humanMembers" :key="m.id" :value="m.id">{{ m.name }}（{{ m.role === 'owner' ? '负责人' : '成员' }}）</option>
            </select>
            <div v-else class="ce-static">{{ user?.name || '当前成员' }}（本人）</div>
          </div>
          <div class="ce-field">
            <span class="label">证据标题 <em class="ce-req">*</em></span>
            <input v-model="createForm.title" class="field" type="text" maxlength="120" placeholder="例如：完成接口联调并交付压测报告" />
          </div>
          <div class="ce-field">
            <span class="label">摘要</span>
            <textarea v-model="createForm.summary" class="field" rows="2" maxlength="1000" placeholder="可选：简述成果范围与协作背景" />
          </div>
          <div class="ce-field">
            <span class="label">贡献类型 <em class="ce-req">*</em></span>
            <div class="ce-kind-grid">
              <label v-for="k in KIND_OPTIONS" :key="k.key" class="ce-kind" :class="{ 'is-on': createForm.kinds.includes(k.key) }">
                <input type="checkbox" :checked="createForm.kinds.includes(k.key)" @change="toggleKind(createForm, k.key)" />
                <span><b>{{ k.label }}</b><small>{{ k.hint }}</small></span>
              </label>
            </div>
          </div>
          <div class="ce-field">
            <span class="label">关联事项（可选，最多 10 个）</span>
            <div v-if="projectItems.length" class="ce-check-list">
              <label v-for="it in projectItems" :key="it.id" class="ce-check" :class="{ 'is-on': createForm.itemIds.includes(it.id) }">
                <input type="checkbox" :checked="createForm.itemIds.includes(it.id)" @change="toggleItem(createForm, it.id)" />
                <span class="num">{{ it.code }}</span>
                <span>{{ it.title }}</span>
              </label>
            </div>
            <p v-else class="note">当前项目暂无事项，可不关联事项提交证据。</p>
          </div>
          <div class="ce-field">
            <span class="label">佐证材料（可选，最多 10 条；说明必填，来源标识可为提交号、报告链接等）</span>
            <div v-for="(ev, i) in createForm.evidence" :key="i" class="ce-ev-row">
              <input v-model="ev.label" class="field" type="text" maxlength="120" placeholder="佐证说明，例如：联调记录" />
              <input v-model="ev.ref" class="field" type="text" maxlength="300" placeholder="来源标识（可选），例如 commit:abc123" />
              <button type="button" class="btn btn--sm btn--ghost" :disabled="createForm.evidence.length <= 1" @click="removeEvidenceRow(createForm, i)">移除</button>
            </div>
            <button type="button" class="btn btn--sm ce-add-ev" :disabled="createForm.evidence.length >= 10" @click="addEvidenceRow(createForm)"><Icon name="plus" :size="12" /> 添加佐证</button>
          </div>
          <p v-if="createForm.error" class="form-error" role="alert">{{ createForm.error }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="createForm.saving" @click="closeCreate">取消</button>
          <button type="button" class="btn btn--primary" :disabled="createForm.saving" @click="submitCreate">
            {{ createForm.saving ? '提交中…' : '提交证据' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 按事实生成弹层 -->
    <div v-if="generateState.open" class="modal-mask" @click.self="closeGenerate">
      <div class="modal ce-modal" role="dialog" aria-label="按项目事实生成贡献草稿">
        <header class="mo-head">
          <h3>按项目事实生成贡献草稿</h3>
          <button type="button" class="mo-close" @click="closeGenerate"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">不调用 AI 模型：系统仅根据项目内的客观事实自动归属贡献——已完成事项的负责人（交付）、已完成事项的验收人（复核）、已批准变更的发起人（决策）、讨论中发言的成员（协助）。生成结果为「待确认」草稿，已有证据引用的同一事实会自动跳过，不会重复生成。</p>
          <div v-if="isOwner" class="ce-field">
            <span class="label">生成范围</span>
            <select v-model="generateState.memberId" class="field">
              <option value="">全部成员（负责人与普通成员，逐人检查项目事实）</option>
              <option v-for="m in humanMembers" :key="m.id" :value="m.id">仅 {{ m.name }}</option>
            </select>
          </div>
          <p v-else class="note">将为当前成员（{{ user?.name }}）检查新产生的项目事实，只生成尚未被引用的增量草稿。</p>

          <div v-if="generateState.result" class="ce-gen-result">
            <p class="ce-gen-sum"><Icon name="check" :size="13" /> 本次生成 <b>{{ generateState.result.items.length }}</b> 条草稿，跳过 <b>{{ generateState.result.skipped.length }}</b> 人</p>
            <div v-if="generateState.result.items.length" class="ce-gen-block">
              <span class="ce-gen-label">新生成的待确认草稿</span>
              <ul class="ce-gen-list">
                <li v-for="g in generateState.result.items" :key="g.id">
                  <strong>{{ g.member?.name || '成员' }}</strong>
                  <span>{{ g.title }} · {{ (g.types || []).join('、') }} · {{ evidenceTotal(g) }} 条佐证</span>
                </li>
              </ul>
            </div>
            <div v-if="generateState.result.skipped.length" class="ce-gen-block">
              <span class="ce-gen-label">未生成</span>
              <ul class="ce-gen-list ce-gen-list--skip">
                <li v-for="s in generateState.result.skipped" :key="s.memberId || s.memberName">
                  <strong>{{ s.memberName || s.memberId }}</strong>
                  <span>{{ skipReason(s) }}</span>
                </li>
              </ul>
            </div>
            <p v-if="!generateState.result.items.length && !generateState.result.skipped.length" class="note">没有新的可归属项目事实，未创建草稿。</p>
          </div>
          <p v-if="generateState.error" class="form-error" role="alert">{{ generateState.error }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="generateState.saving" @click="closeGenerate">{{ generateState.result ? '完成' : '取消' }}</button>
          <button type="button" class="btn btn--primary" :disabled="generateState.saving" @click="submitGenerate">
            <Icon name="sparkle" :size="13" />
            {{ generateState.saving ? '生成中…' : generateState.result ? '再次生成' : '生成草稿' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 补充证据弹层 -->
    <div v-if="supplementState.open" class="modal-mask" @click.self="closeSupplement">
      <div class="modal ce-modal" role="dialog" aria-label="补充贡献证据">
        <header class="mo-head">
          <h3>补充贡献证据</h3>
          <button type="button" class="mo-close" @click="closeSupplement"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">为 {{ supplementState.target?.member?.name || '成员' }} 的「{{ supplementState.target?.title || '贡献证据' }}」追加佐证。原有佐证不会被覆盖；补充后记录会重新回到「待确认」，当前版本 v{{ supplementState.target?.revision || 1 }} 将递增。</p>
          <div class="ce-field">
            <span class="label">补充说明 <em class="ce-req">*</em></span>
            <textarea v-model="supplementState.note" class="field" rows="3" maxlength="1000" placeholder="说明本次补充了哪些佐证或工作内容（1–1000 字）" />
          </div>
          <div class="ce-field">
            <span class="label">新增佐证（可选，最多 10 条）</span>
            <div v-if="!supplementState.evidence.length" class="note">尚未添加新佐证；可只填写补充说明。</div>
            <div v-for="(ev, i) in supplementState.evidence" :key="i" class="ce-ev-row">
              <input v-model="ev.label" class="field" type="text" maxlength="120" placeholder="佐证说明，例如：压测报告" />
              <input v-model="ev.ref" class="field" type="text" maxlength="300" placeholder="来源标识（可选），例如 report:loadtest-9" />
              <button type="button" class="btn btn--sm btn--ghost" @click="removeEvidenceRow(supplementState, i)">移除</button>
            </div>
            <button type="button" class="btn btn--sm ce-add-ev" :disabled="supplementState.evidence.length >= 10" @click="addEvidenceRow(supplementState)"><Icon name="plus" :size="12" /> 添加佐证</button>
          </div>
          <p v-if="supplementState.error" class="form-error" role="alert">{{ supplementState.error }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="supplementState.saving" @click="closeSupplement">取消</button>
          <button type="button" class="btn btn--primary" :disabled="supplementState.saving" @click="submitSupplement">
            {{ supplementState.saving ? '提交中…' : '提交补充' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 更正证据弹层 -->
    <div v-if="correctState.open" class="modal-mask" @click.self="closeCorrect">
      <div class="modal ce-modal ce-modal--wide" role="dialog" aria-label="更正贡献证据">
        <header class="mo-head">
          <h3>更正贡献证据</h3>
          <button type="button" class="mo-close" @click="closeCorrect"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">更正会整体替换所提交的字段并记录字段级变更明细。{{ correctState.target?.status === 'confirmed' ? '该记录已确认，更正后会重新回到「待确认」并通知负责人复核。' : '更正不会改变原状态为新确认，但会递增版本并通知相关负责人。' }}</p>
          <div class="ce-field">
            <span class="label">更正原因 <em class="ce-req">*</em></span>
            <input v-model="correctState.note" class="field" type="text" maxlength="1000" placeholder="例如：修正标题口径并补充发布佐证（1–1000 字）" />
          </div>
          <div class="ce-field">
            <span class="label">证据标题 <em class="ce-req">*</em></span>
            <input v-model="correctState.title" class="field" type="text" maxlength="120" />
          </div>
          <div class="ce-field">
            <span class="label">摘要</span>
            <textarea v-model="correctState.summary" class="field" rows="2" maxlength="1000" placeholder="可选" />
          </div>
          <div class="ce-field">
            <span class="label">贡献类型 <em class="ce-req">*</em></span>
            <div class="ce-kind-grid">
              <label v-for="k in KIND_OPTIONS" :key="k.key" class="ce-kind" :class="{ 'is-on': correctState.kinds.includes(k.key) }">
                <input type="checkbox" :checked="correctState.kinds.includes(k.key)" @change="toggleKind(correctState, k.key)" />
                <span><b>{{ k.label }}</b><small>{{ k.hint }}</small></span>
              </label>
            </div>
          </div>
          <div class="ce-field">
            <span class="label">关联事项（最多 10 个）</span>
            <div v-if="projectItems.length" class="ce-check-list">
              <label v-for="it in projectItems" :key="it.id" class="ce-check" :class="{ 'is-on': correctState.itemIds.includes(it.id) }">
                <input type="checkbox" :checked="correctState.itemIds.includes(it.id)" @change="toggleItem(correctState, it.id)" />
                <span class="num">{{ it.code }}</span>
                <span>{{ it.title }}</span>
              </label>
            </div>
            <p v-else class="note">当前项目暂无事项。</p>
          </div>
          <div class="ce-field">
            <span class="label">佐证材料（整体替换，最多 10 条）</span>
            <div v-if="!correctState.evidence.length" class="note">当前没有佐证；可添加佐证或留空保存。</div>
            <div v-for="(ev, i) in correctState.evidence" :key="i" class="ce-ev-row">
              <input v-model="ev.label" class="field" type="text" maxlength="120" placeholder="佐证说明" />
              <input v-model="ev.ref" class="field" type="text" maxlength="300" placeholder="来源标识（可选）" />
              <button type="button" class="btn btn--sm btn--ghost" @click="removeEvidenceRow(correctState, i)">移除</button>
            </div>
            <button type="button" class="btn btn--sm ce-add-ev" :disabled="correctState.evidence.length >= 10" @click="addEvidenceRow(correctState)"><Icon name="plus" :size="12" /> 添加佐证</button>
          </div>
          <p v-if="correctState.error" class="form-error" role="alert">{{ correctState.error }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="correctState.saving" @click="closeCorrect">取消</button>
          <button type="button" class="btn btn--primary" :disabled="correctState.saving" @click="submitCorrect">
            {{ correctState.saving ? '保存中…' : '保存更正' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 负责人处理异议弹层 -->
    <div v-if="resolveState.open" class="modal-mask" @click.self="closeResolve">
      <div class="modal ce-modal" role="dialog" aria-label="处理贡献异议">
        <header class="mo-head">
          <h3>处理贡献异议</h3>
          <button type="button" class="mo-close" @click="closeResolve"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">成员 {{ resolveState.target?.member?.name || '' }} 的「{{ resolveState.target?.title || '贡献证据' }}」当前存在异议。请选择处理结果并填写说明，成员本人会收到处理通知。</p>
          <div v-if="resolveState.target?.note" class="mem-note"><Icon name="alert" :size="12" /><span><b>异议说明：</b>{{ resolveState.target.note }}</span></div>
          <div class="ce-field">
            <span class="label">处理结果</span>
            <div class="ce-outcome">
              <label class="ce-outcome-opt" :class="{ 'is-on': resolveState.outcome === 'confirmed' }">
                <input v-model="resolveState.outcome" type="radio" value="confirmed" />
                <span><b>确认贡献</b><small>异议不成立或已核实，记录状态变为「已确认」</small></span>
              </label>
              <label class="ce-outcome-opt" :class="{ 'is-on': resolveState.outcome === 'pending' }">
                <input v-model="resolveState.outcome" type="radio" value="pending" />
                <span><b>退回补充</b><small>成员可补充佐证后重新提交确认</small></span>
              </label>
            </div>
          </div>
          <div class="ce-field">
            <span class="label">处理说明 <em class="ce-req">*</em></span>
            <textarea v-model="resolveState.note" class="field" rows="3" maxlength="2000" placeholder="说明处理依据或需要成员补充的内容（1–2000 字）" />
          </div>
          <p v-if="resolveState.error" class="form-error" role="alert">{{ resolveState.error }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="resolveState.saving" @click="closeResolve">取消</button>
          <button type="button" class="btn btn--primary" :disabled="resolveState.saving" @click="submitResolve">
            {{ resolveState.saving ? '提交中…' : '提交处理' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 异议弹层 -->
    <div v-if="disputeTarget" class="modal-mask" @click.self="closeDispute">
      <div class="modal ce-modal" role="dialog" aria-label="提出贡献异议">
        <header class="mo-head">
          <h3>提出异议</h3>
          <button type="button" class="mo-close" @click="closeDispute"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">
            对 {{ disputeTarget.member?.name || '该成员' }} 的贡献记录「{{ disputeTarget.title || '贡献证据' }}」提出异议。异议期间该记录不能确认；提交后会通知项目负责人与成员本人，并写入审计，由负责人处理（确认贡献或退回补充）。
          </p>
          <div class="ce-field">
            <span class="label">异议理由（必填）</span>
            <textarea
              v-model="disputeNote"
              class="field"
              rows="4"
              maxlength="2000"
              placeholder="说明与系统事实不一致的地方，例如某项成果未实际提交…"
            />
          </div>
          <p v-if="disputeError" class="form-error" role="alert">{{ disputeError }}</p>
        </div>
        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="disputeSaving" @click="closeDispute">取消</button>
          <button type="button" class="btn btn--primary" :disabled="disputeSaving" @click="submitDispute">
            {{ disputeSaving ? '提交中…' : '提交异议' }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>
<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 9px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum {
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 14px 20px;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sum-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.si-n {
  font-size: 20px;
  letter-spacing: -0.3px;
}

.si-n.is-warn {
  color: var(--st-block-fg);
}

.si-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum-div {
  width: 1px;
  height: 22px;
  background: var(--line);
}

.sum-note {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
  font-size: 11px;
  color: var(--txt-3);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 4px;
}

.item-panel {
  flex: 0 0 auto;
  scroll-margin-block: 16px;
}

.item-panel.is-focused {
  border-color: var(--brand);
  outline: 2px solid var(--brand);
  outline-offset: -1px;
  background: var(--brand-soft);
  box-shadow: inset 4px 0 0 var(--brand);
  animation: contribution-focus-in 1.1s ease-out;
}

@keyframes contribution-focus-in {
  from {
    box-shadow: inset 8px 0 0 var(--brand);
  }
  to {
    box-shadow: inset 4px 0 0 var(--brand);
  }
}

@media (prefers-reduced-motion: reduce) {
  .item-panel.is-focused {
    animation: none;
  }
}

.ip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
}

.ip-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ip-code {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.ip-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mem {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 18px;
}

.mem-main {
  flex: 1 1 auto;
  min-width: 0;
}

.mem-items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.mem-kind {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--txt-3);
  flex-wrap: wrap;
}

.mem-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--st-block-bg);
  font-size: 11px;
  line-height: 1.6;
  color: var(--warn-fg);
}

.mem-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.mem-acts {
  display: flex;
  gap: 6px;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.pp {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
}

.pp-name {
  font-size: 12px;
  color: var(--txt-2);
  width: 52px;
  flex: 0 0 auto;
}

.pp-bar {
  flex: 1 1 auto;
}

.pp-n {
  font-size: 11px;
  color: var(--txt-3);
  width: 16px;
  text-align: right;
}

.pp-empty {
  padding: 6px 0;
  font-size: 11.5px;
  color: var(--txt-3);
}

.points {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.points li {
  display: flex;
  gap: 9px;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

.points i {
  width: 5px;
  height: 5px;
  margin-top: 8px;
  border-radius: 50%;
  background: var(--brand);
  flex: 0 0 auto;
}

.side-acts {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 真实接口新增 */
.proj-select {
  width: 180px;
  height: 32px;
  padding: 0 10px;
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--error {
  color: var(--st-block-fg);
}

.form-error {
  margin-top: 4px;
  padding: 7px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 11.5px;
  line-height: 1.6;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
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
  width: 520px;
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

.mo-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 18px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
}

/* ---------- FR-10 贡献证据生命周期（ce-*） ---------- */
.ce-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 0 2px; }
.ce-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.ce-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: var(--r-pill); border: 1px solid var(--line); background: var(--bg-card); font-size: 11.5px; color: var(--txt-2); cursor: pointer; }
.ce-chip b { font-family: var(--font-mono); font-size: 10.5px; color: var(--txt-3); font-weight: 500; }
.ce-chip:hover { border-color: var(--line-2); color: var(--txt); }
.ce-chip.is-on { border-color: var(--brand); background: var(--brand-soft); color: var(--txt); }
.ce-chip.is-on b { color: var(--brand); }
.ce-toolbar-note { margin-left: auto; font-size: 11px; color: var(--txt-3); }
.ce-headline { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 6px; }
.ce-title { margin: 0; font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--txt); overflow-wrap: anywhere; }
.ce-source { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: var(--r-pill); font-size: 10px; border: 1px solid var(--line); background: var(--bg-card-2); color: var(--txt-2); }
.ce-source--manual { border-color: var(--brand); background: var(--brand-soft); color: var(--brand); }
.ce-source--generated { border-color: var(--info-line); background: var(--info-bg); color: var(--info-fg); }
.ce-source--legacy { color: var(--txt-3); }
.ce-rev { font-size: 10px; padding: 1px 6px; border-radius: var(--r-sm); background: var(--bg-sunken); color: var(--txt-3); }
.ce-summary { margin: 0 0 9px; font-size: 12px; line-height: 1.7; color: var(--txt-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.ce-type { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: var(--r-sm); background: var(--bg-card-2); color: var(--txt-2); font-size: 10.5px; }
.ce-ev { list-style: none; margin: 0 0 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; border-radius: var(--r-md); background: var(--bg-sunken); border: 1px solid var(--line); }
.ce-ev li { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 11px; line-height: 1.5; color: var(--txt-2); }
.ce-ev-label { color: var(--txt-2); }
.ce-ev-ref { font-family: var(--font-mono); font-size: 10px; padding: 1px 5px; border-radius: var(--r-xs); background: var(--bg-card-2); color: var(--txt-3); overflow-wrap: anywhere; }
.ce-ev-count { font-style: normal; font-family: var(--font-mono); font-size: 10px; color: var(--brand); }
.ce-history-bar { display: flex; align-items: center; gap: 10px; margin-top: 9px; }
.ce-mini { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 7px; border-radius: var(--r-sm); font-size: 11px; color: var(--txt-2); cursor: pointer; }
.ce-mini:hover { background: var(--bg-hover); color: var(--txt); }
.ce-rot { transform: rotate(90deg); transition: transform var(--dur-fast) var(--ease); }
.ce-submitted { margin-left: auto; font-size: 10.5px; color: var(--txt-3); }
.ce-timeline-wrap { margin-top: 8px; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--line); background: var(--bg-sunken); }
.ce-empty-h { margin: 0; font-size: 11px; line-height: 1.7; color: var(--txt-3); }
.ce-timeline { list-style: none; margin: 0; padding: 0 0 0 12px; border-left: 1px dashed var(--line-2); display: flex; flex-direction: column; gap: 12px; }
.ce-timeline li { position: relative; padding-left: 10px; }
.ce-tl-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 11px; }
.ce-tl-head strong { font-weight: 500; color: var(--txt); }
.ce-tl-dot { position: absolute; left: -17px; top: 5px; width: 9px; height: 9px; border-radius: 50%; background: var(--bg-card); border: 2px solid var(--brand); box-sizing: border-box; }
.ce-tl-actor { color: var(--txt-2); }
.ce-tl-time { margin-left: auto; font-family: var(--font-mono); font-size: 10px; color: var(--txt-3); }
.ce-tl-note { margin: 4px 0 0; font-size: 11px; line-height: 1.65; color: var(--txt-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.ce-tl-changes { list-style: none; margin: 5px 0 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.ce-tl-changes li { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; padding-left: 0; font-size: 10.5px; line-height: 1.55; }
.ce-chg-label { color: var(--txt-3); flex: 0 0 auto; }
.ce-chg-from { color: var(--txt-3); text-decoration: line-through; overflow-wrap: anywhere; }
.ce-chg-to { color: var(--ok-fg); overflow-wrap: anywhere; }
.ce-tl-added { margin: 5px 0 0; font-size: 10.5px; line-height: 1.6; color: var(--txt-3); }
.ce-added-item { display: inline-flex; align-items: center; gap: 4px; margin-right: 6px; color: var(--txt-2); }
/* 表单分组容器不能复用全局 .field（那是输入框样式：固定 40px 高、带边框），否则分组会被压成 40px 导致字段重叠 */
.ce-field { min-width: 0; display: flex; flex-direction: column; }
.ce-modal { width: 560px; }
.ce-modal--wide { width: 640px; }
.ce-req { font-style: normal; color: var(--st-block-fg); margin-left: 2px; }
.ce-static { display: flex; align-items: center; min-height: 34px; padding: 0 10px; border-radius: var(--r-md); border: 1px dashed var(--line-2); font-size: 12px; color: var(--txt-2); }
.ce-kind-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.ce-kind { position: relative; display: flex; align-items: flex-start; padding: 9px 10px; border-radius: var(--r-md); border: 1px solid var(--line); background: var(--bg-sunken); cursor: pointer; }
.ce-kind input { position: absolute; opacity: 0; pointer-events: none; }
.ce-kind span { display: flex; flex-direction: column; gap: 2px; }
.ce-kind b { font-size: 12px; font-weight: 500; color: var(--txt-2); }
.ce-kind small { font-size: 10.5px; line-height: 1.5; color: var(--txt-3); }
.ce-kind:hover { border-color: var(--line-2); }
.ce-kind.is-on { border-color: var(--brand); background: var(--brand-soft); }
.ce-kind.is-on b { color: var(--txt); }
.ce-check-list { display: flex; flex-wrap: wrap; gap: 6px; max-height: 150px; overflow-y: auto; padding: 2px; }
.ce-check { display: inline-flex; align-items: center; gap: 6px; height: 28px; max-width: 100%; padding: 0 9px; border-radius: var(--r-pill); border: 1px solid var(--line); background: var(--bg-sunken); font-size: 11px; color: var(--txt-2); cursor: pointer; }
.ce-check input { accent-color: var(--brand); margin: 0; }
.ce-check.is-on { border-color: var(--brand); background: var(--brand-soft); color: var(--txt); }
.ce-check span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ce-ev-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 6px; margin-bottom: 6px; align-items: center; }
.ce-ev-row .field { min-width: 0; font-size: 11.5px; padding: 0 8px; height: 32px; }
.ce-add-ev { align-self: flex-start; }
.ce-gen-result { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--line); background: var(--bg-sunken); }
.ce-gen-sum { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; color: var(--txt-2); }
.ce-gen-block { display: flex; flex-direction: column; gap: 4px; }
.ce-gen-label { font-size: 10.5px; color: var(--txt-3); }
.ce-gen-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ce-gen-list li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; font-size: 11.5px; line-height: 1.6; color: var(--txt-2); }
.ce-gen-list strong { font-weight: 500; color: var(--txt); }
.ce-gen-list--skip li { color: var(--txt-3); }
.ce-outcome { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.ce-outcome-opt { display: flex; align-items: flex-start; gap: 7px; padding: 9px 10px; border-radius: var(--r-md); border: 1px solid var(--line); background: var(--bg-sunken); cursor: pointer; }
.ce-outcome-opt input { accent-color: var(--brand); margin: 2px 0 0; }
.ce-outcome-opt span { display: flex; flex-direction: column; gap: 2px; }
.ce-outcome-opt b { font-size: 12px; font-weight: 500; color: var(--txt-2); }
.ce-outcome-opt small { font-size: 10.5px; line-height: 1.5; color: var(--txt-3); }
.ce-outcome-opt.is-on { border-color: var(--brand); background: var(--brand-soft); }
.ce-outcome-opt.is-on b { color: var(--txt); }
@media (max-width: 1100px) {
  .cols { grid-template-columns: minmax(0, 1fr); }
  .side { overflow-y: visible; }
}
</style>
