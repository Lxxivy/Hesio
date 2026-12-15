# Hesio

面向团队协作的沟通与工作组织软件：把讨论、任务、交付、验收与反馈围绕同一件工作展开，让信息、责任与贡献可追溯。

仓库是可运行的全栈单体应用：`web/`（Vue 3 + Vite）通过同源 `/api` 接入 `server/`（Java 21 + Spring Boot 3.5 + Spring JDBC + MySQL 8），覆盖需求 v0.7 的 FR-01～FR-13 / UC-01～UC-09 业务闭环。

## 快速开始

环境要求：Node.js ≥ 20、pnpm 10+、JDK 21（`JAVA_HOME` 或 `PATH`）、MySQL 8（默认按 Windows 安装路径 `C:\Program Files\MySQL\MySQL Server 8.0\bin` 查找，可用 `HESIO_MYSQL_HOME` 覆盖）。

```bash
pnpm run setup   # 安装前端依赖（pnpm --dir web install）
pnpm run dev     # 确保本地 MySQL 就绪 → Spring Boot(:3001) + Vite(:5175)
```

打开 <http://127.0.0.1:5175>。

`pnpm run dev` 依次做三件事：

1. `scripts/dev-mysql.mjs`：若 `127.0.0.1:3307` 未监听，就用 MySQL 自带的 `mysqld.exe` 在项目内 `.runtime/mysql/data` 起一个**独立的开发实例**（不触碰系统里的 MySQL80 / 3306 服务），并幂等创建 `hesio`、`hesio_test` 两个库与 `hesio / hesio_dev` 账号；
2. `gradlew bootRun` 启动 Spring Boot 服务端（`server/`，默认端口 3001）；
3. `pnpm --dir web run dev` 启动 Vite（默认端口 5175，`/api` 代理到 3001）。

服务端每次启动会幂等执行 `server/src/main/resources/db/schema.sql` 并安装触发器（审计表只追加、依赖环路校验）。**默认不写入任何数据**（`HESIO_SEED=false`），空库启动后请先打开登录页点「注册新账号」创建账号，再在工作台点「新建项目」开始使用。只有显式设置 `HESIO_SEED=true` 时，才会在 `users` 表为空时从 `db/seed-data.json` 写入演示种子数据（自动化端到端验证会用它，正常开发与部署不需要）。

默认数据源写在 `server/src/main/resources/application.yml`：`jdbc:mysql://127.0.0.1:3307/hesio`（`useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false`），账号 `hesio / hesio_dev`。若要使用自己的 MySQL 实例，设置环境变量 `HESIO_DB_URL`、`HESIO_DB_USER`、`HESIO_DB_PASSWORD` 后再启动，例如：

```bash
HESIO_DB_URL="jdbc:mysql://127.0.0.1:3306/hesio?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false" \
HESIO_DB_USER=root HESIO_DB_PASSWORD=yourpass pnpm run dev
```

演示账号（仅当以 `HESIO_SEED=true` 启动且库为空时存在，密码均为 `demo1234`）：

| 账号 | 角色 | 说明 |
| --- | --- | --- |
| `chen` | owner | Hesio 项目负责人，审批/管理权限 |
| `zhou` | member | 事项、讨论、贡献的日常参与者 |
| `zhao` | viewer | 只读成员，写操作返回 403 |
| `wang`、`li`、`lin` | member | 其他成员 |
| `agent` | agent | AI 协作成员（「何小协」），不能登录 |

重置数据库（`hesio`）：删除该库后重启服务端即可重新建表；例如 `mysql -h 127.0.0.1 -P 3307 -u hesio -phesio_dev -e "DROP DATABASE hesio; CREATE DATABASE hesio;"`。默认（`HESIO_SEED=false`）重建后为空库；需要演示数据时再加 `HESIO_SEED=true` 启动。

## 本地开发

```bash
pnpm run dev          # 本地 MySQL + Spring Boot + Vite 一起启动
pnpm run dev:web      # 只启动前端（默认 live 模式，/api 代理到 3001）
pnpm run dev:server   # 只启动 Spring Boot（Gradle bootRun --console=plain）
node scripts/dev-mysql.mjs   # 仅确保本地 MySQL 8 开发实例就绪
```

前端统一通过 `web/src/api/*` 访问接口，视图层不直接 `fetch`；只对接真实服务端接口，不再有 mock 模式或内置演示数据。`VITE_API_BASE`（默认同源 `/api`）在 `web/src/api/mode.js` 中解析。

## 构建与测试

```bash
# 前端生产构建 → web/dist
pnpm run build:web

# 服务端可执行 jar → server/build/libs/hesio-server-1.0.0.jar
pnpm run build:server

# 两侧都构建
pnpm run build

# 对运行中的服务端做 3 请求冒烟（health → login → projects）
node scripts/smoke.mjs --url http://127.0.0.1:3001/api

# 端到端验证：重建 hesio_test 库 → 启动真实 jar（随机端口）→ 静态托管/反代 → API 契约 → FR-13 数据约束 → 四条主流程 → AI 任务提取 → 14 条路由（含 /ai、/agents）+ 设置页/顶栏交互 headless Chrome
pnpm run e2e
```

