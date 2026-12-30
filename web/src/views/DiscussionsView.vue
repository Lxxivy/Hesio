<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import {
  convertDiscussion,
  createDiscussion,
  getDiscussion,
  listDiscussions,
  sendMessage,
} from '@/api/discussions'
import { getProject, listProjects } from '@/api/projects'
import { useAuth } from '@/composables/useAuth'
import { useToast } from '@/composables/useToast'
import { useProjectContext } from '@/composables/useProjectContext'
import { useDiscussionStream } from '@/composables/useDiscussionStream'

const route = useRoute()
const router = useRouter()
const { user } = useAuth()
const { notifyError, notifySuccess } = useToast()
const { selectProject } = useProjectContext()

const projects = ref([])
const projectId = ref('')
const project = ref(null)
const projectLoading = ref(false)

const discussions = ref([])
const listLoading = ref(false)
const listError = ref('')

const activeId = ref('')
const detail = ref(null)
const detailLoading = ref(false)
const detailError = ref('')

const draft = ref('')
const sending = ref(false)
const sendError = ref('')
const inputRef = ref(null)

// 实时流只是“尽早到达”的旁路：REST 列表/详情仍是权威快照，事件按消息 id 去重后再合并。
// 保留本次页面会话已见过的消息，REST 请求若早于某条新消息取快照，响应回来时也能补齐。
const recentMessages = new Map()
const latestMessages = new Map()
let listRequestSeq = 0
let detailRequestSeq = 0
let pendingListRefresh = false
let pendingDetailResync = false
let quietRefreshing = false
let listRefreshTimer = null
let fallbackTimer = null
let disposed = false

const createOpen = ref(false)
const createForm = ref({ title: '', body: '' })
const createError = ref('')
const creating = ref(false)

const convertOpen = ref(false)
const convertSource = ref(null)
const convertForm = ref({ title: '', type: 'task', ownerId: '', stageId: '', acceptance: '', dueDate: '' })
const convertError = ref('')
const converting = ref(false)

const projectName = computed(() => project.value?.name || '')
const openCount = computed(() => discussions.value.filter((d) => d.status === 'open').length)
const members = computed(() => project.value?.members || [])
const stages = computed(() => project.value?.stages || [])
const canWrite = computed(() => !!project.value && project.value.role !== 'viewer' && project.value.status !== 'archived')
const convertCandidates = computed(() => detail.value?.messages || [])

function personName(person) {
  if (!person) return '系统'
  return person.shortName || person.name || person.by || '未知'
}

function fmtDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const two = (n) => String(n).padStart(2, '0')
  return `${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

function lastMessage(d) {
  return d?.lastMessage || null
}

function lastPreview(d) {
  const msg = lastMessage(d)
  if (msg) return { by: personName(msg.author), text: msg.body || '' }
  return { by: personName(d.author), text: d.topic || d.title || '' }
}

function validMessage(message) {
  return !!message && typeof message === 'object'
    && typeof message.id === 'string' && message.id
    && typeof message.discussionId === 'string' && message.discussionId
}

/** 记住已见过的消息（用于去重、列表预览，以及补偿稍早的 REST 快照）。 */
function rememberMessage(message) {
  if (!validMessage(message)) return false
  const discussionId = message.discussionId
  let known = recentMessages.get(discussionId)
  if (!known) {
    if (recentMessages.size >= 200) recentMessages.delete(recentMessages.keys().next().value)
    known = new Map()
    recentMessages.set(discussionId, known)
  }
  if (!known.has(message.id)) {
    known.set(message.id, message)
    if (known.size > 500) known.delete(known.keys().next().value)
  }
  const previous = latestMessages.get(discussionId)
  if (!previous || String(message.createdAt || '') >= String(previous.createdAt || '')) {
    latestMessages.set(discussionId, message)
  }
  return true
}

/** 把已经通过实时流或发送响应看到的、而某次 REST 快照里尚未包含的消息补回详情。 */
function mergeBufferedMessages(discussion) {
  if (!discussion || typeof discussion.id !== 'string') return discussion
  const buffered = recentMessages.get(discussion.id)
  if (!buffered || !buffered.size) return discussion
  const existing = Array.isArray(discussion.messages) ? discussion.messages : []
  const knownIds = new Set(existing.map((item) => item?.id).filter(Boolean))
  const missing = [...buffered.values()]
    .filter((item) => !knownIds.has(item.id))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
  if (!missing.length) return discussion
  const latestAdded = missing[missing.length - 1]
  const timestamps = [discussion.updatedAt, latestAdded.createdAt].filter(Boolean).sort()
  return {
    ...discussion,
    messages: [...existing, ...missing],
    messageCount: Math.max(Number(discussion.messageCount) || 0, existing.length + missing.length),
    updatedAt: timestamps.length ? timestamps[timestamps.length - 1] : discussion.updatedAt,
  }
}

/** REST 摘要成功后，保留本页已通过实时通道看到的最后一条消息作为会话预览。 */
function decorateThread(thread, previous) {
  if (!thread) return thread
  const preview = thread.lastMessage || latestMessages.get(thread.id) || previous?.lastMessage || null
  return preview ? { ...thread, lastMessage: preview } : thread
}

/** 实时消息先合并进当前打开的详情；无论详情是否打开，都记住以便列表预览和后续取数使用。 */
function applyLiveMessage(message) {
  if (!rememberMessage(message)) return
  const current = detail.value
  if (!current || current.id !== message.discussionId) return
  const messages = Array.isArray(current.messages) ? current.messages : []
  if (messages.some((item) => item?.id === message.id)) return
  const nextMessages = [...messages, message]
  const timestamps = [current.updatedAt, message.createdAt].filter(Boolean).sort()
  detail.value = {
    ...current,
    messages: nextMessages,
    messageCount: Math.max((Number(current.messageCount) || 0) + 1, nextMessages.length),
    updatedAt: timestamps.length ? timestamps[timestamps.length - 1] : current.updatedAt,
  }
}

function scheduleListRefresh() {
  if (listRefreshTimer) clearTimeout(listRefreshTimer)
  listRefreshTimer = setTimeout(() => {
    listRefreshTimer = null
    void refreshListQuietly()
  }, 80)
}

/** 服务端只把事件推给项目成员；客户端仍按当前项目筛选，切走后的旧事件不会污染当前列表。 */
function handleDiscussionEvent(payload) {
  if (!payload || payload.type !== 'discussion' || payload.projectId !== projectId.value) return
  if (payload.action === 'created') {
    if (typeof payload.discussionId === 'string' && payload.discussionId) scheduleListRefresh()
    return
  }
  if (payload.action !== 'updated') return
  const message = payload.message
  if (!validMessage(message) || message.discussionId !== payload.discussionId) return
  applyLiveMessage(message)
  scheduleListRefresh()
}

async function loadProjects() {
  projectLoading.value = true
  try {
    const data = await listProjects()
    projects.value = data?.items || []
    const queryProject = typeof route.query.project === 'string' ? route.query.project : ''
    // 兼容旧通知里的 /discussions/:id：没有 project 查询参数时由讨论反查所属项目。
    let targetProject = queryProject
    // 旧地址 /discussions/:id 的同页跳转与带查询参数的地址都以讨论实际所属项目为准。
    if (typeof route.params.discussionId === 'string' && route.params.discussionId) {
      try {
        const legacyTarget = await getDiscussion(route.params.discussionId)
        targetProject = String(legacyTarget?.projectId || '')
      } catch (error) {
        notifyError(error)
        targetProject = queryProject
      }
    }
    const exists = projects.value.some((p) => p.id === targetProject)
    projectId.value = exists ? targetProject : projects.value[0]?.id || ''
    if (projectId.value) {
      selectProject(projectId.value)
      await loadProject()
    }
  } catch (error) {
    notifyError(error)
  } finally {
    projectLoading.value = false
  }
}

async function loadProject() {
  const pid = projectId.value
  if (!pid) return
  try {
    const data = await getProject(pid)
    if (pid === projectId.value) project.value = data
  } catch (error) {
    if (pid === projectId.value) project.value = null
    notifyError(error)
  }
}

async function loadList(options = {}) {
  const pid = projectId.value
  const seq = ++listRequestSeq
  quietRefreshing = false
  pendingListRefresh = false
  pendingDetailResync = false
  if (listRefreshTimer) {
    clearTimeout(listRefreshTimer)
    listRefreshTimer = null
  }
  if (!projectId.value) {
    discussions.value = []
    detail.value = null
    listLoading.value = false
    return
  }
  listLoading.value = true
  listError.value = ''
  try {
    const data = await listDiscussions({ project: pid, pageSize: 100 })
    if (seq !== listRequestSeq || pid !== projectId.value) return
    const previous = new Map(discussions.value.map((item) => [item.id, item]))
    discussions.value = (data?.items || []).map((item) => decorateThread(item, previous.get(item.id)))
    if (!options.keepActive) {
      const queryId = typeof route.query.discussion === 'string'
        ? route.query.discussion
        : (typeof route.params.discussionId === 'string' ? route.params.discussionId : '')
      const preferred = discussions.value.find((d) => d.id === activeId.value)
        || discussions.value.find((d) => d.id === queryId)
        || discussions.value[0]
      activeId.value = preferred?.id || ''
    }
    if (activeId.value) await loadDetail(activeId.value)
    else {
      detailRequestSeq += 1
      detail.value = null
      detailLoading.value = false
    }
  } catch (error) {
    if (seq !== listRequestSeq || pid !== projectId.value) return
    listError.value = error?.message || '讨论加载失败'
    notifyError(error)
  } finally {
    if (seq === listRequestSeq) {
      listLoading.value = false
      if (!disposed && pendingListRefresh) {
        const shouldResyncDetail = pendingDetailResync
        pendingListRefresh = false
        pendingDetailResync = false
        if (shouldResyncDetail) void resyncDiscussionState()
        else scheduleListRefresh()
      }
    }
  }
}

async function loadDetail(id) {
  const seq = ++detailRequestSeq
  detailLoading.value = true
  detailError.value = ''
  try {
    const data = await getDiscussion(id)
    if (seq !== detailRequestSeq || id !== activeId.value) return
    detail.value = mergeBufferedMessages(data)
  } catch (error) {
    if (seq !== detailRequestSeq || id !== activeId.value) return
    detail.value = null
    detailError.value = error?.message || '讨论详情加载失败'
    notifyError(error)
  } finally {
    if (seq === detailRequestSeq) detailLoading.value = false
  }
}

function selectDiscussion(id) {
  if (!id || id === activeId.value) return
  activeId.value = id
  router.replace({
    name: 'discussions',
    query: { ...route.query, project: projectId.value, discussion: id },
  })
  loadDetail(id)
}

async function onProjectChange() {
  selectProject(projectId.value)
  activeId.value = ''
  detail.value = null
  await router.replace({
    name: 'discussions',
    query: { ...route.query, project: projectId.value, discussion: undefined },
  })
  await loadProject()
  await loadList()
}

async function submitMessage() {
  const body = draft.value.trim()
  if (!body || !detail.value || sending.value) return
  sending.value = true
  sendError.value = ''
  const beforeDraft = draft.value
  draft.value = ''
  try {
    const message = await sendMessage(detail.value.id, { body })
    // 发送响应与 SSE 推送可能任意先后到达：统一按消息 id 去重合并。
    if (message) applyLiveMessage(message)
    await refreshListQuietly()
    notifySuccess('已发送')
  } catch (error) {
    draft.value = beforeDraft
    sendError.value = error?.message || '发送失败'
    notifyError(error)
  } finally {
    sending.value = false
  }
}

async function refreshListQuietly() {
  const pid = projectId.value
  if (!pid) return
  if (listLoading.value || projectLoading.value || quietRefreshing) {
    pendingListRefresh = true
    return
  }
  quietRefreshing = true
  pendingListRefresh = false
  const seq = ++listRequestSeq
  try {
    const data = await listDiscussions({ project: pid, pageSize: 100 })
    if (seq !== listRequestSeq || pid !== projectId.value) return
    const previous = new Map(discussions.value.map((item) => [item.id, item]))
    discussions.value = (data?.items || []).map((item) => decorateThread(item, previous.get(item.id)))
  } catch (error) {
    // 静默刷新失败不影响已发送/已收到的详情消息；下次实时事件或重连会再次对账。
  } finally {
    if (seq === listRequestSeq) {
      quietRefreshing = false
      if (!disposed && pendingListRefresh) {
        const shouldResyncDetail = pendingDetailResync
        pendingListRefresh = false
        pendingDetailResync = false
        if (shouldResyncDetail) void resyncDiscussionState()
        else scheduleListRefresh()
      }
    }
  }
}

function appendToDraft(text) {
  const current = draft.value
  draft.value = current ? `${current}\n${text}` : text
  inputRef.value?.focus()
}

function replyTo(message) {
  appendToDraft(`@${personName(message.author)} `)
}

function quoteMessage(message) {
  const quoted = (message.body || '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  appendToDraft(`${quoted}\n`)
}

function openCreate() {
  if (!projectId.value) return
  createForm.value = { title: '', body: '' }
  createError.value = ''
  createOpen.value = true
}

async function submitCreate() {
  const title = createForm.value.title.trim()
  if (!title) {
    createError.value = '请填写讨论主题'
    return
  }
  creating.value = true
  createError.value = ''
  try {
    const created = await createDiscussion({
      projectId: projectId.value,
      title,
      body: createForm.value.body.trim() || undefined,
    })
    createOpen.value = false
    notifySuccess('讨论已创建')
    activeId.value = created?.id || ''
    await loadList({ keepActive: !!created?.id })
    if (created?.id) {
      activeId.value = created.id
      await loadDetail(created.id)
      await router.replace({
        name: 'discussions',
        query: { ...route.query, project: projectId.value, discussion: created.id },
      })
    }
  } catch (error) {
    createError.value = error?.message || '创建失败'
    notifyError(error)
  } finally {
    creating.value = false
  }
}

function openConvert(message) {
  if (!detail.value) return
  convertSource.value = message || null
  const baseTitle = detail.value.topic || detail.value.title || ''
  const firstLine = (message?.body || '').split('\n')[0].slice(0, 60)
  convertForm.value = {
    title: baseTitle || firstLine || '讨论结论',
    type: 'task',
    ownerId: detail.value.author?.id || user.value?.id || '',
    stageId: project.value?.currentStageId || stages.value[0]?.id || '',
    acceptance: firstLine ? `完成：${firstLine}` : '',
    dueDate: '',
  }
  convertError.value = ''
  convertOpen.value = true
}

async function submitConvert() {
  if (!detail.value || converting.value) return
  const title = convertForm.value.title.trim()
  const ownerId = convertForm.value.ownerId
  if (!title) {
    convertError.value = '请填写事项标题'
    return
  }
  if (!ownerId) {
    convertError.value = '请选择负责人'
    return
  }
  converting.value = true
  convertError.value = ''
  try {
    const acceptance = convertForm.value.acceptance
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const result = await convertDiscussion(detail.value.id, {
      title,
      type: convertForm.value.type,
      ownerId,
      stageId: convertForm.value.stageId || undefined,
      acceptance: acceptance.length ? acceptance : undefined,
      dueDate: convertForm.value.dueDate || undefined,
    })
    convertOpen.value = false
    if (result?.discussion) detail.value = mergeBufferedMessages(result.discussion)
    else if (detail.value) detail.value.convertedItemId = result?.item?.id || detail.value.convertedItemId
    notifySuccess(`已转为事项 ${result?.item?.code || ''}`)
    await refreshListQuietly()
    if (result?.item?.id) router.push(`/item/${result.item.id}`)
  } catch (error) {
    convertError.value = error?.message || '转事项失败'
    notifyError(error)
  } finally {
    converting.value = false
  }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(window.location.href)
    notifySuccess('链接已复制')
  } catch (error) {
    notifyError('复制失败，请手动复制地址栏链接')
  }
}

async function canonicalizeLegacyDiscussion(id) {
  if (route.params.discussionId === id && projectId.value && activeId.value === id) {
    await router.replace({
      name: 'discussions',
      query: { ...route.query, project: projectId.value, discussion: id },
    })
  }
}

const discussionStream = useDiscussionStream({
  onEvent: handleDiscussionEvent,
  onSync: resyncDiscussionState,
})

/**
 * 用 REST 权威快照对账：每次 SSE ready、网络恢复、页面重新可见、或降级轮询时调用。
 * 先补列表和预览，再补当前详情；期间到达的实时事件仍会立即合并，不会被稍早的响应覆盖。
 */
async function resyncDiscussionState() {
  const pid = projectId.value
  if (!pid || disposed) return
  if (listLoading.value || projectLoading.value) {
    pendingListRefresh = true
    pendingDetailResync = true
    return
  }
  await refreshListQuietly()
  if (disposed || pid !== projectId.value) return
  if (activeId.value) await loadDetail(activeId.value)
}

function pollDiscussionState() {
  if (disposed || document.visibilityState === 'hidden') return
  // SSE 正常在线时完全由事件驱动；仅在连接不可用/重连期间用低频 REST 轮询兜底。
  if (discussionStream.state.value !== 'live') void resyncDiscussionState()
}

onBeforeUnmount(() => {
  disposed = true
  if (listRefreshTimer) {
    clearTimeout(listRefreshTimer)
    listRefreshTimer = null
  }
  if (fallbackTimer) {
    clearInterval(fallbackTimer)
    fallbackTimer = null
  }
  recentMessages.clear()
  latestMessages.clear()
})

onMounted(async () => {
  await loadProjects()
  await loadList()
  const legacyId = typeof route.params.discussionId === 'string' ? route.params.discussionId : ''
  if (legacyId) await canonicalizeLegacyDiscussion(legacyId)
  if (!disposed) {
    discussionStream.start()
    fallbackTimer = setInterval(pollDiscussionState, 5000)
  }
})

async function openLegacyDiscussion(id) {
  activeId.value = ''
  await loadProjects()
  await loadList()
  await canonicalizeLegacyDiscussion(id)
}

// 已在本页时再打开旧地址（同一组件实例复用，onMounted 不会重跑）。
watch(() => route.params.discussionId, (id) => {
  if (typeof id === 'string' && id) openLegacyDiscussion(id)
})

// 已在本页时从侧栏切换项目：服务端列表尚未加载时等 onMounted 处理，
// 已加载则只刷新项目资料与讨论，不整页重载。
watch(() => route.query.project, async (q) => {
  if (typeof q !== 'string' || !q || !projects.value.length) return
  const match = projects.value.find((p) => p.id === q || p.key === q)
  if (!match || match.id === projectId.value) return
  projectId.value = match.id
  selectProject(match.id)
  activeId.value = ''
  detail.value = null
  await loadProject()
  if (projectId.value !== match.id) return
  await loadList()
})
</script>

<template>
  <div class="page dpage">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <h1 class="page-title">讨论</h1>
        <p class="page-sub">讨论发生在项目上下文里：结论可一键转化为事项，转化后仍保留来源链接。</p>
      </div>
      <div class="page-actions">
        <select v-model="projectId" class="field proj-select" :disabled="projectLoading" @change="onProjectChange">
          <option v-if="!projects.length" value="">暂无项目</option>
          <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn btn--primary" :disabled="!projectId || !canWrite" @click="openCreate">
          <Icon name="plus" :size="14" />
          发起讨论
        </button>
      </div>
    </div>

    <div class="cols">
      <!-- 线程列表 -->
      <section class="panel list">
        <header class="panel-head">
          <h3 class="panel-title">{{ projectName || '项目讨论' }}</h3>
          <span class="panel-note">{{ openCount }} 个进行中</span>
        </header>
        <div class="panel-body panel-body--flush">
          <div v-if="listLoading && !discussions.length" class="thread-empty">加载中…</div>
          <div v-else-if="listError" class="thread-empty">{{ listError }}</div>
          <div v-else-if="!discussions.length" class="thread-empty">这个项目还没有讨论。</div>
          <template v-else>
            <button
              v-for="d in discussions"
              :key="d.id"
              class="thread"
              :class="{ 'is-active': activeId === d.id }"
              @click="selectDiscussion(d.id)"
            >
              <div class="th-top">
                <span class="th-topic">{{ d.topic || d.title }}</span>
                <StatusPill :status="d.status" />
              </div>
              <p v-if="lastPreview(d).text" class="th-last">
                <b>{{ lastPreview(d).by }}：</b>
                {{ lastPreview(d).text }}
              </p>
              <div class="th-meta">
                <span>{{ d.messageCount || 0 }} 条发言</span>
                <span class="muted-3">{{ fmtDateTime(d.updatedAt) }}</span>
                <span v-if="d.convertedItemId" class="th-done">已转事项</span>
              </div>
            </button>
          </template>
        </div>
      </section>

      <!-- 线程详情 -->
      <section v-if="detail" class="panel thread-view">
        <header class="tv-head">
          <div>
            <div class="tv-crumb">
              <Icon name="chat" :size="13" />
              {{ projectName }} / 讨论
            </div>
            <h2 class="tv-title">{{ detail.topic || detail.title }}</h2>
            <div class="tv-meta">
              <span>{{ detail.messageCount || detail.messages?.length || 0 }} 条发言</span>
              <i class="sep" />
              <span>最后更新 {{ fmtDateTime(detail.updatedAt) }}</span>
              <i class="sep" />
              <span class="muted-3">{{ personName(detail.author) }} 发起</span>
            </div>
          </div>
          <div class="tv-actions">
            <button class="btn btn--sm" @click="copyLink">
              <Icon name="link" :size="13" />
              复制链接
            </button>
          </div>
        </header>

        <!-- 转化提示 -->
        <div v-if="!detail.convertedItemId && detail.messages?.length" class="suggest">
          <div class="sg-icon"><Icon name="sparkle" :size="15" /></div>
          <div class="sg-main">
            <b>可以把讨论结论转为工作事项</b>
            <p>转化后事项会自动带上「来源讨论」链接，讨论里也会回写事项编号。</p>
          </div>
          <button class="btn btn--sm btn--primary" :disabled="!canWrite" @click="openConvert(detail.messages[detail.messages.length - 1])">
            转为事项
          </button>
        </div>

        <div v-else-if="detail.convertedItemId" class="converted">
          <Icon name="check" :size="14" />
          <span>这条讨论已转化为事项</span>
          <router-link class="btn btn--sm btn--ghost" :to="`/item/${detail.convertedItemId}`">
            查看事项
          </router-link>
        </div>

        <div class="tv-body scroll-y">
          <div v-if="detailLoading" class="thread-empty">加载中…</div>
          <article
            v-for="(m, i) in detail.messages"
            :key="m.id || i"
            class="msg"
            :class="{ 'msg--system': m.kind === 'system' }"
          >
            <PersonAvatar :name="personName(m.author)" :size="30" />
            <div class="msg-main">
              <div class="msg-top">
                <b>{{ personName(m.author) }}</b>
                <span v-if="m.kind === 'system'" class="sys-tag">系统</span>
                <span class="muted-3">{{ fmtDateTime(m.createdAt) }}</span>
                <span v-if="i === detail.messages.length - 1" class="msg-latest">最新</span>
              </div>
              <p class="msg-txt">{{ m.body }}</p>
              <div v-if="m.kind !== 'system'" class="msg-acts">
                <button v-if="!detail.convertedItemId" class="msg-convert" :disabled="!canWrite" @click="openConvert(m)">
                  <Icon name="plus" :size="12" />
                  转为事项
                </button>
                <button class="msg-act" @click="replyTo(m)">回复</button>
                <button class="msg-act" @click="quoteMessage(m)">引用</button>
              </div>
            </div>
          </article>
        </div>

        <div class="composer">
          <PersonAvatar :name="personName(user) || '我'" :size="30" />
          <div class="cp-main">
            <textarea
              ref="inputRef"
              v-model="draft"
              class="cp-input"
              rows="2"
              placeholder="写下你的判断或结论…"
              :disabled="sending || detail.status === 'closed'"
              @keydown.ctrl.enter.prevent="submitMessage"
              @keydown.meta.enter.prevent="submitMessage"
            />
            <p v-if="sendError" class="form-error">{{ sendError }}</p>
            <div class="cp-foot">
              <span class="cp-hint">Ctrl/⌘ + Enter 发送，支持 @ 提及成员</span>
              <button
                class="btn btn--primary btn--sm"
                :disabled="sending || !draft.trim() || !canWrite"
                @click="submitMessage"
              >
                <Icon name="send" :size="13" />
                {{ sending ? '发送中…' : '发送' }}
              </button>
            </div>
          </div>
        </div>

        <footer class="tv-foot">
          <div class="tf-hint">
            <Icon name="link" :size="13" />
            转化后的事项会自动带上「来源讨论」链接，讨论中也会回写事项编号。
          </div>
        </footer>
      </section>

      <section v-else class="panel thread-view panel--empty">
        <div v-if="detailLoading" class="state-panel">加载中…</div>
        <div v-else-if="detailError" class="state-panel state-panel--error">{{ detailError }}</div>
        <div v-else class="state-panel">选择左侧讨论查看消息，或发起一个新的讨论。</div>
      </section>
    </div>

    <!-- 发起讨论 -->
    <div v-if="createOpen" class="modal-mask" @click.self="createOpen = false">
      <div class="modal">
        <div class="mo-head">
          <h3>发起讨论</h3>
          <button class="mo-close" @click="createOpen = false"><Icon name="x" :size="16" /></button>
        </div>
        <div class="mo-body">
          <label class="label">讨论主题</label>
          <input v-model="createForm.title" class="field" placeholder="一句话说明要讨论的问题" />
          <label class="label">首条发言（可选）</label>
          <textarea v-model="createForm.body" class="field" rows="4" placeholder="补充背景、约束或期望结论" />
          <p v-if="createError" class="form-error">{{ createError }}</p>
        </div>
        <div class="mo-foot">
          <button class="btn" @click="createOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="creating" @click="submitCreate">
            {{ creating ? '创建中…' : '创建讨论' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 转事项 -->
    <div v-if="convertOpen" class="modal-mask" @click.self="convertOpen = false">
      <div class="modal">
        <div class="mo-head">
          <h3>转为工作事项</h3>
          <button class="mo-close" @click="convertOpen = false"><Icon name="x" :size="16" /></button>
        </div>
        <div class="mo-body">
          <blockquote v-if="convertSource" class="quote">
            <PersonAvatar :name="personName(convertSource.author)" :size="22" />
            <div>
              <b>{{ personName(convertSource.author) }}</b>
              <p>{{ convertSource.body }}</p>
            </div>
          </blockquote>
          <label class="label">事项标题</label>
          <input v-model="convertForm.title" class="field" />
          <div class="mo-grid">
            <div>
              <label class="label">类型</label>
              <select v-model="convertForm.type" class="field">
                <option value="task">任务</option>
                <option value="issue">问题</option>
                <option value="milestone">里程碑</option>
                <option value="decision">决策</option>
              </select>
            </div>
            <div>
              <label class="label">负责人</label>
              <select v-model="convertForm.ownerId" class="field">
                <option v-if="!members.length" value="">暂无成员</option>
                <option v-for="m in members" :key="m.user?.id" :value="m.user?.id">
                  {{ m.user?.shortName || m.user?.name }}
                </option>
              </select>
            </div>
            <div>
              <label class="label">阶段</label>
              <select v-model="convertForm.stageId" class="field">
                <option v-for="s in stages" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div>
              <label class="label">截止日期（可选）</label>
              <input v-model="convertForm.dueDate" type="date" class="field" />
            </div>
          </div>
          <label class="label">验收条件（每行一条）</label>
          <textarea v-model="convertForm.acceptance" class="field" rows="3" />
          <p v-if="convertError" class="form-error">{{ convertError }}</p>
        </div>
        <div class="mo-foot">
          <button class="btn" @click="convertOpen = false">取消</button>
          <button class="btn btn--primary" :disabled="converting" @click="submitConvert">
            {{ converting ? '转化中…' : '创建事项' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dpage {
  gap: 18px;
}

.cols {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.list {
  min-height: 0;
  overflow: hidden;
}

.thread {
  display: block;
  width: 100%;
  text-align: left;
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
  transition: background 0.15s;
}

.thread:hover {
  background: var(--bg-hover);
}

.thread.is-active {
  background: var(--brand-soft);
  border-left-color: var(--brand);
}

.th-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.th-topic {
  font-size: 13px;
  line-height: 1.5;
  color: var(--txt);
}

.th-last {
  margin-top: 8px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--txt-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.th-last b {
  font-weight: 400;
  color: var(--txt-2);
}

.th-meta {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.thread-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.tv-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 18px 20px 16px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}

.tv-crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.tv-title {
  margin-top: 8px;
  font-size: 18px;
  font-weight: 500;
}

.tv-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.tv-actions {
  display: flex;
  gap: 8px;
  flex: 0 0 auto;
}

.suggest {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 12px 20px 0;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--info-line);
  background: var(--info-bg);
  flex: 0 0 auto;
}

.sg-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-md);
  background: var(--brand-soft);
  color: var(--brand);
  flex: 0 0 auto;
}

.sg-main {
  flex: 1 1 auto;
  min-width: 0;
}

.sg-main b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--info-fg);
}

.sg-main p {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--info-fg);
}

.converted {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 20px 0;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--ok-line);
  background: var(--st-done-bg);
  font-size: 12px;
  color: var(--st-done-fg);
  flex: 0 0 auto;
}

.converted span {
  flex: 1 1 auto;
}

.converted b {
  font-family: var(--font-mono);
  font-weight: 400;
}

.tv-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.msg {
  display: flex;
  gap: 12px;
  padding: 16px 20px;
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

.msg-latest {
  font-size: 9.5px;
  padding: 1px 6px;
  border-radius: var(--r-pill);
  background: var(--brand-soft);
  color: var(--brand);
}

.msg-txt {
  margin-top: 7px;
  font-size: 13px;
  line-height: 1.85;
  color: var(--txt-2);
}

.msg-acts {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}

.msg-convert {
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

.msg-act {
  font-size: 11px;
  color: var(--txt-3);
}

.msg-act:hover {
  color: var(--brand);
}

.composer {
  display: flex;
  gap: 12px;
  padding: 16px 20px 20px;
  background: var(--bg-sunken);
  border-top: 1px solid var(--line);
  flex: 0 0 auto;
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
  font-size: 13px;
  line-height: 1.75;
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

.cp-hint {
  flex: 1 1 auto;
  font-size: 10.5px;
  color: var(--txt-3);
}

.tv-foot {
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  flex: 0 0 auto;
}

.tf-hint {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: var(--txt-3);
}

/* 真实接口交互 */
.proj-select {
  width: 180px;
  height: 32px;
  padding: 0 10px;
}

.thread-empty {
  padding: 26px 18px;
  font-size: 12px;
  color: var(--txt-3);
  text-align: center;
}

.th-done {
  padding: 1px 6px;
  border-radius: var(--r-pill);
  background: var(--st-done-bg);
  color: var(--st-done-fg);
  font-size: 9.5px;
}

.msg--system .msg-txt {
  color: var(--txt-3);
  font-size: 12px;
}

.sys-tag {
  font-size: 9.5px;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--bg-card-2);
  color: var(--txt-3);
}

.panel--empty {
  align-items: center;
  justify-content: center;
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--error {
  color: var(--st-block-fg);
}

.form-error {
  margin-top: 8px;
  padding: 7px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
  font-size: 11.5px;
  line-height: 1.6;
}

.cp-input:disabled {
  opacity: 0.6;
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
  width: 560px;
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
  white-space: pre-wrap;
}
</style>
