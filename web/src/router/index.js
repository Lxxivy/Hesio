import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/index' },
  {
    path: '/index',
    name: 'index',
    component: () => import('@/views/ProtoIndexView.vue'),
    meta: { title: '原型索引', bare: true },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { title: '登录', bare: true },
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
    path: '/item/:itemId',
    name: 'item',
    component: () => import('@/views/ItemDetailView.vue'),
    meta: { title: '事项详情', nav: 'project' },
  },
  {
    path: '/discussions',
    name: 'discussions',
    component: () => import('@/views/DiscussionsView.vue'),
    meta: { title: '讨论与事项转化', nav: 'discussions', crumb: '讨论 / Hesio v1.0 内测' },
  },
  {
    path: '/changes',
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
    path: '/audit',
    name: 'audit',
    component: () => import('@/views/AuditView.vue'),
    meta: { title: '审计与归档', nav: 'project', crumb: '项目 / Hesio v1.0 内测 / 审计日志' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/index' },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

router.afterEach((to) => {
  document.title = to.meta.title ? `${to.meta.title} · Hesio` : 'Hesio'
})

export default router
