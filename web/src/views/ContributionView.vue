<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import { listContributions, confirmContribution, disputeContribution } from '@/api/contributions'
import { getProject, listProjects } from '@/api/projects'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const router = useRouter()
const { state: auth, user, ensureLoaded } = useAuth()
const { notifyError, notifySuccess, notifyInfo } = useToast()

const projects = ref([])
const projectId = ref('')
const project = ref(null)
const rows = ref([])
const loading = ref(false)
const loadError = ref('')
const savingId = ref('')
const busy = ref(false)

const disputeTarget = ref(null)
const disputeNote = ref('')
const disputeError = ref('')
const disputeSaving = ref(false)

const role = computed(() => project.value?.role || null)
const canDecideAny = computed(() => role.value === 'owner' || role.value === 'member')
const projectName = computed(() => project.value?.name || '')

function canDecideRow(row) {
  if (!row) return false
  if (role.value === 'owner') return true
  if (role.value !== 'member') return false
  return row.member?.id && row.member.id === user.value?.id
}

const pending = computed(() => rows.value.filter((r) => r.status === 'pending').length)
const confirmed = computed(() => rows.value.filter((r) => r.status === 'confirmed').length)
const disputed = computed(() => rows.value.filter((r) => r.status === 'disputed').length)

const itemCount = computed(() => {
  const ids = new Set()
  rows.value.forEach((r) => (r.items || []).forEach((it) => ids.add(it.itemId || it.title)))
  return ids.size
})

const evidenceTotal = (row) => (row.evidence || []).reduce((sum, e) => sum + (Number(e.count) || 0), 0)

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
    list.push(`当前有 ${pending.value} 条待确认记录，确认后才会进入项目复盘。`)
  } else {
    list.push('本周期贡献记录已全部处理，无待确认项。')
  }
  if (disputed.value) {
    list.push(`存在 ${disputed.value} 条异议记录，项目负责人可在复盘前补充说明。`)
  } else {
    list.push('暂无成员提出异议，贡献事实与系统记录一致。')
  }
  if (perPerson.value.length) {
    list.push(
      `贡献覆盖 ${perPerson.value.length} 位成员、${itemCount.value} 个事项，共 ${rows.value.length} 条汇总记录。`,
    )
  } else {
    list.push('当前项目还没有贡献汇总记录，协作产生事实后自动汇总。')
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

function pickProject(id) {
  if (!id || id === projectId.value) return
  projectId.value = id
  const query = { ...route.query, project: id }
  router.replace({ query })
  loadRows()
}

async function loadProjects() {
  try {
    const list = await listProjects()
    projects.value = list?.items || []
    const fromQuery = route.query.project
    const fallback = projects.value[0]?.id || ''
    const target = projects.value.some((p) => p.id === fromQuery) ? fromQuery : fallback
    if (target !== projectId.value) {
      projectId.value = target
      if (target && fromQuery !== target) router.replace({ query: { ...route.query, project: target } })
    }
  } catch (err) {
    notifyError(err)
  }
}

async function loadRows() {
  if (!projectId.value) {
    project.value = null
    rows.value = []
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const [detail, list] = await Promise.all([
      getProject(projectId.value),
      listContributions({ project: projectId.value }),
    ])
    project.value = detail
    rows.value = list?.items || []
  } catch (err) {
    loadError.value = err?.message || '贡献数据加载失败'
    rows.value = []
    notifyError(err)
  } finally {
    loading.value = false
  }
}

function replaceRow(next) {
  if (!next?.id) return
  rows.value = rows.value.map((r) => (r.id === next.id ? next : r))
}

async function confirmRow(row) {
  if (!canDecideRow(row) || savingId.value) return
  savingId.value = row.id
  try {
    const next = await confirmContribution(row.id, {})
    replaceRow(next)
    notifySuccess(`已确认 ${next?.member?.name || row.member?.name || '成员'} 的贡献`)
  } catch (err) {
    notifyError(err)
  } finally {
    savingId.value = ''
  }
}

async function confirmAll() {
  const targets = rows.value.filter((r) => r.status !== 'confirmed' && canDecideRow(r))
  if (!targets.length || busy.value) return
  busy.value = true
  let ok = 0
  for (const row of targets) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const next = await confirmContribution(row.id, {})
      replaceRow(next)
      ok += 1
    } catch (err) {
      notifyError(err)
    }
  }
  busy.value = false
  if (ok) notifySuccess(`已确认 ${ok} 条贡献记录`)
}

function openDispute(row) {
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
    replaceRow(next)
    notifySuccess('异议已提交，项目负责人会收到通知')
    disputeTarget.value = null
    disputeNote.value = ''
  } catch (err) {
    disputeError.value = err?.message || '异议提交失败'
    notifyError(err)
  } finally {
    disputeSaving.value = false
  }
}

