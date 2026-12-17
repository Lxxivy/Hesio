<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import * as itemsApi from '@/api/items'
import * as projectsApi from '@/api/projects'
import * as discussionsApi from '@/api/discussions'
import * as changesApi from '@/api/changes'
import * as contributionsApi from '@/api/contributions'
import * as agentsApi from '@/api/agents'
import * as resourcesApi from '@/api/resources'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const { notifySuccess, notifyError } = useToast()

const item = ref(null)
const project = ref(null)
const projectDiscussions = ref([])
const projectChanges = ref([])
const projectContributions = ref([])
const loading = ref(true)
const loadError = ref('')
const tab = ref('overview')

const tabs = computed(() => [
  { key: 'overview', label: '概览' },
  {
    key: 'files',
    label: '资料',
    count: (item.value?.deliverables?.length || 0) + itemResources.value.length,
  },
  { key: 'changes', label: '变更记录', count: relatedChanges.value.length },
  { key: 'contrib', label: '贡献记录', count: relatedContribs.value.length },
])

const doneCount = computed(() => (item.value?.acceptance || []).filter((a) => a.done).length)

/* 依赖行只用文字标注状态，不再用彩色胶囊 */
const STATE_TEXT = {
  draft: '草稿',
  todo: '待开始',
  doing: '处理中',
  review: '待验收',
  done: '已完成',
  cancelled: '已取消',
}
const depStatus = (ref) => (typeof ref === 'string' ? 'todo' : ref?.status || 'todo')
const depLabel = (ref) => STATE_TEXT[depStatus(ref)] || '待开始'
const depId = (ref) => (typeof ref === 'string' ? ref : ref?.id || '')
const depCode = (ref) => (typeof ref === 'string' ? ref : ref?.code || ref?.id || '')
const depTitle = (ref) => (typeof ref === 'string' ? ref : ref?.title || '')
const accPct = computed(() =>
  item.value?.acceptance?.length
    ? Math.round((doneCount.value / item.value.acceptance.length) * 100)
    : 0,
)

const projectName = computed(
  () => project.value?.name || item.value?.projectName || item.value?.projectId || '',
)
const stageLabel = computed(
  () =>
    item.value?.stage?.name ||
    project.value?.stages?.find((stage) => stage.id === item.value?.stageId)?.name ||
    '未分阶段',
)
const ownerName = computed(() => item.value?.owner?.name || '未指派')
const reviewerName = computed(() => item.value?.reviewer?.name || '未指定')
const TYPE_LABEL = {
  task: '任务',
  issue: '问题',
  '问题': '问题',
  milestone: '里程碑',
  decision: '决策',
  '决策': '决策',
}
const typeLabel = computed(() => TYPE_LABEL[item.value?.type] || '任务')
const typeClass = computed(() => {
  const type = item.value?.type
  if (type === 'issue' || type === '问题') return 't-issue'
  if (type === 'decision' || type === '决策') return 't-dec'
  return 't-task'
})

const relatedChanges = computed(() => {
  const id = item.value?.id
  if (!id) return []
  return projectChanges.value.filter((change) =>
    (change.affectedItems || []).some((ref) => depId(ref) === id),
  )
})

const relatedContribs = computed(() => {
  const id = item.value?.id
  if (!id) return []
  return projectContributions.value.filter((row) =>
    (row.items || []).some((entry) => entry.itemId === id),
  )
})

/* ---------- 格式化 ---------- */
function pad(n) {
  return String(n).padStart(2, '0')
}

