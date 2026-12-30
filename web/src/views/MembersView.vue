<script setup>
/**
 * 项目成员管理（FR-01）：邀请成员、角色配置与访问权限撤销。
 *
 * 入口：侧栏「项目成员」→ /members?project=<id>
 * 能力：
 *   - 查看项目全部成员（人类成员 + AI 协作成员）：头像、姓名、用户名、邮箱、职位、角色、加入日期；
 *   - 项目负责人（owner）：按姓名 / 用户名 / 邮箱搜索已注册的人类账号并邀请为「成员」或「只读」；
 *     在成员与只读之间调整角色；向其他人类成员转让负责人；移除成员（撤销项目访问权限）；
 *   - 成员 / 只读角色可查看名单与角色说明，但没有任何写操作入口；
 *   - AI 协作成员在本页只读展示，能力、工具与委派统一在「AI 协作」页管理。
 * 所有写操作均调用真实后端接口（POST/PATCH/DELETE /api/projects/:projectId/members），由后端校验权限并写审计。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '@/components/Icon.vue'
import PersonAvatar from '@/components/PersonAvatar.vue'
import ArchivedNotice from '@/components/ArchivedNotice.vue'
import {
  listProjects,
  getProject,
  searchMemberCandidates,
  addProjectMember,
  updateProjectMemberRole,
  removeProjectMember,
} from '@/api/projects'
import { useAuth } from '@/composables/useAuth'
import { notifyError, notifySuccess } from '@/composables/useToast'
import { useProjectContext } from '@/composables/useProjectContext'

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const me = computed(() => auth.user.value)
const { selectProject } = useProjectContext()

const ROLE_ORDER = ['owner', 'member', 'viewer']
const ROLE_META = {
  owner: {
    label: '负责人',
    summary: '统筹项目并管理成员',
    desc: '可管理成员与角色、归档项目、查看项目审计日志、导出数据与完整备份、配置 AI 与审批计划变更。',
    pill: 'pill--review',
  },
  member: {
    label: '成员',
    summary: '参与日常协作与推进',
    desc: '可创建、编辑、推进和验收事项，参与讨论、计划变更、贡献确认，并委派 AI 协作成员。',
    pill: 'pill--doing',
  },
  viewer: {
    label: '只读',
    summary: '仅浏览项目内容',
    desc: '可查看项目各视图、事项、讨论与成员名单，可导出不含审计日志的 JSON / CSV；不能写入或导出完整备份。',
    pill: 'pill--draft',
  },
}
const INVITE_ROLES = ['member', 'viewer']

const loading = ref(true)
const pageError = ref('')
const projects = ref([])
const projectId = ref('')
const project = ref(null)
const detailLoading = ref(false)
const detailError = ref('')

const members = computed(() => (Array.isArray(project.value?.members) ? project.value.members : []))
const isOwner = computed(() => project.value?.role === 'owner' && project.value?.status !== 'archived')
const myRole = computed(() => project.value?.role || '')
const humanMembers = computed(() => members.value.filter((m) => m?.user && m.user.type !== 'agent'))
const agentMembers = computed(() => members.value.filter((m) => m?.user && m.user.type === 'agent'))
const roleCounts = computed(() => {
  const c = { owner: 0, member: 0, viewer: 0 }
  for (const m of humanMembers.value) if (c[m.role] != null) c[m.role] += 1
  return c
})
const stats = computed(() => [
  { key: 'total', k: '项目成员', v: members.value.length, sub: `含 AI 协作成员 ${agentMembers.value.length} 位` },
  {
    key: 'human',
    k: '人类成员',
    v: humanMembers.value.length,
    sub: `负责人 ${roleCounts.value.owner} · 成员 ${roleCounts.value.member} · 只读 ${roleCounts.value.viewer}`,
  },
  { key: 'viewer', k: '只读成员', v: roleCounts.value.viewer, sub: '仅可浏览与只读导出，不能写入' },
  { key: 'agent', k: 'AI 协作成员', v: agentMembers.value.length, sub: '能力、工具与委派在「AI 协作」页管理' },
])

function roleMeta(role) {
  return ROLE_META[role] || { label: role || '未知', desc: '', summary: '', pill: 'pill--draft' }
}
function isAgent(member) {
  return member?.user?.type === 'agent'
}
function isSelf(member) {
  return Boolean(member?.user?.id && me.value?.id && member.user.id === me.value.id)
}
function pad2(n) {
  return String(n).padStart(2, '0')
}
function fmtDate(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// ---------------- 数据加载 ----------------
function syncQuery() {
  const query = { ...route.query }
  if (projectId.value) query.project = projectId.value
  else delete query.project
  router.replace({ query }).catch(() => {})
}

async function loadProjectData() {
  const pid = projectId.value
  if (!pid) return
  detailLoading.value = true
  detailError.value = ''
  try {
    const proj = await getProject(pid, { silent: true })
    if (pid !== projectId.value) return
    project.value = proj || null
  } catch (e) {
    if (pid !== projectId.value) return
    detailError.value = e?.message || '加载项目成员失败'
  } finally {
    if (pid === projectId.value) detailLoading.value = false
  }
}

function resetForProject() {
  project.value = null
  detailError.value = ''
  confirm.value = null
  busyAction.value = ''
  resetInvite()
  inviteOpen.value = false
}

watch(projectId, (id, old) => {
  if (!id || id === old) return
  selectProject(id)
  resetForProject()
  syncQuery()
  loadProjectData()
})

watch(
  () => route.query.project,
  (q) => {
    if (typeof q !== 'string' || !q) return
    const match = projects.value.find((p) => p.id === q || p.key === q)
    if (match && match.id !== projectId.value) projectId.value = match.id
  },
)

// ---------------- 邀请成员弹窗 ----------------
const inviteOpen = ref(false)
const inviteRole = ref('member')
const candidateQuery = ref('')
const candidates = ref([])
const candidateLoading = ref(false)
const candidateError = ref('')
const candidateSearched = ref(false)
const selectedCandidate = ref(null)
const inviteSubmitting = ref(false)
const inviteError = ref('')
const searchInput = ref(null)
let searchTimer = null
let searchSeq = 0

function clearSearchTimer() {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
}

function resetInvite() {
  clearSearchTimer()
  searchSeq += 1
  inviteRole.value = 'member'
  candidateQuery.value = ''
  candidates.value = []
  candidateLoading.value = false
  candidateError.value = ''
  candidateSearched.value = false
  selectedCandidate.value = null
  inviteSubmitting.value = false
  inviteError.value = ''
}

function openInvite() {
  if (!isOwner.value) return
  resetInvite()
  inviteOpen.value = true
  nextTick(() => searchInput.value?.focus())
}
function closeInvite() {
  if (inviteSubmitting.value) return
  inviteOpen.value = false
  resetInvite()
}
function pickCandidate(user) {
  if (inviteSubmitting.value || !user) return
  selectedCandidate.value = user
  inviteError.value = ''
}

async function executeSearch(keyword, seq, pid) {
  try {
    const res = await searchMemberCandidates(pid, keyword, 8)
    if (seq !== searchSeq) return
    candidates.value = Array.isArray(res?.items) ? res.items : []
    candidateSearched.value = true
  } catch (e) {
    if (seq !== searchSeq) return
    candidateError.value = e?.message || '搜索账号失败，请稍后重试'
  } finally {
    if (seq === searchSeq) candidateLoading.value = false
  }
}

function validateKeyword() {
  const q = String(candidateQuery.value || '').trim()
  if (!q) {
    candidateError.value = ''
    candidateLoading.value = false
    return ''
  }
  if (q.length > 60) {
    candidateError.value = '关键词不能超过 60 个字符'
    candidateLoading.value = false
    return ''
  }
  return q
}

watch(candidateQuery, () => {
  if (!inviteOpen.value) return
  selectedCandidate.value = null
  inviteError.value = ''
  clearSearchTimer()
  const seq = ++searchSeq
  candidates.value = []
  candidateSearched.value = false
  candidateError.value = ''
  const q = validateKeyword()
  if (!q) return
  candidateLoading.value = true
  const pid = projectId.value
  searchTimer = setTimeout(() => {
    searchTimer = null
    executeSearch(q, seq, pid)
  }, 280)
})

function runSearchNow() {
  if (!inviteOpen.value) return
  clearSearchTimer()
  selectedCandidate.value = null
  inviteError.value = ''
  candidates.value = []
  candidateSearched.value = false
  candidateError.value = ''
  const seq = ++searchSeq
  const q = validateKeyword()
  if (!q) return
  candidateLoading.value = true
  executeSearch(q, seq, projectId.value)
}

async function submitInvite() {
  if (inviteSubmitting.value || !isOwner.value) return
  const user = selectedCandidate.value
  if (!user?.id) {
    inviteError.value = '请先搜索并选择一个要邀请的账号'
    return
  }
  if (!INVITE_ROLES.includes(inviteRole.value)) {
    inviteError.value = '请选择要授予的角色'
    return
  }
  inviteSubmitting.value = true
  inviteError.value = ''
  const pid = projectId.value
  try {
    await addProjectMember(pid, { userId: user.id, role: inviteRole.value })
    const label = roleMeta(inviteRole.value).label
    inviteOpen.value = false
    resetInvite()
    notifySuccess(`已邀请「${user.name}」加入项目，角色为${label}`)
    await loadProjectData()
  } catch (e) {
    inviteError.value = e?.message || '邀请失败，请稍后重试'
    if (e?.code === 'conflict' || e?.code === 'not_found') await loadProjectData()
  } finally {
    inviteSubmitting.value = false
  }
}

// ---------------- 角色调整 / 转让 / 移除 ----------------
const busyAction = ref('')
const confirm = ref(null)
const confirmBusy = ref(false)
const confirmError = ref('')

function isBusy(member) {
  return Boolean(busyAction.value) && busyAction.value === `member:${member?.user?.id}`
}

async function changeRole(member, nextRole) {
  if (!isOwner.value || busyAction.value || isAgent(member)) return
  if (member.role === nextRole) return
  if (nextRole === 'owner') {
    askTransfer(member)
    return
  }
  if (!['member', 'viewer'].includes(nextRole)) return
  const uid = member.user.id
  busyAction.value = `member:${uid}`
  try {
    await updateProjectMemberRole(projectId.value, uid, nextRole)
    notifySuccess(`已将「${member.user.name}」调整为${roleMeta(nextRole).label}`)
    await loadProjectData()
  } catch (e) {
    notifyError(e?.message || '调整角色失败，请稍后重试')
    if (e?.code === 'conflict' || e?.code === 'not_found' || e?.code === 'forbidden') await loadProjectData()
  } finally {
    busyAction.value = ''
  }
}

function askTransfer(member) {
  if (!isOwner.value || !member || isAgent(member) || member.role === 'owner') return
  confirmError.value = ''
  confirmBusy.value = false
  confirm.value = { type: 'transfer', member }
}

function askRemove(member) {
  if (!isOwner.value || !member || isAgent(member) || member.role === 'owner') return
  confirmError.value = ''
  confirmBusy.value = false
  confirm.value = { type: 'remove', member }
}

function closeConfirm() {
  if (confirmBusy.value) return
  confirm.value = null
  confirmError.value = ''
}

const confirmTitle = computed(() => {
  if (!confirm.value) return ''
  return confirm.value.type === 'transfer' ? '转让项目负责人' : '移除项目成员'
})
const confirmButton = computed(() => {
  if (!confirm.value) return ''
  return confirm.value.type === 'transfer' ? '确认转让负责人' : '确认移除成员'
})

async function confirmAction() {
  const ctx = confirm.value
  if (!ctx || confirmBusy.value) return
  const member = ctx.member
  const pid = projectId.value
  confirmBusy.value = true
  confirmError.value = ''
  try {
    if (ctx.type === 'transfer') {
      await updateProjectMemberRole(pid, member.user.id, 'owner')
      confirm.value = null
      notifySuccess(`已将项目负责人转让给「${member.user.name}」，你现在的角色是成员`)
    } else {
      await removeProjectMember(pid, member.user.id)
      confirm.value = null
      notifySuccess(`已移除成员「${member.user.name}」，其项目访问权限已撤销`)
    }
    await loadProjectData()
  } catch (e) {
    confirmError.value = e?.message || '操作失败，请稍后重试'
    if (e?.code === 'conflict' || e?.code === 'not_found' || e?.code === 'forbidden') await loadProjectData()
  } finally {
    confirmBusy.value = false
  }
}

// ---------------- 键盘与启动 ----------------
function onKeydown(event) {
  if (event.key !== 'Escape') return
  if (confirm.value && !confirmBusy.value) {
    closeConfirm()
  } else if (inviteOpen.value && !inviteSubmitting.value) {
    closeInvite()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  try {
    const list = await listProjects({}, { silent: true })
    projects.value = Array.isArray(list?.items) ? list.items : []
  } catch (e) {
    pageError.value = e?.message || '加载项目列表失败'
  } finally {
    loading.value = false
  }
  if (!projects.value.length) return
  const q = typeof route.query.project === 'string' ? route.query.project : ''
  const match = q ? projects.value.find((p) => p.id === q || p.key === q) : null
  // 默认优先打开当前用户担任负责人的项目，方便直接管理成员
  const target = match ? match.id : (projects.value.find((p) => p.role === 'owner') || projects.value[0]).id
  if (target !== projectId.value) projectId.value = target
  else loadProjectData()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearSearchTimer()
})
</script>

<template>
  <div class="page page--scroll members-page">
    <ArchivedNotice :project="project" />
    <div class="page-head">
      <div>
        <p class="kicker">团队协作</p>
        <h1 class="page-title">项目成员</h1>
        <p class="page-sub">邀请成员加入项目、配置负责人 / 成员 / 只读角色，或移除成员撤销访问权限；每次变更都会写入项目审计。</p>
      </div>
      <div v-if="projects.length" class="page-actions">
        <label class="project-pick">
          <span class="kicker">项目</span>
          <select v-model="projectId" class="field pick" aria-label="选择项目">
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
        <button v-if="project && isOwner" type="button" class="btn btn--primary add-btn" @click="openInvite">
          <Icon name="plus" :size="14" />邀请成员
        </button>
      </div>
    </div>

    <div v-if="pageError" class="note note--warn">{{ pageError }}</div>

    <div v-if="loading && !pageError" class="empty">正在加载…</div>
    <div v-else-if="!loading && !projects.length && !pageError" class="empty">
      还没有可访问的项目。先在工作台创建一个项目，再回来邀请团队成员。
    </div>

    <div v-else-if="projects.length" class="members-body">
      <div v-if="detailError" class="note note--warn members-alert">
        <span>{{ detailError }}</span>
        <button type="button" class="btn btn--sm" @click="loadProjectData">重试</button>
      </div>

      <div v-if="detailLoading && !project" class="empty">正在加载项目成员…</div>

      <template v-else-if="project">
        <div class="stat-row">
          <div v-for="s in stats" :key="s.key" class="stat-card">
            <span class="stat-k">{{ s.k }}</span>
            <span class="stat-v">{{ s.v }}</span>
            <span class="stat-sub">{{ s.sub }}</span>
          </div>
        </div>

        <div v-if="!isOwner" class="note note--info members-notice">
          <Icon name="lock" :size="14" />
          <span>你当前的角色是「{{ roleMeta(myRole).label }}」，可以查看成员名单；邀请成员、调整角色和移除成员仅项目负责人可操作。</span>
        </div>

        <div class="members-layout">
          <section class="panel members-panel">
            <header class="panel-head">
              <div class="ph-main">
                <h3 class="panel-title">成员名单</h3>
                <span class="panel-note">{{ members.length }} 人 · 负责人、成员、只读、AI 协作成员按角色排列</span>
              </div>
              <button
                type="button"
                class="btn btn--sm refresh-btn"
                :disabled="detailLoading"
                aria-label="刷新成员名单"
                @click="loadProjectData"
              >
                <Icon name="refresh" :size="13" />刷新
              </button>
            </header>

            <div v-if="!members.length" class="empty-block">
              <span class="empty-icon"><Icon name="users" :size="20" /></span>
              <p class="empty-title">还没有成员信息</p>
              <p class="empty-desc">刷新页面重试；若刚创建项目，项目创建者会自动成为负责人。</p>
            </div>

            <ul v-else class="member-list" aria-label="项目成员列表">
              <li
                v-for="m in members"
                :key="m.user.id"
                class="member-row"
                :class="{ 'is-agent': isAgent(m), 'is-self': isSelf(m) }"
              >
                <PersonAvatar :name="m.user.name" :size="40" />

                <div class="mr-main">
                  <div class="mr-title-line">
                    <span class="mr-name">{{ m.user.name }}</span>
                    <span v-if="isSelf(m)" class="self-tag">你</span>
                    <span class="member-role-pill" :class="roleMeta(m.role).pill">{{ roleMeta(m.role).label }}</span>
                    <span v-if="isAgent(m)" class="agent-tag"><Icon name="sparkle" :size="11" />AI 协作成员</span>
                  </div>
                  <div class="mr-meta">
                    <span class="mr-username">@{{ m.user.username }}</span>
                    <template v-if="m.user.email">
                      <span class="dot">·</span><span>{{ m.user.email }}</span>
                    </template>
                    <template v-if="m.user.title">
                      <span class="dot">·</span><span>{{ m.user.title }}</span>
                    </template>
                  </div>
                  <div class="mr-joined">
                    加入于 {{ fmtDate(m.joinedAt) }}
                    <template v-if="isSelf(m) && m.role === 'owner'"> · 你是项目负责人，可管理成员与角色</template>
                    <template v-else-if="isAgent(m)"> · 由负责人在「AI 协作」页配置职责与委派</template>
                  </div>
                </div>

                <div class="mr-actions">
                  <template v-if="isAgent(m)">
                    <router-link :to="`/agents?project=${encodeURIComponent(projectId)}`" class="btn btn--sm">
                      <Icon name="sparkle" :size="13" />在 AI 协作中管理
                    </router-link>
                  </template>

                  <template v-else-if="m.role === 'owner'">
                    <span class="mr-owner-hint"><Icon name="lock" :size="12" />负责人</span>
                  </template>

                  <template v-else-if="isOwner">
                    <div class="role-seg" role="group" :aria-label="`调整 ${m.user.name} 的角色`">
                      <button
                        type="button"
                        class="role-btn"
                        :class="{ 'is-active': m.role === 'member' }"
                        :aria-pressed="m.role === 'member'"
                        :disabled="Boolean(busyAction)"
                        @click="changeRole(m, 'member')"
                      >成员</button>
                      <button
                        type="button"
                        class="role-btn"
                        :class="{ 'is-active': m.role === 'viewer' }"
                        :aria-pressed="m.role === 'viewer'"
                        :disabled="Boolean(busyAction)"
                        @click="changeRole(m, 'viewer')"
                      >只读</button>
                    </div>
                    <button
                      type="button"
                      class="btn btn--sm"
                      :disabled="Boolean(busyAction)"
                      @click="askTransfer(m)"
                    ><Icon name="arrowRight" :size="13" />转让负责人</button>
                    <button
                      type="button"
                      class="btn btn--sm btn--danger"
                      :disabled="Boolean(busyAction)"
                      @click="askRemove(m)"
                    ><Icon name="x" :size="13" />移除</button>
                    <span v-if="isBusy(m)" class="mr-busy">处理中…</span>
                  </template>

                  <span v-else class="mr-owner-hint is-muted">仅负责人可管理</span>
                </div>
              </li>
            </ul>
          </section>

          <aside class="members-side">
            <section class="panel side-panel">
              <header class="panel-head">
                <div class="ph-main">
                  <h3 class="panel-title">角色与权限</h3>
                </div>
              </header>
              <div class="side-body role-legend">
                <div v-for="role in ROLE_ORDER" :key="role" class="legend-row">
                  <span class="member-role-pill" :class="roleMeta(role).pill">{{ roleMeta(role).label }}</span>
                  <div class="legend-main">
                    <p class="legend-title">{{ roleMeta(role).summary }}</p>
                    <p class="legend-desc">{{ roleMeta(role).desc }}</p>
                  </div>
                </div>
              </div>
            </section>

            <section class="panel side-panel">
              <header class="panel-head">
                <div class="ph-main">
                  <h3 class="panel-title">管理规则</h3>
                </div>
              </header>
              <div class="side-body">
                <ul class="rules">
                  <li>只有项目负责人可以邀请成员、调整角色、转让负责人和移除成员。</li>
                  <li>邀请按已注册的人类账号匹配（姓名、用户名、简称或邮箱）；已经是项目成员的账号不会出现在候选列表。</li>
                  <li>被邀请为「成员」或「只读」后，对方立即获得该项目对应范围的访问权限。</li>
                  <li>负责人不能直接降级或移除，必须先把负责人转让给其他人类成员；转让后原负责人变为普通成员。</li>
                  <li>移除成员会立即撤销其项目访问权限，但不会删除其历史操作审计，也不会改变其曾负责的事项。</li>
                  <li>AI 协作成员由「AI 协作」页新增、配置与移除，本页只做只读展示。</li>
                </ul>
              </div>
            </section>
          </aside>
        </div>
      </template>
    </div>

    <!-- 邀请成员弹窗 -->
    <div v-if="inviteOpen" class="modal-mask" @click.self="closeInvite">
      <section class="modal invite-modal" role="dialog" aria-modal="true" aria-label="邀请项目成员">
        <header class="mo-head">
          <div>
            <h2 class="mo-title">邀请项目成员</h2>
            <p class="mo-sub">搜索已注册的 Hesio 人类账号，选择角色后将立即加入「{{ project?.name || '当前项目' }}」。</p>
          </div>
          <button type="button" class="mo-x" aria-label="关闭邀请弹窗" :disabled="inviteSubmitting" @click="closeInvite">
            <Icon name="x" :size="16" />
          </button>
        </header>

        <div class="mo-body">
          <form class="invite-search" @submit.prevent="runSearchNow">
            <div class="search-field">
              <Icon name="search" :size="15" />
              <input
                ref="searchInput"
                v-model="candidateQuery"
                class="invite-input"
                type="search"
                name="member-search"
                autocomplete="off"
                maxlength="60"
                placeholder="输入姓名、用户名或邮箱，例如 chen / 陈晓豪"
                aria-label="搜索账号关键词"
              />
              <button type="submit" class="btn btn--sm search-btn" :disabled="candidateLoading || !candidateQuery.trim()">
                搜索
              </button>
            </div>
          </form>

          <div class="candidate-box">
            <div v-if="candidateLoading" class="invite-state">正在搜索账号…</div>
            <p v-else-if="candidateError" class="invite-error" role="alert">{{ candidateError }}</p>
            <div v-else-if="!candidateQuery.trim()" class="invite-hint">
              <Icon name="info" :size="14" />
              <span>输入关键词后自动搜索。只显示尚未加入本项目的人类账号；对方需要先注册 Hesio。</span>
            </div>
            <div v-else-if="candidateSearched && !candidates.length" class="invite-state">
              没有找到匹配的账号。请确认对方已注册 Hesio，且尚未加入本项目（用户名、姓名或邮箱均可匹配）。
            </div>
            <ul v-else-if="candidates.length" class="cand-list" aria-label="可邀请账号">
              <li v-for="u in candidates" :key="u.id">
                <button
                  type="button"
                  class="cand-item"
                  :class="{ 'is-picked': selectedCandidate && selectedCandidate.id === u.id }"
                  :aria-pressed="Boolean(selectedCandidate && selectedCandidate.id === u.id)"
                  @click="pickCandidate(u)"
                >
                  <PersonAvatar :name="u.name" :size="32" />
                  <span class="cand-main">
                    <span class="cand-name">{{ u.name }}<em v-if="u.title" class="cand-title">{{ u.title }}</em></span>
                    <span class="cand-meta">@{{ u.username }}<template v-if="u.email"> · {{ u.email }}</template></span>
                  </span>
                  <span class="cand-pick">
                    <Icon :name="selectedCandidate && selectedCandidate.id === u.id ? 'check' : 'plus'" :size="14" />
                    {{ selectedCandidate && selectedCandidate.id === u.id ? '已选择' : '选择' }}
                  </span>
                </button>
              </li>
            </ul>
            <div v-else class="invite-state is-quiet">继续输入以搜索账号…</div>
          </div>

          <div class="invite-role">
            <span class="label">加入后的项目角色</span>
            <div class="role-options" role="radiogroup" aria-label="选择加入后的角色">
              <button
                type="button"
                class="role-option"
                :class="{ 'is-active': inviteRole === 'member' }"
                role="radio"
                :aria-checked="inviteRole === 'member'"
                @click="inviteRole = 'member'"
              >
                <span class="ro-head">
                  <span class="ro-title">成员</span>
                  <span class="member-role-pill pill--doing">成员</span>
                  <Icon v-if="inviteRole === 'member'" name="check" :size="14" class="ro-check" />
                </span>
                <span class="ro-desc">可创建、编辑、推进与验收事项，参与讨论、计划变更和贡献确认，并可使用 AI 协作。</span>
              </button>
              <button
                type="button"
                class="role-option"
                :class="{ 'is-active': inviteRole === 'viewer' }"
                role="radio"
                :aria-checked="inviteRole === 'viewer'"
                @click="inviteRole = 'viewer'"
              >
                <span class="ro-head">
                  <span class="ro-title">只读</span>
                  <span class="member-role-pill pill--draft">只读</span>
                  <Icon v-if="inviteRole === 'viewer'" name="check" :size="14" class="ro-check" />
                </span>
                <span class="ro-desc">仅可浏览项目内容与只读导出，不能新建、修改事项或查看审计日志。</span>
              </button>
            </div>
          </div>

          <div v-if="selectedCandidate" class="invite-summary">
            <PersonAvatar :name="selectedCandidate.name" :size="28" />
            <span>
              将邀请 <strong>{{ selectedCandidate.name }}</strong>（@{{ selectedCandidate.username }}）加入项目，角色为
              <strong>{{ roleMeta(inviteRole).label }}</strong>。
            </span>
          </div>

          <p v-if="inviteError" class="form-error" role="alert">{{ inviteError }}</p>
        </div>

        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="inviteSubmitting" @click="closeInvite">取消</button>
          <button
            type="button"
            class="btn btn--primary"
            :disabled="inviteSubmitting || !selectedCandidate"
            @click="submitInvite"
          >{{ inviteSubmitting ? '正在邀请…' : '确认邀请' }}</button>
        </footer>
      </section>
    </div>

    <!-- 转让负责人 / 移除成员 确认弹窗 -->
    <div v-if="confirm" class="modal-mask" @click.self="closeConfirm">
      <section class="modal confirm-modal" role="dialog" aria-modal="true" :aria-label="confirmTitle">
        <header class="mo-head">
          <div>
            <h2 class="mo-title">{{ confirmTitle }}</h2>
            <p class="mo-sub">{{ confirm.member.user.name }} · @{{ confirm.member.user.username }}</p>
          </div>
          <button type="button" class="mo-x" aria-label="关闭确认弹窗" :disabled="confirmBusy" @click="closeConfirm">
            <Icon name="x" :size="16" />
          </button>
        </header>

        <div class="mo-body">
          <template v-if="confirm.type === 'transfer'">
            <div class="confirm-who">
              <PersonAvatar :name="confirm.member.user.name" :size="36" />
              <div>
                <div class="confirm-who-name">{{ confirm.member.user.name }}</div>
                <div class="confirm-who-meta">@{{ confirm.member.user.username }}<template v-if="confirm.member.user.email"> · {{ confirm.member.user.email }}</template></div>
              </div>
              <span class="confirm-arrow"><Icon name="arrowRight" :size="16" /></span>
              <span class="member-role-pill pill--review">成为负责人</span>
            </div>
            <p class="confirm-text">
              转让后，「{{ confirm.member.user.name }}」将成为项目负责人，你（{{ me?.name || '当前用户' }}）将变为普通成员。
            </p>
            <ul class="confirm-list">
              <li>新负责人可以邀请/移除成员、调整角色、归档项目、导出完整备份并审批计划变更。</li>
              <li>你将不能继续管理成员或执行仅负责人可用的操作，直到新负责人把负责人转让回给你。</li>
              <li>项目的事项、讨论、画布和审计记录不受影响，本次变更会写入审计日志。</li>
            </ul>
          </template>

          <template v-else>
            <div class="confirm-who is-danger">
              <PersonAvatar :name="confirm.member.user.name" :size="36" />
              <div>
                <div class="confirm-who-name">{{ confirm.member.user.name }}</div>
                <div class="confirm-who-meta">@{{ confirm.member.user.username }}<template v-if="confirm.member.user.email"> · {{ confirm.member.user.email }}</template></div>
              </div>
              <span class="member-role-pill" :class="roleMeta(confirm.member.role).pill">{{ roleMeta(confirm.member.role).label }}</span>
            </div>
            <p class="confirm-text">
              确定要把「{{ confirm.member.user.name }}」从项目中移除吗？移除后其项目访问权限会立即被撤销。
            </p>
            <ul class="confirm-list">
              <li>该成员将无法再查看本项目的事项、讨论、画布与审计记录。</li>
              <li>其历史操作审计、已创建的事项与讨论不会被删除。</li>
              <li>之后如需恢复访问，负责人可以重新搜索账号并再次邀请。</li>
            </ul>
          </template>

          <p v-if="confirmError" class="form-error" role="alert">{{ confirmError }}</p>
        </div>

        <footer class="mo-foot">
          <button type="button" class="btn" :disabled="confirmBusy" @click="closeConfirm">取消</button>
          <button
            type="button"
            class="btn"
            :class="confirm.type === 'remove' ? 'btn--danger-solid' : 'btn--primary'"
            :disabled="confirmBusy"
            @click="confirmAction"
          >{{ confirmBusy ? '处理中…' : confirmButton }}</button>
        </footer>
      </section>
    </div>
  </div>
</template>

<style scoped>
.members-page {
  gap: 20px;
}

.project-pick {
  display: flex;
  align-items: center;
  gap: 10px;
}
.project-pick .kicker {
  white-space: nowrap;
}
.pick {
  width: 220px;
  height: 34px;
  font-size: 12.5px;
}
.add-btn {
  flex: 0 0 auto;
  height: 34px;
  padding: 0 14px;
  font-size: 12.5px;
  white-space: nowrap;
}

.members-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.members-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.members-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.7;
}
.members-notice .icon,
.members-notice svg {
  flex: 0 0 auto;
  margin-top: 2px;
}

/* ---------- 概览 ---------- */
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.stat-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--line);
  border-radius: var(--r-xl);
  min-width: 0;
}
.stat-k {
  font-size: 11.5px;
  color: var(--txt-3);
  letter-spacing: 0.02em;
}
.stat-v {
  font-size: 26px;
  line-height: 1.15;
  font-weight: 600;
  color: var(--txt);
  font-variant-numeric: tabular-nums;
}
.stat-sub {
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- 两栏布局 ---------- */
.members-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 16px;
  align-items: start;
}
.members-panel {
  min-width: 0;
}
.members-panel .panel-head {
  align-items: center;
  gap: 12px;
}
.ph-main {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-width: 0;
}
.panel-head .panel-note {
  line-height: 1.5;
}
.refresh-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  margin: 16px;
  padding: 36px 20px;
  border: 1px dashed var(--line-2);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
}
.empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--bg-card-2);
  color: var(--txt-2);
}
.empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--txt);
}
.empty-desc {
  margin: 0;
  max-width: 440px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-3);
}

