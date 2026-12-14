# Hesio · Web 前端（Vue 3 + Vite）

Hesio 团队协作平台的前端，覆盖《Hesio 需求规格说明书 v0.5》中的 12 项核心功能。
12 屏均为真实 Vue 组件，默认通过 `src/api/*` 访问服务端 `/api` 接口；
也可切换到 `mock` 模式离线演示（数据来自 `src/mock/data.js`）。

## 在线访问

已部署到团队服务器，队员直接打开即可：

- http://47.118.54.204/
- https://47.118.54.204/ （Let's Encrypt IP 证书）

重新部署：`powershell -NoProfile -ExecutionPolicy Bypass -File deploy\deploy.ps1`，细节见 [`deploy/README.md`](../deploy/README.md)。

## 运行

```bash
cd web
pnpm install      # 或 npm install
pnpm dev          # http://127.0.0.1:5175
```

本地联调（默认 `live` 模式）：服务端在 `server/` 启动（默认 3001 端口），
`pnpm dev` 会把 `/api` 代理到 `VITE_API_PROXY_TARGET`（默认 `http://127.0.0.1:3001`）。
服务端未开启 CORS，因此**不要**直接把 `VITE_API_BASE` 指向 3001，走代理即可。

构建与预览：

```bash
pnpm build        # 产物在 web/dist
pnpm preview      # 预览构建产物，http://127.0.0.1:4173
```

入口为 `#/index`：原型索引页，可从任意一屏跳转。

## 接口模式（mock 开关）

复制 `web/.env.example` 为 `web/.env.local`（该文件不入库），按需修改：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `VITE_API_MODE` | `live` | `live`：请求真实 `/api`；`mock`：走 `src/api/mock.js` |
| `VITE_API_BASE` | `/api` | 请求前缀；也可设为绝对地址（如 `http://127.0.0.1:3001/api`） |
| `VITE_API_PROXY_TARGET` | `http://127.0.0.1:3001` | 仅 `pnpm dev` 的 `/api` 代理目标 |

- **live（默认）**：`web/src/api/request.js` 用 `fetch(credentials:'include')` 请求服务端，
  依赖 Cookie Session；任意接口返回 401 会清空登录态并跳转
  `#/login?redirect=<当前路由>`。
- **mock**：同一套 `src/api/*` 函数，`request()` 在 `VITE_API_MODE=mock` 时转调
  `src/api/mock.js`（基于 `src/mock/data.js` 的内存实现，支持创建/更新/审批等写操作，
  数据刷新后重置）。mock 模式默认未登录，先在登录页用演示账号
  `chen` / `demo1234` 登录（也可用 `李思远` / `周迟` / `林夏` / `王梓涵` / `zhao`，密码相同）。

构建时 `VITE_API_MODE` 会被静态替换；mock 实现会作为独立异步 chunk 保留在产物中，
live 模式运行时不加载它。

## 登录态、守卫与错误提示

- `src/composables/useAuth.js`：`ensureLoaded()` 初始化 `GET /auth/me`，暴露
  `user`、`login`、`logout`、`hasProjectRole(projectId, roles)`、`ensureProjectRole`；
  登录成功后回跳 `redirect`（hash query）或 `#/workbench`。
- `src/router/index.js` 全局前置守卫：
  - 未登录访问除 `#/login`、`#/index` 外的页面 → `#/login?redirect=<原 hash 路由>`；
  - 已登录访问 `#/login`：回跳 `redirect` 或 `#/workbench`（两种模式一致）；
  - `#/index` 是原型索引导航，始终可访问。
- `src/composables/useToast.js` + `src/components/AppToast.vue`：顶部细加载条与行内错误条
  （非模态）。`request.js` 统一把错误转成 `ApiError { status, code, message, details }` 并提示；
  需要自行处理的请求可传 `{ silent: true }`（如 `GET /auth/me`）。
- 统一约定：错误响应 `{ error: { code, message } }`；列表 `{ total, items, page, pageSize }`
  或 `{ items }`；时间 ISO8601。

## 前端 API 客户端

视图只允许通过 `src/api/*` 访问服务端，禁止在组件里直接 `fetch`。路径集中在
`src/api/endpoints.js`，请求封装在 `src/api/request.js`。