function parseDate(value) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function fmtDate(value) {
  if (!value) return '未排期'
  const date = parseDate(value)
  if (!date) return String(value)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function fmtDateTime(value) {
  if (!value) return ''
  const date = parseDate(value)
  if (!date) return String(value)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function personName(person, fallback = '未指定') {
  if (!person) return fallback
  return typeof person === 'string' ? person : person.name || fallback
}

const DELIVERABLE_STATUS = {
  draft: { status: 'draft', label: '草稿' },
  submitted: { status: 'review', label: '待验收' },
  accepted: { status: 'done', label: '已验收' },
  rejected: { status: 'rejected', label: '已退回' },
}
const deliverableStatus = (value) => DELIVERABLE_STATUS[value] || DELIVERABLE_STATUS.submitted

const CHANGE_STATUS = {
  pending: { status: 'pending', label: '待审批' },
  approved: { status: 'approved', label: '已批准' },
  revise: { status: 'recheck', label: '需重新核对' },
  rejected: { status: 'rejected', label: '已拒绝' },
}
const changeStatus = (value) => CHANGE_STATUS[value] || { status: value, label: value }

const CONTRIB_STATUS = {
  pending: { status: 'review', label: '待确认' },
  confirmed: { status: 'done', label: '已确认' },
  disputed: { status: 'rejected', label: '有异议' },
}
const contribStatus = (value) => CONTRIB_STATUS[value] || CONTRIB_STATUS.pending

/* ---------- 数据加载 ---------- */
async function loadItem() {
  const itemId = route.params.itemId
  loading.value = true
  loadError.value = ''
  try {
    const data = await itemsApi.getItem(itemId)
    item.value = data
    tab.value = 'overview'
    resLinkOpen.value = false
    await Promise.allSettled([
      loadProject(data.projectId),
      loadRelated(data.projectId),
      loadDelegations(data.projectId, data.id),
      loadItemResources(data.id),
    ])
  } catch (error) {
    item.value = null
    loadError.value =
      error?.status === 404 ? '事项不存在，或你没有访问权限' : error?.message || '加载事项失败'
  } finally {
    loading.value = false
  }
}

async function loadProject(projectId) {
  if (!projectId) return
  project.value = await projectsApi.getProject(projectId)
}

async function loadRelated(projectId) {
  if (!projectId) return
  const [discussions, changes, contributions] = await Promise.allSettled([
    discussionsApi.listDiscussions({ project: projectId, pageSize: 6 }),
    changesApi.listChanges({ project: projectId, pageSize: 50 }),
    contributionsApi.listContributions({ project: projectId }),
  ])
  projectDiscussions.value =
    discussions.status === 'fulfilled' ? discussions.value?.items || [] : []
  projectChanges.value = changes.status === 'fulfilled' ? changes.value?.items || [] : []
  projectContributions.value =
    contributions.status === 'fulfilled' ? contributions.value?.items || [] : []
}

/* ---------- FR-05 事项引用的项目资料 ---------- */
const RES_KIND_META = {
  doc: { label: '文档', icon: 'file' },
  decision: { label: '决策记录', icon: 'flag' },
  outcome: { label: '成果', icon: 'target' },
}
const itemResources = ref([])
const itemResourcesCanEdit = ref(false)
const itemResourcesLoading = ref(false)
const itemResourcesError = ref('')
const resLinkOpen = ref(false)
const resLinkLoading = ref(false)
const resLinkSaving = ref(false)
const resLinkError = ref('')
const resPickId = ref('')
const resPickContext = ref('')
const projectResources = ref([])
const resUnlinkSaving = ref('')

const resAvailable = computed(() => {
  const linked = new Set(itemResources.value.map((r) => r.id))
  return projectResources.value.filter((r) => !linked.has(r.id))
})

function resKindMeta(value) {
  return RES_KIND_META[value] || { label: '资料', icon: 'file' }
}

async function loadItemResources(itemId) {
  if (!itemId) return
  itemResourcesLoading.value = true
  itemResourcesError.value = ''
  try {
    const data = await resourcesApi.getItemResources(itemId)
    itemResources.value = data?.resources || []
    itemResourcesCanEdit.value = Boolean(data?.canEdit)
  } catch (error) {
    itemResources.value = []
    itemResourcesError.value = error?.message || '加载引用资料失败，请稍后重试'
  } finally {
    itemResourcesLoading.value = false
  }
}

async function openResLink() {
  if (!item.value || !itemResourcesCanEdit.value || !canWrite.value) return
  resPickId.value = ''
  resPickContext.value = ''
  resLinkError.value = ''
  resLinkOpen.value = true
  resLinkLoading.value = true
  try {
    const data = await resourcesApi.getResources(item.value.projectId)
    projectResources.value = data?.resources || []
  } catch (error) {
    projectResources.value = []
    resLinkError.value = error?.message || '加载项目资料失败，请稍后重试'
  } finally {
    resLinkLoading.value = false
  }
}

function closeResLink() {
  if (resLinkSaving.value) return
  resLinkOpen.value = false
  resLinkError.value = ''
}

async function submitResLink() {
  if (resLinkSaving.value || !item.value || !canWrite.value) return
  if (!resPickId.value) {
    resLinkError.value = '请选择要引用的资料'
    return
  }
  resLinkSaving.value = true
  resLinkError.value = ''
  try {
    const payload = { targetType: 'item', targetId: item.value.id }
    if (resPickContext.value.trim()) payload.context = resPickContext.value.trim()
    await resourcesApi.linkResource(resPickId.value, payload)
    resLinkOpen.value = false
    notifySuccess('已将资料引用到当前事项')
    await loadItemResources(item.value.id)
  } catch (error) {
    resLinkError.value = error?.message || '引用资料失败，请稍后重试'
  } finally {
    resLinkSaving.value = false
  }
}

async function unlinkItemResource(link) {
  if (!item.value || resUnlinkSaving.value || !link?.linkId || !canWrite.value) return
  resUnlinkSaving.value = link.linkId
  try {
    await resourcesApi.unlinkResource(link.linkId)
    notifySuccess('已解除资料引用')
    await loadItemResources(item.value.id)
  } catch (error) {
    notifyError(error?.message || '解除引用失败，请稍后重试')
  } finally {
    resUnlinkSaving.value = ''
  }
}

async function refreshItem() {
  if (!item.value?.id) return
  item.value = await itemsApi.getItem(item.value.id)
}

async function reloadChanges() {
  if (!item.value?.projectId) return
  const data = await changesApi.listChanges({ project: item.value.projectId, pageSize: 50 })
  projectChanges.value = data?.items || []
}

/* ---------- 验收条件 ---------- */
const savingAcc = ref('')
const accManageOpen = ref(false)
const accManageDialog = ref(null)
const accManageSaving = ref(false)
const accManageError = ref('')
const accManageRows = ref([])
let accDraftSeq = 0

function newAccDraftKey() {
  accDraftSeq += 1
  return `acc-draft-${accDraftSeq}`
}

function openAcceptanceManager() {
  if (!item.value || !canWrite.value) return
  accManageRows.value = (item.value.acceptance || []).map((a) => ({
    key: a.id || newAccDraftKey(),
    id: a.id || null,
    text: a.text || '',
  }))
  accManageError.value = ''
  accManageOpen.value = true
}

function closeAcceptanceManager() {
  if (accManageSaving.value) return
  accManageOpen.value = false
  accManageError.value = ''
}

watch(accManageOpen, async (open) => {
  if (!open) return
  await nextTick()
  accManageDialog.value?.focus()
})

function addAcceptanceRow() {
  if (accManageSaving.value) return
  if (accManageRows.value.length >= 50) {
    accManageError.value = '验收条件最多 50 条'
    return
  }
  accManageError.value = ''
  accManageRows.value.push({ key: newAccDraftKey(), id: null, text: '' })
}

function removeAcceptanceRow(index) {
  if (accManageSaving.value || accManageRows.value.length <= 1) return
  accManageRows.value.splice(index, 1)
  accManageError.value = ''
}

function moveAcceptanceRow(index, offset) {
  if (accManageSaving.value) return
  const target = index + offset
  if (target < 0 || target >= accManageRows.value.length) return
  const rows = [...accManageRows.value]
  ;[rows[index], rows[target]] = [rows[target], rows[index]]
  accManageRows.value = rows
  accManageError.value = ''
}

async function saveAcceptanceManager() {
  if (!item.value || accManageSaving.value || !canWrite.value) return
  if (!accManageRows.value.length) {
    accManageError.value = '至少保留 1 条验收条件'
    return
  }
  if (accManageRows.value.length > 50) {
    accManageError.value = '验收条件最多 50 条'
    return
  }
  const cleaned = accManageRows.value.map((row, index) => ({
    id: row.id || undefined,
    text: String(row.text || '').trim(),
    index,
  }))
  for (const row of cleaned) {
    if (!row.text) {
      accManageError.value = `第 ${row.index + 1} 条验收条件不能为空`
      return
    }
    if (row.text.length > 500) {
      accManageError.value = `第 ${row.index + 1} 条验收条件不能超过 500 个字符`
      return
    }
  }
  accManageSaving.value = true
  accManageError.value = ''
  try {
    const payload = cleaned.map((row) => (row.id ? { id: row.id, text: row.text } : { text: row.text }))
    const updated = await itemsApi.replaceAcceptance(item.value.id, payload)
    if (updated?.id) item.value = updated
    accManageOpen.value = false
    notifySuccess('验收条件已保存')
  } catch (error) {
    accManageError.value = error?.message || '保存验收条件失败，请稍后重试'
  } finally {
    accManageSaving.value = false
  }
}

async function toggleAcceptance(acc) {
  if (!item.value || savingAcc.value || !canWrite.value) return
  const previous = acc.done
  acc.done = !previous
  savingAcc.value = acc.id || acc.text
  try {
    const payload = {
      acceptanceId: acc.id,
      id: acc.id,
      done: !previous,
      acceptance: [{ id: acc.id, done: !previous }],
    }
    const updated = await itemsApi.updateAcceptance(item.value.id, payload)
    if (updated?.acceptance) item.value = updated
    notifySuccess(previous ? '已取消该验收条件' : '验收条件已满足')
  } catch (error) {
    acc.done = previous
  } finally {
    savingAcc.value = ''
  }
}

/* ---------- 状态流转 / 验收 ---------- */
const statusSaving = ref(false)
const rejectOpen = ref(false)
const rejectReason = ref('')
const rejectError = ref('')

async function transition(next, reason) {
  if (!item.value || statusSaving.value || !canWrite.value) return false
  statusSaving.value = true
  try {
    const payload = { status: next }
    if (reason) payload.reason = reason
    const updated = await itemsApi.updateItem(item.value.id, payload)
    if (updated?.id) item.value = updated
    return true
  } catch (error) {
    notifyError(error?.message || '状态更新失败')
    return false
  } finally {
    statusSaving.value = false
  }
}

async function submitForReview() {
  const ok = await transition('review')
  if (ok) notifySuccess('已提交验收，等待验收人确认')
}

async function startItem() {
  if (item.value?.status !== 'todo') return
  const ok = await transition('doing')
  if (ok) notifySuccess('已开始处理，事项进入进行中')
}

async function acceptItem() {
  if (item.value.status !== 'review') return
  const ok = await transition('done')
  if (ok) notifySuccess('验收已通过，事项完成')
}

function openReject() {
  if (!canWrite.value) return
  rejectReason.value = ''
  rejectError.value = ''
  rejectOpen.value = true
}

async function confirmReject() {
  const reason = rejectReason.value.trim()
  if (!reason) {
    rejectError.value = '请填写退回原因，便于负责人修改'
    return
  }
  const ok = await transition('doing', reason)
  if (ok) {
    rejectOpen.value = false
    notifySuccess('已退回，事项回到处理中')
  }
}

/* ---------- 取消 / 重开（FR-08 终态治理） ---------- */
const cancelOpen = ref(false)
const cancelReason = ref('')
const cancelDownstream = ref('detach')
const cancelError = ref('')
const cancelSaving = ref(false)
const reopenOpen = ref(false)
const reopenReason = ref('')
const reopenError = ref('')
const reopenSaving = ref(false)

function openCancel() {
  if (!canCancel.value) return
  cancelReason.value = ''
  cancelDownstream.value = 'detach'
  cancelError.value = ''
  cancelOpen.value = true
}

async function submitCancel() {
  if (!item.value || cancelSaving.value || !canCancel.value) return
  const reason = cancelReason.value.trim()
  if (!reason) {
    cancelError.value = '请填写取消原因，便于相关成员了解计划调整'
    return
  }
  cancelSaving.value = true
  cancelError.value = ''
  try {
    const updated = await itemsApi.cancelItem(item.value.id, {
      reason,
      downstreamAction: cancelDownstream.value,
    })
    item.value = updated
    cancelOpen.value = false
    if (updated?.downstreamAction === 'retain') {
      notifySuccess('事项已取消；历史依赖已保留，下游开始前仍需处理该依赖')
    } else {
      const count = Number(updated?.dependenciesDetached || 0)
      notifySuccess(count ? `事项已取消，已解除 ${count} 条下游依赖` : '事项已取消，仅保留查看历史')
    }
  } catch (error) {
    cancelError.value = error?.message || '取消事项失败'
  } finally {
    cancelSaving.value = false
  }
}

function openReopen() {
  if (!canReopen.value) return
  reopenReason.value = ''
  reopenError.value = ''
  reopenOpen.value = true
}

async function submitReopen() {
  if (!item.value || reopenSaving.value || !canReopen.value) return
  const reason = reopenReason.value.trim()
  if (!reason) {
    reopenError.value = '请填写重开原因，记录这次状态恢复'
    return
  }
  reopenSaving.value = true
  reopenError.value = ''
  try {
    const updated = await itemsApi.reopenItem(item.value.id, { reason })
    item.value = updated
    reopenOpen.value = false
    const unmet = Array.isArray(updated?.unmetDependencies) ? updated.unmetDependencies.length : 0
    if (unmet) {
      notifySuccess(`事项已重开为待开始；仍有 ${unmet} 项前置依赖未完成，开始前需先满足`)
    } else {
      notifySuccess('事项已重开为待开始，可重新安排处理')
    }
  } catch (error) {
    reopenError.value = error?.message || '重开事项失败'
  } finally {
    reopenSaving.value = false
  }
}

/* ---------- 阻塞 ---------- */
const blockOpen = ref(false)
const blockReason = ref('')
const blockWaitingOn = ref('')
const blockReleaseCondition = ref('')
const blockError = ref('')
const blockSaving = ref(false)
const unblockOpen = ref(false)
const unblockEvidence = ref('')
const unblockError = ref('')

function openBlock() {
  if (!item.value || !canWrite.value) return
  if (item.value.blocked) {
    unblockEvidence.value = ''
    unblockError.value = ''
    unblockOpen.value = true
    return
  }
  blockReason.value = ''
  blockWaitingOn.value = ''
  blockReleaseCondition.value = ''
  blockError.value = ''
  blockOpen.value = true
}

async function submitBlock() {
  if (!canWrite.value) return
  const reason = blockReason.value.trim()
  if (!reason) {
    blockError.value = '请填写阻塞原因'
    return
  }
  const releaseCondition = blockReleaseCondition.value.trim()
  if (!releaseCondition) {
    blockError.value = '请填写解除条件'
    return
  }
  blockSaving.value = true
  try {
    const payload = { reason, releaseCondition }
    if (blockWaitingOn.value.trim()) payload.waitingOn = blockWaitingOn.value.trim()
    await itemsApi.blockItem(item.value.id, payload)
    blockOpen.value = false
    await refreshItem()
    notifySuccess('已登记阻塞')
  } catch (error) {
    blockError.value = error?.message || '登记阻塞失败'
  } finally {
    blockSaving.value = false
  }
}

async function submitUnblock() {
  if (!item.value || blockSaving.value || !canWrite.value) return
  const evidence = unblockEvidence.value.trim()
  if (!evidence) {
    unblockError.value = '请填写解除依据'
    return
  }
  blockSaving.value = true
  try {
    await itemsApi.unblockItem(item.value.id, { evidence })
    unblockOpen.value = false
    await refreshItem()
    notifySuccess('阻塞已解除')
  } catch (error) {
    unblockError.value = error?.message || '解除阻塞失败'
  } finally {
    blockSaving.value = false
  }
}

/* ---------- 提交成果 ---------- */
const deliverOpen = ref(false)
const deliverForm = ref({ name: '', notes: '' })
const deliverError = ref('')
const deliverSaving = ref(false)
const deliverFileInput = ref(null)
const deliverFile = ref(null)
const downloadingId = ref('')
const downloadError = ref('')
const MAX_DELIVERABLE_BYTES = 20 * 1024 * 1024

function onDeliverFileChange(event) {
  deliverFile.value = event.target.files?.[0] || null
  deliverError.value = ''
  if (deliverFile.value && !deliverForm.value.name.trim()) {
    deliverForm.value.name = deliverFile.value.name
  }
}

function closeDeliver() {
  if (deliverSaving.value) return
  deliverOpen.value = false
}

function openDeliver() {
  if (!canWrite.value) return
  deliverForm.value = { name: '', notes: '' }
  deliverFile.value = null
  deliverError.value = ''
  deliverOpen.value = true
}

async function submitDeliverable() {
  if (!canWrite.value) return
  const name = deliverForm.value.name.trim()
  if (!name) {
    deliverError.value = '请填写成果名称'
    return
  }
  const file = deliverFile.value
  if (!file) {
    deliverError.value = '请选择要上传的成果文件'
    return
  }
  if (!file.size) {
    deliverError.value = '不能上传空文件'
    return
  }
  if (file.size > MAX_DELIVERABLE_BYTES) {
    deliverError.value = '成果文件不能超过 20 MB'
    return
  }
  if (name.length > 200) {
    deliverError.value = '成果名称不能超过 200 个字符'
    return
  }
  if (deliverForm.value.notes.trim().length > 2000) {
    deliverError.value = '成果说明不能超过 2000 个字符'
    return
  }
  deliverSaving.value = true
  try {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('name', name)
    if (deliverForm.value.notes.trim()) formData.append('notes', deliverForm.value.notes.trim())
    const created = await itemsApi.uploadDeliverable(item.value.id, formData)
    deliverOpen.value = false
    deliverFile.value = null
    await refreshItem()
    tab.value = 'files'
    notifySuccess(`已提交成果 ${created?.version || ''}（${created?.fileName || file.name}）`)
  } catch (error) {
    deliverError.value = error?.message || '提交成果失败'
  } finally {
    deliverSaving.value = false
  }
}

async function downloadDeliverableFile(deliverable) {
  if (!deliverable?.hasFile || downloadingId.value) return
  downloadingId.value = deliverable.id
  downloadError.value = ''
  try {
    const { blob, fileName } = await itemsApi.downloadDeliverable(deliverable.id)
    const downloadName = fileName || deliverable.fileName || '成果附件'
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = downloadName
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    notifySuccess(`已开始下载 ${downloadName}`)
  } catch (error) {
    downloadError.value = error?.message || '下载成果附件失败'
    notifyError(downloadError.value)
  } finally {
    downloadingId.value = ''
  }
}

/* ---------- 依赖 ---------- */
const depOpen = ref(false)
const depCandidates = ref([])
const depSelected = ref('')
const depError = ref('')
const depSaving = ref(false)

async function openDep() {
  if (!item.value || !canWrite.value) return
  depSelected.value = ''
  depError.value = ''
  depOpen.value = true
  try {
    const data = await itemsApi.listItems({ projectId: item.value.projectId, pageSize: 200 })
    const existing = new Set((item.value.dependsOn || []).map(depId))
    depCandidates.value = (data?.items || []).filter(
      (candidate) => candidate.id !== item.value.id && !existing.has(candidate.id),
    )
  } catch (error) {
    depCandidates.value = []
    depError.value = error?.message || '加载可依赖事项失败'
  }
}

async function submitDependency() {
  if (!canWrite.value) return
  if (!depSelected.value) {
    depError.value = '请选择要依赖的事项'
    return
  }
  depSaving.value = true
  try {
    await itemsApi.addDependency(item.value.id, { dependsOnItemId: depSelected.value })
    depOpen.value = false
    await refreshItem()
    notifySuccess('已新增依赖')
  } catch (error) {
    depError.value = error?.message || '新增依赖失败'
  } finally {
    depSaving.value = false
  }
}

async function removeDependency(ref) {
  const dependsOnItemId = depId(ref)
  if (!dependsOnItemId || depSaving.value || !canWrite.value) return
  depSaving.value = true
  try {
    await itemsApi.removeDependency(item.value.id, { dependsOnItemId })
    await refreshItem()
    notifySuccess('已移除依赖')
  } finally {
    depSaving.value = false
  }
}

/* ---------- 申请变更 ---------- */
const changeOpen = ref(false)
const changeForm = ref({ title: '', reason: '', dueDate: '', stageId: '' })
const changeError = ref('')
const changeSaving = ref(false)

function openChange() {
  if (!canWrite.value) return
  changeForm.value = {
    title: `调整「${item.value?.title || ''}」的计划`,
    reason: '',
    dueDate: item.value?.dueDate ? String(item.value.dueDate).slice(0, 10) : '',
    stageId: '',
  }
  changeError.value = ''
  changeOpen.value = true
}

async function submitChange() {
  if (!canWrite.value) return
  const reason = changeForm.value.reason.trim()
  if (!reason) {
    changeError.value = '请填写变更原因'
    return
  }
  if (!changeForm.value.title.trim()) {
    changeError.value = '请填写变更标题'
    return
  }
  changeSaving.value = true
  try {
    const affected = { itemId: item.value.id }
    if (changeForm.value.dueDate) affected.dueDate = changeForm.value.dueDate
    if (changeForm.value.stageId) affected.stageId = changeForm.value.stageId
    await changesApi.createChange({
      projectId: item.value.projectId,
      title: changeForm.value.title.trim(),
      reason,
      items: [affected],
    })
    changeOpen.value = false
    await reloadChanges()
    tab.value = 'changes'
    notifySuccess('变更申请已提交，等待审批')
  } catch (error) {
    changeError.value = error?.message || '提交变更申请失败'
  } finally {
    changeSaving.value = false
  }
}

/* ---------- AI 协作委派（FR-13） ---------- */
const itemDelegations = ref([])
const itemAgents = ref([])
const canManageLifecycle = computed(
  () => !!project.value && project.value.role !== 'viewer' && project.value.status !== 'archived',
)
const isCancelled = computed(() => item.value?.status === 'cancelled')
const canWrite = computed(() => canManageLifecycle.value && !isCancelled.value)
const canCancel = computed(
  () => canManageLifecycle.value && ['todo', 'doing'].includes(item.value?.status),
)
const canReopen = computed(() => canManageLifecycle.value && item.value?.status === 'done')
const canEditItemResources = computed(() => itemResourcesCanEdit.value && canWrite.value)

/* ---------- FR-03 事项编辑与层级 ---------- */
const projectItems = ref([])
const editOpen = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editItemsLoading = ref(false)
const editForm = ref({
  title: '',
  type: 'task',
  description: '',
  stageId: '',
  parentId: '',
  ownerId: '',
  reviewerId: '',
  dueDate: '',
  tagsText: '',
})
const EDIT_TYPES = [
  { value: 'task', label: '任务' },
  { value: 'issue', label: '问题' },
  { value: 'milestone', label: '里程碑' },
  { value: 'decision', label: '决策' },
]
const editMemberRows = computed(() =>
  (project.value?.members || []).filter((m) => m && m.user),
)
const editOwnerCandidates = computed(() => {
  const list = editMemberRows.value.filter((m) => m.role !== 'viewer')
  const current = item.value?.ownerId || item.value?.owner?.id
  if (current && !list.some((m) => m.user.id === current)) {
    const existing = editMemberRows.value.find((m) => m.user.id === current)
    if (existing) return [existing, ...list]
  }
  return list
})
const editDescendantIds = computed(() => {
  const ids = new Set()
  if (!item.value?.id) return ids
  ids.add(item.value.id)
  let changed = true
  while (changed) {
    changed = false
    for (const row of projectItems.value) {
      if (row.parentId && ids.has(row.parentId) && !ids.has(row.id)) {
        ids.add(row.id)
        changed = true
      }
    }
  }
  return ids
})
const editParentCandidates = computed(() => {
  const list = projectItems.value.filter((row) => !editDescendantIds.value.has(row.id))
  // 列表加载异常时仍保留当前上级，避免下拉丢失现值导致误清空。
  const current = item.value?.parent
  if (current && !list.some((row) => row.id === current.id)) list.unshift(current)
  return list
})
const childDoneCount = computed(
  () => (item.value?.children || []).filter((child) => child.status === 'done').length,
)

async function openEdit() {
  if (!canWrite.value) return
  const current = item.value
  if (!current) return
  editForm.value = {
    title: current.title || '',
    type: ['task', 'issue', 'milestone', 'decision'].includes(current.type) ? current.type : 'task',
    description: current.description || '',
    stageId: current.stageId || '',
    parentId: current.parentId || '',
    // 详情 DTO 的负责人/验收人只返回嵌套对象（owner/reviewer），没有扁平的 id 字段。
    ownerId: current.ownerId || current.owner?.id || '',
    reviewerId: current.reviewerId || current.reviewer?.id || '',
    dueDate: current.dueDate ? String(current.dueDate).slice(0, 10) : '',
    tagsText: (current.tags || []).join(', '),
  }
  editError.value = ''
  editOpen.value = true
  editItemsLoading.value = true
  try {
    // 上级候选需要完整的项目事项树来排除全部后代；列表接口每页上限 200，逐页取全。
    const collected = []
    let page = 1
    let total = Infinity
    while (collected.length < total && page <= 50) {
      const data = await itemsApi.listItems({ projectId: current.projectId, page, pageSize: 200 })
      const batch = Array.isArray(data?.items) ? data.items : []
      total = Number(data?.total ?? batch.length)
      collected.push(...batch)
      if (!batch.length) break
      page += 1
    }
    projectItems.value = collected
  } catch {
    // 列表仅用于选择上级；加载失败不阻断其他字段编辑，当前上级仍可保留。
    projectItems.value = []
  } finally {
    editItemsLoading.value = false
  }
}

function closeEdit() {
  if (editSaving.value) return
  editOpen.value = false
  editError.value = ''
}

async function submitEdit() {
  if (!item.value || editSaving.value) return
  const form = editForm.value
  const title = form.title.trim()
  if (!title) {
    editError.value = '请填写事项标题'
    return
  }
  if (!form.ownerId) {
    editError.value = '请选择负责人'
    return
  }
  const tags = [...new Set(
    String(form.tagsText || '')
      .split(/[,，\n]+/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  )]
  if (tags.length > 20) {
    editError.value = '标签最多 20 个'
    return
  }
  if (tags.some((tag) => tag.length > 50)) {
    editError.value = '单个标签最多 50 个字符'
    return
  }
  editSaving.value = true
  editError.value = ''
  try {
    const updated = await itemsApi.updateItem(item.value.id, {
      title,
      type: form.type,
      description: form.description.trim(),
      stageId: form.stageId || null,
      parentId: form.parentId || null,
      ownerId: form.ownerId,
      reviewerId: form.reviewerId || null,
      dueDate: form.dueDate || null,
      tags,
    })
    item.value = updated
    editOpen.value = false
    notifySuccess('事项已更新')
  } catch (error) {
    editError.value = error?.message || '保存事项失败'
  } finally {
    editSaving.value = false
  }
}

const activeDelegation = computed(
  () => itemDelegations.value.find((d) => d.status === 'pending' || d.status === 'accepted') || null,
)
const delegationHistory = computed(() =>
  itemDelegations.value
    .filter((d) => d.status === 'completed' || d.status === 'returned')
    .slice()
    .reverse(),
)
const delegateAgents = computed(() =>
  itemAgents.value.filter((a) => (a.accessScope || 'project') === 'project'),
)
const DELEG_STATUS = {
  pending: { pill: 'pending', label: '待接受' },
  accepted: { pill: 'doing', label: '进行中' },
  completed: { pill: 'approved', label: '已完成' },
  returned: { pill: 'rejected', label: '已退回' },
}
const DELEG_ACTION = {
  delegated: '发起委派',
  accepted: '接受委派',
  completed: '完成委派',
  returned: '退回委派',
}

async function loadDelegations(projectId, itemId) {
  if (!projectId || !itemId) {
    itemDelegations.value = []
    itemAgents.value = []
    return
  }
  const [dRes, aRes] = await Promise.allSettled([
    agentsApi.listProjectDelegations(projectId, { itemId }),
    agentsApi.listProjectAgents(projectId),
  ])
  if (item.value?.id !== itemId) return
  itemDelegations.value =
    dRes.status === 'fulfilled' && Array.isArray(dRes.value?.items) ? dRes.value.items : []
  itemAgents.value =
    aRes.status === 'fulfilled' && Array.isArray(aRes.value?.items) ? aRes.value.items : []
}

async function reloadDelegations() {
  if (!item.value?.projectId || !item.value?.id) return
  await loadDelegations(item.value.projectId, item.value.id)
}

function agentNameOf(agentId, fallback = 'AI 成员') {
  const found = itemAgents.value.find((a) => a.id === agentId)
  return found?.name || fallback
}

/* 发起委派弹层 */
const delegateOpen = ref(false)
const delegateAgentId = ref('')
const delegateNote = ref('')
const delegateError = ref('')
const delegateFieldErrors = ref({})
const delegateSaving = ref(false)
const selectedDelegateAgent = computed(
  () => delegateAgents.value.find((a) => a.id === delegateAgentId.value) || null,
)

function openDelegate() {
  if (!canWrite.value || activeDelegation.value) return
  delegateAgentId.value = delegateAgents.value.length === 1 ? delegateAgents.value[0].id : ''
  delegateNote.value = ''
  delegateError.value = ''
  delegateFieldErrors.value = {}
  delegateSaving.value = false
  delegateOpen.value = true
}

function closeDelegate() {
  if (delegateSaving.value) return
  delegateOpen.value = false
}

function workloadOf(agent) {
  const stats = agent?.delegationStats || {}
  return (stats.pending || 0) + (stats.accepted || 0)
}

async function submitDelegate() {
  if (delegateSaving.value || !item.value?.id || !canWrite.value) return
  delegateError.value = ''
  delegateFieldErrors.value = {}
  if (!delegateAgentId.value) {
    delegateFieldErrors.value = { agentId: '请选择要委派的 AI 成员' }
    return
  }
  const note = delegateNote.value.trim()
  if (note.length > 500) {
    delegateFieldErrors.value = { note: '委派说明不能超过 500 个字符' }
    return
  }
  const body = { agentId: delegateAgentId.value }
  if (note) body.note = note
  delegateSaving.value = true
  try {
    await itemsApi.delegateItem(item.value.id, body)
    delegateOpen.value = false
    notifySuccess(`已委派给 ${agentNameOf(delegateAgentId.value)}，等待对方接受`)
    await Promise.allSettled([refreshItem(), reloadDelegations()])
  } catch (error) {
    const details = Array.isArray(error?.details) ? error.details : []
    const map = {}
    for (const d of details) {
      if (d?.path && !map[d.path]) map[d.path] = d.message || '填写有误'
    }
    if (Object.keys(map).length) {
      delegateFieldErrors.value = map
    } else if (error?.status === 409 || error?.status === 403) {
      delegateOpen.value = false
      if (error?.status === 409) await Promise.allSettled([refreshItem(), reloadDelegations()])
    } else {
      delegateError.value = error?.message || '发起委派失败，请稍后重试'
    }
  } finally {
    delegateSaving.value = false
  }
}

/* 退回委派 / 确认交付完成 */
const delegAction = ref(null)
const delegAccepting = ref(false)

/** 接受当前待接受的委派：负责人/成员可代为接受，让事项进入处理中后才能标记完成。 */
async function acceptActiveDelegation() {
  const d = activeDelegation.value
  if (!canWrite.value || !d || d.status !== 'pending' || delegAccepting.value) return
  delegAccepting.value = true
  try {
    await agentsApi.acceptDelegation(d.id, {})
    notifySuccess('已接受委派，可开始处理并在交付后标记完成')
    await Promise.allSettled([refreshItem(), reloadDelegations()])
  } catch (error) {
    const stale =
      error?.status === 409 || error?.code === 'delegation_not_found' || error?.status === 404
    notifyError(error?.message || '接受委派失败')
    if (stale) await Promise.allSettled([refreshItem(), reloadDelegations()])
  } finally {
    delegAccepting.value = false
  }
}

function openDelegAction(mode, delegation) {
  if (!canWrite.value || !delegation) return
  if (mode === 'complete' && delegation.status !== 'accepted') return
  if (mode === 'return' && delegation.status !== 'pending' && delegation.status !== 'accepted') return
  delegAction.value = { mode, target: delegation, note: '', error: '', saving: false }
}

function closeDelegAction() {
  if (delegAction.value?.saving) return
  delegAction.value = null
}

async function confirmDelegAction() {
  const act = delegAction.value
  if (!act || act.saving || !canWrite.value) return
  const note = String(act.note || '').trim()
  if (note.length > 500) {
    act.error = '说明不能超过 500 个字符'
    return
  }
  act.saving = true
  act.error = ''
  try {
    if (act.mode === 'return') {
      await agentsApi.returnDelegation(act.target.id, note ? { reason: note } : {})
    } else {
      await agentsApi.completeDelegation(act.target.id, note ? { note } : {})
    }
    delegAction.value = null
    notifySuccess(
      act.mode === 'return' ? '已退回委派，负责人已交还发起人' : '已确认委派完成，已通知发起人',
    )
    await Promise.allSettled([refreshItem(), reloadDelegations()])
  } catch (error) {
    const stale =
      error?.status === 409 || error?.code === 'delegation_not_found' || error?.status === 404
    if (stale) {
      delegAction.value = null
      await Promise.allSettled([refreshItem(), reloadDelegations()])
    } else {
      act.error = error?.message || (act.mode === 'return' ? '退回委派失败' : '确认完成失败')
    }
  } finally {
    if (delegAction.value) delegAction.value.saving = false
  }
}

onMounted(loadItem)
watch(() => route.params.itemId, loadItem)
</script>

<template>
  <div class="page detail">
    <ArchivedNotice :project="project" />
    <div v-if="loading && !item" class="panel state-panel">
      <Icon name="clock" :size="18" />
      正在加载事项…
    </div>
    <div v-else-if="loadError" class="panel state-panel state-panel--error">
      <Icon name="block" :size="18" />
      <span>{{ loadError }}</span>
      <router-link to="/board" class="btn btn--sm">返回事项板</router-link>
    </div>

    <template v-else-if="item">
    <!-- 标题区 -->
    <header class="d-head">
      <div class="dh-left">
        <div class="dh-line">
          <span class="dh-code num">{{ item.code }}</span>
          <span class="dh-type" :class="typeClass">
            {{ typeLabel }}
          </span>
          <StatusPill :status="item.status" dot />
          <StatusPill v-if="item.blocked" status="block" />
          <i class="sep" />
          <span class="dh-path">
            {{ projectName }} <i>/</i> {{ stageLabel }}阶段
          </span>
        </div>
        <h1 class="dh-title">{{ item.title }}</h1>
        <div class="dh-meta">
          <span class="dm-item">
            <PersonAvatar :name="ownerName" :size="22" />
            负责人 <b>{{ ownerName }}</b>
          </span>
          <i class="sep" />
          <span class="dm-item">
            协作者
            <span class="avatars">
              <PersonAvatar v-for="c in item.collaborators" :key="c.id" :name="personName(c)" :size="22" />
            </span>
            {{ item.collaborators?.length || 0 }} 人
          </span>
          <i class="sep" />
          <span class="dm-item">
            <Icon name="calendar" :size="13" />
            计划 {{ fmtDate(item.dueDate) }}
          </span>
          <i class="sep" />
          <span class="dm-item">
            <Icon name="users" :size="13" />
            验收人 {{ reviewerName }}
          </span>
        </div>
      </div>

      <div v-if="canWrite" class="dh-actions">
        <button class="btn btn--sm dh-edit-btn" @click="openEdit">
          <Icon name="edit" :size="13" />
          编辑事项
        </button>
        <button v-if="canCancel" class="btn btn--sm dh-lifecycle-btn" @click="openCancel">
          <Icon name="x" :size="13" />
          取消事项
        </button>
        <button v-if="canReopen" class="btn btn--sm dh-reopen-btn" @click="openReopen">
          <Icon name="refresh" :size="13" />
          重开事项
        </button>
        <button class="btn btn--sm" :disabled="blockSaving" @click="openBlock">
          <Icon name="flag" :size="13" />
          {{ item.blocked ? '解除阻塞' : '登记阻塞' }}
        </button>
        <button class="btn btn--sm" @click="openChange">
          <Icon name="edit" :size="13" />
          申请变更
        </button>
        <button class="btn btn--primary btn--sm" @click="openDeliver">
          <Icon name="download" :size="13" />
          提交成果
        </button>
      </div>
      <span v-else-if="isCancelled" class="dh-readonly dh-readonly--cancelled">
        <Icon name="lock" :size="12" />已取消 · 只读
      </span>
      <span v-else class="dh-readonly"><Icon name="lock" :size="12" />只读视图</span>
    </header>

    <div v-if="isCancelled" class="life-banner life-banner--cancelled" role="status">
      <Icon name="block" :size="15" />
      <div class="life-copy">
        <b>事项已取消，仅保留只读历史</b>
        <span>
          取消原因：{{ item.cancelReason || '未记录' }} · 由
          {{ personName(item.cancelledBy, '未知成员') }} 于 {{ fmtDateTime(item.cancelledAt) }} 操作。
          验收条件、交付成果与贡献记录仍可查看；不能继续推进状态、登记阻塞、勾选验收、追加成果或调整依赖。
        </span>
      </div>
    </div>
    <div
      v-else-if="item.status === 'todo' && item.unmetDependencies?.length"
      class="life-banner life-banner--wait"
      role="status"
    >
      <Icon name="clock" :size="15" />
      <div class="life-copy">
        <b>还有 {{ item.unmetDependencies.length }} 项前置依赖未完成</b>
        <span>事项已恢复为待开始；需要先完成前置事项，才能进入处理中。</span>
      </div>
    </div>

    <div class="d-cols">
      <!-- 主列 -->
      <div class="d-main scroll-y">
        <nav class="tabs d-tabs">
          <button
            v-for="t in tabs"
            :key="t.key"
            class="tab"
            :class="{ 'is-active': tab === t.key }"
            @click="tab = t.key"
          >
            {{ t.label }}
            <i v-if="t.count" class="tab-count">{{ t.count }}</i>
          </button>
        </nav>

        <template v-if="tab === 'overview'">
          <!-- 目标与背景 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">目标与背景</h3>
              <span class="panel-note">负责人维护</span>
            </header>
            <div class="panel-body">
              <p class="prose">{{ item.description || '尚未填写背景说明。' }}</p>
              <div v-if="item.tags?.length" class="tags-row">
                <span v-for="tag in item.tags" :key="tag" class="tag">{{ tag }}</span>
              </div>
            </div>
          </section>

          <!-- 验收条件 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">验收条件</h3>
              <div class="acc-head-tools">
                <span class="panel-note">{{ doneCount }} / {{ item.acceptance?.length || 0 }} 已满足</span>
                <button
                  v-if="canWrite"
                  type="button"
                  class="btn btn--sm btn--ghost acc-manage-btn"
                  data-action="manage-acceptance"
                  :disabled="statusSaving"
                  @click="openAcceptanceManager"
                >
                  <Icon name="edit" :size="13" />
                  管理验收条件
                </button>
              </div>
            </header>
            <div class="panel-body">
              <div class="acc-bar">
                <div class="bar"><i :style="{ width: accPct + '%' }" /></div>
                <span class="num">{{ accPct }}%</span>
              </div>
              <ul class="acc-list">
                <li
                  v-for="a in item.acceptance"
                  :key="a.id || a.text"
                  :class="{ 'is-done': a.done, 'is-saving': savingAcc === (a.id || a.text), 'is-readonly': !canWrite }"
                  :role="canWrite ? 'button' : undefined"
                  :tabindex="canWrite ? 0 : undefined"
                  @click="toggleAcceptance(a)"
                  @keydown.enter.prevent="toggleAcceptance(a)"
                  @keydown.space.prevent="toggleAcceptance(a)"
                >
                  <span class="acc-check"><Icon name="check" :size="12" /></span>
                  <span class="acc-txt">{{ a.text }}</span>
                  <span class="acc-flag">{{ a.done ? '已满足' : '待验证' }}</span>
                </li>
              </ul>
              <div class="note note--info acc-note">
                <Icon name="lock" :size="14" />
                <span v-if="canWrite">点击验收条件即可勾选/取消；使用「管理验收条件」可新增、修改、删除或调整顺序，已满足的状态会保留。</span>
                <span v-else>当前为只读视图，验收结果仅可查看，不能勾选、取消或编辑。</span>
              </div>
            </div>
          </section>

          <!-- 讨论 -->
          <section class="panel">
            <header class="panel-head">
              <h3 class="panel-title">项目讨论</h3>
              <router-link to="/discussions" class="panel-note panel-link">进入讨论区 →</router-link>
            </header>
            <div class="panel-body panel-body--flush">
              <article v-for="d in projectDiscussions" :key="d.id" class="msg">
                <PersonAvatar :name="personName(d.author)" :size="28" />
                <div class="msg-main">
                  <div class="msg-top">
                    <b>{{ personName(d.author) }}</b>
                    <span class="muted-3">{{ fmtDateTime(d.updatedAt) }}</span>
                    <StatusPill class="msg-pill" :status="d.status === 'closed' ? 'closed' : 'open'" />
                  </div>
                  <p class="msg-txt">{{ d.title }}</p>
                  <div class="msg-foot">
                    <router-link class="msg-act" to="/discussions">查看讨论</router-link>
                    <span class="msg-hint">{{ d.messageCount }} 条消息</span>
                  </div>
                </div>
              </article>

              <div v-if="!projectDiscussions.length" class="empty">
                <Icon name="chat" :size="20" />
                还没有项目讨论，去讨论区发起第一条。
              </div>
            </div>
          </section>
        </template>

        <!-- 资料 -->
          <template v-else-if="tab === 'files'">
          <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">关联资料</h3>
            <button v-if="canWrite" class="btn btn--sm btn--ghost" @click="openDeliver">
              <Icon name="plus" :size="13" />提交成果
            </button>
          </header>
          <div class="panel-body panel-body--flush">
            <div
              v-for="d in item.deliverables"
              :key="d.id || d.version"
              class="file-row"
              :data-deliverable-id="d.id || undefined"
            >
              <span class="file-kind">{{ d.version }}</span>
              <div class="file-main">
                <div class="file-name">{{ d.name }}</div>
                <div class="file-meta">
                  {{ personName(d.uploadedBy, '—') }} 提交于 {{ fmtDateTime(d.uploadedAt) }}
                  <template v-if="d.size"> · {{ d.size }}</template>
                  <template v-if="d.notes"> · {{ d.notes }}</template>
                </div>
                <div v-if="d.hasFile" class="file-attach">
                  <Icon name="file" :size="13" />
                  <span class="file-attach-name">{{ d.fileName }}</span>
                  <span class="file-attach-size">{{ d.fileSize }} B</span>
                  <button
                    type="button"
                    class="btn btn--sm btn--ghost file-download-btn"
                    data-action="download-deliverable"
                    :disabled="downloadingId === d.id"
                    @click="downloadDeliverableFile(d)"
                  >
                    {{ downloadingId === d.id ? '下载中…' : '下载附件' }}
                  </button>
                </div>
                <span v-else class="file-legacy">仅元数据记录，无附件文件</span>
              </div>
              <StatusPill
                :status="deliverableStatus(d.status).status"
                :label="deliverableStatus(d.status).label"
              />
            </div>
            <div v-if="!item.deliverables?.length" class="empty">
              <Icon name="file" :size="20" />
              尚未提交成果
            </div>
            <p v-if="downloadError" class="form-error file-download-error" role="alert">{{ downloadError }}</p>
            </div>
          </section>
          <section class="panel ir-panel">
            <header class="panel-head">
              <h3 class="panel-title">
                引用资料
                <span class="ir-count num">{{ itemResources.length }}</span>
              </h3>
              <button
                v-if="canEditItemResources"
                type="button"
                class="btn btn--sm btn--ghost ir-add-btn"
                :disabled="resLinkLoading"
                @click="resLinkOpen ? closeResLink() : openResLink()"
              >
                <Icon :name="resLinkOpen ? 'x' : 'plus'" :size="13" />
                {{ resLinkOpen ? '收起' : '引用资料' }}
              </button>
            </header>
            <div class="panel-body panel-body--flush">
              <div v-if="resLinkOpen" class="ir-picker">
                <div class="ir-picker-head">
                  <span>从项目资料库选择要引用的资料</span>
                  <button
                    type="button"
                    class="ir-picker-close"
                    aria-label="关闭引用资料"
                    :disabled="resLinkSaving"
                    @click="closeResLink"
                  >
                    <Icon name="x" :size="13" />
                  </button>
                </div>
                <p v-if="resLinkLoading && !projectResources.length" class="ir-picker-note">
                  正在加载项目资料…
                </p>
                <p v-else-if="resLinkError && !resAvailable.length" class="ir-picker-error" role="alert">
                  <Icon name="alert" :size="13" /> {{ resLinkError }}
                </p>
                <p v-else-if="!projectResources.length" class="ir-picker-note">
                  项目资料库还没有资料，<router-link :to="`/project/${item.projectId}/resources`">去添加一份</router-link>。
                </p>
                <p v-else-if="!resAvailable.length" class="ir-picker-note">
                  项目里的资料都已引用。
                  <router-link :to="`/project/${item.projectId}/resources`">打开资料库</router-link>
                </p>
                <form v-else class="ir-form" @submit.prevent="submitResLink">
                  <label class="field">
                    <span class="label">选择资料</span>
                    <select v-model="resPickId" class="field ir-select" name="item-resource-pick">
                      <option value="">请选择一份资料…</option>
                      <option v-for="r in resAvailable" :key="r.id" :value="r.id">
                        {{ resKindMeta(r.kind).label }} · {{ r.title }}
                      </option>
                    </select>
                  </label>
                  <label class="field">
                    <span class="label">引用说明 <span class="ir-optional">（可选）</span></span>
                    <input
                      v-model="resPickContext"
                      class="field"
                      name="item-resource-context"
                      maxlength="500"
                      placeholder="说明这份资料与当前事项的关系，如：验收依据、排障参考…"
                    />
                  </label>
                  <p v-if="resLinkError" class="ir-picker-error" role="alert">
                    <Icon name="alert" :size="13" /> {{ resLinkError }}
                  </p>
                  <div class="ir-form-actions">
                    <button type="button" class="btn btn--sm" :disabled="resLinkSaving" @click="closeResLink">
                      取消
                    </button>
                    <button type="submit" class="btn btn--primary btn--sm ir-submit-btn" :disabled="resLinkSaving">
                      {{ resLinkSaving ? '引用中…' : '确认引用' }}
                    </button>
                  </div>
                </form>
              </div>
              <div v-if="itemResourcesError" class="ir-state ir-state--error" role="alert">
                <Icon name="alert" :size="16" />
                <span>{{ itemResourcesError }}</span>
                <button type="button" class="btn btn--sm btn--ghost" @click="loadItemResources(item.id)">
                  重试
                </button>
              </div>
              <div v-else-if="itemResourcesLoading && !itemResources.length" class="ir-state">
                <Icon name="clock" :size="16" /> 正在加载引用资料…
              </div>
              <template v-else-if="itemResources.length">
                <div
                  v-for="r in itemResources"
                  :key="r.linkId || r.id"
                  class="file-row ir-row"
                  :data-resource-id="r.id"
                >
                  <span class="file-kind ir-file-kind" :class="`ir-kind--${r.kind}`">
                    <Icon :name="resKindMeta(r.kind).icon" :size="15" />
                  </span>
                  <div class="file-main ir-main">
                    <router-link :to="`/resources/${r.id}`" class="ir-title-link">
                      <span class="file-name ir-name">{{ r.title }}</span>
                      <span class="ir-kind-label">{{ r.kindLabel || resKindMeta(r.kind).label }}</span>
                    </router-link>
                    <div v-if="r.context" class="ir-context">{{ r.context }}</div>
                    <div class="file-meta ir-meta">
                      {{ r.linkedBy?.name || '未知成员' }} 引用 · {{ fmtDateTime(r.linkedAt) }}
                    </div>
                  </div>
                  <button
                    v-if="canEditItemResources"
                    type="button"
                    class="btn btn--sm btn--ghost ir-unlink-btn"
                    :disabled="resUnlinkSaving === r.linkId"
                    @click="unlinkItemResource(r)"
                  >
                    {{ resUnlinkSaving === r.linkId ? '解除中…' : '解除引用' }}
                  </button>
                </div>
              </template>
              <div v-else class="ir-state ir-state--empty">
                <Icon name="link" :size="18" />
                <span>还没有引用资料。把资料库里的文档、决策记录或成果引用到事项，处理时随手可查。</span>
                <router-link
                  v-if="!canEditItemResources"
                  class="ir-library-link"
                  :to="`/project/${item.projectId}/resources`"
                >
                  打开项目资料库
                </router-link>
              </div>
            </div>
          </section>
          </template>

        <!-- 变更记录 -->
        <section v-else-if="tab === 'changes'" class="panel">
          <header class="panel-head">
            <h3 class="panel-title">变更记录</h3>
            <button v-if="canWrite" class="btn btn--sm btn--ghost" @click="openChange">
              <Icon name="plus" :size="13" />申请变更
            </button>
          </header>
          <div class="panel-body">
            <div v-for="c in relatedChanges" :key="c.id" class="change">
              <span class="ch-dot" :class="'ch-dot--' + changeStatus(c.status).status" />
              <div>
                <div class="ch-title">{{ c.title }}</div>
                <div class="ch-meta">
                  {{ c.code }} · {{ personName(c.applicant, '—') }} 于 {{ fmtDateTime(c.createdAt) }}
                  · {{ changeStatus(c.status).label }}
                  <template v-if="c.impact"> · {{ c.impact }}</template>
                </div>
                <div v-if="c.reason" class="ch-reason">原因：{{ c.reason }}</div>
                <div v-if="c.decisionReason" class="ch-reason">审批意见：{{ c.decisionReason }}</div>
              </div>
              <router-link class="ch-link" to="/changes">查看</router-link>
            </div>
            <div v-if="!relatedChanges.length" class="empty">
              <Icon name="edit" :size="20" />
              暂无与本事项相关的变更
            </div>
          </div>
        </section>

        <!-- 贡献记录 -->
        <section v-else class="panel">
          <header class="panel-head">
            <h3 class="panel-title">贡献记录</h3>
            <span class="panel-note">由系统事实汇总，成员确认</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="c in relatedContribs" :key="c.id" class="contrib-row">
              <PersonAvatar :name="personName(c.member, '—')" :size="28" />
              <div class="cr-main">
                <div class="cr-name">{{ personName(c.member, '—') }}</div>
                <div class="cr-kind">
                  {{ (c.types || []).join(' / ') || '贡献' }} · {{ (c.evidence || []).reduce((n, e) => n + (e.count || 0), 0) }} 次
                </div>
              </div>
              <StatusPill
                :status="contribStatus(c.status).status"
                :label="contribStatus(c.status).label"
              />
            </div>
            <div v-if="!relatedContribs.length" class="empty">
              <Icon name="users" :size="20" />
              暂无与该事项关联的贡献记录
            </div>
          </div>
        </section>
      </div>

      <!-- 右栏 -->
      <aside class="d-side scroll-y">
        <!-- 位置 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">位置</h3>
            <router-link
              class="btn btn--sm btn--ghost"
              :to="{ name: 'board', params: { projectId: item.projectId } }"
            >
              在事项板查看
            </router-link>
          </header>
          <div class="panel-body">
            <div class="loc">
              <div class="loc-row">
                <span class="kv-k">项目</span>
                <span class="kv-v">{{ projectName }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">阶段</span>
                <span class="kv-v">{{ stageLabel }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">负责人</span>
                <span class="kv-v">{{ ownerName }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">排期</span>
                <span class="kv-v">{{ fmtDate(item.dueDate) }}</span>
              </div>
              <div class="loc-row">
                <span class="kv-k">创建时间</span>
                <span class="kv-v">{{ fmtDateTime(item.createdAt) }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- 事项层级（FR-03） -->
        <section class="panel hier-panel">
          <header class="panel-head">
            <h3 class="panel-title">事项层级</h3>
            <span v-if="item.children?.length" class="panel-note">
              {{ childDoneCount }}/{{ item.children.length }} 子事项完成
            </span>
          </header>
          <div class="panel-body">
            <div class="hier-block">
              <div class="hier-cap">上级事项</div>
              <router-link
                v-if="item.parent"
                :to="`/item/${item.parent.id}`"
                class="hier-link hier-parent"
              >
                <span class="hier-code num">{{ item.parent.code }}</span>
                <span class="hier-title">{{ item.parent.title }}</span>
                <span class="dep-state" :class="'dep-state--' + item.parent.status">
                  {{ STATE_TEXT[item.parent.status] || item.parent.status }}
                </span>
              </router-link>
              <span v-else class="hier-empty">顶层事项，没有上级</span>
            </div>

            <div class="hier-block">
              <div class="hier-cap">直接子事项 · {{ item.children?.length || 0 }}</div>
              <div v-if="item.children?.length" class="hier-list">
                <router-link
                  v-for="child in item.children"
                  :key="child.id"
                  :to="`/item/${child.id}`"
                  class="hier-link hier-child"
                >
                  <span class="hier-code num">{{ child.code }}</span>
                  <span class="hier-title">{{ child.title }}</span>
                  <span class="dep-state" :class="'dep-state--' + child.status">
                    {{ STATE_TEXT[child.status] || child.status }}
                  </span>
                </router-link>
              </div>
              <span v-else class="hier-empty">还没有子事项，可把相关工作拆到这里</span>
            </div>

            <router-link
              v-if="canWrite"
              class="btn btn--sm hier-add"
              :to="{
                name: 'board',
                params: { projectId: item.projectId },
                query: { new: '1', parent: item.id },
              }"
            >
              <Icon name="plus" :size="12" />
              新建子事项
            </router-link>
          </div>
        </section>

        <!-- AI 协作（FR-13） -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">AI 协作</h3>
            <router-link
              class="btn btn--sm btn--ghost"
              :to="{ path: '/agents', query: { project: item.projectId } }"
            >
              管理成员
            </router-link>
          </header>
          <div class="panel-body ad">
            <!-- 当前委派 -->
            <template v-if="activeDelegation">
              <div class="ad-current">
                <PersonAvatar
                  :name="activeDelegation.toAgent?.name || 'AI'"
                  :size="28"
                  :tone="activeDelegation.toAgent?.avatarColor || undefined"
                />
                <div class="ad-cur-main">
                  <div class="ad-cur-name">
                    <span>{{ activeDelegation.toAgent?.name || 'AI 成员' }}</span>
                    <StatusPill
                      :status="(DELEG_STATUS[activeDelegation.status] || {}).pill || 'draft'"
                      :label="(DELEG_STATUS[activeDelegation.status] || {}).label || activeDelegation.status"
                    />
                  </div>
                  <div class="ad-cur-meta">
                    {{ DELEG_ACTION[activeDelegation.action] || '委派' }} ·
                    {{ fmtDateTime(activeDelegation.updatedAt || activeDelegation.createdAt) }} ·
                    发起人 {{ activeDelegation.fromUser?.name || '—' }}
                  </div>
                </div>
              </div>
              <p v-if="activeDelegation.note" class="ad-note">{{ activeDelegation.note }}</p>
              <p class="ad-hint">
                {{
                  activeDelegation.status === 'pending'
                    ? '委派已发出，等待 AI 成员接受；项目负责人或成员可代为接受。'
                    : 'AI 成员正在处理这项委派，交付后可在这里确认完成。'
                }}
              </p>
              <div v-if="canWrite" class="ad-actions">
                <button
                  v-if="activeDelegation.status === 'pending'"
                  class="btn btn--sm btn--primary"
                  :disabled="delegAccepting"
                  @click="acceptActiveDelegation"
                >
                  <Icon name="check" :size="12" />{{ delegAccepting ? '接受中…' : '接受委派' }}
                </button>
                <button
                  v-if="activeDelegation.status === 'accepted'"
                  class="btn btn--sm btn--primary"
                  @click="openDelegAction('complete', activeDelegation)"
                >
                  <Icon name="check" :size="12" />标记完成
                </button>
                <button class="btn btn--sm" @click="openDelegAction('return', activeDelegation)">
                  退回委派
                </button>
              </div>
              <p v-else class="ad-hint ad-hint--muted">只读成员可以查看委派进度，不能操作。</p>
            </template>

            <!-- 未委派 -->
            <template v-else>
              <div v-if="!canWrite" class="ad-empty">
                当前事项未委派给 AI 成员。只读成员不能发起委派。
              </div>
              <div v-else-if="!delegateAgents.length" class="ad-empty">
                这个项目还没有可承接事项的 AI 成员。
                <router-link
                  class="ad-link"
                  :to="{ path: '/agents', query: { project: item.projectId } }"
                >
                  去配置 AI 成员
                </router-link>
              </div>
              <template v-else>
                <button class="btn btn--sm ad-delegate-btn" @click="openDelegate">
                  <Icon name="sparkle" :size="13" />委派给 AI 成员
                </button>
                <p class="ad-hint">
                  把事项交给 AI 成员承接，委派期间由该成员担任负责人，交付后由你确认完成。
                </p>
              </template>
            </template>

            <!-- 历史委派 -->
            <div v-if="delegationHistory.length" class="ad-history">
              <div class="ad-history-k">历史委派 · {{ delegationHistory.length }}</div>
              <div v-for="d in delegationHistory" :key="d.id" class="ad-hist-row">
                <div class="ad-hist-top">
                  <PersonAvatar
                    :name="d.toAgent?.name || 'AI'"
                    :size="20"
                    :tone="d.toAgent?.avatarColor || undefined"
                  />
                  <span class="ad-hist-name">{{ d.toAgent?.name || 'AI 成员' }}</span>
                  <StatusPill
                    :status="(DELEG_STATUS[d.status] || {}).pill || 'draft'"
                    :label="(DELEG_STATUS[d.status] || {}).label || d.status"
                  />
                  <span class="ad-hist-time">{{
                    fmtDateTime(d.updatedAt || d.createdAt)
                  }}</span>
                </div>
                <p class="ad-hist-line">
                  {{ DELEG_ACTION[d.action] || d.action }} · 发起人 {{ d.fromUser?.name || '—' }}
                </p>
                <p v-if="d.note" class="ad-hist-note">{{ d.note }}</p>
              </div>
            </div>
          </div>
        </section>

        <!-- 依赖与阻塞 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">依赖与阻塞</h3>
            <span class="panel-note">{{ item.dependsOn?.length || 0 }} 前置 / {{ item.downstream?.length || 0 }} 下游</span>
          </header>
          <div class="panel-body">
            <div class="dep-group">
              <div class="dep-cap-row">
                <span class="dep-cap">我依赖</span>
                <button v-if="canWrite" class="dep-add" :disabled="depSaving" @click="openDep">
                  <Icon name="plus" :size="11" />新增
                </button>
              </div>
              <div v-for="d in item.dependsOn" :key="depId(d)" class="dep-item dep-item--static">
                <router-link :to="`/item/${depId(d)}`" class="dep-link">
                  <span class="dep-code num">{{ depCode(d) }}</span>
                  <span class="dep-title">{{ depTitle(d) }}</span>
                  <span class="dep-state" :class="'dep-state--' + depStatus(d)">{{ depLabel(d) }}</span>
                </router-link>
                <button
                  v-if="canWrite"
                  class="dep-del"
                  title="移除依赖"
                  :disabled="depSaving"
                  @click="removeDependency(d)"
                >
                  <Icon name="x" :size="11" />
                </button>
              </div>
              <span v-if="!item.dependsOn?.length" class="dep-empty">暂无前置事项</span>
            </div>

            <div class="dep-group">
              <span class="dep-cap">依赖我</span>
              <router-link
                v-for="d in item.downstream || []"
                :key="depId(d)"
                :to="`/item/${depId(d)}`"
                class="dep-item"
              >
                <span class="dep-code num">{{ depCode(d) }}</span>
                <span class="dep-title">{{ depTitle(d) }}</span>
                <span class="dep-state" :class="'dep-state--' + depStatus(d)">{{ depLabel(d) }}</span>
              </router-link>
              <span v-if="!item.downstream?.length" class="dep-empty">暂无下游事项</span>
            </div>

            <div v-if="item.blocked" class="block-card">
              <div class="bc-top">
                <Icon name="block" :size="13" />
                当前阻塞
              </div>
              <p>{{ item.blockReason || '未填写阻塞原因' }}</p>
              <p v-if="item.waitingOn" class="bc-waiting">
                <span>等待</span>{{ item.waitingOn }}
              </p>
              <p v-if="item.releaseCondition" class="bc-release">
                <span>解除条件</span>{{ item.releaseCondition }}
              </p>
              <p v-else class="bc-release bc-release--missing"><span>解除条件</span>登记时未填写解除条件</p>
              <button v-if="canWrite" class="btn btn--sm" :disabled="blockSaving" @click="openBlock">解除阻塞</button>
            </div>
          </div>
        </section>

        <!-- 成果与验收 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">交付成果与验收</h3>
            <span class="panel-note">验收人 {{ reviewerName }}</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div
              v-for="d in item.deliverables"
              :key="d.id || d.version"
              class="dl-row"
              :data-deliverable-id="d.id || undefined"
            >
              <span class="dl-ver">{{ d.version }}</span>
              <div class="dl-main">
                <div class="dl-name">{{ d.name }}</div>
                <div class="dl-meta">
                  {{ personName(d.uploadedBy, '—') }} · {{ fmtDateTime(d.uploadedAt) }}
                  <template v-if="d.size"> · {{ d.size }}</template>
                </div>
                <div v-if="d.hasFile" class="file-attach">
                  <Icon name="file" :size="13" />
                  <span class="file-attach-name">{{ d.fileName }}</span>
                  <span class="file-attach-size">{{ d.fileSize }} B</span>
                  <button
                    type="button"
                    class="btn btn--sm btn--ghost file-download-btn"
                    data-action="download-deliverable"
                    :disabled="downloadingId === d.id"
                    @click="downloadDeliverableFile(d)"
                  >
                    {{ downloadingId === d.id ? '下载中…' : '下载附件' }}
                  </button>
                </div>
                <span v-else class="file-legacy">仅元数据记录，无附件文件</span>
              </div>
              <StatusPill
                :status="deliverableStatus(d.status).status"
                :label="deliverableStatus(d.status).label"
              />
            </div>
            <div v-if="!item.deliverables?.length" class="empty">
              <Icon name="file" :size="20" />
              尚未提交成果
            </div>
            <p v-if="downloadError" class="form-error file-download-error" role="alert">{{ downloadError }}</p>
          </div>
          <footer v-if="canWrite" class="dl-foot">
            <button class="btn btn--sm" :disabled="statusSaving" @click="openDeliver">提交成果</button>
            <template v-if="item.status === 'review'">
              <button class="btn btn--sm" :disabled="statusSaving" @click="openReject">退回</button>
              <button class="btn btn--sm btn--primary" :disabled="statusSaving" @click="acceptItem">
                通过验收
              </button>
            </template>
            <button
              v-else-if="item.status === 'doing'"
              class="btn btn--sm btn--primary"
              :disabled="statusSaving"
              @click="submitForReview"
            >
              提交验收
            </button>
            <button
              v-else-if="item.status === 'todo'"
              class="btn btn--sm btn--primary"
              data-action="start-item"
              :disabled="statusSaving"
              @click="startItem"
            >
              {{ statusSaving ? '处理中…' : '开始处理' }}
            </button>
          </footer>
        </section>

        <!-- 贡献 -->
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">贡献记录</h3>
            <span class="panel-note">{{ relatedContribs.length }} 人</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="c in relatedContribs" :key="c.id" class="mini-contrib">
              <PersonAvatar :name="personName(c.member, '—')" :size="22" />
              <span class="mc-name">{{ personName(c.member, '—') }}</span>
              <span class="mc-kind">{{ (c.types || []).join(' / ') || '贡献' }}</span>
              <StatusPill
                :status="contribStatus(c.status).status"
                :label="contribStatus(c.status).label"
              />
            </div>
            <div v-if="!relatedContribs.length" class="empty">
              <Icon name="users" :size="20" />
              暂无贡献记录
            </div>
          </div>
        </section>
      </aside>
    </div>

    <!-- 编辑事项弹层（FR-03） -->
    <div v-if="editOpen" class="modal-mask" @click.self="closeEdit">
      <div class="modal modal--edit-item" role="dialog" aria-modal="true" aria-label="编辑事项">
        <header class="mo-head">
          <h3>编辑事项 {{ item.code }}</h3>
          <button class="mo-x" aria-label="关闭" :disabled="editSaving" @click="closeEdit">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body edit-body">
          <div>
            <label class="label" for="edit-item-title">标题 <i class="edit-req">*</i></label>
            <input
              id="edit-item-title"
              v-model="editForm.title"
              class="field"
              maxlength="200"
              placeholder="一句话说明要交付什么"
            />
          </div>
          <div class="edit-grid">
            <div>
              <label class="label" for="edit-item-type">类型</label>
              <select id="edit-item-type" v-model="editForm.type" class="field">
                <option v-for="t in EDIT_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
              </select>
            </div>
            <div>
              <label class="label" for="edit-item-owner">负责人 <i class="edit-req">*</i></label>
              <select id="edit-item-owner" v-model="editForm.ownerId" class="field">
                <option v-for="m in editOwnerCandidates" :key="m.user.id" :value="m.user.id">
                  {{ m.user.name }}
                </option>
              </select>
            </div>
            <div>
              <label class="label" for="edit-item-reviewer">验收人</label>
              <select id="edit-item-reviewer" v-model="editForm.reviewerId" class="field">
                <option value="">未指定</option>
                <option v-for="m in editMemberRows" :key="m.user.id" :value="m.user.id">
                  {{ m.user.name }}
                </option>
              </select>
            </div>
            <div>
              <label class="label" for="edit-item-stage">阶段</label>
              <select id="edit-item-stage" v-model="editForm.stageId" class="field">
                <option value="">未分阶段</option>
                <option v-for="s in project?.stages || []" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div>
              <label class="label" for="edit-item-due">计划完成日期</label>
              <input id="edit-item-due" v-model="editForm.dueDate" class="field" type="date" />
            </div>
            <div>
              <label class="label" for="edit-item-parent">
                上级事项
                <small v-if="editItemsLoading" class="edit-hint">加载中…</small>
              </label>
              <select id="edit-item-parent" v-model="editForm.parentId" class="field">
                <option value="">无上级（顶层事项）</option>
                <option v-for="p in editParentCandidates" :key="p.id" :value="p.id">
                  {{ p.code }} · {{ p.title }}
                </option>
              </select>
            </div>
          </div>
          <div>
            <label class="label" for="edit-item-tags">标签</label>
            <input
              id="edit-item-tags"
              v-model="editForm.tagsText"
              class="field"
              placeholder="用逗号分隔，例如：前端，性能"
            />
            <p class="edit-hint">最多 20 个标签，每个不超过 50 个字符。</p>
          </div>
          <div>
            <label class="label" for="edit-item-desc">目标与背景</label>
            <textarea
              id="edit-item-desc"
              v-model="editForm.description"
              class="field"
              rows="5"
              maxlength="20000"
              placeholder="补充目标、约束、背景信息或交付标准"
            />
          </div>
          <p v-if="editError" class="form-error" role="alert">{{ editError }}</p>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>只能选择同一项目内的事项作为上级，且不能选择当前事项自己或它的下级。状态请使用页面上的状态操作推进。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="editSaving" @click="closeEdit">取消</button>
          <button class="btn btn--primary edit-submit" :disabled="editSaving" @click="submitEdit">
            {{ editSaving ? '保存中…' : '保存修改' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 管理验收条件弹层 -->
    <div v-if="accManageOpen" class="modal-mask" @click.self="closeAcceptanceManager">
      <div
        ref="accManageDialog"
        class="modal modal--acc-edit"
        role="dialog"
        aria-modal="true"
        aria-labelledby="acc-edit-title"
        tabindex="-1"
        @keydown.esc.stop="closeAcceptanceManager"
      >
        <header class="mo-head">
          <h3 id="acc-edit-title">管理验收条件 · {{ item.code }}</h3>
          <button
            type="button"
            class="mo-x"
            aria-label="关闭验收条件管理"
            data-action="close-acceptance-manager"
            :disabled="accManageSaving"
            @click="closeAcceptanceManager"
          >
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body acc-edit-body">
          <p class="acc-edit-help">
            保存时会按下列顺序整体提交。已有条件保留勾选状态；新增条件保存后为「待验证」，移除的条件会从列表中删除。
          </p>
          <div class="acc-edit-bar">
            <span class="acc-edit-count" aria-live="polite">{{ accManageRows.length }} / 50 条</span>
            <button
              type="button"
              class="btn btn--sm acc-add-row"
              data-action="add-acceptance-row"
              :disabled="accManageSaving || accManageRows.length >= 50"
              @click="addAcceptanceRow"
            >
              <Icon name="plus" :size="13" />
              添加条件
            </button>
          </div>
          <div v-if="!accManageRows.length" class="empty acc-edit-empty">
            <Icon name="list" :size="20" />
            还没有验收条件，点击「添加条件」新建一条。
          </div>
          <div v-else class="acc-edit-list">
            <div
              v-for="(row, index) in accManageRows"
              :key="row.key"
              class="acc-edit-row"
              data-acceptance-row
              :data-acceptance-id="row.id || undefined"
            >
              <span class="acc-edit-no num" aria-hidden="true">{{ index + 1 }}</span>
              <div class="acc-edit-main">
                <input
                  v-model="row.text"
                  type="text"
                  class="field acc-edit-input"
                  maxlength="500"
                  :aria-label="`第 ${index + 1} 条验收条件`"
                  :placeholder="row.id ? '验收条件内容' : '例如：核心路径通过回归验证'"
                  :disabled="accManageSaving"
                  @keydown.enter.prevent
                />
                <span class="acc-edit-state" :class="{ 'is-new': !row.id }">
                  {{ row.id ? '已有条件 · 勾选状态保留' : '新增条件 · 保存后待验证' }}
                </span>
              </div>
              <div class="acc-edit-row-tools">
                <button
                  type="button"
                  class="acc-icon-btn"
                  data-action="move-acceptance-up"
                  :aria-label="`上移第 ${index + 1} 条验收条件`"
                  :title="index === 0 ? '已是第一条' : '上移'"
                  :disabled="accManageSaving || index === 0"
                  @click="moveAcceptanceRow(index, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="acc-icon-btn"
                  data-action="move-acceptance-down"
                  :aria-label="`下移第 ${index + 1} 条验收条件`"
                  :title="index === accManageRows.length - 1 ? '已是最后一条' : '下移'"
                  :disabled="accManageSaving || index === accManageRows.length - 1"
                  @click="moveAcceptanceRow(index, 1)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="acc-icon-btn acc-icon-btn--danger"
                  data-action="remove-acceptance-row"
                  :aria-label="`移除第 ${index + 1} 条验收条件`"
                  :title="accManageRows.length <= 1 ? '至少保留一条验收条件' : '移除'"
                  :disabled="accManageSaving || accManageRows.length <= 1"
                  @click="removeAcceptanceRow(index)"
                >
                  <Icon name="x" :size="14" />
                </button>
              </div>
            </div>
          </div>
          <p v-if="accManageError" class="form-error" role="alert">{{ accManageError }}</p>
        </div>
        <footer class="mo-foot">
          <button
            type="button"
            class="btn"
            data-action="cancel-acceptance"
            :disabled="accManageSaving"
            @click="closeAcceptanceManager"
          >
            取消
          </button>
          <button
            type="button"
            class="btn btn--primary"
            data-action="save-acceptance"
            :disabled="accManageSaving || !accManageRows.length"
            @click="saveAcceptanceManager"
          >
            {{ accManageSaving ? '保存中…' : '保存验收条件' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 取消事项弹层 -->
    <div v-if="cancelOpen" class="modal-mask" @click.self="cancelOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="取消事项">
        <header class="mo-head">
          <h3>取消事项 {{ item.code }}</h3>
          <button class="mo-x" aria-label="关闭" @click="cancelOpen = false">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <p class="life-hint">
            取消是终态：事项转为「已取消」，清空阻塞快照，后续只能查看历史。只有待开始或处理中的事项可以取消。
          </p>
          <label class="label" for="cancel-reason">取消原因（必填）</label>
          <textarea
            id="cancel-reason"
            v-model="cancelReason"
            class="field"
            rows="3"
            maxlength="500"
            placeholder="例如：需求已调整，原方案不再实施"
          />
          <fieldset class="life-choice">
            <legend class="label">对下游依赖的影响</legend>
            <label class="life-option">
              <input v-model="cancelDownstream" type="radio" name="cancel-downstream" value="detach" />
              <span>
                <b>解除下游依赖（默认）</b>
                <small>移除直接下游对当前事项的依赖边，避免下游一直等待已取消的事项。</small>
              </span>
            </label>
            <label class="life-option">
              <input v-model="cancelDownstream" type="radio" name="cancel-downstream" value="retain" />
              <span>
                <b>保留历史依赖</b>
                <small>记录仍然保留；在明确处理该关系前，下游开始处理仍会被这条依赖阻止。</small>
              </span>
            </label>
          </fieldset>
          <p v-if="cancelError" class="form-error" role="alert">{{ cancelError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="cancelSaving" @click="cancelOpen = false">返回</button>
          <button class="btn btn--primary" :disabled="cancelSaving" @click="submitCancel">
            {{ cancelSaving ? '取消中…' : '确认取消事项' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 重开事项弹层 -->
    <div v-if="reopenOpen" class="modal-mask" @click.self="reopenOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="重开事项">
        <header class="mo-head">
          <h3>重开事项 {{ item.code }}</h3>
          <button class="mo-x" aria-label="关闭" @click="reopenOpen = false">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <p class="life-hint">
            重开仅适用于已完成的事项。确认后回到「待开始」，清空取消与阻塞快照；如仍有未完成的前置依赖，需先满足后才能开始处理。
          </p>
          <label class="label" for="reopen-reason">重开原因（必填）</label>
          <textarea
            id="reopen-reason"
            v-model="reopenReason"
            class="field"
            rows="3"
            maxlength="500"
            placeholder="例如：验收发现回归问题，需要重新处理"
          />
          <p v-if="reopenError" class="form-error" role="alert">{{ reopenError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="reopenSaving" @click="reopenOpen = false">返回</button>
          <button class="btn btn--primary" :disabled="reopenSaving" @click="submitReopen">
            {{ reopenSaving ? '重开中…' : '确认重开事项' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 提交成果弹层 -->
    <div v-if="deliverOpen" class="modal-mask" @click.self="closeDeliver">
      <div class="modal">
        <header class="mo-head">
          <h3>提交交付成果</h3>
          <button class="mo-x" :disabled="deliverSaving" @click="closeDeliver"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">成果名称</label>
          <input v-model="deliverForm.name" class="field" data-field="deliver-name" placeholder="例如：登录态修复补丁.zip" />
          <div class="mo-grid">
            <div>
              <label class="label">版本</label>
              <input class="field" data-field="deliver-version" :value="`v${(item.deliverables?.length || 0) + 1}`" disabled />
            </div>
            <div>
              <label class="label" for="deliver-file-input">成果文件（必填）</label>
              <input
                id="deliver-file-input"
                ref="deliverFileInput"
                class="field deliver-file-input"
                type="file"
                data-field="deliver-file"
                :disabled="deliverSaving"
                @change="onDeliverFileChange"
              />
            </div>
          </div>
          <p class="deliver-file-hint">
            {{ deliverFile ? `已选择：${deliverFile.name}（${deliverFile.size} B）` : '请选择要上传的真实成果文件，单个文件不超过 20 MB；空文件不会提交。' }}
          </p>
          <label class="label">说明（可选）</label>
          <textarea v-model="deliverForm.notes" class="field" data-field="deliver-notes" rows="3" maxlength="2000" placeholder="本次成果包含哪些变更…" />
          <p v-if="deliverError" class="form-error">{{ deliverError }}</p>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>文件按原始字节保存并独立鉴权下载；提交后版本历史不可覆盖，验收人可验收通过或退回。项目 JSON 导出与普通备份只保留附件登记信息；含附件备份包（ZIP）可携带文件本体。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="deliverSaving" @click="closeDeliver">取消</button>
          <button class="btn btn--primary" :disabled="deliverSaving" @click="submitDeliverable">
            {{ deliverSaving ? '提交中…' : '提交成果' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 登记阻塞弹层 -->
    <div v-if="blockOpen" class="modal-mask" @click.self="blockOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>登记阻塞</h3>
          <button class="mo-x" @click="blockOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">阻塞原因</label>
          <textarea v-model="blockReason" class="field" rows="3" placeholder="例如：等待第三方接口联调结果" />
          <label class="label">等待谁（可选）</label>
          <input v-model="blockWaitingOn" class="field" placeholder="例如：李思远 / 供应商" />
          <label class="label">解除条件（必填）</label>
          <textarea v-model="blockReleaseCondition" class="field block-release-condition" rows="2" maxlength="1000"
                    placeholder="满足什么条件、由谁确认后可以继续？" />
          <p v-if="blockError" class="form-error">{{ blockError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="blockOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="blockSaving" @click="submitBlock">
            {{ blockSaving ? '保存中…' : '登记阻塞' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 解除阻塞弹层：解除前必须登记依据，成功后依据留在审计与贡献记录中 -->
    <div v-if="unblockOpen" class="modal-mask" @click.self="unblockOpen = false">
      <div class="modal" role="dialog" aria-label="解除阻塞">
        <header class="mo-head">
          <h3>解除阻塞</h3>
          <button class="mo-x" @click="unblockOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <p class="unblock-hint">解除后将清空当前阻塞信息并通知负责人；依据会永久保留在审计记录中。</p>
          <label class="label">解除依据（必填）</label>
          <textarea v-model="unblockEvidence" class="field unblock-evidence" rows="3" maxlength="1000"
                    placeholder="写明解除条件的核实结果、验证方式或对应成果" />
          <p v-if="unblockError" class="form-error">{{ unblockError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="unblockOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="blockSaving" @click="submitUnblock">
            {{ blockSaving ? '提交中…' : '确认解除' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 新增依赖弹层 -->
    <div v-if="depOpen" class="modal-mask" @click.self="depOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>新增前置依赖</h3>
          <button class="mo-x" @click="depOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">选择前置事项</label>
          <select v-model="depSelected" class="field">
            <option value="">请选择…</option>
            <option v-for="c in depCandidates" :key="c.id" :value="c.id">
              {{ c.code }} · {{ c.title }}
            </option>
          </select>
          <p v-if="depError" class="form-error">{{ depError }}</p>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>依赖成环会被服务端拒绝，并给出具体冲突链。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="depOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="depSaving" @click="submitDependency">
            {{ depSaving ? '保存中…' : '新增依赖' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 委派给 AI 成员弹层 -->
    <div v-if="delegateOpen" class="modal-mask" @click.self="closeDelegate">
      <div class="modal ad-modal">
        <header class="mo-head">
          <h3>委派给 AI 成员</h3>
          <button class="mo-x" :disabled="delegateSaving" @click="closeDelegate">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <p class="ad-modal-sub">
            事项「{{ item.title }}」将交给所选 AI 成员承接；发起后事项负责人变更为该 AI 成员，你仍可随时退回委派或确认交付。
          </p>
          <label class="label">AI 成员</label>
          <select
            v-model="delegateAgentId"
            class="field ad-field"
            :class="{ 'ad-field--invalid': delegateFieldErrors.agentId }"
          >
            <option value="" disabled>选择要委派的 AI 成员</option>
            <option v-for="a in delegateAgents" :key="a.id" :value="a.id">
              {{ a.name }}（{{ a.roleTitle || 'AI 协作成员' }}）{{
                workloadOf(a) > 0 ? ` · 手头 ${workloadOf(a)} 项` : ' · 空闲'
              }}
            </option>
          </select>
          <p v-if="delegateFieldErrors.agentId" class="ad-err">{{ delegateFieldErrors.agentId }}</p>
          <p v-else-if="selectedDelegateAgent" class="ad-pick">
            {{
              selectedDelegateAgent.responsibilities ||
              selectedDelegateAgent.roleTitle ||
              '该成员暂未填写职责说明'
            }}
          </p>
          <label class="label ad-label-gap">委派说明（可选）</label>
          <textarea
            v-model="delegateNote"
            class="field ad-field"
            :class="{ 'ad-field--invalid': delegateFieldErrors.note }"
            rows="3"
            maxlength="500"
            placeholder="说明背景、期望产出与注意事项，便于 AI 成员理解任务"
          ></textarea>
          <div class="ad-foot-row">
            <span v-if="delegateFieldErrors.note" class="ad-err">{{ delegateFieldErrors.note }}</span>
            <span v-else class="ad-hint ad-hint--muted">发起后可在 AI 协作面板查看进度。</span>
            <span class="ad-count">{{ delegateNote.length }}/500</span>
          </div>
          <p v-if="delegateError" class="form-error">{{ delegateError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="delegateSaving" @click="closeDelegate">取消</button>
          <button class="btn btn--primary" :disabled="delegateSaving" @click="submitDelegate">
            {{ delegateSaving ? '提交中…' : '发起委派' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 退回委派 / 确认完成弹层 -->
    <div v-if="delegAction" class="modal-mask" @click.self="closeDelegAction">
      <div class="modal ad-modal">
        <header class="mo-head">
          <h3>{{ delegAction.mode === 'return' ? '退回委派' : '标记委派完成' }}</h3>
          <button class="mo-x" :disabled="delegAction.saving" @click="closeDelegAction">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <p v-if="delegAction.mode === 'return'" class="ad-modal-sub">
            退回后，委派「{{ delegAction.target.toAgent?.name || 'AI 成员' }}」将结束，事项负责人交还发起人，并通知
            {{ delegAction.target.fromUser?.name || '发起人' }}。
          </p>
          <p v-else class="ad-modal-sub">
            确认 AI 成员「{{ delegAction.target.toAgent?.name || 'AI 成员' }}」已交付成果？标记完成后委派归档为已完成，并通知
            {{ delegAction.target.fromUser?.name || '发起人' }}。
          </p>
          <label class="label">
            {{ delegAction.mode === 'return' ? '退回原因（可选）' : '交付说明（可选）' }}
          </label>
          <textarea
            v-model="delegAction.note"
            class="field ad-field"
            rows="3"
            maxlength="500"
            :placeholder="
              delegAction.mode === 'return'
                ? '例如：需求范围已变化，暂不需要这项分析'
                : '例如：已输出对比报告，详见事项资料'
            "
          ></textarea>
          <div class="ad-foot-row">
            <span class="ad-hint ad-hint--muted">
              {{
                delegAction.mode === 'return'
                  ? '退回原因会附在委派说明后，便于发起人了解原因。'
                  : '交付说明会写入委派记录。'
              }}
            </span>
            <span class="ad-count">{{ String(delegAction.note || '').length }}/500</span>
          </div>
          <p v-if="delegAction.error" class="form-error">{{ delegAction.error }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="delegAction.saving" @click="closeDelegAction">取消</button>
          <button class="btn btn--primary" :disabled="delegAction.saving" @click="confirmDelegAction">
            {{
              delegAction.saving
                ? '提交中…'
                : delegAction.mode === 'return'
                  ? '确认退回'
                  : '确认完成'
            }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 退回验收弹层 -->
    <div v-if="rejectOpen" class="modal-mask" @click.self="rejectOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>退回验收</h3>
          <button class="mo-x" @click="rejectOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">退回原因</label>
          <textarea v-model="rejectReason" class="field" rows="3" placeholder="说明还有哪些验收条件未满足" />
          <p v-if="rejectError" class="form-error">{{ rejectError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="rejectOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="statusSaving" @click="confirmReject">
            {{ statusSaving ? '提交中…' : '确认退回' }}
          </button>
        </footer>
      </div>
    </div>

    <!-- 申请变更弹层 -->
    <div v-if="changeOpen" class="modal-mask" @click.self="changeOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>申请计划变更</h3>
          <button class="mo-x" @click="changeOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">变更标题</label>
          <input v-model="changeForm.title" class="field" />
          <label class="label">变更原因</label>
          <textarea v-model="changeForm.reason" class="field" rows="3" placeholder="必须说明为什么要调整计划" />
          <div class="mo-grid">
            <div>
              <label class="label">新截止时间（可选）</label>
              <input v-model="changeForm.dueDate" class="field" type="date" />
            </div>
            <div>
              <label class="label">新阶段（可选）</label>
              <select v-model="changeForm.stageId" class="field">
                <option value="">保持不变</option>
                <option v-for="s in project.stages || []" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
          </div>
          <p v-if="changeError" class="form-error">{{ changeError }}</p>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>提交后进入待审批状态，可在变更页由项目负责人批准、退回或拒绝。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="changeOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="changeSaving" @click="submitChange">
            {{ changeSaving ? '提交中…' : '提交申请' }}
          </button>
        </footer>
      </div>
    </div>
  </template>
  </div>
</template>

<style scoped>
.detail {
  gap: 16px;
}

.d-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  flex: 0 0 auto;
}

.dh-line {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12px;
  color: var(--txt-3);
}

.dh-code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--txt-2);
}

.dh-type {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--r-xs);
}

.t-task { color: var(--st-todo-fg); background: var(--st-todo-bg); }
.t-issue { color: var(--st-block-fg); background: var(--st-block-bg); }
.t-dec { color: var(--st-dec-fg); background: var(--st-dec-bg); }

.dh-path i {
  font-style: normal;
  color: var(--line-2);
  margin: 0 2px;
}

.dh-title {
  margin-top: 10px;
  font-size: 24px;
  font-weight: 500;
  letter-spacing: 0.2px;
}

.dh-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 14px;
  font-size: 12px;
  color: var(--txt-3);
}

.dm-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.dm-item b {
  font-weight: 500;
  color: var(--txt-2);
}

.dh-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  flex: 0 0 auto;
}

.dh-lifecycle-btn {
  color: var(--warn-fg);
  border-color: var(--warn-line);
}

.dh-lifecycle-btn:hover:not(:disabled) {
  background: var(--warn-bg);
}

.dh-reopen-btn {
  color: var(--brand);
  border-color: var(--brand-line, var(--line-2));
}

.dh-readonly {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--txt-2);
  background: var(--bg-sunken);
  font-size: 11px;
  white-space: nowrap;
}

.dh-readonly--cancelled {
  border-style: dashed;
}

.life-banner {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  flex: 0 0 auto;
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-2);
  font-size: 11.5px;
  line-height: 1.55;
}

.life-banner :deep(svg) {
  flex: 0 0 auto;
  margin-top: 2px;
}

.life-banner--cancelled {
  border-style: dashed;
  border-color: var(--line-2);
}

.life-banner--wait {
  border-color: var(--warn-line);
  background: var(--warn-bg);
  color: var(--warn-fg);
}

.life-copy b {
  display: block;
  margin-bottom: 2px;
  color: var(--txt);
  font-weight: 500;
}

.life-banner--wait .life-copy b {
  color: var(--warn-fg);
}

.life-hint {
  margin: 0 0 12px;
  color: var(--txt-2);
  font-size: 12px;
  line-height: 1.65;
}

.life-choice {
  margin: 12px 0 0;
  padding: 0;
  border: 0;
}

.life-choice legend {
  padding: 0;
  margin-bottom: 6px;
}

.life-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 7px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  cursor: pointer;
}

.life-option input {
  margin-top: 3px;
  accent-color: var(--brand);
}

.life-option b {
  display: block;
  color: var(--txt);
  font-size: 12px;
  font-weight: 500;
}

.life-option small {
  display: block;
  margin-top: 2px;
  color: var(--txt-3);
  font-size: 11px;
  line-height: 1.5;
}

.d-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 372px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.d-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 4px;
  overflow-y: auto;
}

.d-main > *,
.d-side > * {
  flex: 0 0 auto;
}

.d-tabs {
  position: sticky;
  top: 0;
  z-index: 2;
  padding-top: 2px;
  background: var(--bg-page);
  flex: 0 0 auto;
}

.tab-count {
  font-family: var(--font-mono);
  font-size: 10px;
  font-style: normal;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--bg-card-2);
  color: var(--txt-3);
  margin-left: 5px;
}

.prose {
  font-size: 13px;
  line-height: 1.85;
  color: var(--txt-2);
}

.tags-row {
  display: flex;
  gap: 7px;
  margin-top: 14px;
}

.tag {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-3);
}

.tag--warn {
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.acc-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.acc-bar .bar {
  flex: 1 1 auto;
}

.acc-bar span {
  font-size: 11px;
  color: var(--txt-3);
}

.acc-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.acc-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 0;
  border-bottom: 1px dashed var(--line);
  font-size: 12.5px;
}

.acc-list li:last-child {
  border-bottom: 0;
}

.acc-check {
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  margin-top: 1px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-2);
  color: transparent;
  flex: 0 0 auto;
}

.is-done .acc-check {
  background: var(--st-done-bg);
  border-color: var(--ok-line);
  color: var(--st-done-fg);
}

.acc-txt {
  flex: 1 1 auto;
  line-height: 1.6;
  color: var(--txt-2);
}

.is-done .acc-txt {
  color: var(--txt);
}

.acc-flag {
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.is-done .acc-flag {
  color: var(--st-done-fg);
}

.acc-note {
  margin-top: 14px;
}

.msg {
  display: flex;
  gap: 12px;
  padding: 16px 18px;
  border-bottom: 1px solid var(--line);
}

.msg-main {
  flex: 1 1 auto;
  min-width: 0;
}

.msg-top {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
}

.msg-top b {
  font-weight: 500;
}

.msg-top .muted-3 {
  font-size: 11px;
}

.msg-convert {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--info-line);
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 11px;
}

.msg-convert:hover {
  background: var(--info-line);
}

.msg-txt {
  margin-top: 7px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--txt-2);
}

.msg-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 9px;
}

.msg-act {
  font-size: 11px;
  color: var(--txt-3);
}

.msg-act:hover {
  color: var(--brand);
}

.msg-hint {
  font-size: 10.5px;
  color: var(--st-review-fg);
}

.composer {
  display: flex;
  gap: 12px;
  padding: 16px 18px;
  background: var(--bg-sunken);
}

.cp-main {
  flex: 1 1 auto;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card-2);
  padding: 10px 12px;
}

.cp-input {
  width: 100%;
  border: 0;
  background: transparent;
  resize: none;
  outline: none;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt);
}

.cp-input::placeholder {
  color: var(--txt-3);
}

.cp-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.cp-tools {
  display: flex;
  gap: 2px;
}

.cp-tool {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.cp-tool:hover {
  background: var(--hairline);
  color: var(--txt-2);
}

.cp-hint {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.file-row,
.dl-row,
.contrib-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
}

.file-row:last-child,
.dl-row:last-child,
.contrib-row:last-child {
  border-bottom: 0;
}

.file-kind {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--r-md);
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 9.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.file-main,
.dl-main,
.cr-main {
  flex: 1 1 auto;
  min-width: 0;
}

.file-name,
.dl-name,
.cr-name {
  font-size: 12.5px;
  color: var(--txt);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-meta,
.dl-meta,
.cr-kind {
  margin-top: 4px;
  font-size: 11px;
  color: var(--txt-3);
}

.file-attach {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-2);
}

.file-attach-name {
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--txt);
}

.file-attach-size {
  color: var(--txt-3);
  font-variant-numeric: tabular-nums;
}

.file-download-btn {
  margin-left: auto;
  flex: 0 0 auto;
}

.file-legacy {
  display: inline-block;
  margin-top: 7px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.file-download-error {
  padding: 8px 18px 12px;
  margin: 0;
}

.deliver-file-input {
  width: 100%;
  padding: 7px 9px;
  font-size: 11.5px;
  cursor: pointer;
}

.deliver-file-hint {
  margin: 8px 0 13px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-3);
  overflow-wrap: anywhere;
}

.change {
  display: flex;
  gap: 12px;
}

.ch-dot {
  width: 6px;
  height: 6px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--line-2);
  flex: 0 0 auto;
}

.ch-title {
  font-size: 12.5px;
}

.ch-meta {
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}

.dl-ver {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  background: var(--bg-card-2);
  color: var(--txt-2);
  flex: 0 0 auto;
}

.dl-foot {
  display: flex;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--line);
}

.dl-foot .btn {
  flex: 1 1 0;
}

/* 右栏 */
.d-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding-right: 2px;
  overflow-y: auto;
}

.loc {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.loc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
}

.loc-graph {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 32px;
  margin-top: 14px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  font-size: 11.5px;
  color: var(--txt-2);
}

.loc-graph:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.loc-graph svg:last-child {
  margin-left: auto;
}

.dep-group + .dep-group {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.dep-cap {
  font-size: 11px;
  color: var(--txt-3);
}

.dep-item {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  border: 1px solid var(--line);
}

.dep-item:hover {
  border-color: var(--line-2);
}

.dep-code {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.dep-title {
  flex: 1 1 auto;
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--txt-2);
}

.dep-state {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.dep-state--doing {
  color: var(--st-doing-fg);
}

.dep-state--review {
  color: var(--brand);
}

.block-card {
  margin-top: 14px;
  padding: 12px;
  border-radius: var(--r-lg);
  border: 1px solid var(--warn-line);
  background: var(--warn-bg);
}

.bc-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--st-block-fg);
}

.bc-date {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.block-card p {
  margin: 8px 0 10px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--warn-fg);
}

.block-card .bc-waiting {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--bg-card);
  color: var(--txt-2);
}

.bc-waiting span {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.block-card .bc-release {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--bg-card);
  color: var(--txt-2);
  white-space: pre-wrap;
}

.bc-release span {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.block-card .bc-release--missing {
  color: var(--txt-3);
}

.unblock-hint {
  margin: 0 0 12px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-2);
  font-size: 11.5px;
  line-height: 1.7;
}

.block-release-condition,
.unblock-evidence {
  resize: vertical;
  min-height: 64px;
}

.mini-contrib {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.mini-contrib:last-child {
  border-bottom: 0;
}

.mc-name {
  color: var(--txt);
}

.mc-kind {
  flex: 1 1 auto;
  font-size: 11px;
  color: var(--txt-3);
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
  width: 560px;
  border-radius: var(--r-2xl);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
  overflow: hidden;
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

.mo-x {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.mo-x:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.mo-body {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.quote {
  display: flex;
  gap: 10px;
  padding: 12px;
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
  border-left: 2px solid var(--line-2);
}

.quote b {
  font-size: 12px;
  font-weight: 500;
}

.quote p {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-2);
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

/* 交互补充 */
.state-panel {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 20px;
  font-size: 12.5px;
  color: var(--txt-2);
}

.state-panel--error {
  color: var(--st-block-fg);
  border-color: var(--st-block-fg);
}

.acc-list li {
  cursor: pointer;
  user-select: none;
}

.acc-list li:hover .acc-txt {
  color: var(--txt);
}

.acc-list li.is-readonly {
  cursor: default;
  user-select: text;
}

.acc-list li.is-readonly:hover .acc-txt {
  color: inherit;
}

.acc-list li.is-saving {
  opacity: 0.55;
}

.panel-link {
  color: var(--txt-2);
  text-decoration: none;
}

.panel-link:hover {
  color: var(--txt);
}

.dep-cap-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.dep-add {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  background: transparent;
  font-size: 10.5px;
  color: var(--txt-2);
}

.dep-add:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.dep-item--static {
  padding-right: 4px;
}

.dep-link {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.dep-del {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: 0 0 auto;
  border-radius: var(--r-xs);
  color: var(--txt-3);
  background: transparent;
}

.dep-del:hover {
  color: var(--st-block-fg);
  background: var(--st-block-bg);
}

.dep-empty {
  display: block;
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-3);
}

.ch-link {
  margin-left: auto;
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-2);
  text-decoration: none;
}

.ch-link:hover {
  color: var(--txt);
}

.ch-reason {
  margin-top: 4px;
  font-size: 11px;
  color: var(--txt-3);
}

.ch-dot--pending {
  background: var(--st-review-fg);
}

.ch-dot--approved {
  background: var(--st-done-fg);
}

.ch-dot--rejected {
  background: var(--st-block-fg);
}

.ch-dot--recheck {
  background: var(--st-dec-fg);
}

.form-error {
  margin-top: 10px;
  padding: 7px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 11.5px;
  line-height: 1.6;
}

/* ---------- AI 协作面板（FR-13） ---------- */
.ad {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ad-current {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.ad-cur-main {
  flex: 1;
  min-width: 0;
}

.ad-cur-name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--txt);
}

.ad-cur-meta {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--txt-3);
}

.ad-note {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--hairline);
  background: var(--bg-sunken);
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-2);
  white-space: pre-line;
  word-break: break-word;
}

.ad-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-2);
}

.ad-hint--muted {
  color: var(--txt-3);
}

.ad-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ad-empty {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-2);
}

.ad-link {
  color: var(--brand);
  font-weight: 600;
  text-decoration: none;
}

.ad-link:hover {
  text-decoration: underline;
}

.ad-delegate-btn {
  align-self: flex-start;
  border: 1px dashed var(--brand);
  background: var(--brand-soft);
  color: var(--brand);
}

.ad-delegate-btn:hover {
  border-style: solid;
}

.ad-history {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--hairline);
}

.ad-history-k {
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-3);
}

.ad-hist-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}

.ad-hist-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.ad-hist-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--txt);
}

.ad-hist-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--txt-3);
  font-family: var(--font-mono);
}

.ad-hist-line {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--txt-2);
}

.ad-hist-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-2);
  white-space: pre-line;
  word-break: break-word;
}

.modal.ad-modal {
  width: min(520px, calc(100vw - 32px));
}

.ad-modal-sub {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
}

.ad-field {
  width: 100%;
}

.ad-field--invalid {
  border-color: var(--st-block-fg);
}

.ad-err {
  margin: -8px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--st-block-fg);
}

.ad-pick {
  margin: -8px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--txt-3);
  white-space: pre-line;
}

.ad-foot-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-top: -8px;
}

.ad-count {
  flex: none;
  margin-left: auto;
  font-size: 11px;
  color: var(--txt-3);
  font-family: var(--font-mono);
}

.ad-modal .form-error {
  margin-top: 0;
}

/* ---------- FR-05 事项引用资料 ---------- */
.ir-panel {
  margin-top: 14px;
}

.ir-count {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 19px;
  padding: 0 6px;
  margin-left: 6px;
  border-radius: 99px;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--txt-3);
  vertical-align: middle;
}

