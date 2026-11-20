/**
 * 原型演示数据 —— 全部为虚构数据，仅用于 UI 演示。
 * 后续接真实接口时，只需替换本文件与 views 中的数据获取方式。
 */

export const currentUser = {
  id: 'u-chen',
  name: '陈晓豪',
  short: '陈',
  role: '项目负责人',
  email: 'chen.xh@hesio.team',
}

export const projects = [
  {
    id: 'hesio',
    name: 'Hesio v1.0 内测',
    color: 'var(--brand)',
    goal: '11-30 完成首轮内测，验证事项闭环与贡献确认流程',
    stages: ['需求', '设计', '开发', '测试', '发布'],
    currentStage: '开发',
    members: ['陈', '李', '周', '林', '王'],
  },
  { id: 'campus', name: '校园招聘 2026', color: 'var(--st-done-fg)', goal: '完成 2026 届校招流程与入职准备', stages: ['筹备', '宣讲', '面试', '录用'], currentStage: '宣讲', members: ['陈', '林'] },
  { id: 'ds', name: '设计系统 2.0', color: 'var(--st-doing-fg)', goal: '统一组件库与设计令牌', stages: ['调研', '规范', '落地'], currentStage: '规范', members: ['周', '陈'] },
]

export const stageWindow = { start: '11-08', end: '12-01', days: 24, today: 12 }

export const milestones = [
  { id: 'M-01', name: '设计定稿', day: 8, reached: true },
  { id: 'M-02', name: '开发完成', day: 18, reached: false },
  { id: 'M-03', name: '内测发布', day: 23, reached: false },
]