/* ---------- 成员列表 ---------- */
.member-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.member-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px;
  border-top: 1px solid var(--line);
  min-width: 0;
  transition: background var(--dur-fast) var(--ease);
}
.member-row:hover {
  background: var(--bg-hover);
}
.member-row.is-self {
  background: var(--brand-soft);
}
.member-row.is-agent {
  background: var(--bg-sunken);
}
.mr-main {
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mr-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
}
.mr-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--txt);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.self-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-sm);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--brand);
  background: var(--bg-card);
  border: 1px solid var(--line-2);
}
.member-role-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--r-pill);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.agent-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--r-pill);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  color: var(--brand);
  background: var(--brand-soft);
  border: 1px solid var(--line-2);
}
.mr-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 12px;
  color: var(--txt-2);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.mr-username {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--txt-2);
}
.mr-joined {
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--txt-3);
}
.mr-actions {
  flex: 0 1 auto;
  max-width: 360px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}
.mr-actions .btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
  white-space: nowrap;
}
.role-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 2px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--bg-sunken);
}
.role-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--txt-2);
  font: inherit;
  font-size: 11.5px;
  line-height: 1;
  height: 22px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.role-btn:hover:not(:disabled) {
  color: var(--txt);
  background: var(--bg-hover);
}
.role-btn.is-active {
  color: var(--txt);
  background: var(--bg-card-2);
  box-shadow: inset 0 0 0 1px var(--line-2);
  font-weight: 600;
}
.role-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.mr-owner-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
}
.mr-owner-hint.is-muted {
  color: var(--txt-3);
  opacity: 0.85;
}
.mr-busy {
  font-size: 11px;
  color: var(--txt-3);
  white-space: nowrap;
}
.btn--danger {
  color: var(--st-block-fg);
  border-color: var(--line-2);
}
.btn--danger:hover:not(:disabled) {
  background: var(--st-block-bg);
  border-color: var(--st-block-fg);
  color: var(--st-block-fg);
}
.btn--danger-solid {
  color: var(--bg-page);
  background: var(--st-block-fg);
  border-color: var(--st-block-fg);
  font-weight: 600;
}
.btn--danger-solid:hover:not(:disabled) {
  color: var(--bg-page);
  background: var(--st-block-fg);
  border-color: var(--st-block-fg);
  opacity: 0.88;
}