.ir-add-btn {
  gap: 5px;
}

.ir-picker {
  padding: 14px 18px 16px;
  background: var(--bg-card-2);
  border-bottom: 1px solid var(--line);
}

.ir-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 11px;
  font-size: 12px;
  font-weight: 600;
  color: var(--txt);
}

.ir-picker-close {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm, 6px);
  border: 0;
  background: transparent;
  color: var(--txt-3);
  cursor: pointer;
}

.ir-picker-close:hover:not(:disabled) {
  background: var(--bg-hover, rgba(127, 127, 127, 0.12));
  color: var(--txt);
}

.ir-picker-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}

.ir-picker-note a,
.ir-library-link {
  color: var(--brand);
  text-decoration: none;
}

.ir-picker-note a:hover,
.ir-library-link:hover {
  text-decoration: underline;
}

.ir-form {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 11px 14px;
  align-items: start;
}

.ir-form .field {
  min-width: 0;
}

.ir-form .ir-select {
  width: 100%;
  min-width: 0;
}

.ir-optional {
  color: var(--txt-3);
  font-weight: 400;
}

.ir-picker-error {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--warn-fg);
}

.ir-form-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.ir-state {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 9px;
  padding: 26px 20px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
  text-align: center;
}

.ir-state--error {
  justify-content: flex-start;
  padding: 14px 18px;
  color: var(--warn-fg);
  text-align: left;
}