/** 统一工作事项。status: todo | doing | review | done；type: 任务 | 问题 | 决策 */
export const items = [
  {
    id: 'HE-0142', code: 'HE-0142', type: '问题', status: 'doing', projectId: 'hesio', stage: '开发',
    title: '登录态失效时前端未跳转', owner: '李思远', ownerShort: '李',
    collaborators: ['王梓涵', '林夏'], startDay: 11, endDay: 13, due: '11-20',
    blocked: true, blockReason: '等待 王梓涵 确认登录态失效后的跳转字段，当前无法推进验收。',
    dependsOn: ['HE-0140', 'HE-0135'], downstream: ['HE-0146', 'HE-0148', 'HE-0153'],
    description:
      '用户登录态失效（token 过期或被踢下线）后，前端仍停留在原页面并持续发起请求，导致操作静默失败。需要在检测到 401 时统一跳转登录页并保留回跳地址。',
    acceptance: [
      { text: '任意接口返回 401 时，1 秒内跳转登录页', done: true },
      { text: '登录成功后回到原页面并保留未提交表单', done: true },
      { text: '多标签页同时失效时只跳转一次', done: false },
    ],
    deliverables: [{ version: 'v2', name: '登录态修复补丁.zip', size: '2.4 MB', by: '李思远', at: '11-19 15:30', status: 'review' }],
    reviewer: '林夏',
    discussions: [
      { id: 'd1', by: '林夏', at: '11-18 09:42', text: '已复现：接口返回 401 后页面无反应，控制台仅有一条被吞掉的错误。建议在请求拦截器统一处理，区分「会话过期」与「权限不足」。' },
      { id: 'd2', by: '李思远', at: '11-18 14:10', text: '拦截器已加，跳转逻辑待联调。多标签页场景还没处理，需要与后端确认 refresh token 策略。' },
      { id: 'd3', by: '王梓涵', at: '11-18 16:05', text: '后端不做自动续期，建议前端用 localStorage 事件广播「已登出」标记，避免多标签重复跳转。', convertible: true },
      { id: 'd4', by: '陈晓豪', at: '11-19 10:20', text: '按这个方案推进，把「多标签只跳转一次」加入验收条件。' },
    ],
    contributions: [
      { by: '李思远', short: '李', kind: '实现与联调', count: 2, confirmed: true },
      { by: '王梓涵', short: '王', kind: '方案与评审', count: 1, confirmed: false },
      { by: '林夏', short: '林', kind: '复现与验证', count: 1, confirmed: false },
    ],
  },
  {
    id: 'HE-0138', code: 'HE-0138', type: '任务', status: 'doing', projectId: 'hesio', stage: '开发',
    title: '事项详情页开发联调', owner: '王梓涵', ownerShort: '王',
    collaborators: ['周迟', '李思远'], startDay: 10, endDay: 15, due: '11-23',
    blocked: false, dependsOn: ['HE-0140'], downstream: ['HE-0146', 'HE-0148', 'HE-0153'],
    description: '按交互稿完成事项详情页三栏布局与讨论、资料、变更记录、贡献记录四个分区的联调。',
    acceptance: [
      { text: '四个分区数据均来自统一事项模型', done: true },
      { text: '切换分页不丢失滚动位置', done: false },
      { text: '窄屏（1280）下右栏收进抽屉', done: false },
    ],
    deliverables: [{ version: 'v2', name: '详情页联调包.zip', size: '3.1 MB', by: '王梓涵', at: '11-19 11:02', status: 'review' }],
    reviewer: '林夏',
    discussions: [
      { id: 'd1', by: '周迟', at: '11-17 15:20', text: '右侧「位置」卡建议固定，滚动主列时不跟着走，避免信息丢失。' },
      { id: 'd2', by: '王梓涵', at: '11-18 09:05', text: '已按固定右栏实现，讨论区改为独立滚动容器。', convertible: true },
    ],
    contributions: [
      { by: '王梓涵', short: '王', kind: '开发实现', count: 3, confirmed: true },
      { by: '周迟', short: '周', kind: '交互稿', count: 1, confirmed: true },
    ],
  },
  {
    id: 'HE-0140', code: 'HE-0140', type: '任务', status: 'done', projectId: 'hesio', stage: '设计',
    title: '事项详情页交互设计', owner: '周迟', ownerShort: '周',
    collaborators: ['林夏'], startDay: 7, endDay: 10, due: '11-15',
    blocked: false, dependsOn: ['HE-0131'], downstream: ['HE-0138', 'HE-0142'],
    description: '完成事项详情页的信息架构与三栏交互稿，覆盖讨论转事项、成果验收两条关键路径。',
    acceptance: [
      { text: '三栏布局与滚动策略定稿', done: true },
      { text: '讨论转事项入口与确认弹窗定稿', done: true },
    ],
    deliverables: [{ version: 'v3', name: '详情页交互稿.fig', size: '8.6 MB', by: '周迟', at: '11-15 18:40', status: 'done' }],
    reviewer: '陈晓豪',
    discussions: [
      { id: 'd1', by: '陈晓豪', at: '11-15 19:10', text: '位置卡和依赖卡拆开是对的，验收条件放到主列更合理。' },
    ],
    contributions: [
      { by: '周迟', short: '周', kind: '交互设计', count: 4, confirmed: true },
      { by: '林夏', short: '林', kind: '可用性走查', count: 1, confirmed: true },
    ],
  },
  {
    id: 'HE-0131', code: 'HE-0131', type: '任务', status: 'done', projectId: 'hesio', stage: '设计',
    title: '设计系统与组件规范', owner: '周迟', ownerShort: '周',
    collaborators: ['陈晓豪'], startDay: 3, endDay: 7, due: '11-14',
    blocked: false, dependsOn: [], downstream: ['HE-0140'],
    description: '建立深色主题的设计令牌与 12 个基础组件规范，供三个项目复用。',
    acceptance: [{ text: '令牌与组件文档发布', done: true }],
    deliverables: [{ version: 'v1', name: '设计系统规范.pdf', size: '4.2 MB', by: '周迟', at: '11-14 17:00', status: 'done' }],
    reviewer: '陈晓豪',
    discussions: [{ id: 'd1', by: '陈晓豪', at: '11-14 18:20', text: '令牌命名按语义走，不要出现具体色值。' }],
    contributions: [{ by: '周迟', short: '周', kind: '规范制定', count: 5, confirmed: true }],
  },
  {
    id: 'HE-0125', code: 'HE-0125', type: '任务', status: 'done', projectId: 'hesio', stage: '需求',
    title: '账号与空间权限模型', owner: '王梓涵', ownerShort: '王',
    collaborators: ['陈晓豪'], startDay: 1, endDay: 5, due: '11-12',
    blocked: false, dependsOn: [], downstream: ['HE-0138'],
    description: '定义空间、项目、事项三层权限与四类角色（团队成员 / 项目负责人 / 验收人 / 空间管理员）。',
    acceptance: [{ text: '权限矩阵评审通过', done: true }],
    deliverables: [{ version: 'v2', name: '权限矩阵.xlsx', size: '86 KB', by: '王梓涵', at: '11-12 16:30', status: 'done' }],
    reviewer: '陈晓豪',
    discussions: [{ id: 'd1', by: '陈晓豪', at: '11-12 17:00', text: '验收人权限要和负责人分开，避免自己验收自己的成果。' }],
    contributions: [{ by: '王梓涵', short: '王', kind: '模型设计', count: 3, confirmed: true }],
  },
  {
    id: 'HE-0146', code: 'HE-0146', type: '任务', status: 'doing', projectId: 'hesio', stage: '开发',
    title: '看板与时间轴视图', owner: '周迟', ownerShort: '周',
    collaborators: ['李思远'], startDay: 13, endDay: 18, due: '11-25',
    blocked: false, dependsOn: ['HE-0138'], downstream: ['HE-0148'],
    description: '同一份事项数据在看板、时间轴两种视图下保持一致，拖动改期生成计划变更申请。',
    acceptance: [{ text: '看板拖拽生成变更申请', done: false }, { text: '时间轴与看板状态一致', done: false }],
    deliverables: [], reviewer: '陈晓豪',
    discussions: [{ id: 'd1', by: '周迟', at: '11-19 09:30', text: '时间轴的日宽按 38px 铺 24 天，正好一屏不横向滚动。' }],
    contributions: [{ by: '周迟', short: '周', kind: '视图实现', count: 2, confirmed: false }],
  },
  {
    id: 'HE-0148', code: 'HE-0148', type: '任务', status: 'todo', projectId: 'hesio', stage: '开发',
    title: '关系图与影响分析', owner: '林夏', ownerShort: '林',
    collaborators: ['周迟'], startDay: 15, endDay: 20, due: '11-27',
    blocked: false, dependsOn: ['HE-0146'], downstream: ['HE-0153'],
    description: '以选中事项为中心展示上下游两层依赖，并给出最长下游路径与里程碑影响。',
    acceptance: [{ text: '默认仅展示两层，可展开', done: false }, { text: '禁止自依赖与循环依赖', done: false }],
    deliverables: [], reviewer: '陈晓豪',
    discussions: [{ id: 'd1', by: '林夏', at: '11-19 14:00', text: '影响路径用最长路径而不是全部路径，否则图会爆炸。' }],
    contributions: [],
  },
  {
    id: 'HE-0151', code: 'HE-0151', type: '任务', status: 'todo', projectId: 'hesio', stage: '测试',
    title: '贡献确认与复盘流程', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['林夏', '王梓涵'], startDay: 18, endDay: 21, due: '11-28',
    blocked: false, dependsOn: ['HE-0148'], downstream: [],
    description: '事项完成后由协作者确认贡献，异议进入待处理，最终汇总为项目复盘。',
    acceptance: [{ text: '贡献确认可批量处理', done: false }, { text: '异议必须给出处理结论', done: false }],
    deliverables: [], reviewer: '林夏',
    discussions: [{ id: 'd1', by: '陈晓豪', at: '11-19 16:20', text: '贡献记录只用系统里已有的事实（提交、验收、讨论），不做打分。' }],
    contributions: [],
  },
  {
    id: 'HE-0153', code: 'HE-0153', type: '任务', status: 'todo', projectId: 'hesio', stage: '测试',
    title: '内测包构建与回归', owner: '王梓涵', ownerShort: '王',
    collaborators: ['李思远'], startDay: 21, endDay: 23, due: '11-30',
    blocked: false, dependsOn: ['HE-0142', 'HE-0148'], downstream: [],
    description: '构建内测包并完成冒烟回归，输出《内测说明》。',
    acceptance: [{ text: '冒烟用例全部通过', done: false }],
    deliverables: [], reviewer: '陈晓豪',
    discussions: [],
    contributions: [],
  },
  {
    id: 'HE-0135', code: 'HE-0135', type: '问题', status: 'todo', projectId: 'hesio', stage: '开发',
    title: '通知重复推送', owner: '李思远', ownerShort: '李',
    collaborators: ['林夏'], startDay: 9, endDay: 12, due: '11-24',
    blocked: false, dependsOn: [], downstream: [],
    description: '同一条事件变更在 3 秒内被推送两次，疑似事件去重键缺失。',
    acceptance: [{ text: '同一事件仅推送一次', done: false }],
    deliverables: [], reviewer: '林夏',
    discussions: [{ id: 'd1', by: '林夏', at: '11-19 10:00', text: '先按事件 ID + 接收人 做去重，后续再考虑幂等表。' }],
    contributions: [],
  },
  {
    id: 'HE-0150', code: 'HE-0150', type: '任务', status: 'todo', projectId: 'hesio', stage: '需求',
    title: '归档规则与只读范围确认', owner: '周迟', ownerShort: '周',
    collaborators: [], startDay: 12, endDay: 16, due: '11-26',
    blocked: true, blockReason: '缺验收人，尚未进入待开始。',
    dependsOn: [], downstream: [],
    description: '项目归档后哪些对象转为只读、哪些仍可追评需要明确边界。',
    acceptance: [{ text: '归档前后权限差异表', done: false }],
    deliverables: [], reviewer: '',
    discussions: [], contributions: [],
  },
  {
    id: 'HE-0144', code: 'HE-0144', type: '决策', status: 'review', projectId: 'hesio', stage: '设计',
    title: '统一事项模型落地范围', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['王梓涵', '周迟'], startDay: 8, endDay: 11, due: '11-21',
    blocked: false, dependsOn: ['HE-0125'], downstream: ['HE-0138', 'HE-0142'],
    description: '确定首版是否把「决策」也作为工作事项的一等公民，还是仅作为讨论的产物。',
    acceptance: [{ text: '决策可被引用为依赖', done: true }, { text: '决策不进入任务状态集合', done: true }],
    deliverables: [{ version: 'v1', name: '事项模型结论.md', size: '12 KB', by: '陈晓豪', at: '11-19 09:00', status: 'review' }],
    reviewer: '王梓涵',
    discussions: [{ id: 'd1', by: '王梓涵', at: '11-19 08:40', text: '同意：决策是事项的一种，但不走任务状态机。' }],
    contributions: [{ by: '陈晓豪', short: '陈', kind: '决策结论', count: 1, confirmed: false }],
  },
  {
    id: 'HE-0159', code: 'HE-0159', type: '任务', status: 'doing', projectId: 'hesio', stage: '开发',
    title: '看板拖拽与状态流转', owner: '李思远', ownerShort: '李',
    collaborators: ['周迟'], startDay: 13, endDay: 17, due: '11-27',
    blocked: false, dependsOn: ['HE-0146'], downstream: [],
    description: '看板列间拖拽触发状态流转，校验前置条件（负责人、验收人、成果）。',
    acceptance: [{ text: '缺验收人时禁止进入待验收', done: false }],
    deliverables: [], reviewer: '周迟',
    discussions: [], contributions: [],
  },
  {
    id: 'HE-0160', code: 'HE-0160', type: '任务', status: 'review', projectId: 'hesio', stage: '开发',
    title: '权限校验中间件', owner: '王梓涵', ownerShort: '王',
    collaborators: ['李思远'], startDay: 11, endDay: 14, due: '11-22',
    blocked: false, dependsOn: ['HE-0125'], downstream: ['HE-0142'],
    description: '统一在应用服务层做范围校验，客户端不承担鉴权判定。',
    acceptance: [{ text: '四类角色矩阵用例全通过', done: true }, { text: '越权访问返回 403 且记录审计', done: false }],
    deliverables: [{ version: 'v1', name: '中间件代码评审包.zip', size: '540 KB', by: '王梓涵', at: '11-19 13:20', status: 'review' }],
    reviewer: '林夏',
    discussions: [{ id: 'd1', by: '林夏', at: '11-19 13:40', text: '越权要落审计，否则事后查不清楚。' }],
    contributions: [{ by: '王梓涵', short: '王', kind: '实现', count: 2, confirmed: false }],
  },
  {
    id: 'HE-0162', code: 'HE-0162', type: '任务', status: 'todo', projectId: 'campus', stage: '筹备',
    title: '内测邀请名单整理', owner: '林夏', ownerShort: '林',
    collaborators: [], startDay: 14, endDay: 17, due: '11-25',
    blocked: false, dependsOn: [], downstream: [],
    description: '整理 30 人内测名单，覆盖三个项目与四类角色。',
    acceptance: [{ text: '名单含角色与项目分布', done: false }],
    deliverables: [], reviewer: '陈晓豪',
    discussions: [], contributions: [],
  },
  {
    id: 'HE-0118', code: 'HE-0118', type: '任务', status: 'done', projectId: 'hesio', stage: '需求',
    title: '事项状态机与约束', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['王梓涵'], startDay: 2, endDay: 6, due: '11-10',
    blocked: false, dependsOn: [], downstream: ['HE-0125'],
    description: '定义草稿→待开始→处理中→待验收→已完成的状态流转，阻塞作为独立标记不进入状态集合。',
    acceptance: [{ text: '状态流转校验规则落地', done: true }],
    deliverables: [{ version: 'v1', name: '状态机说明.md', size: '9 KB', by: '陈晓豪', at: '11-10 15:00', status: 'done' }],
    reviewer: '王梓涵',
    discussions: [], contributions: [{ by: '陈晓豪', short: '陈', kind: '规则定义', count: 2, confirmed: true }],
  },
  {
    id: 'HE-0112', code: 'HE-0112', type: '任务', status: 'done', projectId: 'hesio', stage: '需求',
    title: '工作台信息架构', owner: '林夏', ownerShort: '林',
    collaborators: ['陈晓豪'], startDay: 0, endDay: 3, due: '11-08',
    blocked: false, dependsOn: [], downstream: ['HE-0118'],
    description: '工作台只回答一个问题：我今天该做什么。',
    acceptance: [{ text: '四类待办可一眼区分', done: true }],
    deliverables: [{ version: 'v1', name: '工作台信息架构.md', size: '6 KB', by: '林夏', at: '11-08 18:00', status: 'done' }],
    reviewer: '陈晓豪',
    discussions: [], contributions: [{ by: '林夏', short: '林', kind: '信息架构', count: 2, confirmed: true }],
  },
  {
    id: 'HE-0163', code: 'HE-0163', type: '任务', status: 'doing', projectId: 'hesio', stage: '开发',
    title: '验收条件模板与校验规则', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['李思远', '林夏'], startDay: 12, endDay: 16, due: '11-22',
    blocked: false, dependsOn: ['HE-0140'], downstream: ['HE-0166'],
    description: '统一验收条件的书写口径：每条必须可判定、有验证方式；前端在提交时做最少校验，避免出现「体验流畅」这类无法验收的表述。',
    acceptance: [
      { text: '模板含判定方法与证据类型两个必填项', done: true },
      { text: '空泛表述在提交时被拦截并给出改法', done: true },
      { text: '历史事项批量套用模板后人工复核', done: false },
    ],
    deliverables: [],
    reviewer: '林夏',
    discussions: [
      { id: 'd1', by: '林夏', at: '11-18 11:20', text: '拦截规则先只做「必须可判定」，别做成写作评分器。' },
    ],
    contributions: [
      { by: '陈晓豪', short: '陈', kind: '模板设计', count: 2, confirmed: true },
      { by: '李思远', short: '李', kind: '校验实现', count: 1, confirmed: false },
    ],
  },
  {
    id: 'HE-0164', code: 'HE-0164', type: '问题', status: 'todo', projectId: 'hesio', stage: '测试',
    title: '跨项目事项编号重复', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['周迟'], startDay: 13, endDay: 17, due: '11-24',
    blocked: false, dependsOn: ['HE-0118'], downstream: [],
    description: '两个项目各自从 HE-0001 起编，合并视图里出现同号不同事。需要全局唯一前缀或空间内自增两选一。',
    acceptance: [{ text: '合并视图中编号唯一', done: false }],
    deliverables: [],
    reviewer: '周迟',
    discussions: [],
    contributions: [],
  },
  {
    id: 'HE-0165', code: 'HE-0165', type: '任务', status: 'todo', projectId: 'hesio', stage: '需求',
    title: '工作量统计口径对齐', owner: '陈晓豪', ownerShort: '陈',
    collaborators: ['王梓涵'], startDay: 12, endDay: 14, due: '11-26',
    blocked: true,
    blockReason: '等待 王梓涵 确认「按事项计」还是「按人天计」，口径不定无法冻结验收条件。',
    dependsOn: ['HE-0140'], downstream: ['HE-0151'],
    description: '复盘页的工作量数字必须能对上，先定口径再画图；两种口径都要能解释清楚谁做了什么。',
    acceptance: [
      { text: '口径写入复盘模板说明', done: false },
      { text: '两种口径下的示例数字可复算', done: false },
    ],
    deliverables: [],
    reviewer: '王梓涵',
    discussions: [
      { id: 'd1', by: '陈晓豪', at: '11-18 09:30', text: '先按事项计，人天作为补充口径，别混在一张图里。' },
    ],
    contributions: [],
  },
  {
    id: 'HE-0166', code: 'HE-0166', type: '任务', status: 'review', projectId: 'hesio', stage: '设计',
    title: '工作台筛选条交互', owner: '陈晓豪', ownerShort: '陈',
    collaborators: [], startDay: 9, endDay: 12, due: '11-21',
    blocked: false, dependsOn: ['HE-0112'], downstream: [],
    description: '筛选条只放三段：阶段、负责人、是否有阻塞；选中态用表面变化，不用彩色描边。',
    acceptance: [
      { text: '三段筛选可组合且互相可清除', done: true },
      { text: '筛选后计数与列表条数一致', done: true },
    ],
    deliverables: [{ version: 'v1', name: '筛选条交互说明.pdf', size: '820 KB', by: '陈晓豪', at: '11-18 17:10', status: 'review' }],
    reviewer: '林夏',
    discussions: [
      { id: 'd1', by: '林夏', at: '11-18 17:40', text: '组合筛选后的空态需要一句话说明，别只留白。' },
    ],
    contributions: [
      { by: '陈晓豪', short: '陈', kind: '交互设计', count: 1, confirmed: true },
      { by: '林夏', short: '林', kind: '走查意见', count: 1, confirmed: false },
    ],
  },
]

