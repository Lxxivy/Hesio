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

## Docker 部署（推荐发给组员）

不需要安装 Java、Node.js、MySQL 或下载源码。只需要一台 **x86_64** 电脑，并已启动 Docker Desktop（Windows/macOS），或 Docker Engine + Compose v2（Linux）。运行包已经包含前端、Java 服务端和 MySQL 8.0 三个镜像，可以离线导入。

### 方式一：下载离线运行包

1. 打开 [GitHub Releases · Hesio v1.0.0](https://github.com/Lxxivy/Hesio/releases/tag/v1.0.0)，下载 `hesio-docker-1.0.0.zip` 和校验文件 `hesio-docker-1.0.0.zip.sha256`。
2. 将 ZIP **完整解压**到普通目录（不要只解压其中一部分，也不要直接在压缩预览中运行）。可用 PowerShell 校验下载的 ZIP：`(Get-FileHash .\hesio-docker-1.0.0.zip -Algorithm SHA256).Hash`，结果应与校验文件中的值一致（忽略大小写）；Linux 可执行 `sha256sum -c hesio-docker-1.0.0.zip.sha256`。
3. 进入解压后的 `hesio-docker-1.0.0` 目录。Windows 双击 `start.bat`；Linux/macOS 在终端执行：

   ```bash
   chmod +x start.sh stop.sh
   ./start.sh
   ```

   首次启动会自动导入离线镜像并等待三个服务健康，完成后访问 <http://localhost:18080/>。首次使用是空库，请在登录页点击「注册新账号」创建自己的账号；团队共用同一套服务时，成员分别注册即可。
4. 停止服务用 `stop.bat` 或 `./stop.sh`，项目和附件保存在 Docker 命名卷中，普通停止或重启不会丢失。**只有确定要清空全部数据时才执行 `docker compose down -v`。**

端口被占用时，将解压目录里的 `.env.example` 复制为 `.env`，修改 `HESIO_HTTP_PORT` 后重新运行启动脚本；数据库密码、可选 AI 配置及排错见 [DOCKER.md](DOCKER.md)。离线包内也附有中文 `README.md`。

### 方式二：从源码构建运行

```bash
pnpm install --frozen-lockfile
pnpm run build
docker compose build
docker compose up -d --wait
```

源码仓库的 Compose 会构建 `hesio-server:1.0.0` 与 `hesio-web:1.0.0`，并启动 MySQL；修改源码后需要先执行 `pnpm run build` 再重建镜像。容器职责、环境变量、数据卷与重新打包命令详见 [DOCKER.md](DOCKER.md)。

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

# 端到端验证：重建 hesio_test 库 → 启动真实 jar（随机端口）→ 静态托管/反代 → API 契约 → FR-13 数据约束 → 四条主流程 → AI 任务提取 → FR-01 成员管理 → FR-03 事项层级（HI-01～HI-03）→ FR-13 部门承接、子项指派与撤回（DP-01～DP-08）→ FR-10 贡献证据 → FR-11 通知/订阅/已读/阻塞事件与旧深链 → FR-05 项目资料库与引用 → FR-07 影响视野与等待传导 → FR-08 取消与重开（LC-01～LC-06）→ FR-09 计划版本与基线重核（PV-01～PV-05）→ FR-12 数据导出/备份/恢复 → FR-12 含附件备份包（BP-01～BP-03） → FR-12 归档只读屏障（AR-01～AR-04）与归档前结项处置（AC-01～AC-04）→ FR-17 成果附件（DF-01～DF-04，真实文件上传/下载/审计/备份边界）→ 项目日历 .ics 导出（CAL-01～CAL-02）→ 阻塞解除条件与依据（BR-01～BR-04）→ 事项列表批量编辑（BE-01～BE-05）→ 32 项 headless Chrome 页面/渲染检查（覆盖 21 条路由定义，含 /ai、/agents、/members、/departments、/contribution、/project/:id/list、/project/:id/canvas、/settings?section=data；含 UI-DELIVERABLE 成果附件、UI-ACCOUNT 账户安全、UI-PROFILE 个人资料、UI-CALENDAR 项目日历与 UI-BLOCK-RELEASE 阻塞解除条件真实浏览器全流程、UI-BATCH-EDIT 列表批量编辑）+ 设置页/顶栏/列表视图/自由画布/数据面板/项目成员页/贡献确认页交互；资料库/资料详情、影响视野、取消重开、通知与订阅、归档只读与结项处置、计划版本与变更重核、事项层级、部门承接另有专属真实浏览器脚本（如 `scripts/e2e/ui-lifecycle-checks.mjs`、`scripts/e2e/ui-closeout-checks.mjs`、`scripts/e2e/ui-archive-checks.mjs`、`scripts/e2e/ui-plan-version-checks.mjs`、`scripts/e2e/ui-departments-check.mjs`、`.runtime/ui-hierarchy-check.mjs`）
pnpm run e2e
```

端到端验证脚本是 `scripts/verify-e2e.mjs`（`--local`、`--skip-build`、`--skip-ui`、`--api-base`、`--web-base`），最新运行结果与逐项明细见 `docs/design/verification.md`。

## 技术结构

```text
web/                               Vue 3 + Vite 前端（21 个路由页面，含 /ai AI 任务提取、/agents AI 协作成员、/departments 部门承接与子事项指派、/members 项目成员、/project/:projectId/list 事项列表、/project/:projectId/resources 项目资料库、/resources/:resourceId 资料详情、/project/:projectId/canvas 自由画布与 /settings 设置页；统一 API 客户端，5 套外观主题）
server/
  build.gradle / gradlew*          Gradle Wrapper（Spring Boot 3.5.5、Java 21）
  src/main/java/com/hesio/
    HesioApplication.java
    api/auth|health|projects|items|discussions|changes|contributions|notifications|search|audit|agents|ai|canvas/
                                    Controller + Service（REST，全部挂 /api）
    common/                         统一错误体、会话鉴权过滤器、审计、项目访问控制、JSON/ID 小工具
    config/DatabaseInitializer.java schema.sql 幂等执行 + 触发器安装 + 种子数据
  src/main/resources/
    application.yml                 端口/数据源/会话/Cookie 配置（可用环境变量覆盖）
    db/schema.sql                   MySQL 8 表结构（36 张业务表，含 6 张 ai_* 表、project_agents、canvas_nodes、部门四表、item_deliverable_files 等）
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

### 事项列表视图（项目第 4 个视图）

项目页的视图切换器现有 **看板 / 时间轴 / 关系图 / 列表 / 自由画布** 五项，列表对应 `/#/project/<projectId>/list`。它是面向"查、比、批量浏览"的表格视图，与其它视图共用同一套事项数据，点开仍是同一个事项详情：

- **表格列**：事项（编号、类型徽标、标题、标签；标签超过 3 个显示 `+N`）、状态、负责人、阶段、截止日期（逾期红标 / 今天 / 未来日期 / 无截止日显示 `—`，已完成不再标逾期）、验收进度（`已完成/总数`、百分比与进度条，全部完成时进度条高亮）、依赖（前置依赖与后续依赖的编号胶囊，悬停可看标题）、验收人。
- **筛选条件写入 URL**（可收藏、可刷新、切换视图时透传）：状态快捷条（全部 / 待开始 / 处理中 / 待验收 / 已完成 / 草稿，带数量）、负责人（含「仅我负责」开关）、类型（任务 / 决策 / 里程碑）、阶段、仅看阻塞、关键词搜索（标题、编号、标签、描述，输入防抖同步到 `q`）。看板、时间轴、关系图、列表、自由画布之间切换会保留这些查询参数。
- **仅本机的展示配置**：分组（不分组 / 按阶段 / 按状态 / 按负责人）、排序（最近更新 / 截止日期近→远 / 截止日期远→近 / 状态流转 / 负责人）、行密度（舒适 / 紧凑）。三者只存 `localStorage`（键 `hesio:list-config:<projectId>`，按项目隔离、按用户浏览器保存），不写入 URL，也不影响其它视图；负数或非法值回落到默认「最近更新 / 不分组 / 舒适」。分组后组头显示数量与状态胶囊，组内仍遵守所选排序；无截止日的事项在日期排序中始终排最后。
- **行交互**：点击标题或聚焦行后按 Enter 打开事项详情；浏览器后退回到列表时保留筛选与滚动前的原查询条件；加载中、加载失败（可重试）、筛选无结果（可「清除筛选」）、空项目（负责人可「新建第一个事项」，携带 `new=1` 跳到看板并自动打开新建事项弹窗）各有独立空态。只读成员（viewer）看不到「新建事项」入口。
- 纯前端视图，未改动后端接口；顺带修复看板「仅我负责」开关此前读错查询参数、点第二次无法取消的问题。实现见 `web/src/views/ListView.vue`，视图切换器 `web/src/components/ProjectViewTabs.vue`；真实浏览器全链路回归见 `scripts/e2e/ui-checks.mjs` 的 `UI-ROUTE-15` 与 `UI-LIST`。

### 自由画布视图（项目第 5 个视图，FR-06 空间化整理）

项目页新增 **自由画布** 视图 `/#/project/<projectId>/canvas`：把工作事项和资料卡按自由位置摆在无限画布上，用于空间化地组织事项、文档与参考链接；坐标与资料卡内容按项目持久化，团队成员共享同一张画布。

- **两类节点**：`item` 事项节点引用已有工作事项（一个事项在同一项目只能放入一次），卡片实时展示编号、标题、状态胶囊、负责人、类型、截止日期与阻塞标记，点标题进入同一个事项详情；`note` 资料卡是自由文档（标题、说明、链接、六种颜色：石墨/琥珀/雾蓝/松绿/玫瑰/紫藤），只存在于画布，不进入看板/列表/依赖图，不参与阻塞与验收计算。
- **布局与业务严格分离**：拖动只 PATCH 坐标（`PATCH /api/projects/:projectId/canvas/layout`，仅提交位置变化的节点），不改变事项负责人、日期、状态、依赖等任何业务字段，也不更新事项的 `updated_at`；移出事项节点或删除资料卡都不删除事项本体，被移出的事项回到「未上画布」托盘可再次放入。
- **后端接口**（`server/src/main/java/com/hesio/api/canvas/`，详见 `docs/design/api-contract.md` 第 12 节）：`GET /api/projects/:projectId/canvas`、`POST …/canvas/nodes`、`PATCH …/canvas/layout`、`PATCH …/canvas/nodes/:nodeId`（只可编辑资料卡，事项节点 400 `canvas_item_readonly`）、`DELETE …/canvas/nodes/:nodeId`。数据表 `canvas_nodes`：坐标 0–4000、`CHECK` 约束保证节点引用正确、唯一键防同一事项重复放入、外键级联；每次创建/移动/编辑/删除写只追加审计（`target_type=canvas_node`）。成员可读写，viewer 只读，归档项目全部写入返回 `409 project_archived`。
- **页面交互**：顶部为视图切换器、项目级筛选条（负责人、类型、阶段、仅我负责、有阻塞、关键词，写入 URL `owner/type/stage/blocked/q` 并与其它视图透传）、缩放（− / + 步长 10%，范围 60%–140%，当前缩放按项目存 `localStorage` 键 `hesio:canvas-view:<projectId>`）。空画布提供「放入全部事项」「新建资料卡」；托盘展示未上画布的事项。新建/编辑资料卡在弹层中完成（标题 ≤80、说明 ≤2000、链接 ≤500、颜色）；删除资料卡与移出事项均有确认弹层并说明后果。窄屏下工具栏自适应无横向溢出。
- **回归**：`scripts/e2e/canvas-checks.mjs` 的 `CV-01`～`CV-04`（真实 HTTP + MySQL 只读断言：权限与校验、批量拖动保存幂等、事项业务字段与 `updated_at` 不变、viewer 只读、归档只读、审计留痕、约束与外键）；headless 浏览器 `UI-ROUTE-16` 与 `UI-CANVAS`；真实浏览器全流程另见 `.runtime/ui-canvas-check.mjs`（资料卡新建/编辑/删除、真实鼠标拖动落库与刷新保留、缩放、筛选、viewer/member/归档/窄屏场景，截图 `.runtime/shots/canvas-*.png`）。

### AI 任务提取（付费能力）

左侧导航「AI 提取」（`/#/ai`）让 AI 分析项目内某条讨论的文本消息，自动提取**待审核事项建议**（标题、描述、类型 task/milestone/decision/issue、验收标准、建议负责人、截止日期、置信度与依据）；建议只进入审核队列，**不会直接创建事项**，必须由项目负责人确认（可修改后再采纳）或驳回并填写原因。采纳后生成正式事项（带「AI 提取」标签并在描述中注明来源讨论），同时写入审计并通知负责人；驳回原因落库可追溯。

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

### 贡献确认与证据生命周期（FR-10）

贡献确认页（`/#/contribution?project=…`，工作台的待确认贡献卡片与「打开贡献确认」入口可进入，也可直接访问该路由）把成员的协作事实做成可核验、可追溯的证据记录：成员提交或补充佐证，负责人确认或处理异议，每次变化都带版本号与完整历史。

- **提交证据（成员 / 负责人）**：成员只能为本人提交，负责人可为项目内任一人类成员（`owner`/`member`）代提交；只读成员与 AI 协作成员不可作为贡献主体。标题 2–120 字、说明 ≤1000 字、贡献类型至少选一项（交付 / 协助 / 决策 / 复核，固定按此顺序存为中文标签与规范键 `delivery/assistance/decision/review`）、最多关联 10 个本项目事项、最多 10 条佐证（`label` 必填 ≤120，`ref` 来源标识选填 ≤300）。初始 `pending`，记录提交事件 `v1`；若由他人代提交会通知贡献成员，同时通知负责人待确认。
- **按事实生成（不调用模型）**：负责人可对指定成员或全体人类成员、成员可对本人从项目客观事实汇总草稿：本人负责且已完成的事项（交付）、本人验收通过的事项（复核）、本人发起并已批准的变更（决策）、本人在讨论中的文本发言按讨论聚合（协助）。每条事实带稳定 `ref`（`item:` / `review:` / `change:` / `discussion:`），已关联到贡献记录的事实不会重复生成，跳过原因区分「无事实」与「已被引用」；生成草稿为 `pending`、固定标题「项目事实贡献汇总」，并通知贡献成员与负责人（操作者本人除外）。
- **版本与历史**：新记录 `revision=1`，`submit` 后每次产生实际变化的操作追加一个历史事件并令 `revision+1`：`supplement`（补充佐证）、`correct`（更正字段，事件含 `changes[{field,label,from,to}]`）、`confirm` / `dispute`、`resolve`（`outcome=confirmed|pending`）。所有旧事件始终保留；补充只在原佐证后追加、不删除已有佐证（可只写原因不追加佐证）；更正按所提交的字段记录前后差异，其中佐证为整体替换（初始为现有佐证），标题、说明、类型、关联事项同理可改；更正必须给出更正原因与至少一个待更正字段，且必须实际发生变化，否则直接返回原记录且不升版、不写审计。元数据以 `meta_json`（`version:1`）保存，响应同时给出旧式 `types`（中文标签）与规范 `kinds`；种子里的历史自由文本记录仍可读，`source=legacy`、`revision=1`、无历史。
- **确认、异议与处理**：`pending` 可由负责人或成员本人确认 → `confirmed`；对 `pending` / `confirmed` 记录提出异议须填写理由 → `disputed`（同状态且备注未变的重复请求幂等）。`disputed` 记录不能直接确认，必须由负责人处理异议：选「确认贡献」→ `confirmed`，选「退回补充」→ `pending`（记录回到成员待补充）。成员只能确认、补充、更正、异议自己的记录；负责人可处理全部异议，并可确认、补充、更正任何记录；查看者只读。已确认记录被补充或更正后会回到 `pending` 重新等待确认；待确认记录被更正仍为 `pending`；有异议记录被更正仍保持 `disputed` 原备注，待负责人处理。
- **界面**：顶部项目切换、「刷新」「导出复盘」「按事实生成」「提交证据」「全部确认」；四格汇总（待确认 / 已确认 / 存在异议 / 涉及事项）与「历史可追溯 · 补充只追加佐证，更正会记录字段前后差异，处理异议全程留痕」提示；状态筛选（全部 / 待确认 / 已确认 / 有异议）与「共 N 条 · M 条佐证」。每张贡献卡展示成员、状态、标题、来源（手工提交 / 事实生成 / 历史汇总）、版本号、说明、关联事项、佐证及 `ref`、类型、提交人、更新时间、异议/确认备注、可展开的版本时间线（含更正前后值）；行内按钮按权限与状态显示「确认 / 处理异议 / 提出异议 / 补充 / 更正」，有异议期间不显示「补充」，须先由负责人处理异议。右栏为按成员汇总、复盘要点与导出当前项目贡献证据 CSV；空态与只读提示随角色变化，所有写操作期间禁用防重复，错误信息留在弹层内。`GET /api/contributions?project=` 用于页面，导出 CSV 由浏览器把当前列表全部记录生成（UTF-8 BOM、CRLF、14 列：项目、成员、标题、摘要、来源、修订、事项、类型、事实记录数、状态、备注、佐证、提交人、更新时间；每个单元格经共享 `csvText` 处理：若以 `=` `+` `-` `@`、TAB 或 CR 开头，先前置单引号中和公式，再双引号包裹并双写内部引号，详见第 11 轮）。关联事项字段补充当前可读编号 `code`；从工作台待确认行或 `?contribution=` 深链进入时会保留全部筛选、滚动到对应贡献卡并以品牌色描边高亮，定位失效或切换项目时清理，详见第 12 轮。
- **留痕与通知**：每次成功创建/补充/更正/确认/异议/处理异议写只追加审计（`target_type=contribution`，`create` / `update` / `accept` / `reject`，明细中文摘要含变更字段）。通知覆盖「贡献待确认」「贡献证据草稿已生成」「贡献异议」「贡献异议已处理」「贡献已补充 / 贡献已更正」「贡献记录已更新」等；异议通知同时提醒负责人与贡献成员，处理结果通知贡献成员。贡献接口不发通知给自己，相同标题的通知不做时间窗去重。
- **接口**（`docs/design/api-contract.md` 第 15 节，`server/src/main/java/com/hesio/api/contributions/`）：`GET /api/contributions?project=&member=&status=`、`POST /api/contributions`（201）、`POST /api/contributions/generate`、`POST /api/contributions/{id}/confirm`、`/dispute`、`/supplement`、`/correct`、`/resolve`；请求体字段与错误消息以契约为准。表 `contribution_rows` 新增 `meta_json`（幂等迁移，旧行无需回填；旧式 `types_json`/`evidence_json`/`title`/`summary` 等列保留兼容）。
- **自动化验证**：`scripts/e2e/contrib-checks.mjs` 的 `CT-01`～`CT-05`（权限与校验、事实生成与幂等、补充/更正/版本与字段差异、异议与处理状态机、持久化/审计/通知/旧种子兼容）；`scripts/e2e/contrib-ui-checks.mjs` 的 `UI-CONTRIB`（真实无头 Chrome 走完提交→生成→确认→异议→退回→成员补充更正→负责人确认→CSV 导出，并核对 API 最终版本/事件/通知）；`scripts/e2e/contribution-csv-checks.mjs` 的 `UI-CONTRIB-CSV` 另以含公式触发符、引号、逗号与换行的真实夹具和浏览器下载验证公式中和与 RFC 4180 解析，临时截图脚本与截图位于 `.runtime/`。

### 数据导出、备份与恢复（FR-12 数据可携带）

设置页新增「数据导出、备份与恢复」面板（`/#/settings?section=data`）：选择有权限的项目即可把项目资料带出 Hesio，或从完整备份恢复成一个新项目。入口只对已登录用户展示其有权限的项目，**只读成员也可导出**，完整备份与恢复有更严格的限制：

- **项目导出 JSON / 事项 CSV**（项目任意成员 owner / member / viewer）：`GET /api/projects/:projectId/export?format=json|csv`，浏览器直接下载。JSON 为 `hesio.export.v1` 业务快照：项目、阶段、成员（仅公开资料）、事项、验收、交付物、依赖、标签、讨论与消息、计划变更、贡献确认、画布节点、AI 成员配置与委派历史、部门配置与承接/指派历史；**审计日志只随 owner 的导出返回**，其他成员不含；任何导出都不含密码哈希、会话、AI API Key、AI 提取建议与钱包/额度流水。CSV 仅事项表（13 列：编号、标题、类型、状态、阶段、负责人、验收完成/总数、依赖、截止日期、是否阻塞、阻塞原因、创建时间、更新时间），UTF-8 带 BOM、CRLF 换行、字段内逗号/引号/换行按 RFC 4180 转义，对以 `= + - @` 开头的文本及公式型标题加前导单引号防表格公式注入。
- **完整备份**（仅项目负责人）：`GET /api/projects/:projectId/backup`，下载 `hesio-backup-<key>.json`，格式 `hesio.backup.v1`、`version: 1`，带 `checksum`（`data` 规范化 JSON 的 SHA-256）。包含上述全部协作数据、AI 成员配置、委派记录、部门配置、部门成员、事项承接与追加式指派历史、审计日志，并附带各集合计数摘要；不含凭证（无密码、无 API Key）。同一份数据连续备份校验和稳定，便于核对文件未被改动。
- **含附件备份包**（仅项目负责人）：`GET /api/projects/:projectId/backup-package`，下载 `hesio-backup-package-<key>.zip`（`application/zip`）。ZIP 内为 `backup.json`（`hesio.backup.package.v1`、`version: 1`）与 `attachments/<交付物ID>.bin` 文件本体；清单包含完整项目数据、审计日志、SHA-256 校验和、成果附件元数据（原名、MIME、大小、哈希、登记时间）及 `deliverableFiles` 计数，不写入物理存储键。缺失、损坏或超限的附件会明确报错而不会静默跳过。普通 JSON 备份仍只保留附件登记信息，不含文件本体。包上限 96 MB，单个附件上限 20 MB，全部附件合计上限 64 MB。
- **从备份恢复**（任意已登录的人类账号；AI 协作成员账号不可恢复）：`POST /api/projects/restore`，请求体为备份文件**原始文本**。`format`/`version`/`data`/`checksum` 全部通过校验才会在一个事务中创建**新项目**，不覆盖任何已有项目（重复恢复会再生成独立副本）；新项目编号自动追加后缀（如原 `HESIO` → `HESIO-2`、`HESIO-3`），恢复者成为新项目 owner，原 owner 若在成员中降为 member、其他成员角色保持，AI 成员按用户名重新绑定为 `type=agent` 成员并恢复 `project_agents` 配置（职责、能力、工具、访问范围），委派历史、画布坐标、讨论消息、验收与依赖等原 id 引用关系完整重建。**部门数据同样可携带**：部门、成员、承接和追加式指派历史均分配新主键并按用户名重新映射经理/执行成员/发起人等引用，保留承接与指派时点的快照；子事项在指派后被合法改挂上级不丢历史。无法映射的孤立部门记录会跳过并在 `restore.skippedDepartments` / `skippedDepartmentMembers` / `skippedDepartmentUndertakings` / `skippedDepartmentAssignments` 中逐条报告原因，恢复正常数据一一还原。**不恢复**通知、AI 提取建议/运行记录、AI 设置与密钥、钱包与额度流水；恢复本身只在新项目写一条审计（`target_type=project`，动作 `create`，说明来自备份恢复）。校验或解析失败统一返回 `400 invalid_backup`（可读消息区分空文件、非 JSON、格式/版本不支持、缺 data、校验失败），且不产生部分数据；未登录 `401`。备份文件上限 8 MB（前端读取后原样提交）。
- **从含附件备份包恢复**（任意已登录的人类账号；AI 协作成员账号不可恢复）：`POST /api/projects/restore-package`，请求体为 ZIP 文件原始字节（`application/zip`）。校验清单格式/版本/数据/校验和、ZIP 条目白名单、附件元数据（不得重复、缺失或多余）与每个文件的大小和 SHA-256 全部通过后，才在一个事务中新建项目并保存附件，不覆盖原项目，失败回滚且清理已写出的文件。新项目会分配新的项目键、事项/交付物/部门主键和随机附件存储键；成员按用户名匹配，`restore.backupPackage=true`、`restore.restored.deliverableFiles` 为新保存的附件数，`restore.skipped…` 报告跳过原因，响应同 JSON 恢复且 `aiSettingsRestored=false`。空体、伪 ZIP、重复/未知条目、越界路径、清单篡改、哈希不符等返回 `400 invalid_backup`；超过 96 MB、单附件 20 MB 或附件合计 64 MB 返回 `413 package_too_large`；未登录 `401`，AI 协作成员 `403`。
- 接口契约见 `docs/design/api-contract.md` 第 13 节；自动化验证见 `scripts/e2e/data-checks.mjs`（`DT-01`～`DT-04`：导出权限与脱敏/CSV 转义与注入防护、备份结构与校验和稳定、坏备份拒绝、同库往返恢复含成员映射与项目隔离）及 `scripts/e2e/departments-checks.mjs` 的 `DP-06`～`DP-08`（部门四表导出与备份往返、主键重映射、快照保留、合法上级改挂历史不丢、孤立/重复记录跳过报告与拒绝环/非法引用，以及撤回/重指派历史的备份恢复）；含附件 ZIP 包由 `scripts/e2e/backup-package-checks.mjs` 的 `BP-01`～`BP-03` 覆盖（权限/条目/字节与校验清单、恢复重映射到新存储键与单条审计、篡改/缺漏/多余附件及晚期失败回滚无孤儿文件），UI 端下载与恢复见 `scripts/e2e/ui-deliverable-checks.mjs` 的 `UI-DELIVERABLE`；浏览器回归见 `.runtime/ui-data-check.mjs`（截图 `.runtime/shots/data-*.png`）。
- **项目日历导出（.ics）**：同一数据面板在「导出事项 CSV」之后提供只读 `GET /api/projects/:projectId/calendar.ics` 入口，可把未取消且有合法截止日的事项导入日历应用；详见下方「项目日历 .ics 导出（第 7 轮）」。

### 项目成员管理（FR-01 成员与角色）

左侧导航「项目成员」（`/#/members?project=<projectId>`）把服务端已有的成员接口补成可操作的完整界面，项目负责人和普通成员均可进入查看（只读成员同样能看名单，但不能写入）：

- **页面内容**：顶部项目切换器（只列当前账号参与的项目）、四张统计卡（项目成员、人类成员含角色分布、只读成员、AI 协作成员）和按角色排序的成员名单（负责人 → 成员 → 只读）。每行显示头像色块、姓名、`@username`、角色徽标与加入日期；当前账号标「你」。非负责人看到说明条「你当前的角色是「成员」/「只读」，可查看成员名单；邀请成员、调整角色和移除成员仅项目负责人可操作」。右侧说明各角色权限边界、管理规则与 AI 成员入口。
- **邀请成员（仅 owner）**：弹窗输入姓名/用户名/简称/邮箱，输入防抖 280ms 调 `GET /api/projects/:id/member-candidates?q=…&limit=…`（不区分大小写的子串匹配、`%`/`_` 按字面、排除已是成员与 AI 账号），先点选候选再选角色（成员为默认、只读可选），底部确认摘要「将邀请 X（@username）加入项目，角色为 …」后才提交 `POST /api/projects/:id/members`。无结果、加载失败、空白关键词各有提示；成功后刷新名单并 toast。角色权限差异以服务端为准。
- **调整角色与转让负责人（仅 owner）**：对成员可在「成员 / 只读」间即时切换（`PATCH /api/projects/:id/members/:userId`，角色未变化、目标为原负责人等由服务端拒绝并提示）。「转让负责人」弹出二次确认，说明自己将变为普通成员、对方成为唯一负责人；确认后以新负责人身份继续操作（`role=owner` 请求原子完成：新 owner、原 owner 降为 member、`projects.owner_id` 更新并写审计）。当前负责人和 AI 成员行不显示角色切换/转让/移除按钮。
- **移除成员（仅 owner）**：确认弹窗说明移除后对方将无法再查看本项目、其项目访问权限立即撤销，历史操作审计与已创建的事项/讨论保留，之后可重新邀请；成功后名单、统计与当前账号即时更新（`DELETE /api/projects/:id/members/:userId`）。移除后账号仍存在，可被重新邀请。
- **AI 协作成员在名单中只读展示**：带「AI 协作成员」标签与「在 AI 协作中管理」入口跳转 `/#/agents?project=…`。服务端对成员接口硬化：目标是 AI 账号（`type=agent`）时一律 `400` 拒绝邀请/改角色/移除（提示改用「AI 协作」页），不产生孤立画像；成员候选只含人类账号。AI 成员只能通过 FR-13 的 AI 协作接口增删改。
- **接口**（`docs/design/api-contract.md` 第 14 节）：`GET /api/projects/:projectId/members`、`GET /api/projects/:projectId/member-candidates?q=&limit=`、`POST /api/projects/:projectId/members`、`PATCH /api/projects/:projectId/members/:userId`、`DELETE /api/projects/:projectId/members/:userId`；写操作仅项目负责人，每次成功写一条只追加审计（新增成员 / 变更成员角色 / 移除成员），失败尝试不写审计；负责人唯一性、不能移除或直接降级负责人、AI 成员隔离均由服务端强校验。
- **自动化验证**：`scripts/e2e/members-checks.mjs` 的 `MB-01`～`MB-06`（候选检索、邀请与角色权限、角色变更与转让、移除与重新邀请、AI 成员隔离、审计与不变量）；`scripts/e2e/ui-checks.mjs` 的 `UI-ROUTE-18` 与成员页浏览器全流程（`.runtime/ui-members-check.mjs`，截图 `.runtime/shots/members-*.png`）。

### 搜索与事件通知（FR-11 通知中心、已读管理与订阅）

搜索页（`/#/search`）右侧补全「事件与通知」中心与「通知订阅」面板；搜索本身继续由服务端按项目权限过滤，通知从生成到读取均按当前用户隔离：

- **六类事件与分发**：`assign` 事项指派（新负责人不是操作人且负责人变更）、`review` 验收与审核（验收通过/驳回、AI 提取出待审核事项的负责人提醒）、`mention` 讨论 @ 提及（识别项目成员的姓名/简称并去重）、`change` 计划变更（待审批、需修改/驳回、审批生效通知受影响及下游事项的负责人）、`system` 协作动态（AI 委派接受/完成/退回，贡献待确认、补充/更正、异议与处理结果）、`blocked` 阻塞提醒（登记阻塞带原因/解除阻塞）。通知携带 `projectId`，只向项目当前成员且未关闭该类型订阅的接收人落库；接收人非成员或关闭订阅时跳过通知写入，事项、验收、阻塞、讨论等业务仍正常成功并保持原响应。
- **已读管理与业务跳转**：通知按未读优先、时间倒序展示标题、详情、类型中文标签与时间；未读徽标与「全部 / 未读 N」切换、按类型下拉筛选；点击通知先标记已读（不改变事项状态），再跳转 `linkTo` 指向的事项、讨论、变更、AI 待审核或贡献页面；已读行提供「标为未读」，「全部已读」清零当前用户未读。重复标已读/未读幂等，只能操作自己的通知，`GET` 返回 `{ items, unread }`。
- **通知订阅（按「当前成员 × 项目 × 事件类型」）**：每个参与项目（含归档，标注「已归档」）独立保存六类开关，缺省全开；关闭某类后该项目不再为该用户生成这类新通知，**历史通知保留**且可读/可操作；恢复开启后仅后续新事件送达。面板显示项目与角色、六类开关的中文名与说明、「已同步 / 有未保存更改」状态、保存后暂停类数与上次保存时间；修改后可「保存订阅」或「撤销更改」，前端提交当前项目六类开关的完整布尔值（服务端支持仅提交部分类型的增量更新）、保存中禁用防重复，失败显示错误并保留草稿；非项目成员不能读取该项目订阅条目（登录用户的目录只列出其参与的项目），不能写入该项目的订阅（`404`）。重复标题/类型/链接在 60 秒内去重（委派、贡献事件、AI 调度触发等显式关闭去重窗）；旧通知 `project_id IS NULL` 仍可读、可标记。
- **旧深链兼容**：历史通知或书签的 `#/changes/:id`、`#/discussions/:id` 不再依赖调用方附带 `?project=`；`ChangeRequestView` / `DiscussionsView` 在挂载及同页参数变化时以 id 反查所属项目，规范化为 `#/changes?project=…&change=…` 或 `#/discussions?project=…&discussion=…` 后再加载详情，未知 id 与失败有错误态；既有 `/items/:id` 兼容路由保留。
- **接口**（`docs/design/api-contract.md` 第 16 节）：`GET /api/notifications?unread=1&kind=&projectId=&limit=`（`limit` 1～100，默认 50；未知 `kind`、`limit` 非法返回 `400 validation_error`）、`POST /api/notifications/:id/read`、`POST /api/notifications/:id/unread`、`POST /api/notifications/read-all`、`GET /api/notifications/subscriptions`（事件目录 + 当前用户项目订阅）、`PUT /api/notifications/subscriptions/:projectId`（`{ kinds: { assign?, review?, mention?, change?, system?, blocked? } }`，非空对象、仅接受六类布尔值、先整体校验后原子写入，未提交类型保持不变）。`notifications.project_id` 列与 `notification_subscriptions` 表由 `DatabaseInitializer` 幂等创建/迁移，旧库无需重建；通知与订阅不参加 FR-12 导出/备份/恢复。
- **自动化验证**：`scripts/e2e/notif-checks.mjs` 的 `NF-01`～`NF-06`（生产者与 DTO/项目归属/去重、已读与未读/筛选/越权/旧行兼容、订阅目录与默认全开/校验原子性/部分更新持久化、退订抑制真实分发与恢复送达/业务不失败、成员移出后项目筛选与历史隔离及新 @ 不再送达/订阅不可写、登记及解除阻塞通知与退订/恢复）；真实无头 Chrome 专项 `.runtime/ui-notif-check.mjs` 的 97 项断言覆盖未读徽标、五条代表通知可见（指派/提及/变更/阻塞/解除）、筛选/标已读/标未读/全部已读、订阅默认全开与保存/撤销/重新开启、运行时业务操作触发新的阻塞/解除与退订抑制、旧链接整页与同页参数变化的规范化、无控制台异常。临时测试账号、项目、通知与浏览器资料已清理；追加式审计日志按设计保留。

### 项目资料库（FR-05 项目知识沉淀与引用）

每个项目的第 6 个页签 **项目资料**（`/#/project/:projectId/resources`，资料详情 `/#/resources/:resourceId`）把规范文档、决策记录与交付成果收进项目，并可用一条无向关联把资料引用到事项或其他资料；入口、接口与搜索结果都按项目成员身份和角色校验，**归档项目、只读成员仍可阅读但不能写入**。

- **资料与列表**：三类 `kind`——`doc` 文档、`decision` 决策记录、`outcome` 成果；字段为标题（必填，最多 200 字符）、摘要（500）、正文（20,000）、来源/出处（500），自动记录创建者与创建/更新时间，打开资料无需重读项目列表。列表按更新时间倒序，支持类型页签（带全会话计数）、关键词检索（标题/摘要/正文/来源，通配符按字面匹配，最长 100 字符）与刷新；`kind` 保留在 URL，空库/筛选无结果/只读空库有独立引导与清除筛选入口；无摘要卡片有占位说明。超长列表最多返回 50 条。
- **新建、编辑、删除**：新建与编辑共用表单弹层，类型、标题、摘要、正文、来源可编辑；标题与类型同时在服务端与客户端校验；保存后即时更新页面并保留当前筛选。删除需二次确认，说明会移除引用且不可恢复；删除资料会级联清理它作为来源或目标的全部关联，但**不会删除关联的事项或另一端资料**；成功后返回资料库。每次新建/编辑/删除落一条追加式审计（`resource` 目标、`create/update/delete`，带前后快照差异）。
- **引用与双向关联**：在资料详情「引用与关联」中可把资料引用到本项目事项（一个事项可被多份资料引用，并记录使用上下文）或关联到本项目另一份资料（资料之间是一条无向边，任意一端详情都展示对端及上下文）。同一目标重复关联返回 `409 link_exists`；不能关联自身、跨项目对象或不存在的对象；解除引用只删除这条关联，保留资料与事项本体。事项详情也提供该事项的引用资料列表。关联/解除当前记在资料的 `update` 审计差异中。
- **归档与兼容**：项目归档后资料、引用和详情继续可读，界面显示「归档只读」，所有写入返回 `409 project_archived`；解除归档后恢复可写。FR-12 项目导出/完整备份已包含资料与引用，恢复为新项目时重建关联并重映射创建者、负责人，不产生跨项目悬空引用；全局搜索纳入有权限查看的资料；`GET /api/notifications` 等既有行为不受影响。
- **接口**（`docs/design/api-contract.md` 第 17 节）：`GET/POST /api/projects/:projectId/resources`、`GET/PATCH/DELETE /api/resources/:resourceId`、`POST /api/resources/:resourceId/links`、`DELETE /api/resource-links/:linkId`、`GET /api/items/:itemId/resources`。数据来自既有的 `resources` 与 `resource_links` 表，无需新增迁移。
- **自动化验证**：`scripts/e2e/resources-checks.mjs` 的 `RS-01`～`RS-05` 覆盖资料 CRUD/校验与审计、只读与非成员隔离及归档、事项/资料双向关联与级联、全局搜索和 FR-12 备份恢复；全量 `verify-e2e` 共 189 项全部通过。真实 Chrome 专项脚本（`.runtime/ui-res-check.mjs`，89 项断言）覆盖空库→新建→筛选/搜索→编辑→双向引用/解除→删除→归档/解档→只读观察者与浏览器控制台零异常；证据见 `docs/design/verification.md`。

### 影响视野与等待传导（FR-07 事项位置与影响分析）

关系图页（`/#/project/:id/graph`）在既有依赖图之上增加「影响分析」侧栏和等待对象登记，把静态上下游变成可执行的阻塞、传导与排期判断；所有成员（含只读）可看，写入沿用事项的负责人/成员权限校验。

- **只读影响接口**：`GET /api/items/:itemId/impact` 实时计算同一项目内的上游/下游闭包、最长下游路径、等待前置/等待下游、下游瓶颈热点与排期传导；不跨项目、不把自身算作上下游，结果按事项编号稳定排序。没有有效 `dueDate`（空、非法或补位为零日期）一律按未排期处理，不参与日期比较；已完成事项不阻塞下游，焦点已完成时不再报告下游时间冲突。
- **阻塞等待对象**：登记阻塞 `POST /api/items/:itemId/block` 新增可选 `waitingOn`（≤200 字符，裁掉首尾空白；空串存 `NULL`），`waiting_on` 列由 `schema.sql` 与 `DatabaseInitializer` 幂等补列；解除阻塞或重新登记时清空/替换。事项 DTO 与影响分析带等待对象，事项详情和影响分析侧栏展示；审计记录增加 `waitingOn` 前后值；不影响既有 `reason` 必填、权限校验与阻塞/解除通知。
- **传递与热点的严谨语义**：「等待前置」仅指直接前置中未完成项；「等待下游」仅指未完成直接下游且受当前事项未完成影响。下游热点只在 `downstream` 闭包内识别：已登记阻塞、至少两个受焦点影响的直接前置汇合、或直接下游数不少于 2 的多路分支；每个热点给出 `kinds/evidence` 及受影响前置数、直接下游数、可达下游数，不把无关上游纳入影响范围。
- **排期传导只作证据提示**：仅比较已登记日期与依赖方向，状态为 `conflict`（下游计划早于未完成焦点，给出提前天数列表）、`undetermined`（焦点无日期或存在未排期未完成下游）、`ordered`（下游均有日期且不早于焦点）、`clear`（下游均已无未完成项）或 `done`；同日不算冲突；逾期未完成会在摘要中提示，但 `ordered` 也明确注明未估算工期与资源产能，不承诺交付可行。
- **界面**：关系图工具栏可按焦点事项筛选、一键「聚焦我的任务」（在本人负责的非里程碑事项中依次按已登记阻塞、未完成优先，再按编号选取；当前焦点属于本人时高亮），保留两层/一层与上下游图。侧栏依次展示影响分析（阶段、前置、直接/可达下游、最长下游跳数、里程碑风险、关键路径）、当前阻塞（原因与等待对象）、阻塞与等待传导（可点击进入事项）、排期传导（冲突/未排期列表与摘要）、瓶颈与风险热点；支持加载占位、失败提示与重试。事项详情阻塞表单增加可选等待对象并回显。
- **接口与自动化**：契约见 `docs/design/api-contract.md` 第 18 节。`scripts/e2e/impact-checks.mjs` 的 `IM-01`～`IM-05` 覆盖权限、闭包/最长路径/等待传导、三类热点、全部排期状态边界、`waitingOn` 持久化/审计/校验；全量 `verify-e2e` 共 189 项全部通过。真实无头 Chrome 专项（`.runtime/ui-impact-check.mjs`，23 项断言与 3 张截图）覆盖焦点下拉与 URL 保持、聚焦我的任务、只读/窄屏布局、阻塞与等待对象回显、传导与排期/热点面板、热点深链进入详情以及浏览器零控制台异常。

### 事项取消、重开与只读生命周期（FR-08）

事项不再只能单向推进或删除：未开始/进行中的事项可带原因取消并进入终态只读，已完成事项可带原因重开返工。取消/重开是独立业务动作，不删除历史、不绕过权限、不修改归档保护。

- **取消与下游处置** `POST /api/items/:itemId/cancel`（`reason` 必填，去首尾空白后 1～500 字；`downstreamAction` 可选 `detach` 默认 / `retain`）。仅项目写角色（`owner`/`member`）可操作，只读成员 `403`、非成员 `403`、未登录 `401`；仅 `todo`/`doing` 可取消，其它状态 `409 invalid_transition`。取消置 `status=cancelled`、`cancel_reason`、`cancelled_at`、`cancelled_by`，清空阻塞快照 `blocked/block_reason/waiting_on` 并清空旧 `reopened_at`，保留验收条件、交付物、讨论、贡献与通知等历史。`detach` 删除直接下游指向当前事项的依赖边，使下游不再被已取消事项阻塞；`retain` 显式保留历史依赖边，此时下游 `dependenciesMet=false` 且 `unmetDependencies` 指向已取消前置，必须先移除这条依赖才能开始。响应为标准事项 DTO 加上 `downstreamAction`、`dependenciesDetached`（实际删除边数）与 `affectedDownstream`（取消前直接下游的 `id/code/title/status/ownerId`）。
- **取消后终态只读，重开只能用于已完成**：`cancelled` 事项拒绝编辑、状态推进、阻塞/解除阻塞、追加交付物、调整验收、增加依赖等写操作（`409 invalid_transition`）；新增依赖时（创建或 `POST /api/items/:itemId/dependencies`）也拒绝把已取消事项作为前置（`409 invalid_transition`「已取消的事项不能作为新的前置依赖」），但下游可移除保留的旧依赖边。`POST /api/items/:itemId/reopen` 仅 `done → todo`，`reason` 同样必填 1～500 字，其它状态返回 `409 invalid_transition`；重开清空取消与阻塞快照、写入最新 `reopened_at`，保留验收条件与交付物，不删除依赖关系。响应附带重算后的 `dependenciesMet`/`unmetDependencies` 与 `affectedDownstream`；不会擅自改写下游状态，下游若仍依赖被重开的上游则重新变为前置未满足，必须先等上游再次完成。可多次重开并再次完成，最近一次 `reopened_at` 保留在事项上，完整历史由追加式审计保留。
- **权限、参数与归档边界**：请求体缺省、`reason` 为 null/数字/空白或超 500 字、`downstreamAction` 非法枚举均返回 `400 validation_error`，`details[].path` 指向 `reason` 或 `downstreamAction`，且不改变事项状态或写审计。归档项目上取消/重开统一返回 `409 project_archived`，不写状态或审计；解除归档后按原权限恢复。
- **审计、通知与下游读取**：取消/重开分别追加 `action=cancel` / `reopen`、`targetType=item` 的审计，含前后快照（`status/blocked/waitingOn` 等）与 `extra.reason`、处置/重算结果和受影响下游；失败不产生审计。成功取消/重开以 `change` 语义通知事项负责人、验收人及受影响直接下游的负责人（去重并排除操作者本人），标题为「事项已取消：<编号>」/「事项已重开：<编号>」，详情说明原因与影响、链接 `/items/<id>`；不向被退订或非成员分发。已取消事项仍可通过事项列表 `status=cancelled` 筛选和搜索找到；FR-12 JSON 导出保留 `cancel_reason/cancelled_at/cancelled_by/reopened_at` 与审计历史，CSV 输出 `cancelled` 且「是否阻塞」为否；重开并再次完成后搜索返回最新状态。
- **界面**：事项详情在具备项目写权限且非归档时，按状态显示「取消事项」（待开始/进行中）或「重开事项」（已完成），`cancelled` 隐藏一律写操作并展示「已取消 · 只读」、验收只读、取消原因/操作者/时间横幅，阻塞登记、验收勾选、交付物、变更、委派等入口随之关闭；只读成员、非成员和归档视图不显示取消/重开按钮。取消确认弹层（`role=dialog`）必填原因、单选用 `detach`（默认）或 `retain`，空原因内联拦截、失败保留输入；重开弹层必填原因，空值同样拦截。重开/保留依赖后的未满足前置在详情显示警示，不自动进入处理中；看板设置只读「已取消」列，列表/时间轴/关系图/画布/工作台同步展示取消状态且不提供越级操作。归档、导出、成员邀请等既有规则继续生效。
- **契约与自动化**：接口、字段、错误和迁移见 `docs/design/api-contract.md` 第 21 节，界面细节见 `docs/design/Hesio-UI原型设计说明.md` 第 9.12 节。`scripts/e2e/lifecycle-checks.mjs` 的 `LC-01`～`LC-06` 覆盖 doing/todo 取消与阻塞清理、detach/retain、下游新依赖拒绝与旧边移除、权限/参数/非法流转、归档保护、取消/重开审计与通知、reopen 依赖重算与重复执行、`blocked` 订阅的抑制/恢复、搜索/导出/CSV；已接入 `verify-e2e`，全量 189 项全部通过。真实无头 Chrome 专项 `scripts/e2e/ui-lifecycle-checks.mjs` 在隔离临时账号/项目上以真实表单登录和 DOM 交互验证 28 项断言（取消/重开弹层空值拦截、默认 detach、retain、只读验收不可点、warning 横幅、viewer 无写按钮、运行时零异常）并输出 7 张截图到 `.runtime/shots/lifecycle-*.png`；脚本不并入 `verify-e2e` 自动计数。

### 计划变更申请、审批、基线重核与计划版本（FR-09）

计划变更沿用「先申请、后生效」：申请只记录待审批的调整，项目负责人或指定审批人批准后才写入事项，并在同一事务内冻结一份可回看的计划版本；批准后的快照不随事项继续编辑而改变。

- **计划版本快照**：新表 `plan_versions` 以 `(project_id, version)` 唯一保存每次批准后的完整项目计划快照与摘要。版本号按项目从 `1` 递增；`snapshot` 为项目全部事项按编号、ID 稳定排序的数组，每项含 `id/code/title/type/status/stageId/ownerId/reviewerId/dueDate/startDay/endDay/dependsOn`（依赖 ID 升序）；`summary` 记录 `changeRequestId`、变更编号/标题、本次应用的事项 ID 列表、新增与移除的依赖边及快照事项总数。首次批准前 `currentVersion=0`，不补造历史版本；升级后的老项目从首次新批准开始生成 `v1`。待审批、退回要求修改、驳回均不生成版本，批准人/时间随快照保存。
- **发起与基线校验**：`POST /api/changes` 的项目写角色可在 `items[]` 中申请调整 `status/stageId/ownerId/dueDate/startDay/endDay`，并可用 `dependsOnItemIds` 声明该事项完整的期望前置依赖集合（非增量；例如 `[]` 表示清空）。申请时在事务锁内记录 `baselineVersion=当前计划版本`、`before` 当前快照与 `after` 合并后的快照。提交时统一校验负责人必须为项目成员、阶段属于项目、依赖属于同一项目且不能自依赖；不能新增已取消前置（旧依赖保留可继续存在），合并本次多事项调整后的完整依赖图若有环返回 `409 dependency_cycle`。校验失败不创建申请、不写审计。
- **基线陈旧与批准拦截**：变更 DTO 增加 `baselineVersion`（历史申请可为 `null`）、`appliedVersion`、`currentVersion` 与 `baselineReview:{legacy,pending,stale,baselineVersion,currentVersion,differences[]}`。`stale` 只在待审批且基线版本落后于当前计划时成立；版本差异项 `field="planVersion"`，事项新增/删除或字段变化逐项给出 `itemId/code/title/field/before/current`（依赖按集合比较）。批准陈旧申请返回 `409 plan_baseline_changed`「计划基线已变化，请先重新核对变更差异」，`error.details` 带基线/当前版本与差异清单，事务回滚、不应用任何事项、不生成版本。历史 `baseline_version=NULL` 的申请按兼容申请处理，不参与陈旧拦截。批准前还会再次验证完整目标依赖图；直接编辑不递增计划版本，但是否陈旧按冻结快照内容比对，避免仅看版本号漏判。
- **重新核对申请（rebase）**：`POST /api/changes/{changeId}/rebase` 仅待审批申请的申请人或项目 owner 可调用（其它写成员 `403`；已处理申请 `409`）；保留原申请对每项的调整意图（新负责人、新阶段、日期、依赖集合等），不把审批期间他人对事项的改动合并进申请目标，而是在项目锁内按最新计划重新计算 `before/after`、差异、影响摘要与 `baselineVersion=currentVersion`。涉及事项已不存在返回 `409 plan_baseline_changed`。成功不新增申请、不改变审批人设置、不递增版本号；写 `action="update"`、`targetType="change_request"` 的重新核对审计并返回最新 DTO。批准时才一次性写回字段并替换依赖边，逐条新增/移除依赖写审计，再生成下一版本并更新申请为 `approved`、`appliedVersion=新版本`。
- **版本历史与界面**：`GET /api/projects/:projectId/plan-versions` 对所有可读项目角色开放（非成员 `403`），返回 `{currentVersion,total,versions[]}`，按版本倒序；每条含 `id/projectId/version/changeRequestId/changeCode/changeTitle/summary/snapshot/createdBy/createdAt`，历史快照只读。计划变更页在详情顶部展示当前计划版本、申请基线/已应用版本及一致/陈旧状态；陈旧时展示版本与事项字段差异、提醒并给申请人/owner 提供「按当前计划重新核对」按钮，其他写成员仅见等待提示；历史申请不伪造基线。页面下方提供版本历史列表，可展开每个版本的快照摘要、受影响事项、时间轴与依赖增删标签、创建人和时间。发起申请时会先读取每个目标事项的已有前置并展示为「已有」标签，可追加或移除前置，提交编辑后的完整前置集合（全部移除提交空集合），批准后才生效并记入新版本摘要。
- **契约、迁移与自动化**：本节端点为 `GET /api/projects/{projectId}/plan-versions`、`POST /api/changes/{changeId}/rebase`，完整字段、错误与审计见 `docs/design/api-contract.md` 第 22 节；`schema.sql` 与 `DatabaseInitializer` 幂等补 `change_requests.baseline_version/applied_version` 和 `plan_versions` 表，旧申请不重写。`scripts/e2e/plan-version-checks.mjs`（`PV-01`～`PV-05`）覆盖版本空态与创建基线、批准 v1 快照冻结、陈旧 409 及 owner rebase、退回不升版、基线一致后批准等；已接入 `verify-e2e`。真实无头 Chrome 专项 `scripts/e2e/ui-plan-version-checks.mjs` 在隔离账号/项目上以真实登录与界面操作执行 36 项断言：依赖构建器（含保留原前置追加、仅移除已有前置两种编辑）、版本条、差异提示、member 只读/owner 重核、v1/v2 快照冻结、退回后不升版及零控制台异常，输出 12 张截图 `.runtime/shots/plan-version-*.png`；该 UI 专项不并入 `verify-e2e` 自动计数。

### 归档只读屏障、归档/解除归档与归档前结项处置（FR-12 项目归档）

归档不是前端隐藏按钮，而是由服务端对已归档项目中原本具备写权限的业务操作统一返回 `409 project_archived`（原有 `401/403/400/404` 权限与校验边界不放宽）；历史事项、资料、画布、讨论、变更、贡献、成员、AI 设置与审计记录原样保留，所有可读角色仍可只读查阅。

- **归档与解除归档**：沿用 `PATCH /api/projects/:projectId`，仅项目负责人可操作。归档请求只允许 `status: "archived"` 与可选 `closeout`，不能夹带改名、改负责人等其他修改；已归档项目只接受唯一字段的 `{"status":"active"}` 解除归档，不能借解除归档夹带修改。重复归档/重复解除等非法状态迁移按服务端校验拒绝。归档成功写 `archive` 审计、解除归档写 `update` 审计，不会删除原有任何记录。
- **结项阻断项与预检**：归档前必须审结的阻断项为项目内全部未完成事项（`status <> 'done'`，含草稿/待办/进行中/待验收，被阻塞事项仍按未完成计一次）及全部待验收或被驳回待整改的交付物（`submitted`/`rejected`）。`GET /api/projects/:projectId/archive-check` 仅负责人可读且不产生任何写入，返回阻断项（编号、标题、原状态、负责人、所属阶段/事项、是否阻塞等）、可作跟进人的项目写角色成员（含 AI 协作成员）、当前可归档标志及最近一次归档的结项处置记录。已完成事项、草稿/已通过交付物不阻断归档。
- **逐项处置与原子校验**：存在阻断项时，归档请求必须附 `closeout: { note?, resolutions[] }`，每个阻断项恰好一条处置：`kind` 为 `item`/`deliverable`、`id` 为阻断项、`disposition` 为 `carry_over`（后续跟进，必填项目内 owner/member 或 AI 成员的 `followUpOwnerId`）或 `waived`（不再推进，不得指定跟进人），并填 1～500 字的必填处置说明；整体结项说明可选、≤1000 字。漏项、重复、未知项、非法处置/跟进人、空/超长说明、类型错误、夹带项目字段或零阻断项却提交明细都在写入前汇总为 `400 validation_error`（`details[].path` 指向具体字段），不产生半条记录、不改状态、不写审计或通知。无阻断项时省略清单即可直接归档。
- **处置记录与追加留痕**：成功归档在同一事务内新增 `project_archive_records`（归档人、时间、整体说明）与 `project_archive_resolutions`（冻结每项 `kind/id/code/title/status` 原状态快照、处置方式、说明、跟进人 ID/姓名），再置项目为 `archived` 并追加包含逐项处置、统计和 `archiveRecordId` 的 `archive` 审计。处置只是交接/放弃的说明，**不会改写事项或交付物状态，也不会自动新建事项、派工或发通知**。再次归档追加新记录，旧记录永不被修改或删除；解除归档保留历史记录并恢复协作。预检的 `latestRecord` 返回最近一次归档的处置记录。
- **服务端冻结范围**：`ProjectAccessService` 增加归档检查，`ProjectsService`、`ItemsService`、`AgentsController`、`AiController`、`AiExtractionService`、`ChangesController`、`ContributionsController`、`DiscussionsController` 等写路径统一执行。归档期间事项增删改/验收/成果/依赖/阻塞、资料与资料引用、画布节点、讨论与转化、计划变更申请与审批、贡献提交/更正/生成/确认/异议处理、成员邀请/角色/移除/转让、AI 成员与委派、AI 设置/额度/提取及后台自动提取调度均被冻结（自动调度直接跳过归档项目，不调用模型、不消耗额度、不生成提案或通知）。
- **不冻结的账户级操作**：个人通知已读/退回未读/全部已读、通知订阅开关与账户级钱包查询仍可用；它们不属于项目内容修改。所有读取、搜索、审计查询、导出及完整备份仍按原有角色与权限工作。归档保护不接受客户端伪造的角色或 `archived` 状态绕过。
- **界面**：审计与归档页为负责人提供归档结项弹层：进入时预检并显示「N 项需在归档前处置」、已处置进度与逐项说明，按事项/交付物着色标注原状态，选择后续跟进才显示跟进人选择，填写必填说明后计入已处置；全部有效处置前「确认归档」保持禁用，预检失败可重试。已归档项目卡片提供「结项处置记录」查看器，展示归档人/时间、阻断项/后续跟进/不再推进数量、整体说明及逐项原状态、跟进人和说明；「解除归档」仍走二次确认。项目各工作视图统一展示归档只读提示条，并按全局状态隐藏或禁用新建、编辑、验收、阻塞、交付、依赖、委派、成员管理、资料写入口等；解除归档并刷新后恢复可写控件，服务端仍是最终校验方。
- **契约与验证**：接口、校验路径与数据模型见 `docs/design/api-contract.md` 第 19、20 节。`scripts/e2e/archive-checks.mjs`（`AR-01`～`AR-04`）覆盖归档/解档权限与审计、全业务域冻结与数据不变、账户级操作可用、被拒写请求无通知/审计副作用及解档恢复；新增 `scripts/e2e/archive-closeout-checks.mjs`（`AC-01`～`AC-04`）覆盖预检范围与角色、全部非法清单零落库零审计、含 AI 跟进人的混合合法处置与记录快照、解档保留与再次归档追加。全量 `verify-e2e` 共 189 项全部通过（含 4 项 AC）。真实无头 Chrome 独立回归：`scripts/e2e/ui-closeout-checks.mjs` 49 项断言覆盖逐项处置、禁用与进度、归档确认、toast、只读与记录弹窗；`scripts/e2e/ui-archive-checks.mjs` 更新后 62 项断言覆盖含交付物阻断项的归档处置、只读横幅/写入口隐藏、成员无归档权限、解档恢复，均零控制台异常。
- **范围说明**：结项处置是归档时点的说明与交接留痕，不是任务验收或自动转派；不自动创建后续事项、不催办、不提供处置审批或归档记录导出接口。没有阻断项时仍可直接归档；归档后若需继续协作，由负责人先解除归档。完整设计细节与界面说明分别见 API 契约第 20 节和 UI 设计说明第 9.11 节。

### 事项层级与分解（FR-03 事项分解与归属关系）

事项支持单父级的上下级分解，用来回答「这件事属于哪项工作、它拆成了哪些直接子事项」；它是独立的组织关系，不会篡改原有依赖、阻塞、验收或排期语义。

- **建模与读模型**：`items.parent_id` 可空，顶层事项为 `null`；每个事项至多一个直接上级，可有多个直接子事项，子树层级不设硬编码深度。事项 DTO 在创建、详情、列表及导出中增加 `parentId` 与 `parent: {id, code, title, status, type} | null`，`children` 仅列直接子事项（`{id, code, title, status, type}` 按 position/code 排序），不把孙级扁平塞入。`parent` 由实时关联查询得到，上级更名或状态变化后，下级 DTO 立即可见最新值；下级关系只用于组织分解，不伪造 `downstream`、不改变 `dependenciesMet`，也不因父事项完成而自动视为下级完成。只读成员可读同一份层级，非成员 `403`。
- **创建、移动与约束**：`POST /api/items` 可选 `parentId`，`PATCH /api/items/:itemId` 可传 `parentId` 改挂或传 `null` 解除上级（省略该字段保持原值，空串非法）。上级必须存在、属于同一项目、非空且不超过 64 字符，空串/不存在/跨项目返回 `400 validation_error`（`details.path=parentId`）；把事项自己、直接或跨层后代设为上级返回 `409 hierarchy_cycle`。所有合法写角色（owner/member）可为已有事项/新建/移动子树，只读 viewer 与非成员 `403`；移动只改当前事项的直接上级，子树中的下级继续跟随。被拒绝的环或跨项目挂接无落库、无审计副作用。归档项目沿用统一的 `409 project_archived` 写屏障。
- **删除、审计与数据可携带**：数据库 `fk_items_parent` 为 `ON DELETE SET NULL`，删除上级时直接下级自动回到顶层而不被级联删除；新库 `schema.sql` 自带列/外键/索引，旧库由 `DatabaseInitializer` 幂等补列并补外键。事项 `create` 审计的 after 快照记录 `parentId`；换上级或解除上级通过既有 `update` 审计在前后快照中留下 `parentId` 变化（不额外伪造新动作类型）。CSV 导出末尾追加「上级事项」列并填上级编号（顶层为空）；JSON 导出与完整备份的原生 `items` 行保留 `parent_id`；恢复时按新事项主键重映射父级引用，未知/自引用边丢弃，检测到环则拒绝整份备份，不把旧项目 ID 带入新项目。
- **界面与验证**：事项详情右栏「事项层级」面板显示当前上级（编号/标题）或「顶层事项」、直接子事项列表与 `已完成子事项数/子事项总数`，写权限且未归档时提供「新建子事项」；从详情进入新建子事项会打开看板新建弹层并预选当前事项为上级。事项详情「编辑事项」增加上级选择器（候选为同项目事项并排除自身及全部后代，当前无效上级保留为空以防误清空），保存走真实 PATCH。看板新建事项弹层也提供可选上级下拉与「将创建为所选事项的子事项」提示，完成后回事项详情/看板即可看到关系。只读/归档态隐藏或禁用写入口；服务端仍是最终校验方。
- **契约与自动化**：完整字段、错误与迁移见 `docs/design/api-contract.md` 第 23 节；界面细节见 `docs/design/Hesio-UI原型设计说明.md` 第 9.15 节。`scripts/e2e/hierarchy-checks.mjs` 的 `HI-01`～`HI-03` 已接入 `verify-e2e`，覆盖父子/祖孙读模型不扁平化、成员/只读/非成员权限、自环/后代环/跨项目/不存在/空串/超长校验与无副作用、成员创建子事项、子树移动与解除上级审计、父字段实时同步、CSV 上级列、JSON/完整备份 `parent_id`、恢复主键重映射与环防御、旧库迁移约束。全量 `verify-e2e --local` 189 项全部通过；真实无头 Chrome 专项 `.runtime/ui-hierarchy-check.mjs` 34 项断言 0 失败，覆盖显隐与计数、跳转与新建预选、父级候选排除后代、跨层更新实时可见、编辑改挂/解除上级、只读隐藏与零控制台异常，并输出 3 张截图到 `.runtime/shots/hierarchy-*.png`；该 UI 专项不并入 `verify-e2e` 自动计数。

### 部门承接、子事项指派与撤回（FR-13 / UC-09）

在 AI 协作成员之上，项目负责人可以把多个 AI 成员组织成「部门」，把一个父事项交给部门承接，再由部门经理把该父事项的直接子事项指派给部门内的执行成员。部门、承接与指派记录都是真实持久化数据，人员任职变化不会抹掉历史责任链。指派可在不改写历史的前提下受控撤回，并可在撤回后重新指派。

- **部门与岗位**：`GET /api/projects/:projectId/departments`、`POST`、`PATCH …/:departmentId`、`DELETE …/:departmentId`。仅项目负责人可增改删，所有可读角色（含只读成员）可查看，非成员 `403`。每个部门有一个部门经理和最多 50 位执行成员，两者都必须是本项目 `accessScope=project` 的 AI 成员（人类账号或只读 AI 返回 `400/403`）；同一项目内部门名唯一（`80` 字以内），说明最长 500 字。经理与执行成员不重叠：把经理改派给原执行成员时自动从执行成员移除。已经产生承接记录的部门不可删除（`409 department_in_use`）；更新部门会即时影响之后的承接/指派授权，但不会改写历史记录中保存的经理、执行成员与姓名快照。
- **承接父事项**：`POST /api/items/:itemId/department-undertaking` 仅项目负责人可登记，`GET /api/projects/:projectId/department-undertakings` 为可读角色共享的列表。只能承接待开始/进行中/待验收等开放事项（已完成或已取消 `409 item_not_open`），每个事项至多由一个部门承接（`409 undertaking_exists`）。成功后父事项负责人改为该部门经理（事项层级、状态与验收流程不变），给经理写入 `assign` 通知（标题「部门收到承接事项：编号 标题」、直达父事项详情）并写 `create` 审计；承接记录冻结当时的部门经理与部门名称。承接说明可选，最长 500 字。
- **部门内指派**：`POST /api/department-undertakings/:undertakingId/assignments`，请求体 `{ childItemId, assigneeId, note? }`。承接记录中的部门经理本人，或当前项目 `owner`/`member` 可在系统内代办；只读成员和项目外用户 `403`。子事项必须仍在同一项目、是该承接父事项的**直接子事项**（否则 `403 child_outside_undertaking`）、状态开放（否则 `409 child_not_open`），且当前没有生效中的部门指派（`409 child_already_assigned`）；执行成员必须是本项目 AI 成员、`accessScope=project` 且当前仍在该部门的执行名单中（`403 assignee_not_in_department` / `agent_scope_denied`）。首次指派会保存指派前负责人 `previousOwnerId/previousOwner`，成功后子事项负责人改为该执行成员并通知该 AI 成员（`assign`，直达子事项详情），写 `create` 审计；已经完成的子事项和指派记录不被后续任职调整改写。
- **受控撤回与重新指派**：`POST /api/department-assignments/:assignmentId/revoke`，请求体 `{ reason }`（必填，1～500 字）。承接记录中的部门经理，或当前项目 `owner`/`member` 可撤回；只读成员、项目外用户被拒并写拒绝审计（`403 forbidden`，`action=reject`）。不存在 `404 assignment_not_found`，已撤回再撤回 `409 assignment_already_revoked`，子事项已完成或已取消 `409 child_not_open`，归档项目 `409 project_archived` 且不产生任何业务副作用。撤回**不删除**指派行，只写入撤回时间/操作人/原因并把 `status` 置为 `revoked`；同一子事项同时只允许一条 `active` 指派，撤回后释放该子事项，可重新指派给其他或同一执行成员并生成新 ID，旧历史按创建时间保留。仅当子事项负责人仍是本次指派的执行成员、原负责人仍在项目成员中时，才恢复原负责人（响应 `ownerRestored=true`、`restoredOwnerId`）；若期间负责人已被人工改派，则保留现负责人并返回 `ownerRestored=false`。成功写 `update` 审计（`target_type=department_assignment`，标签「撤回部门指派：…」）并向被撤回的执行成员发 `change` 通知（直达子事项详情）；`UndertakingDTO` 使用 `activeAssignmentCount` 单独统计生效指派。
- **越权拒绝留痕**：无指派权限者、企图给承接范围外的子事项指派、指派本部门外或无项目协作权限的执行成员会被拒绝；这些授权拒绝用独立事务写入 `audit_log`（`action=reject`，目标 `department_undertaking`，`target_label` 说明被拒动作，`detail` 以「授权拒绝：」开头给出原因），不会生成通知或改动业务数据。请求字段缺失/超长等普通 `400 validation_error` 不写拒绝审计。
- **归档与数据库不变量**：四张新表 `project_departments`、`department_members`、`department_undertakings`（同一父事项唯一）、`department_assignments`（带历史快照与撤回字段）由 `schema.sql` 幂等创建并带外键/唯一约束。`department_assignments` 保存 `previous_owner_id`、`revoked_at`、`revoked_by`、`revoke_reason`，虚拟生成列 `active_child_item_id` 仅在未撤回时等于 `child_item_id` 并建立唯一索引，因此允许保留多条已撤回历史但同一子事项至多一条生效指派；旧库由启动迁移幂等补列、补历史索引、移除旧的全局子项唯一索引并新增生效唯一索引与外键。已归档项目上部门增改删、承接登记、指派与撤回均被统一 `409 project_archived` 拦截，不写业务审计或通知；读取、历史快照与审计保持可查，解档后恢复。
- **页面与 API 客户端**：`web/src/views/DepartmentsView.vue`（`/#/departments?project=…`，侧栏入口「部门承接」）提供项目切换、四格概览（项目部门 / 可承接 AI 成员 / 部门承接事项 / **生效中**子事项指派）、部门卡片（经理、执行成员、承接计数）、新增/编辑/删除部门弹层、登记承接弹层（仅列开放事项）、指派子事项弹层（仅列该父事项的直接子事项和本部门执行成员）与撤回指派弹层（`aria-label="撤回部门指派"`，显示边界说明、必填撤回原因与字数，输入时即时清除校验提示）。指派历史按创建顺序展示全部记录：生效行显示「撤回指派」，已撤回行虚线弱化并标注「已撤回」、撤回时间/操作人/原因且不再可撤回；撤回后释放的子项可重新出现在指派下拉中。负责人（owner）可管理全部；普通成员可看并代办指派/撤回；只读成员有明确只读提示且无任何写按钮；归档横幅只读；无部门、无承接时展示引导空态与具体空态。API 封装在 `web/src/api/departments.js`（含 `revokeDepartmentAssignment`），路由与侧栏导航同步注册。
- **自动化与验收**：`scripts/e2e/departments-checks.mjs`（`DP-01`～`DP-05`，含夹具 `DP-A0`；`DP-06`～`DP-08` 覆盖数据可携带与撤回历史）覆盖部门 CRUD、人类/只读 AI 拒绝、重名、经理调岗不重叠、权限与归档、承接/指派成功副作用、全部关键非法输入、拒绝审计独立提交、接续任职调整后的历史快照与数据库约束、受控撤回/重新指派（仅经理或写角色、原负责人恢复与保留现负责人两分支、重复撤回、归档拒绝且零副作用、备份恢复保留撤回快照），并接入 `verify-e2e`。全量 `verify-e2e --local` 189 项全部通过（含部门数据导出/备份、往返恢复映射、历史快照、合法上级改挂保留、撤回/重指派历史保留和异常记录跳过报告）。真实无头 Chrome 回归 `scripts/e2e/ui-departments-check.mjs` 独立运行，167 条断言全部通过，覆盖 5 个零控制台异常的场景（owner 创建部门→登记承接→指派→撤回→重新指派、经理变更/成员调整、member 代办、viewer 只读、归档只读），并输出 16 张 1440×1080/820×1000 截图到 `.runtime/shots/departments-<STAMP>-*.png`。证据、字段与错误码见 `docs/design/api-contract.md` 第 24 节，界面和脚本说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.16 节。
- **部门数据可携带（已补齐）**：项目 JSON 导出、完整备份与恢复现已携带 `project_departments`、`department_members`、`department_undertakings`、`department_assignments` 四张表；恢复时重新生成部门/承接/指派主键、保留经理/执行成员/原负责人/撤回人等快照，并报告无法映射的孤立记录，详见 `docs/design/api-contract.md` §13.4 与 §24.6。项目 JSON 的部门数据在 owner/member/viewer 导出中范围一致（审计仍仅 owner）；通知、AI 密钥、钱包等敏感或个人数据仍不参与备份。
- **时间戳格式缺陷修复**：全量回归在 `API-31` 暴露了整秒时间戳文本排序倒挂——`Ids.nowIso()` 原实现会在毫秒为 0 时输出 `…:00Z` 而非 `…:00.000Z`，导致按 `created_at` 文本排序时晚 47ms 的动作排到了前面。现统一用固定三位毫秒的 UTC 格式化器输出，并新增 `server/src/test/java/com/hesio/common/IdsTest.java` 覆盖整秒/非零毫秒/排序关系（`gradlew test` 通过）。
- **业务日期合法性修复**：项目、事项、计划变更申请与讨论转事项原先只检查 `YYYY-MM-DD` 外形或完全不检查，`2026-02-30` 这类不存在的日期会被保存，然后在影响分析等下游被静默当作「未排期」。现由 `server/src/main/java/com/hesio/common/CalendarDates.java` 统一用形状正则加 `LocalDate.parse` 按真实公历日历日校验：项目和事项的创建/更新、项目内嵌套建事项、变更申请的 `items[].dueDate`、讨论转事项的 `dueDate` 均返回 `400 validation_error`（`details` 指向 `dueDate`/`startDate`），且不落库、不转事项、不创建变更申请；`null` 仍可清空，合法值及闰日可用。该修复不额外赋予 `startDate` 新的业务推演语义。回归由 `scripts/e2e/date-checks.mjs`（`DATE-01`）与 `CalendarDatesTest` 覆盖，并已并入全量验证。

### 成果附件上传、版本历史与安全下载（FR-17）

交付物原先只能记录名称、版本、大小与备注，不能携带真正的文件。现在事项详情的「资料」页可以上传真实文件作为新的交付物版本，保留历史版本，并受项目角色、只读与归档规则约束地下载。

- **接口与数据模型**：`POST /api/items/:itemId/deliverables/upload`（`multipart/form-data`：必填 `file`，可选 `name`/`version`/`notes`）返回 `201` 与完整交付物 DTO；上传始终生成新的待验收版本并自动计算展示大小，不覆盖旧版本、不改变事项状态与负责人。`GET /api/deliverables/:deliverableId/file` 返回原文件。元数据表 `item_deliverable_files` 与 `item_deliverables` 一对一、随交付物删除；交付物 DTO 新增 `hasFile`、`fileName`、`fileSize`、`mimeType`、`sha256`，升级前的旧记录返回 `hasFile=false`、`fileName=null`，界面明确显示「仅元数据记录，无附件文件」。
- **校验、存储与一致性**：单文件最大 20 MB（20 MiB），空文件/缺少文件 `400 validation_error`，超限 `413 file_too_large`「成果文件不能超过 20 MB」；校验失败不新增交付物、不写附件行也不遗留文件。文件流式写入 `HESIO_FILES_DIR`（默认 `./data/files`）下的 `deliverables/`，使用随机 UUID 存储键；原文件名只保留安全 basename（保留中文），磁盘路径不含用户文件名。服务端分块计算 SHA-256；落盘后数据库事务失败会在 afterCompletion 清理文件。`name` ≤200、`version` ≤50、`notes` ≤2000，缺省名称取安全化原文件名、缺省版本按该事项交付物数自动 `vN`。上传只追加一条交付物 `create` 审计，明细记录哈希与文件元数据，不写附件正文。
- **权限、只读与下载安全**：`owner`/`member` 可上传，`viewer`、非成员与已归档项目不能写入（归档统一 `409 project_archived`，取消事项沿用生命周期只读）；非项目成员不能探测交付物（下载 `404`）。项目成员（含只读与归档后）可下载已存在附件。下载始终 `application/octet-stream`、`Content-Disposition: attachment`（RFC 5987 UTF-8 中文原名）、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`，不会内联渲染 HTML 等上传内容。文件本体也不通过 JSON/CSV 导出、完整备份或审计泄漏。
- **导出与备份边界**：项目 JSON 导出与普通完整备份仍保留 `deliverables` 元数据行，但不包含 `item_deliverable_files`、存储键或附件二进制；用 JSON 恢复为新项目后交付物作为元数据存在（`hasFile=false`）。跨实例迁移或容灾请使用上文「含附件备份包（ZIP）」：它包含附件真实文件本体，恢复时会在新实例 `HESIO_FILES_DIR` 落盘并分配新存储键，保留原文件名、大小与 SHA-256；包缺失/损坏/超限明确拒绝，不会静默跳过。该能力仍为单机本地磁盘存储，不包含对象存储、断点续传、在线预览、病毒扫描或 OCR。
- **界面**：事项详情「资料」页的版本行显示真实文件名、精确字节数、上传人、「下载附件」；弹层「提交交付成果」提供真实文件选择（选中后自动带出原始文件名与大小）、成果名称、备注，版本为只读自动值并提示 20 MB 上限与备份不含文件本体的边界。只读成员看不到「提交成果」，归档后停止新上传但保留下载入口。
- **验证**：`scripts/e2e/deliverable-file-checks.mjs` 的 `DF-01`～`DF-04` 覆盖真实 multipart 落盘/哈希/版本、中文原名与安全响应头、非成员隔离、20 MB 上限无副作用、取消/归档屏障、审计与导出/备份边界；`scripts/e2e/ui-deliverable-checks.mjs` 的 `UI-DELIVERABLE` 用真实 Chrome 验证上传、下载字节一致、成员追加版本、只读与归档界面、含附件备份包下载、恢复为新项目后真实附件下载与字节一致、820px 无溢出及控制台零异常，并已并入 `verify-e2e`。最新 `node scripts/verify-e2e.mjs --local` 全量 **189/189 PASS**；接口细节见 `docs/design/api-contract.md` 第 25 节及第 13.6 节，界面见 `docs/design/Hesio-UI原型设计说明.md` 第 9.17 节。

### 账号安全：登录设备、撤销其他设备与修改密码（第 4 轮）

此前账户只能登录/退出，看不到哪些设备仍持有自己的会话，也不能在保留当前设备的情况下退出其他设备或自行改密。本轮补齐账户级安全闭环，项目成员与角色规则不变。

- **查看并撤销登录设备**：`GET /api/auth/sessions` 只返回当前账号尚未过期的会话，按签发时间倒序，带 `current` 标记、IP、User-Agent（客户端标注浏览器名称）与签发/到期时间；DTO 永不返回会话令牌或令牌哈希。`DELETE /api/auth/sessions/:sessionId` 只能撤销自己的其他有效会话，成功 `204` 后该设备的旧 Cookie 立即失效、写 `delete` 审计（目标类型 `session`，不记录令牌）；不能在此接口撤销当前设备（`409 current_session`），不存在、已过期或属于他人的会话统一 `404 session_not_found`。
- **修改密码**：`POST /api/auth/password` 校验当前密码与新密码（6～100 字符、不得与当前密码相同），密码经 BCrypt 哈希存储；成功后保留当前会话、删除该账号其他全部会话并写 `update` 审计（仅记录撤销数量，不记录密码或哈希），响应 `{ ok: true, revokedOtherSessions }`。错误当前密码 `400 invalid_current_password`，新旧相同 `400 password_unchanged`，字段问题 `400 validation_error`。
- **设置页「登录与安全」**：`SettingsView.vue` 展示设备卡（当前设备只读标注；其他设备有「退出该设备」）与「刷新设备」；修改密码弹层包含当前密码、新密码、确认密码，提供空值/长度/相同/不一致的前端校验并映射服务端字段与错误码，成功后提示退出其他设备数量、刷新列表。窄屏可用，操作有 toast、焦点与弹层取消。
- **验证**：`scripts/e2e/account-checks.mjs`（`ACCT-01` 设备列举/撤销/隔离/过期与审计；`ACCT-02` 改密校验/撤销其他会话/旧新密码登录）和 `scripts/e2e/ui-account-checks.mjs`（`UI-ACCOUNT`，真实 Chrome 多设备 cookie 流程、错误反馈、移动端与零控制台异常）均已并入全量验证；最新 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS**。接口与界面细节见 `docs/design/api-contract.md` 第 27 节、`docs/design/Hesio-UI原型设计说明.md` 第 9.19 节。

### 个人资料：显示姓名与邮箱自助更新（第 5 轮）

此前注册后只能在设置页看到姓名与邮箱，不能修改。本轮补齐账号自助资料维护，同时保持用户名、成员角色与项目权限不变。

- **自助更新与字段白名单**：`PATCH /api/auth/me` 仅允许当前登录用户修改自己的 `name`（去除首尾空白后 1～40 字符）与 `email`（去除首尾空白；空串或 `null` 表示清空；非空须通过邮箱格式校验且不超过 255 字符）；未登录 `401`，非人类账号 `403`。尝试提交 `username`、`id`、`type`、`passwordHash`、`avatarColor`、`status` 等未允许字段时返回 `400 validation_error`；空请求或混合请求中有任一非法字段时整笔拒绝，数据库与审计均无副作用。邮箱已被其他账号使用时返回 `409 email_taken`。无实际变化的重提交返回 `200`，不写库、不写审计。
- **联动与边界**：姓名更新同步 `short_name`（取新姓名首字符并转大写）和 `users.updated_at`；邮箱成为新的登录凭据，旧邮箱不能再登录，原用户名仍可用于登录。修改成功后保持当前账号会话有效；响应为更新后的用户资料（绝不包含密码哈希）。每次实际更新写一条 `update` 审计（`target_type=user`，目标为本人，detail 记录 message 与变更前后姓名/邮箱）；不新增数据库表或迁移，也不产生项目通知。清空邮箱后 `email` 返回 `null`，不得再用邮箱登录，但仍可用用户名登录；`username`、角色和账号类型始终只读。
- **设置页「编辑资料」**：`SettingsView.vue` 账号卡片底部新增「编辑资料」入口，打开标题为「编辑个人资料」、`data-dialog="edit-profile"` 的模态弹层。姓名与邮箱字段预填当前值，有 `maxlength`、`autocomplete`、`aria-invalid` 与字段级错误。提交时由前端拦截空姓名、超长姓名、非法邮箱；服务端冲突「邮箱已被注册」作为邮箱字段错误保留在弹层内并保留用户输入。取消或重开弹层恢复原值并清除错误。成功保存后关闭弹层、toast「个人资料已更新」、刷新账号卡片与全局用户信息；导航后刷新仍保留。若仅把邮箱清空，卡片邮箱显示「未填写」。无变化的提交给出「个人资料没有变化」并直接结束。390×844 窄屏无横向溢出，弹层高度受限可滚动。
- **验证**：`scripts/e2e/profile-checks.mjs` 的 `PROF-01`/`PROF-02` 覆盖匿名、只读字段、非法格式、混合请求原子性、简称同步、新旧邮箱登录、冲突、清空、无变化和审计；`scripts/e2e/ui-profile-checks.mjs` 的 `UI-PROFILE` 用真实无头 Chrome 验证表单预填、本地校验、服务端冲突回显、取消重开、保存持久化、新邮箱登录、清空邮箱与移动端零控制台异常，并输出 `.runtime/shots/profile-<STAMP>-*.png`。两项已并入 `verify-e2e`；最新全量 **189/189 PASS**。接口与界面细节见 `docs/design/api-contract.md` 第 28 节、`docs/design/Hesio-UI原型设计说明.md` 第 9.20 节。

### 项目日历 .ics 导出（第 7 轮）

设置页「数据导出、备份与恢复」在项目 CSV 导出之后新增「导出项目日历（.ics）」按钮。项目任意可读成员（负责人、成员、只读成员）都能把有截止日期的未取消事项下载为 RFC 5545 日历文件，再导入系统日历；这是只读导出，不修改项目数据，也不代替任务通知或双向同步。

- **接口与访问边界**：`GET /api/projects/:projectId/calendar.ics?scope=all|open`，`scope` 省略或空白时为 `all`，前后空白及大小写归一后只接受 `all`/`open`，其他值返回 `400 validation_error`。未登录 `401`；非项目成员 `403`；不存在的项目 `404`；负责人、项目成员与只读成员均为 `200 text/calendar;charset=UTF-8`。归档项目仍可只读导出；导出过程无写库与审计副作用。
- **过滤与顺序**：`scope=all` 包含所有未取消且有合法 ISO 截止日的事项；`scope=open` 再排除 `done`（已完成）并保留草稿、待办、进行中、待验收。已取消事项始终排除；无截止日、空白或无法解析的日期跳过而不报错。事件先按截止日升序，再按看板位置和事项编号排序。每个日期事件 `DTSTART;VALUE=DATE` 为截止日，`DTEND;VALUE=DATE` 为次日（排他结束日期）。
- **日历内容与编码**：响应带 `Content-Disposition: attachment; filename="hesio-calendar-<KEY>.ics"`、`Cache-Control: no-store`，文件名仅保留项目 key 的 `[A-Za-z0-9_-]`，为空回退 `project`。每个事项一个 `VEVENT`：`UID:hesio-item-<id>@hesio.local`、`DTSTAMP`（本次响应的 UTC 秒级时间）、`SUMMARY:<编号> · <标题>`、`DESCRIPTION` 内含状态/类型/负责人/阶段（为空省略）及可选正文、`STATUS:CONFIRMED` 与 `X-HESIO-STATUS:<原始状态>`。文本按 RFC 5545 转义反斜杠、分号、逗号和换行（`\n`），去掉其余控制字符（保留 TAB）；物理行按 UTF-8 字节折行到 75 字节以内，续行以空格开头，所有行以 CRLF 结束。空项目仍返回带 `VCALENDAR`/`VERSION:2.0`/`PRODID` 等外壳的空日历。
- **前端入口**：`SettingsView.vue` 的数据面板新增 `.data-export-calendar` 按钮，位于 `数据导出（事项 CSV）` 之后、`生成并下载完整备份` 之前；按钮标题说明按截止日期导出 RFC 5545 并排除已取消事项。在所属项目选项后点击即可；请求期间显示「正在生成日历…」并防止其他导出/恢复并发；成功后浏览器直接下载（回退名 `hesio-calendar-<项目名片段>.ics`）并 toast「已导出项目日历（.ics），可导入到日历应用」，失败显示服务端错误。项目成员和只读成员虽不能下载备份，仍可用日历导出；不新增页面或路由。
- **验证**：`scripts/e2e/calendar-checks.mjs` 的 `CAL-01`（RFC 5545 外壳、必需属性、CRLF、转义、长中文折行≤75 字节、次日 DTEND、闰日、排序、非法/无/取消日期排除及 `all`/`open` 差异）与 `CAL-02`（匿名/非成员/成员/只读成员/不存在项目、非法 scope、归档项目可读、空项目、归档不写审计）已接入 `verify-e2e`。`scripts/e2e/ui-calendar-checks.mjs` 的 `UI-CALENDAR` 用真实无头 Chrome 验证三种角色在本项目选项下真实下载与文件内容、按钮位置/忙碌态、toast、成员备份按钮仍禁用、无控制台异常，并输出 `.runtime/shots/calendar-<STAMP>-*.png`。全量 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS**。接口细节见 `docs/design/api-contract.md` 第 29 节，界面说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.21 节。

### 事项阻塞的解除条件与依据（第 8 轮）

登记阻塞时，项目写角色可额外填写「解除条件」，说清什么条件满足后才能继续；持有写权限的成员解除该阻塞时，必须填写「解除依据」，将该次放行凭什么成立留在不可变审计中。旧式无条件阻塞仍可显示，旧客户端 `DELETE` 对无条件的阻塞仍兼容；界面统一使用带依据的新解除流程，任何新式 `POST /api/items/:itemId/unblock` 都必须提供依据。

- **数据与接口**：`items.block_release_condition TEXT` 保存可选解除条件；`POST /api/items/:itemId/block` 新增可选 `releaseCondition`（去首尾空白，空串/纯空白存 `NULL`，超过 1000 字符返回 `400 validation_error`，`details.path=releaseCondition`）。新增 `POST /api/items/:itemId/unblock`，请求 JSON 的 `evidence` 必填，去首尾空白后须为 1～1000 字符；缺失、空白或超长均返回 `400 validation_error`，`details.path=evidence`。`DELETE /api/items/:itemId/block` 保留为旧客户端兼容入口：对未登记解除条件的阻塞仍可直接解除；对有条件的阻塞返回 `409`（错误码 `release_evidence_required`，提示填写解除依据后再解除）。事项 DTO 增加 `releaseCondition`，项目 JSON 的 items 原始行中为 `block_release_condition`。迁移由服务端幂等补列完成，旧库无需手工改表。
- **权限、状态与审计**：登记与解除阻塞沿用项目写角色（owner/member；viewer 与非成员 `403`，匿名 `401`），已取消、已归档等既有状态/只读边界返回对应 `409`。成功解除（含旧客户端兼容解除）只清空 `blocked`、`block_reason`、`waiting_on` 与 `block_release_condition`，不擅自推进或回退事项状态；随后产生 `blocked` 通知。登记审计的 `after` 记录 `releaseCondition`；解除审计 `action=update`，说明「解除阻塞」，前后快照包含阻塞相关字段，并在 `extra.releaseEvidence` 留下本次依据（旧式无条件解除没有依据时为 `null`）。`POST` 解除不使用 DELETE 兼容分支，即便旧式无条件阻塞也必须经新接口提供依据。取消/重开及正常状态流转仍清空上述阻塞快照。
- **备份恢复与边界**：`block_release_condition` 随项目 JSON、当前完整备份与项目往返恢复原样保留（备份恢复不自动解除阻塞，保留“解除仍需填依据”的门槛）；CSV 仍只导出原有的「是否阻塞」「阻塞原因」列，不含解除条件。导出不含审计正文/解除依据历史。解除依据是审计附件，不进入项目备份；该能力不是审批流或定时解锁，不提供条件校验器、附件式证据或自动解除。
- **前端入口**：事项详情登记阻塞弹层新增「解除条件（必填）」及缺失提示；阻塞卡现有 `.bc-release` 展示解除条件值，旧式未填记录标为「登记时未填写解除条件」，只读成员可见。持有写权限时点击「解除阻塞」打开带 `aria-label="解除阻塞"` 的确认弹层，其中「解除依据（必填）」输入框列出必填要求与 1000 字上限，缺值由前端拦截并提示「请填写解除依据」；提交成功 toast「阻塞已解除」并刷新详情。测试可用的稳定选择器为 `.block-release-condition`、`.unblock-evidence` 与 `.bc-release`，无新路由。
- **验证**：`scripts/e2e/block-release-checks.mjs` 的 `BR-01`（登记校验/裁剪/角色可读、列表/影响分析回显、权限与因条件超长拒绝时零副作用）、`BR-02`（旧 DELETE 对有条件阻塞 `409 release_evidence_required`；新 POST 依据必填、长度边界、权限、成功清空与审计）、`BR-03`（备份原样往返、恢复后仍受依据门槛保护并可凭依据解除）、`BR-04`（无/空白条件旧客户端兼容、1000 字边界、取消清理）已并入 `verify-e2e`。`scripts/e2e/ui-block-release-checks.mjs` 的 `UI-BLOCK-RELEASE` 用真实无头 Chrome 验证新式条件阻塞登记/展示/凭依据解除、旧式无条件阻塞兼容、viewer 只读无写入口及零控制台异常。最新全量 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS**。接口与界面细节分别见 `docs/design/api-contract.md` 第 30 节与 `docs/design/Hesio-UI原型设计说明.md` 第 9.22 节。

### 事项列表批量编辑（第 9 轮）

项目列表视图支持 owner/member 勾选同一项目内未取消的事项后，一次最多为 50 项修改负责人、验收人、阶段或截止日期。未选择的字段保持原样，整批在同一个数据库事务内执行：只要其中一项权限、状态或字段校验失败，全部事项都不会保存、不会留下部分审计或指派通知；viewer、非成员与归档只读看不到勾选框或批量入口。已取消事项不可勾选，批量操作也不提供批量删除、批量改状态/标题/优先级或跨项目操作。

- **接口与校验**：新增 `PATCH /api/items/batch`，请求体只允许 `itemIds` 与 `changes`。`itemIds` 为 1～50 个非空字符串且不能重复，`changes` 至少提供一个字段并只允许 `ownerId`、`reviewerId`、`stageId`、`dueDate`；`ownerId` 不能清空，另外三个字段可传 `null` 表示清空，日期须为有效的公历 `YYYY-MM-DD`。字段校验复用单条 `PATCH /api/items/:itemId` 的规则，并保持其角色边界：owner/member 可写，viewer 或非成员 `403`，匿名 `401`，任一目标不存在 `404`，任一目标已取消等不可更新状态返回 `409 invalid_transition`；未知顶层/变更字段和非法参数返回 `400 validation_error` 并带字段定位。成功响应为 `{ updatedCount, items }`，其中 `items` 按请求顺序返回更新后的事项 DTO。
- **副作用与原子性**：每个目标事项各写一条 `action=update` 审计（含前后状态和本次操作者/IP）；只有负责人相对该事项原负责人实际发生变化时，才为对应负责人写一条事项指派通知，因此不同事项的负责人不同时不会把新负责人收件人串用，清空验收人/阶段/日期或负责人不变不会多发指派通知。服务端在事务中依次复用单条更新逻辑，若批次中间某一项因取消/状态等原因失败，前面已处理的写入、审计与通知全部回滚。接口不新增 WebSocket 或异步任务。
- **前端入口**：`ListView.vue` 对写角色显示带可用数量 `已选择 N / M 项` 的批量条、表头全选与每行复选框；其它视图不提供批量编辑。全选只覆盖当前可见且可编辑的事项，已取消项禁用并提示不可批量编辑；筛选/排序/刷新后已不可见的选择自动清理。点击「批量编辑」打开带标题、`role="dialog"` 与 `aria-modal="true"` 的弹层，四个字段默认均为不修改，验收人/阶段/日期支持清空、负责人可改成项目成员、日期可选择「设为新截止日期」。未选字段或选了设置日期但留空时在弹层内显示「请至少选择一项要修改的字段」/「请选择新的截止日期」并保持打开；提交成功关闭弹层、toast「已批量更新 N 个事项」并刷新列表，服务端 409 等错误显示在 `.lv-batch-error` 中且保留弹层，方便修正或取消。稳定选择器含 `.lv-batch-bar`、`.lv-batch-open`、`.lv-batch-modal`、`.lv-batch-submit`、`.lv-batch-error` 与行内 `.lv-check`。
- **真实缺陷修复**：浏览器回归中检查截图发现，受全局表单 `appearance: none` 重置影响，行勾选框与表头全选虽有功能但视觉不可见。修复为 `.lv-check` 显式恢复 `appearance: auto`，并增加 CSS 计算样式与 14px 尺寸断言；同时修正 UI-LIST 对新增选择列后 9 列表头的期望。该修复只影响原生复选框外观，不改变主题色或角色权限。
- **验证**：`scripts/e2e/batch-edit-checks.mjs` 的 `BE-01`～`BE-05` 覆盖多字段批量更新与逐项审计/通知、12 类参数校验及 51 项上限、viewer/非成员/匿名/不存在 ID 隔离、已取消项导致整批回滚（无审计、无通知、其它事项原值不变）、owner 同批清空验收人/阶段/日期、可空语义和负责人不变的幂等通知边界，并已并入 `verify-e2e`。`scripts/e2e/ui-batch-edit-checks.mjs` 的 `UI-BATCH-EDIT` 用真实无头 Chrome 走完从列表勾选到弹层校验、成功更新、弹层打开期间取消某事项后服务端 409 整批回滚、viewer 无入口、无控制台异常；`.runtime/shots/batch-edit-<STAMP>-*.png` 保存证据。最新 `node scripts/verify-e2e.mjs --local` 全量 **189/189 PASS**。接口见 `docs/design/api-contract.md` 第 31 节，界面说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.23 节。

### 操作审计的动作词表、时区筛选与导出（第 10 轮）

操作审计已记录取消、重开等动作，但筛选入口的允许值没有同步：选择 `cancel` 或 `reopen` 会被接口当作非法参数，页面也把这两类记录显示成原始英文代码；日期筛选还存在本地日期被当作 UTC、边界按字符串比较及不存在的日期未拒绝等问题。本轮把列表、遗留项目级接口与全量导出统一到同一套动作和时刻语义，并补齐可下载的审计 CSV。

- **统一的 12 类动作词表与严格日期**：`AuditLogService.AUDIT_ACTIONS` 对齐数据库约束，包含 `create`、`update`、`delete`、`accept`、`reject`、`approve`、`block`、`cancel`、`reopen`、`archive`、`login`、`logout`。`GET /api/audit`、遗留的 `GET /api/projects/:projectId/audit-logs` 与新增的 `GET /api/audit/export` 都接受这 12 个动作，非法值返回 `400 validation_error`（`details.path=action` 并列出全部合法选项）。`YYYY-MM-DD` 形式的 `from`/`to` 先经 `CalendarDates.isValid` 严格公历校验，`2026-02-30`、`2026-13-01`、`2025-02-29` 等均被拒绝；合法纯日期保持 UTC 日历日语义。带时区或日期时间的边界经 `utcBoundary` 统一到 UTC 毫秒表示后再比较，同一时刻的 `Z`/`+08:00` 写法等价，精确到毫秒的上下界均包含等于边界者。
- **全量、可安全打开的审计 CSV**：`GET /api/audit/export` 与列表共用 `project`、`actor`、`action`、`from`、`to` 过滤条件但**不分页**，结果按 `created_at DESC, id DESC` 排序，覆盖当前筛选的全部记录（包括超过列表单页上限 100 条的记录）。权限沿用审计列表：匿名 `401`，指定项目仅该项目负责人可读（其他成员与只读成员 `403`、不返回附件头或表头），不指定项目只导出当前用户拥有的项目。响应为带 UTF-8 BOM 的 `text/csv;charset=UTF-8`，`Content-Disposition: attachment; filename="hesio-audit.csv"` 与 `X-Content-Type-Options: nosniff`；表头为「记录ID、时间（UTC）、操作人、操作类型、动作代码、对象类型、对象ID、对象、项目ID、来源IP、详情」，动作沿用中文标签。按 RFC 4180 引号转义，并对以 `= + - @`、制表符或回车开头的单元格前置单引号，防止电子表格公式注入。导出为只读，不新增数据表、迁移或后台任务。
- **审计页入口与真实缺陷修复**：`AuditView.vue` 的动作下拉和表格徽标补齐「取消事项」「重开事项」等全部 12 类标签；顶部统计改为真实口径：筛选结果总数、本页记录数、当前页/总页数、当前操作类型（未筛选为「全部」），副标题说明可导出。`type="date"` 的起始/结束日期按浏览器本地日转换为 UTC 的 `00:00:00.000` 与 `23:59:59.999` 再查询，修复了原先把本地日期直接拼 `Z` 导致边界偏移一天的问题；前端不再宣称并无实现依据的固定保留期。新增「导出本页 CSV」（`data-action="export-audit-page"`，仅当前页的 20 条，7 列，文件名 `审计日志-YYYY-MM-DD.csv`，同样防护公式与加 BOM）和「导出全部筛选结果」（`data-action="export-audit-all"`，调用服务端导出全部匹配记录，11 列，文件名 `hesio-audit.csv`，请求中显示「正在导出…」并防重复）。分页与导出共用同一筛选构造，导出不绕过当前筛选。页面加载中、无数据或正在导出时按钮禁用；失败以 toast 展示服务端信息。直接访问 `/audit` 的只读成员仍只能看到无权提示，不会获得 CSV。
- **验证**：`scripts/e2e/audit-checks.mjs` 的 `AU-01`～`AU-04` 覆盖 12 类动作在 `/audit` 与遗留项目级接口的真实过滤、非法值；严格公历日校验、时区归一与 ±1ms 边界；实际超过一页（>100 条）的筛选导出与列表总数一致、11 列表头/CRLF/UTF-8/BOM、含逗号引号与公式前缀的操作人、合法中文动作标签；匿名/非 owner/非法参数错误及不回传 CSV。`scripts/e2e/ui-audit-checks.mjs` 的 `UI-AUDIT` 用真实无头 Chrome 验证 12 类下拉、动作筛选与中文徽标、本地日边界、两种真实下载的文件名/字节/列数/跨页完整性、viewer 只读态及零控制台异常，截图保存于 `.runtime/shots/audit-ui-<STAMP>-*.png`。两项均已并入 `verify-e2e`；最新 `node scripts/verify-e2e.mjs --local` 全量 **189/189 PASS**。接口细节见 `docs/design/api-contract.md` 第 32 节，界面说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.24 节。

### 贡献复盘 CSV 的公式中和与共享导出工具（第 11 轮）

贡献确认页的「导出复盘」原先只在每个单元格外加双引号并双写内部引号，没有处理以公式引导符开头的用户文本。姓名、标题、摘要、异议备注等都是可自由填写的，因此下载的 CSV 在 Excel/WPS 中打开时仍可能被当作公式执行；后端的审计与事项 CSV 已有中和，纯前端的贡献复盘导出则漏掉了这一层。既有 `UI-CONTRIB` 能真实下载并解析文件，但夹具中没有这些触发字符，所以没有发现问题。

- **共享工具**：新增 `web/src/utils/csv.js`，提供 `csvCell(value)` 与 `csvText(rows)`。`csvCell` 对以 `=`、`+`、`-`、`@`、TAB 或 CR 开头的文本前置一个单引号，再按 RFC 4180 包双引号并双写内部双引号；`csvText` 将行以 CRLF 连接。`ContributionView.vue` 的复盘 CSV 与 `AuditView.vue` 的本页导出都改用该工具，删除各自的本地转义函数，避免两个客户端导出逻辑再次分叉。
- **兼容与边界**：保留贡献复盘 14 列、审计本页 7 列、UTF-8 BOM、CRLF、文件名、真实浏览器下载和成功/失败提示；不修改任何服务端端点、权限、数据库或列含义。中和只发生在导出的显示文本中，API 仍保存与返回用户原始输入；`-1` 这类普通负数文本在表格中会以文本显示，这是防止不可信文本被当作公式的刻意取舍。全量审计 CSV 仍由服务端使用同等的前缀规则。
- **真实浏览器回归**：`scripts/e2e/contribution-csv-checks.mjs` 的 `UI-CONTRIB-CSV` 已并入 `verify-e2e`。API 夹具使用以 `=`、`+`、`-`、`@` 开头的负责人/成员显示名、项目名、事项、标题、摘要、备注、佐证来源等，内容还包含逗号、双引号与换行；测试真实登录贡献确认页并点击导出，读取 Chrome 实际下载的文件，逐格解析验证 14 列表头与两条记录的列数、敏感格前置 `'`、原有逗号/引号/换行完整保留、BOM 与 CRLF、文件名以及 API 原文未被污染；同时确认浏览器无控制台或运行时异常。另有纯函数断言覆盖六种引导字符及普通文本。
- **环境说明**：此修复只依赖已有前端构建与浏览器测试设施，不新增运行时依赖；`UI-CONTRIB-CSV` 为 `verify-e2e` 新增 1 项。最新 `node scripts/verify-e2e.mjs --local`（含构建）全量 **189/189 PASS（FAIL 0 / SKIP 0）**，`--skip-build` 为 PASS 187 / FAIL 0 / SKIP 2；文档与范围说明同步更新。

### 问题类型、开始处理、验收条件维护与贡献定位（第 12 轮）

本轮把团队工作中常见的「问题」提升为与任务、里程碑、决策并列的事项类型，并补齐从待开始进入处理的明确入口、验收条件的整单维护与工作台到贡献证据的定位闭环。问题类型仍是普通事项：不新增自动流转、审批流或权限角色。

- **问题类型贯穿读写与数据携带**：事项创建、编辑、讨论转事项和 AI 提取建议均可使用 `issue`（界面统一显示「问题」）；非法类型返回 `400 validation_error` 并定位 `type`。列表、看板、画布、工作台的类型筛选/徽标与 AI 提取页同步补齐配色和选项；项目 JSON、事项 CSV、.ics 日历与完整备份/含附件备份包/恢复均保留 `issue`。`items.type` 与 `ai_proposals.type` 的具名 CHECK（`chk_items_type`、`chk_ai_proposals_type`）在启动时幂等迁移为四值，不需要重建数据表，不改权限或归档规则。
- **开始处理**：在事项详情，具备项目写权限且未归档的项目成员可在「待开始」事项上点击 `data-action="start-item"` 的「开始处理」，复用既有状态更新把事项推进为 `doing`（界面状态标签「处理中」，写入通常的状态更新审计）；成功后尾部操作区随状态切换为「提交验收」等既有操作，viewer、已取消或归档只读范围不提供写入口，也没有新增状态或接口。
- **验收条件整单维护**：新增 `PUT /api/items/:itemId/acceptance`（请求体 `{ acceptance: [{ id?, text }] }`），由 owner/member 一次提交完整有序清单（1～50 条，文本去首尾空白后 1～500 字）。带既有 `id` 的条件保留原 id 与已满足状态，省略的旧条件删除，新条目生成 `done=false` 的待条件；请求中的 `done` 被忽略，勾选/取消仍走旧 `PATCH /api/items/:itemId/acceptance`。重复/空白/超长/未知或跨事项 id 返回可定位的 `400`/`409` 且整单不落库；完全一致为无操作，不写审计也不改 `updatedAt`；发生结构变化时以单条 `action=update`、`target_type=item` 审计记录前后验收快照（`调整验收条件`），不改事项状态、不产生通知。详情验收卡新增「管理验收条件」按钮（`data-action="manage-acceptance"`）与 `.modal--acc-edit` 弹层，支持「添加条件」、改文、上移/下移、移除并在保存后保留已勾选状态；弹层带焦点迁移、焦点陷阱、遮罩/取消/`Esc` 关闭，提交中防重复，错误显示在弹层内。不具备写权限或事项已取消/归档时不显示入口。
- **工作台 → 贡献证据定位与可读编号**：工作台待确认贡献行（`.wrow`）是真实链接，跳到 `#/contribution?project=…&contribution=…`；目标存在时贡献确认页不限状态筛选，按 `data-contribution-id` 滚动到对应 `.item-panel`，设置 `is-focused`、`aria-current="true"` 并应用品牌色描边/左侧色条（尊重 `prefers-reduced-motion`）。目标不存在、属于其他项目或参数清理后不保留高亮，同时用路由 `replace` 移除 `contribution` 查询并保留其他查询与 hash；切换项目会清空目标，刷新后重新校验恢复，已确认后在同一行继续保留焦点。待确认行和贡献卡的事项编号优先显示业务可读编号（如 `HESIO-0001`），贡献接口的 `items[].code` 由关联事项实时补充并兼容只有旧 `itemId` 的历史快照，不改变存储格式或标题快照。
- **验证**：新增 API 回归 `R12-ISSUE-01`、`R12-ISSUE-02`（问题类型的创建/查询/编辑/讨论转换/非法拒绝、JSON/CSV/ICS/备份恢复）与 `R12-ACC-01`、`R12-ACC-02`（整单维护保留已完成、逐次审计与幂等、13 类异常及整单回滚）及 `R12-AI-01`（自定义模型提取问题建议、提示词声明与采纳落库），共 5 项。`UI-ISSUE-ACCEPT` 用真实无头 Chrome 覆盖四条界面链路、viewer 只读和零控制台异常；六个新检查已接入 `verify-e2e`，最新完整验证 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS（FAIL 0 / SKIP 0）**，报告见 `docs/design/verification.md`，接口与界面细节分别见 `docs/design/api-contract.md` §34 与 `docs/design/Hesio-UI原型设计说明.md` §9.26。

### 通知实时事件流 SSE（第 13 轮）

本轮在不改变通知数据模型、权限和 REST 语义的前提下，为已登录用户的个人通知增加单向实时事件流，让顶栏未读角标与搜索页通知列表可以即时更新，并在连接中断时退避重连、通过既有 REST 接口对账。它不新增推送类型、不自动改变通知已读状态，也不会替代其他业务事件通知。

- **端点与事件**：新增 `GET /api/notifications/events`（`text/event-stream;charset=UTF-8`），身份只取自当前登录会话 Cookie，不接受客户端传入 `userId`，每次返回当前用户的权威未读总数并立即发送命名事件 `ready`（`unread`、`heartbeatMs`、非敏感 `connectionId`）。通知实际新建、从未读标为已读、从已读标回未读或全部标为已读后，在同一事务的 `AFTER_COMMIT` 投递命名事件 `notification`，其中 `unread` 由服务端重新查询，状态事件带最新通知 DTO，全部已读带实际 `updated` 行数；回滚事务不推送。
- **只推送真实变化**：去重命中、空标题、无权/非成员或订阅暂停的通知不写入也不推送；幂等重复标已读/未读、尝试操作他人通知、没有未读的“全部已读”均不产生伪事件。每用户的通知分发串行化；单个连接的发送/心跳失败只移除该连接，不把异常传播给写入通知的业务接口或其他用户。
- **连接边界与降级**：默认每用户最多 **32** 条并发 SSE，超过返回 `429 too_many_event_streams` JSON；未启用为 `503 event_stream_disabled`，暂不可用为 `503 event_stream_unavailable`；这些错误发生在切换为 SSE 响应之前。默认心跳间隔 **5 秒**，以 SSE 注释 `: ping <毫秒时间戳>` 保活/发现失效连接；空闲连接不设主动超时。连接表、心跳与事件分发仅在当前 JVM，单实例部署；没有历史事件重放或跨实例广播，分发队列满时允许丢弃实时事件，重连后由 `GET /api/notifications` 的列表与未读数恢复，客户端应以该 REST 快照为准而非对事件做精确一次计数。
- **配置与部署**：`server/src/main/resources/application.yml` 的 `hesio.notifications.sse` 可配置 `enabled`（`HESIO_NOTIFICATIONS_SSE_ENABLED`，默认 `true`）、`heartbeat-ms`（`HESIO_NOTIFICATIONS_SSE_HEARTBEAT_MS`，默认 `5000`）、`timeout-ms`（`HESIO_NOTIFICATIONS_SSE_TIMEOUT_MS`，默认 `0`）和 `max-connections-per-user`（`HESIO_NOTIFICATIONS_SSE_MAX_CONNECTIONS_PER_USER`，默认 `32`）。响应带 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`；生产 Nginx 的反向代理需保留流式转发（关闭对 SSE 的缓冲，见 `docs/design/deploy.md`），E2E 的静态代理对 SSE 采用独立无总超时流式通道，普通 API 仍保留 20 秒超时。
- **界面**：`web/src/composables/useNotificationStream.js` 以模块级单连接和引用计数供 `TopBar` 与 `SearchView` 共享同一条 `EventSource`（带 Cookie，登出/最后一个消费者卸载时关闭）；按 `ready`/`notification` 更新未读、列表记录和已读/未读状态，并在 `ready`、浏览器恢复在线或页面重新可见时通过 REST 重同步。连接中断采用 2 秒 → 5 秒 → 10 秒退避重连；断网、心跳/首帧超时、`EventSource` 不可用或服务端禁用时仍可点击“刷新通知”手动对账。通知面板显示连接状态，viewer 仍可读自己的通知；订阅保存的既有权限与规则未变。
- **验证与边界**：`scripts/e2e/notification-stream-checks.mjs` 的 `SSE-01`～`SSE-04` 覆盖认证、首帧权威未读、跨用户隔离、提交后推送、已读/未读/全部已读与幂等不重发、并发上限/第 33 条 429 与断开释放重连、心跳注释保活；`scripts/e2e/ui-notification-stream-checks.mjs` 的 `UI-SSE` 用真实无头 Chrome 验证两处共享唯一连接、跨端新通知即时到达、已读跳转和列表/角标同步、断网重连补账、仅阻断 SSE 时降级提示与 REST 手动刷新后恢复实时。两项已注册 `verify-e2e`，全量 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS（FAIL 0 / SKIP 0）**，证据见 `docs/design/verification.md`；接口与界面细节分别见 `docs/design/api-contract.md` §35 与 `docs/design/Hesio-UI原型设计说明.md` §9.27。本功能仅提供在线单向通知，不提供离线/邮件/短信推送、跨实例总线、事件持久化重放或业务数据变更的通用订阅；`SSE` 只是当前单实例内的实时加速，不是消息队列或推送服务；进入页面加载和手动刷新对账仍然可用。

### 浏览器历史与页内导航

- **平级切换只保留一个应用条目**：`web/src/router/index.js` 在路由历史层统一分流。工作台切换项目或筛选、侧栏功能入口、六个项目视图、全局搜索与通知面板、设置及工作区之间的切换覆盖当前历史条目，不在浏览器历史中逐页堆积。URL 仍随页面和项目上下文同步更新，刷新、收藏和复制地址不受影响。
- **下钻保留后退返回来源**：从列表真正进入事项详情（`/item/:itemId`）或资料详情（`/resources/:resourceId`）仍新增一条历史记录，浏览器后退可回到来源列表，前进可重新打开同一详情；旧式讨论、变更详情路径也按详情处理。平级页面的链接、程序式 `router.push` 与菜单导航共用同一策略，不需要各页面分别记忆。
- **验收**：真实无头 Chrome 完成工作台/项目上下文回归 **55/55 PASS**；浏览器历史专项 **39/39 PASS**，覆盖 17 次平级切换不增加中间条目、历史标题更新、事项详情新增记录以及后退恢复列表、前进恢复详情，过程无运行时异常。

## 文档

- 需求：`docs/requirements/`
- 软件设计规格（SDS v1.0）：`docs/design/Hesio软件设计规格说明书v1.0.docx`
- API 契约：`docs/design/api-contract.md`
- 验证报告：`docs/design/verification.md`
- 界面设计说明与截图：`docs/design/Hesio-UI原型设计说明.md`、`docs/design/screenshots/`
- 部署手册：`docs/design/deploy.md`（Spring Boot + MySQL 8 单机部署：systemd、Nginx 反代、环境变量、备份与排障）

## 范围与非目标

- 已实现需求 v0.7 的主要业务闭环；FR-07 在关系图页提供只读上下游影响视野、阻塞等待对象、传导/瓶颈热点与日期顺序提示，明确不作工期、产能或交付可行性承诺。FR-01 成员与角色提供项目成员页（负责人检索邀请、角色调整、转让负责人、移除，成员只读可见，AI 成员由 AI 协作页单独管理）。FR-10 贡献确认提供手工提交、基于客观事实的确定性草稿生成、版本化补充/更正、异议与处理、CSV 复盘导出与通知审计闭环（不调用 AI 为成员自动撰写贡献文案）；复盘 CSV 与审计本页 CSV 均由共享 `web/src/utils/csv.js` 先中和公式再按 RFC 4180 转义，导出文本不修改服务器中保存的原始记录。FR-11 提供按关键词与项目权限检索、六类业务事件通知（指派/验收与审核/@ 提及/计划变更/系统协作/阻塞提醒）、通知已读与退回未读、按项目×类型订阅及旧变更/讨论深链规范化，读取与分发由服务端按成员身份与归属校验；通知由进入页面/手动刷新及登录后的 SSE 实时事件流更新，断线自动重连并以 REST 对账；实时通道仅单实例内存广播，不保存或重放事件，不提供跨实例广播、离线/邮件/短信推送。FR-13 的 AI 协作成员支持项目负责人配置 AI 成员、事项委派、接受/完成/退回与通知/审计留痕；部门承接支持负责人配置项目内 AI 成员部门、登记父事项承接、经理或项目写角色代办将直接子事项指派给本部门执行成员，并支持受控撤回、保留追加历史与撤回后重新指派；含授权拒绝审计与归档只读（分管经理是承接记录中的快照；同一子事项同时仅一条生效指派；不提供部门撤销承接或按技能自动路由；AI 成员本身的智能体运行时不在本系统范围内，由外部自动化通过同一套 HTTP 接口或人工代为操作）。AI 任务提取为付费能力：支持 OpenAI 兼容的自定义 API 与官方 DeepSeek 服务；额度/订阅/支付为演示模拟，不接真实计费与支付渠道，调度为单实例进程内定时任务。FR-09 计划变更支持多事项字段/依赖申请、申请基线记录、批准前陈旧拦截、申请人或 owner 重新核对、退回/驳回与批准后不可变计划版本快照（不提供自动回滚、历史版本恢复或对旧项目补造版本）。FR-12 支持项目 JSON/CSV 导出、带 SHA-256 校验和的完整备份与同库恢复为新项目，归档后全业务写入冻结、保留历史只读查阅，归档前必须为未完成事项与待处理交付物逐项留下结项处置说明与跟进人决定，解除归档保留历史记录、再次归档追加新记录；恢复按用户名映射人类成员，不恢复通知、AI 提取建议、AI 设置/密钥与钱包流水（跨实例迁移还需按部署手册另行迁移库或文件介质）。FR-17 支持为交付物上传真实附件并保留版本历史；二进制文件仅保存在本机 `HESIO_FILES_DIR` 目录，项目 JSON/CSV 导出与完整备份只保留交付物元数据、不包含附件本体或存储键，恢复后的旧交付物显示为仅元数据，跨机迁移需单独迁移文件目录；不提供对象存储、断点续传、在线预览、病毒扫描或 OCR。项目日历导出可从设置页把未取消且有截止日的事项导出为 RFC 5545 `.ics` 供导入日历应用（负责人、成员与只读成员均可只读导出）；不提供日历事件写回、双向同步、提醒/通知推送、iTIP 邀请或外部订阅托管。事项阻塞可登记可选解除条件；有条件的阻塞必须通过 `POST /api/items/:itemId/unblock` 填写依据解除，依据只留在解除审计记录中（不写入通知内容），旧式无条件阻塞仍兼容；备份原样保留条件字段但不含依据历史；不提供解除审批、条件自动校验或依据附件。事项列表批量编辑仅供写角色原子更新同一项目最多50个未取消事项的负责人、验收人、阶段与截止日期，不提供批量删除、批量改状态/标题/优先级或跨项目操作。操作审计页供项目负责人查看自己的项目；本轮补齐 12 类动作筛选、严格日期/时区边界与 CSV 导出，「导出本页 CSV」只包含当前 20 条七列视图数据，「导出全部筛选结果」由服务端导出全部匹配的 11 列记录（不分页、仅只读，不写审计、不新增数据表/迁移）；不提供跨项目管理员视图、审计删除/保留期策略、定时导出或离线上传。事项类型提供 task、milestone、decision、issue（问题）四种；问题类型不引入缺陷严重度、问题编号规则、自动分派、SLA、「开始处理」以外的快捷流转或单设的关闭流程，开始处理复用既有状态权限；验收条件维护一次原子替换 1～50 条文本与顺序，已有条件可保留已满足状态，新条件总是待验证；不提供条件权重、分组模板、审批或自动勾选，也不允许通过维护接口直接改 `done`。工作台待确认行仍显示贡献快照的第一个关联事项标题（缺失时「贡献记录」），编号由当前关联事项 `code` 补齐；贡献确认页保留自身标题与事项标题快照。若事项被删除或项目不匹配，过期定位参数会被清理而不报数据错误。结项处置仅作归档前说明与交接留痕，不自动改写状态、派工或催办，详见上文范围说明。
- 不引入状态管理库、UI 组件库、WebSocket、SSO、多租户；通知实时通道采用单实例 SSE，不承诺跨实例、多活、离线推送或事件重放。
- 单实例 Spring Boot + 单机 MySQL 8 部署，不面向多实例/高并发横向扩展。

## 获取项目

```bash
git clone https://github.com/Lxxivy/Hesio.git
cd Hesio
pnpm run setup
pnpm run dev
```
