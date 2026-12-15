<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import { search as searchApi } from '@/api/search'
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/api/notifications'
import { useToast } from '@/composables/useToast'

const route = useRoute()
const router = useRouter()
const { notifyError, notifySuccess } = useToast()

const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const scope = ref('all')
const searching = ref(false)
const searched = ref(false)
const searchError = ref('')
const qInput = ref(null)

const scopes = [
  { key: 'all', label: '全部' },
  { key: 'matters', label: '事项' },
  { key: 'discussions', label: '讨论' },
  { key: 'changes', label: '变更' },
  { key: 'people', label: '成员' },
]

const emptyResults = () => ({ matters: [], discussions: [], changes: [], people: [], hiddenCount: 0 })
const results = ref(emptyResults())

const groups = computed(() => {
  const all = [
    { key: 'matters', label: '事项', items: results.value.matters || [] },
    { key: 'discussions', label: '讨论', items: results.value.discussions || [] },
    { key: 'changes', label: '变更', items: results.value.changes || [] },
    { key: 'people', label: '成员', items: results.value.people || [] },
  ]
  if (scope.value === 'all') return all.filter((g) => g.items.length)
  return all.filter((g) => g.key === scope.value)
})

const total = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
const hiddenCount = computed(() => Number(results.value.hiddenCount) || 0)

function scopeCount(key) {
  if (key === 'all') {
    return ['matters', 'discussions', 'changes', 'people'].reduce(
      (n, k) => n + (results.value[k] || []).length,
      0,
    )
  }
  return (results.value[key] || []).length
}

/** 把文本按关键词切成高亮片段（大小写不敏感）。 */
function segments(text) {
  const source = String(text ?? '')
  const key = q.value.trim()
  if (!key) return [{ text: source, hit: false }]
  const parts = []
  const lower = source.toLowerCase()
  const needle = key.toLowerCase()
  let from = 0
  let idx = lower.indexOf(needle)
  while (idx !== -1) {
    if (idx > from) parts.push({ text: source.slice(from, idx), hit: false })
    parts.push({ text: source.slice(idx, idx + key.length), hit: true })
    from = idx + key.length
    idx = lower.indexOf(needle, from)
  }
  if (from < source.length) parts.push({ text: source.slice(from), hit: false })
  return parts.length ? parts : [{ text: source, hit: false }]
}

function itemLink(hit) {
  return `/item/${hit.id}`
}

function discussionLink(hit) {
  return `/discussions?project=${encodeURIComponent(hit.projectId)}&discussion=${encodeURIComponent(hit.id)}`
}

function changeLink(hit) {
  return `/changes?project=${encodeURIComponent(hit.projectId)}&change=${encodeURIComponent(hit.id)}`
}

async function runSearch() {
  const key = q.value.trim()
  searchError.value = ''
  if (!key) {
    results.value = emptyResults()
    searched.value = false
    return
  }
  searching.value = true
  try {
    const data = await searchApi({ q: key, limit: 10 })
    results.value = { ...emptyResults(), ...data }
    searched.value = true
    scope.value = 'all'
    router.replace({ query: { ...route.query, q: key } })
  } catch (err) {
    searchError.value = err?.message || '搜索失败'
    results.value = emptyResults()
    notifyError(err)
  } finally {
    searching.value = false
  }
}

function pickRecent(keyword) {
  q.value = keyword
  runSearch()
}

/* ------------------------------ 通知 ------------------------------ */

const notices = ref([])
const unread = ref(0)
const notifLoading = ref(false)
const unreadOnly = ref(false)

const noticeList = computed(() =>
  unreadOnly.value ? notices.value.filter((n) => !n.read) : notices.value,
)

const kindDot = {
  assign: 'd-change',
  review: 'd-review',
  change: 'd-change',
  mention: 'd-done',
  system: 'd-todo',
  delegation: 'd-review',
}

async function loadNotifications() {
  notifLoading.value = true
  try {
    const data = await listNotifications({ limit: 50 })
    notices.value = data?.items || []
    unread.value = Number(data?.unread) || 0
    emitUnread()
  } catch (err) {
    notifyError(err)
  } finally {
    notifLoading.value = false
  }
}

/** 通知已读状态变化后通知顶栏刷新角标。 */
function emitUnread() {
  window.dispatchEvent(new CustomEvent('hesio:notifications-changed', { detail: { unread: unread.value } }))
}

