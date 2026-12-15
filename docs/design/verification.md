# Hesio 端到端验证报告（Spring Boot + MySQL 8）

- 运行标识：`20261215170857-7qw8`
- 运行时间：2026-12-15T17:08:57.011Z ～ 2026-12-15T17:10:02.065Z（65.1 s）
- 运行模式：本地模式（--local：重建 hesio_test 库 + 自启 Spring Boot jar + 静态托管/反代 + headless Chrome）
- 技术栈：Vue 3 + Vite 6（`web/`）；Java 21 + Spring Boot 3.5.5 + JdbcTemplate（`server/`）；MySQL 8（InnoDB，utf8mb4）
- 服务端 HTTP：http://127.0.0.1:3884/api；前端站点：http://127.0.0.1:14822
- 数据库：MySQL 8 · 127.0.0.1:3307 · 库 `hesio_test`（每次运行 DROP + CREATE 重建，由服务端启动时自动建表与写入种子）
- 运行环境：Node v26.4.0，pnpm 11.7.0，win32 10.0.26300
- 命令：`node scripts/verify-e2e.mjs --local`
- 结果：**合计 69 项，PASS 69 / FAIL 0 / SKIP 0** → 全部通过

## 分组统计

| 分组 | 合计 | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: | ---: |
| 环境与构建 | 6 | 6 | 0 | 0 |
| API 契约 | 34 | 34 | 0 | 0 |
| FR-13 数据约束 | 3 | 3 | 0 | 0 |
| AI 任务提取 | 3 | 3 | 0 | 0 |
| 主流程 | 4 | 4 | 0 | 0 |
| 前端渲染（headless Chrome） | 19 | 19 | 0 | 0 |

## 检查明细

