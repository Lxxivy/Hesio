<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ProjectViewTabs from '@/components/ProjectViewTabs.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useToast } from '@/composables/useToast'
import * as projectsApi from '@/api/projects'
import * as resourcesApi from '@/api/resources'

/**
 * FR-05 项目资料库（项目工作区第 7 个视图）。
 *
 * - 文档 / 决策记录 / 成果统一归档在项目内，可按类型与关键词筛选；
 * - 资料详情中可被事项或其他资料引用，引用关系独立于资料内容；
 * - 列表、搜索均以服务端项目权限为准：viewer 与归档项目只读。
 */
const route = useRoute()
const router = useRouter()
const { notifyError, notifySuccess } = useToast()

const KIND_KEYS = ['doc', 'decision', 'outcome']
const KIND_META = {
  doc: { label: '文档', icon: 'file', desc: '规范、说明与会议纪要' },
  decision: { label: '决策记录', icon: 'flag', desc: '结论、取舍与判断依据' },
  outcome: { label: '成果', icon: 'target', desc: '交付物与可复用产出' },
}

const projectId = computed(() => String(route.params.projectId || ''))
const qStr = (key) => {
  const value = route.query[key]
  return Array.isArray(value) ? String(value[0] ?? '').trim() : String(value ?? '').trim()
}

const project = ref(null)
const payload = ref(null)
const loading = ref(true)
const loadError = ref('')
const keyword = ref(qStr('q'))
const kind = ref(KIND_KEYS.includes(qStr('kind')) ? qStr('kind') : '')
let keywordTimer = null
let loadSeq = 0

const resources = computed(() => payload.value?.resources || [])
const counts = computed(() => payload.value?.counts || { all: 0, doc: 0, decision: 0, outcome: 0 })
const canEdit = computed(() => Boolean(payload.value?.canEdit))
const archived = computed(() => Boolean(payload.value?.archived))
const hasFilters = computed(() => Boolean(keyword.value.trim() || kind.value || qStr('q') || qStr('kind')))

const kindFilters = computed(() => [
  { key: '', label: '全部', count: Number(counts.value.all) || 0 },
  ...KIND_KEYS.map((key) => ({ key, label: KIND_META[key].label, count: Number(counts.value[key]) || 0 })),
])

function kindMeta(value) {
  return KIND_META[value] || { label: value || '资料', icon: 'file', desc: '' }
}

function setQuery(patch) {
  const next = { ...route.query }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') delete next[key]
    else next[key] = String(value)
  }
  const keys = new Set([...Object.keys(route.query), ...Object.keys(next)])
  let changed = false
  for (const key of keys) {
    if (String(route.query[key] ?? '') !== String(next[key] ?? '')) changed = true
  }
  if (changed) router.replace({ path: route.path, query: next }).catch(() => {})
  return changed
}

