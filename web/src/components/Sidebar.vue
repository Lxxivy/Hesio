<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Icon from './Icon.vue'
import { listProjects } from '@/api/projects'
import { useAuth } from '@/composables/useAuth'
import { useProjectContext } from '@/composables/useProjectContext'

const route = useRoute()
const active = computed(() => route.meta.nav || '')
const { user } = useAuth()
const { activeProjectId, restoreForUser, selectProject, clearProject } = useProjectContext()

const projects = ref([])
const projectsLoading = ref(false)
const projectsLoaded = ref(false)

const PROJECT_FEATURES = {
  discussions: '/discussions',
  ai: '/ai',
  agents: '/agents',
  departments: '/departments',
  members: '/members',
}
const PROJECT_VIEWS = new Set(['board', 'timeline', 'graph', 'list', 'canvas', 'resources'])

/** 侧栏项目列表：取自当前用户参与的真实项目；接口异常时回退为空列表，不打断当前页面。 */
async function loadProjects() {
  if (!user.value) {
    projects.value = []
    projectsLoaded.value = true
    return
  }
  if (projectsLoading.value) return
  projectsLoading.value = true
  try {
    const data = await listProjects({}, { silent: true })
    projects.value = Array.isArray(data?.items) ? data.items : []
    // 上次选中的项目若已归档为不可访问或被删除，回退到可用项目，避免地址永久指向旧项目。
    if (activeProjectId.value && !projects.value.some((p) => p.id === activeProjectId.value)) clearProject()
  } catch (error) {
    projects.value = []
  } finally {
    projectsLoading.value = false
    projectsLoaded.value = true
  }
}

function onProjectsChanged() {
  loadProjects()
}

onMounted(() => {
  restoreForUser(user.value?.id)
  loadProjects()
  window.addEventListener('hesio:projects-changed', onProjectsChanged)
})
onBeforeUnmount(() => window.removeEventListener('hesio:projects-changed', onProjectsChanged))
watch(() => user.value?.id, (id) => {
  restoreForUser(id)
  loadProjects()
})

/** 有上次选择时优先使用；首次进入仍沿用首个真实项目。 */
const contextProjectId = computed(() => {
  const activeId = activeProjectId.value
  if (activeId && projects.value.some((p) => p.id === activeId)) return activeId
  return projects.value[0]?.id || ''
})

/** 顶部「项目」入口跟随当前项目，无项目时回到工作台。 */
const projectHome = computed(() => {
  const id = contextProjectId.value
  return id ? `/project/${id}/board` : '/workbench'
})

function featureLink(path) {
  return contextProjectId.value ? { path, query: { project: contextProjectId.value } } : path
}

const navs = computed(() => {
  const scoped = (path) => featureLink(path)
  return [
    { key: 'workbench', label: '工作台', icon: 'grid', to: '/workbench' },
    { key: 'project', label: '项目', icon: 'folder', to: projectHome.value },
    { key: 'discussions', label: '讨论', icon: 'chat', to: scoped('/discussions') },
    { key: 'ai', label: 'AI 提取', icon: 'sparkle', to: scoped('/ai') },
    { key: 'agents', label: 'AI 协作', icon: 'users', to: scoped('/agents') },
    { key: 'departments', label: '部门承接', icon: 'layers', to: scoped('/departments') },
    { key: 'members', label: '项目成员', icon: 'user', to: scoped('/members') },
    { key: 'notifications', label: '通知', icon: 'bell', to: '/search' },
  ]
})

/**
 * 侧栏项目链接保留用户正在看的内容层级：
 * - 项目工作区内只切项目，仍停留在看板 / 画布 / 资料等当前视图；
 * - 讨论、AI 协作等跨项目功能只切项目参数，不跳回工作区；
 * - 工作台用项目参数驱动筛选；切换项目只更新筛选，保留页签、类型等其它条件；
 * - 搜索、设置等其它无项目上下文页面进入目标项目看板。
 */
function projectLinkFor(project) {
  const id = String(project?.id || '')
  if (!id) return '/workbench'
  if (route.name === 'workbench') {
    const query = { ...route.query, project: id }
    delete query.page
    return { path: '/workbench', query }
  }
  const view = PROJECT_VIEWS.has(route.name) ? route.name : route.name === 'resource-detail' ? 'resources' : ''
  if (view) return { path: `/project/${id}/${view}`, query: {} }
  const featurePath = PROJECT_FEATURES[route.name]
  if (featurePath) {
    const query = { ...route.query, project: id }
    delete query.discussion
    return { path: featurePath, query }
  }
  return `/project/${id}/board`
}
</script>

