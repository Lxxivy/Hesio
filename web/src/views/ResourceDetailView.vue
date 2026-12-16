<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import StatusPill from '@/components/StatusPill.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import { useToast } from '@/composables/useToast'
import * as itemsApi from '@/api/items'
import * as projectsApi from '@/api/projects'
import * as resourcesApi from '@/api/resources'

/**
 * FR-05 资料详情：阅读文档/决策/成果全文，并维护它与事项、其他资料之间的引用关系。
 * 引用关系可带使用上下文；解除引用只删除关系，不删除任何一方的资料或事项。
 */
const route = useRoute()
const router = useRouter()
const { notifySuccess } = useToast()

const KIND_KEYS = ['doc', 'decision', 'outcome']
const KIND_META = {
  doc: { label: '文档', icon: 'file', desc: '规范、说明与会议纪要' },
  decision: { label: '决策记录', icon: 'flag', desc: '结论、取舍与判断依据' },
  outcome: { label: '成果', icon: 'target', desc: '交付物与可复用产出' },
}

const resource = ref(null)
const project = ref(null)
const loading = ref(true)
const loadError = ref('')
let loadSeq = 0

const canEdit = computed(() => Boolean(resource.value?.canEdit))
const archived = computed(() => Boolean(resource.value?.archived))
const projectId = computed(() => resource.value?.projectId || String(route.params.projectId || ''))
const linkedItems = computed(() => resource.value?.linkedItems || [])
const relatedResources = computed(() => resource.value?.relatedResources || [])
const linkTotal = computed(() => linkedItems.value.length + relatedResources.value.length)
const sourceIsUrl = computed(() => /^https?:\/\//i.test(String(resource.value?.source || '').trim()))

function kindMeta(value) {
  return KIND_META[value] || { label: '资料', icon: 'file', desc: '' }
}

function fmtDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function loadProject(pid) {
  if (!pid) return
  try {
    project.value = await projectsApi.getProject(pid)
  } catch {
    project.value = null
  }
}

async function load() {
  const seq = ++loadSeq
  const resourceId = route.params.resourceId
  loading.value = true
  loadError.value = ''
  try {
    const data = await resourcesApi.getResource(resourceId)
    if (seq !== loadSeq) return
    resource.value = data
    if (!project.value || project.value.id !== data.projectId) await loadProject(data.projectId)
  } catch (err) {
    if (seq !== loadSeq) return
    resource.value = null
    loadError.value =
      err?.status === 404
        ? '资料不存在，或你没有访问权限'
        : err?.message || '加载资料详情失败，请稍后重试'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/* ---------- 编辑资料 ---------- */
const editOpen = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editTitleInput = ref(null)
const editForm = reactive({ kind: 'doc', title: '', summary: '', content: '', source: '' })

function openEdit() {
  if (!canEdit.value || !resource.value) return
  editForm.kind = resource.value.kind || 'doc'
  editForm.title = resource.value.title || ''
  editForm.summary = resource.value.summary || ''
  editForm.content = resource.value.content || ''
  editForm.source = resource.value.source || ''
  editError.value = ''
  editOpen.value = true
  nextTick(() => editTitleInput.value?.focus())
}

function closeEdit() {
  if (editSaving.value) return
  editOpen.value = false
  editError.value = ''
}

async function submitEdit() {
  if (editSaving.value || !resource.value) return
  const title = editForm.title.trim()
  if (!title) {
    editError.value = '请填写资料标题'
    nextTick(() => editTitleInput.value?.focus())
    return
  }
  editSaving.value = true
  editError.value = ''
  try {
    const updated = await resourcesApi.updateResource(resource.value.id, {
      kind: editForm.kind,
      title,
      summary: editForm.summary.trim(),
      content: editForm.content.trim(),
      source: editForm.source.trim(),
    })
    editSaving.value = false
    editOpen.value = false
    if (updated?.id) resource.value = updated
    else await load()
    notifySuccess('资料内容已更新')
  } catch (err) {
    editError.value = err?.message || '保存资料失败，请稍后重试'
  } finally {
    editSaving.value = false
  }
}

/* ---------- 删除资料 ---------- */
const deleteOpen = ref(false)
const deleteSaving = ref(false)
const deleteError = ref('')

function openDelete() {
  if (!canEdit.value) return
  deleteError.value = ''
  deleteOpen.value = true
}

function closeDelete() {
  if (deleteSaving.value) return
  deleteOpen.value = false
  deleteError.value = ''
}

async function confirmDelete() {
  if (deleteSaving.value || !resource.value) return
  deleteSaving.value = true
  deleteError.value = ''
  const pid = resource.value.projectId
  const title = resource.value.title
  try {
    await resourcesApi.deleteResource(resource.value.id)
    deleteSaving.value = false
    deleteOpen.value = false
    notifySuccess(`已删除资料「${title}」`)
    await router.push(`/project/${pid}/resources`)
  } catch (err) {
    deleteError.value = err?.message || '删除资料失败，请稍后重试'
  } finally {
    deleteSaving.value = false
  }
}

/* ---------- 添加引用 ---------- */
const linkOpen = ref(false)
const linkSaving = ref(false)
const linkLoadingOptions = ref(false)
const linkError = ref('')
const linkItems = ref([])
const linkResources = ref([])
const linkForm = reactive({ targetType: 'item', targetId: '', context: '' })
const linkTargetSelect = ref(null)

const linkChoices = computed(() => {
  if (linkForm.targetType === 'resource') {
    return linkResources.value.map((r) => ({ id: r.id, label: `${kindMeta(r.kind).label} · ${r.title}` }))
  }
  return linkItems.value.map((item) => ({ id: item.id, label: `${item.code || '事项'} · ${item.title}` }))
})

async function openLink() {
  if (!canEdit.value || !resource.value) return
  linkForm.targetId = ''
  linkForm.context = ''
  linkError.value = ''
  linkItems.value = []
  linkResources.value = []
  linkOpen.value = true
  linkLoadingOptions.value = true
  try {
    const pid = resource.value.projectId
    const [itemResult, resResult] = await Promise.allSettled([
      itemsApi.listItems({ projectId: pid, page: 1, pageSize: 200 }),
      resourcesApi.getResources(pid),
    ])
    if (itemResult.status === 'fulfilled') {
      linkItems.value = itemResult.value?.items || []
    } else {
      linkItems.value = []
    }
    if (resResult.status === 'fulfilled') {
      linkResources.value = (resResult.value?.resources || []).filter((r) => r.id !== resource.value?.id)
    } else {
      linkResources.value = []
    }
    linkForm.targetType = linkItems.value.length ? 'item' : linkResources.value.length ? 'resource' : 'item'
  } finally {
    linkLoadingOptions.value = false
  }
}

function closeLink() {
  if (linkSaving.value) return
  linkOpen.value = false
  linkError.value = ''
}

function onChangeLinkType() {
  linkForm.targetId = ''
  linkError.value = ''
}

async function submitLink() {
  if (linkSaving.value || !resource.value) return
  if (!linkForm.targetId) {
    linkError.value = linkForm.targetType === 'resource' ? '请选择要关联的资料' : '请选择要关联的事项'
    nextTick(() => linkTargetSelect.value?.focus())
    return
  }
  linkSaving.value = true
  linkError.value = ''
  try {
    const payload = {
      targetType: linkForm.targetType,
      targetId: linkForm.targetId,
    }
    if (linkForm.context.trim()) payload.context = linkForm.context.trim()
    await resourcesApi.linkResource(resource.value.id, payload)
    linkSaving.value = false
    linkOpen.value = false
    notifySuccess(linkForm.targetType === 'resource' ? '已关联资料' : '已将资料引用到事项')
    await load()
  } catch (err) {
    linkError.value =
      err?.status === 409
        ? err.message || '该对象已经引用过这份资料，无需重复添加'
        : err?.message || '添加引用失败，请稍后重试'
  } finally {
    linkSaving.value = false
  }
}

/* ---------- 解除引用 ---------- */
const unlinkOpen = ref(false)
const unlinkSaving = ref(false)
const unlinkError = ref('')
const unlinkTarget = ref(null)

function openUnlink(linkId, label, targetKind) {
  unlinkTarget.value = { linkId, label, targetKind }
  unlinkError.value = ''
  unlinkOpen.value = true
}

function closeUnlink() {
  if (unlinkSaving.value) return
  unlinkOpen.value = false
  unlinkError.value = ''
  unlinkTarget.value = null
}

async function confirmUnlink() {
  if (unlinkSaving.value || !unlinkTarget.value) return
  unlinkSaving.value = true
  unlinkError.value = ''
  try {
    const target = unlinkTarget.value
    await resourcesApi.unlinkResource(target.linkId)
    unlinkSaving.value = false
    unlinkOpen.value = false
    unlinkTarget.value = null
    notifySuccess(target.targetKind === 'resource' ? '已解除资料关联' : '已解除事项引用')
    await load()
  } catch (err) {
    unlinkError.value = err?.message || '解除引用失败，请稍后重试'
  } finally {
    unlinkSaving.value = false
  }
}

onMounted(load)
watch(() => route.params.resourceId, (id, old) => {
  if (id && id !== old) load()
})
</script>

<template>
  <div class="page page--scroll rd-page">
    <ArchivedNotice :status="archived ? 'archived' : (project?.status || '')" />
    <div v-if="loading && !resource" class="rd-state" role="status">
      <Icon name="refresh" :size="18" class="rd-spin" />
      正在读取资料…
    </div>

    <div v-else-if="loadError" class="rd-error-state" role="alert">
      <span class="rd-state-icon"><Icon name="alert" :size="22" /></span>
      <h1>无法打开这份资料</h1>
      <p>{{ loadError }}</p>
      <div class="rd-state-actions">
        <button type="button" class="btn" @click="load">重试</button>
        <router-link class="btn btn--ghost" to="/workbench">返回工作台</router-link>
      </div>
    </div>

    <template v-else-if="resource">
      <header class="page-head rd-head">
        <div class="rd-head-main">
          <div class="rd-crumb">
            <router-link :to="`/project/${resource.projectId}/resources`" class="rd-crumb-link">
              {{ project?.name || '项目' }} · 项目资料库
            </router-link>
            <i class="sep"></i>
            <span class="muted">资料详情</span>
          </div>
          <div class="rd-title-row">
            <span class="rd-kind-badge" :class="`rd-kind-badge--${resource.kind}`">
              <Icon :name="kindMeta(resource.kind).icon" :size="12" />
              {{ resource.kindLabel || kindMeta(resource.kind).label }}
            </span>
            <h1 class="rd-title">{{ resource.title }}</h1>
          </div>
          <p class="rd-meta">
            由 {{ resource.createdBy?.name || '未知成员' }} 创建于 {{ fmtDateTime(resource.createdAt) }}
            <template v-if="resource.updatedAt && resource.updatedAt !== resource.createdAt">
              · 最近更新 {{ fmtDateTime(resource.updatedAt) }}
            </template>
          </p>
        </div>

        <div class="page-actions rd-actions">
          <span v-if="!canEdit" class="rd-readonly-tag">
            <Icon name="lock" :size="12" />
            {{ archived ? '归档只读' : '只读观察' }}
          </span>
          <router-link :to="`/project/${resource.projectId}/resources`" class="btn rd-back-btn">
            <Icon name="arrowRight" :size="13" class="rd-back-icon" />
            返回资料库
          </router-link>
          <template v-if="canEdit">
            <button type="button" class="btn rd-edit-btn" @click="openEdit">
              <Icon name="edit" :size="13" />
              编辑
            </button>
            <button type="button" class="btn rd-delete-btn" @click="openDelete">
              <Icon name="archive" :size="13" />
              删除
            </button>
          </template>
        </div>
      </header>

      <div class="rd-layout">
        <main class="rd-main">
          <article class="panel rd-article">
            <header class="panel-head rd-article-head">
              <h2 class="panel-title">资料正文</h2>
              <span class="panel-note num">{{ resource.content ? `${resource.content.length} 字符` : '暂无正文' }}</span>
            </header>
            <div class="rd-article-body">
              <p v-if="resource.summary" class="rd-lead">{{ resource.summary }}</p>
              <div v-if="resource.content" class="rd-content">{{ resource.content }}</div>
              <div v-else class="rd-empty-content">
                <Icon name="file" :size="18" />
                <p>这份资料暂未填写正文，可以先补充摘要，或添加引用关系把相关事项与资料串联起来。</p>
              </div>

              <div v-if="resource.source" class="rd-source">
                <span class="rd-source-cap"><Icon name="link" :size="13" />来源 / 出处</span>
                <a
                  v-if="sourceIsUrl"
                  class="rd-source-link"
                  :href="resource.source"
                  target="_blank"
                  rel="noopener noreferrer"
                >{{ resource.source }}</a>
                <span v-else class="rd-source-text">{{ resource.source }}</span>
              </div>
            </div>
          </article>

          <section class="panel rd-links-panel">
            <header class="panel-head rd-links-head">
              <div class="rd-links-title-group">
                <h2 class="panel-title">引用此资料的事项</h2>
                <span class="rd-count-badge num">{{ linkedItems.length }}</span>
              </div>
              <button
                v-if="canEdit"
                type="button"
                class="btn btn--sm btn--primary rd-add-link-btn"
                @click="openLink"
              >
                <Icon name="plus" :size="13" />
                添加引用
              </button>
            </header>
            <div class="panel-body rd-links-body">
              <div v-if="linkedItems.length" class="rd-link-list">
                <div
                  v-for="l in linkedItems"
                  :key="l.linkId"
                  class="rd-link-item"
                  :data-link-id="l.linkId"
                >
                  <div class="rd-link-row">
                    <router-link :to="`/item/${l.item.id}`" class="rd-item-link">
                      <span class="rd-item-code num">{{ l.item.code || '事项' }}</span>
                      <span class="rd-item-title">{{ l.item.title }}</span>
                    </router-link>
                    <StatusPill :status="l.item.status" />
                    <button
                      v-if="canEdit"
                      type="button"
                      class="btn btn--sm btn--ghost rd-unlink-btn"
                      :disabled="unlinkSaving"
                      @click="openUnlink(l.linkId, l.item.title, 'item')"
                    >
                      解除引用
                    </button>
                  </div>
                  <p v-if="l.context" class="rd-link-context">
                    <Icon name="chat" :size="12" />
                    <span>{{ l.context }}</span>
                  </p>
                  <div class="rd-link-meta">
                    {{ l.linkedBy?.name || '未知成员' }} 添加于 {{ fmtDateTime(l.linkedAt) }}
                    <template v-if="l.item.projectName"> · {{ l.item.projectName }}</template>
                  </div>
                </div>
              </div>

              <div v-else class="rd-inline-empty">
                <span class="rd-inline-empty-icon"><Icon name="link" :size="19" /></span>
                <div>
                  <h3>还没有事项引用这份资料</h3>
                  <p>把资料关联到事项后，负责人可以直接在事项的「资料」页看到依据与说明。</p>
                </div>
                <button v-if="canEdit" type="button" class="btn btn--sm rd-empty-add-link" @click="openLink">
                  <Icon name="plus" :size="13" />
                  添加引用
                </button>
              </div>
            </div>
          </section>

          <section class="panel rd-links-panel rd-related-panel">
            <header class="panel-head rd-links-head">
              <div class="rd-links-title-group">
                <h2 class="panel-title">关联资料</h2>
                <span class="rd-count-badge num">{{ relatedResources.length }}</span>
              </div>
              <span class="panel-note">资料之间的补充、前后任与上下游参考</span>
            </header>
            <div class="panel-body rd-links-body">
              <div v-if="relatedResources.length" class="rd-link-list">
                <div
                  v-for="l in relatedResources"
                  :key="l.linkId"
                  class="rd-link-item rd-related-item"
                  :data-link-id="l.linkId"
                >
                  <div class="rd-link-row">
                    <router-link :to="`/resources/${l.resource.id}`" class="rd-resource-link">
                      <span class="rd-kind-badge rd-kind-badge--sm" :class="`rd-kind-badge--${l.resource.kind}`">
                        <Icon :name="kindMeta(l.resource.kind).icon" :size="11" />
                        {{ l.resource.kindLabel || kindMeta(l.resource.kind).label }}
                      </span>
                      <span class="rd-resource-title">{{ l.resource.title }}</span>
                    </router-link>
                    <button
                      v-if="canEdit"
                      type="button"
                      class="btn btn--sm btn--ghost rd-unlink-btn"
                      :disabled="unlinkSaving"
                      @click="openUnlink(l.linkId, l.resource.title, 'resource')"
                    >
                      解除引用
                    </button>
                  </div>
                  <p v-if="l.resource.summary" class="rd-resource-summary">{{ l.resource.summary }}</p>
                  <p v-if="l.context" class="rd-link-context">
                    <Icon name="chat" :size="12" />
                    <span>{{ l.context }}</span>
                  </p>
                  <div class="rd-link-meta">
                    {{ l.linkedBy?.name || '未知成员' }} 关联于 {{ fmtDateTime(l.linkedAt) }}
                  </div>
                </div>
              </div>
              <div v-else class="rd-inline-empty">
                <span class="rd-inline-empty-icon"><Icon name="layers" :size="19" /></span>
                <div>
                  <h3>还没有关联其他资料</h3>
                  <p>补充规范、背景决策或后续成果时，可以把它们相互关联，便于连续阅读。</p>
                </div>
                <button v-if="canEdit" type="button" class="btn btn--sm rd-related-add-btn" @click="openLink">
                  <Icon name="plus" :size="13" />
                  关联资料
                </button>
              </div>
            </div>
          </section>
        </main>

        <aside class="rd-side">
          <section class="panel rd-info">
            <header class="panel-head">
              <h2 class="panel-title">资料信息</h2>
            </header>
            <div class="panel-body">
              <div class="kv">
                <span class="kv-k">类型</span>
                <span class="kv-v">{{ resource.kindLabel || kindMeta(resource.kind).label }}</span>
              </div>
              <div class="kv">
                <span class="kv-k">所属项目</span>
                <span class="kv-v">
                  <router-link :to="`/project/${resource.projectId}/resources`" class="rd-v-link">
                    {{ project?.name || resource.projectId }}
                  </router-link>
                </span>
              </div>
              <div class="kv">
                <span class="kv-k">创建者</span>
                <span class="kv-v rd-v-person">
                  <PersonAvatar :name="resource.createdBy?.name || '未知成员'" :size="20" />
                  {{ resource.createdBy?.name || '未知成员' }}
                </span>
              </div>
              <div class="kv">
                <span class="kv-k">创建时间</span>
                <span class="kv-v num">{{ fmtDateTime(resource.createdAt) }}</span>
              </div>
              <div class="kv">
                <span class="kv-k">最近更新</span>
                <span class="kv-v num">{{ fmtDateTime(resource.updatedAt) }}</span>
              </div>
              <div class="kv">
                <span class="kv-k">引用关系</span>
                <span class="kv-v num">{{ linkedItems.length }} 个事项 · {{ relatedResources.length }} 份资料</span>
              </div>
            </div>
          </section>

          <div class="note note--info rd-tip">
            <Icon name="sparkle" :size="14" />
            <div>
              <b>引用不是复制</b>
              <p>资料只维护一份正文；事项与资料通过引用关联。更新资料后，所有引用处看到的都是最新内容。</p>
            </div>
          </div>

          <button type="button" class="btn rd-side-back" @click="router.push(`/project/${resource.projectId}/resources`)">
            <Icon name="arrowRight" :size="13" class="rd-back-icon" />
            返回项目资料库
          </button>
        </aside>
      </div>

      <!-- 编辑资料 -->
      <div v-if="editOpen" class="modal-mask rd-modal-mask" @click.self="closeEdit">
        <section class="modal rd-modal" role="dialog" aria-modal="true" aria-label="编辑资料">
          <header class="rd-modal-head">
            <div>
              <h2 class="rd-modal-title">编辑资料</h2>
              <p class="rd-modal-sub">保存后所有引用此资料的事项都会看到更新后的正文。</p>
            </div>
            <button type="button" class="rd-icon-btn rd-modal-x" aria-label="关闭编辑资料" :disabled="editSaving" @click="closeEdit">
              <Icon name="x" :size="15" />
            </button>
          </header>
          <form class="rd-form rd-edit-form" novalidate @submit.prevent="submitEdit">
            <fieldset class="rd-field">
              <legend class="rd-field-label">资料类型 <em>*</em></legend>
              <div class="rd-kind-options">
                <label
                  v-for="key in KIND_KEYS"
                  :key="key"
                  class="rd-kind-option"
                  :class="{ 'is-selected': editForm.kind === key }"
                >
                  <input v-model="editForm.kind" type="radio" name="rd-resource-kind" :value="key" :disabled="editSaving" />
                  <Icon :name="kindMeta(key).icon" :size="15" />
                  <span>
                    <b>{{ kindMeta(key).label }}</b>
                    <small>{{ kindMeta(key).desc }}</small>
                  </span>
                </label>
              </div>
            </fieldset>
            <label class="rd-field">
              <span class="rd-field-label">标题 <em>*</em></span>
              <input
                ref="editTitleInput"
                v-model="editForm.title"
                class="field rd-input rd-edit-title-input"
                type="text"
                name="rd-resource-title"
                maxlength="200"
                autocomplete="off"
                :disabled="editSaving"
              />
              <span class="rd-field-hint num">{{ editForm.title.trim().length }} / 200</span>
            </label>
            <label class="rd-field">
              <span class="rd-field-label">摘要</span>
              <textarea
                v-model="editForm.summary"
                class="field rd-textarea rd-edit-summary-input"
                name="rd-resource-summary"
                rows="2"
                maxlength="500"
                :disabled="editSaving"
              ></textarea>
            </label>
            <label class="rd-field">
              <span class="rd-field-label">正文内容</span>
              <textarea
                v-model="editForm.content"
                class="field rd-textarea rd-edit-content-input"
                name="rd-resource-content"
                rows="8"
                maxlength="20000"
                :disabled="editSaving"
              ></textarea>
            </label>
            <label class="rd-field">
              <span class="rd-field-label">来源链接或出处</span>
              <input
                v-model="editForm.source"
                class="field rd-input rd-edit-source-input"
                type="text"
                name="rd-resource-source"
                maxlength="500"
                autocomplete="off"
                placeholder="https://… 或文档/会议出处（可选）"
                :disabled="editSaving"
              />
            </label>
            <p v-if="editError" class="rd-form-error" role="alert">
              <Icon name="alert" :size="13" />
              {{ editError }}
            </p>
            <footer class="rd-modal-foot">
              <button type="button" class="btn rd-edit-cancel" :disabled="editSaving" @click="closeEdit">取消</button>
              <button type="submit" class="btn btn--primary rd-edit-save" :disabled="editSaving">
                {{ editSaving ? '正在保存…' : '保存修改' }}
              </button>
            </footer>
          </form>
        </section>
      </div>

      <!-- 删除确认 -->
      <div v-if="deleteOpen" class="modal-mask rd-modal-mask" @click.self="closeDelete">
        <section class="modal rd-modal rd-confirm-modal" role="dialog" aria-modal="true" aria-label="删除资料">
          <header class="rd-modal-head">
            <div>
              <h2 class="rd-modal-title">删除这份资料？</h2>
              <p class="rd-modal-sub">删除后无法恢复，请确认是否仍需保留这份项目知识。</p>
            </div>
            <button type="button" class="rd-icon-btn" aria-label="关闭删除确认" :disabled="deleteSaving" @click="closeDelete">
              <Icon name="x" :size="15" />
            </button>
          </header>
          <div class="rd-confirm-body">
            <p class="rd-confirm-lead">即将删除「<b>{{ resource.title }}</b>」。</p>
            <p v-if="linkTotal" class="rd-confirm-warn">
              <Icon name="alert" :size="14" />
              它当前被 {{ linkedItems.length }} 个事项、{{ relatedResources.length }} 份资料引用；删除后这些引用关系会一并解除，事项和其他资料本身不受影响。
            </p>
            <p v-if="deleteError" class="rd-form-error" role="alert">{{ deleteError }}</p>
            <footer class="rd-modal-foot">
              <button type="button" class="btn rd-delete-cancel" :disabled="deleteSaving" @click="closeDelete">保留资料</button>
              <button type="button" class="btn btn--primary rd-delete-confirm" :disabled="deleteSaving" @click="confirmDelete">
                {{ deleteSaving ? '正在删除…' : '确认删除' }}
              </button>
            </footer>
          </div>
        </section>
      </div>

      <!-- 添加引用 -->
      <div v-if="linkOpen" class="modal-mask rd-modal-mask" @click.self="closeLink">
        <section class="modal rd-modal" role="dialog" aria-modal="true" aria-label="添加资料引用">
          <header class="rd-modal-head">
            <div>
              <h2 class="rd-modal-title">添加引用</h2>
              <p class="rd-modal-sub">选择同一项目中的事项或其他资料，并说明这份资料在该上下文中的用途。</p>
            </div>
            <button type="button" class="rd-icon-btn rd-modal-x" aria-label="关闭添加引用" :disabled="linkSaving" @click="closeLink">
              <Icon name="x" :size="15" />
            </button>
          </header>
          <form class="rd-form rd-link-form" novalidate @submit.prevent="submitLink">
            <fieldset class="rd-field">
              <legend class="rd-field-label">引用到</legend>
              <div class="rd-link-type-row">
                <label class="rd-link-type-option" :class="{ 'is-selected': linkForm.targetType === 'item' }">
                  <input
                    v-model="linkForm.targetType"
                    type="radio"
                    name="rd-link-target-type"
                    value="item"
                    :disabled="linkSaving"
                    @change="onChangeLinkType"
                  />
                  <Icon name="board" :size="14" />
                  事项
                  <span class="num">{{ linkItems.length }}</span>
                </label>
                <label class="rd-link-type-option" :class="{ 'is-selected': linkForm.targetType === 'resource' }">
                  <input
                    v-model="linkForm.targetType"
                    type="radio"
                    name="rd-link-target-type"
                    value="resource"
                    :disabled="linkSaving"
                    @change="onChangeLinkType"
                  />
                  <Icon name="layers" :size="14" />
                  其他资料
                  <span class="num">{{ linkResources.length }}</span>
                </label>
              </div>
            </fieldset>

            <label class="rd-field">
              <span class="rd-field-label">{{ linkForm.targetType === 'resource' ? '选择资料' : '选择事项' }} <em>*</em></span>
              <select
                ref="linkTargetSelect"
                v-model="linkForm.targetId"
                class="field rd-select rd-link-target"
                name="rd-link-target"
                :disabled="linkSaving || linkLoadingOptions"
              >
                <option value="">
                  {{ linkLoadingOptions ? '正在加载可引用对象…' : linkChoices.length ? '请选择…' : '暂无可引用对象' }}
                </option>
                <option v-for="choice in linkChoices" :key="choice.id" :value="choice.id">{{ choice.label }}</option>
              </select>
              <span v-if="linkForm.targetType === 'resource'" class="rd-field-hint rd-field-hint--left">关联是双向的：对方资料详情页也会展示这份资料。</span>
            </label>

            <label class="rd-field">
              <span class="rd-field-label">使用上下文</span>
              <textarea
                v-model="linkForm.context"
                class="field rd-textarea rd-link-context-input"
                name="rd-link-context"
                rows="3"
                maxlength="500"
                placeholder="例如：接口错误码约定见第 3 节；本事项验收依据（可选）"
                :disabled="linkSaving"
              ></textarea>
              <span class="rd-field-hint num">{{ linkForm.context.trim().length }} / 500</span>
            </label>

            <p v-if="linkError" class="rd-form-error rd-link-error" role="alert">
              <Icon name="alert" :size="13" />
              {{ linkError }}
            </p>
            <footer class="rd-modal-foot">
              <button type="button" class="btn rd-link-cancel" :disabled="linkSaving" @click="closeLink">取消</button>
              <button type="submit" class="btn btn--primary rd-link-submit" :disabled="linkSaving || linkLoadingOptions">
                {{ linkSaving ? '正在添加…' : '添加引用' }}
              </button>
            </footer>
          </form>
        </section>
      </div>

      <!-- 解除引用确认 -->
      <div v-if="unlinkOpen" class="modal-mask rd-modal-mask" @click.self="closeUnlink">
        <section class="modal rd-modal rd-confirm-modal" role="dialog" aria-modal="true" aria-label="解除引用">
          <header class="rd-modal-head">
            <div>
              <h2 class="rd-modal-title">解除这条引用？</h2>
              <p class="rd-modal-sub">只会移除资料与对象之间的关联，资料正文和{{ unlinkTarget?.targetKind === 'resource' ? '对方资料' : '事项' }}都会保留。</p>
            </div>
            <button type="button" class="rd-icon-btn" aria-label="关闭解除引用确认" :disabled="unlinkSaving" @click="closeUnlink">
              <Icon name="x" :size="15" />
            </button>
          </header>
          <div class="rd-confirm-body">
            <p class="rd-confirm-lead">解除与「<b>{{ unlinkTarget?.label }}</b>」的引用关系。</p>
            <p v-if="unlinkError" class="rd-form-error" role="alert">{{ unlinkError }}</p>
            <footer class="rd-modal-foot">
              <button type="button" class="btn rd-unlink-cancel" :disabled="unlinkSaving" @click="closeUnlink">取消</button>
              <button type="button" class="btn btn--primary rd-unlink-confirm" :disabled="unlinkSaving" @click="confirmUnlink">
                {{ unlinkSaving ? '正在解除…' : '确认解除' }}
              </button>
            </footer>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.rd-page {
  max-width: 1240px;
  width: 100%;
  margin: 0 auto;
}

.rd-state,
.rd-error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 320px;
  color: var(--txt-3);
  font-size: 12.5px;
  text-align: center;
}

.rd-error-state h1 {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 550;
  color: var(--txt);
}

.rd-error-state p {
  max-width: 440px;
  margin: 0;
  line-height: 1.7;
  color: var(--txt-2);
}

.rd-state-icon,
.rd-inline-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: var(--bg-sunken);
  color: var(--txt-3);
  flex: 0 0 auto;
}

.rd-state-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.rd-spin {
  animation: rd-spin 0.9s linear infinite;
}

@keyframes rd-spin {
  to { transform: rotate(360deg); }
}

.rd-head {
  align-items: flex-start;
  gap: 20px;
  flex-wrap: wrap;
}

.rd-head-main {
  min-width: 0;
  flex: 1 1 360px;
}

.rd-crumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
  font-size: 11.5px;
  color: var(--txt-3);
}

