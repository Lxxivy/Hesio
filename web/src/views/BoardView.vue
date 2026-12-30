<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useAuth } from '@/composables/useAuth'
import { notifyError, notifySuccess } from '@/composables/useToast'
import { itemsApi, projectsApi } from '@/api'

/**
 * 项目看板（live）：五列直接由 items.status 分组（draft 不进入列；已取消列只读，不提供新建），
 * 负责人 / 类型 / 阶段 / 阻塞筛选全部写在 URL query 上，刷新与分享都可复现。
 */
const COLUMNS = [
  { status: 'todo', title: '待开始' },
  { status: 'doing', title: '处理中' },
  { status: 'review', title: '待验收' },
  { status: 'done', title: '已完成' },
  { status: 'cancelled', title: '已取消', readonly: true },
]
const CREATE_STATUS = ['todo', 'doing', 'review', 'done']
const CREATE_STATUS_LABEL = {
  todo: '待开始',
  doing: '处理中',
  review: '待验收',
  done: '已完成',
}

const route = useRoute()
const router = useRouter()
const auth = useAuth()

const projectId = computed(() => String(route.params.projectId || 'hesio'))
const me = computed(() => auth.user.value)

const state = reactive({
  loading: true,
  error: '',
  project: null,
  items: [],
})

const ownerFilter = computed(() =>
  typeof route.query.owner === 'string' ? route.query.owner : '',
)
const typeFilter = computed(() =>
  ['task', 'decision', 'issue'].includes(route.query.type) ? route.query.type : '',
)
const stageFilter = computed(() =>
  typeof route.query.stage === 'string' ? route.query.stage : '',
)
// 「仅我负责」= 负责人筛选正好是自己（与 toggleMine 写入 owner 的约定一致），外部带 mine=1 也兼容
const onlyMine = computed(
  () =>
    Boolean(me.value?.id && ownerFilter.value === me.value.id) ||
    (route.query.mine === '1' && !ownerFilter.value),
)
const blockedOnly = computed(() => route.query.blocked === '1')

const hasFilters = computed(
  () =>
    Boolean(ownerFilter.value || typeFilter.value || stageFilter.value) ||
    onlyMine.value ||
    blockedOnly.value,
)

const canWrite = computed(() => Boolean(state.project) && state.project.role !== 'viewer' && state.project.status !== 'archived')
const writableMembers = computed(() =>
  (state.project?.members || []).filter((m) => m.role !== 'viewer' && m.user),
)

const create = reactive({
  open: false,
  submitting: false,
  error: '',
  form: {
    title: '',
    type: 'task',
    status: 'todo',
    ownerId: '',
    stageId: '',
    parentId: '',
    dueDate: '',
    acceptance: '完成并通过验收',
  },
})

function setQuery(patch) {
  const next = { ...route.query }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '' || value === false) {
      delete next[key]
    } else {
      next[key] = String(value)
    }
  }
  router.replace({ path: route.path, query: next })
}

async function fetchAllItems(query) {
  const collected = []
  let current = 1
  let total = Infinity
  while (collected.length < total && current <= 20) {
    const data = await itemsApi.listItems({ ...query, page: current, pageSize: 100 })
    const batch = Array.isArray(data?.items) ? data.items : []
    total = Number(data?.total ?? batch.length)
    collected.push(...batch)
    if (!batch.length) break
    current += 1
  }
  return collected
}

function serverQuery() {
  const query = { project: projectId.value }
  if (ownerFilter.value) query.ownerId = ownerFilter.value
  if (typeFilter.value) query.type = typeFilter.value
  if (stageFilter.value) query.stageId = stageFilter.value
  if (blockedOnly.value) query.blocked = 'true'
  return query
}

async function load() {
  state.loading = true
  state.error = ''
  try {
    const [project, items] = await Promise.all([
      projectsApi.getProject(projectId.value),
      fetchAllItems(serverQuery()),
    ])
    state.project = project
    state.items = items
  } catch (error) {
    state.error = error?.message || '看板加载失败'
    state.project = null
    state.items = []
  } finally {
    state.loading = false
  }
}