async function load() {
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  const pid = projectId.value
  try {
    const [projectResult, listResult] = await Promise.allSettled([
      projectsApi.getProject(pid),
      resourcesApi.getResources(pid, {
        q: keyword.value.trim() || undefined,
        kind: kind.value || undefined,
      }),
    ])
    if (seq !== loadSeq) return
    if (projectResult.status === 'fulfilled') project.value = projectResult.value
    if (listResult.status === 'fulfilled') {
      payload.value = listResult.value
    } else {
      payload.value = null
      const err = listResult.reason
      loadError.value =
        err?.status === 404
          ? '项目不存在，或你没有访问权限'
          : err?.message || '加载项目资料库失败，请稍后重试'
    }
  } catch (err) {
    if (seq === loadSeq) {
      payload.value = null
      loadError.value = err?.message || '加载项目资料库失败，请稍后重试'
    }
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

function applyKind(key) {
  if (kind.value === key) return
  kind.value = key
  setQuery({ kind: key || null })
}

function applyKeyword() {
  clearTimeout(keywordTimer)
  keywordTimer = null
  const next = keyword.value.trim()
  if (next === qStr('q')) return
  setQuery({ q: next || null })
}

function onKeywordInput() {
  clearTimeout(keywordTimer)
  keywordTimer = setTimeout(applyKeyword, 260)
}

function clearFilters() {
  clearTimeout(keywordTimer)
  keywordTimer = null
  keyword.value = ''
  kind.value = ''
  if (!setQuery({ q: null, kind: null })) load()
}

function fmtDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/* ---------- 新建资料 ---------- */
const createOpen = ref(false)
const createSaving = ref(false)
const createError = ref('')
const createTitleInput = ref(null)
const createForm = reactive({ kind: 'doc', title: '', summary: '', content: '', source: '' })

function openCreate() {
  if (!canEdit.value) return
  createForm.kind = kind.value || 'doc'
  createForm.title = ''
  createForm.summary = ''
  createForm.content = ''
  createForm.source = ''
  createError.value = ''
  createOpen.value = true
  nextTick(() => createTitleInput.value?.focus())
}

function closeCreate() {
  if (createSaving.value) return
  createOpen.value = false
  createError.value = ''
}

async function submitCreate() {
  if (createSaving.value) return
  const title = createForm.title.trim()
  if (!title) {
    createError.value = '请填写资料标题，便于团队成员检索与识别'
    nextTick(() => createTitleInput.value?.focus())
    return
  }
  createSaving.value = true
  createError.value = ''
  try {
    const created = await resourcesApi.createResource(projectId.value, {
      kind: createForm.kind,
      title,
      summary: createForm.summary.trim(),
      content: createForm.content.trim(),
      source: createForm.source.trim(),
    })
    createSaving.value = false
    createOpen.value = false
    notifySuccess(`已创建资料「${created?.title || title}」`)
    keyword.value = ''
    kind.value = created?.kind || ''
    if (!setQuery({ q: null, kind: kind.value || null })) await load()
  } catch (err) {
    createError.value = err?.message || '创建资料失败，请稍后重试'
  } finally {
    createSaving.value = false
  }
}

onMounted(load)

watch(
  () => [route.params.projectId, qStr('q'), qStr('kind')],
  ([pid, q, k]) => {
    if (String(pid || '') !== projectId.value) return
    keyword.value = q
    kind.value = KIND_KEYS.includes(k) ? k : ''
    load()
  },
)
</script>

<template>
  <div class="page page--scroll res-page">
    <ArchivedNotice :status="archived ? 'archived' : (project?.status || '')" />
    <header class="page-head">
      <div>
        <div class="crumb-line">
          <span>{{ project?.name || '项目' }}</span>
          <i class="sep"></i>
          <span class="muted">知识沉淀</span>
        </div>
        <h1 class="page-title">项目资料库</h1>
        <p class="page-sub">
          {{ project?.goal || '把文档、决策记录与成果留在项目里，让每个事项都能回溯到依据。' }}
        </p>
      </div>

      <div class="page-actions">
        <span v-if="payload && !canEdit" class="res-readonly-tag">
          <Icon name="lock" :size="12" />
          {{ archived ? '归档只读' : '只读观察' }}
        </span>
        <button
          v-if="canEdit"
          type="button"
          class="btn btn--primary res-create-btn"
          @click="openCreate"
        >
          <Icon name="plus" :size="14" />
          新建资料
        </button>
      </div>
    </header>

    <div class="toolbar res-toolbar">
      <ProjectViewTabs />

      <div class="res-kind-filters" role="tablist" aria-label="按资料类型筛选">
        <button
          v-for="option in kindFilters"
          :key="option.key || 'all'"
          type="button"
          role="tab"
          class="res-kind-chip"
          :class="{ 'is-active': kind === option.key, [`is-${option.key || 'all'}`]: true }"
          :aria-selected="kind === option.key"
          :data-kind="option.key || 'all'"
          @click="applyKind(option.key)"
        >
          <Icon v-if="option.key" :name="kindMeta(option.key).icon" :size="13" />
          {{ option.label }}
          <span class="res-kind-count num">{{ option.count }}</span>
        </button>
      </div>

      <div class="res-toolbar-right">
        <span v-if="payload" class="res-toolbar-note num">
          {{ loading ? '刷新中…' : `当前显示 ${resources.length} 条` }}
          <template v-if="hasFilters"> · 资料库共 {{ counts.all || 0 }} 条</template>
        </span>
        <button type="button" class="btn btn--sm res-refresh" :disabled="loading" @click="load">
          <Icon name="refresh" :size="13" :class="{ 'res-spin': loading }" />
          刷新
        </button>
      </div>
    </div>

    <div class="res-controls">
      <form class="res-search" role="search" @submit.prevent="applyKeyword">
        <Icon name="search" :size="14" />
        <input
          v-model="keyword"
          class="res-search-input"
          type="search"
          name="resource-search"
          autocomplete="off"
          maxlength="80"
          placeholder="搜索标题、摘要、正文或来源…"
          aria-label="搜索项目资料"
          @input="onKeywordInput"
        />
        <button v-if="hasFilters" type="button" class="btn btn--sm btn--ghost res-clear-btn" @click="clearFilters">
          清除筛选
        </button>
        <button type="submit" class="btn btn--sm res-search-btn" :disabled="loading">搜索</button>
      </form>
      <span v-if="payload && hasFilters" class="res-summary-filter">
        {{ kind ? `类型：${kindMeta(kind).label}` : '全部类型' }}
        <template v-if="keyword.trim()"> · 关键词「{{ keyword.trim() }}」</template>
      </span>
    </div>

    <div v-if="loadError" class="note note--warn res-error" role="alert">
      <Icon name="alert" :size="14" />
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn--sm res-retry-btn" @click="load">重试</button>
    </div>

    <div v-if="loading && !payload" class="res-loading" role="status">
      <Icon name="refresh" :size="16" class="res-spin" />
      正在整理项目资料…
    </div>

    <template v-else-if="payload">
      <div v-if="resources.length" class="res-grid" aria-live="polite">
        <router-link
          v-for="r in resources"
          :key="r.id"
          :to="`/resources/${r.id}`"
          class="res-card"
          :class="`res-card--${r.kind}`"
          :data-resource-id="r.id"
        >
          <div class="res-card-top">
            <span class="res-kind-badge" :class="`res-kind-badge--${r.kind}`">
              <Icon :name="kindMeta(r.kind).icon" :size="12" />
              {{ r.kindLabel || kindMeta(r.kind).label }}
            </span>
            <span class="res-card-open">
              查看资料
              <Icon name="arrowRight" :size="13" />
            </span>
          </div>

          <h2 class="res-card-title">{{ r.title }}</h2>
          <p v-if="r.summary" class="res-card-summary">{{ r.summary }}</p>
          <p v-else class="res-card-summary res-card-summary--empty">尚未填写摘要，打开查看完整内容与引用关系。</p>

          <div v-if="r.source" class="res-card-source">
            <Icon name="link" :size="12" />
            <span>{{ r.source }}</span>
          </div>

          <footer class="res-card-foot">
            <span class="res-card-author">
              <PersonAvatar :name="r.createdBy?.name || '未知成员'" :size="20" />
              <span>{{ r.createdBy?.name || '未知成员' }}</span>
            </span>
            <span class="res-card-time num">{{ fmtDateTime(r.updatedAt || r.createdAt) }}</span>
          </footer>
        </router-link>
      </div>

      <div v-else class="res-empty" role="status">
        <span class="res-empty-icon"><Icon :name="hasFilters ? 'search' : 'folder'" :size="24" /></span>
        <h2>{{ hasFilters ? '没有符合条件的资料' : '项目资料库还是空的' }}</h2>
        <p v-if="hasFilters">
          换个关键词或资料类型试试；也可清除筛选查看全部 {{ counts.all || 0 }} 条资料。
        </p>
        <p v-else>
          把项目中的规范文档、关键决策与交付成果收录进来，之后可以关联到任意事项。
        </p>
        <div class="res-empty-actions">
          <button v-if="hasFilters" type="button" class="btn res-clear-empty" @click="clearFilters">清除筛选</button>
          <button v-else-if="canEdit" type="button" class="btn btn--primary res-empty-create" @click="openCreate">
            <Icon name="plus" :size="14" />
            新建第一条资料
          </button>
          <span v-else class="muted">当前为只读权限，待负责人或成员补充资料。</span>
        </div>
      </div>
    </template>

    <!-- 新建资料 -->
    <div v-if="createOpen" class="modal-mask res-modal-mask" @click.self="closeCreate">
      <section class="modal res-modal" role="dialog" aria-modal="true" aria-label="新建资料">
        <header class="res-modal-head">
          <div>
            <h2 class="res-modal-title">新建资料</h2>
            <p class="res-modal-sub">沉淀一份可复用的项目知识，创建后可到详情页关联事项或其他资料。</p>
          </div>
          <button type="button" class="res-icon-btn res-modal-x" aria-label="关闭新建资料" :disabled="createSaving" @click="closeCreate">
            <Icon name="x" :size="15" />
          </button>
        </header>

        <form class="res-form res-create-form" novalidate @submit.prevent="submitCreate">
          <fieldset class="res-field">
            <legend class="res-field-label">资料类型 <em>*</em></legend>
            <div class="res-kind-options">
              <label
                v-for="key in KIND_KEYS"
                :key="key"
                class="res-kind-option"
                :class="{ 'is-selected': createForm.kind === key, [`res-kind-option--${key}`]: true }"
              >
                <input v-model="createForm.kind" type="radio" name="resource-kind" :value="key" :disabled="createSaving" />
                <Icon :name="kindMeta(key).icon" :size="16" />
                <span class="res-kind-option-body">
                  <b>{{ kindMeta(key).label }}</b>
                  <small>{{ kindMeta(key).desc }}</small>
                </span>
              </label>
            </div>
          </fieldset>

          <label class="res-field">
            <span class="res-field-label">标题 <em>*</em></span>
            <input
              ref="createTitleInput"
              v-model="createForm.title"
              class="field res-input res-title-input"
              type="text"
              name="resource-title"
              maxlength="200"
              autocomplete="off"
              placeholder="例如：Hesio 协作规范 v1.0、数据库选型决策记录"
              :disabled="createSaving"
            />
            <span class="res-field-hint num">{{ createForm.title.trim().length }} / 200</span>
          </label>

          <label class="res-field">
            <span class="res-field-label">摘要</span>
            <textarea
              v-model="createForm.summary"
              class="field res-textarea res-summary-input"
              name="resource-summary"
              rows="2"
              maxlength="500"
              placeholder="用一两句话说明这份资料回答什么问题（列表卡片会展示）"
              :disabled="createSaving"
            ></textarea>
            <span class="res-field-hint num">{{ createForm.summary.trim().length }} / 500</span>
          </label>

          <label class="res-field">
            <span class="res-field-label">正文内容</span>
            <textarea
              v-model="createForm.content"
              class="field res-textarea res-content-input"
              name="resource-content"
              rows="7"
              maxlength="20000"
              placeholder="记录背景、结论、操作规范或交付说明。支持段落换行。"
              :disabled="createSaving"
            ></textarea>
            <span class="res-field-hint num">{{ createForm.content.trim().length }} / 20000</span>
          </label>

          <label class="res-field">
            <span class="res-field-label">来源链接或出处</span>
            <input
              v-model="createForm.source"
              class="field res-input res-source-input"
              type="text"
              name="resource-source"
              maxlength="500"
              autocomplete="off"
              placeholder="https://… 或文档/会议出处（可选）"
              :disabled="createSaving"
            />
          </label>

          <p v-if="createError" class="res-form-error" role="alert">
            <Icon name="alert" :size="13" />
            {{ createError }}
          </p>

          <footer class="res-modal-foot">
            <button type="button" class="btn res-cancel-btn" :disabled="createSaving" @click="closeCreate">取消</button>
            <button type="submit" class="btn btn--primary res-submit-btn" :disabled="createSaving">
              <Icon v-if="!createSaving" name="check" :size="14" />
              {{ createSaving ? '正在保存…' : '创建资料' }}
            </button>
          </footer>
        </form>
      </section>
    </div>
  </div>
</template>

<style scoped>
.res-page {
  width: 100%;
  min-width: 0;
}

.res-readonly-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--txt-3);
  background: var(--bg-card);
}

