<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Icon from '@/components/Icon.vue'
import StatusPill from '@/components/StatusPill.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import * as itemsApi from '@/api/items'
import * as projectsApi from '@/api/projects'
import * as discussionsApi from '@/api/discussions'
import * as changesApi from '@/api/changes'
import * as contributionsApi from '@/api/contributions'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const { notifySuccess } = useToast()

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
  { key: 'files', label: '资料', count: item.value?.deliverables?.length || 0 },
  { key: 'changes', label: '变更记录', count: relatedChanges.value.length },
  { key: 'contrib', label: '贡献记录', count: relatedContribs.value.length },
])

const doneCount = computed(() => (item.value?.acceptance || []).filter((a) => a.done).length)

/* 依赖行只用文字标注状态，不再用彩色胶囊 */
const STATE_TEXT = { draft: '草稿', todo: '待开始', doing: '处理中', review: '待验收', done: '已完成' }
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
  '问题': '问题',
  milestone: '里程碑',
  decision: '决策',
  '决策': '决策',
}
const typeLabel = computed(() => TYPE_LABEL[item.value?.type] || '任务')
const typeClass = computed(() =>
  item.value?.type === 'decision' || item.value?.type === '决策' ? 't-dec' : 't-task',
)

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
    await Promise.allSettled([loadProject(data.projectId), loadRelated(data.projectId)])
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

async function toggleAcceptance(acc) {
  if (!item.value || savingAcc.value) return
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
  if (!item.value || statusSaving.value) return false
  statusSaving.value = true
  try {
    const payload = { status: next }
    if (reason) payload.reason = reason
    const updated = await itemsApi.updateItem(item.value.id, payload)
    if (updated?.id) item.value = updated
    return true
  } catch (error) {
    return false
  } finally {
    statusSaving.value = false
  }
}

async function submitForReview() {
  const ok = await transition('review')
  if (ok) notifySuccess('已提交验收，等待验收人确认')
}

async function acceptItem() {
  if (item.value.status !== 'review') return
  const ok = await transition('done')
  if (ok) notifySuccess('验收已通过，事项完成')
}

