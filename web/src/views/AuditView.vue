<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { downloadAuditCsv, listAuditLogs } from '@/api/audit'
import { getArchiveCheck, listProjects, updateProject } from '@/api/projects'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const router = useRouter()
const { notifyError, notifySuccess } = useToast()

const ACTION_META = {
  create: { label: '新建', key: false },
  update: { label: '更新', key: false },
  delete: { label: '删除', key: false },
  accept: { label: '验收通过', key: true },
  reject: { label: '验收驳回', key: true },
  approve: { label: '审批通过', key: true },
  block: { label: '登记阻塞', key: true },
  cancel: { label: '取消事项', key: true },
  reopen: { label: '重开事项', key: true },
  archive: { label: '归档', key: true },
  login: { label: '登录', key: false },
  logout: { label: '登出', key: false },
}
const actionOptions = Object.entries(ACTION_META).map(([value, meta]) => ({
  value,
  label: meta.label,
}))

const projects = ref([])
const projectId = ref(typeof route.query.project === 'string' ? route.query.project : '')
const actorInput = ref('')
const action = ref('')
const fromDate = ref('')
const toDate = ref('')

const logs = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const loadError = ref('')
const exportingAll = ref(false)

const ownerProjects = computed(() => projects.value.filter((p) => p.role === 'owner'))
const activeOwnerProjects = computed(
  () => ownerProjects.value.filter((p) => p.status !== 'archived'),
)
const archivedProjects = computed(() => projects.value.filter((p) => p.status === 'archived'))
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const currentProject = computed(
  () => projects.value.find((p) => p.id === projectId.value) || null,
)

// 项目归档/解除归档是本页唯一的写操作；只有负责人可执行，确认前不改任何状态。
const archiveTarget = ref(null)
const archivingId = ref('')
const archiveError = ref('')
const archiveCheck = ref(null)
const archiveCheckLoading = ref(false)
const archiveCheckError = ref('')
const archiveNote = ref('')
const resolutions = ref({})
const archiveRecord = ref(null)
let archiveCheckSeq = 0
let archiveRecordSeq = 0
const archiveBusy = computed(() => !!archivingId.value)
const archiveDialogTitle = computed(() => {
  const target = archiveTarget.value
  if (!target) return ''
  return target.mode === 'archive'
    ? `归档项目「${target.project.name}」？`
    : `解除归档「${target.project.name}」？`
})
const archiveBlockers = computed(() => archiveCheck.value?.blockers || [])
const closeoutProgress = computed(
  () => archiveBlockers.value.filter((b) => resolutionComplete(b)).length,
)
const closeoutReady = computed(() => {
  const target = archiveTarget.value
  if (target?.mode !== 'archive') return false
  if (archiveCheckLoading.value || archiveCheckError.value || !archiveCheck.value) return false
  return archiveBlockers.value.every((b) => resolutionComplete(b))
})
const canConfirmArchive = computed(() => {
  if (archiveBusy.value) return false
  if (archiveTarget.value?.mode === 'restore') return true
  return closeoutReady.value
})

const stats = computed(() => [
  { n: total.value, k: '筛选结果' },
  { n: logs.value.length, k: '本页记录' },
  { n: `${page.value}/${pageCount.value}`, k: '页码' },
  { n: action.value ? actionMeta(action.value).label : '全部', k: '操作类型' },
])

function actionMeta(value) {
  return ACTION_META[value] || { label: value || '—', key: false }
}

