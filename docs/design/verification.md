# Hesio 端到端验证报告（t7）

> 本文件由 `scripts/verify-e2e.mjs` 自动生成并覆盖；每次运行使用全新临时 SQLite 库（`migrate` + `seed`）与随机端口。

## 结论

- 判定：**全绿（无 FAIL）**
- 合计：**55** 项 —— PASS **55** / FAIL **0** / SKIP **0**
- 退出码：**0**（0 = 无 FAIL；1 = 存在 FAIL 或运行器异常）
- 生成时间：2026-12-14T16:01:25.999Z（耗时 35.0 s）；运行标记：`20261214160051-2mvf`
- 运行模式：本地模式（--local：临时库 + 自起服务端 + 静态托管/反代 + headless Chrome）

## 环境与入口

- Node：v26.4.0；pnpm：11.7.0；平台：win32 10.0.26300
- 服务端 API：http://127.0.0.1:12039/api
- 前端站点（静态托管 + /api 反代）：http://127.0.0.1:12045
- 数据库：C:\Users\13060\AppData\Local\Temp\hesio-e2e-GkAnJf\hesio-e2e.sqlite（临时库：每次运行新建，结束后清理）
- 验证命令：`node scripts/verify-e2e.mjs --local`

## 覆盖范围与断言口径

- **环境与构建**：server/web 构建（web 以 `VITE_API_MODE=live`、`VITE_API_BASE=/api` 构建真实接口模式）→ 临时库 `migrate` + `seed` 并核对种子基线 → 启动 `node server/dist/index.js` 并等待 `/api/health` → 静态托管与 `/api` 反向代理冒烟。
- **API 契约（API-01～API-31）**：逐端点校验状态码与响应形状（health、登录/登出/me、项目与成员、事项列表/详情/状态机/验收/成果/阻塞/依赖/下游、讨论与转事项、通知、计划变更、贡献、搜索、审计、智能体与委派）；并校验异常路径 401/403/404/409/400、统一错误体 `{error:{code,message}}`、列表 `{total,items,page,pageSize}`、`Set-Cookie` 属性与审计表 DB 只追加触发器。
- **四条主流程（FLOW-A～FLOW-D）**：全部通过真实 HTTP 会话调用 API 完成，不直接改业务表（直接 SQLite 仅用于只读基线与审计触发器负例）。
  - A：chen 登录 → 看板 review 列含 HE-0166 → 详情追加交付物 v2（保留 v1）→ `PATCH status=done` 验收通过 → done 列出现/review 列移除 → 审计新增 accept(HE-0166) 与 create(deliverable v2)。
  - B：chen 将讨论 ds-1 转事项 → 201 `{item,discussion}` → 新事项可按标题检索、详情可查、hesio 事项数 +1 → ds-1 回写 convertedItemId 并追加系统消息 → 重复转 409、viewer 转 403 且无副作用 → 审计含 item create 与 discussion update。
  - C：chen 提交计划变更（HE-0153：stage testing→release、due 2025-11-30→2025-12-05，reviewers=[chen]）→ 非审批人 403、缺理由 400、状态仍 pending 且事项未变 → approve 200 → HE-0153 stage/due 更新 → 重复审批 409 → 审计含 change_request approve 与 item update 逐条记录 → 负责人 wang 收到通知。
  - D：viewer zhao 搜索时隐藏项目内容只计入 `hiddenCount` 不返回内容（前置：ds owner zhou 创建带唯一标记的隐藏讨论作正对照；zhao 搜唯一标记 → 四个结果数组为空、hiddenCount=1；泛词搜索仅返回可见项目内容）；zhao 只读：写事项/讨论/变更 403、读隐藏项目 403、审计 403 且无副作用。
- **前端渲染（headless Chrome，CDP）**：12 个 hash 路由 `/login` `/index` `/workbench` `/project/:id/board` `/project/:id/timeline` `/project/:id/graph` `/item/:id` `/discussions` `/changes` `/contribution` `/search` `/audit` 逐个整页打开（项目/事项 id 从 API 实取）；断言最终路径正确、有可读主标题 `h1`、正文已渲染、页面实际发起了预期的真实 API 调用（live 模式，无 mock 回退）；并监听 `Runtime.exceptionThrown`、`console.error`、`Log` 错误、`Network.loadingFailed`、非预期 ≥400 响应与 `window` error/unhandledrejection 事件——全部为 0 才算通过。另验证页面内真实登录（HttpOnly cookie 生效）、已登录访问 `/index` 可定位真实项目/事项入口（UI-INDEX-AUTH）与路由守卫（UI-GUARD：未登录访问 `/workbench` → `/login?redirect=/workbench`；页面内退出后 `/auth/me` → 401 且访问 `/workbench` 再次被重定向；重新登录后访问 `/contribution` 正常渲染并请求贡献数据）。
- **不在本脚本范围**：真实 Nginx/systemd/HTTPS 部署与服务器连通性、公网环境、视觉像素级回归与多浏览器兼容、性能/并发压测、真实大模型接入（FR-13 仅最小实现）。