.rd-crumb-link {
  color: var(--txt-2);
  text-decoration: none;
}

.rd-crumb-link:hover {
  color: var(--txt);
}

.rd-title-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}

.rd-title {
  margin: 0;
  font-size: 24px;
  font-weight: 550;
  line-height: 1.35;
  letter-spacing: -0.01em;
  color: var(--txt);
  overflow-wrap: anywhere;
}

.rd-meta {
  margin: 9px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}

.rd-kind-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  height: 24px;
  margin-top: 5px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.rd-kind-badge--decision {
  background: var(--st-dec-bg, var(--bg-sunken));
  color: var(--st-dec-fg, var(--txt-2));
}

.rd-kind-badge--outcome {
  background: var(--st-done-bg, var(--bg-sunken));
  color: var(--st-done-fg, var(--txt-2));
}

.rd-kind-badge--sm {
  height: 21px;
  margin-top: 0;
  padding: 0 7px;
  font-size: 10.5px;
}

.rd-actions {
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 6px;
}

.rd-readonly-tag {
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

.rd-back-icon {
  transform: rotate(180deg);
}

.rd-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 280px;
  gap: 18px;
  align-items: start;
  padding-bottom: 16px;
}

.rd-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.rd-article {
  overflow: hidden;
}

.rd-article-body {
  padding: 22px 24px 24px;
  border-top: 1px solid var(--line);
}