/* ---------- 右侧说明 ---------- */
.members-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.side-panel .panel-head {
  padding-bottom: 10px;
}
.side-body {
  padding: 14px 16px 16px;
}
.role-legend {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.legend-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.legend-row .member-role-pill {
  flex: 0 0 auto;
  margin-top: 1px;
  min-width: 44px;
  justify-content: center;
}
.legend-main {
  min-width: 0;
}
.legend-title {
  margin: 0 0 3px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
  line-height: 1.5;
}
.legend-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--txt-3);
}
.rules {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}
.rules li::marker {
  color: var(--txt-3);
}

/* ---------- 弹窗 ---------- */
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
  max-width: 620px;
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
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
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
.mo-sub {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--txt-3);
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
.mo-x:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.mo-body {
  padding: 4px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  overflow-y: auto;
}
.mo-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 20px 16px;
  border-top: 1px solid var(--line);
}
.mo-foot .btn {
  min-width: 78px;
}

/* ---------- 邀请表单 ---------- */
.search-field {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 6px 0 12px;
  background: var(--bg-sunken);
  border: 1px solid var(--line-2);
  border-radius: var(--r-md);
  color: var(--txt-3);
}
.search-field:focus-within {
  border-color: var(--brand);
}
.invite-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--txt);
  font: inherit;
  font-size: 13px;
}
.invite-input::placeholder {
  color: var(--txt-3);
}
.search-btn {
  flex: 0 0 auto;
  height: 26px;
  padding: 0 12px;
  font-size: 11.5px;
}
.candidate-box {
  min-height: 78px;
  max-height: 264px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
  padding: 6px;
}
.invite-hint {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 12px 10px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--txt-3);
}
.invite-hint svg {
  flex: 0 0 auto;
  margin-top: 2px;
}
.invite-state {
  padding: 18px 10px;
  text-align: center;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
}
.invite-state.is-quiet {
  color: var(--txt-3);
}
.invite-error {
  margin: 0;
  padding: 12px 10px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--st-block-fg);
  text-align: center;
}
.cand-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cand-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--txt);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.cand-item:hover {
  background: var(--bg-hover);
  border-color: var(--line);
}
.cand-item.is-picked {
  background: var(--brand-soft);
  border-color: var(--brand);
}
.cand-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cand-name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--txt);
  line-height: 1.4;
}
.cand-title {
  font-style: normal;
  font-size: 11px;
  font-weight: 400;
  color: var(--txt-3);
}
.cand-meta {
  font-size: 11.5px;
  color: var(--txt-2);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cand-pick {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11.5px;
  color: var(--txt-3);
  white-space: nowrap;
}
.cand-item.is-picked .cand-pick {
  color: var(--brand);
  font-weight: 500;
}

.invite-role {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.role-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.role-option {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  text-align: left;
  font: inherit;
  color: var(--txt);
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.role-option:hover {
  border-color: var(--line-2);
}
.role-option.is-active {
  border-color: var(--brand);
  background: var(--brand-soft);
}
.ro-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ro-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--txt);
}
.ro-check {
  margin-left: auto;
  color: var(--brand);
}
.ro-desc {
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--txt-2);
}
.invite-summary {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 12px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-md);
  background: var(--bg-card-2);
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--txt-2);
}
.invite-summary strong {
  color: var(--txt);
  font-weight: 600;
}
.form-error {
  margin: 0;
  padding: 9px 12px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--warn-fg);
  background: var(--warn-bg);
  border: 1px solid var(--warn-line);
  border-radius: var(--r-md);
}