watch(
  () => [
    projectId.value,
    ownerFilter.value,
    typeFilter.value,
    stageFilter.value,
    onlyMine.value,
    blockedOnly.value,
  ],
  () => load(),
  { immediate: true },
)

watch(
  [() => route.query.new, canWrite, () => state.loading],
  ([flag, writable, loading]) => {
    if (!flag || loading || create.open) return
    const parent = typeof route.query.parent === 'string' ? route.query.parent : ''
    if (writable) openCreate('todo', parent)
    else notifyError('只读成员不能新建事项')
    setQuery({ new: null, parent: null })
  },
  { immediate: true },
)

const parentOptions = ref([])

const workItems = computed(() =>
  state.items.filter((item) => item.type !== 'milestone'),
)
const draftCount = computed(
  () => workItems.value.filter((item) => item.status === 'draft').length,
)
const cancelledCount = computed(
  () => workItems.value.filter((item) => item.status === 'cancelled').length,
)
const milestoneCount = computed(
  () => state.items.filter((item) => item.type === 'milestone').length,
)
const total = computed(() => workItems.value.length)

const columns = computed(() =>
  COLUMNS.map((column) => ({
    ...column,
    list: workItems.value.filter((item) => item.status === column.status),
  })),
)

function typeLabel(item) {
  if (item?.tags?.includes('issue')) return '问题'
  if (item?.type === 'issue') return '问题'
  if (item?.type === 'decision') return '决策'
  return '任务'
}

function typeTone(item) {
  const label = typeLabel(item)
  return label === '问题' ? 'is-issue' : label === '决策' ? 'is-dec' : ''
}

function fmtDate(value) {
  const text = typeof value === 'string' ? value.slice(0, 10) : ''
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  return match ? `${match[2]}-${match[3]}` : '未排期'
}

function acceptanceDone(item) {
  return (item.acceptance || []).filter((entry) => entry.done).length
}

function toggleMine() {
  setQuery({ owner: onlyMine.value ? null : me.value?.id || null, mine: null })
}

function toggleBlocked() {
  setQuery({ blocked: blockedOnly.value ? null : '1' })
}

function clearFilters() {
  setQuery({
    owner: null,
    type: null,
    stage: null,
    mine: null,
    blocked: null,
    status: null,
    q: null,
    new: null,
  })
}

async function openCreate(status, parentId = '') {
  if (!canWrite.value) return
  create.open = true
  create.error = ''
  create.submitting = false
  create.form.title = ''
  create.form.type = 'task'
  create.form.status = CREATE_STATUS.includes(status) ? status : 'todo'
  create.form.ownerId =
    (state.project?.role !== 'viewer' && me.value?.id) ||
    writableMembers.value[0]?.user?.id ||
    ''
  create.form.stageId =
    state.project?.currentStage?.id || state.project?.stages?.[0]?.id || ''
  create.form.parentId = parentId || ''
  create.form.dueDate = ''
  create.form.acceptance = '完成并通过验收'
  // 看板筛选后 state.items 可能不完整；打开弹层时取全量项目事项供选择上级。
  parentOptions.value = state.items.filter((it) => it.projectId === projectId.value || it.projectId == null)
  try {
    parentOptions.value = await fetchAllItems({ project: projectId.value })
  } catch {
    // 取不到全量时沿用当前列表，不阻断新建。
  }
}

function closeCreate() {
  if (create.submitting) return
  create.open = false
  create.error = ''
}