端到端验证脚本是 `scripts/verify-e2e.mjs`（`--local`、`--skip-build`、`--skip-ui`、`--api-base`、`--web-base`），最新运行结果与逐项明细见 `docs/design/verification.md`。

## 技术结构

```text
web/                               Vue 3 + Vite 前端（15 个路由页面，含 /ai AI 任务提取、/agents AI 协作成员与 /settings 设置页；统一 API 客户端，5 套外观主题）
server/
  build.gradle / gradlew*          Gradle Wrapper（Spring Boot 3.5.5、Java 21）
  src/main/java/com/hesio/
    HesioApplication.java
    api/auth|health|projects|items|discussions|changes|contributions|notifications|search|audit|agents|ai/
                                    Controller + Service（REST，全部挂 /api）
    common/                         统一错误体、会话鉴权过滤器、审计、项目访问控制、JSON/ID 小工具
    config/DatabaseInitializer.java schema.sql 幂等执行 + 触发器安装 + 种子数据
  src/main/resources/
    application.yml                 端口/数据源/会话/Cookie 配置（可用环境变量覆盖）
    db/schema.sql                   MySQL 8 表结构（23 张业务表含 6 张 ai_* 表、project_agents + schema_migrations）
    db/seed-data.json               演示种子数据
scripts/
  dev.mjs                           本地三合一启动（MySQL → Spring Boot → Vite）
  dev-mysql.mjs                     本地 MySQL 8 开发实例保障
  gradle.mjs                        跨平台调用 Gradle Wrapper
  smoke.mjs                         3 请求冒烟
  verify-e2e.mjs                    端到端验证入口
  e2e/                              API 契约、四条主流程、headless Chrome 渲染检查
docs/design/                        API 契约、验证报告、设计资料与截图
```

鉴权为自建账号（登录页自助注册 `POST /api/auth/register`，或 `HESIO_SEED=true` 时的种子账号）+ HttpOnly / SameSite=Lax Cookie Session（`hesio_session`，会话落库、7 天有效；登录页「在此设备保持登录 7 天」勾选对应 `remember` 参数，取消勾选则为浏览器会话 Cookie）；角色 `owner` / `member` / `viewer` 由服务端强校验（用例对照见 `docs/design/api-contract.md`）。所有写操作落审计表（数据库触发器禁止 UPDATE / DELETE）；错误统一 `{error:{code,message,details?}}`，分页集合统一 `{total,items,page,pageSize}`。

界面入口：右上角头像菜单 →「外观与主题」或设置页可切换 5 套主题（工单板、纸张、蓝图、冷雾、高对比）；顶栏支持 `Ctrl/⌘+K` 聚焦搜索、通知跳转定位、帮助与快捷键弹窗。

### AI 任务提取（付费能力）

左侧导航「AI 提取」（`/#/ai`）让 AI 分析项目内某条讨论的文本消息，自动提取**待审核事项建议**（标题、描述、类型 task/milestone/decision、验收标准、建议负责人、截止日期、置信度与依据）；建议只进入审核队列，**不会直接创建事项**，必须由项目负责人确认（可修改后再采纳）或驳回并填写原因。采纳后生成正式事项（带「AI 提取」标签并在描述中注明来源讨论），同时写入审计并通知负责人；驳回原因落库可追溯。

- 负责人可在页面右侧「AI 设置」中选择：**官方 AI**（平台密钥，按次消耗用量）或**自定义 API**（任意 OpenAI 兼容的 `/chat/completions` 服务：Base URL、模型、API Key）；API Key 服务端加密保存、响应只回显掩码尾号。
- **用量与订阅（演示环境为模拟支付，不接真实扣款）**：每个用户首次读取钱包赠送 20 次官方 AI 用量；开通专业版（¥39/月，演示）额度 +300 并标记套餐；每次用官方 AI 提取消耗 1 次额度，自定义 API 不消耗；每笔额度变动写入流水。
- **自动提取**：负责人可开启「自动提取新讨论」并设置总结间隔（1–1440 分钟，页面提供 15/30/60/120/360/1440 选项）；服务端定时任务（默认每 60 秒检查一次）对「有新文本消息且距上次分析已满间隔」的讨论自动发起提取并通知负责人，每个周期每个项目最多自动处理 3 条讨论。
- 权限：仅项目负责人可保存设置、测试连接、发起分析与审核建议；其他成员只读查看建议与运行记录。

