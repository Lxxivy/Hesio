<script setup>
/**
 * 全局搜索浮层。
 * - 由顶栏搜索框或 Ctrl/⌘+K 打开，始终停留在当前页面，不改变路由。
 * - 输入防抖后调用 /api/search；支持范围筛选、方向键选择、Enter 打开、Esc 关闭。
 * - 结果只渲染服务端返回的有权限内容，隐藏数量单独提示。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Icon from './Icon.vue'
import { search as searchApi } from '@/api/search'

const props = defineProps({
  open: { type: Boolean, default: false },
})
const emit = defineEmits(['close'])

const router = useRouter()
const qInput = ref(null)
const q = ref('')
const scope = ref('all')
const searching = ref(false)
const searched = ref(false)
const searchedQuery = ref('')
const searchError = ref('')
const activeIndex = ref(-1)
let debounceTimer = null
let requestSerial = 0
let previousFocus = null

const scopes = [
  { key: 'all', label: '全部' },
  { key: 'matters', label: '事项' },
  { key: 'discussions', label: '讨论' },
  { key: 'changes', label: '变更' },
  { key: 'resources', label: '资料' },
  { key: 'people', label: '成员' },
]

const emptyResults = () => ({
  matters: [],
  discussions: [],
  changes: [],
  resources: [],
  people: [],
  hiddenCount: 0,
})
const results = ref(emptyResults())
const keyword = computed(() => q.value.trim())

function segments(text) {
  const source = String(text ?? '')
  const needle = keyword.value.toLowerCase()
  if (!needle) return [{ text: source, hit: false }]
  const parts = []
  const lower = source.toLowerCase()
  let from = 0
  let idx = lower.indexOf(needle)
  while (idx !== -1) {
    if (idx > from) parts.push({ text: source.slice(from, idx), hit: false })
    parts.push({ text: source.slice(idx, idx + needle.length), hit: true })
    from = idx + needle.length
    idx = lower.indexOf(needle, from)
  }
  if (from < source.length) parts.push({ text: source.slice(from), hit: false })
  return parts.length ? parts : [{ text: source, hit: false }]
}

function normalizeHit(kind, type, hit) {
  let title = ''
  let meta = ''
  let code = ''
  let tag = ''
  let summary = ''
  let link = ''
  if (kind === 'matters') {
    title = hit.title || '未命名事项'
    code = hit.code || ''
    meta = [hit.projectName, hit.status, hit.owner?.name ? `负责人 ${hit.owner.name}` : ''].filter(Boolean).join(' · ')
    link = `/item/${hit.id}`
  } else if (kind === 'discussions') {
    title = hit.title || '未命名讨论'
    meta = [
      `${Number(hit.messageCount) || 0} 条消息`,
      hit.author?.name ? `发起人 ${hit.author.name}` : '',
      hit.status === 'closed' ? '已关闭' : '进行中',
    ].filter(Boolean).join(' · ')
    link = `/discussions?project=${encodeURIComponent(hit.projectId)}&discussion=${encodeURIComponent(hit.id)}`
  } else if (kind === 'changes') {
    title = hit.title || '未命名变更'
    code = hit.code || ''
    meta = [hit.projectName, hit.status].filter(Boolean).join(' · ')
    link = `/changes?project=${encodeURIComponent(hit.projectId)}&change=${encodeURIComponent(hit.id)}`
  } else if (kind === 'resources') {
    title = hit.title || '未命名资料'
    tag = hit.kindLabel || ''
    meta = hit.projectName || ''
    summary = hit.summary || ''
    link = `/resources/${hit.id}`
  } else {
    title = hit.name || hit.username || '成员'
    tag = hit.type === 'agent' ? 'AI 协作成员' : '成员'
    meta = [hit.title, hit.email || hit.username].filter((v, i, arr) => v && arr.indexOf(v) === i).join(' · ')
  }
  return { uid: `${kind}:${hit.id}`, kind, type, title, meta, code, tag, summary, link, index: -1 }
}

const allGroups = computed(() => {
  const definitions = [
    { key: 'matters', label: '事项', type: '事项' },
    { key: 'discussions', label: '讨论', type: '讨论' },
    { key: 'changes', label: '变更', type: '变更' },
    { key: 'resources', label: '项目资料', type: '资料' },
    { key: 'people', label: '成员', type: '成员' },
  ]
  let nextIndex = 0
  return definitions.map((def) => {
    const items = (results.value[def.key] || []).map((raw) => {
      const hit = normalizeHit(def.key, def.type, raw)
      if (hit.link) hit.index = nextIndex++
      return hit
    })
    return { ...def, items }
  })
})

const scopedGroups = computed(() => {
  if (scope.value === 'all') return allGroups.value.filter((g) => g.items.length)
  return allGroups.value.filter((g) => g.key === scope.value)
})
const groups = computed(() => scopedGroups.value.filter((g) => g.items.length))
const selectableHits = computed(() =>
  scopedGroups.value
    .flatMap((g) => g.items)
    .filter((hit) => hit.index >= 0)
    .sort((a, b) => a.index - b.index),
)

const activeHit = computed(() => selectableHits.value.find((hit) => hit.index === activeIndex.value) || null)
const activeDescendant = computed(() => (activeHit.value ? `gs-hit-${activeHit.value.index}` : undefined))
const matchedTotal = computed(() => allGroups.value.reduce((sum, g) => sum + g.items.length, 0))
const visibleTotal = computed(() => scopedGroups.value.reduce((sum, g) => sum + g.items.length, 0))
const hiddenCount = computed(() => Number(results.value.hiddenCount) || 0)

function scopeCount(key) {
  if (key === 'all') return visibleTotal.value
  return (results.value[key] || []).length
}

function resetResults() {
  requestSerial += 1
  results.value = emptyResults()
  searching.value = false
  searched.value = false
  searchedQuery.value = ''
  searchError.value = ''
  activeIndex.value = -1
}

async function runSearch() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  const key = keyword.value
  const serial = ++requestSerial
  searchError.value = ''
  if (!key) {
    searching.value = false
    searched.value = false
    searchedQuery.value = ''
    results.value = emptyResults()
    activeIndex.value = -1
    return
  }
  searching.value = true
  searched.value = false
  try {
    const data = await searchApi({ q: key, limit: 10 })
    if (serial !== requestSerial) return
    results.value = { ...emptyResults(), ...data }
    searched.value = true
    searchedQuery.value = key
    activeIndex.value = selectableHits.value[0]?.index ?? -1
  } catch (err) {
    if (serial !== requestSerial) return
    results.value = emptyResults()
    searched.value = true
    searchedQuery.value = key
    activeIndex.value = -1
    searchError.value = err?.message || '搜索失败，请稍后重试'
  } finally {
    if (serial === requestSerial) searching.value = false
  }
}

watch(q, (value) => {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  clearTimeout(debounceTimer)
  scope.value = 'all'
  activeIndex.value = -1
  const key = value.trim()
  requestSerial += 1
  if (!key) {
    resetResults()
    return
  }
  searchError.value = ''
  searching.value = true
  searched.value = false
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    runSearch()
  }, 220)
})

function selectScope(key) {
  scope.value = key
  activeIndex.value = selectableHits.value[0]?.index ?? -1
}

function moveActive(delta) {
  const hits = selectableHits.value
  if (!hits.length) return
  const current = hits.findIndex((hit) => hit.index === activeIndex.value)
  const next = current < 0 ? (delta > 0 ? 0 : hits.length - 1) : (current + delta + hits.length) % hits.length
  activeIndex.value = hits[next].index
  nextTick(() => {
    const id = activeHit.value ? `gs-hit-${activeHit.value.index}` : ''
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'nearest' })
  })
}

function onInputKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    if (debounceTimer) {
      runSearch()
      return
    }
    if (!keyword.value) return
    if (!searched.value || searchedQuery.value !== keyword.value) return
    const hit = activeHit.value || selectableHits.value[0]
    if (hit) openHit(hit)
  }
}

function clearQuery() {
  q.value = ''
  qInput.value?.focus()
}

function close() {
  emit('close')
}

function openHit(hit) {
  if (!hit?.link) return
  emit('close')
  router.push(hit.link)
}

function focusInput() {
  qInput.value?.focus()
  qInput.value?.select?.()
}

function trapFocus(event) {
  if (event.key !== 'Tab') return
  const panel = document.querySelector('.gs-panel')
  const nodes = panel
    ? Array.from(panel.querySelectorAll('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'))
    : []
  const list = nodes.filter((node) => node.offsetParent !== null)
  if (!list.length) return
  const first = list[0]
  const last = list[list.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  } else if (!panel?.contains(document.activeElement)) {
    event.preventDefault()
    first.focus()
  }
}

function onWindowKeydown(event) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
    return
  }
  trapFocus(event)
}

watch(
  () => props.open,
  async (open) => {
    if (typeof document === 'undefined') return
    if (open) {
      previousFocus = document.activeElement
      await nextTick()
      focusInput()
    } else {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      q.value = ''
      scope.value = 'all'
      resetResults()
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) previousFocus.focus()
      previousFocus = null
    }
  },
)

onMounted(() => window.addEventListener('keydown', onWindowKeydown, true))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, true)
  if (debounceTimer) clearTimeout(debounceTimer)
  requestSerial += 1
})

defineExpose({ focusInput })
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="gs-mask" @click.self="close">
      <section class="gs-panel" role="dialog" aria-modal="true" aria-label="全局搜索">
        <header class="gs-search">
          <Icon name="search" :size="18" class="gs-search-icon" />
          <input
            ref="qInput"
            v-model="q"
            class="gs-input"
            type="text"
            inputmode="search"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="搜索事项、讨论、变更、项目资料、成员…"
            role="combobox"
            aria-label="输入关键词搜索整个工作空间"
            aria-controls="gs-results"
            :aria-expanded="Boolean(keyword)"
            :aria-activedescendant="activeDescendant"
            @keydown="onInputKeydown"
          />
          <button v-if="q" type="button" class="gs-clear" aria-label="清空关键词" title="清空" @click="clearQuery">
            <Icon name="x" :size="14" />
          </button>
          <button type="button" class="gs-close" aria-label="关闭搜索" title="关闭（Esc）" @click="close">
            <Icon name="x" :size="17" />
          </button>
        </header>

        <div v-if="keyword" class="gs-filters" role="tablist" aria-label="按内容范围筛选">
          <button
            v-for="s in scopes"
            :key="s.key"
            type="button"
            role="tab"
            class="gs-chip"
            :class="{ 'is-on': scope === s.key }"
            :aria-selected="scope === s.key"
            @click="selectScope(s.key)"
          >
            {{ s.label }}
            <span v-if="scopeCount(s.key)" class="gs-chip-n num">{{ scopeCount(s.key) }}</span>
          </button>
          <span class="gs-summary" aria-live="polite">
            <template v-if="searching">搜索中…</template>
            <template v-else-if="searched && !searchError">共 {{ visibleTotal }} 条结果</template>
          </span>
        </div>

        <div id="gs-results" class="gs-body" role="region" aria-label="搜索结果">
          <div v-if="!keyword" class="gs-empty gs-welcome">
            <span class="gs-empty-icon"><Icon name="search" :size="21" /></span>
            <strong>搜索整个工作空间</strong>
            <p>输入关键词，快速找到事项、讨论、变更、项目资料和成员。</p>
            <small>结果由服务端按项目权限过滤，不会显示你无权查看的内容。</small>
          </div>

          <div v-else-if="searching" class="gs-empty" role="status">
            <span class="gs-spinner" aria-hidden="true" />
            <p>正在搜索「{{ keyword }}」…</p>
          </div>

          <div v-else-if="searchError" class="gs-empty gs-error" role="alert">
            <span class="gs-empty-icon"><Icon name="alert" :size="21" /></span>
            <strong>搜索没有完成</strong>
            <p>{{ searchError }}</p>
            <button type="button" class="gs-retry" @click="runSearch">重新搜索</button>
          </div>

          <template v-else-if="searched">
            <div v-if="groups.length" class="gs-results" role="listbox" aria-label="匹配结果">
              <section v-for="g in groups" :key="g.key" class="gs-group" :aria-label="g.label">
                <div class="gs-group-head">
                  <span>{{ g.label }}</span>
                  <span class="gs-group-n num">{{ g.items.length }}</span>
                </div>
                <template v-for="hit in g.items" :key="hit.uid">
                  <button
                    v-if="hit.link"
                    :id="`gs-hit-${hit.index}`"
                    type="button"
                    class="gs-hit"
                    :class="{ 'is-active': activeIndex === hit.index }"
                    role="option"
                    :aria-selected="activeIndex === hit.index"
                    @mouseenter="activeIndex = hit.index"
                    @click="openHit(hit)"
                  >
                    <span class="gs-kind">{{ hit.type }}</span>
                    <span class="gs-hit-main">
                      <span class="gs-hit-title">
                        <span v-if="hit.code" class="gs-code">{{ hit.code }}</span>
                        <span class="gs-title-text">
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="gs-hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                        <span v-if="hit.tag" class="gs-tag">{{ hit.tag }}</span>
                      </span>
                      <span v-if="hit.meta" class="gs-hit-meta">{{ hit.meta }}</span>
                      <span v-if="hit.summary" class="gs-hit-summary">{{ hit.summary }}</span>
                    </span>
                    <Icon name="arrowRight" :size="14" class="gs-hit-go" />
                  </button>
                  <div v-else class="gs-hit gs-hit--static">
                    <span class="gs-kind">{{ hit.type }}</span>
                    <span class="gs-hit-main">
                      <span class="gs-hit-title">
                        <span class="gs-title-text">
                          <template v-for="(seg, i) in segments(hit.title)" :key="i">
                            <em v-if="seg.hit" class="gs-hl">{{ seg.text }}</em>
                            <span v-else>{{ seg.text }}</span>
                          </template>
                        </span>
                        <span v-if="hit.tag" class="gs-tag">{{ hit.tag }}</span>
                      </span>
                      <span v-if="hit.meta" class="gs-hit-meta">{{ hit.meta }}</span>
                    </span>
                  </div>
                </template>
              </section>
              <p v-if="hiddenCount" class="gs-hidden-note">
                <Icon name="lock" :size="12" />
                另有 {{ hiddenCount }} 条结果位于你无权查看的项目，已按权限隐藏。
              </p>
            </div>

            <div v-else class="gs-empty">
              <span class="gs-empty-icon"><Icon name="search" :size="21" /></span>
              <strong>{{ matchedTotal ? '当前范围没有匹配结果' : `没有匹配「${searchedQuery}」的结果` }}</strong>
              <p>{{ matchedTotal ? '切换到「全部」或换一个内容范围试试。' : '换个关键词，或者缩短关键词后再试。' }}</p>
            </div>
          </template>
        </div>

        <footer class="gs-foot">
          <span class="gs-foot-hint"><kbd class="gs-key">↑</kbd><kbd class="gs-key">↓</kbd> 选择</span>
          <span class="gs-foot-hint"><kbd class="gs-key">Enter</kbd> 打开</span>
          <span class="gs-foot-hint"><kbd class="gs-key">Esc</kbd> 关闭</span>
          <span class="gs-foot-note">保留当前页面 · 结果实时按权限过滤</span>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.gs-mask {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: clamp(20px, 8vh, 88px) 16px 24px;
  background: rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(3px);
}

.gs-panel {
  display: flex;
  flex-direction: column;
  width: min(760px, 100%);
  max-height: min(720px, calc(100vh - 112px));
  max-height: min(720px, calc(100dvh - 112px));
  background: var(--bg-card);
  border: 1px solid var(--line-2);
  border-radius: var(--r-2xl);
  box-shadow: 0 28px 90px -24px rgba(0, 0, 0, 0.78);
  overflow: hidden;
  animation: gs-in 150ms var(--ease);
}

@keyframes gs-in {
  from {
    opacity: 0;
    transform: translateY(-7px) scale(0.992);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.gs-search {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  min-height: 60px;
  padding: 0 14px 0 20px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-card);
}

.gs-search-icon {
  flex: 0 0 auto;
  color: var(--brand);
}

.gs-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 58px;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--txt);
  font: inherit;
  font-size: 15px;
  line-height: 1.4;
}

.gs-input::placeholder {
  color: var(--txt-3);
  opacity: 0.95;
}

.gs-clear,
.gs-close {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  border-radius: var(--r-md);
  color: var(--txt-3);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.gs-clear {
  width: 28px;
  height: 28px;
}

.gs-close {
  width: 32px;
  height: 32px;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  color: var(--txt-2);
}

.gs-clear:hover,
.gs-close:hover {
  background: var(--bg-card-2);
  color: var(--txt);
}

.gs-clear:focus-visible,
.gs-close:focus-visible,
.gs-chip:focus-visible,
.gs-hit:focus-visible,
.gs-retry:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}

.gs-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: 0 0 auto;
  padding: 10px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--bg-card);
}

.gs-chip {
  display: inline-flex;
  align-items: center;
  height: 27px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--r-pill);
  color: var(--txt-2);
  font-size: 11.5px;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.gs-chip:hover {
  background: var(--bg-hover);
  color: var(--txt);
}

.gs-chip.is-on {
  background: var(--brand-soft);
  border-color: var(--line-2);
  color: var(--brand-hover);
}

.gs-chip-n {
  margin-left: 4px;
  font-size: 10px;
  opacity: 0.68;
}

.gs-summary {
  margin-left: auto;
  padding-left: 8px;
  color: var(--txt-3);
  font-size: 11px;
  white-space: nowrap;
}

.gs-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.gs-results {
  padding: 6px 0 8px;
}

.gs-group + .gs-group {
  margin-top: 2px;
  border-top: 1px solid var(--line);
}

.gs-group-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 20px 5px;
  color: var(--txt-3);
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.06em;
}

.gs-group-n {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: var(--r-pill);
  background: var(--bg-card-2);
  color: var(--txt-3);
  font-size: 10px;
  letter-spacing: 0;
}

.gs-hit {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: calc(100% - 16px);
  margin: 0 8px;
  padding: 10px 10px 10px 12px;
  border-radius: var(--r-lg);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease);
}

.gs-hit:not(.gs-hit--static):hover {
  background: var(--bg-hover);
}

.gs-hit.is-active {
  background: var(--brand-soft);
}

.gs-hit.is-active::before {
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: 0;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--brand);
  content: '';
}

.gs-hit--static {
  cursor: default;
}

.gs-kind {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  min-width: 40px;
  height: 23px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-card-2);
  color: var(--txt-2);
  font-size: 10.5px;
  white-space: nowrap;
}

.gs-hit.is-active .gs-kind {
  border-color: var(--line-2);
  background: var(--bg-card);
}

.gs-hit-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 auto;
  min-width: 0;
}

.gs-hit-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--txt);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.45;
}

.gs-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gs-code {
  flex: 0 0 auto;
  color: var(--txt-3);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 500;
}

.gs-tag {
  flex: 0 0 auto;
  padding: 1px 5px;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  color: var(--txt-3);
  font-size: 10px;
  font-weight: 400;
  white-space: nowrap;
}

.gs-hit-meta,
.gs-hit-summary {
  overflow: hidden;
  color: var(--txt-3);
  font-size: 11.5px;
  font-weight: 400;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gs-hit-summary {
  color: var(--txt-2);
}

.gs-hl {
  padding: 0 1px;
  border-radius: 2px;
  background: var(--brand-soft);
  color: var(--brand-hover);
  font-style: normal;
}

.gs-hit.is-active .gs-hl {
  background: var(--bg-card);
}

.gs-hit-go {
  flex: 0 0 auto;
  color: var(--txt-3);
  opacity: 0;
  transform: translateX(-3px);
  transition: opacity var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.gs-hit.is-active .gs-hit-go,
.gs-hit:hover .gs-hit-go {
  color: var(--brand);
  opacity: 1;
  transform: translateX(0);
}

.gs-hidden-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 12px 0;
  padding: 9px 10px;
  border-top: 1px dashed var(--line);
  color: var(--txt-3);
  font-size: 11px;
  line-height: 1.5;
}

.gs-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 250px;
  padding: 38px 24px;
  color: var(--txt-3);
  text-align: center;
}

.gs-empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 3px;
  border-radius: var(--r-xl);
  background: var(--brand-soft);
  color: var(--brand);
}

.gs-empty strong {
  color: var(--txt);
  font-size: 14px;
  font-weight: 500;
}

.gs-empty p {
  max-width: 430px;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
}

.gs-empty small {
  max-width: 420px;
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.6;
  opacity: 0.8;
}

.gs-spinner {
  width: 22px;
  height: 22px;
  border: 2px solid var(--line-2);
  border-top-color: var(--brand);
  border-radius: 50%;
  animation: gs-spin 0.8s linear infinite;
}

@keyframes gs-spin {
  to {
    transform: rotate(360deg);
  }
}

.gs-error .gs-empty-icon {
  background: var(--st-block-bg);
  color: var(--st-block-fg);
}

.gs-error p {
  color: var(--st-block-fg);
}

.gs-retry {
  height: 30px;
  margin-top: 2px;
  padding: 0 13px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-md);
  background: var(--bg-card-2);
  color: var(--txt);
  font-size: 12px;
}

.gs-retry:hover {
  border-color: var(--brand);
}

.gs-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  flex: 0 0 auto;
  padding: 9px 18px;
  border-top: 1px solid var(--line);
  background: var(--bg-sunken);
  color: var(--txt-3);
  font-size: 10.5px;
}

.gs-foot-hint {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}

.gs-key {
  display: inline-grid;
  place-items: center;
  min-width: 19px;
  height: 19px;
  padding: 0 5px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-xs);
  background: var(--bg-card);
  color: var(--txt-2);
  font-family: var(--font-mono);
  font-size: 9.5px;
  line-height: 1;
}

.gs-foot-note {
  margin-left: auto;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .gs-mask {
    padding: 14px 10px;
  }

  .gs-panel {
    max-height: calc(100vh - 28px);
    max-height: calc(100dvh - 28px);
  }

  .gs-search {
    padding: 0 10px 0 15px;
  }

  .gs-filters {
    padding: 9px 14px;
  }

  .gs-summary {
    flex-basis: 100%;
    margin-left: 0;
    padding-left: 3px;
  }

  .gs-foot-note {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gs-panel {
    animation: none;
  }

  .gs-hit,
  .gs-hit-go {
    transition: none;
  }

  .gs-spinner {
    animation-duration: 1.8s;
  }
}
</style>