async function submitCreate() {
  create.error = ''
  const title = create.form.title.trim()
  const acceptance = create.form.acceptance.trim()
  if (!title) {
    create.error = '请填写事项标题'
    return
  }
  if (!create.form.ownerId) {
    create.error = '请选择负责人'
    return
  }
  if (!create.form.stageId) {
    create.error = '请选择阶段'
    return
  }
  if (!acceptance) {
    create.error = '请填写至少一条验收条件'
    return
  }
  create.submitting = true
  try {
    await itemsApi.createItem({
      projectId: projectId.value,
      title,
      type: create.form.type,
      status: create.form.status,
      ownerId: create.form.ownerId,
      stageId: create.form.stageId,
      parentId: create.form.parentId || null,
      dueDate: create.form.dueDate || null,
      acceptance: [{ text: acceptance }],
    })
    create.open = false
    notifySuccess('事项已创建')
    await load()
  } catch (error) {
    create.error = error?.message || '创建失败'
  } finally {
    create.submitting = false
  }
}
</script>

<template>
  <div class="page">
    <ArchivedNotice :project="state.project" />
    <div class="page-head">
      <div>
        <div class="crumb-line">
          <span>{{ state.project?.name || '项目' }}</span>
          <i class="sep" />
          <span class="muted">
            {{ state.project?.currentStage?.name ? `${state.project.currentStage.name}阶段` : '未分阶段' }}
          </span>
        </div>
        <h1 class="page-title">工作事项看板</h1>
        <p class="page-sub">{{ state.project?.goal || '按状态推进项目事项' }}</p>
      </div>

      <div class="page-actions">
        <div v-if="state.project?.members?.length" class="avatars members">
          <PersonAvatar
            v-for="member in state.project.members.slice(0, 6)"
            :key="member.user.id"
            :name="member.user.name"
            :size="24"
          />
          <span v-if="state.project.members.length > 6" class="more-members num">
            +{{ state.project.members.length - 6 }}
          </span>
        </div>
        <button v-if="canWrite" class="btn btn--primary" @click="openCreate('todo')">
          <Icon name="plus" :size="14" />
          新建事项
        </button>
      </div>
    </div>

    <div v-if="state.error" class="note note--warn err-bar">
      <Icon name="alert" :size="14" />
      <span>{{ state.error }}</span>
      <button class="btn btn--sm err-retry" @click="load">重试</button>
    </div>

    <div class="toolbar">
      <ProjectViewTabs />

      <div class="filters">
        <select
          class="chip select-chip"
          :value="ownerFilter"
          aria-label="按负责人筛选"
          @change="setQuery({ owner: $event.target.value || null, mine: null })"
        >
          <option value="">全部负责人</option>
          <option
            v-for="member in state.project?.members || []"
            :key="member.user.id"
            :value="member.user.id"
          >
            {{ member.user.name }}
          </option>
        </select>
        <select
          class="chip select-chip"
          :value="typeFilter"
          aria-label="按类型筛选"
          @change="setQuery({ type: $event.target.value || null })"
        >
          <option value="">全部类型</option>
          <option value="task">任务</option>
          <option value="issue">问题</option>
          <option value="decision">决策</option>
        </select>
        <select
          class="chip select-chip"
          :value="stageFilter"
          aria-label="按阶段筛选"
          @change="setQuery({ stage: $event.target.value || null })"
        >
          <option value="">全部阶段</option>
          <option
            v-for="stage in state.project?.stages || []"
            :key="stage.id"
            :value="stage.id"
          >
            {{ stage.name }}
          </option>
        </select>
        <button class="chip" :class="{ 'is-active': onlyMine }" @click="toggleMine">
          仅我负责
        </button>
        <button class="chip" :class="{ 'is-active': blockedOnly }" @click="toggleBlocked">
          有阻塞
        </button>
        <button v-if="hasFilters" class="chip" @click="clearFilters">清除筛选</button>
      </div>

      <div class="toolbar-right">
        <span class="toolbar-note num">
          {{ state.loading ? '统计中…' : `${total} 项` }}
          <template v-if="draftCount"> · {{ draftCount }} 草稿</template>
          <template v-if="cancelledCount"> · {{ cancelledCount }} 已取消</template>
          <template v-if="milestoneCount"> · {{ milestoneCount }} 里程碑</template>
        </span>
        <router-link to="/discussions" class="btn btn--sm btn--ghost">
          <Icon name="chat" :size="13" />
          从讨论转化
        </router-link>
      </div>
    </div>

    <div v-if="state.loading" class="board">
      <section v-for="column in COLUMNS" :key="column.status" class="col">
        <header class="col-head">
          <span class="col-title">{{ column.title }}</span>
          <span class="sk" style="width: 16px; height: 9px" />
        </header>
        <div class="col-body">
          <div v-for="i in 2" :key="i" class="kcard kcard--skeleton">
            <span class="sk" style="width: 46%; height: 10px" />
            <span class="sk" style="width: 86%; height: 11px; margin-top: 10px" />
            <span class="sk" style="width: 64%; height: 10px; margin-top: 12px" />
          </div>
        </div>
      </section>
    </div>

    <div
      v-else-if="state.project && total === 0"
      class="empty-panel card"
    >
      <Icon name="board" :size="22" />
      <p class="empty-title">
        {{ hasFilters ? '当前筛选下没有事项' : '项目还没有工作事项' }}
      </p>
      <p class="empty-hint">
        {{
          hasFilters
            ? '调整负责人、类型或阶段筛选后再看。'
            : '看板只展示工作事项；里程碑在时间轴中查看。'
        }}
      </p>
      <div class="empty-actions">
        <button v-if="hasFilters" class="btn" @click="clearFilters">清除筛选</button>
        <template v-else>
          <button v-if="canWrite" class="btn btn--primary" @click="openCreate('todo')">
            新建事项
          </button>
          <router-link class="btn" to="/discussions">从讨论转化</router-link>
        </template>
      </div>
    </div>

    <div v-else-if="state.project" class="board">
      <section
        v-for="column in columns"
        :key="column.status"
        class="col"
        :class="{ 'col--readonly': column.readonly }"
        :data-status="column.status"
      >
        <header class="col-head">
          <span class="col-title">{{ column.title }}</span>
          <span class="col-count num">{{ column.list.length }}</span>
          <button
            v-if="canWrite && !column.readonly"
            class="col-add"
            title="在此列新建"
            @click="openCreate(column.status)"
          >
            <Icon name="plus" :size="13" />
          </button>
        </header>

        <div class="col-body scroll-y">
          <router-link
            v-for="it in column.list"
            :key="it.id"
            :to="`/item/${it.id}`"
            class="kcard"
            :class="{ 'is-blocked': it.blocked, 'is-cancelled': it.status === 'cancelled' }"
          >
            <div class="kc-top">
              <span class="kc-code num">{{ it.code }}</span>
              <span class="kc-type" :class="typeTone(it)">{{ typeLabel(it) }}</span>
              <span v-if="it.blocked" class="kc-block">阻塞</span>
            </div>

            <h4 class="kc-title">{{ it.title }}</h4>

            <div class="kc-foot">
              <PersonAvatar v-if="it.owner" :name="it.owner.name" :size="20" />
              <span class="kc-meta">{{ it.stage?.name || '未分阶段' }}</span>
              <span class="dot">·</span>
              <span class="kc-meta num">
                {{ acceptanceDone(it) }}/{{ (it.acceptance || []).length }} 验收
              </span>
              <span class="kc-spacer" />
              <span class="kc-due num">{{ fmtDate(it.dueDate) }}</span>
            </div>
          </router-link>

          <div v-if="!column.list.length" class="col-empty">
            {{ column.readonly ? '取消后的事项在此留存，仅可查看' : '此列暂无事项' }}
          </div>

          <button v-if="canWrite && !column.readonly" class="col-new" @click="openCreate(column.status)">
            <Icon name="plus" :size="13" />
            添加事项
          </button>
        </div>
      </section>
    </div>

    <div v-if="create.open" class="modal-mask" @click.self="closeCreate">
      <section class="modal card" role="dialog" aria-modal="true" aria-label="新建事项">
        <header class="modal-head">
          <h3 class="modal-title">新建事项</h3>
          <button class="btn btn--sm btn--ghost" aria-label="关闭" @click="closeCreate">
            <Icon name="x" :size="14" />
          </button>
        </header>

        <div class="modal-body">
          <label class="label" for="np-title">标题</label>
          <input
            id="np-title"
            v-model="create.form.title"
            class="field"
            maxlength="200"
            placeholder="一句话说明要交付什么"
          />

          <div class="form-row">
            <div class="form-col">
              <label class="label" for="np-type">类型</label>
              <select id="np-type" v-model="create.form.type" class="field">
                <option value="task">任务</option>
                <option value="issue">问题</option>
                <option value="decision">决策</option>
              </select>
            </div>
            <div class="form-col">
              <label class="label" for="np-status">状态</label>
              <select id="np-status" v-model="create.form.status" class="field">
                <option v-for="status in CREATE_STATUS" :key="status" :value="status">
                  {{ CREATE_STATUS_LABEL[status] }}
                </option>
              </select>
            </div>
          </div>

          <div class="form-row">
            <div class="form-col">
              <label class="label" for="np-owner">负责人</label>
              <select id="np-owner" v-model="create.form.ownerId" class="field">
                <option v-for="member in writableMembers" :key="member.user.id" :value="member.user.id">
                  {{ member.user.name }}
                </option>
              </select>
            </div>
            <div class="form-col">
              <label class="label" for="np-stage">阶段</label>
              <select id="np-stage" v-model="create.form.stageId" class="field">
                <option v-for="stage in state.project?.stages || []" :key="stage.id" :value="stage.id">
                  {{ stage.name }}
                </option>
              </select>
            </div>
          </div>

          <div class="form-row">
            <div class="form-col">
              <label class="label" for="np-due">计划完成日期</label>
              <input id="np-due" v-model="create.form.dueDate" type="date" class="field" />
            </div>
            <div class="form-col">
              <label class="label" for="np-acceptance">验收条件</label>
              <input
                id="np-acceptance"
                v-model="create.form.acceptance"
                class="field"
                maxlength="500"
                placeholder="至少一条"
              />
            </div>
          </div>

          <div>
            <label class="label" for="np-parent">上级事项（可选）</label>
            <select id="np-parent" v-model="create.form.parentId" class="field">
              <option value="">无上级（顶层事项）</option>
              <option v-for="p in parentOptions" :key="p.id" :value="p.id">
                {{ p.code }} · {{ p.title }}
              </option>
            </select>
            <p v-if="create.form.parentId" class="parent-hint">
              将创建为所选事项的子事项，可在事项详情查看层级关系。
            </p>
          </div>

          <div v-if="create.error" class="note note--warn">{{ create.error }}</div>
        </div>

        <footer class="modal-foot">
          <span class="muted-3">创建后会写入审计日志</span>
          <div class="modal-actions">
            <button class="btn" :disabled="create.submitting" @click="closeCreate">取消</button>
            <button class="btn btn--primary" :disabled="create.submitting" @click="submitCreate">
              {{ create.submitting ? '创建中…' : '创建事项' }}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.crumb-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--txt-2);
}