async function openNotice(n) {
  if (!n) return
  if (!n.read) {
    try {
      await markNotificationRead(n.id)
      notices.value = notices.value.map((it) => (it.id === n.id ? { ...it, read: true } : it))
      unread.value = Math.max(0, unread.value - 1)
      emitUnread()
    } catch (err) {
      notifyError(err)
      return
    }
  }
  if (n.linkTo) router.push(n.linkTo)
}

async function markAll() {
  try {
    const data = await markAllNotificationsRead()
    notices.value = notices.value.map((it) => ({ ...it, read: true }))
    unread.value = 0
    unreadOnly.value = false
    emitUnread()
    notifySuccess(`已将 ${data?.updated ?? 0} 条通知标记为已读`)
  } catch (err) {
    notifyError(err)
  }
}

function formatAt(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', { hour12: false })
}

/* ------------------------------ 顶栏入口定位 ------------------------------ */

const notifPanel = ref(null)
const notifFocus = ref(false)
let notifTimer = null

function focusSearch() {
  qInput.value?.focus()
  qInput.value?.select?.()
}

function focusNotifications() {
  const el = notifPanel.value
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  notifFocus.value = true
  if (notifTimer) clearTimeout(notifTimer)
  notifTimer = setTimeout(() => {
    notifFocus.value = false
    notifTimer = null
  }, 1800)
}

function onQueryEntry() {
  if (route.query.panel === 'notifications') {
    setTimeout(focusNotifications, 120)
  }
  if (route.query.focus === '1') {
    nextTick(focusSearch)
  }
}

onMounted(() => {
  loadNotifications()
  if (q.value.trim()) runSearch()
  onQueryEntry()
  window.addEventListener('hesio:focus-search', focusSearch)
  window.addEventListener('hesio:focus-notifications', focusNotifications)
})

onBeforeUnmount(() => {
  window.removeEventListener('hesio:focus-search', focusSearch)
  window.removeEventListener('hesio:focus-notifications', focusNotifications)
  if (notifTimer) clearTimeout(notifTimer)
})