.res-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  flex: 0 0 auto;
}

.res-toolbar-right {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.res-toolbar-note {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}

.res-kind-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.res-kind-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: transparent;
  color: var(--txt-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.res-kind-chip:hover {
  color: var(--txt);
  border-color: var(--line-2);
}

.res-kind-chip.is-active {
  color: var(--txt);
  border-color: var(--line-2);
  background: var(--bg-card-2);
}

.res-kind-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-sunken);
  color: var(--txt-3);
  font-size: 10.5px;
  line-height: 1;
}

.res-kind-chip.is-active .res-kind-count {
  background: var(--bg-card);
  color: var(--txt);
}

.res-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  flex: 0 0 auto;
}

.res-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 300px;
  max-width: 420px;
  min-width: 260px;
  height: 34px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-3);
}

.res-search:focus-within {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 12%, transparent);
}

.res-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--txt);
  font: inherit;
  font-size: 12.5px;
}

.res-search-input::placeholder {
  color: var(--txt-3);
}

.res-clear-btn {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 8px;
  color: var(--txt-3);
}

.res-search-btn {
  flex: 0 0 auto;
  height: 26px;
}

.res-error {
  align-items: center;
  flex: 0 0 auto;
}

.res-error > span {
  flex: 1 1 auto;
}

.res-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 180px;
  color: var(--txt-3);
  font-size: 12.5px;
}