| 模块 | 主要函数 |
| --- | --- |
| `auth.js` | `login` / `logout` / `me` |
| `projects.js` | `listProjects` / `getProject` / `createProject` / `updateProject` / `listStages` / `listMembers` / `listProjectItems` / `listProjectAuditLogs` / `listProjectDelegations` |
| `items.js` | `listItems` / `getItem` / `createItem` / `updateItem` / `blockItem` / `unblockItem` / `updateAcceptance` / `addDeliverable` / `addDependency` / `removeDependency` / `listDownstream` / `delegateItem` |
| `discussions.js` | `listDiscussions` / `createDiscussion` / `getDiscussion` / `sendMessage` / `convertDiscussion` |
| `notifications.js` | `listNotifications` / `markNotificationRead` / `markAllNotificationsRead` |
| `changes.js` | `listChanges` / `getChange` / `createChange` / `approveChange` / `reviseChange` / `rejectChange` |
| `contributions.js` | `listContributions` / `confirmContribution` / `disputeContribution` |
| `search.js` / `audit.js` | `search` / `listAuditLogs` |
| `agents.js` | `listAgents` / `acceptDelegation` / `completeDelegation` / `returnDelegation` |

服务端接口以 `docs/design/api-contract.md` 与 t2/t3 的实现为准；路径冲突时以全局端点为准
（见 `endpoints.js` 顶部注释）。

## 12 屏对应关系

| 序号 | 路由 | 对应需求 |
| --- | --- | --- |
| 00 | `/index` | 原型索引（12 屏导航 + 设计说明入口） |
| 01 | `/login` | FR-01 账户与协作空间管理 |
| 02 | `/workbench` | FR-02 项目管理与个人工作台 |
| 03 | `/project/:id/board` | FR-03 统一工作事项管理 / FR-06 多视图 |
| 04 | `/project/:id/timeline` | FR-06 多视图 · 时间轴 |
| 05 | `/project/:id/graph` | FR-07 任务位置与影响分析 |
| 06 | `/item/:itemId` | FR-03 事项详情 · FR-08 执行与验收 · FR-05 资料关联 |
| 07 | `/discussions` | FR-04 团队讨论与事项转化 |
| 08 | `/changes` | FR-09 计划变更处理 |
| 09 | `/contribution` | FR-10 贡献确认与项目复盘 |
| 10 | `/search` | FR-11 搜索与事件通知 |
| 11 | `/audit` | FR-12 操作审计与项目归档 |

## 目录结构

```
web/
├── index.html
├── vite.config.js          # 别名 @ → src，dev server 127.0.0.1:5175
├── src/
│   ├── main.js
│   ├── App.vue             # meta.bare 时无外壳，否则套 AppShell；全局 AppToast
│   ├── api/                # request/errors/endpoints + 各域客户端 + mock 实现
│   ├── composables/        # useAuth / useToast / theme
│   ├── router/index.js     # 12 条路由（hash 模式）+ 登录守卫
│   ├── router/redirect.js  # 登录回跳参数解析
│   ├── layouts/AppShell.vue
│   ├── components/         # Icon / TopBar / Sidebar / StatusPill / PersonAvatar / PanelBox / AppToast
│   ├── mock/data.js        # 演示数据：项目、事项、讨论、变更、贡献、通知、审计
│   ├── styles/             # tokens.css（深色令牌）/ base.css / ui.css
│   └── views/              # 12 个页面
└── dist/                   # 构建产物
```

## 设计约定

- **深色主题**：页面 `#0e1015`、外壳 `#14171e`、卡片 `#1a1e27`，主色 `#6b8aff`；状态色见 `src/styles/tokens.css`
  （待开始 / 处理中 / 待验收 / 已完成 / 阻塞 / 草稿 / 里程碑 / 决策）。
- **统一外壳**：左侧栏 232px + 顶栏 64px，内容区 1208px，基准画布 1440×900。
- **状态可辨**：状态一律用「色点 + 文案」的 pill 表达，阻塞为独立标记而非状态值（对应全局业务规则）。
- **字体**：中文 Noto Sans SC，数字/编号 Inter（`--font-mono` 走等宽数字，避免跳动）。

## 演示数据（mock 模式）

`src/mock/data.js` 里的数据全部为虚构演示数据，围绕项目「Hesio v1.0 内测」展开：
20+ 个事项（HE-0112 … HE-0166）、24 天迭代窗口（11-08 → 12-01，今天为第 12 天）、
3 个里程碑、4 条讨论、3 条计划变更申请、贡献与审计记录。

`src/api/mock.js` 把这份数据转换成与服务端一致的 DTO，并实现了创建事项、更新状态、
验收、成果、依赖、讨论转事项、变更审批、贡献确认、通知已读、审计、AI 委派等写操作。
它只用于本地演示与前端联调兜底，不替代真实服务端校验。

## 截图

`docs/design/screenshots/` 下有 12 屏的 1440×900 截图（`00-index.png` … `11-audit.png`）。
