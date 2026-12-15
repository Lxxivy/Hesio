# Hesio · Web 前端（Vue 3 + Vite）

Hesio 团队协作平台的前端，覆盖《Hesio 需求规格说明书 v0.7》的 FR-01～FR-13。
所有页面都是真实 Vue 组件，只通过 `src/api/*` 访问 Spring Boot 服务端 `/api` 接口；
没有 mock 模式、没有内置演示数据。

## 运行

推荐在仓库根目录一键启动（本地 MySQL + Spring Boot + Vite）：

```bash
pnpm run setup     # 首次：安装前端依赖
pnpm run dev       # 打开 http://127.0.0.1:5175
```

首次打开是空库：在登录页点「注册新账号」创建账号 → 登录后在工作台点「新建项目」创建第一个项目。
（`HESIO_SEED=true` 启动的演示/测试环境才有 `chen / demo1234` 等种子账号与示例项目。）

只启动前端：`pnpm --dir web dev`（需要 `server/` 已在 3001 端口运行；`/api` 由 Vite 代理到
`VITE_API_PROXY_TARGET`，默认 `http://127.0.0.1:3001`）。服务端未开 CORS，不要直接把
`VITE_API_BASE` 指向 3001，走代理即可。

```bash
pnpm build         # 产物在 web/dist
pnpm preview       # 预览构建产物 http://127.0.0.1:4173
```

环境变量（复制 `web/.env.example` 为 `web/.env.local`，该文件不入库）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `VITE_API_BASE` | `/api` | 请求前缀；生产走 Nginx 同源反代 |
| `VITE_API_PROXY_TARGET` | `http://127.0.0.1:3001` | 仅 `pnpm dev` 的 `/api` 代理目标 |

## 登录态、守卫与错误提示

- `src/composables/useAuth.js`：`ensureLoaded()` 初始化 `GET /auth/me`，暴露
  `user`、`login`、`register`、`logout`、`hasProjectRole(projectId, roles)`、`ensureProjectRole`；
  登录/注册成功后回跳 `redirect`（hash query）或 `#/workbench`。
- `src/router/index.js` 全局前置守卫：
  - 匿名可访问的只有 `#/login`、`#/register`；未登录访问其他页面 → `#/login?redirect=<原 hash 路由>`；
  - 已登录访问 `#/login`、`#/register` → 回跳 `redirect` 或 `#/workbench`；
  - `/` 与未知路径都归到 `#/workbench`（受守卫保护）。不再有原型索引页。
- `src/composables/useToast.js` + `src/components/AppToast.vue`：顶部细加载条与行内错误条（非模态）。
  `request.js` 统一把错误转成 `ApiError { status, code, message, details }` 并提示；
  需要自行处理的请求可传 `{ silent: true }`（如 `GET /auth/me`）。
- 统一约定：错误响应 `{ error: { code, message } }`；列表 `{ total, items, page, pageSize }`
  或 `{ items }`；时间 ISO8601。

## 前端 API 客户端

视图只允许通过 `src/api/*` 访问服务端，禁止在组件里直接 `fetch`。路径集中在
`src/api/endpoints.js`，请求封装在 `src/api/request.js`。

| 模块 | 主要函数 |
| --- | --- |
| `auth.js` | `login` / `register` / `logout` / `me` |
| `projects.js` | `listProjects` / `getProject` / `createProject` / `updateProject` / `listStages` / `listMembers` / `searchMemberCandidates` / `addProjectMember` / `updateProjectMemberRole` / `removeProjectMember` / `listProjectItems` / `listProjectAuditLogs` / `listProjectDelegations` |
| `items.js` | `listItems` / `getItem` / `createItem` / `updateItem` / `blockItem` / `unblockItem` / `updateAcceptance` / `addDeliverable` / `addDependency` / `removeDependency` / `listDownstream` / `delegateItem` |
| `discussions.js` | `listDiscussions` / `createDiscussion` / `getDiscussion` / `sendMessage` / `convertDiscussion` |
| `notifications.js` | `listNotifications` / `markNotificationRead` / `markAllNotificationsRead` |
| `changes.js` | `listChanges` / `getChange` / `createChange` / `approveChange` / `reviseChange` / `rejectChange` |
| `contributions.js` | `listContributions` / `confirmContribution` / `disputeContribution` |
| `search.js` / `audit.js` | `search` / `listAuditLogs` |
| `agents.js` | `listAgents` / `getAgentCatalog` / `listProjectAgents` / `createProjectAgent` / `updateProjectAgent` / `removeProjectAgent` / `listProjectDelegations` / `acceptDelegation` / `completeDelegation` / `returnDelegation` |
| `ai.js` | `getAiSettings` / `saveAiSettings` / `testAiProvider` / `extractDiscussion` / `listAiProposals` / `listAiRuns` / `approveProposal` / `rejectProposal` / `getAiWallet` / `subscribeAiPro` |
| `canvas.js` | `getCanvas` / `createCanvasNode` / `updateCanvasLayout` / `updateCanvasNode` / `deleteCanvasNode` |
| `data.js` | `exportProject` / `downloadProjectBackup` / `restoreProjectBackup` / `restoreProjectBackupObject` |