.members {
  align-items: center;
  margin-right: 4px;
}

.more-members {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-left: -6px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--bg-card);
  font-size: 10px;
  color: var(--txt-3);
}

.err-bar {
  align-items: center;
  flex: 0 0 auto;
}

.err-retry {
  margin-left: auto;
}

.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 12px;
  flex: 0 0 auto;
}

.filters {
  display: flex;
  align-items: center;
  gap: 8px;
}

.select-chip {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--line);
  color: var(--txt-2);
}

.select-chip:hover {
  border-color: var(--line-2);
}

.toolbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.toolbar-note {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}

.board {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(176px, 0.82fr);
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
}

.col--readonly {
  background: var(--bg-sunken);
  border-style: dashed;
}

.col--readonly .col-title {
  color: var(--txt-3);
}

.col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: var(--r-xl);
  border: 1px solid var(--line);
  background: var(--bg-sunken);
  overflow: hidden;
}

.col-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  flex: 0 0 auto;
  border-bottom: 1px solid var(--line);
}

.col-title {
  font-size: 12.5px;
  color: var(--txt-2);
}

.col-count {
  font-size: 10.5px;
  color: var(--txt-3);
}

.col-add {
  margin-left: auto;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--r-sm);
  color: var(--txt-3);
}

.col-add:hover {
  background: var(--bg-card);
  color: var(--txt);
}