## 口径裁定与偏差说明（按真实实现断言，已与队长确认）

- **路由口径 `/contribution`（单数）**：以现有 router 实现为准，`/contribution` 为规范路由；任务书里的 `/contributions` 是笔误，不加别名、不改 router。12 路由清单与 UI-ROUTE-10 / UI-GUARD 均按 `/contribution` 验证（UI-GUARD 断言重新登录后访问 `/contribution` 渲染并请求 `/api/contributions?project=`）。
- **未知项目不泄露存在性（API-10）**：`GET /api/projects/does-not-exist-e2e` 实测返回 403 `forbidden`（`requireProjectRole` 先按成员判定，与「非成员」返回一致），而 `docs/design/api-contract.md` §4.6 写的是 404 `not_found`。队长裁定这是有意的产品行为（防项目存在性探测），脚本断言「403 或 404 均可、错误体 code 与状态一致、message 非空、不含项目名」，实测 403 通过；契约文档该处属实现偏差（建议 t8 在契约中勘误，t7 不改他人文档）。
- **种子变更的 before/after 形状（API-23）**：种子变更 CR-08/CR-09/CR-10 的 `before`/`after` 是阶段级文本快照（如 CR-09：`before.text=「11-26 → 11-28」`、`after.text=「11-28 → 11-30」`），不含 `items` 数组；`before.items`/`after.items` 的逐事项快照只在新建变更时产生。API-23 对 CR-09 只断言对象形状、text 非空、affectedItems 4 条、reviewers、pending 决策字段为空与不存在 404；`before.items`/`after.items`（含 itemId/changes/after）由 FLOW-C 对本次新建并批准的变更断言。
- **`hiddenCount` 口径（API-27 / FLOW-D）**：`hiddenCount` = 不可见项目中命中关键词的事项 + 讨论（含消息）+ 变更条数之和，只给计数、不返回内容。zhou 的可见项目为 hesio(member) + ds(owner)，唯一不可见项目是 campus（其 HE-0162「内测邀请名单整理」含「内测」但不含 FLOW-D 的唯一标记词 `星河E2E-<runTag>`）；因此 zhou 搜标记词 `hiddenCount=0` 是正确行为（最初脚本期望 1 是假设错误，已按实测修正并在断言中注明依据）；zhou 搜「内测」得 `hiddenCount≥1`（API-27）。zhao（viewer，仅 hesio+campus）搜唯一标记词：四个结果数组均为空、`hiddenCount=1`（仅 ds 中由 zhou 创建的隐藏讨论）；zhao 搜「内测」：只返回 hesio/campus 可见内容（含 campus 的 HE-0162），ds 隐藏讨论只计入 `hiddenCount=1`；项目内搜索不计跨项目隐藏命中（`hiddenCount=0`）。后端 search 未发现漏算隐藏命中。
- **审计列表基线（API-28 / API-29）**：API-28 运行在前序写操作（状态机负例、贡献确认/异议等）之后，此时 hesio 审计为「7 条种子 + 本次新写入」，不能写死 total=7 或最新一条 id。脚本改为：种子 7 条（aud_seed_1..7）全部存在且按 createdAt 倒序、字段/ISO8601/项目归属逐条校验、createdAt 非递增、action/actor/组合过滤自洽、分页与全量切片一致、owner-only 403、默认项目范围；触发器负例（API-29）改为动态读取 aud_seed_1 的原值（label/action/target_id/detail）和改前条数，并额外验证「本次运行新写入的最新审计行」同样不可 UPDATE，改删被拒后条数与行值完全不变。种子 7 条审计的基线由 ENV-03 在建库后、任何写操作之前直接查临时库核对（audit_log=7、hesio=7、project_id 为空 0 条）。
- **事项编号前缀（FLOW-B）**：种子事项编号沿用 mock 的 `HE-####`，事项编号规则应与之一致（`HE-<4 位序号>`）。首轮验证发现讨论转事项生成的新编号为 `HES-0001`（项目 key 误为 HES），是真实缺陷（见下节 F4，修复任务 t10）；脚本保留严格断言 `/^HE-\d{4}$/` 并校验不与 21 个种子事项编号冲突。
- **验证数据隔离**：每次运行使用独立临时目录下的全新 SQLite 库（migrate + seed）、随机空闲端口启动真实 `server/dist/index.js`、临时端口静态托管 `web/dist` 并反代 `/api`，运行后清理；不触碰 `server/data/` 或任何已有数据库。

## 缺陷 → 修复任务 → 复验结果

t7 遵循「只记录、不改他人代码」：验证中发现的缺陷均写入本轮报告并通知对应 owner / 队长，由队长分派独立修复任务，修复后由 t7 复跑复验。

