<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { listAuditLogs } from '@/api/audit'
import { listProjects, updateProject } from '@/api/projects'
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
const archiveBusy = computed(() => !!archivingId.value)
const archiveDialogTitle = computed(() => {
  const target = archiveTarget.value
  if (!target) return ''
  return target.mode === 'archive'
    ? `归档项目「${target.project.name}」？`
    : `解除归档「${target.project.name}」？`
})

const stats = computed(() => [
  { n: total.value, k: '操作记录' },
  { n: logs.value.length, k: '本页记录' },
  { n: `${page.value}/${pageCount.value}`, k: '页码' },
  { n: 180, k: '日志保留（天）' },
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

function buildQuery() {
  const query = { page: page.value, pageSize }
  if (projectId.value) query.project = projectId.value
  if (actorInput.value.trim()) query.actor = actorInput.value.trim()
  if (action.value) query.action = action.value
  if (fromDate.value) query.from = `${fromDate.value}T00:00:00.000Z`
  if (toDate.value) query.to = `${toDate.value}T23:59:59.999Z`
  return query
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

function openArchive(project, mode) {
  if (archiveBusy.value || project?.role !== 'owner') return
  archiveError.value = ''
  archiveTarget.value = { project, mode }
}

function closeArchive() {
  if (archiveBusy.value) return
  archiveTarget.value = null
  archiveError.value = ''
}

async function confirmArchive() {
  const target = archiveTarget.value
  if (!target || archiveBusy.value) return
  const project = target.project
  archivingId.value = project.id
  archiveError.value = ''
  try {
    await updateProject(project.id, {
      status: target.mode === 'archive' ? 'archived' : 'active',
    })
    await loadProjects()
    await loadLogs()
    archiveTarget.value = null
    notifySuccess(
      target.mode === 'archive'
        ? `项目「${project.name}」已归档，现为只读`
        : `项目「${project.name}」已解除归档，可继续协作`,
    )
  } catch (err) {
    archiveError.value = err?.message || (target.mode === 'archive' ? '归档失败，请稍后重试' : '解除归档失败，请稍后重试')
    notifyError(err)
  } finally {
    archivingId.value = ''
  }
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
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const csv = [header, ...rows].map((line) => line.map(esc).join(',')).join('\r\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `审计日志-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  notifySuccess('已导出当前页审计日志')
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
        <p class="page-sub">记录关键操作的时间、操作人与对象，用于追溯；项目归档后转为只读，历史内容仍可检索。</p>
      </div>
      <div class="page-actions">
        <button class="btn" :disabled="loading || !logs.length" @click="exportCsv">
          <Icon name="download" :size="14" />
          导出 CSV
        </button>
        <button class="btn" :disabled="loading" @click="loadLogs">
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
              <li>归档后项目转为只读：可查看、可搜索，不能新增或修改事项。</li>
              <li>归档不会删除讨论、资料与审计日志，历史关系图保持可查。</li>
            </ul>
          </div>
        </section>
      </aside>
    </div>

    <div v-if="archiveTarget" class="modal-mask" @click.self="closeArchive">
      <div
        class="modal confirm-modal"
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
              历史数据、审计记录与通知不会删除。项目负责人可随时在此页「已归档项目」中解除归档，恢复协作。
            </p>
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
            :disabled="archiveBusy"
            @click="confirmArchive"
          >
            {{ archiveBusy ? '处理中…' : archiveTarget.mode === 'archive' ? '确认归档' : '确认解除归档' }}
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