export const boardColumns = [
  { key: 'todo', title: '待开始', status: 'todo' },
  { key: 'doing', title: '处理中', status: 'doing' },
  { key: 'review', title: '待验收', status: 'review' },
  { key: 'done', title: '已完成', status: 'done' },
]

export const feed = [
  { by: '李思远', short: '李', action: '提交了成果 v2', detail: '登录态修复补丁' },
  { by: '林夏', short: '林', action: '退回 1 份验收', detail: '缺少异常路径说明' },
  { by: '周迟', short: '周', action: '登记了阻塞', detail: '等待视觉规范确认' },
  { by: '陈晓豪', short: '陈', action: '批准计划变更', detail: '测试阶段顺延 2 天' },
]

export const discussions = [
  {
    id: 'ds-1', project: 'Hesio v1.0 内测', topic: '详情页右栏要不要固定',
    open: true, replies: 6, updated: '11-19 09:30',
    messages: [
      { by: '周迟', at: '11-18 15:20', text: '右栏如果跟着主列一起滚，用户滚到讨论区就看不到「位置」和「验收」了。' },
      { by: '王梓涵', at: '11-18 16:02', text: '技术上可以固定，但窄屏（1280）会挤，需要给右栏一个折叠阈值。' },
      { by: '林夏', at: '11-19 09:30', text: '建议 1440 以上固定右栏，1280–1440 收成抽屉，1280 以下单列。', convertible: true },
    ],
  },
  {
    id: 'ds-2', project: 'Hesio v1.0 内测', topic: '内测要不要开放给外部用户',
    open: true, replies: 3, updated: '11-18 20:10',
    messages: [
      { by: '陈晓豪', at: '11-18 19:40', text: '首轮内测只给校内团队，外部用户放到第二轮。' },
      { by: '王梓涵', at: '11-18 20:10', text: '同意，外部用户会带来账号体系与合规问题。', convertible: true },
    ],
  },
  {
    id: 'ds-3', project: 'Hesio v1.0 内测', topic: '验收条件要不要限制条数',
    open: true, replies: 4, updated: '11-18 21:05',
    messages: [
      { by: '林夏', at: '11-18 20:30', text: '见过有人写 12 条验收条件，最后一条也没验。建议上限 5 条，超了必须拆事项。' },
      { by: '李思远', at: '11-18 20:48', text: '同意上限，但不要硬拦——拆事项的成本有时比验收高。' },
      { by: '陈晓豪', at: '11-18 21:05', text: '那就软提醒：超过 5 条时提示拆分，仍可提交。', convertible: true },
    ],
  },
  {
    id: 'ds-4', project: 'Hesio v1.0 内测', topic: '事项编号要不要跨项目唯一',
    open: true, replies: 2, updated: '11-17 10:15',
    messages: [
      { by: '周迟', at: '11-17 09:52', text: '合并视图里两个项目都有 HE-0140，看板点进去经常走错项目。' },
      { by: '陈晓豪', at: '11-17 10:15', text: '先让编号带空间前缀，历史数据批量重编，别在合并视图里做特殊处理。' },
    ],
  },
]