<template>
  <aside class="sidebar">
    <router-link to="/workbench" class="brand">
      <span class="brand-mark">He</span>
      <span class="brand-name">Hesio</span>
    </router-link>

    <nav class="nav">
      <router-link
        v-for="n in navs"
        :key="n.key"
        :to="n.to"
        class="nav-item"
        :class="{ 'is-active': active === n.key }"
        :aria-label="n.label"
        :title="n.label"
      >
        <Icon :name="n.icon" :size="16" />
        <span>{{ n.label }}</span>
        <i v-if="n.count" class="nav-count num">{{ n.count }}</i>
      </router-link>
    </nav>

    <div class="nav-group">
      <span class="nav-caption">我的项目</span>
      <template v-if="projects.length">
        <router-link
          v-for="p in projects"
          :key="p.id"
          :to="projectLinkFor(p)"
          class="proj"
          :class="{ 'is-active': activeProjectId === p.id }"
          :aria-label="p.name"
          :title="p.name"
          @click="selectProject(p.id)"
        >
          <i class="proj-dot" />
          <span class="proj-name">{{ p.name }}</span>
        </router-link>
      </template>
      <span v-else class="proj-empty">{{ projectsLoaded ? '暂无可访问的项目' : '正在加载项目…' }}</span>
    </div>

  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  width: var(--sidebar-w);
  flex: 0 0 var(--sidebar-w);
  height: 100%;
  padding: 0 12px;
  background: var(--bg-shell);
  border-right: 1px solid var(--line);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  height: var(--topbar-h);
  padding-left: 6px;
  flex: 0 0 auto;
}

/* 品牌标：与主按钮同一块米白，不用强调色 */
.brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-sm);
  background: var(--btn-solid);
  color: var(--txt-inverse);
  font-family: var(--font-mono);
  font-size: 10px;
}

.brand-name {
  font-size: 15px;
  font-weight: 500;
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 12px;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--r-md);
  font-size: 13px;
  color: var(--txt-2);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.nav-item:hover {
  background: var(--bg-card);
  color: var(--txt);
}

/* 选中 = 一层表面 + 左沿一条发丝线 */
.nav-item.is-active {
  background: var(--bg-card-2);
  color: var(--txt);
}

.nav-item.is-active::before {
  content: "";
  position: absolute;
  left: -12px;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--brand);
}

.nav-count {
  margin-left: auto;
  font-style: normal;
  font-size: 11px;
  color: var(--txt-3);
}

.nav-item.is-active .nav-count {
  color: var(--txt-2);
}

.nav-group {
  margin-top: 24px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.nav-caption {
  padding: 0 10px 6px;
  font-size: 11px;
  color: var(--txt-3);
}

.proj {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--r-md);
  font-size: 12.5px;
  color: var(--txt-2);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.proj:hover {
  background: var(--bg-card);
  color: var(--txt);
}

.proj.is-active {
  color: var(--txt);
}

.proj-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--line-2);
  flex: 0 0 auto;
}

.proj.is-active .proj-dot {
  background: var(--brand);
}

.proj-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-empty {
  padding: 4px 10px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--txt-3);
}

.foot-link {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 30px;
  padding: 0 10px;
  margin-bottom: 8px;
  border-radius: var(--r-md);
  font-size: 12px;
  color: var(--txt-3);
}

.foot-link:hover {
  background: var(--bg-card);
  color: var(--txt-2);
}

/* 窄屏保留图标导航，把横向空间让给内容区。 */
@media (max-width: 760px) {
  .sidebar {
    align-items: center;
    width: 56px;
    flex-basis: 56px;
    padding: 0 8px;
  }

  .brand {
    justify-content: center;
    padding-left: 0;
  }

  .brand-name,
  .nav-item > span,
  .nav-count,
  .nav-caption,
  .proj-name,
  .proj-empty {
    display: none;
  }

  .nav {
    align-items: center;
    width: 100%;
  }

  .nav-item {
    justify-content: center;
    gap: 0;
    width: 36px;
    padding: 0;
  }

  .nav-item.is-active::before {
    left: -8px;
  }

  .nav-group {
    align-items: center;
    width: 100%;
  }

  .proj {
    justify-content: center;
    gap: 0;
    width: 36px;
    padding: 0;
  }
}

</style>
