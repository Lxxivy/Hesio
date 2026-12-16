import { createRouter, createWebHashHistory } from 'vue-router'
import { setUnauthorizedHandler } from '@/api/request'
import { useAuth } from '@/composables/useAuth'
import { loginLocation, normalizeRedirect } from './redirect'

const routes = [
  { path: '/', redirect: '/workbench' },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { title: '登录', bare: true },
  },
  {
    path: '/register',
    name: 'register',
    component: () => import('@/views/RegisterView.vue'),
    meta: { title: '注册', bare: true },
  },
  {
    path: '/workbench',
    name: 'workbench',
    component: () => import('@/views/WorkbenchView.vue'),
    meta: { title: '个人工作台', nav: 'workbench', crumb: '工作台' },
  },
  {
    path: '/project/:projectId/board',
    name: 'board',
    component: () => import('@/views/BoardView.vue'),
    meta: { title: '项目看板', nav: 'project' },
  },
  {
    path: '/project/:projectId/timeline',
    name: 'timeline',
    component: () => import('@/views/TimelineView.vue'),
    meta: { title: '项目时间轴', nav: 'project' },
  },
  {
    path: '/project/:projectId/graph',
    name: 'graph',
    component: () => import('@/views/GraphView.vue'),
    meta: { title: '事项关系图', nav: 'project' },
  },
  {
    path: '/project/:projectId/list',
    name: 'list',
    component: () => import('@/views/ListView.vue'),
    meta: { title: '项目事项列表', nav: 'project' },
  },
  {
    path: '/project/:projectId/canvas',
    name: 'canvas',
    component: () => import('@/views/CanvasView.vue'),
    meta: { title: '自由画布', nav: 'project' },
  },
  {
    path: '/project/:projectId/resources',
    name: 'resources',
    component: () => import('@/views/ResourcesView.vue'),
    meta: { title: '项目资料库', nav: 'project' },
  },
  {
    path: '/resources/:resourceId',
    name: 'resource-detail',
    component: () => import('@/views/ResourceDetailView.vue'),
    meta: { title: '资料详情', nav: 'project' },
  },
  {
    path: '/item/:itemId',
    alias: ['/items/:itemId'],
    name: 'item',
    component: () => import('@/views/ItemDetailView.vue'),
    meta: { title: '事项详情', nav: 'project' },
  },
  {
    path: '/discussions',
    alias: ['/discussions/:discussionId'],
    name: 'discussions',
    component: () => import('@/views/DiscussionsView.vue'),
    meta: { title: '讨论与事项转化', nav: 'discussions', crumb: '讨论 / Hesio v1.0 内测' },
  },
  {
    path: '/ai',
    name: 'ai',
    component: () => import('@/views/AiView.vue'),
    meta: { title: 'AI 任务提取', nav: 'ai', crumb: 'AI 任务提取' },
  },
  {
    path: '/agents',
    name: 'agents',
    component: () => import('@/views/AgentsView.vue'),
    meta: { title: 'AI 协作成员', nav: 'agents', crumb: 'AI 协作成员' },
  },
  {
    path: '/departments',
    name: 'departments',
    component: () => import('@/views/DepartmentsView.vue'),
    meta: { title: '部门承接与指派', nav: 'departments', crumb: '部门承接与指派' },
  },
  {
    path: '/members',
    name: 'members',
    component: () => import('@/views/MembersView.vue'),
    meta: { title: '项目成员', nav: 'members', crumb: '项目成员' },
  },
  {
    path: '/changes',
    alias: ['/changes/:changeId'],
    name: 'changes',
    component: () => import('@/views/ChangeRequestView.vue'),
    meta: { title: '计划变更审批', nav: 'project', crumb: '项目 / Hesio v1.0 内测 / 计划变更' },
  },
  {
    path: '/contribution',
    name: 'contribution',
    component: () => import('@/views/ContributionView.vue'),
    meta: { title: '贡献确认', nav: 'project', crumb: '项目 / Hesio v1.0 内测 / 贡献确认' },
  },
  {
    path: '/search',
    name: 'search',
    component: () => import('@/views/SearchView.vue'),
    meta: { title: '搜索与通知', nav: 'notifications', crumb: '搜索' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { title: '设置', nav: 'settings', crumb: '设置' },
  },
  {
    path: '/audit',
    name: 'audit',
    component: () => import('@/views/AuditView.vue'),
    meta: { title: '审计与归档', nav: 'project', crumb: '项目 / Hesio v1.0 内测 / 审计日志' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/workbench' },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

/**
 * 全局前置守卫（登录态 + 回跳）。
 * - 未登录访问除 /login、/register 之外的页面：跳 #/login?redirect=<原 hash 路由>
 * - 已登录访问 /login、/register：回跳 redirect 或 #/workbench
 */
router.beforeEach(async (to) => {
  const auth = useAuth()
  // ensureLoaded 内部把 401 视为“未登录”，不会抛错；其他网络错误也不阻塞导航
  await auth.ensureLoaded()

  const loggedIn = auth.isAuthenticated.value
  const isPublic = to.name === 'login' || to.name === 'register'

  if (!loggedIn && !isPublic) return loginLocation(to.fullPath)

  if (loggedIn && (to.name === 'login' || to.name === 'register')) {
    return normalizeRedirect(to.query.redirect) || { name: 'workbench' }
  }

  return true
})

// 任意请求返回 401：清会话并带回跳地跳到登录页（同一时间只处理一次）
setUnauthorizedHandler(async () => {
  const auth = useAuth()
  auth.clearSession()
  const current = router.currentRoute.value
  if (!current || current.name === 'login' || current.name === 'register') return
  await router.replace({ name: 'login', query: { redirect: current.fullPath } })
})

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · Hesio` : 'Hesio'
})

export default router