| 缺陷 | 位置 | 现象与复现 | 修复任务 | 修复内容 | 复验结果（本次运行） |
| --- | --- | --- | --- | --- | --- |
| F1 审计页把项目列表 `{items}` 误当数组 | `web/src/views/AuditView.vue:100` | 登录后打开 `#/audit`：`projects.value = (await listProjects()) \|\| []` 把 `{items:[…]}` 直接当数组，computed 中 `projects.value.filter(...)` 抛 `TypeError: projects.value.filter is not a function`，页面无主标题且监听 console.error≥1。复现：t9 修复前运行 `node scripts/verify-e2e.mjs --local --skip-build` → UI-ROUTE-12 FAIL（h1=[]、console.error 含 filter is not a function）。 | **t9**（repair，owner views-detail，completed） | 改为 `projects.value = (await listProjects())?.items \|\| []` | **UI-ROUTE-12：PASS**（修复后 `#/audit` 渲染 h1「操作审计与项目归档」，`GET /api/audit?page=1&pageSize=20` 200，0 运行时错误；明细见 UI-ROUTE-12 行） |
| F2 贡献页两处把列表响应 `{items}` 误当数组 | `web/src/views/ContributionView.vue:122`、`:149` | 登录后打开 `#/contribution?project=hesio`：`:122` `projects.value = list \|\| []` 使 `projects.value.some(...)` 抛 `TypeError: …some is not a function`（路由初始 `project=hesio` 已带，仍因项目列表非数组在模板/computed 崩溃）；修复第一处后同一页 `loadRows()` 的 `rows.value = list \|\| []` 仍会把 `listContributions()` 的 `{items}` 当数组导致 `rows.some is not a function`（t9 复验时发现并一并修复）。复现：t9 修复前 `node scripts/verify-e2e.mjs --local --skip-build` → UI-ROUTE-10 FAIL、UI-GUARD 的重新登录后 `/contribution` 步骤 FAIL（h1=[]、console.error 含 some is not a function）。 | **t9**（repair，owner views-detail，completed） | `projects.value = list?.items \|\| []`；`rows.value = list?.items \|\| []`（贡献行数据源同样返回 `{items}`） | **UI-ROUTE-10：PASS；UI-GUARD：PASS**（修复后 `#/contribution?project=hesio` 渲染 h1「贡献确认」、请求 `/api/contributions?project=…` 200、0 运行时错误；明细见对应行） |
| F3 原型索引页把项目列表 `{items}` 误当数组 | `web/src/views/ProtoIndexView.vue:45-46` | 已登录访问 `#/index`：`const projects = (await listProjects()) \|\| []; const first = projects.find(...)` 抛 `TypeError: projects.find is not a function`，被 catch 成「项目定位失败」提示，无法生成真实项目/事项入口。复现：t9 修复前 `node scripts/verify-e2e.mjs --local --skip-build` → UI-INDEX-AUTH FAIL（页面含「项目定位失败」、无 `/project/<id>/board` 入口、console.error≥1）。 | **t9**（repair，owner views-detail，completed） | 改为 `const projects = (await listProjects())?.items \|\| []` | **UI-INDEX-AUTH：PASS**（修复后已登录 `/index` 无「项目定位失败」，页面链接含 `#/project/hesio/board` 等真实入口，`GET /api/projects` 200 并继续请求 `/api/projects/hesio/items?pageSize=1` 200，0 运行时错误；明细见 UI-INDEX-AUTH 行） |
| F4 讨论转事项生成的新事项编号前缀错误（`HES-0001`） | `server/src/db/seed.ts` 的 `PROJECT_KEYS.hesio`（原 “HES”）→ 事项编号生成 | 讨论 `ds-1` 转事项返回的新事项编号为 `HES-0001`，与项目既有事项编号 `HE-####`（21 条种子）及 UI/契约中的 `HE-xxxx` 不一致。复现：t10 修复前 `node scripts/verify-e2e.mjs --local` → FLOW-B FAIL「新事项编号格式 HE-xxxx：HES-0001 不匹配 /^HE-\d{4}$/」（其余转事项链路均正常）。 | **t10**（repair，owner backend-domain，completed） | `PROJECT_KEYS.hesio` 由 “HES” 改为 “HE”，并同步相关服务端测试断言 | **FLOW-B：PASS**（明细见 FLOW-B 行：新事项编号、可按标题检索、讨论回写、审计、重复转 409 等全部断言） |

> 说明：API-10 的「未知项目 403 vs 契约 404」不是待修缺陷，而是队长裁定接受的有意行为（不泄露项目存在性），已在上一节记录；其为 `docs/design/api-contract.md` §4.6 的实现偏差，建议文档勘误。

### 已知限制