.ir-state--empty {
  flex-direction: column;
  gap: 6px;
}

.ir-state--empty svg {
  color: var(--txt-3);
  margin-bottom: 2px;
}

.ir-library-link {
  margin-top: 3px;
  font-size: 12px;
  font-weight: 500;
}

.ir-row {
  align-items: flex-start;
  gap: 12px;
}

.ir-file-kind {
  margin-top: 1px;
}

.ir-kind--doc {
  color: var(--info-fg);
  background: var(--info-bg);
  border-color: var(--info-line);
}

.ir-kind--decision {
  color: var(--warn-fg);
  background: var(--warn-bg);
  border-color: var(--warn-line);
}

.ir-kind--outcome {
  color: var(--ok-fg);
  background: var(--ok-bg);
  border-color: var(--ok-line);
}

.ir-main {
  min-width: 0;
}

.ir-title-link {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  max-width: 100%;
  text-decoration: none;
}

.ir-title-link .ir-name {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--txt);
}

.ir-title-link:hover .ir-name {
  color: var(--brand);
  text-decoration: underline;
}

.ir-kind-label {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--bg-card-2);
  font-size: 10px;
  line-height: 1.5;
  color: var(--txt-3);
}

.ir-context {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--txt-2, var(--txt));
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.ir-meta {
  margin-top: 4px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.ir-unlink-btn {
  flex: none;
  margin-top: -2px;
  color: var(--txt-3);
  font-size: 11px;
}

.ir-unlink-btn:hover:not(:disabled) {
  color: var(--warn-fg);
}

@media (max-width: 720px) {
  .ir-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .ir-row {
    flex-wrap: wrap;
  }

  .ir-unlink-btn {
    margin-left: 50px;
  }
}

/* ---------- FR-03 事项层级面板 ---------- */
.hier-block + .hier-block {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.hier-cap {
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--txt-3);
}

.hier-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hier-link {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: inherit;
  text-decoration: none;
}

.hier-link:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.hier-code {
  flex: 0 0 auto;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--txt-3);
}