watch(
  () => route.query.panel,
  (panel) => {
    if (panel === 'notifications') focusNotifications()
  },
)
watch(
  () => route.query.focus,
  (focus) => {
    if (focus === '1') focusSearch()
  },
)
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1 class="page-title">搜索与通知</h1>
        <p class="page-sub">一次搜索覆盖事项、讨论、成员与变更；结果按权限过滤，只展示你有权查看的内容。</p>
      </div>
      <div class="page-actions">
        <button class="btn" :disabled="notifLoading" @click="loadNotifications">
          <Icon name="refresh" :size="14" />
          刷新通知
        </button>
      </div>
    </div>

    <form class="searchbox" @submit.prevent="runSearch">
      <Icon name="search" :size="16" class="sb-icon" />
      <input
        ref="qInput"
        v-model="q"
        class="sb-input"
        placeholder="搜索事项、讨论、成员、变更…（回车搜索）"
        autocomplete="off"
      />
      <span class="sb-kbd num">Enter</span>
      <button class="btn btn--sm btn--primary" type="submit" :disabled="searching">
        {{ searching ? '搜索中…' : '搜索' }}
      </button>
    </form>

    <div class="cols">
      <div class="main">
        <div class="scopes">
          <button
            v-for="s in scopes"
            :key="s.key"
            class="chip"
            :class="{ 'is-on': scope === s.key }"
            @click="scope = s.key"
          >
            {{ s.label }}
            <span v-if="scopeCount(s.key)" class="scope-n num">{{ scopeCount(s.key) }}</span>
          </button>
          <span class="scope-count">
            {{ searched ? `共 ${total} 条结果` : '输入关键词开始搜索' }}
          </span>
        </div>

        <p v-if="hiddenCount" class="hidden-banner">
          <Icon name="lock" :size="13" />
          另有 {{ hiddenCount }} 条结果位于你无权查看的项目，已按权限隐藏。
        </p>
        <p v-if="searchError" class="hidden-banner hidden-banner--error">
          <Icon name="alert" :size="13" />
          {{ searchError }}
        </p>

        <section class="panel">
          <div class="panel-body panel-body--flush">
            <div v-if="searching" class="state-panel">正在搜索「{{ q }}」…</div>

            <template v-else-if="searched">
              <div v-for="g in groups" :key="g.key" class="group">
                <header class="group-head">
                  <span>{{ g.label }}</span>
                  <span class="group-count num">{{ g.items.length }}</span>
                </header>

                <template v-if="g.key === 'matters'">
                  <router-link v-for="hit in g.items" :key="hit.id" class="hit" :to="itemLink(hit)">
                    <span class="hit-type">事项</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span class="hit-code num">{{ hit.code }}</span>
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">
                        {{ hit.projectName }} · {{ hit.status }}
                        <template v-if="hit.owner"> · 负责人 {{ hit.owner.name }}</template>
                      </div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'discussions'">
                  <router-link
                    v-for="hit in g.items"
                    :key="hit.id"
                    class="hit"
                    :to="discussionLink(hit)"
                  >
                    <span class="hit-type">讨论</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">
                        {{ hit.messageCount }} 条消息
                        <template v-if="hit.author"> · 发起人 {{ hit.author.name }}</template>
                        · {{ hit.status === 'closed' ? '已关闭' : '进行中' }}
                      </div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'changes'">
                  <router-link v-for="hit in g.items" :key="hit.id" class="hit" :to="changeLink(hit)">
                    <span class="hit-type">变更</span>
                    <div class="hit-main">
                      <div class="hit-title">
                        <span class="hit-code num">{{ hit.code }}</span>
                        <span>
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                      </div>
                      <div class="hit-path">{{ hit.projectName }} · {{ hit.status }}</div>
                    </div>
                    <Icon name="arrowRight" :size="14" class="hit-go" />
                  </router-link>
                </template>

                <template v-else-if="g.key === 'people'">
                  <div v-for="hit in g.items" :key="hit.id" class="hit hit--static">
                    <span class="hit-type">成员</span>
                    <PersonAvatar :name="hit.name" :size="26" />
                    <div class="hit-main">
                      <div class="hit-title">
                        <span>
                          <template v-for="(seg, i) in segments(hit.name)" :key="i">
                            <em v-if="seg.hit" class="hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                        <span class="hit-code">{{ hit.type === 'agent' ? 'AI 协作成员' : '成员' }}</span>
                      </div>
                      <div class="hit-path">{{ hit.title || hit.email || hit.username }}</div>
                    </div>
                  </div>
                </template>
              </div>

              <div v-if="!total" class="empty">
                <Icon name="search" :size="20" />
                <p>没有匹配「{{ q }}」的结果，换个关键词或切换范围试试。</p>
              </div>
            </template>

            <div v-else class="init">
              <Icon name="search" :size="22" />
              <p>输入关键词后回车，搜索事项标题/编号、讨论与消息内容、成员、变更申请。</p>
              <p class="init-sub">结果按项目权限过滤；无权项目只计入隐藏数量，不返回内容。</p>
            </div>
          </div>
        </section>

        <div class="tip">
          <Icon name="sparkle" :size="13" />
          搜索结果由服务端统一判定权限，归档项目的内容仍可检索但不可编辑。
        </div>
      </div>

      <!-- 通知 -->
      <aside ref="notifPanel" class="side">
        <section class="panel" :class="{ 'is-focus': notifFocus }">
          <header class="panel-head">
            <h3 class="panel-title">
              事件与通知
              <span class="badge num">{{ unread }}</span>
            </h3>
            <button class="link-btn" :disabled="!unread" @click="markAll">全部已读</button>
          </header>
          <div class="seg-seg">
            <button class="chip" :class="{ 'is-on': !unreadOnly }" @click="unreadOnly = false">全部</button>
            <button class="chip" :class="{ 'is-on': unreadOnly }" @click="unreadOnly = true">未读 {{ unread }}</button>
          </div>
          <div class="panel-body panel-body--flush">
            <div v-if="notifLoading && !notices.length" class="state-panel state-panel--sm">加载通知…</div>
            <button
              v-for="n in noticeList"
              :key="n.id"
              class="nt nt--btn"
              :class="{ 'is-unread': !n.read }"
              @click="openNotice(n)"
            >
              <span class="nt-dot" :class="kindDot[n.kind] || 'd-todo'" />
              <div class="nt-main">
                <div class="nt-title">{{ n.title }}</div>
                <div v-if="n.detail" class="nt-detail">{{ n.detail }}</div>
                <div class="nt-at">{{ formatAt(n.createdAt) }}</div>
              </div>
            </button>
            <div v-if="!notifLoading && !noticeList.length" class="state-panel state-panel--sm">
              {{ unreadOnly ? '没有未读通知' : '暂无通知' }}
            </div>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <h3 class="panel-title">最近搜索</h3>
          </header>
          <div class="panel-body">
            <div class="recent">
              <span
                v-for="t in ['登录态', '验收条件', '依赖', '阻塞', '内测']"
                :key="t"
                class="chip"
                @click="pickRecent(t)"
              >{{ t }}</span>
            </div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.searchbox {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  padding: 0 8px 0 16px;
  border-radius: var(--r-lg);
  border: 1px solid var(--line-2);
  background: var(--bg-card);
  flex: 0 0 auto;
}