export const changeRequests = [
  {
    id: 'CR-09', title: '测试阶段顺延 2 天', by: '陈晓豪', at: '11-18 17:40',
    status: 'pending', from: '11-26 → 11-28', to: '11-28 → 11-30',
    reason: '接口字段确认延后，登录态修复无法按期联调。',
    affected: ['HE-0142', 'HE-0146', 'HE-0148', 'HE-0153'],
    impact: 'M-03 内测发布顺延 2 天；3 个下游事项最晚开始时间同步后移。',
    reviewers: ['王梓涵', '林夏'],
  },
  {
    id: 'CR-10', title: '关系图范围收窄为首版只做两层', by: '林夏', at: '11-19 10:05',
    status: 'recheck', from: '不限层数', to: '默认两层，可手动展开',
    reason: '全量展示在 40+ 事项的项目里图会不可读。',
    affected: ['HE-0148'],
    impact: 'HE-0148 工作量减少约 2 天，无下游影响。',
    reviewers: ['陈晓豪'],
  },
  {
    id: 'CR-08', title: '设计系统范围扩展到三个项目', by: '周迟', at: '11-16 14:20',
    status: 'approved', from: 'Hesio 单项目', to: '三个项目共用',
    reason: '组件重复建设成本过高。',
    affected: ['HE-0131'],
    impact: '无延期风险，需在规范里补充多项目变体。',
    reviewers: ['陈晓豪'],
  },
]