.rd-lead {
  margin: 0;
  padding: 0 0 16px 14px;
  border-left: 2px solid var(--brand);
  font-size: 14px;
  line-height: 1.8;
  color: var(--txt);
  font-weight: 450;
  overflow-wrap: anywhere;
}

.rd-content {
  margin-top: 18px;
  font-size: 13.5px;
  line-height: 1.95;
  color: var(--txt-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.rd-lead + .rd-content {
  margin-top: 4px;
}

.rd-empty-content {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 18px;
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-3);
}

.rd-empty-content p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.75;
}

.rd-source {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--hairline);
  font-size: 12px;
}

.rd-source-cap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--txt-3);
  flex: 0 0 auto;
}

.rd-source-link {
  color: var(--brand);
  text-decoration: none;
  overflow-wrap: anywhere;
}

.rd-source-link:hover {
  text-decoration: underline;
}

.rd-source-text {
  color: var(--txt-2);
  overflow-wrap: anywhere;
}

.rd-links-panel {
  overflow: hidden;
}

.rd-links-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rd-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 19px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--bg-sunken);
  color: var(--txt-3);
  font-size: 10.5px;
  line-height: 1;
}

.rd-links-body {
  padding: 0;
  border-top: 1px solid var(--line);
}

.rd-link-item {
  padding: 14px 20px 12px;
  border-bottom: 1px solid var(--line);
}