服务端接口以 `docs/design/api-contract.md` 与 `server/` 的实现为准（路径冲突时以 `endpoints.js` 为准）。

## 页面与路由

| 路由 | 页面 | 对应需求 |
| --- | --- | --- |
| `/login` | 登录（用户名或邮箱 + 密码） | FR-01 账户与协作空间管理 |
| `/register` | 注册（姓名、用户名、可选邮箱、密码） | FR-01 |
| `/workbench` | 个人工作台 + 新建项目弹窗 | FR-02 项目管理与个人工作台 |
| `/project/:id/board` | 看板（含新建事项） | FR-03 统一工作事项管理 / FR-06 多视图 |
| `/project/:id/timeline` | 时间轴 | FR-06 多视图 · 时间轴 |
| `/project/:id/graph` | 关系图 | FR-07 任务位置与影响分析 |
| `/project/:id/list` | 事项列表（表格、筛选、分组、排序，第 4 视图） | FR-06 多视图 · 列表 |
| `/project/:id/canvas` | 自由画布（事项节点与资料卡空间化整理，第 5 视图） | FR-06 多视图 · 自由画布 |
| `/item/:itemId` | 事项详情（验收、成果、依赖、讨论、变更、贡献） | FR-03 / FR-05 / FR-08 |
| `/discussions` | 讨论与事项转化 | FR-04 团队讨论与事项转化 |
| `/agents` | AI 协作成员（AI 成员配置、委派记录与处理） | FR-13 AI 协作成员 |
| `/members` | 项目成员（检索邀请、角色调整、转让负责人、移除） | FR-01 成员与角色 |
| `/changes` | 计划变更 | FR-09 计划变更处理 |
| `/contribution` | 贡献确认 | FR-10 贡献确认与项目复盘 |
| `/search` | 搜索与通知 | FR-11 搜索与事件通知 |
| `/audit` | 操作审计与归档 | FR-12 操作审计与项目归档 |
| `/ai` | AI 任务提取（分析讨论 → 待审核事项建议、AI 设置、额度与订阅） | 付费能力（AI 任务提取，见根 README） |
| `/settings` | 设置（外观与主题、账户信息、数据导出/备份/恢复；`?section=data` 定位） | FR-12 数据可携带 |

## 目录结构

```
web/
├── index.html
├── vite.config.js          # 别名 @ → src，dev server 127.0.0.1:5175，/api 代理
├── src/
│   ├── main.js
│   ├── App.vue             # meta.bare 时无外壳，否则套 AppShell；全局 AppToast
│   ├── api/                # request/errors/endpoints/mode + 各域客户端
│   ├── composables/        # useAuth / useToast / theme
│   ├── router/index.js     # 18 条路由（hash 模式）+ 登录守卫
│   ├── router/redirect.js  # 登录回跳参数解析
│   ├── layouts/AppShell.vue
│   ├── components/         # Icon / TopBar / Sidebar / ProjectViewTabs / StatusPill / PersonAvatar / PanelBox / AppToast / HelpDialog
│   ├── styles/             # tokens.css（深色令牌）/ base.css / ui.css
│   └── views/              # 18 个页面
└── dist/                   # 构建产物
```

## 设计约定

- **深色主题**：页面 `#0e1015`、外壳 `#14171e`、卡片 `#1a1e27`，主色 `#6b8aff`；状态色见 `src/styles/tokens.css`。
- **统一外壳**：左侧栏 232px + 顶栏 64px，内容区 1208px，基准画布 1440×900。
- **状态可辨**：状态用「色点 + 文案」表达，阻塞为独立标记而非状态值。
- **字体**：中文 Noto Sans SC，数字/编号 Inter。

## 截图

`docs/design/screenshots/` 下有设计阶段的 1440×900 页面截图（演示数据环境）。