export const contributionRows = [
  { item: 'HE-0142', title: '登录态失效时前端未跳转', members: [
    { by: '李思远', short: '李', kind: '实现与联调', count: 2, state: 'confirmed' },
    { by: '王梓涵', short: '王', kind: '方案与评审', count: 1, state: 'pending' },
    { by: '林夏', short: '林', kind: '复现与验证', count: 1, state: 'pending' },
  ] },
  { item: 'HE-0138', title: '事项详情页开发联调', members: [
    { by: '王梓涵', short: '王', kind: '开发实现', count: 3, state: 'confirmed' },
    { by: '周迟', short: '周', kind: '交互稿', count: 1, state: 'confirmed' },
  ] },
  { item: 'HE-0144', title: '统一事项模型落地范围', members: [
    { by: '陈晓豪', short: '陈', kind: '决策结论', count: 1, state: 'pending' },
    { by: '王梓涵', short: '王', kind: '评审', count: 1, state: 'disputed', note: '异议：评审意见未被采纳，建议记为「参与讨论」而非「评审」。' },
  ] },
]

export const notifications = [
  { id: 'n1', type: 'block', title: 'HE-0142 被登记为阻塞', detail: '林夏 · 等待接口字段确认', at: '10 分钟前', unread: true },
  { id: 'n2', type: 'review', title: 'HE-0144 成果等待你验收', detail: '陈晓豪 提交 v1 · 事项模型结论', at: '1 小时前', unread: true },
  { id: 'n3', type: 'change', title: 'CR-09 等待你审批', detail: '测试阶段顺延 2 天', at: '3 小时前', unread: true },
  { id: 'n4', type: 'done', title: 'HE-0131 已完成', detail: '周迟 提交成果并被验收通过', at: '昨天 17:00', unread: false },
  { id: 'n5', type: 'todo', title: 'HE-0148 即将到期', detail: '截止 11-27，当前仍在待开始', at: '昨天 09:00', unread: false },
]