.col-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 12px), transparent 100%);
}

.col-body .kcard,
.col-body .col-new,
.col-body .col-empty {
  flex: 0 0 auto;
}

.kcard {
  position: relative;
  display: block;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line);
  background: var(--bg-card);
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.kcard:hover {
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.kcard--skeleton {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.kcard.is-blocked::before {
  content: "";
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 2px;
  background: var(--st-block-fg);
}

.kcard.is-cancelled {
  border-style: dashed;
  background: var(--bg-sunken);
}

.kcard.is-cancelled .kc-title {
  color: var(--txt-2);
}

.kcard.is-cancelled .kc-meta,
.kcard.is-cancelled .kc-due {
  color: var(--txt-3);
}

@media (max-width: 1180px) {
  .board {
    grid-template-columns: repeat(5, minmax(204px, 1fr));
    overflow-x: auto;
    padding-bottom: 4px;
  }
}

.kc-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.kc-code {
  font-size: 10.5px;
  color: var(--txt-3);
}

.kc-type {
  font-size: 10.5px;
  color: var(--txt-3);
}

.kc-type.is-issue {
  color: var(--type-issue);
}

.kc-type.is-dec {
  color: var(--type-dec);
}

.kc-block {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--st-block-fg);
}

.kc-title {
  margin-top: 6px;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--txt);
}