.hier-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--txt-2);
}

.hier-link:hover .hier-title {
  color: var(--txt);
}

.hier-empty {
  display: block;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.hier-add {
  width: 100%;
  justify-content: center;
  margin-top: 12px;
}

/* ---------- 验收条件管理 ---------- */
.acc-head-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.acc-manage-btn {
  gap: 4px;
}

.modal.modal--acc-edit {
  display: flex;
  flex-direction: column;
  width: min(720px, calc(100vw - 32px));
  max-height: calc(100vh - 40px);
}

.modal--acc-edit .mo-head,
.modal--acc-edit .mo-foot {
  flex: 0 0 auto;
}

.acc-edit-body {
  min-height: 0;
  overflow-y: auto;
  gap: 12px;
}

.acc-edit-help {
  margin: 0;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-3);
}

.acc-edit-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.acc-edit-count {
  font-size: 12px;
  color: var(--txt-2);
}

.acc-add-row {
  gap: 4px;
}

.acc-edit-empty {
  padding: 22px 12px;
}

.acc-edit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.acc-edit-row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: flex-start;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}

.acc-edit-no {
  display: grid;
  place-items: center;
  width: 24px;
  height: 34px;
  font-size: 11px;
  color: var(--txt-3);
}

.acc-edit-main {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.acc-edit-input {
  height: 34px;
}

.acc-edit-state {
  padding-left: 2px;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--txt-3);
}