export const searchResults = [
  { type: '事项', code: 'HE-0142', title: '登录态失效时前端未跳转', path: 'Hesio v1.0 内测 / 开发', tone: 'block' },
  { type: '事项', code: 'HE-0138', title: '事项详情页开发联调', path: 'Hesio v1.0 内测 / 开发', tone: 'doing' },
  { type: '讨论', code: 'ds-1', title: '详情页右栏要不要固定', path: 'Hesio v1.0 内测 / 讨论', tone: 'draft' },
  { type: '资料', code: 'DOC-07', title: '登录态与权限设计说明 v2', path: 'Hesio v1.0 内测 / 资料', tone: 'review' },
  { type: '决策', code: 'HE-0144', title: '统一事项模型落地范围', path: 'Hesio v1.0 内测 / 设计', tone: 'dec' },
  { type: '变更', code: 'CR-09', title: '测试阶段顺延 2 天', path: 'Hesio v1.0 内测 / 计划变更', tone: 'doing' },
  { type: '事项', code: 'HE-0158', title: '登录态刷新时令牌过期未重取', path: 'Hesio v1.0 内测 / 开发', tone: 'todo' },
  { type: '讨论', code: 'ds-5', title: '登录态失效要不要弹全局提示', path: 'Hesio v1.0 内测 / 讨论', tone: 'draft' },
  { type: '资料', code: 'DOC-11', title: '登录态排查手册', path: 'Hesio v1.0 内测 / 资料', tone: 'review' },
]