function openReject() {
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

/* ---------- 阻塞 ---------- */
const blockOpen = ref(false)
const blockReason = ref('')
const blockWaitingOn = ref('')
const blockError = ref('')
const blockSaving = ref(false)

function openBlock() {
  if (!item.value) return
  if (item.value.blocked) {
    unblock()
    return
  }
  blockReason.value = ''
  blockWaitingOn.value = ''
  blockError.value = ''
  blockOpen.value = true
}

async function submitBlock() {
  const reason = blockReason.value.trim()
  if (!reason) {
    blockError.value = '请填写阻塞原因'
    return
  }
  blockSaving.value = true
  try {
    const payload = { reason }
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

async function unblock() {
  if (!item.value || blockSaving.value) return
  blockSaving.value = true
  try {
    await itemsApi.unblockItem(item.value.id)
    await refreshItem()
    notifySuccess('阻塞已解除')
  } finally {
    blockSaving.value = false
  }
}

/* ---------- 提交成果 ---------- */
const deliverOpen = ref(false)
const deliverForm = ref({ name: '', size: '', notes: '' })
const deliverError = ref('')
const deliverSaving = ref(false)

function openDeliver() {
  deliverForm.value = { name: '', size: '', notes: '' }
  deliverError.value = ''
  deliverOpen.value = true
}

async function submitDeliverable() {
  const name = deliverForm.value.name.trim()
  if (!name) {
    deliverError.value = '请填写成果名称'
    return
  }
  deliverSaving.value = true
  try {
    const nextVersion = `v${(item.value.deliverables?.length || 0) + 1}`
    const payload = { name, version: nextVersion, status: 'submitted' }
    if (deliverForm.value.size.trim()) payload.size = deliverForm.value.size.trim()
    if (deliverForm.value.notes.trim()) payload.notes = deliverForm.value.notes.trim()
    await itemsApi.addDeliverable(item.value.id, payload)
    deliverOpen.value = false
    await refreshItem()
    tab.value = 'files'
    notifySuccess(`已提交成果 ${nextVersion}`)
  } catch (error) {
    deliverError.value = error?.message || '提交成果失败'
  } finally {
    deliverSaving.value = false
  }
}

/* ---------- 依赖 ---------- */
const depOpen = ref(false)
const depCandidates = ref([])
const depSelected = ref('')
const depError = ref('')
const depSaving = ref(false)

async function openDep() {
  if (!item.value) return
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
  if (!dependsOnItemId || depSaving.value) return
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

onMounted(loadItem)
watch(() => route.params.itemId, loadItem)
</script>

<template>
  <div class="page detail">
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

      <div class="dh-actions">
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
    </header>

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
              <span class="panel-note">{{ doneCount }} / {{ item.acceptance?.length || 0 }} 已满足</span>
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
                  :class="{ 'is-done': a.done, 'is-saving': savingAcc === (a.id || a.text) }"
                  role="button"
                  tabindex="0"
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
                <span>点击验收条件即可勾选/取消；勾选会记录验收人并写入审计。</span>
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
        <section v-else-if="tab === 'files'" class="panel">
          <header class="panel-head">
            <h3 class="panel-title">关联资料</h3>
            <button class="btn btn--sm btn--ghost" @click="openDeliver">
              <Icon name="plus" :size="13" />提交成果
            </button>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="d in item.deliverables" :key="d.id || d.version" class="file-row">
              <span class="file-kind">{{ d.version }}</span>
              <div class="file-main">
                <div class="file-name">{{ d.name }}</div>
                <div class="file-meta">
                  {{ personName(d.uploadedBy, '—') }} 提交于 {{ fmtDateTime(d.uploadedAt) }}
                  <template v-if="d.size"> · {{ d.size }}</template>
                  <template v-if="d.notes"> · {{ d.notes }}</template>
                </div>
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
          </div>
        </section>

        <!-- 变更记录 -->
        <section v-else-if="tab === 'changes'" class="panel">
          <header class="panel-head">
            <h3 class="panel-title">变更记录</h3>
            <button class="btn btn--sm btn--ghost" @click="openChange">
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
              :to="{ path: '/board', query: { project: item.projectId } }"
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
                <button class="dep-add" :disabled="depSaving" @click="openDep">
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
              <button class="btn btn--sm" :disabled="blockSaving" @click="openBlock">解除阻塞</button>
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
            <div v-for="d in item.deliverables" :key="d.id || d.version" class="dl-row">
              <span class="dl-ver">{{ d.version }}</span>
              <div class="dl-main">
                <div class="dl-name">{{ d.name }}</div>
                <div class="dl-meta">
                  {{ personName(d.uploadedBy, '—') }} · {{ fmtDateTime(d.uploadedAt) }}
                  <template v-if="d.size"> · {{ d.size }}</template>
                </div>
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
          </div>
          <footer class="dl-foot">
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

    <!-- 提交成果弹层 -->
    <div v-if="deliverOpen" class="modal-mask" @click.self="deliverOpen = false">
      <div class="modal">
        <header class="mo-head">
          <h3>提交交付成果</h3>
          <button class="mo-x" @click="deliverOpen = false"><Icon name="x" :size="16" /></button>
        </header>
        <div class="mo-body">
          <label class="label">成果名称</label>
          <input v-model="deliverForm.name" class="field" placeholder="例如：登录态修复补丁.zip" />
          <div class="mo-grid">
            <div>
              <label class="label">版本</label>
              <input class="field" :value="`v${(item.deliverables?.length || 0) + 1}`" disabled />
            </div>
            <div>
              <label class="label">大小（可选）</label>
              <input v-model="deliverForm.size" class="field" placeholder="2.1 MB" />
            </div>
          </div>
          <label class="label">说明（可选）</label>
          <textarea v-model="deliverForm.notes" class="field" rows="3" placeholder="本次成果包含哪些变更…" />
          <p v-if="deliverError" class="form-error">{{ deliverError }}</p>
          <div class="note note--info">
            <Icon name="link" :size="14" />
            <span>提交后版本历史不可覆盖，验收人可在右栏勾选通过或退回。</span>
          </div>
        </div>
        <footer class="mo-foot">
          <button class="btn" @click="deliverOpen = false">取消</button>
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
  gap: 8px;
  flex: 0 0 auto;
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
</style>