function exportCsv() {
  if (!rows.value.length) {
    notifyInfo('当前没有可导出的贡献记录')
    return
  }
  const header = ['项目', '成员', '事项', '类型', '事实记录数', '状态', '备注']
  const text = rows.value.map((r) => [
    projectName.value,
    r.member?.name || '',
    (r.items || []).map((it) => it.title).join(' / '),
    (r.types || []).join(' / '),
    String(evidenceTotal(r)),
    statusOf(r).label,
    r.note || '',
  ])
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const csv = [header, ...text].map((line) => line.map(esc).join(',')).join('\r\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `贡献确认-${projectName.value || '项目'}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  notifySuccess('已导出当前项目的贡献 CSV')
}

watch(
  () => route.query.project,
  (id) => {
    if (id && id !== projectId.value) {
      projectId.value = id
      loadRows()
    }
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
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <Icon name="check" :size="13" />
          贡献事实汇总 · {{ projectName || '全部项目' }}
        </div>
        <h1 class="page-title">贡献确认</h1>
        <p class="page-sub">贡献只记录系统里已有的协作事实（提交、评审、验收、讨论），成员确认后进入项目复盘。</p>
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
        <button
          class="btn btn--primary"
          :disabled="busy || !canDecideAny || !rows.some((r) => r.status !== 'confirmed' && canDecideRow(r))"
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
        <Icon name="sparkle" :size="13" />
        贡献由系统按事实自动汇总，可确认或提出异议，但不能手工新增
      </div>
    </div>

    <div class="cols">
      <div class="list scroll-y">
        <div v-if="loading" class="panel state-panel">正在加载贡献记录…</div>
        <div v-else-if="loadError" class="panel state-panel state-panel--error">
          {{ loadError }}
          <button class="btn btn--sm" @click="loadRows">重试</button>
        </div>
        <div v-else-if="!rows.length" class="panel state-panel">
          当前项目还没有贡献汇总记录。成员产生提交、评审、验收或讨论后，贡献会自动汇总到这里。
        </div>

        <template v-else>
          <section v-for="r in rows" :key="r.id" class="panel item-panel">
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
              <div class="mem-items">
                <span v-for="it in r.items" :key="it.itemId || it.title" class="chip">{{ it.title }}</span>
                <span v-if="!(r.items || []).length" class="mem-kind">未关联事项</span>
              </div>
              <div class="mem-kind">
                {{ (r.types || []).join(' · ') || '协作事实' }}
                <i class="sep" />
                {{ evidenceTotal(r) }} 条事实记录
                <i class="sep" />
                {{ r.updatedAt ? new Date(r.updatedAt).toLocaleString('zh-CN') : '—' }}
              </div>
              <div v-if="r.note" class="mem-note">
                <Icon name="alert" :size="12" />
                {{ r.note }}
              </div>
            </div>
            <div v-if="canDecideRow(r)" class="mem-right">
              <div class="mem-acts">
                <button
                  v-if="r.status !== 'confirmed'"
                  class="btn btn--sm"
                  :disabled="savingId === r.id"
                  @click="confirmRow(r)"
                >
                  {{ savingId === r.id ? '提交中…' : '确认' }}
                </button>
                <button
                  class="btn btn--sm btn--ghost"
                  :disabled="savingId === r.id"
                  @click="openDispute(r)"
                >
                  异议
                </button>
              </div>
            </div>
          </div>
        </section>
        </template>

        <p v-if="rows.length && role === 'viewer'" class="note">当前为查看者，只能浏览贡献记录，无法确认或提出异议。</p>
        <p v-else-if="rows.length && role === 'member'" class="note">成员可确认或异议自己的贡献记录；项目负责人可处理全部记录。</p>
      </div>

      <!-- 右栏 -->
      <aside class="side">
        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">按成员汇总</h3>
            <span class="panel-note">本周期</span>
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
            <p class="note">复盘报告按当前确认状态导出，异议记录会随附其中。</p>
          </div>
        </section>
      </aside>
    </div>

    <!-- 异议弹层 -->
    <div v-if="disputeTarget" class="modal-mask" @click.self="closeDispute">
      <div class="modal">
        <header class="mo-head">
          <h3>提出异议</h3>
          <button class="mo-close" @click="closeDispute"><Icon name="x" :size="15" /></button>
        </header>
        <div class="mo-body">
          <p class="note">
            对 {{ disputeTarget.member?.name || '该成员' }} 的贡献记录提出异议，理由会同步给项目负责人并写入审计。
          </p>
          <div class="field">
            <span class="label">异议理由（必填）</span>
            <textarea
              v-model="disputeNote"
              class="field"
              rows="4"
              maxlength="2000"
              placeholder="说明与系统事实不一致的地方，例如某项成果未实际提交…"
            />
          </div>
          <p v-if="disputeError" class="form-error">{{ disputeError }}</p>
        </div>
        <footer class="mo-foot">
          <button class="btn" :disabled="disputeSaving" @click="closeDispute">取消</button>
          <button class="btn btn--primary" :disabled="disputeSaving" @click="submitDispute">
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
</style>