- **campus 演示项目不与 hesio 共用 `HE` 前缀**：依据 `server/src/db/seed.ts`（`PROJECT_KEYS`）与数据库 `projects.project_key UNIQUE` 约束，`campus` 无法与 `hesio` 同用 `HE`；其唯一 seed 事项保留历史编号 `HE-0162`，在 campus 下新建事项编号为 `CAMP-####`（本轮 FLOW-B 的编号一致性断言只针对主项目 hesio 的新事项 `HE-<4 位序号>`）。这是演示数据的历史遗留，不影响主项目 Hesio 的编号一致性。
- **其余范围外事项**：真实 Nginx/systemd/HTTPS 部署与远程服务器连通性、FR-13 接入外部大模型、多浏览器/移动端视觉回归、并发性能压测均不在 t7 范围内（见上节「不在本脚本范围」）。

## 结果明细（PASS/FAIL 表）

| 编号 | 分组 | 检查项 | 结果 | 证据 / 说明 |
| --- | --- | --- | --- | --- |
| ENV-01 | 环境与构建 | 服务端构建 pnpm --dir server run build | PASS | exit 0（5465 ms）；产物 server/dist/index.js、dist/db/migrate.js、dist/db/seed.js 就绪（含迁移 SQL 拷贝） |
| ENV-02 | 环境与构建 | 前端构建 pnpm --dir web run build（VITE_API_MODE=live、VITE_API_BASE=/api） | PASS | exit 0（4415 ms）；产物 web/dist/index.html 就绪（构建环境 VITE_API_MODE=live、VITE_API_BASE=/api） |
| ENV-03 | 环境与构建 | 临时 SQLite 库 migrate + seed（种子基线：7 用户 / 3 项目 / 24 事项 / 4 讨论 / 3 变更 / 7 审计等） | PASS | migrate exit 0，seed exit 0；users=7（其中 agent 1：agent）、projects=3、stages=12、project_members=14、items=24（hesio 23 / campus 1 / ds 0；里程碑 3、draft 0）、discussions=4、messages=10、change_requests=3、change_request_items=6、contribution_rows=7、notifications=5、audit_log=7（hesio 7、无项目 0）、agent_delegations=0、sessions=0、item_acceptance=35、item_deliverables=10、item_dependencies=16；触发器：trg_audit_log_no_delete、trg_audit_log_no_update |
| ENV-04 | 环境与构建 | 启动真实服务端 node server/dist/index.js（127.0.0.1:12039，随机端口，临时库） | PASS | GET /api/health → 200 ok=true version=1.0.0（就绪耗时 943 ms，pid=36556）；DB 文件 C:\Users\13060\AppData\Local\Temp\hesio-e2e-GkAnJf\hesio-e2e.sqlite；环境 DATABASE_PATH=临时库、HOST=127.0.0.1、PORT=12039、NODE_ENV=test、COOKIE_SECURE=false |
| ENV-05 | 环境与构建 | 静态托管 dist + /api 反向代理（等价 Nginx 同源部署）冒烟 | PASS | 静态入口 http://127.0.0.1:12045/ → 200 text/html（含 #app）；入口脚本 /assets/index-ByifqCu5.js → 200；代理 http://127.0.0.1:12045/api/health → 200 ok=true |
| API-01 | API 契约 | 健康检查 GET /api/health | PASS | {"ok":true,"version":"1.0.0"} |
| API-02 | API 契约 | 登录失败（错误密码）→ 401 + 统一错误体 + 不下发会话 | PASS | HTTP 401，error.code=invalid_credentials |
| API-03 | API 契约 | 智能体账号不可登录（agent/demo1234）→ 401/403 | PASS | HTTP 401，error.code=invalid_credentials（登录查询仅限 type=human） |
| API-04 | API 契约 | owner 登录成功（chen/demo1234）→ 200 + user + Session Cookie | PASS | HTTP 200，user.id=u-chen；Set-Cookie hesio_session（HttpOnly; SameSite=Lax; Path=/; Max-Age=604800） |
| API-05 | API 契约 | 会话查询 GET /api/auth/me（已登录 200 / 未登录 401） | PASS | chen → 200 u-chen；匿名 → 401 unauthorized |
| API-06 | API 契约 | 未登录访问受保护端点（11 个）→ 401 + 统一错误体 | PASS | 匿名 GET 11/11 个受保护端点均返回 401 unauthorized |
| API-07 | API 契约 | 登出 POST /api/auth/logout → 204 + 会话失效 + 清除 Cookie | PASS | li 登录 → 登出 204（空响应体、清 Cookie）→ /auth/me 401 |
| API-08 | API 契约 | 其余测试账号登录（li/wang/zhou/zhao） | PASS | li=u-li，wang=u-wang，zhou=u-zhou，zhao=u-zhao |
| API-09 | API 契约 | 项目列表 GET /api/projects（仅本人项目 + role/memberCount/itemCount） | PASS | chen → hesio(owner,7人/23项)、campus(owner,3/1)、ds(member,4/0)；zhao → hesio+campus 均 viewer；zhou → hesio(member)+ds(owner) |
| API-10 | API 契约 | 项目详情/阶段/成员 GET /api/projects/:id（含未知项目：403/404 不区分，不泄露存在性） | PASS | stages=[hesio:requirements, hesio:design, hesio:development, hesio:testing, hesio:release]；members 7 = owner 1 + member 5 + viewer 1（u-zhao=viewer、u-agent=member/type=agent）；未知项目 → 403 forbidden（有意不区分不存在/非成员，防项目存在性探测；契约 §4.6 的 404 偏差按真实行为接受） |
| API-11 | API 契约 | 项目权限隔离：非成员 403、viewer 可读 | PASS | zhou→/projects/campus 403；zhao→/projects/ds 403；zhao→/projects/hesio 200 viewer；zhou→/projects/hesio 200 member |
| API-12 | API 契约 | 事项列表 GET /api/items?project=hesio（形状、种子计数、DTO 字段） | PASS | total=23（doing 5 / review 3 / todo 9 / done 6，其中 milestone 3）；HE-0142：doing、owner u-li、blocked=true、验收 3 条(2 完成)、交付物 v2 登录态修复补丁.zip、依赖 HE-0140/HE-0135、下游 HE-0153 |
| API-13 | API 契约 | 事项分页（pageSize=5）与非法分页参数 400 | PASS | page1=5 条、page2=5 条且无重复、page5=3 条；page=0 与 pageSize=201 → 400 validation_error |
| API-14 | API 契约 | 事项筛选：status/type/owner/blocked/q 及组合 | PASS | status=doing→5；type=milestone→3；owner=u-chen→10；blocked=true→3；q=登录态→命中 HE-0142；review+u-chen→2 |
| API-15 | API 契约 | 事项列表跨项目隔离：viewer 可读、非成员 403 | PASS | zhao→hesio 23 条可读；zhou→hesio 23 条；zhou→campus 403；zhao→ds 403；campus 仅 HE-0162 |
| API-16 | API 契约 | 事项详情 GET /api/items/:id（含 404） | PASS | HE-0142：status=doing、owner=u-li、blocked=true、验收 3 条、交付物 1 个、dependsOn=[HE-0135,HE-0140]、downstream=[HE-0153]；不存在 → 404 not_found |
| API-17 | API 契约 | 事项下游 GET /api/items/:id/downstream | PASS | HE-0142 downstream=[HE-0153] |
| API-18 | API 契约 | 事项状态机/权限负例（409 非法迁移、400 驳回无原因、403 viewer 写、无部分落库） | PASS | review→todo 409 invalid_transition；review→doing 无原因 400 validation_error；仅 reason 400；zhao 写入 403 forbidden；复查 HE-0144 仍为 review |
| API-19 | API 契约 | 讨论列表 GET /api/discussions?project=hesio（分页形状 + 种子计数） | PASS | hesio 讨论 total=4，ds-1 messageCount=3、status=open、convertedItemId=null；缺 project 400；zhou→campus 403 |
| API-20 | API 契约 | 讨论详情 GET /api/discussions/:id（messages 形状 + 404） | PASS | ds-1 messages 3 条（ds-1-m1..m3），含 author/body/kind/createdAt；不存在 → 404 not_found；viewer 可读 |
| API-21 | API 契约 | 通知列表 GET /api/notifications（{items,unread} + unread 过滤） | PASS | chen：items 5 条、unread=3（n1,n2,n3）；unread=true → 3 条；zhao：items 0、unread 0 |
| API-22 | API 契约 | 变更列表 GET /api/changes?project=hesio（分页 + status 过滤 + 权限） | PASS | total=3（CR-08 approved / CR-09 pending / CR-10 revise）；status=pending → 仅 CR-09；zhou→campus 403；缺 project 400 |
| API-23 | API 契约 | 变更详情 GET /api/changes/:id（id 或 CR 编号 + before/after 快照 + 404） | PASS | CR-09 pending（种子），before/after 为阶段级文本快照：before.text=「11-26 → 11-28」→ after.text=「11-28 → 11-30」；affectedItems=[HE-0142,HE-0146,HE-0148,HE-0153]（4 条），reviewers=wang,lin；items 级 before/after 快照由 FLOW-C 新建变更断言；不存在 → 404 not_found |
| API-24 | API 契约 | 变更决策负例（400 缺理由 / 403 非审批人 / 409 已处理）且无副作用 | PASS | zhao approve 403；zhou revise 403；缺/空白理由 400 validation_error；CR-08 approve 409 conflict；CR-09 仍 pending，HE-0142 未变 |
| API-25 | API 契约 | 贡献列表 GET /api/contributions?project=hesio（{items}、聚合与筛选） | PASS | items 7 行 = confirmed 3 + pending 3 + disputed 1；u-wang 3 行（confirmed 仅 crow_4）；缺 project 400；非成员 403 |
| API-26 | API 契约 | 贡献确认/异议（200 状态流转 + viewer 403 + 空理由 400 + member 非本人 403） | PASS | zhao confirm→403；空理由 dispute→400；zhou 非本人→403；chen confirm crow_2/crow_6→confirmed（note 保留）；dispute crow_4→disputed（crow_4 原为 confirmed）；列表 confirmed=[crow_1,crow_2,crow_5,crow_6]（crow_5 为种子已有 confirmed）、disputed=[crow_4,crow_7] |
| API-27 | API 契约 | 搜索 GET /api/search（形状 + 可见范围 + hiddenCount + 负例） | PASS | chen q=登录：matters 含 HE-0142、hiddenCount=0；zhou q=内测：matters 含 HE-0153 且不含隐藏的 HE-0162，hiddenCount=1（campus 1 条隐藏）；缺/空白 q 400；非成员项目搜索 403 |
| API-28 | API 契约 | 审计列表 GET /api/audit（owner-only、分页、过滤、ISO 时间、倒序） | PASS | chen hesio：total=10 = 7 条种子（aud_seed_1..7 按时间倒序，aud_seed_1=chen accept HE-0142）+ 前序用例新写入的 3 条；最新一条 aud_e02aaf555c11407da4f44a5add6003a4；全部 ISO8601、字段齐全、createdAt 非递增；action=accept → 3 条（含 aud_seed_1）、actor=u-lin → 1 条（含 aud_seed_2）、组合过滤 → 1 条；page=2&pageSize=2 与全量切片一致；非法 action / pageSize=101 → 400；zhao/zhou 查 hesio 审计 403；zhou 无 project→total 0；chen 无 project→total 10（=hesio） |
| API-29 | API 契约 | 审计表 DB 触发器拒绝 UPDATE / DELETE（只追加） | PASS | 库内改前 hesio 审计 10 条（aud_seed_1 原 label「HE-0142 · 李思远 的贡献记录」、action=accept）；UPDATE → audit_log is append-only: UPDATE is forbidden；DELETE → audit_log is append-only: DELETE is forbidden；对本次新写入行 aud_e02aaf555c11407da4f44a5add6003a4 的 UPDATE → audit_log is append-only: UPDATE is forbidden；改删被拒后 hesio 审计仍 10 条，aud_seed_1 原值保留；触发器 [trg_audit_log_no_delete, trg_audit_log_no_update] |
| API-30 | API 契约 | 智能体成员 GET /api/agents（仅 type=agent，项目过滤 + 权限） | PASS | agents?project=hesio → [u-agent 何小协 type=agent]；无 project → 1 个；viewer 可读；非成员项目 403 |
| API-31 | API 契约 | FR-13 委派全链路：委派→重复 409→承接→完成→记录/审计/权限 | PASS | 审计目标 agent_delegation/dlg_240f28729afc4a139b90735921f53521：[create, accept, update]，另有 HE-0159 事项 update 审计 1 条；chen 委派 HE-0159→u-agent：201 pending、事项 owner 变为 u-agent（状态仍 doing）；重复委派 409 delegation_exists；zhao 委派 403；委派给 u-li 400 agent_not_found；wang accept→accepted、重复 409；wang complete→returned（note 保留）、重复 409；完成后 owner 仍 u-agent；项目委派列表（itemId 过滤/全量）含该记录且 viewer 可读；zhou 非成员项目 403 |
| FLOW-A | 主流程 | 流程 A：登录 → 看板 → 详情提交成果 → 验收通过 → 审计留痕 | PASS | 看板列：todo 9 / doing 5 / review 3 / done 6，review 列含 HE-0166；chen 登录 → 看板 review 列含 HE-0166 → 提交交付物 v2「E2E 验收报告-20261214160051-2mvf.md」（v1 保留）→ PATCH done 200 → done 列含 HE-0166、review 列移除 → 审计新增 accept(HE-0166, before review→after done, ip=127.0.0.1) 与 create(deliverable dlv_7a93e61965904329bb459835c08b82d0, v2)；hesio 审计 total=16 |
| FLOW-B | 主流程 | 流程 B：讨论转事项 → 新事项可查 → 讨论回写/系统消息/审计/重复转 409 | PASS | chen 将 ds-1 转为 HE-0167（HE-0167）：201 {item,discussion}；新事项 todo/owner chen/stage hesio:development/验收 2 条；ds-1.convertedItemId=HE-0167、messageCount=4（追加系统消息）；可按标题检索到；hesio 事项 total=24；重复转 409 conflict；zhao 转 ds-2 403 且 ds-2 仍未转；审计含 create(item HE-0167, after.title=E2E 转事项-20261214160051-2mvf) 与 update(discussion ds-1, detail=「讨论转化为事项 HE-0167」) |
| FLOW-C | 主流程 | 流程 C：计划变更申请 → 批准 → 事项 stage/due 更新 → 逐条审计/通知/重复审批 409 | PASS | chen 申请变更 CR-11（id=chg_6854e24ef2e1405ab1e962c8bdc14f33）→ 201 pending（before HE-0153 testing/2025-11-30 → after release/2025-12-05）；zhao/zhou 审批 403、缺理由 400、负例后仍 pending；chen approve → 200 approved（decidedBy chen）；HE-0153 → hesio:release（发布）/2025-12-05（status=todo、owner 不变）；重复审批 409 conflict；审计 total 18 → 21（+3），含 approve「审批通过计划变更，应用 1 个事项」及 item update(HE-0153) before hesio:testing/2025-11-30 → after hesio:release/2025-12-05；wang 收到 change 通知「计划变更 CR-11 已生效」→ /items/HE-0153 |
| FLOW-D | 主流程 | 流程 D：viewer 搜索只看到计数（隐藏内容不泄露）+ 只读权限 | PASS | 前置：zhou（ds owner）在 ds 建隐藏讨论「星河E2E-20261214160051-2mvf 内测隐藏标记讨论」（disc_a450e2ff4a3e486aaf32d2ceb9bd3e88），zhou 搜标记词可见且 hiddenCount=0（其唯一不可见项目 campus 无该词命中）；zhao（viewer，仅 hesio+campus）搜同一标记词：matters/discussions/changes/people 全为 0、hiddenCount=1（只看到计数，不泄露隐藏讨论内容）；zhao 搜「内测」：返回 3 条可见事项（仅 hesio/campus，含 campus 的 HE-0162）+ discussions 1 条 + changes 0 条，hiddenCount=1（仅 ds 隐藏标记讨论），不含隐藏 ds 讨论；zhao 读隐藏讨论详情 403、搜 ds 403、项目内搜标记词 0 条；zhao 写事项/讨论/变更 403 且无副作用；审计 403 |
| UI-ROUTE-01 | 前端渲染（headless Chrome） | 路由 /login（登录页）渲染 | PASS | hash=#/login；h1=「让沟通 直接落成工作」；title=「登录 · Hesio」；bodyLength=351；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| UI-ROUTE-02 | 前端渲染（headless Chrome） | 路由 /index（原型索引页）渲染 | PASS | hash=#/index；h1=「让沟通 直接落成工作」；title=「原型索引 · Hesio」；bodyLength=870；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| UI-LOGIN | 前端渲染（headless Chrome） | 登录页真实登录：POST /api/auth/login → cookie 生效 → /api/auth/me 返回 chen | PASS | 登录前 hash=#/login、h1=「让沟通 直接落成工作」；页面内 fetch 登录 200（u-chen），随后 /auth/me 200（u-chen）→ HttpOnly cookie 生效 |
| UI-INDEX-AUTH | 前端渲染（headless Chrome） | 已登录访问 /index：原型索引页定位真实项目/事项入口（无「项目定位失败」） | PASS | hash=#/index；h1=「让沟通 直接落成工作」；bodyLength=834；页面链接 ["#/login","#/workbench","#/index","#/login","#/workbench","#/project/hesio/board","#/project/hesio/timeline","#/project/hesio/graph"]；API：GET /api/auth/me→200，GET /api/projects→200，GET /api/projects/hesio/items?pageSize=1→200 |
| UI-ROUTE-03 | 前端渲染（headless Chrome） | 路由 /workbench（工作台）渲染 | PASS | hash=#/workbench；h1=「工作台」；title=「个人工作台 · Hesio」；bodyLength=1040；API 13 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/items?ownerId=u-chen&page=1&pageSize=100→200，GET /api/items?project=hesio&status=review&page=1&pageSize=100→200，GET /api/items?project=campus&status=review&page=1&pageSize=100→200，GET /api/items?project=ds&status=review&page=1&pageSize=100→200，GET ）；数据加载断言 ^\/api\/projects$ & ^\/api\/items\? 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-04 | 前端渲染（headless Chrome） | 路由 /project/hesio/board（看板）渲染 | PASS | hash=#/project/hesio/board；h1=「工作事项看板」；title=「项目看板 · Hesio」；bodyLength=1219；API 3 个 2xx 调用（GET /api/auth/me→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-05 | 前端渲染（headless Chrome） | 路由 /project/hesio/timeline（时间轴）渲染 | PASS | hash=#/project/hesio/timeline；h1=「项目时间轴」；title=「项目时间轴 · Hesio」；bodyLength=1068；API 3 个 2xx 调用（GET /api/auth/me→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-06 | 前端渲染（headless Chrome） | 路由 /project/hesio/graph（关系图）渲染 | PASS | hash=#/project/hesio/graph?focus=HE-0142；h1=「事项关系图」；title=「事项关系图 · Hesio」；bodyLength=1097；API 4 个 2xx 调用（GET /api/auth/me→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200，GET /api/items/HE-0142/downstream→200）；数据加载断言 ^\/api\/items\?.*project=hesio & ^\/api\/items\/[^/]+\/downstream$ 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-07 | 前端渲染（headless Chrome） | 路由 /item/HE-0142（事项详情）渲染 | PASS | hash=#/item/HE-0142；h1=「登录态失效时前端未跳转」；title=「事项详情 · Hesio」；bodyLength=973；API 6 个 2xx 调用（GET /api/auth/me→200，GET /api/items/HE-0142→200，GET /api/projects/hesio→200，GET /api/discussions?project=hesio&pageSize=6→200，GET /api/changes?project=hesio&pageSize=50→200，GET /api/contributions?project=hesio→200）；数据加载断言 ^\/api\/items\/HE-0142$ & ^\/api\/projects\/hesio$ 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-08 | 前端渲染（headless Chrome） | 路由 /discussions（讨论）渲染 | PASS | hash=#/discussions；h1=「讨论」；title=「讨论与事项转化 · Hesio」；bodyLength=816；API 5 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/discussions?project=hesio&pageSize=100→200，GET /api/discussions/ds-1→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/discussions\?.*project= & ^\/api\/discussions\/[^/?]+$ 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-09 | 前端渲染（headless Chrome） | 路由 /changes（计划变更）渲染 | PASS | hash=#/changes；h1=「计划变更」；title=「计划变更审批 · Hesio」；bodyLength=789；API 5 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/changes?project=hesio&pageSize=100→200，GET /api/changes/chg_6854e24ef2e1405ab1e962c8bdc14f33→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/changes\?.*project= & ^\/api\/changes\/[^/?]+$ 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-10 | 前端渲染（headless Chrome） | 路由 /contribution（贡献确认）渲染 | PASS | hash=#/contribution?project=hesio；h1=「贡献确认」；title=「贡献确认 · Hesio」；bodyLength=949；API 4 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/contributions?project=hesio→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/contributions\?.*project= & ^\/api\/projects\/hesio$ 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-11 | 前端渲染（headless Chrome） | 路由 /search（搜索）渲染 | PASS | hash=#/search；h1=「搜索与通知」；title=「搜索与通知 · Hesio」；bodyLength=657；API 2 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=50→200）；数据加载断言 ^\/api\/notifications 均命中；预期 401 守卫探针 0 次 |
| UI-ROUTE-12 | 前端渲染（headless Chrome） | 路由 /audit（审计）渲染 | PASS | hash=#/audit；h1=「操作审计与项目归档」；title=「审计与归档 · Hesio」；bodyLength=1727；API 3 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/audit?page=1&pageSize=20→200）；数据加载断言 ^\/api\/audit(\?\|$) 均命中；预期 401 守卫探针 0 次 |
| UI-GUARD | 前端渲染（headless Chrome） | 路由守卫：未登录访问 /workbench 跳转 /login?redirect=/workbench，退出后 /auth/me=401；重新登录后 /contribution 正常渲染 | PASS | 页面内退出 204 → 重新加载 /workbench 被守卫重定向到 #/login?redirect=/workbench（h1=「让沟通 直接落成工作」，退出后 /auth/me=401）；重新登录 200 → 访问 /contribution：hash=#/contribution?project=hesio，h1=「贡献确认」，API：POST /api/auth/login→200，GET /api/auth/me→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/contributions?project=hesio→200；预期 401 守卫探针 2 次 |