.acc-edit-state.is-new {
  color: var(--brand);
}

.acc-edit-row-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.acc-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 34px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-card);
  color: var(--txt-2);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.acc-icon-btn:hover:not(:disabled) {
  color: var(--txt);
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.acc-icon-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.acc-icon-btn--danger:hover:not(:disabled) {
  color: var(--st-block-fg);
  border-color: var(--st-block-fg);
}

.acc-edit-body .form-error {
  margin: 0;
}

/* ---------- FR-03 编辑事项弹层 ---------- */
.modal.modal--edit-item {
  display: flex;
  flex-direction: column;
  width: min(720px, calc(100vw - 32px));
  max-height: calc(100vh - 40px);
}

.modal--edit-item .mo-head,
.modal--edit-item .mo-foot {
  flex: 0 0 auto;
}

.edit-body {
  min-height: 0;
  overflow-y: auto;
  gap: 12px;
}

.edit-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 14px;
}

.edit-body .label {
  margin-bottom: 6px;
}

.edit-req {
  margin-left: 2px;
  font-style: normal;
  color: var(--st-block-fg);
}

.edit-hint {
  margin-left: 4px;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--txt-3);
}

.edit-body p.edit-hint {
  margin: 5px 0 0;
}

.edit-body .mo-x:disabled {
  opacity: 0.5;
}

@media (max-width: 640px) {
  .edit-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