.rd-link-item:last-child {
  border-bottom: 0;
}

.rd-link-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.rd-item-link,
.rd-resource-link {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1 1 auto;
  color: var(--txt);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
}

.rd-item-link:hover .rd-item-title,
.rd-resource-link:hover .rd-resource-title {
  color: var(--brand);
}

.rd-item-code {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: var(--r-xs, 4px);
  background: var(--bg-sunken);
  color: var(--txt-3);
  font-size: 10.5px;
  font-weight: 500;
}

.rd-item-title,
.rd-resource-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rd-unlink-btn {
  flex: 0 0 auto;
  color: var(--txt-3);
  font-size: 11.5px;
}

.rd-unlink-btn:hover {
  color: var(--warn-fg, var(--txt));
}

.rd-link-context {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 8px 0 0;
  padding: 7px 10px;
  border-radius: var(--r-sm);
  background: var(--bg-sunken);
  color: var(--txt-2);
  font-size: 12px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.rd-link-context svg {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--txt-3);
}

.rd-link-meta {
  margin-top: 7px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.rd-resource-summary {
  margin: 7px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-2);
  overflow-wrap: anywhere;
}

.rd-inline-empty {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 22px 20px;
}

.rd-inline-empty > div {
  min-width: 0;
  flex: 1 1 auto;
}