.res-spin {
  animation: res-spin 0.9s linear infinite;
}

@keyframes res-spin {
  to { transform: rotate(360deg); }
}

.res-summary-filter {
  min-width: 0;
  font-size: 11.5px;
  color: var(--txt-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.res-refresh {
  gap: 5px;
  color: var(--txt-2);
}

.res-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 16px;
  padding-bottom: 12px;
  align-content: start;
}

.res-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 230px;
  padding: 18px 18px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-card);
  color: inherit;
  text-decoration: none;
  overflow: hidden;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.res-card::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--brand);
  opacity: 0.55;
}

.res-card--decision::before {
  background: var(--st-dec-fg, var(--brand));
}

.res-card--outcome::before {
  background: var(--st-done-fg, var(--brand));
}

.res-card:hover {
  border-color: var(--line-2);
  background: var(--bg-hover);
  transform: translateY(-1px);
}

.res-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.res-kind-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 11px;
  font-weight: 500;
}

.res-kind-badge--decision {
  background: var(--st-dec-bg, var(--bg-sunken));
  color: var(--st-dec-fg, var(--txt-2));
}

.res-kind-badge--outcome {
  background: var(--st-done-bg, var(--bg-sunken));
  color: var(--st-done-fg, var(--txt-2));
}

.res-card-open {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 11px;
  color: var(--txt-3);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.res-card:hover .res-card-open,
.res-card:focus-visible .res-card-open {
  opacity: 1;
  color: var(--txt-2);
}

.res-card-title {
  margin: 0;
  font-size: 15px;
  font-weight: 550;
  line-height: 1.5;
  color: var(--txt);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}

.res-card-summary {
  margin: 8px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
}

.res-card-summary--empty {
  color: var(--txt-3);
}

.res-card-source {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin-top: 10px;
  font-size: 11px;
  color: var(--txt-3);
}

.res-card-source span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.res-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--hairline);
  font-size: 11px;
  color: var(--txt-3);
}