.kc-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.kc-meta {
  font-size: 10.5px;
  color: var(--txt-3);
}

.dot {
  color: var(--txt-3);
  opacity: 0.6;
  font-size: 10.5px;
}

.kc-spacer {
  flex: 1 1 auto;
}

.kc-due {
  font-size: 10.5px;
  color: var(--txt-3);
}

.col-empty {
  padding: 14px 8px;
  font-size: 11.5px;
  color: var(--txt-3);
  text-align: center;
}

.col-new {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  border-radius: var(--r-md);
  border: 1px dashed var(--line);
  font-size: 11.5px;
  color: var(--txt-3);
  transition: border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.col-new:hover {
  border-color: var(--line-2);
  color: var(--txt-2);
}

.empty-panel {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--txt-3);
  min-height: 0;
}

.empty-title {
  font-size: 13px;
  color: var(--txt-2);
}

.empty-hint {
  font-size: 12px;
  color: var(--txt-3);
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.sk {
  display: inline-block;
  border-radius: var(--r-xs);
  background: linear-gradient(
    90deg,
    var(--bg-card-2) 25%,
    var(--bg-hover) 37%,
    var(--bg-card-2) 63%
  );
  background-size: 400% 100%;
  animation: sk 1.4s ease infinite;
}

@keyframes sk {
  0% {
    background-position: 100% 50%;
  }
  100% {
    background-position: 0 50%;
  }
}

.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.modal {
  width: min(560px, 100%);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: var(--bg-card);
  box-shadow: var(--shadow-pop);
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--line);
}

.modal-title {
  font-size: 14px;
  font-weight: 500;
}

.modal-body {
  padding: 16px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.modal-body .label {
  margin-bottom: 4px;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.form-col {
  min-width: 0;
}

.modal-body .field {
  height: 34px;
  font-size: 12.5px;
}

.modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
}

.modal-actions {
  display: flex;
  gap: 8px;
}

.modal-foot .btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.parent-hint {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-3);
}
</style>