.rd-inline-empty h3 {
  margin: 0;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--txt-2);
}

.rd-inline-empty p {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-3);
}

.rd-inline-empty > .btn {
  flex: 0 0 auto;
}

.rd-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.rd-info .panel-body {
  padding-top: 10px;
  padding-bottom: 12px;
}

.rd-v-link {
  color: var(--txt-2);
  text-decoration: none;
}

.rd-v-link:hover {
  color: var(--txt);
}

.rd-v-person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.rd-v-person :deep(.avatar),
.rd-v-person :deep(.person-avatar) {
  flex: 0 0 auto;
}

.rd-tip {
  align-items: flex-start;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.7;
}

.rd-tip > div {
  min-width: 0;
}

.rd-tip b {
  display: block;
  margin-bottom: 2px;
  font-weight: 550;
  color: var(--txt-2);
}

.rd-tip p {
  margin: 0;
  color: var(--txt-3);
}

.rd-side-back {
  width: 100%;
  height: 34px;
  justify-content: center;
  gap: 5px;
  font-size: 12px;
  color: var(--txt-2);
}

/* ---------- 弹窗 ---------- */
.rd-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 6vh 20px 24px;
  background: var(--overlay, rgba(0, 0, 0, 0.55));
  overflow-y: auto;
}

.rd-modal {
  width: 100%;
  max-width: 620px;
  max-height: calc(100vh - 10vh);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line-2);
  border-radius: var(--r-2xl);
  background: var(--bg-card);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.rd-confirm-modal {
  max-width: 500px;
}