.res-card-author {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--txt-2);
}

.res-card-author > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.res-card-time {
  flex: 0 0 auto;
}

.res-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 300px;
  padding: 40px 24px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-xl);
  background: var(--bg-card);
  text-align: center;
}

.res-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  margin-bottom: 4px;
  border-radius: 16px;
  background: var(--bg-sunken);
  color: var(--txt-3);
}

.res-empty h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 550;
  color: var(--txt);
}

.res-empty p {
  max-width: 460px;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--txt-2);
}

.res-empty-actions {
  margin-top: 12px;
  display: flex;
  gap: 8px;
}

/* ---------- 弹窗 ---------- */
.res-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 5vh 20px 24px;
  background: var(--overlay, rgba(0, 0, 0, 0.55));
  overflow-y: auto;
}

.res-modal {
  width: 100%;
  max-width: 660px;
  max-height: calc(100vh - 9vh);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line-2);
  border-radius: var(--r-2xl);
  background: var(--bg-card);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.res-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--hairline);
  flex: 0 0 auto;
}

.res-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--txt);
}

.res-modal-sub {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-3);
}

.res-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--txt-3);
  cursor: pointer;
  flex: 0 0 auto;
}

.res-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--txt);
}

.res-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 22px 18px;
  overflow-y: auto;
  min-height: 0;
}

.res-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.res-field-label {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--txt-2);
}

.res-field-label em {
  color: var(--st-block-fg, var(--brand));
  font-style: normal;
}

.res-input,
.res-textarea {
  width: 100%;
  font-size: 13px;
  line-height: 1.6;
  background: var(--bg-sunken);
}

.res-input {
  height: 38px;
  border-radius: var(--r-md);
}

.res-textarea {
  height: auto;
  min-height: 64px;
  padding: 9px 12px;
  border-radius: var(--r-md);
  resize: vertical;
}

.res-content-input {
  min-height: 140px;
}

.res-field-hint {
  align-self: flex-end;
  font-size: 10.5px;
  color: var(--txt-3);
}

.res-kind-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.res-kind-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 10px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-3);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.res-kind-option input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.res-kind-option:hover {
  border-color: var(--line-2);
}

.res-kind-option.is-selected {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--txt);
}

.res-kind-option-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.res-kind-option-body b {
  font-size: 12px;
  font-weight: 550;
  color: var(--txt);
}

.res-kind-option-body small {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--txt-3);
}

.res-form-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  padding: 9px 11px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-sm);
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.55;
}

.res-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
  flex: 0 0 auto;
}

@media (max-width: 720px) {
  .res-kind-options {
    grid-template-columns: 1fr;
  }
  .res-search {
    max-width: none;
  }
  .res-grid {
    grid-template-columns: 1fr;
  }
}
</style>