.sb-icon {
  color: var(--txt-3);
}

.sb-input {
  flex: 1 1 auto;
  height: 100%;
  font-size: 14px;
  color: var(--txt);
}

.sb-input::placeholder {
  color: var(--txt-3);
}

.sb-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 3px 7px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  color: var(--txt-3);
}

.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 348px;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
}

.main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.scopes {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  flex-wrap: wrap;
}

.scope-n {
  margin-left: 4px;
  font-size: 10px;
  opacity: 0.7;
}

.scope-count {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--txt-3);
}

.hidden-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 13px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  background: var(--bg-sunken);
  font-size: 11.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.hidden-banner--error {
  border-style: solid;
  border-color: var(--st-block-fg);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-sunken);
  font-size: 11px;
  letter-spacing: 0.04em;
  color: var(--txt-3);
}

.group-count {
  font-size: 10.5px;
}

.hit {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--line);
  color: inherit;
}

.hit:hover {
  background: var(--bg-hover);
}

.hit--static {
  cursor: default;
}

.hit--static:hover {
  background: transparent;
}

.hit-type {
  flex: 0 0 auto;
  width: 40px;
  font-size: 10.5px;
  color: var(--txt-3);
  white-space: nowrap;
}

.hit-main {
  flex: 1 1 auto;
  min-width: 0;
}

.hit-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--txt);
  min-width: 0;
}

.hit-code {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.hl {
  font-style: normal;
  color: var(--brand-hover);
  background: var(--brand-soft);
  border-radius: 2px;
  padding: 0 1px;
}

.hit-path {
  margin-top: 5px;
  font-size: 11px;
  color: var(--txt-3);
}

.hit-go {
  color: var(--txt-3);
  flex: 0 0 auto;
}

.tip {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 14px;
  border-radius: var(--r-lg);
  border: 1px dashed var(--line-2);
  font-size: 11px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.init {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 46px 24px;
  color: var(--txt-3);
  font-size: 12.5px;
  text-align: center;
}

.init-sub {
  font-size: 11px;
  opacity: 0.8;
}

.state-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 34px 24px;
  font-size: 12.5px;
  color: var(--txt-3);
  text-align: center;
}

.state-panel--sm {
  padding: 22px 16px;
  font-size: 11.5px;
}

.side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
}

.side > * {
  flex: 0 0 auto;
}

.side .panel-body--flush {
  max-height: 330px;
  overflow-y: auto;
}

.badge {
  margin-left: 6px;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.link-btn {
  font-size: 11px;
  color: var(--brand);
}

.link-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.side .panel {
  transition: border-color var(--dur-md) var(--ease), box-shadow var(--dur-md) var(--ease);
}

.side .panel.is-focus {
  border-color: var(--brand);
  box-shadow: 0 0 0 1px var(--brand);
}

.seg-seg {
  display: flex;
  gap: 7px;
  padding: 0 16px 12px;
}

.nt {
  display: flex;
  gap: 11px;
  width: 100%;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  text-align: left;
}

.nt--btn {
  cursor: pointer;
}

.nt--btn:hover {
  background: var(--bg-hover);
}

.nt.is-unread {
  background: var(--hairline);
}

.nt-dot {
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}

.d-block {
  background: var(--st-block-fg);
}

.d-review {
  background: var(--st-review-fg);
}

.d-change {
  background: var(--st-doing-fg);
}

.d-done {
  background: var(--st-done-fg);
}

.d-todo {
  background: var(--st-todo-fg);
}

.nt-main {
  min-width: 0;
}

.nt-title {
  font-size: 12px;
  color: var(--txt);
}

.nt-detail {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt-3);
}

.nt-at {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--txt-3);
  opacity: 0.8;
}

.recent {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.recent .chip {
  cursor: pointer;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