.rd-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--hairline);
  flex: 0 0 auto;
}

.rd-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--txt);
}

.rd-modal-sub {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-3);
}

.rd-icon-btn {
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

.rd-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--txt);
}

.rd-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 22px 18px;
  overflow-y: auto;
  min-height: 0;
}

.rd-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.rd-field-label {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--txt-2);
}

.rd-field-label em {
  color: var(--st-block-fg, var(--brand));
  font-style: normal;
}

.rd-input,
.rd-textarea,
.rd-select {
  width: 100%;
  font-size: 13px;
  line-height: 1.6;
  background: var(--bg-sunken);
  border-color: var(--line);
}

.rd-input {
  height: 38px;
  border-radius: var(--r-md);
}

.rd-textarea {
  height: auto;
  min-height: 64px;
  padding: 9px 12px;
  border-radius: var(--r-md);
  resize: vertical;
}

.rd-select {
  height: 38px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  color: var(--txt);
}

.rd-field-hint {
  align-self: flex-end;
  font-size: 10.5px;
  color: var(--txt-3);
}

.rd-field-hint--left {
  align-self: flex-start;
  line-height: 1.55;
}

.rd-kind-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.rd-kind-option {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-3);
  cursor: pointer;
}

.rd-kind-option input,
.rd-link-type-option input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.rd-kind-option > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rd-kind-option b {
  font-size: 12px;
  font-weight: 550;
  color: var(--txt);
}