export const auditLog = [
  { at: '11-19 10:20', actor: '陈晓豪', action: '确认贡献', target: 'HE-0142 · 李思远 的贡献记录', ip: '10.12.4.31' },
  { at: '11-19 10:05', actor: '林夏', action: '提交计划变更', target: 'CR-10 · 关系图范围收窄', ip: '10.12.4.18' },
  { at: '11-19 09:30', actor: '周迟', action: '更新事项', target: 'HE-0146 · 计划时间 11-25', ip: '10.12.4.22' },
  { at: '11-19 09:00', actor: '陈晓豪', action: '提交成果', target: 'HE-0144 · v1 事项模型结论', ip: '10.12.4.31' },
  { at: '11-18 17:40', actor: '陈晓豪', action: '发起计划变更', target: 'CR-09 · 测试阶段顺延 2 天', ip: '10.12.4.31' },
  { at: '11-18 16:05', actor: '王梓涵', action: '发表讨论', target: 'HE-0142 · 建议用广播标记避免重复跳转', ip: '10.12.4.45' },
  { at: '11-16 14:20', actor: '周迟', action: '发起计划变更', target: 'CR-08 · 设计系统范围扩展', ip: '10.12.4.22' },
]

export const archivedProjects = [
  { name: 'Hesio v0.9 验证', archivedAt: '10-30', owner: '陈晓豪', items: 42, mode: '只读' },
  { name: '校园招聘 2025', archivedAt: '09-12', owner: '林夏', items: 26, mode: '只读' },
]