相关服务端环境变量（均可在部署时覆盖）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HESIO_AI_OFFICIAL_API_KEY`（或 `DEEPSEEK_API`） | 空 | 官方 AI 密钥；未配置时页面会提示改用自定义 API |
| `HESIO_AI_OFFICIAL_BASE_URL` | `https://api.deepseek.com/v1` | 官方 AI 的 OpenAI 兼容地址 |
| `HESIO_AI_OFFICIAL_MODEL` | `deepseek-chat` | 官方 AI 模型名 |
| `HESIO_AI_FREE_CREDITS` / `HESIO_AI_PRO_CREDITS` / `HESIO_AI_PRO_PRICE` | `20` / `300` / `39` | 新用户赠送额度、专业版额度与月价（演示） |
| `HESIO_AI_SCHEDULER` / `HESIO_AI_TICK_MS` / `HESIO_AI_INITIAL_DELAY_MS` | `true` / `60000` / `20000` | 自动提取调度开关、检查间隔与启动延迟 |
| `HESIO_AI_SECRET` | `hesio-dev-ai-secret` | 自定义 API Key 的服务端加密密钥（AES-256-GCM）；生产环境请用环境变量覆盖 |
| `HESIO_AI_DEMO_CHECKOUT` | `true` | 开通专业版/续费为演示直充（不接真实支付）；设为 `false` 将拒绝模拟结算 |

AI 相关接口见 `docs/design/api-contract.md` 第 9 节（`/api/projects/:projectId/ai/*` 与 `/api/ai/wallet`）。

### AI 协作成员（FR-13 完整闭环）

左侧导航「AI 协作成员」（`/#/agents?project=…`）与事项详情右侧「AI 协作」面板构成完整的 AI 成员协作闭环：

- **配置 AI 成员（仅项目负责人）**：在成员页新增 AI 协作成员（姓名、角色头衔、职责说明、能力标签最多 8 个、可调用工具、访问权限 `project` 全部 / `analysis` 仅分析 / `readonly` 只读），可随时编辑或移除。同一项目内成员姓名唯一（忽略大小写与首尾空格），重名新增或改名会被拒绝并定位到姓名字段。新增时服务端创建 `type=agent` 用户（不可登录）并同时写入项目成员与 `project_agents` 配置；移除会解除项目成员关系并删除配置，但保留该成员的历史委派与审计记录。仍持有待接受/进行中委派的 AI 成员不可移除（`409 agent_has_active_delegations`）。
- **委派事项**：在事项详情把事项委派给某位 AI 成员（可附 ≤500 字委派说明，进入委派记录与通知）。仅 `accessScope=project` 的成员可被委派（其他范围 `403 agent_scope_denied`），同一事项不允许同时存在多条未结束委派（`409 delegation_exists`）。委派后事项负责人转为该 AI 成员并记录委派状态 `pending`。
- **接受 / 完成 / 退回**：AI 成员本人（自动化接入方）或项目 `owner`/`member` 可代为接受；接受后状态 `accepted`，完成后状态 `completed`（写审计并通知委派发出人）；待接受或已接受均可退回，退回原因写入备注并通知发出人，**事项负责人自动交还委派发出人**。状态机 `pending → accepted → completed`，`pending/accepted → returned`，终态不可再变更（非法流转 `409 invalid_delegation_status`）。
- **留痕与通知**：每次委派/接受/完成/退回都写 `agent_delegations`（保留完整历史）与只追加的审计日志；接受、完成、退回会通知发出人，新委派会通知承接的 AI 成员（成员页展示该 AI 成员的待办委派与项目内全部委派记录）。
- 接口契约见 `docs/design/api-contract.md` 第 10 节。

## 文档

- 需求：`docs/requirements/`
- 软件设计规格（SDS v1.0）：`docs/design/Hesio软件设计规格说明书v1.0.docx`
- API 契约：`docs/design/api-contract.md`
- 验证报告：`docs/design/verification.md`
- 界面设计说明与截图：`docs/design/Hesio-UI原型设计说明.md`、`docs/design/screenshots/`
- 部署手册：`docs/design/deploy.md`（Spring Boot + MySQL 8 单机部署：systemd、Nginx 反代、环境变量、备份与排障）

## 范围与非目标

- 已实现需求 v0.7 的主要业务闭环；FR-13 的 AI 协作成员支持项目负责人配置 AI 成员、事项委派、接受/完成/退回与通知/审计留痕（AI 成员本身的智能体运行时不在本系统范围内，由外部自动化通过同一套 HTTP 接口或人工代为操作）。AI 任务提取为本轮新增的付费能力：支持 OpenAI 兼容的自定义 API 与官方 DeepSeek 服务；额度/订阅/支付为演示模拟，不接真实计费与支付渠道，调度为单实例进程内定时任务。
- 不引入状态管理库、UI 组件库、WebSocket/实时推送、SSO、多租户。
- 单实例 Spring Boot + 单机 MySQL 8 部署，不面向多实例/高并发横向扩展。

## 获取项目

```bash
git clone https://github.com/Lxxivy/Hesio.git
cd Hesio
pnpm run setup
pnpm run dev
```
