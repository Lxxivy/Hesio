<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Icon from './Icon.vue'
import ThemePicker from './ThemePicker.vue'
import { listProjects } from '@/api/projects'
import { useAuth } from '@/composables/useAuth'

const route = useRoute()
const active = computed(() => route.meta.nav || '')
const { user } = useAuth()

const projects = ref([])
const projectsLoading = ref(false)
const projectsLoaded = ref(false)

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
  loadProjects()
  window.addEventListener('hesio:projects-changed', onProjectsChanged)
})
onBeforeUnmount(() => window.removeEventListener('hesio:projects-changed', onProjectsChanged))
watch(() => user.value?.id, loadProjects)

/** 顶部「项目」入口跟随真实项目列表，无项目时回到工作台。 */
const projectHome = computed(() => {
  const first = projects.value[0]
  return first?.id ? `/project/${first.id}/board` : '/workbench'
})

const navs = computed(() => [
  { key: 'workbench', label: '工作台', icon: 'grid', to: '/workbench' },
  { key: 'project', label: '项目', icon: 'folder', to: projectHome.value },
  { key: 'discussions', label: '讨论', icon: 'chat', to: '/discussions' },
  { key: 'notifications', label: '通知', icon: 'bell', to: '/search' },
])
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
          :to="`/project/${p.id}/board`"
          class="proj"
          :class="{ 'is-active': route.params.projectId === p.id }"
        >
          <i class="proj-dot" />
          <span class="proj-name">{{ p.name }}</span>
        </router-link>
      </template>
      <span v-else class="proj-empty">{{ projectsLoaded ? '暂无可访问的项目' : '正在加载项目…' }}</span>
    </div>

    <div class="side-foot">
      <ThemePicker />
      <router-link to="/settings" class="foot-user" title="个人设置">
        <span class="av">{{ user?.shortName || user?.name?.slice(0, 1) || '·' }}</span>
        <div class="fu-txt">
          <b>{{ user?.name || '未登录' }}</b>
          <i>{{ user?.title || '团队成员' }}</i>
        </div>
        <Icon name="sliders" :size="15" />
      </router-link>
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

.side-foot {
  margin-top: auto;
  padding-bottom: 12px;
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

.foot-user {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 6px 4px;
  margin: 0 -4px;
  border-top: 1px solid var(--line);
  border-radius: 0 0 var(--r-md) var(--r-md);
  color: var(--txt-3);
  transition: background var(--dur-fast) var(--ease);
}

.foot-user:hover {
  background: var(--bg-card);
  color: var(--txt-2);
}

.av {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--bg-card-2);
  border: 1px solid var(--line);
  font-size: 11px;
  color: var(--txt-2);
}

.fu-txt {
  display: flex;
  flex-direction: column;
  line-height: 1.3;
  flex: 1 1 auto;
  min-width: 0;
}

.fu-txt b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--txt);
}

.fu-txt i {
  font-size: 10.5px;
  font-style: normal;
  color: var(--txt-3);
}
</style>