function formatAt(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

function localBoundaryIso(dateText, endOfDay) {
  // <input type="date"> and displayed timestamps use the browser's local timezone;
  // convert the chosen local calendar day to its exact UTC boundary for the API.
  const boundary = new Date(`${dateText}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`)
  return Number.isNaN(boundary.getTime()) ? '' : boundary.toISOString()
}

function buildFilters() {
  const query = {}
  if (projectId.value) query.project = projectId.value
  if (actorInput.value.trim()) query.actor = actorInput.value.trim()
  if (action.value) query.action = action.value
  if (fromDate.value) {
    const from = localBoundaryIso(fromDate.value, false)
    if (from) query.from = from
  }
  if (toDate.value) {
    const to = localBoundaryIso(toDate.value, true)
    if (to) query.to = to
  }
  return query
}

function buildQuery() {
  return { page: page.value, pageSize, ...buildFilters() }
}

async function loadLogs() {
  loading.value = true
  loadError.value = ''
  try {
    const data = await listAuditLogs(buildQuery())
    logs.value = data?.items || []
    total.value = Number(data?.total) || 0
    if (data?.page) page.value = Number(data.page)
  } catch (err) {
    loadError.value = err?.message || '审计日志加载失败'
    logs.value = []
    total.value = 0
    notifyError(err)
  } finally {
    loading.value = false
  }
}

async function loadProjects() {
  try {
    projects.value = (await listProjects())?.items || []
    if (projectId.value && !projects.value.some((p) => p.id === projectId.value)) {
      projectId.value = ''
    }
  } catch (err) {
    notifyError(err)
  }
}

function errorText(err, fallback) {
  if (Array.isArray(err?.details) && err.details.length) {
    const bits = [...new Set(err.details.map((d) => d?.message).filter(Boolean))]
    if (bits.length) return bits.join('；')
  }
  return err?.message || fallback
}

function blockerKey(blocker) {
  return `${blocker.kind}:${blocker.id}`
}

function resolutionComplete(blocker) {
  const r = resolutions.value[blockerKey(blocker)]
  if (!r) return false
  if (r.disposition !== 'carry_over' && r.disposition !== 'waived') return false
  if (!String(r.note || '').trim()) return false
  if (r.disposition === 'carry_over' && !r.followUpOwnerId) return false
  return true
}

function onDispositionChange(blocker) {
  const r = resolutions.value[blockerKey(blocker)]
  if (r && r.disposition !== 'carry_over') r.followUpOwnerId = ''
}

function memberOptionLabel(member) {
  if (member.type === 'agent') return `${member.name}（AI 协作成员）`
  return `${member.name}（${member.role === 'owner' ? '项目负责人' : '项目成员'}）`
}

function dispositionLabel(value) {
  if (value === 'carry_over') return '后续跟进'
  if (value === 'waived') return '不再推进'
  return '—'
}

function kindLabel(value) {
  if (value === 'item') return '未完成事项'
  if (value === 'deliverable') return '待处理交付物'
  return value || '阻断项'
}

function clearArchiveCheck() {
  archiveCheckSeq += 1
  archiveCheckLoading.value = false
  archiveCheck.value = null
  archiveCheckError.value = ''
  archiveNote.value = ''
  resolutions.value = {}
}

async function loadArchiveCheck(projectId) {
  const seq = ++archiveCheckSeq
  archiveCheckLoading.value = true
  archiveCheckError.value = ''
  archiveCheck.value = null
  archiveNote.value = ''
  resolutions.value = {}
  try {
    const data = await getArchiveCheck(projectId)
    if (seq !== archiveCheckSeq || archiveTarget.value?.project.id !== projectId) return
    archiveCheck.value = data
    const next = {}
    for (const b of data?.blockers || []) {
      next[blockerKey(b)] = { disposition: '', followUpOwnerId: '', note: '' }
    }
    resolutions.value = next
  } catch (err) {
    if (seq !== archiveCheckSeq || archiveTarget.value?.project.id !== projectId) return
    archiveCheckError.value = errorText(err, '归档前置检查加载失败')
  } finally {
    if (seq === archiveCheckSeq) archiveCheckLoading.value = false
  }
}

function openArchive(project, mode) {
  if (archiveBusy.value || project?.role !== 'owner') return
  archiveError.value = ''
  clearArchiveCheck()
  archiveTarget.value = { project, mode }
  if (mode === 'archive') loadArchiveCheck(project.id)
}

function closeArchive() {
  if (archiveBusy.value) return
  clearArchiveCheck()
  archiveTarget.value = null
  archiveError.value = ''
}

async function confirmArchive() {
  const target = archiveTarget.value
  if (!target || archiveBusy.value) return
  if (target.mode === 'archive' && !canConfirmArchive.value) return
  const project = target.project
  const blockerCount = archiveBlockers.value.length
  archivingId.value = project.id
  archiveError.value = ''
  try {
    let payload
    if (target.mode === 'restore') {
      payload = { status: 'active' }
    } else {
      payload = { status: 'archived' }
      const note = archiveNote.value.trim()
      if (blockerCount > 0) {
        payload.closeout = {
          ...(note ? { note } : {}),
          resolutions: archiveBlockers.value.map((b) => {
            const r = resolutions.value[blockerKey(b)]
            return {
              kind: b.kind,
              id: b.id,
              disposition: r.disposition,
              note: r.note.trim(),
              ...(r.disposition === 'carry_over' ? { followUpOwnerId: r.followUpOwnerId } : {}),
            }
          }),
        }
      } else if (note) {
        payload.closeout = { note, resolutions: [] }
      }
    }
    await updateProject(project.id, payload)
    clearArchiveCheck()
    archiveTarget.value = null
    await loadProjects()
    await loadLogs()
    notifySuccess(
      target.mode === 'archive'
        ? blockerCount > 0
          ? `项目「${project.name}」已归档，${blockerCount} 项结项处置已保存并记入审计`
          : `项目「${project.name}」已归档，现为只读`
        : `项目「${project.name}」已解除归档，可继续协作`,
    )
  } catch (err) {
    archiveError.value = errorText(
      err,
      target.mode === 'archive' ? '归档失败，请稍后重试' : '解除归档失败，请稍后重试',
    )
    notifyError(err)
  } finally {
    archivingId.value = ''
  }
}

async function openArchiveRecord(project) {
  if (project?.role !== 'owner') return
  const seq = ++archiveRecordSeq
  archiveRecord.value = { project, record: null, loading: true, error: '' }
  try {
    const data = await getArchiveCheck(project.id)
    if (seq !== archiveRecordSeq || archiveRecord.value?.project.id !== project.id) return
    archiveRecord.value = {
      project,
      record: data?.latestRecord || null,
      loading: false,
      error: '',
    }
  } catch (err) {
    if (seq !== archiveRecordSeq || archiveRecord.value?.project.id !== project.id) return
    archiveRecord.value = {
      project,
      record: null,
      loading: false,
      error: errorText(err, '归档结项处置记录加载失败'),
    }
  }
}

function closeArchiveRecord() {
  archiveRecordSeq += 1
  archiveRecord.value = null
}

function retryArchiveRecord() {
  const project = archiveRecord.value?.project
  if (project) openArchiveRecord(project)
}

function applyFilters() {
  page.value = 1
  loadLogs()
  router.replace({
    query: {
      ...route.query,
      project: projectId.value || undefined,
    },
  })
}

function resetFilters() {
  projectId.value = ''
  actorInput.value = ''
  action.value = ''
  fromDate.value = ''
  toDate.value = ''
  applyFilters()
}

function goPage(next) {
  if (next < 1 || next > pageCount.value || loading.value) return
  page.value = next
  loadLogs()
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function exportCsv() {
  if (!logs.value.length) {
    notifySuccess('当前没有可导出的审计记录')
    return
  }
  const header = ['时间', '操作人', '操作', '对象', '项目', '来源 IP', '详情']
  const rows = logs.value.map((l) => [
    formatAt(l.createdAt),
    l.actor?.name || '系统',
    actionMeta(l.action).label,
    l.targetLabel || l.targetId || '',
    l.projectId || '',
    l.ip || '',
    l.detail || '',
  ])
  // Prevent spreadsheet formula execution for user-controlled text as well as CSV quoting.
  const esc = (v) => {
    let s = String(v ?? '')
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return `"${s.replace(/"/g, '""')}"`
  }
  const csv = [header, ...rows].map((line) => line.map(esc).join(',')).join('\r\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  saveBlob(blob, `审计日志-${new Date().toISOString().slice(0, 10)}.csv`)
  notifySuccess('已导出当前页审计日志')
}

async function exportAllCsv() {
  if (exportingAll.value) return
  if (!total.value) {
    notifySuccess('当前没有可导出的审计记录')
    return
  }
  exportingAll.value = true
  try {
    const { blob, filename } = await downloadAuditCsv(buildFilters())
    saveBlob(blob, filename || 'hesio-audit.csv')
    notifySuccess('已导出当前筛选条件下的全部审计日志')
  } catch (error) {
    notifyError(error?.message || '导出审计日志失败')
  } finally {
    exportingAll.value = false
  }
}

onMounted(async () => {
  await loadProjects()
  await loadLogs()
})
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <Icon name="lock" :size="13" />
          仅项目负责人与空间管理员可见 · 审计记录只追加、不可修改
        </div>
        <h1 class="page-title">操作审计与项目归档</h1>
        <p class="page-sub">记录关键操作的时间、操作人与对象，用于追溯；可按操作类型、操作人与本地日期筛选并导出，项目归档后历史内容仍可检索。</p>
      </div>
      <div class="page-actions">
        <button class="btn" :disabled="loading || !logs.length || exportingAll" data-action="export-audit-page" @click="exportCsv">
          <Icon name="download" :size="14" />
          导出本页 CSV
        </button>
        <button class="btn btn--primary" :disabled="loading || exportingAll || !total" data-action="export-audit-all" @click="exportAllCsv">
          <Icon name="download" :size="14" />
          {{ exportingAll ? '正在导出…' : '导出全部筛选结果' }}
        </button>
        <button class="btn" :disabled="loading || exportingAll" @click="loadLogs">
          <Icon name="refresh" :size="14" />
          刷新
        </button>
      </div>
    </div>

    <div class="sum">
      <div v-for="(s, i) in stats" :key="s.k" class="sum-item">
        <span class="si-n num">{{ s.n }}</span>
        <span class="si-k">{{ s.k }}</span>
        <i v-if="i < stats.length - 1" class="sum-div" />
      </div>
    </div>

    <div class="filters">
      <select v-model="projectId" class="sel sel--select" @change="applyFilters">
        <option value="">全部（我负责的项目）</option>
        <option v-for="p in ownerProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <select v-model="action" class="sel sel--select" @change="applyFilters">
        <option value="">全部操作</option>
        <option v-for="a in actionOptions" :key="a.value" :value="a.value">{{ a.label }}</option>
      </select>
      <input v-model="actorInput" class="f-input f-actor" placeholder="操作人（姓名/用户名）" @keyup.enter="applyFilters" />
      <input v-model="fromDate" type="date" class="f-input f-date" title="起始日期" />
      <span class="f-dash">→</span>
      <input v-model="toDate" type="date" class="f-input f-date" title="结束日期" />
      <button class="btn btn--sm btn--primary" @click="applyFilters">应用筛选</button>
      <button class="btn btn--sm btn--ghost" @click="resetFilters">重置</button>
      <span class="f-note">
        共 {{ total }} 条 · {{ projectId ? currentProject?.name || projectId : '我的全部项目' }} · 按时间倒序
      </span>
    </div>

    <div class="cols">
      <section class="panel table-panel">
        <div class="tr th">
          <span>时间</span>
          <span>操作人</span>
          <span>操作</span>
          <span>对象</span>
          <span>来源 IP</span>
        </div>
        <div class="tbody scroll-y">
          <div v-if="loading" class="state-panel">正在加载审计日志…</div>
          <div v-else-if="loadError" class="state-panel state-panel--error">
            {{ loadError }}
            <button class="btn btn--sm" @click="loadLogs">重试</button>
          </div>
          <div v-else-if="!logs.length" class="state-panel">
            当前筛选条件下没有审计记录。审计为只追加日志，写操作发生后不可修改或删除。
          </div>
          <template v-else>
            <div v-for="l in logs" :key="l.id" class="tr">
            <span class="num td-at">{{ formatAt(l.createdAt) }}</span>
            <span class="td-user">
              <PersonAvatar :name="l.actor?.name || '系统'" :size="20" />
              {{ l.actor?.name || '系统' }}
            </span>
            <span class="td-act" :class="{ 'is-key': actionMeta(l.action).key }">
              {{ actionMeta(l.action).label }}
            </span>
            <span class="td-target" :title="l.detail || l.targetLabel || ''">
              {{ l.targetLabel || l.targetId || '—' }}
            </span>
            <span class="num td-ip">{{ l.ip || '—' }}</span>
          </div>
          </template>
        </div>
        <footer v-if="total > pageSize" class="pager">
          <button class="btn btn--sm" :disabled="page <= 1 || loading" @click="goPage(page - 1)">上一页</button>
          <span class="pager-info num">{{ page }} / {{ pageCount }}</span>
          <button class="btn btn--sm" :disabled="page >= pageCount || loading" @click="goPage(page + 1)">下一页</button>
        </footer>
      </section>

      <aside class="side">
        <section class="panel archive-manage">
          <header class="panel-head">
            <h3 class="panel-title">项目归档</h3>
            <span class="panel-note">{{ activeOwnerProjects.length }} 个进行中</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="p in activeOwnerProjects" :key="p.id" class="arc arc--manage">
              <div class="arc-top">
                <Icon name="folder" :size="14" class="arc-ico" />
                <span class="arc-name">{{ p.name }}</span>
                <button
                  type="button"
                  class="btn btn--sm btn--danger archive-action"
                  :disabled="archiveBusy"
                  :aria-label="`归档项目 ${p.name}`"
                  @click="openArchive(p, 'archive')"
                >
                  归档
                </button>
              </div>
              <div class="arc-meta">
                <span>{{ p.memberCount }} 位成员</span>
                <i class="sep" />
                <span>{{ p.itemCount }} 个事项</span>
                <i class="sep" />
                <span class="arc-state">可写协作</span>
              </div>
            </div>
            <div v-if="!activeOwnerProjects.length" class="state-panel state-panel--sm">
              暂无可归档的进行中项目
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">已归档项目</h3>
            <span class="panel-note">{{ archivedProjects.length }}</span>
          </header>
          <div class="panel-body panel-body--flush">
            <div v-for="p in archivedProjects" :key="p.id" class="arc">
              <div class="arc-top">
                <Icon name="archive" :size="14" class="arc-ico" />
                <span class="arc-name">{{ p.name }}</span>
                <StatusPill status="closed" label="只读" />
              </div>
              <div class="arc-meta">
                <span>{{ p.memberCount }} 位成员</span>
                <i class="sep" />
                <span>{{ p.itemCount }} 个事项</span>
                <i class="sep" />
                <span class="num">更新于 {{ formatAt(p.updatedAt) }}</span>
              </div>
              <div v-if="p.role === 'owner'" class="arc-actions">
                <button
                  type="button"
                  class="btn btn--sm archive-record-action"
                  :aria-label="`查看结项处置 ${p.name}`"
                  @click="openArchiveRecord(p)"
                >
                  结项处置记录
                </button>
                <button
                  type="button"
                  class="btn btn--sm btn--primary archive-action"
                  :disabled="archiveBusy"
                  :aria-label="`解除归档 ${p.name}`"
                  @click="openArchive(p, 'restore')"
                >
                  {{ archivingId === p.id ? '处理中…' : '解除归档' }}
                </button>
              </div>
            </div>
            <div v-if="!archivedProjects.length" class="state-panel state-panel--sm">
              暂无已归档项目
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">审计规则</h3>
          </header>
          <div class="panel-body">
            <ul class="rules">
              <li>审计记录只追加：数据库触发器拒绝更新与删除，任何写操作都会留痕。</li>
              <li>仅项目负责人可查看本项目审计；未指定项目时汇总本人负责的全部项目。</li>
              <li>归档前需逐项处置未完成事项与待处理交付物；归档后项目转为只读，结项处置记录保存在归档记录中。</li>
              <li>归档不会删除讨论、资料与审计日志，历史关系图保持可查。</li>
            </ul>
          </div>
        </section>
      </aside>
    </div>

    <div v-if="archiveTarget" class="modal-mask" @click.self="closeArchive">
      <div
        class="modal confirm-modal closeout-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="archiveTarget.mode === 'archive' ? '确认归档项目' : '确认解除归档'"
      >
        <header class="mo-head">
          <h3 class="mo-title">{{ archiveDialogTitle }}</h3>
          <button class="mo-x" type="button" aria-label="关闭" :disabled="archiveBusy" @click="closeArchive">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <template v-if="archiveTarget.mode === 'archive'">
            <p class="confirm-text">
              归档后项目转为<strong>只读</strong>：事项、看板、图表、时间线、讨论、成果与关系等仍可查阅和检索，但不能再新增、编辑、验收、发起变更或贡献，也无法继续调整成员、AI 协作、画布与资料。
            </p>
            <p class="confirm-text">
              归档前须为未完成事项和待处理交付物逐项选择结项处置并填写说明。处置只保存在结项记录中，不改写原事项或交付物状态。
            </p>

            <div v-if="archiveCheckLoading" class="arc-check-state" role="status">
              正在检查未完成事项与待处理交付物…
            </div>

            <div v-else-if="archiveCheckError" class="arc-check-error">
              <p class="form-error" role="alert">{{ archiveCheckError }}</p>
              <button
                type="button"
                class="btn btn--sm co-retry"
                :disabled="archiveCheckLoading"
                @click="loadArchiveCheck(archiveTarget.project.id)"
              >
                重新检查
              </button>
            </div>

            <template v-else-if="archiveCheck">
              <div v-if="archiveBlockers.length" class="co-summary" role="status" aria-live="polite">
                <span class="co-summary-title">
                  <strong class="num">{{ archiveBlockers.length }}</strong> 项需在归档前处置
                </span>
                <span class="co-progress num">已处置 {{ closeoutProgress }} / {{ archiveBlockers.length }}</span>
              </div>
              <div v-else class="arc-check-state co-summary--clear" role="status">
                未发现未完成事项或待处理交付物，无需逐项处置，可直接归档。
              </div>

              <div v-if="archiveBlockers.length" class="co-list">
                <template v-for="b in archiveBlockers" :key="blockerKey(b)">
                  <div
                    v-if="resolutions[blockerKey(b)]"
                    class="closeout-item"
                    :data-kind="b.kind"
                    :data-blocker-id="b.id"
                  >
                    <div class="co-item-head">
                      <span class="co-badge" :class="b.kind === 'item' ? 'co-badge--item' : 'co-badge--delivery'">
                        {{ kindLabel(b.kind) }}
                      </span>
                      <span class="co-code num">{{ b.code }}</span>
                      <span class="co-title">{{ b.title }}</span>
                      <span class="co-status">{{ b.statusLabel }}</span>
                    </div>
                    <div class="co-item-meta">
                      <span v-if="b.ownerName">负责人 {{ b.ownerName }}</span>
                      <span v-if="b.stageName">阶段 {{ b.stageName }}</span>
                      <span v-if="b.itemCode">所属事项 {{ b.itemCode }} {{ b.itemTitle }}</span>
                      <span v-if="b.blocked" class="co-blocked">当前被阻塞</span>
                    </div>
                    <div class="co-fields">
                      <label class="co-field">
                        <span class="co-label">处置方式 <em>*</em></span>
                        <select
                          v-model="resolutions[blockerKey(b)].disposition"
                          class="f-input co-input co-disposition"
                          :aria-label="`处置方式 ${b.code} ${b.title}`"
                          @change="onDispositionChange(b)"
                        >
                          <option value="">请选择处置方式</option>
                          <option value="carry_over">后续跟进（由成员继续推进）</option>
                          <option value="waived">不再推进（确认放弃）</option>
                        </select>
                      </label>
                      <label
                        v-if="resolutions[blockerKey(b)].disposition === 'carry_over'"
                        class="co-field"
                      >
                        <span class="co-label">后续跟进人 <em>*</em></span>
                        <select
                          v-model="resolutions[blockerKey(b)].followUpOwnerId"
                          class="f-input co-input co-followup"
                          :aria-label="`后续跟进人 ${b.code} ${b.title}`"
                        >
                          <option value="">请选择项目成员</option>
                          <option v-for="m in archiveCheck.followUpMembers || []" :key="m.id" :value="m.id">
                            {{ memberOptionLabel(m) }}
                          </option>
                        </select>
                      </label>
                    </div>
                    <label class="co-field co-note-field">
                      <span class="co-label">处置说明 <em>*</em></span>
                      <textarea
                        v-model="resolutions[blockerKey(b)].note"
                        class="f-input co-input co-note"
                        rows="2"
                        maxlength="500"
                        placeholder="写明后续安排或不再推进的原因（必填，最多 500 字）"
                        :aria-label="`处置说明 ${b.code} ${b.title}`"
                      />
                    </label>
                  </div>
                </template>
              </div>

              <label class="co-field co-note-field">
                <span class="co-label">整体结项说明 <small>可选，最多 1000 字</small></span>
                <textarea
                  v-model="archiveNote"
                  class="f-input co-input co-overall-note"
                  rows="2"
                  maxlength="1000"
                  placeholder="补充本次归档的背景或交接约定"
                  aria-label="整体结项说明"
                />
              </label>

              <p v-if="archiveBlockers.length && !closeoutReady" class="co-hint">
                请为每一项选择处置方式、填写说明；选择「后续跟进」时还需指定项目内的跟进人。
              </p>
            </template>
          </template>
          <template v-else>
            <p class="confirm-text">
              解除归档后项目恢复为进行中，具有写入权限的成员可以继续编辑事项、讨论、成员与 AI 设置；此操作会记入项目审计日志。
            </p>
          </template>
          <p v-if="archiveError" class="form-error" role="alert">{{ archiveError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" type="button" :disabled="archiveBusy" @click="closeArchive">取消</button>
          <button
            class="btn"
            :class="archiveTarget.mode === 'archive' ? 'btn--danger-solid' : 'btn--primary'"
            type="button"
            :disabled="!canConfirmArchive"
            @click="confirmArchive"
          >
            {{ archiveBusy ? '处理中…' : archiveTarget.mode === 'archive' ? '确认归档' : '确认解除归档' }}
          </button>
        </footer>
      </div>
    </div>

    <div v-if="archiveRecord" class="modal-mask" @click.self="closeArchiveRecord">
      <div
        class="modal closeout-record-modal"
        role="dialog"
        aria-modal="true"
        aria-label="归档结项处置记录"
      >
        <header class="mo-head">
          <div>
            <h3 class="mo-title">结项处置记录</h3>
            <p class="record-sub">{{ archiveRecord.project.name }}</p>
          </div>
          <button class="mo-x" type="button" aria-label="关闭结项处置记录" @click="closeArchiveRecord">
            <Icon name="x" :size="16" />
          </button>
        </header>
        <div class="mo-body">
          <div v-if="archiveRecord.loading" class="arc-check-state" role="status">
            正在加载归档结项处置记录…
          </div>
          <div v-else-if="archiveRecord.error" class="arc-check-error">
            <p class="form-error" role="alert">{{ archiveRecord.error }}</p>
            <button type="button" class="btn btn--sm co-retry" @click="retryArchiveRecord">重试</button>
          </div>
          <div v-else-if="!archiveRecord.record" class="arc-check-state">
            该项目尚未归档，暂无结项处置记录。
          </div>
          <template v-else>
            <p class="record-meta">
              <span>{{ archiveRecord.record.archivedBy?.name || '未知操作人' }}</span>
              于 <span class="num">{{ formatAt(archiveRecord.record.archivedAt) }}</span> 执行归档
            </p>
            <div class="record-stats">
              <span class="record-stat">阻断项 <strong class="num">{{ archiveRecord.record.blockerCount }}</strong></span>
              <span class="record-stat record-stat--carry">后续跟进 <strong class="num">{{ archiveRecord.record.carryOverCount }}</strong></span>
              <span class="record-stat record-stat--waived">不再推进 <strong class="num">{{ archiveRecord.record.waivedCount }}</strong></span>
            </div>
            <div v-if="archiveRecord.record.note" class="record-note">
              <span class="co-label">整体结项说明</span>
              <p>{{ archiveRecord.record.note }}</p>
            </div>
            <div v-if="archiveRecord.record.resolutions?.length" class="record-list">
              <div
                v-for="r in archiveRecord.record.resolutions"
                :key="`${r.kind}:${r.blockerId}`"
                class="record-item"
                :data-kind="r.kind"
                :data-blocker-id="r.blockerId"
              >
                <div class="record-item-head">
                  <span
                    class="co-badge"
                    :class="r.disposition === 'carry_over' ? 'co-badge--carry' : 'co-badge--waived'"
                  >
                    {{ dispositionLabel(r.disposition) }}
                  </span>
                  <span class="co-badge co-badge--plain">{{ kindLabel(r.kind) }}</span>
                  <span class="co-code num">{{ r.code }}</span>
                  <span class="co-title">{{ r.title }}</span>
                </div>
                <div class="record-item-meta">
                  <span>归档时状态 {{ r.status || '—' }}</span>
                  <span v-if="r.disposition === 'carry_over'">
                    跟进人 {{ r.followUpOwner?.name || '—' }}
                  </span>
                </div>
                <p class="record-item-note">{{ r.note }}</p>
              </div>
            </div>
            <div v-else class="arc-check-state">本次归档没有未完成的阻断项，未逐项处置。</div>
          </template>
        </div>
        <footer class="mo-foot">
          <button class="btn" type="button" @click="closeArchiveRecord">关闭</button>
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
  gap: 26px;
  padding: 14px 22px;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sum-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  position: relative;
}

.si-n {
  font-size: 20px;
  letter-spacing: -0.3px;
}

.si-k {
  font-size: 11.5px;
  color: var(--txt-3);
}

.sum-div {
  position: absolute;
  right: -13px;
  top: -2px;
  width: 1px;
  height: 22px;
  background: var(--line);
}

.filters {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.sel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 11.5px;
  color: var(--txt-2);
}

.sel--select {
  padding: 0 8px;
  min-width: 140px;
}

.sel:hover {
  border-color: var(--line-2);
  color: var(--txt);
}

.f-input {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 11.5px;
  color: var(--txt);
}

.f-actor {
  width: 170px;
  background: var(--bg-sunken);
}

.f-date {
  width: 140px;
  color: var(--txt-2);
}

.f-dash {
  font-size: 11px;
  color: var(--txt-3);
}

.f-note {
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

.table-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.tr {
  display: grid;
  grid-template-columns: 148px 130px 96px minmax(0, 1fr) 110px;
  align-items: center;
  gap: 12px;
  padding: 11px 18px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}

.th {
  background: var(--bg-sunken);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.tbody {
  flex: 1 1 auto;
  min-height: 0;
}

.td-at {
  font-size: 11px;
  color: var(--txt-3);
}

.td-user {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-act {
  font-size: 11.5px;
  color: var(--txt-2);
}

.td-act.is-key {
  color: var(--st-doing-fg);
}

.td-target {
  font-size: 11.5px;
  color: var(--txt-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.td-ip {
  font-size: 10.5px;
  color: var(--txt-3);
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 34px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--error {
  color: var(--st-block-fg);
}

.state-panel--sm {
  padding: 20px 16px;
  font-size: 11.5px;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 10px 18px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
  flex: 0 0 auto;
}

.pager-info {
  font-size: 11px;
  color: var(--txt-3);
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.arc {
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
}

.arc:last-child {
  border-bottom: 0;
}

.arc-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arc-ico {
  color: var(--txt-3);
}

.arc-name {
  flex: 1 1 auto;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arc-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 8px;
  font-size: 10.5px;
  color: var(--txt-3);
  flex-wrap: wrap;
}

.archive-action {
  flex: 0 0 auto;
}

.arc-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.arc-state {
  color: var(--st-doing-fg);
}

.btn--danger {
  color: var(--st-block-fg);
}
.btn--danger:hover:not(:disabled) {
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
  max-width: 500px;
}
.closeout-modal {
  max-width: 660px;
}
.closeout-modal .mo-body,
.closeout-record-modal .mo-body {
  max-height: min(64vh, 580px);
  overflow-y: auto;
}
.arc-check-state {
  padding: 14px 12px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-3);
  text-align: center;
}
.arc-check-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.co-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md);
  background: var(--warn-bg);
  font-size: 12px;
  color: var(--txt-2);
}
.co-summary-title strong {
  font-size: 14px;
  color: var(--txt);
}
.co-progress {
  color: var(--st-doing-fg);
  font-weight: 600;
  white-space: nowrap;
}
.co-summary--clear {
  text-align: left;
  border-style: solid;
  border-color: var(--line);
}
.co-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.closeout-item {
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card-2);
}
.co-item-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 7px;
}
.co-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
  color: var(--txt-2);
  background: var(--bg-card);
}
.co-badge--item,
.co-badge--carry {
  color: var(--st-doing-fg);
  background: var(--st-doing-bg);
}
.co-badge--delivery {
  color: var(--st-review-fg);
  background: var(--st-review-bg);
}
.co-badge--waived {
  color: var(--txt-2);
  background: var(--bg-card);
  border: 1px solid var(--line-2);
}
.co-badge--plain {
  color: var(--txt-3);
  background: var(--bg-card);
  font-weight: 500;
}
.co-code {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--txt-2);
}
.co-title {
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--txt);
  overflow-wrap: anywhere;
}
.co-status {
  margin-left: auto;
  font-size: 11px;
  color: var(--st-review-fg);
  white-space: nowrap;
}
.co-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 5px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}
.co-blocked {
  color: var(--st-block-fg);
}
.co-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.co-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.co-note-field {
  margin-top: 8px;
}
.co-label {
  font-size: 11px;
  line-height: 1.5;
  color: var(--txt-3);
}
.co-label em {
  font-style: normal;
  color: var(--st-block-fg);
}
.co-label small {
  margin-left: 5px;
  color: var(--txt-3);
  font-weight: 400;
}
.co-input {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
}
.co-input.f-input {
  height: 34px;
  padding: 0 9px;
  background: var(--bg-card);
  font-family: inherit;
}
.co-input.f-input:focus {
  outline: none;
  border-color: var(--brand);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 16%, transparent);
}
textarea.co-input.f-input {
  height: auto;
  min-height: 54px;
  padding: 8px 9px;
  line-height: 1.6;
  resize: vertical;
}
.co-input::placeholder {
  color: var(--txt-3);
}
.co-retry {
  flex: 0 0 auto;
}
.co-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}
.closeout-record-modal {
  max-width: 640px;
}
.record-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--txt-3);
  overflow-wrap: anywhere;
}
.record-meta {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-2);
}
.record-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.record-stat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--bg-card-2);
  font-size: 11px;
  color: var(--txt-2);
}
.record-stat--carry {
  color: var(--st-doing-fg);
}
.record-stat--waived {
  color: var(--txt-2);
}
.record-note {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}
.record-note p {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.record-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.record-item {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-card-2);
}
.record-item-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--txt);
}
.record-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}
.record-item-note {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 560px) {
  .co-fields {
    grid-template-columns: 1fr;
  }
  .closeout-modal .mo-body,
  .closeout-record-modal .mo-body {
    max-height: 66vh;
    padding-left: 14px;
    padding-right: 14px;
  }
}
@keyframes mo-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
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
.mo-x:hover:not(:disabled) {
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
.confirm-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--txt-2);
}
.confirm-text strong {
  color: var(--txt);
  font-weight: 600;
}
.mo-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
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

.rules {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rules li {
  display: flex;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-2);
}

.rules li::before {
  content: '';
  width: 4px;
  height: 4px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--txt-3);
  flex: 0 0 auto;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