.rd-kind-option small {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--txt-3);
}

.rd-kind-option.is-selected {
  border-color: var(--brand);
  background: var(--brand-soft);
}

.rd-link-type-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.rd-link-type-option {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
  color: var(--txt-2);
  font-size: 12px;
  cursor: pointer;
}

.rd-link-type-option .num {
  margin-left: 2px;
  font-size: 10.5px;
  color: var(--txt-3);
}

.rd-link-type-option.is-selected {
  border-color: var(--brand);
  background: var(--brand-soft);
  color: var(--txt);
}

.rd-form-error {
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

.rd-form-error svg {
  flex: 0 0 auto;
  margin-top: 1px;
}

.rd-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
  flex: 0 0 auto;
}

.rd-confirm-body {
  padding: 16px 22px 18px;
}

.rd-confirm-lead {
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--txt-2);
  overflow-wrap: anywhere;
}

.rd-confirm-lead b {
  color: var(--txt);
  font-weight: 550;
}

.rd-confirm-warn {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 12px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md);
  background: var(--warn-bg);
  color: var(--warn-fg);
  font-size: 12px;
  line-height: 1.7;
}

.rd-confirm-warn svg {
  flex: 0 0 auto;
  margin-top: 2px;
}

.rd-confirm-body .rd-modal-foot {
  margin-top: 16px;
}

@media (max-width: 940px) {
  .rd-layout {
    grid-template-columns: 1fr;
  }
  .rd-side {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    align-items: start;
  }
  .rd-side-back {
    grid-column: 1 / -1;
  }
}

@media (max-width: 720px) {
  .rd-page {
    padding: 20px 16px 28px;
  }
  .rd-title {
    font-size: 20px;
  }
  .rd-actions {
    justify-content: flex-start;
  }
  .rd-article-body {
    padding: 18px 16px 20px;
  }
  .rd-side {
    display: flex;
  }
  .rd-kind-options {
    grid-template-columns: 1fr;
  }
  .rd-inline-empty {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .rd-link-row {
    flex-wrap: wrap;
  }
}
</style>