| 分组 | 编号 | 检查项 | 结果 | 说明 |
| --- | --- | --- | --- | --- |
| 环境与构建 | ENV-01 | 服务端构建（Spring Boot bootJar，Gradle Wrapper） | PASS | exit 0（3416 ms）；产物 server/build/libs/hesio-server-1.0.0.jar |
| 环境与构建 | ENV-02 | 前端构建 pnpm --dir web run build | PASS | exit 0（5883 ms）；产物 web/dist/index.html 就绪 |
| 环境与构建 | ENV-03 | 重建一次性 MySQL 库 hesio_test（DROP + CREATE；服务端启动时自动建表 + seed） | PASS | mysql -u root -P 3307：`hesio_test` 已重建为空库 |
| 环境与构建 | ENV-04 | 启动真实服务端 java -jar hesio-server-1.0.0.jar（127.0.0.1:3884，随机端口，hesio_test 库） | PASS | GET /api/health → 200 ok=true version=1.0.0（就绪耗时 8945 ms，pid=20432）；环境 PORT=3884、HESIO_DB_URL=…/hesio_test、HESIO_SEED=true |
| 环境与构建 | ENV-05 | 服务端启动自动建表 + seed 基线（7 用户 / 3 项目 / 24 事项 / 4 讨论 / 3 变更 / 9 审计等）+ 审计只追加触发器 | PASS | 服务端启动自动建表 + seed：users=7（agent 1）、projects=3、stages=12、project_members=14、items=24、item_dependencies=16、item_acceptance=35、item_deliverables=10、discussions=4、messages=10、change_requests=3（change_request_items=6）、contribution_rows=7、notifications=5、audit_log=9、agent_delegations=0、sessions=0；表 24 张；触发器 [trg_audit_log_no_delete, trg_audit_log_no_update, trg_item_dependencies_no_cycle] |
| 环境与构建 | ENV-06 | 静态托管 dist + /api 反向代理（等价 Nginx 同源部署）冒烟 | PASS | 静态入口 http://127.0.0.1:14822/ → 200 text/html（含 #app）；入口脚本 /assets/index-CqiTgtPx.js → 200；代理 http://127.0.0.1:14822/api/health → 200 ok=true |
| API 契约 | API-01 | 健康检查 GET /api/health | PASS | {"ok":true,"version":"1.0.0"} |
| API 契约 | API-02 | 登录失败（错误密码）→ 401 + 统一错误体 + 不下发会话 | PASS | HTTP 401，error.code=invalid_credentials |
| API 契约 | API-03 | 智能体账号不可登录（agent/demo1234）→ 401/403 | PASS | HTTP 401，error.code=invalid_credentials（登录查询仅限 type=human） |
| API 契约 | API-04 | owner 登录成功（chen/demo1234）→ 200 + user + Session Cookie | PASS | HTTP 200，user.id=u-chen；Set-Cookie hesio_session（HttpOnly; SameSite=Lax; Path=/; Max-Age=604800） |
| API 契约 | API-05 | 会话查询 GET /api/auth/me（已登录 200 / 未登录 401） | PASS | chen → 200 u-chen；匿名 → 401 unauthorized |
| API 契约 | API-06 | 未登录访问受保护端点（11 个）→ 401 + 统一错误体 | PASS | 匿名 GET 11/11 个受保护端点均返回 401 unauthorized |
| API 契约 | API-07 | 登出 POST /api/auth/logout → 204 + 会话失效 + 清除 Cookie | PASS | li 登录 → 登出 204（空响应体、清 Cookie）→ /auth/me 401 |
| API 契约 | API-08 | 其余测试账号登录（li/wang/zhou/zhao） | PASS | li=u-li，wang=u-wang，zhou=u-zhou，zhao=u-zhao |
| API 契约 | API-09 | 项目列表 GET /api/projects（仅本人项目 + role/memberCount/itemCount） | PASS | chen → hesio(owner,7人/23项)、campus(owner,3/1)、ds(member,4/0)；zhao → hesio+campus 均 viewer；zhou → hesio(member)+ds(owner) |
| API 契约 | API-10 | 项目详情/阶段/成员 GET /api/projects/:id（含未知项目：403/404 不区分，不泄露存在性） | PASS | stages=[hesio:requirements, hesio:design, hesio:development, hesio:testing, hesio:release]；members 7 = owner 1 + member 5 + viewer 1（u-zhao=viewer、u-agent=member/type=agent）；未知项目 → 403 forbidden（有意不区分不存在/非成员，防项目存在性探测；契约 §4.6 的 404 偏差按真实行为接受） |
| API 契约 | API-11 | 项目权限隔离：非成员 403、viewer 可读 | PASS | zhou→/projects/campus 403；zhao→/projects/ds 403；zhao→/projects/hesio 200 viewer；zhou→/projects/hesio 200 member |
| API 契约 | API-12 | 事项列表 GET /api/items?project=hesio（形状、种子计数、DTO 字段） | PASS | total=23（doing 5 / review 3 / todo 9 / done 6，其中 milestone 3）；HE-0142：doing、owner u-li、blocked=true、验收 3 条(2 完成)、交付物 v2 登录态修复补丁.zip、依赖 HE-0140/HE-0135、下游 HE-0153 |
| API 契约 | API-13 | 事项分页（pageSize=5）与非法分页参数 400 | PASS | page1=5 条、page2=5 条且无重复、page5=3 条；page=0 与 pageSize=201 → 400 validation_error |
| API 契约 | API-14 | 事项筛选：status/type/owner/blocked/q 及组合 | PASS | status=doing→5；type=milestone→3；owner=u-chen→10；blocked=true→3；q=登录态→命中 HE-0142；review+u-chen→2 |
| API 契约 | API-15 | 事项列表跨项目隔离：viewer 可读、非成员 403 | PASS | zhao→hesio 23 条可读；zhou→hesio 23 条；zhou→campus 403；zhao→ds 403；campus 仅 HE-0162 |
| API 契约 | API-16 | 事项详情 GET /api/items/:id（含 404） | PASS | HE-0142：status=doing、owner=u-li、blocked=true、验收 3 条、交付物 1 个、dependsOn=[HE-0135,HE-0140]、downstream=[HE-0153]；不存在 → 404 not_found |
| API 契约 | API-17 | 事项下游 GET /api/items/:id/downstream | PASS | HE-0142 downstream=[HE-0153] |
| API 契约 | API-18 | 事项状态机/权限负例（409 非法迁移、400 驳回无原因、403 viewer 写、无部分落库） | PASS | review→todo 409 invalid_transition；review→doing 无原因 400 validation_error；仅 reason 400；zhao 写入 403 forbidden；复查 HE-0144 仍为 review |
| API 契约 | API-19 | 讨论列表 GET /api/discussions?project=hesio（分页形状 + 种子计数） | PASS | hesio 讨论 total=4，ds-1 messageCount=3、status=open、convertedItemId=null；缺 project 400；zhou→campus 403 |
| API 契约 | API-20 | 讨论详情 GET /api/discussions/:id（messages 形状 + 404） | PASS | ds-1 messages 3 条（ds-1-m1..m3），含 author/body/kind/createdAt；不存在 → 404 not_found；viewer 可读 |
| API 契约 | API-21 | 通知列表 GET /api/notifications（{items,unread} + unread 过滤） | PASS | chen：items 5 条、unread=3（n1,n2,n3）；unread=true → 3 条；zhao：items 0、unread 0 |
| API 契约 | API-22 | 变更列表 GET /api/changes?project=hesio（分页 + status 过滤 + 权限） | PASS | total=3（CR-08 approved / CR-09 pending / CR-10 revise）；status=pending → 仅 CR-09；zhou→campus 403；缺 project 400 |
| API 契约 | API-23 | 变更详情 GET /api/changes/:id（id 或 CR 编号 + before/after 快照 + 404） | PASS | CR-09 pending（种子），before/after 为阶段级文本快照：before.text=「11-26 → 11-28」→ after.text=「11-28 → 11-30」；affectedItems=[HE-0142,HE-0146,HE-0148,HE-0153]（4 条），reviewers=wang,lin；items 级 before/after 快照由 FLOW-C 新建变更断言；不存在 → 404 not_found |
| API 契约 | API-24 | 变更决策负例（400 缺理由 / 403 非审批人 / 409 已处理）且无副作用 | PASS | zhao approve 403；zhou revise 403；缺/空白理由 400 validation_error；CR-08 approve 409 conflict；CR-09 仍 pending，HE-0142 未变 |
| API 契约 | API-25 | 贡献列表 GET /api/contributions?project=hesio（{items}、聚合与筛选） | PASS | items 7 行 = confirmed 3 + pending 3 + disputed 1；u-wang 3 行（confirmed 仅 crow_4）；缺 project 400；非成员 403 |
| API 契约 | API-26 | 贡献确认/异议（200 状态流转 + viewer 403 + 空理由 400 + member 非本人 403） | PASS | zhao confirm→403；空理由 dispute→400；zhou 非本人→403；chen confirm crow_2/crow_6→confirmed（note 保留）；dispute crow_4→disputed（crow_4 原为 confirmed）；列表 confirmed=[crow_1,crow_2,crow_5,crow_6]（crow_5 为种子已有 confirmed）、disputed=[crow_4,crow_7] |
| API 契约 | API-27 | 搜索 GET /api/search（形状 + 可见范围 + hiddenCount + 负例） | PASS | chen q=登录：matters 含 HE-0142、hiddenCount=0；zhou q=内测：matters 含 HE-0153 且不含隐藏的 HE-0162，hiddenCount=1（campus 1 条隐藏）；缺/空白 q 400；非成员项目搜索 403 |
| API 契约 | API-28 | 审计列表 GET /api/audit（owner-only、分页、过滤、ISO 时间、倒序） | PASS | chen hesio：total=10 = 7 条种子（aud_seed_1..7 按时间倒序，aud_seed_1=chen accept HE-0142）+ 前序用例新写入的 3 条；最新一条 aud_f5067caa2f3d4b8dbab98878ab33d447；全部 ISO8601、字段齐全、createdAt 非递增；action=accept → 3 条（含 aud_seed_1）、actor=u-lin → 1 条（含 aud_seed_2）、组合过滤 → 1 条；page=2&pageSize=2 与全量切片一致；非法 action / pageSize=101 → 400；zhao/zhou 查 hesio 审计 403；zhou 无 project→total 0；chen 无 project→total 10（=hesio） |
| API 契约 | API-29 | 审计表 DB 触发器拒绝 UPDATE / DELETE（只追加） | PASS | 库内改前 hesio 审计 10 条（aud_seed_1 原 label「HE-0142 · 李思远 的贡献记录」、action=accept）；UPDATE → ERROR 1644 (45000) at line 1: audit_log is append-only: UPDATE is forbidden；DELETE → ERROR 1644 (45000) at line 1: audit_log is append-only: DELETE is forbidden；对本次新写入行 aud_f5067caa2f3d4b8dbab98878ab33d447 的 UPDATE → ERROR 1644 (45000) at line 1: audit_log is append-only: UPDATE is forbidden；改删被拒后 hesio 审计仍 10 条，aud |
| API 契约 | API-30 | 智能体成员 GET /api/agents（仅 type=agent，项目过滤 + 权限） | PASS | agents?project=hesio → [u-agent 何小协 type=agent]；无 project → 1 个；viewer 可读；非成员项目 403 |
| API 契约 | API-31 | FR-13 委派全链路：委派→重复 409→承接→完成→记录/审计/权限 | PASS | 审计目标 agent_delegation/dlg_dd1069a47f584e46bf6d01af9661bcff：[create, accept, update]，另有 HE-0159 事项 update 审计 1 条；chen 委派 HE-0159→u-agent：201 pending、事项 owner 变为 u-agent（状态仍 doing）；重复委派 409 delegation_exists；zhao 委派 403；委派给 u-li 400 agent_not_found；wang accept→accepted、重复 409；wang complete→completed（note 保留）、重复 409；完成后 owner 仍 u-agent；项目委派列表（itemId 过滤/全量）含该记录且 viewer 可读；zhou 非成员项目 403 |
| API 契约 | API-32 | 自助注册 POST /api/auth/register：参数校验 400 → 201 创建账号并自动登录（Cookie）→ 重名 409 → 新账号重新登录成功、项目列表为空 | PASS | 空对象 → 400 validation_error（details paths=["username","name","password"]）；用户名过短/密码过短/邮箱非法 → 400；合法注册 → 201 u_c66a2fac4a72400c9c50e6650defa6bb 并自动登录（Cookie 生效、/auth/me 200、/projects items=0）；重名 → 409 username_taken；重复邮箱 → 409 email_taken；logout 204 → 重新登录 200；错误密码 → 401 |
| API 契约 | API-33 | FR-13 AI 协作成员配置：工具/权限目录 → 新增（校验/权限/标签去重）→ 编辑 → 移除与审计 | PASS | 创建 3 个 AI 成员（id 形如 u-ai…，能力/工具按选择去重、未知工具 400）；校验 details 覆盖 6 字段；owner-only 新增/编辑/移除；默认 roleTitle=AI 协作成员、accessScope=project；部分 PATCH 保留字段；移除临时成员保留 users 行与历史审计（project_agent: create+update） |
| API 契约 | API-34 | FR-13 委派闭环：范围拒绝 → 接受/退回 → 负责人交还 → 通知 → 活动委派阻止移除 → 移除后不可委派 | PASS | 范围拒绝 403 agent_scope_denied；委派→201 pending owner→agent；accepted 期间重复委派 409 delegation_exists、移除 409 agent_has_active_delegations；退回（accepted/pending）→returned、备注追加/保留原因、负责人交还 u-chen、审计 reject、委派人收到通知；完成→completed/completed、负责人保持 agent、通知委派人；完成后可移除成员且历史委派 3 条保留、再委派 400 agent_not_found |
| FR-13 数据约束 | AG-01 | 表结构与约束：project_agents 复合主键 + 访问权限 CHECK；agent_delegations 状态机 CHECK 含 completed | PASS | project_agents(10 列，主键 project_id+user_id)；CHECK：status[(`status` in (_utf8mb4\'pending\',_utf8mb4\'accepted\',_utf8mb4\'completed\',_utf8mb4\'returned\',_utf8mb4\'cancelled\'))…]、action 含 completed、access_scope 3 取值；非 agent 配置 0、孤立配置 0、非 agent 承接 0、并发未结束委派 0 |
| FR-13 数据约束 | AG-02 | 闭环后置条件：每条委派都有 create 审计，且无遗留 pending/accepted 委派 | PASS | agent_delegations 共 4 条：{"returned":2,"completed":2}；缺失 create 审计 0 条；未结束委派 0 条 |
| FR-13 数据约束 | AG-03 | 成员配置唯一性：同一项目内 AI 成员姓名唯一（忽略大小写与首尾空格），每个 AI 身份只配置在一个项目 | PASS | project_agents 1 条，重名组 0，跨项目复用身份 0；唯一性在服务层 create/update 校验（同名新增/撞名改名均 400 validation_error） |
| AI 任务提取 | AI-01 | 自定义 API：负责人保存设置（密钥仅掩码）→ 测试连接 → 手动分析生成待审核建议 → 采纳创建事项 / 驳回；成员越权 403；官方额度初始 20 | PASS | 项目 AIOYI6IK；run=air_a69d4937bcda41ebae086e4222453769 模型 stub-e2e 生成 2 条 / 消息 2 条 / 耗时 12ms；采纳后事项 code=AIOYI6IK-0001；stub 调用 2 次 |
| AI 任务提取 | AI-02 | 官方额度：开通专业版（演示模拟支付）后额度 20 → 320，流水含订阅 +300；成员钱包相互独立（各 20） | PASS | 通过（无补充证据） |
| AI 任务提取 | AI-03 | 权限与边界：未登录访问 AI 接口 401；非项目成员 403；不存在的讨论 404；设置校验（非法 Base URL / 间隔越界 / 无 API Key）400 | PASS | 通过（无补充证据） |
| 主流程 | FLOW-A | 流程 A：登录 → 看板 → 详情提交成果 → 验收通过 → 审计留痕 | PASS | 看板列：todo 9 / doing 5 / review 3 / done 6，review 列含 HE-0166；chen 登录 → 看板 review 列含 HE-0166 → 提交交付物 v2「E2E 验收报告-20261215170857-7qw8.md」（v1 保留）→ PATCH done 200 → done 列含 HE-0166、review 列移除 → 审计新增 accept(HE-0166, before review→after done, ip=127.0.0.1) 与 create(deliverable dlv_59d0d22ff7f640d79778992203264981, v2)；hesio 审计 total=39 |
| 主流程 | FLOW-B | 流程 B：讨论转事项 → 新事项可查 → 讨论回写/系统消息/审计/重复转 409 | PASS | chen 将 ds-1 转为 HE-0167（HE-0167）：201 {item,discussion}；新事项 todo/owner chen/stage hesio:development/验收 2 条；ds-1.convertedItemId=HE-0167、messageCount=4（追加系统消息）；可按标题检索到；hesio 事项 total=24；重复转 409 conflict；zhao 转 ds-2 403 且 ds-2 仍未转；审计含 create(item HE-0167, after.title=E2E 转事项-20261215170857-7qw8) 与 update(discussion ds-1, detail=「讨论转化为事项 HE-0167」) |
| 主流程 | FLOW-C | 流程 C：计划变更申请 → 批准 → 事项 stage/due 更新 → 逐条审计/通知/重复审批 409 | PASS | chen 申请变更 CR-11（id=chg_80b7b86c319443cf9d11f3122a1a90a9）→ 201 pending（before HE-0153 testing/2025-11-30 → after release/2025-12-05）；zhao/zhou 审批 403、缺理由 400、负例后仍 pending；chen approve → 200 approved（decidedBy chen）；HE-0153 → hesio:release（发布）/2025-12-05（status=todo、owner 不变）；重复审批 409 conflict；审计 total 41 → 44（+3），含 approve「审批通过计划变更，应用 1 个事项」及 item update(HE-0153) before hesio:testing/2025-11-30 → a |
| 主流程 | FLOW-D | 流程 D：viewer 搜索只看到计数（隐藏内容不泄露）+ 只读权限 | PASS | 前置：zhou（ds owner）在 ds 建隐藏讨论「星河E2E-20261215170857-7qw8 内测隐藏标记讨论」（disc_6f34fc96f09e46e8bd00a243a35af16c），zhou 搜标记词可见且 hiddenCount=0（其唯一不可见项目 campus 无该词命中）；zhao（viewer，仅 hesio+campus）搜同一标记词：matters/discussions/changes/people 全为 0、hiddenCount=1（只看到计数，不泄露隐藏讨论内容）；zhao 搜「内测」：返回 3 条可见事项（仅 hesio/campus，含 campus 的 HE-0162）+ discussions 1 条 + changes 0 条，hiddenCount=1（仅 ds 隐藏标记讨论），不含隐藏 ds 讨论；zhao 读隐藏讨论详情 403 |
| 前端渲染（headless Chrome） | UI-ROUTE-01 | 路由 /login（登录页）渲染 | PASS | hash=#/login；h1=「让沟通 直接落成工作」；title=「登录 · Hesio」；bodyLength=246；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-02 | 路由 /register（注册页）渲染 | PASS | hash=#/register；h1=「创建账号」；title=「注册 · Hesio」；bodyLength=77；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| 前端渲染（headless Chrome） | UI-REGISTER | 注册页：空提交显示字段级校验错误（不调用 /auth/register），并有返回登录入口 | PASS | hash=#/register；h1=「创建账号」；空提交字段错误 3 条：["请输入姓名","请输入用户名","请输入密码"]；API：/api/auth/me |
| 前端渲染（headless Chrome） | UI-LOGIN | 登录页真实登录：POST /api/auth/login → cookie 生效 → /api/auth/me 返回 chen | PASS | 登录前 hash=#/login、h1=「让沟通 直接落成工作」；页面内 fetch 登录 200（u-chen），随后 /auth/me 200（u-chen）→ HttpOnly cookie 生效 |
| 前端渲染（headless Chrome） | UI-INDEX-AUTH | 旧入口 /index 与未知路径：已登录时回落到 #/workbench 工作台（无原型索引页 / 演示数据字样） | PASS | hash=#/workbench；h1=「工作台」；bodyLength=1034；API：GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/contributions?project=campus&member=u-chen→200，GET /api/items?project=campus&status=review&page=1&pageSize=100→200，GET /api/items?project=ds&status=review&page=1&pageSize=100→200，GET /api/con；未知路径 → #/workbench |
| 前端渲染（headless Chrome） | UI-ROUTE-03 | 路由 /workbench（工作台）渲染 | PASS | hash=#/workbench；h1=「工作台」；title=「个人工作台 · Hesio」；bodyLength=1034；API 15 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/items?project=campus&status=review&page=1&pageSize=100→200，GET /api/contributions?project=hesio&member=u-chen→200，GET /api/items?project=ds&status=review&page=1&pageSize=100→200，GET /api/cont）；数据加载断言 ^\/api\/pro |
| 前端渲染（headless Chrome） | UI-ROUTE-04 | 路由 /project/hesio/board（看板）渲染 | PASS | hash=#/project/hesio/board；h1=「工作事项看板」；title=「项目看板 · Hesio」；bodyLength=1217；API 5 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-05 | 路由 /project/hesio/timeline（时间轴）渲染 | PASS | hash=#/project/hesio/timeline；h1=「项目时间轴」；title=「项目时间轴 · Hesio」；bodyLength=1057；API 5 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-06 | 路由 /project/hesio/graph（关系图）渲染 | PASS | hash=#/project/hesio/graph?focus=HE-0142；h1=「事项关系图」；title=「事项关系图 · Hesio」；bodyLength=1086；API 6 个 2xx 调用（GET /api/auth/me→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio→200，GET /api/items?project=hesio&page=1&pageSize=100→200，GET /api/items/HE-0142/downstream→200）；数据加载断言 ^\/api\/items\?.*project=hesio & ^\/api\/items\/[^/]+\/downstream$ 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-07 | 路由 /item/HE-0142（事项详情）渲染 | PASS | hash=#/item/HE-0142；h1=「登录态失效时前端未跳转」；title=「事项详情 · Hesio」；bodyLength=1022；API 10 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/items/HE-0142→200，GET /api/projects/hesio/delegations?itemId=HE-0142→200，GET /api/contributions?project=hesio→200，GET /api/projects/hesio→200，GET /api/discussions?project=hesio&pageSize=6→200，GET /api/projects/hes）；数据加载断言 ^ |
| 前端渲染（headless Chrome） | UI-ROUTE-08 | 路由 /discussions（讨论）渲染 | PASS | hash=#/discussions；h1=「讨论」；title=「讨论与事项转化 · Hesio」；bodyLength=805；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/discussions?project=hesio&pageSize=100→200，GET /api/discussions/ds-1→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/discussions\?.*project= & ^\/api\/discussions\/[^/?]+$ 均命中；预期 401 守卫探针 0  |
| 前端渲染（headless Chrome） | UI-ROUTE-09 | 路由 /changes（计划变更）渲染 | PASS | hash=#/changes；h1=「计划变更」；title=「计划变更审批 · Hesio」；bodyLength=778；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/changes?project=hesio&pageSize=100→200，GET /api/changes/chg_80b7b86c319443cf9d11f3122a1a90a9→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/changes\?.*project= & ^\/api\/changes\/[^/?]+$ 均命中；预 |
| 前端渲染（headless Chrome） | UI-ROUTE-10 | 路由 /contribution（贡献确认）渲染 | PASS | hash=#/contribution?project=hesio；h1=「贡献确认」；title=「贡献确认 · Hesio」；bodyLength=938；API 6 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/contributions?project=hesio→200，GET /api/projects/hesio→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/contributions\?.*project= & ^\/api\/projects\/hesio$ 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-11 | 路由 /search（搜索）渲染 | PASS | hash=#/search；h1=「搜索与通知」；title=「搜索与通知 · Hesio」；bodyLength=820；API 4 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications?limit=50→200）；数据加载断言 ^\/api\/notifications 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-12 | 路由 /audit（审计）渲染 | PASS | hash=#/audit；h1=「操作审计与项目归档」；title=「审计与归档 · Hesio」；bodyLength=1724；API 5 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/audit?page=1&pageSize=20→200）；数据加载断言 ^\/api\/audit(\?\|$) 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-13 | 路由 /ai?project=hesio&tab=review（AI 任务提取）渲染 | PASS | hash=#/ai?project=hesio&tab=review；h1=「AI 任务提取」；title=「AI 任务提取 · Hesio」；bodyLength=822；API 10 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/projects/hesio/ai/settings→200，GET /api/projects/hesio/ai/runs?limit=30→200，GET /api/discussions?project=hesio&pageSize=100→200，GET /api/ai/wallet→200，GET /api/projects/hesio→200，GET /api/ |
| 前端渲染（headless Chrome） | UI-ROUTE-14 | 路由 /agents?project=hesio（AI 协作成员）渲染 | PASS | hash=#/agents?project=hesio；h1=「AI 协作成员」；title=「AI 协作成员 · Hesio」；bodyLength=1034；API 9 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/agents/catalog→200，GET /api/projects→200，GET /api/projects/hesio/delegations→200，GET /api/projects/hesio/agents→200，GET /api/projects/hesio→200，GET /api/projects/hesio/items→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/pro |
| 前端渲染（headless Chrome） | UI-GUARD | 路由守卫：未登录访问 /workbench 跳转 /login?redirect=/workbench，退出后 /auth/me=401；重新登录后 /contribution 正常渲染 | PASS | 页面内退出 204 → 重新加载 /workbench 被守卫重定向到 #/login?redirect=/workbench（h1=「让沟通 直接落成工作」，退出后 /auth/me=401）；重新登录 200 → 访问 /contribution：hash=#/contribution?project=hesio，h1=「贡献确认」，API：POST /api/auth/login→200，GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/contributions?project=hesio→200；预期 401 守卫探针 3 次 |
| 前端渲染（headless Chrome） | UI-SETTINGS | 设置页与顶栏入口：5 套主题即时切换并同步 URL；帮助弹窗可开可关；头像菜单可进设置；Ctrl+K 聚焦搜索 | PASS | 主题卡片 5 张；纸张→theme=paper、attr=paper、bg=rgb(243, 241, 236)、active=纸张、search=?e2e=22&theme=paper；恢复默认→ledger；帮助弹窗 455 字，Esc 已关闭；头像菜单项 ["个人设置","外观与主题","帮助与快捷键","退出登录"] → hash=#/settings?section=appearance；Ctrl+K → #/search?focus=1，焦点 INPUT.sb-input |

## 备注

- 已停止子进程 headless Chrome（pid=28576）
- 已停止子进程 Hesio API server（pid=20432）
- 服务端进程退出码 1；日志尾部：…localhost].[/]       : Initializing Spring DispatcherServlet 'dispatcherServlet' ⏎ 2026-12-16T01:09:16.735+08:00  INFO 20432 --- [hesio-server] [nio-3884-exec-2] o.s.web.servlet.DispatcherServlet        : Initializing Servlet 'dispatcherServlet' ⏎ 2026-12-16T01:09:16.736+08:00  INFO 20432 --- [hesio-server] [nio-3884-exec-2] o.s.web.servlet.DispatcherServlet        : Completed initialization in 1 ms

> 本报告由 `node scripts/verify-e2e.mjs --local` 自动生成；覆盖 API 契约、四条主流程与 13 路由 headless Chrome 渲染。