按分组统计：环境与构建：PASS 5 / FAIL 0 / SKIP 0；API 契约：PASS 31 / FAIL 0 / SKIP 0；主流程：PASS 4 / FAIL 0 / SKIP 0；前端渲染（headless Chrome）：PASS 15 / FAIL 0 / SKIP 0

## 失败明细（期望 / 实际 / 复现）

无失败项。
## 运行观察与备注

- 服务端进程退出码 1；日志尾部：…el":30,"time":1797264083592,"pid":36556,"hostname":"gjh","reqId":"req-76","req":{"method":"GET","url":"/api/contributions?project=hesio","host":"127.0.0.1:12039","remoteAddress":"127.0.0.1","remotePort":12048},"msg":"incoming request"} ⏎ {"level":30,"time":1797264083593,"pid":36556,"hostname":"gjh","reqId":"req-76","res":{"statusCode":200},"responseTime":0.9668999999994412,"msg":"request completed"}
- 临时 SQLite 库、seed 数据与 Chrome 用户目录已清理（每次运行独立临时目录）

## 复现命令

```powershell
# 完整端到端（构建 + 临时库 migrate/seed + 真实服务端 + API 契约 + 四条主流程 + headless Chrome 12 路由）
node scripts/verify-e2e.mjs --local

# 回归测试与前端构建
pnpm --dir server run test
pnpm --dir web run build
```

脚本结构：`scripts/verify-e2e.mjs`（入口/环境/报告）、`scripts/e2e/harness.mjs`（断言登记、HTTP 会话、静态代理、CDP 驱动）、`scripts/e2e/api-checks.mjs`（API-01～API-31）、`scripts/e2e/flows.mjs`（FLOW-A～FLOW-D）、`scripts/e2e/ui-checks.mjs`（UI-ROUTE-01～12 / UI-LOGIN / UI-GUARD）。