/* ---------- 确认弹窗 ---------- */
.confirm-who {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--bg-sunken);
}
.confirm-who > div {
  flex: 1 1 auto;
  min-width: 0;
}
.confirm-who-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--txt);
  line-height: 1.4;
}
.confirm-who-meta {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--txt-2);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.confirm-who .confirm-arrow {
  flex: 0 0 auto;
  color: var(--txt-3);
}
.confirm-who.is-danger {
  border-color: var(--warn-line);
  background: var(--warn-bg);
}
.confirm-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.8;
  color: var(--txt);
}
.confirm-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  line-height: 1.75;
  color: var(--txt-2);
}

/* ---------- 响应式 ---------- */
@media (max-width: 1180px) {
  .members-layout {
    grid-template-columns: 1fr;
  }
  .members-side {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
}
@media (max-width: 920px) {
  .stat-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .member-row {
    flex-wrap: wrap;
  }
  .mr-actions {
    flex: 1 1 100%;
    max-width: none;
    justify-content: flex-start;
    padding-left: 52px;
  }
}
@media (max-width: 760px) {
  .members-side {
    display: flex;
  }
  .role-options {
    grid-template-columns: 1fr;
  }
  .project-pick .kicker {
    display: none;
  }
  .pick {
    width: 170px;
  }
  .page-head {
    flex-wrap: wrap;
  }
}
</style>
