# Hesio 端到端验证报告（Spring Boot + MySQL 8）

- 运行标识：`20261230151540-i79v`
- 运行时间：2026-12-30T15:15:40.434Z ～ 2026-12-30T15:20:16.116Z（275.7 s）
- 运行模式：本地模式（--local：重建 hesio_test 库 + 自启 Spring Boot jar + 静态托管/反代 + headless Chrome）
- 技术栈：Vue 3 + Vite 6（`web/`）；Java 21 + Spring Boot 3.5.5 + JdbcTemplate（`server/`）；MySQL 8（InnoDB，utf8mb4）
- 服务端 HTTP：http://127.0.0.1:2654/api；前端站点：http://127.0.0.1:9307
- 数据库：MySQL 8 · 127.0.0.1:3307 · 库 `hesio_test`（每次运行 DROP + CREATE 重建，由服务端启动时自动建表与写入种子）
- 运行环境：Node v26.4.0，pnpm 11.7.0，win32 10.0.26300
- 命令：`node scripts/verify-e2e.mjs --local`
- 结果：**合计 189 项，PASS 189 / FAIL 0 / SKIP 0** → 全部通过

## 分组统计

| 分组 | 合计 | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: | ---: |
| 环境与构建 | 6 | 6 | 0 | 0 |
| API 契约 | 34 | 34 | 0 | 0 |
| FR-13 数据约束 | 3 | 3 | 0 | 0 |
| AI 任务提取 | 3 | 3 | 0 | 0 |
| FR-06 自由画布 | 4 | 4 | 0 | 0 |
| FR-12 数据可携带 | 4 | 4 | 0 | 0 |
| FR-01 成员管理 | 6 | 6 | 0 | 0 |
| FR-10 贡献证据 | 5 | 5 | 0 | 0 |
| FR-11 通知与订阅 | 6 | 6 | 0 | 0 |
| FR-05 项目资料库 | 5 | 5 | 0 | 0 |
| FR-07 影响视野 | 5 | 5 | 0 | 0 |
| FR-12 归档只读 | 4 | 4 | 0 | 0 |
| FR-12 归档结项处置 | 4 | 4 | 0 | 0 |
| FR-08 取消与重开 | 6 | 6 | 0 | 0 |
| FR-09 计划版本与依赖变更 | 5 | 5 | 0 | 0 |
| FR-03 事项层级与分解 | 3 | 3 | 0 | 0 |
| FR-13 部门承接与指派 | 9 | 9 | 0 | 0 |
| FR-17 成果附件 | 4 | 4 | 0 | 0 |
| FR-12 含附件备份包 | 3 | 3 | 0 | 0 |
| 可靠性回归：业务日期必须是真实存在的日历日期 | 1 | 1 | 0 | 0 |
| 账户安全：登录设备管理与密码修改 | 2 | 2 | 0 | 0 |
| 个人资料：姓名与邮箱自助更新 | 2 | 2 | 0 | 0 |
| 项目日历导出（第 7 轮） | 2 | 2 | 0 | 0 |
| FR-08 阻塞解除条件与依据 | 4 | 4 | 0 | 0 |
| 列表批量编辑（PATCH /items/batch） | 5 | 5 | 0 | 0 |
| 操作审计筛选与导出（第 10 轮） | 4 | 4 | 0 | 0 |
| 问题类型与验收条件（第 12 轮） | 5 | 5 | 0 | 0 |
| 通知实时事件流 SSE（第 13 轮） | 4 | 4 | 0 | 0 |
| 主流程 | 4 | 4 | 0 | 0 |
| 前端渲染（headless Chrome） | 37 | 37 | 0 | 0 |

## 检查明细

| 分组 | 编号 | 检查项 | 结果 | 说明 |
| --- | --- | --- | --- | --- |
| 环境与构建 | ENV-01 | 服务端构建（Spring Boot bootJar，Gradle Wrapper） | PASS | exit 0（2899 ms）；产物 server/build/libs/hesio-server-1.0.0.jar |
| 环境与构建 | ENV-02 | 前端构建 pnpm --dir web run build | PASS | exit 0（7907 ms）；产物 web/dist/index.html 就绪 |
| 环境与构建 | ENV-03 | 重建一次性 MySQL 库 hesio_test（DROP + CREATE；服务端启动时自动建表 + seed） | PASS | mysql -u root -P 3307：`hesio_test` 已重建为空库 |
| 环境与构建 | ENV-04 | 启动真实服务端 java -jar hesio-server-1.0.0.jar（127.0.0.1:2654，随机端口，hesio_test 库） | PASS | GET /api/health → 200 ok=true version=1.0.0（就绪耗时 12715 ms，pid=24096）；环境 PORT=2654、HESIO_DB_URL=…/hesio_test、HESIO_SEED=true |
| 环境与构建 | ENV-05 | 服务端启动自动建表 + seed 基线（7 用户 / 3 项目 / 24 事项 / 4 讨论 / 3 变更 / 9 审计等）+ 审计只追加触发器 | PASS | 服务端启动自动建表 + seed：users=7（agent 1）、projects=3、stages=12、project_members=14、items=24、item_dependencies=16、item_acceptance=35、item_deliverables=10、discussions=4、messages=10、change_requests=3（change_request_items=6）、contribution_rows=7、notifications=5、audit_log=9、agent_delegations=0、sessions=0；表 36 张；触发器 [trg_audit_log_no_delete, trg_audit_log_no_update, trg_item_dependencies_no_cycle] |
| 环境与构建 | ENV-06 | 静态托管 dist + /api 反向代理（等价 Nginx 同源部署）冒烟 | PASS | 静态入口 http://127.0.0.1:9307/ → 200 text/html（含 #app）；入口脚本 /assets/index-DRVbUCJl.js → 200；代理 http://127.0.0.1:9307/api/health → 200 ok=true |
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
| API 契约 | API-28 | 审计列表 GET /api/audit（owner-only、分页、过滤、ISO 时间、倒序） | PASS | chen hesio：total=10 = 7 条种子（aud_seed_1..7 按时间倒序，aud_seed_1=chen accept HE-0142）+ 前序用例新写入的 3 条；最新一条 aud_5d39692291484c00b8477b04c2c670f7；全部 ISO8601、字段齐全、createdAt 非递增；action=accept → 3 条（含 aud_seed_1）、actor=u-lin → 1 条（含 aud_seed_2）、组合过滤 → 1 条；page=2&pageSize=2 与全量切片一致；非法 action / pageSize=101 → 400；zhao/zhou 查 hesio 审计 403；zhou 无 project→total 0；chen 无 project→total 10（=hesio） |
| API 契约 | API-29 | 审计表 DB 触发器拒绝 UPDATE / DELETE（只追加） | PASS | 库内改前 hesio 审计 10 条（aud_seed_1 原 label「HE-0142 · 李思远 的贡献记录」、action=accept）；UPDATE → ERROR 1644 (45000) at line 1: audit_log is append-only: UPDATE is forbidden；DELETE → ERROR 1644 (45000) at line 1: audit_log is append-only: DELETE is forbidden；对本次新写入行 aud_5d39692291484c00b8477b04c2c670f7 的 UPDATE → ERROR 1644 (45000) at line 1: audit_log is append-only: UPDATE is forbidden；改删被拒后 hesio 审计仍 10 条，aud |
| API 契约 | API-30 | 智能体成员 GET /api/agents（仅 type=agent，项目过滤 + 权限） | PASS | agents?project=hesio → [u-agent 何小协 type=agent]；无 project → 1 个；viewer 可读；非成员项目 403 |
| API 契约 | API-31 | FR-13 委派全链路：委派→重复 409→承接→完成→记录/审计/权限 | PASS | 审计目标 agent_delegation/dlg_b0351687b2894f39b3225001405b4c17：[create, accept, update]，另有 HE-0159 事项 update 审计 1 条；chen 委派 HE-0159→u-agent：201 pending、事项 owner 变为 u-agent（状态仍 doing）；重复委派 409 delegation_exists；zhao 委派 403；委派给 u-li 400 agent_not_found；wang accept→accepted、重复 409；wang complete→completed（note 保留）、重复 409；完成后 owner 仍 u-agent；项目委派列表（itemId 过滤/全量）含该记录且 viewer 可读；zhou 非成员项目 403 |
| API 契约 | API-32 | 自助注册 POST /api/auth/register：参数校验 400 → 201 创建账号并自动登录（Cookie）→ 重名 409 → 新账号重新登录成功、项目列表为空 | PASS | 空对象 → 400 validation_error（details paths=["username","name","password"]）；用户名过短/密码过短/邮箱非法 → 400；合法注册 → 201 u_4f00e3ed042e4af7b61fc208810bc437 并自动登录（Cookie 生效、/auth/me 200、/projects items=0）；重名 → 409 username_taken；重复邮箱 → 409 email_taken；logout 204 → 重新登录 200；错误密码 → 401 |
| API 契约 | API-33 | FR-13 AI 协作成员配置：工具/权限目录 → 新增（校验/权限/标签去重）→ 编辑 → 移除与审计 | PASS | 创建 3 个 AI 成员（id 形如 u-ai…，能力/工具按选择去重、未知工具 400）；校验 details 覆盖 6 字段；owner-only 新增/编辑/移除；默认 roleTitle=AI 协作成员、accessScope=project；部分 PATCH 保留字段；移除临时成员保留 users 行与历史审计（project_agent: create+update） |
| API 契约 | API-34 | FR-13 委派闭环：范围拒绝 → 接受/退回 → 负责人交还 → 通知 → 活动委派阻止移除 → 移除后不可委派 | PASS | 范围拒绝 403 agent_scope_denied；委派→201 pending owner→agent；accepted 期间重复委派 409 delegation_exists、移除 409 agent_has_active_delegations；退回（accepted/pending）→returned、备注追加/保留原因、负责人交还 u-chen、审计 reject、委派人收到通知；完成→completed/completed、负责人保持 agent、通知委派人；完成后可移除成员且历史委派 3 条保留、再委派 400 agent_not_found |
| FR-13 数据约束 | AG-01 | 表结构与约束：project_agents 复合主键 + 访问权限 CHECK；agent_delegations 状态机 CHECK 含 completed | PASS | project_agents(10 列，主键 project_id+user_id)；CHECK：status[(`status` in (_utf8mb4\'pending\',_utf8mb4\'accepted\',_utf8mb4\'completed\',_utf8mb4\'returned\',_utf8mb4\'cancelled\'))…]、action 含 completed、access_scope 3 取值；非 agent 配置 0、孤立配置 0、非 agent 承接 0、并发未结束委派 0 |
| FR-13 数据约束 | AG-02 | 闭环后置条件：每条委派都有 create 审计，且无遗留 pending/accepted 委派 | PASS | agent_delegations 共 4 条：{"completed":2,"returned":2}；缺失 create 审计 0 条；未结束委派 0 条 |
| FR-13 数据约束 | AG-03 | 成员配置唯一性：同一项目内 AI 成员姓名唯一（忽略大小写与首尾空格），每个 AI 身份只配置在一个项目 | PASS | project_agents 1 条，重名组 0，跨项目复用身份 0；唯一性在服务层 create/update 校验（同名新增/撞名改名均 400 validation_error） |
| AI 任务提取 | AI-01 | 自定义 API：负责人保存设置（密钥仅掩码）→ 测试连接 → 手动分析生成待审核建议 → 采纳创建事项 / 驳回；成员越权 403；官方额度初始 20 | PASS | 项目 AIAA2GVE；run=air_eb1a9c682ebe411f9a867db0eb8fd6b2 模型 stub-e2e 生成 2 条 / 消息 2 条 / 耗时 16ms；采纳后事项 code=AIAA2GVE-0001；stub 调用 2 次 |
| AI 任务提取 | AI-02 | 官方额度：开通专业版（演示模拟支付）后额度 20 → 320，流水含订阅 +300；成员钱包相互独立（各 20） | PASS | 通过（无补充证据） |
| AI 任务提取 | AI-03 | 权限与边界：未登录访问 AI 接口 401；非项目成员 403；不存在的讨论 404；设置校验（非法 Base URL / 间隔越界 / 无 API Key）400 | PASS | 通过（无补充证据） |
| FR-06 自由画布 | CV-01 | 画布权限与创建：匿名 401 / 非成员 403 / viewer 只读 / 成员可写；资料卡校验与默认值、事项节点派生只读、重复放入 409、跨项目拒绝 | PASS | 通过（无补充证据） |
| FR-06 自由画布 | CV-02 | 拖动保存：批量坐标更新（updated/received）、重复保存幂等、校验/404/越权/跨项目拒绝；事项业务字段与 updated_at 不因拖动变化 | PASS | 通过（无补充证据） |
| FR-06 自由画布 | CV-03 | 资料卡编辑/删除与事项节点只读：字段校验、viewer 只读、移出事项不删除事项且可再次放入、跨项目/不存在节点 404、归档后全部写入 409 project_archived | PASS | 通过（无补充证据） |
| FR-06 自由画布 | CV-04 | 持久化与审计留痕（MySQL 只读）：canvas_nodes 结构与约束、FK/唯一键、节点终态与审计计数、归档项目只读快照 | PASS | canvas_nodes 终态 3 行；审计 create=5 / update=8；外键 fk_canvas_creator/fk_canvas_item/fk_canvas_project；唯一键 uk_canvas_item(project_id,item_id) |
| FR-12 数据可携带 | DT-01 | 导出：成员可导出 JSON/CSV、非成员/匿名拒绝；owner 导出含审计、member/viewer 不含；CSV 转义与公式注入防护；用户快照脱敏 | PASS | 项目 DTAA2M66（DTAA2M66）：用户 owner/member/viewer/outsider/restorer 各 1；事项 3（A doing+2 验收+委派 AI、B milestone 依赖 A 含逗号引号标题、C draft 以=开头）、资料卡 1（小数坐标 120.5/80.25）、讨论 1+消息 2、AI 成员 1、委派 1；导出权限 owner(含审计)/member/viewer(不含审计)；CSV 4 行×14 列解析通过，公式注入加 ' 前缀，引号转义正确 |
| FR-12 数据可携带 | DT-02 | 备份：仅 owner 可下载；hesio.backup.v1 + version 1 + sha256 校验和；附件头；范围含审计与全部协作数据且不含凭证；连续备份校验和稳定 | PASS | 备份 DTAA2M66：3 事项 / 4 验收 / 1 依赖 / 1 讨论 / 2 消息 / 1 画布节点 / 1 AI 成员 / 1 委派 / 14 审计；checksum=sha256:ad31dd5e02795026…；member/viewer/非成员/匿名均不可下载备份 |
| FR-12 数据可携带 | DT-03 | 恢复参数校验：匿名 401；空体/非 JSON/缺 data/错误 format/不支持的 version/篡改数据/伪造校验和均 400 invalid_backup 且不产生项目 | PASS | 拒绝样本：匿名(401 unauthorized)、not-json、空白体、{}、export 文件、version=2、缺 data、篡改 title、伪造/空 checksum → 全部 400 invalid_backup；失败后恢复员项目数仍为 0 |
| FR-12 数据可携带 | DT-04 | 同库往返恢复：成员按用户名映射（恢复者成为 owner，原 owner 降为 member）、ID/编号/负责人/依赖/委派/画布/讨论重建、小数坐标与校验和保持、审计落一条、原项目不变、重复恢复生成新副本、隔离不变 | PASS | 恢复：DTAA2M66/DTAA2M66 → DTAA2M66-2/DTAA2M66-2；成员 owner=恢复员、原 owner/member→member、viewer→viewer、AI 成员=同一账号；计数 {"stages":5,"members":5,"projectAgents":1,"agentDelegations":1,"items":3,"acceptance":4,"deliverables":0,"deliverableFiles":0,"dependencies":1,"discussions":1,"messages":2,"changeRequests":0,"changeRequestItems":0,"contributionRows":0,"canvasNodes":1,"resources":0,"resourceLinks":0,"departme |
| FR-01 成员管理 | MB-01 | 邀请候选检索：仅 owner 可用；姓名/用户名/邮箱不区分大小写，% 按字面匹配，分页边界与非法查询校验；排除已有成员与 AI 账号 | PASS | token=mbtaa2pt0 pid=MBAA2PT0 owner=u_3aa5cc0996384553aac48af04665dc6d |
| FR-01 成员管理 | MB-02 | 邀请成员：owner 添加成员/只读返回 201 与成员列表；被邀成员即时获得写权限、只读成员不可写不可管理；重复/非法/越权邀请被拒绝并写审计 | PASS | 成员加入后：owner=owner A=member B=viewer |
| FR-01 成员管理 | MB-03 | 角色变更与负责人转让：成员↔只读即时生效、角色未变/非法/非成员/负责人自降被拒；转让后新负责人获得完整管理权且唯一 owner 不变量保持 | PASS | 转让链：owner → 成员甲 → owner（两次转让后最终仍为唯一 owner） |
| FR-01 成员管理 | MB-04 | 移除成员：非负责人/只读不可移除；移除后立即失去读写与项目列表可见性；重复移除 404；可重新邀请并恢复权限；候选恢复列出被移除成员 | PASS | 通过（无补充证据） |
| FR-01 成员管理 | MB-05 | AI 成员隔离：新项目可建 AI 协作者且不出现在人类候选；成员接口拒绝邀请/改角色/移除 AI 账号（不产生孤立画像）；通过 AI 协作接口移除后成员关系与画像同步清理 | PASS | AI 成员 AI 助手 mbtaa2pt0 → u-ai_3514ded1b62247d4b761a19eeb1bdb7f 已通过 AI 协作接口创建并移除 |
| FR-01 成员管理 | MB-06 | 成员审计与数据不变量：17 条 project_member 审计（4 次加入 / 13 次更新或移除）before/after/actor 精确；每项目恰好一位 owner 且 projects.owner_id 与成员角色一致；无孤立/残留关系 | PASS | 审计分布：甲 8 / 乙 6 / 丙 2 / 原负责人 1 |
| FR-10 贡献证据 | CT-01 | 人工提交贡献证据：权限与参数校验、默认规范类型、初始版本/历史、待确认通知与列表筛选 | PASS | 权益：非成员 403、viewer 提交 403、成员仅本人或负责人代提；校验覆盖 title/kinds/itemIds/evidence/memberId；创建返回 manual/v1/history[submit] 与规范 kinds。 |
| FR-10 贡献证据 | CT-02 | 确认与异议：member 仅本人可确认/异议、负责人确认幂等、异议期间禁止确认、负责人处理（确认/退回补充）与版本历史 | PASS | 确认/异议/处理均写版本历史与审计；相同备注幂等；disputed 期间确认 409 无副作用；resolve 退回后 status=pending/note 清空。 |
| FR-10 贡献证据 | CT-03 | 补充与更正：仅负责人或本人可编辑、字段级校验与变更明细、版本递增、已确认记录更正后退回待确认、编辑通知 | PASS | 补充追加佐证并写 addedEvidence；更正 evidence 为整体替换并记录逐字段 from/to；已确认记录被更正后退回 pending 并清空备注；字段校验先于无变化判断。 |
| FR-10 贡献证据 | CT-04 | 按项目客观事实生成贡献证据：交付/复核/已批准变更/讨论发言归属、幂等跳过已引用事实、成员自助增量生成 | PASS | 生成不调用模型，只依据完成事项 owner、已完成事项 reviewer、approved 变更 applicant、text 发言者；证据 ref 稳定，已有 ref 跳过；member 可自助生成仅含新事实的草稿。 |
| FR-10 贡献证据 | CT-05 | 持久化与留痕：meta_json 版本/历史、审计动作与明细、通知矩阵、旧种子行向后兼容 | PASS | DB 四行 meta_json 可解析且版本/历史与响应一致；审计 15 条（create4/accept4/reject2/update5）逐条核对；通知矩阵按负责人 5、甲 6、乙 1、viewer 0；种子历史行仍返回旧字段并派生 kinds/source=legacy。 |
| FR-11 通知与订阅 | NF-01 | 通知生产者：指派/验收/提及落库 project_id，DTO 完整、@提及识别、同标题去重且不影响业务 | PASS | 甲 5 条（指派 2 / 验收 2 / 提及 1，projectId 全部归属）；乙 3 条；负责人/只读/非成员 0 条；去重后仍 5 行且标题修改生效 |
| FR-11 通知与订阅 | NF-02 | 通知已读/未读/全部已读：幂等、仅本人可操作、未读过滤与 kind/projectId 筛选、旧行 project_id=NULL 兼容 | PASS | 未登录 401；越权 404；kind=assign/review/mention 分别 2/2/1 且 unread 恒定；已读/退回幂等；read-all 更新 3 后二次 0；project_id=NULL 旧行可读可已读且被项目筛选排除 |
| FR-11 通知与订阅 | NF-03 | 通知订阅：目录与默认全开、按项目独立、空/未知/非布尔原子拒绝、部分更新持久化且不产生通知 | PASS | 目录 6 类默认全开；空/未知/非布尔/混合/非成员 404/未登录 401 全部拒绝且零写入；assign→review,review+system→项目 2 change 三次部分保存行数 3+1 与 updated_at/pausedKinds 均逐项核对 |
| FR-11 通知与订阅 | NF-04 | 订阅生效：关闭指派/验收/提及后真实生产者不再落通知且业务成功，恢复后送达，历史保留 | PASS | assign 关闭→t4 未通知；review 关闭→t2 通过未通知；mention 关闭→@未通知；全部业务成功；恢复后 t5 指派/验收与新讨论提及各送达 1 条（未读 1→2→3，行 6→7→8→9），历史 2 条验收/1 条提及仍在 |
| FR-11 通知与订阅 | NF-05 | 成员移出后的通知隔离：项目筛选隐藏历史但通知保留可读可标记，移出后新 @ 不再送达，订阅不可再写 | PASS | 移出后订阅项目仅项目 2（change 仍 false）；按原项目筛选 0 条但 unread=3；个人通知仍 9 条（8 条原项目 + 1 条 NULL 旧行）；原 @ 不落库；历史通知可标记已读（未读 3→2）；DB 行保留 9/8/5/3 |
| FR-11 通知与订阅 | NF-06 | 阻塞事件通知：登记/解除阻塞通知负责人并落库 project_id，本人操作不通知，退订 blocked 抑制分发且业务成功，恢复后送达 | PASS | t6：指派+1→阻塞+1（原因/操作者/link/projectId/未读完整）→重复阻塞409→解除+1→本人阻塞/解除共0通知；退订 blocked 后阻塞/解除业务成功但 0 通知；恢复后 t7 阻塞/解除各+1，乙 3→9 行、blocked 4 行、未读 0→6 |
| FR-05 项目资料库 | RS-01 | 资料 CRUD：成员可建可改、只读/非成员拒绝、字段校验与裁剪、列表类型计数、删除与审计 | PASS | 3 份资料（doc/decision/outcome）与 1 份临时资料完成 CRUD；viewer/outsider 写操作 403；空白/超长/非法类型 400；删除后计数 3 |
| FR-05 项目资料库 | RS-02 | 权限与归档：非成员隔离、跨项目引用拒绝、归档后只读且写操作 409、解除归档恢复写入 | PASS | 非成员/匿名/只读访问控制；跨项目 item/resource 引用 404 target_not_found 且未落库；归档后读取 200、全部写入 409 project_archived；解除归档恢复写入 |
| FR-05 项目资料库 | RS-03 | 引用关联闭环：事项/资料双向关联、规范化去重、输入校验、事项资料页、解除引用、删除级联与审计 | PASS | 事项引用 3 条 + 资料双向关联 1 条；重复/反向重复 409、自关联 400 invalid_link、越权 403、归档解除 409；事项资料页与详情双向一致；解除引用与删除资料级联清理生效，审计追加 update |
| FR-05 项目资料库 | RS-04 | 全局搜索：关键词命中资料标题/正文/来源、通配符按字面转义、项目与可见性过滤、结果字段 | PASS | 搜索命中资料正文/摘要/来源；100%_、_、% 均按字面量仅命中含字面字符的文档（LIKE 已转义）；外部成员不可见且限定无权限项目 403 |
| FR-05 项目资料库 | RS-05 | 备份与恢复：导出/备份包含资料与引用，恢复重建资源/关联/负责人映射且原项目不变、ID 全新、无悬空引用 | PASS | owner 备份与 viewer JSON 导出均含 3 资料 + 3 引用；恢复后新项目 IDs/links 全新、字典序与负责人映射保持、事件关联与上下文完整、已解除引用不复活；源项目数据不变且无跨项目悬空引用 |
| FR-07 影响视野 | IM-01 | 影响分析接口契约与访问控制（owner/member/viewer 可读，非成员/匿名拒绝） | PASS | 项目 IM28FDA，9 个事项，DAG 依赖 10 条；owner/member/viewer 均 200，非成员 403，匿名 401，不存在 404 |
| FR-07 影响视野 | IM-02 | 下游闭包、最长关键路径、等待前置与等待下游传导 | PASS | F：直接下游 2 / 可达 6；最长路径 3 跳 F→D1→D4→D5；等待前置 U2、等待下游 D1/D2；D1 下游汇合与分支符合结构 |
| FR-07 影响视野 | IM-03 | 下游瓶颈定位：阻塞、多前置汇合、多下游分支及其证据 | PASS | 5 处下游热点：D1 阻塞+分支（证据含原因与等待对象）；D3/D5 汇合；D2/D4 分支；D6 不列为热点 |
| FR-07 影响视野 | IM-04 | 排期传导：冲突、缺排期、有序、同日边界、逾期与已完成等项目状态 | PASS | 已验证 conflict/undetermined（焦点缺日期与下游缺日期）/ordered/clear/done、同日不冲突、逾期 ordered 且带免责；D4/D6/D1/F 已恢复 |
| FR-07 影响视野 | IM-05 | waitingOn 持久化到 items 与影响分析，解除/重阻塞清空或更新，并写入审计与校验 | PASS | waitingOn 落库/裁剪/清除并直接驱动影响分析；超长与缺原因 400，viewer 403，重复解除 409；审计含前后 waitingOn |
| FR-12 归档只读 | AR-01 | 归档前真实夹具与 owner 归档：状态落库、列表可见、信息完整；非 owner 不可归档/解除；不能夹带修改或重复归档 | PASS | 夹具覆盖事项、验收、交付物、依赖、阻塞、AI 成员/待接受委派、讨论、待审批变更、待确认贡献、资料引用与画布卡片；归档由 owner-only PATCH status=archived 完成并记录审计。 |
| FR-12 归档只读 | AR-02 | 归档期间项目/成员/事项/验收/交付物/依赖/阻塞全部拒绝写入；owner/member/viewer 仍可读取，原状态与审计通知不变 | PASS | 归档期间项目成员与事项写入均返回 409 project_archived；正常读取仍返回 200。 |
| FR-12 归档只读 | AR-03 | 归档期间变更/贡献/讨论/资料引用/画布/AI/委派全部冻结，既有数据不变；账户级钱包订阅仍可用；无新增通知或审计 | PASS | 项目域操作（含 owner）一律 409 project_archived 且不产生通知/审计；账户级钱包订阅不受项目归档影响。 |
| FR-12 归档只读 | AR-04 | 仅 owner 可用 {"status":"active"} 解除归档并记审计；解除后项目/成员/事项/验收/阻塞/变更/贡献/讨论/资料/画布/AI/委派新操作恢复 | PASS | 解除归档仅允许 owner 的裸 status=active，其他成员 403；恢复后各域既有记录可继续流转、新写入成功，并追加解除审计。 |
| FR-12 归档结项处置 | AC-01 | 归档预检：未完成事项与待验收交付物列全、只读可查不可改、owner 权限、跟进人范围；创建项目不产生处理记录 | PASS | 通过（无补充证据） |
| FR-12 归档结项处置 | AC-02 | 归档结项校验：缺清单/漏项/重复/未知项/非法处置/空说明/非法跟进人/超长/夹带修改等全部 400 validation_error，零落库零审计 | PASS | 通过（无补充证据） |
| FR-12 归档结项处置 | AC-03 | 合法混合处置归档：AI 成员可作后续跟进人；归档记录冻结阻断项原状态与说明；审计含完整处置；项目随即只读 | PASS | 通过（无补充证据） |
| FR-12 归档结项处置 | AC-04 | 归档记录只增不改：解除归档恢复协作并保留上一记录；再次归档追加新记录且旧记录不变；零阻断项可直接归档或仅记录整体说明 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-01 | doing 阻塞事项取消：清空阻塞快照、detach 删除直接依赖、下游自动解除并用新状态展示、写审计与变更通知 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-02 | 停用阻塞保留依赖（retain）：已取消上游保持为未满足前置，下游必须先移除依赖才能开始；新依赖被拒；普通成员可取消 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-03 | 权限与校验：匿名/只读/非成员/归档均拒绝；原因必填去空白限长；下游处置枚举；仅 todo/doing 可取消、仅 done 可重开；归档后写保护 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-04 | todo 被阻塞事项取消清空阻塞；阻断/解除阻断通知送达事项负责人；blocked 订阅可关闭/恢复且抑制实际分发 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-05 | done 事项重开：必填原因、回到 todo 清空取消/阻塞快照、保留验收与 reopenedAt；重算上下游依赖，重开上游阻断下游再开始，恢复完成后流程可再次执行 | PASS | 通过（无补充证据） |
| FR-08 取消与重开 | LC-06 | 下游能力：取消事项能在状态筛选与全局搜索中识别；JSON 导出保留取消/重开字段与边；CSV 输出 cancelled 且不阻塞；导出审计包含 reopen 历史 | PASS | 通过（无补充证据） |
| FR-09 计划版本与依赖变更 | PV-01 | 计划版本初始为空；批准首份变更生成 v1 完整快照、版本元数据、依赖预览与审计，读取受项目权限约束 | PASS | 项目 PVVP4PP，版本 pv_bbcafa9c0fcc48eb97312ebbf7fe3dd7 v1，变更 CR-01；snapshot 3 条；审计含依赖 item_dependency 新增与 approve V1；outside 403/匿名 401 |
| FR-09 计划版本与依赖变更 | PV-02 | 待审批申请基线陈旧：显示 planVersion/字段/依赖差异，批准 409 无副作用；仅申请人/owner 可重核，重核保留意图后批准生成 v3 | PASS | P2=CR-02 差异 4 项（planVersion,dueDate:PVVP4PP-0002,dueDate:PVVP4PP-0003,dependsOn:PVVP4PP-0003）；批准 409 无副作用；owner 重核后 appliedVersion=3；v3 B deps=[A,C]，新增 summary=1 |
| FR-09 计划版本与依赖变更 | PV-03 | 依赖移除生成 v4 并写移除审计；直接编辑同版本号字段也可触发 stale，重核后批准生成 v5；历史快照保持冻结 | PASS | v4 移除 2 条依赖并审计；P5 期间直接编辑使 baselineReview 仅报 dueDate 差异且 409；重核后生成 v5；v1–v4 快照值未被覆盖 |
| FR-09 计划版本与依赖变更 | PV-04 | 依赖变更校验：dependsOnItemIds 类型/自依赖/未知前置 400；成环 409；以已取消事项为新前置 409；拒绝均不生成版本或变更记录 | PASS | 非数组、自依赖、未知前置均 400 validation_error；B↔C 环 409 dependency_cycle；E→已取消D 409 invalid_transition；版本仍 5、变更数未增 |
| FR-09 计划版本与依赖变更 | PV-05 | 退回修订不生成计划版本；非待审批状态不可重核；版本列表、摘要和依赖审计可追溯 | PASS | P6=CR-06 revise 后版本仍 5；历史快照条目数 3 且关联/摘要保持；依赖审计 5 条（+B→A、+C→A、+B→C、−B→C、−C→A） |
| FR-03 事项层级与分解 | HI-01 | 父子事项创建与读模型：parent/children 直接引用、跨层不扁平化、列表/详情/成员可见、创建审计记录 parentId | PASS | 项目 HRB5NBA：用户 4；事项 5（A→B→C、A→D、独立 E）；创建审计 parentId 与 DTO 匹配；A 更名后 B.parent 同步 |
| FR-03 事项层级与分解 | HI-02 | 层级约束与权限：自环/后代环 409、跨项目/不存在/空串 400、只读拒绝、成员可建子事项、移动子树/解除上级并审计 | PASS | 环/不存在/跨项目/空串/超长均拒绝且无副作用；只读 403、成员可创建 F；B 子树 A→D→(解绑)→A 全链路 parent 引用与审计 before/after 正确 |
| FR-03 事项层级与分解 | HI-03 | 层级可携带：CSV 上级列、备份含 parent_id、恢复后按新主键重映射且不引用旧 ID；数据/迁移约束正确 | PASS | CSV 6 行上级列正确；备份含 parent_id；恢复为新项目 HRB5NBA-2，4 条父子边按新主键重映射且不引用旧 ID；FK SET NULL |
| FR-13 部门承接与指派 | DP-01 | 部门配置：仅 owner 可增改删，校验经理/执行成员与重名，经理调岗不与执行成员重叠，审计留痕 | PASS | 部门 3→删除 1 后 2 个；创建/更新/删除审计 9 条；经理调岗不重叠校验通过 |
| FR-13 部门承接与指派 | DP-A0 | 准备部门承接事项夹具（父事项、开放子事项、非本父事项子项、已完成项） | PASS | P1(DPRU6-0001) + 子事项 C1-C4 开放、C5/Cdone 已完成 + 无关事项 R1/R2/Cother/Pdone |
| FR-13 部门承接与指派 | DP-02 | 项目 owner 承接父事项给部门：仅 owner、校验开放/唯一、父事项负责人改为经理并通知/审计 | PASS | 承接 du_98b6c582815148ddbae3b4122a206077；P1 负责人 owner→研发经理-848229；通知：部门收到承接事项：DPRU6-0001 年度发布父事项-848229；审计 1 条 |
| FR-13 部门承接与指派 | DP-03 | 部门内指派子事项：仅本部门开放子项+project 授权执行成员，权限/范围拒绝写审计，负责人改派并通知执行成员 | PASS | 成功指派 2 条（C1→研发执行甲-848229 由 member 代办；C2→研发执行乙-848229 由 owner 代办），拒绝审计 7 条 |
| FR-13 部门承接与指派 | DP-04 | 部门任职调整与历史快照：移除执行成员后不能再派新子项，已指派记录保留姓名与上下文；有承接不可删部门 | PASS | 任职调整 [A1,A2]→[A1]→[]→[A1]；历史 3 条指派与 2 条成员快照保留；有承接时删除部门被 409 拒绝 |
| FR-13 部门承接与指派 | DP-05 | 归档只读与数据不变量：已归档项目全部部门写操作及指派被 409 拒绝、读取与历史快照保留且业务审计不增 | PASS | 归档后 6 类写入口均 409 project_archived；不改业务数据/审计；DPRU6 保留 2 部门、1 承接、3 指派，不变量 5 项通过 |
| FR-13 部门承接与指派 | DP-06 | FR-12 数据可携带：部门/成员/承接/指派随 owner 备份导出，恢复为新项目后配置、经理快照、历史指派与事项层级正确，原项目不变 | PASS | 恢复副本 DPRU6-2：2 部门 / 2 成员 / 1 承接 / 3 指派，全部重生成主键；经理快照 研发经理-848229、执行成员与三类历史指派对应关系保持 |
| FR-13 部门承接与指派 | DP-07 | 重复恢复独立副本与新主键；含不完整部门引用的备份可恢复有效记录，孤立部门/成员/承接/指派按原因跳过并报告，不污染原项目 | PASS | 重复恢复得到 DPRU6-3；部分不完整备份得到 DPRU6-4，跳过 2 部门 / 2 成员 / 1 承接 / 3 指派并报告原因；父级已漂移的历史指派照常保留 |
| FR-13 部门承接与指派 | DP-08 | 撤回部门指派：仅经理或项目写角色、保留追加历史，原负责人仍为成员时恢复，否则保留现负责人；可重新指派，归档后拒绝，备份恢复保留撤回快照 | PASS | p8=DPRU68：a1 撤销并恢复 owner，再指派 exec82；a3 撤销但保留人工负责人 member；备份恢复得到 DPRU68-2 并再次指派成功；归档后撤回 409 且无副作用 |
| FR-17 成果附件 | DF-01 | 成果附件上传：multipart 落盘/哈希/自动版本、无文件与空文件拒绝且不产生交付物 | PASS | 通过（无补充证据） |
| FR-17 成果附件 | DF-02 | 版本历史不可覆盖、下载独立鉴权与安全响应头、非成员不泄露存在性 | PASS | 通过（无补充证据） |
| FR-17 成果附件 | DF-03 | 20 MB 上限：超限 multipart 返回 JSON 413 且无交付物/无文件；取消与归档写入屏障 | PASS | 通过（无补充证据） |
| FR-17 成果附件 | DF-04 | 附件审计与备份诚实边界：审计留哈希、项目导出/备份不夹带二进制 | PASS | 通过（无补充证据） |
| FR-12 含附件备份包 | BP-01 | 含附件备份包仅 owner 可下载：真实 ZIP 仅含清单与按旧交付物 ID 命名的附件，不含随机存储键或明文本体；普通 JSON 备份保持无附件本体 | PASS | 项目 BPGG8：2 个真实附件（94 + 38 字节）+ 1 个旧元数据交付物；备份包 3377 字节，ZIP 条目 [backup.json, attachments/dlv_e695ad72be6c4292b3485c9d946b7c07.bin, attachments/dlv_c8e856e36bf94c918b9235e27ca89c43.bin] |
| FR-12 含附件备份包 | BP-02 | 含附件备份包经 HTTP 恢复为新项目：原/新 ID 和随机键全部重映射，两个附件逐字节可下载、旧元数据交付物仍无文件；旧 JSON 恢复路径不创建附件 | PASS | 恢复新项目 BPGG8-2：事项 BPGG8-0001…→item_4d360…，交付物 dlv→dlv 全部重映射，2 个附件逐字节校验通过；旧 JSON 路径 restored.deliverableFiles=0 |
| FR-12 含附件备份包 | BP-03 | 含附件备份包拒绝样本：匿名/空体/伪 ZIP/重复缺清单/未知目录越界条目/篡改清单/缺附件/多余附件/附件哈希不符均 400；晚期失败事务回滚、无新项目、无孤儿文件 | PASS | 拒绝样本 15 项；晚期失败（缺失/未登记/哈希不符）后数据库计数 25/6、存储目录 6 个文件均保持不变 |
| 可靠性回归：业务日期必须是真实存在的日历日期 | DATE-01 | 项目/事项/变更申请的起止日期拒绝不存在的日历日且无副作用，合法闰日与 null 保持可用 | PASS | 项目 DT7R7M、事项 DT7R7M-0001、变更申请 chg_c6f02e5398754500b9f8e96f4bc42639、讨论 disc_a79bedcf6ed34ac19e0839af07a763ee；项目/事项（直建+项目嵌套）/变更申请/讨论转事项均拒绝不存在的日期且数据未变；闰日与 null 可用 |
| 账户安全：登录设备管理与密码修改 | ACCT-01 | 登录设备列表隔离本人会话与令牌，撤销其他设备即时失效且当前会话受保护 | PASS | 用户 u_ec1254d4807046d6baaf96b49ee76103：3 个独立会话、仅本人可见/可撤销、无令牌字段、跨账号 404、当前设备 409、撤销后旧 cookie 401 且审计 1 条 |
| 账户安全：登录设备管理与密码修改 | ACCT-02 | 修改密码校验当前密码与新密码规则，成功后保留当前会话、撤销其他设备并使旧密码失效 | PASS | 用户 u_e418a4fa52ee49dcbb7db51d608e67e4：空/错/过短/过长/相同/错现密码均被拒且旧密码与会话不变；改密 200 撤销 2 个其他会话、当前保留；旧密码 401、新密码可登录、审计无密码 |
| 个人资料：姓名与邮箱自助更新 | PROF-01 | 仅允许修改自己的姓名和邮箱：匿名拒绝、身份字段不可改、非法格式与混合请求整体拒绝且无副作用 | PASS | 账号 e2e_prof_aa4gnx：匿名 401；不可修改身份字段被拒；空/超长/非法邮箱等 6 组校验及混合请求原子拒绝，资料保持原值 |
| 个人资料：姓名与邮箱自助更新 | PROF-02 | 更新姓名/邮箱后简称、登录凭据与审计同步，邮箱冲突/清空/无变化及会话保持符合预期 | PASS | 用户 e2e_prof2_aa4gvs：trim、shortName、邮箱登录切换、409 冲突、清空邮箱、无变化不审计；数据库与审计实证通过，会话未撤销 |
| 项目日历导出（第 7 轮） | CAL-01 | 项目日历 .ics：RFC 5545 转义/折行、截止日次日 DTEND、未取消与有截止日过滤、全部与开放范围 | PASS | 项目 CLXVH7（CLXVH7）：3 个事件来自待办特殊字符、进行中长标题里程碑、已完成闰日事项；取消/无截止日各 1 个被排除；物理行 ≤75 字节且有续行；scope=open 返回 2 个 |
| 项目日历导出（第 7 轮） | CAL-02 | 项目日历访问边界：匿名/非成员拒绝，成员与只读成员可读，跨项目隔离，非法范围 400，归档只读仍可导出，空项目无事件 | PASS | 匿名 401 / 外部账号 403 / member 与 viewer 200 / 非法 scope 400 / 不存在项目 404；归档后 viewer 仍可读 3 个事件；新建空项目仅 VCALENDAR 外壳 |
| FR-08 阻塞解除条件与依据 | BR-01 | 登记解除条件：裁剪持久化、viewer 可读、列表/影响分析带出、空白兼容与 1001 字校验 | PASS | 事项 BRZKZK-0001：条件「双方签署验收单，测试负责人确认通过」由 member 登记并裁剪保存；owner/viewer 详情、列表、影响分析均可读，外部/匿名拒绝；重复非法超长登记 400 且不破坏已有数据 |
| FR-08 阻塞解除条件与依据 | BR-02 | 解除必须登记依据：旧 DELETE 对有条件的阻塞 409，新 POST /unblock 校验必填/长度/权限/重复，写审计并清空快照 | PASS | 条件阻塞只能经新接口解除：缺/空/超长依据 400、无权限 401/403、旧 DELETE 409 release_evidence_required；member 解除成功清空阻塞四字段，依据「联调报告 #42 已通过，测试负责人已确认」写 update 审计 before/after/extra，重复解除 409 |
| FR-08 阻塞解除条件与依据 | BR-03 | 备份恢复保留未解除的解除条件：备份原始字段、恢复后受证据门槛保护、可凭依据解除 | PASS | 原项目事项 BRZKZK-0002 的解除条件「双方复测报告均由质量负责人签字后解除」随备份原文 block_release_condition 保存；恢复为新项目 BRZKZK-2 后 DTO 三字段与条件一致，旧 DELETE 仍 409，新接口填写「复测报告 QR-2026-08 已由质量负责人签字」后解除并清空 |
| FR-08 阻塞解除条件与依据 | BR-04 | 旧客户端兼容与生命周期清理：无/空白解除条件可用旧 DELETE，1000 字边界，取消时清空解除条件 | PASS | 兼容：无/空白 releaseCondition 可沿用旧 DELETE；1000 字条件/1000 字依据均可接受并逐字保留，超出 1000 拒绝；取消阻塞事项清空 blocked/reason/waitingOn/releaseCondition（防止残留条件泄露） |
| 列表批量编辑（PATCH /items/batch） | BE-01 | member 一次修改两个事项的负责人/验收人/阶段/截止日期：逐项 auditor 与分配通知，未选字段保持不变 | PASS | member 批量更新 BE26MP-0001/BE26MP-0002：负责人→新成员、验收人→owner、阶段→第二阶段、截止日期→2027-04-30；每项 1 条更新审计+1 条指派通知，未选字段/未选事项不变 |
| 列表批量编辑（PATCH /items/batch） | BE-02 | 请求白名单与校验：未知顶层字段/不可批量字段/空选择/重复/超过50项/空 changes/非法日期均 400 且不写入 | PASS | 12 类字段/参数校验 + 51 项上限均返回 400 validation_error 并定位字段；事项甲保持原值 |
| 列表批量编辑（PATCH /items/batch） | BE-03 | 权限边界：viewer 与非成员不能批量修改，匿名 401，任何 ID 不存在 404，数据库无副作用 | PASS | viewer/非成员 403、匿名 401；含不存在 ID 的整批请求 404；事项甲负责人、日期与审计均未变化 |
| 列表批量编辑（PATCH /items/batch） | BE-04 | 遇已取消事项整批原子回滚：前序事项不落库、无新增审计与指派通知，响应 409 invalid_transition | PASS | [丁, 已取消事项, 戊] 批次被 409 invalid_transition 整批拒绝：丁（先更新）与戊仍原负责人/原日期，审计 0 新增、指派通知 0 条 |
| 列表批量编辑（PATCH /items/batch） | BE-05 | 清空可空字段：reviewerId/stageId/dueDate=null 同批清空；重复指定同一负责人不重复发指派通知 | PASS | owner 同批将甲/乙的 reviewer、stage、dueDate 置空，并传保持不变的负责人；字段可空语义正确，无重复指派通知，审计再 +1 |
| 操作审计筛选与导出（第 10 轮） | AU-01 | 十二类审计动作筛选统一：/audit 与遗留项目级接口接受 delete/cancel/reopen，并真实过滤已产生的记录 | PASS | 12 个规范动作在两个列表接口均返回 200 且只含匹配 action；实际生成了 create/update×104/delete/cancel/reopen create/update/delete/cancel/reopen 记录；非法 action 仍 400 |
| 操作审计筛选与导出（第 10 轮） | AU-02 | 审计时间筛选严格且按真实时刻比较：拒绝不存在的日期、接受带时区偏移的同一时刻并保持精确毫秒边界 | PASS | 真实行 createdAt=2026-12-30T15:18:04.546Z；+08:00 同一时刻命中；±1ms 边界正确排除；2026-02-30/2026-13-01/2026-00-10/not-a-date/2025-02-29 均 400 |
| 操作审计筛选与导出（第 10 轮） | AU-03 | 全量筛选导出 GET /api/audit/export：CSV 元数据、UTF-8、跨页完整、组合过滤、公式注入防护与 RFC 4180 转义 | PASS | update 列表 total=103 单页 items=100；CSV=104 行（1 表头+103 数据），全列一致、中文标签与 BOM 正常；组合筛选与 /audit total 一致；带 = + 引号 + 逗号的 owner 姓名导出为 "'=SUM(1,1),""审计…""" 且解析回单格 |
| 操作审计筛选与导出（第 10 轮） | AU-04 | 审计导出权限与错误形状：匿名 401、项目 viewer 403、非法 action 400 validation_error，均不泄露 CSV | PASS | 匿名导出 401、viewer 导出 403 且无附件头/无表头；export 非法 action 与 2026-02-30 均 400 validation_error；viewer 列表 403 |
| 问题类型与验收条件（第 12 轮） | R12-ISSUE-01 | 问题类型可创建/查询/修改，无效类型被拒；讨论可转为问题事项 | PASS | 通过（无补充证据） |
| 问题类型与验收条件（第 12 轮） | R12-ISSUE-02 | 问题类型贯穿 JSON/CSV/ICS 导出与备份恢复 | PASS | 通过（无补充证据） |
| 问题类型与验收条件（第 12 轮） | R12-ACC-01 | 成员整单维护验收条件：重排/改写/新增/删除保留已满足状态，逐次审计且 no-op 不写审计 | PASS | 通过（无补充证据） |
| 问题类型与验收条件（第 12 轮） | R12-ACC-02 | 验收条件整单 PUT 严格校验、未知 id 409 且全单回滚，不落地任何部分修改 | PASS | 通过（无补充证据） |
| 问题类型与验收条件（第 12 轮） | R12-AI-01 | AI 自定义模型可提取 type=issue 建议（提示词声明问题类型）并采纳创建问题事项 | PASS | 通过（无补充证据） |
| 通知实时事件流 SSE（第 13 轮） | SSE-01 | 认证拒绝非 SSE JSON、合法会话收到标准 SSE 握手与权威未读数、跨用户频道隔离 | PASS | 认证失败体 application/json;charset=UTF-8 unauthorized；target ready={"type":"ready","unread":1,"heartbeatMs":5000,"connectionId":"sse_386609c3af2c"}（基线未读 1）；outsider 带 userId 参数仍仅见自身 0 未读 |
| 通知实时事件流 SSE（第 13 轮） | SSE-02 | 真实新建通知在提交后推送（ready→created），未读数/通知 DTO 与 REST 一致且不串用户 | PASS | 真实创建 NS033459-0002 后 target 收到 created，unread 1→2，通知 ntf_e5b6dfd7f94d43e2bd39f42da354db0a；局外人连接保持静默 |
| 通知实时事件流 SSE（第 13 轮） | SSE-03 | 已读/未读/全部已读实时变更、幂等重复不广播、失败归属不串用户 | PASS | created → read → unread → read → read-all 全部通过真实 SSE；每次幂等重复/越权均 0 广播。read/unread/read-all 权威 unread=1/2/0 与 REST 完全一致 |
| 通知实时事件流 SSE（第 13 轮） | SSE-04 | 每用户最多 32 条并发流（第 33 条 429 JSON）、断开释放名额后可重连、心跳注释保活 | PASS | 并发 32 条成功，第 33 条 HTTP429 JSON too_many_event_streams；客户端断开后 6754ms 重连成功；原连接继续收到 created(unread=1)，并在约 6.8s 内收到心跳注释 ping 1798643891260 \| ping 1798643896262 |
| 主流程 | FLOW-A | 流程 A：登录 → 看板 → 详情提交成果 → 验收通过 → 审计留痕 | PASS | 看板列：todo 9 / doing 5 / review 3 / done 6，review 列含 HE-0166；chen 登录 → 看板 review 列含 HE-0166 → 提交交付物 v2「E2E 验收报告-20261230151540-i79v.md」（v1 保留）→ PATCH done 200 → done 列含 HE-0166、review 列移除 → 审计新增 accept(HE-0166, before review→after done, ip=127.0.0.1) 与 create(deliverable dlv_b6ed90e2845a417689f833c43da03b28, v2)；hesio 审计 total=39 |
| 主流程 | FLOW-B | 流程 B：讨论转事项 → 新事项可查 → 讨论回写/系统消息/审计/重复转 409 | PASS | chen 将 ds-1 转为 HE-0167（HE-0167）：201 {item,discussion}；新事项 todo/owner chen/stage hesio:development/验收 2 条；ds-1.convertedItemId=HE-0167、messageCount=4（追加系统消息）；可按标题检索到；hesio 事项 total=24；重复转 409 conflict；zhao 转 ds-2 403 且 ds-2 仍未转；审计含 create(item HE-0167, after.title=E2E 转事项-20261230151540-i79v) 与 update(discussion ds-1, detail=「讨论转化为事项 HE-0167」) |
| 主流程 | FLOW-C | 流程 C：计划变更申请 → 批准 → 事项 stage/due 更新 → 逐条审计/通知/重复审批 409 | PASS | chen 申请变更 CR-11（id=chg_f82ed2afc3f74f8d90e8e19f122f0b22）→ 201 pending（before HE-0153 testing/2025-11-30 → after release/2025-12-05）；zhao/zhou 审批 403、缺理由 400、负例后仍 pending；chen approve → 200 approved（decidedBy chen）；HE-0153 → hesio:release（发布）/2025-12-05（status=todo、owner 不变）；重复审批 409 conflict；审计 total 41 → 44（+3），含 approve「审批通过计划变更，应用 1 个事项，生成计划版本 V1」及 item update(HE-0153) before hesio:testing/2025 |
| 主流程 | FLOW-D | 流程 D：viewer 搜索只看到计数（隐藏内容不泄露）+ 只读权限 | PASS | 前置：zhou（ds owner）在 ds 建隐藏讨论「星河E2E-20261230151540-i79v 内测隐藏标记讨论」（disc_a49626146c2f478299a4c7e4101bce45），zhou 搜标记词可见且 hiddenCount=0（其唯一不可见项目 campus 无该词命中）；zhao（viewer，仅 hesio+campus）搜同一标记词：matters/discussions/changes/people 全为 0、hiddenCount=1（只看到计数，不泄露隐藏讨论内容）；zhao 搜「内测」：返回 3 条可见事项（仅 hesio/campus，含 campus 的 HE-0162）+ discussions 1 条 + changes 0 条，hiddenCount=1（仅 ds 隐藏标记讨论），不含隐藏 ds 讨论；zhao 读隐藏讨论详情 403 |
| 前端渲染（headless Chrome） | UI-ROUTE-01 | 路由 /login（登录页）渲染 | PASS | hash=#/login；h1=「让沟通 直接落成工作」；title=「登录 · Hesio」；bodyLength=246；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-02 | 路由 /register（注册页）渲染 | PASS | hash=#/register；h1=「创建账号」；title=「注册 · Hesio」；bodyLength=77；API 0 个 2xx 调用（GET /api/auth/me→401）；预期 401 守卫探针 1 次 |
| 前端渲染（headless Chrome） | UI-REGISTER | 注册页：空提交显示字段级校验错误（不调用 /auth/register），并有返回登录入口 | PASS | hash=#/register；h1=「创建账号」；空提交字段错误 3 条：["请输入姓名","请输入用户名","请输入密码"]；API：/api/auth/me |
| 前端渲染（headless Chrome） | UI-LOGIN | 登录页真实登录：POST /api/auth/login → cookie 生效 → /api/auth/me 返回 chen | PASS | 登录前 hash=#/login、h1=「让沟通 直接落成工作」；页面内 fetch 登录 200（u-chen），随后 /auth/me 200（u-chen）→ HttpOnly cookie 生效 |
| 前端渲染（headless Chrome） | UI-INDEX-AUTH | 旧入口 /index 与未知路径：已登录时回落到 #/workbench 工作台（无原型索引页 / 演示数据字样） | PASS | hash=#/workbench；h1=「工作台」；bodyLength=1053；API：GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/items?project=campus&status=review&page=1&pageSize=100→200，GET /api/items?project=ds&status=review&page=1&pageSize=100→200；未知路径 → #/workbench |
| 前端渲染（headless Chrome） | UI-ROUTE-03 | 路由 /workbench（工作台）渲染 | PASS | hash=#/workbench；h1=「工作台」；title=「个人工作台 · Hesio」；bodyLength=1053；API 17 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/items?project=campus&status=review&page=1&pageSize=100→200，GET /api/items?project=ds&status=review&page=1&pageSize=100→200）；数据加载断言 ^\/api\/pro |
| 前端渲染（headless Chrome） | UI-ROUTE-04 | 路由 /project/hesio/board（看板）渲染 | PASS | hash=#/project/hesio/board；h1=「工作事项看板」；title=「项目看板 · Hesio」；bodyLength=1271；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects/hesio→200，GET /api/notifications?limit=1→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守卫探针 |
| 前端渲染（headless Chrome） | UI-ROUTE-05 | 路由 /project/hesio/timeline（时间轴）渲染 | PASS | hash=#/project/hesio/timeline；h1=「项目时间轴」；title=「项目时间轴 · Hesio」；bodyLength=1090；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects/hesio→200，GET /api/notifications?limit=1→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects\/hesio$ & ^\/api\/items\?.*project=hesio 均命中；预期 401 守 |
| 前端渲染（headless Chrome） | UI-ROUTE-06 | 路由 /project/hesio/graph（关系图）渲染 | PASS | hash=#/project/hesio/graph?focus=HE-0142；h1=「事项关系图」；title=「事项关系图 · Hesio」；bodyLength=1386；API 9 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects/hesio→200，GET /api/notifications?limit=1→200，GET /api/items?project=hesio&page=1&pageSize=100→200，GET /api/items/HE-0142/downstream→200，GET /api/items/HE-0142/impact |
| 前端渲染（headless Chrome） | UI-ROUTE-07 | 路由 /item/HE-0142（事项详情）渲染 | PASS | hash=#/item/HE-0142；h1=「登录态失效时前端未跳转」；title=「事项详情 · Hesio」；bodyLength=1159；API 13 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/items/HE-0142→200，GET /api/discussions?project=hesio&pageSize=6→200，GET /api/projects/hesio/delegations?itemId=HE-0142→200，GET /api/projects/hes）；数据加载断言 ^ |
| 前端渲染（headless Chrome） | UI-ROUTE-08 | 路由 /discussions（讨论）渲染 | PASS | hash=#/discussions?project=hesio；h1=「讨论」；title=「讨论与事项转化 · Hesio」；bodyLength=821；API 12 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio→200，GET /api/discussions?project=hesio&pageSize=100→200，GET /api/discussions/ds-1→200，GET /api/discussions/）；数据 |
| 前端渲染（headless Chrome） | UI-ROUTE-09 | 路由 /changes（计划变更）渲染 | PASS | hash=#/changes；h1=「计划变更」；title=「计划变更审批 · Hesio」；bodyLength=938；API 11 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio→200，GET /api/projects/hesio/plan-versions→200，GET /api/projects/hesio/items?pageSize=100→200，GET /api/chang）；数据加载断言 ^\/api\/proj |
| 前端渲染（headless Chrome） | UI-ROUTE-10 | 路由 /contribution（贡献确认）渲染 | PASS | hash=#/contribution?project=hesio；h1=「贡献确认」；title=「贡献确认 · Hesio」；bodyLength=1495；API 10 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects/hesio→200，GET /api/contributions?project=hesio→200，GET /api/projects/hesio/members→200，GET /api/items?project=hes）；数 |
| 前端渲染（headless Chrome） | UI-ROUTE-11 | 路由 /search（搜索）渲染 | PASS | hash=#/search；h1=「搜索与通知」；title=「搜索与通知 · Hesio」；bodyLength=1274；API 8 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications/subscriptions→200，GET /api/notifications?limit=50→200，GET /api/notifications?limit=1→200，GET /api/notifications?limit=50→200）；数据加载断言 ^\/api\/notifications 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-12 | 路由 /audit（审计）渲染 | PASS | hash=#/audit；h1=「操作审计与项目归档」；title=「审计与归档 · Hesio」；bodyLength=1871；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/audit?page=1&pageSize=20→200）；数据加载断言 ^\/api\/audit(\?\|$) 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-13 | 路由 /ai?project=hesio&tab=review（AI 任务提取）渲染 | PASS | hash=#/ai?project=hesio&tab=review；h1=「AI 任务提取」；title=「AI 任务提取 · Hesio」；bodyLength=841；API 12 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio/ai/settings→200，GET /api/projects/hesio/ai/proposals→200，GET /api/projects/hesio→200，GET /api/projects/h |
| 前端渲染（headless Chrome） | UI-ROUTE-14 | 路由 /agents?project=hesio（AI 协作成员）渲染 | PASS | hash=#/agents?project=hesio；h1=「AI 协作成员」；title=「AI 协作成员 · Hesio」；bodyLength=1050；API 11 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/agents/catalog→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio/delegations→200，GET /api/projects/hesio/agents→200，GET /api/projects/hesio→200，）；数 |
| 前端渲染（headless Chrome） | UI-ROUTE-15 | 路由 /project/hesio/list（事项列表）渲染 | PASS | hash=#/project/hesio/list；h1=「事项列表」；title=「项目事项列表 · Hesio」；bodyLength=2021；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects/hesio→200，GET /api/notifications?limit=1→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/projects\/hesio$ & ^\/api\/items\?project=hesi |
| 前端渲染（headless Chrome） | UI-ROUTE-16 | 路由 /project/hesio/canvas（自由画布）渲染 | PASS | hash=#/project/hesio/canvas；h1=「自由画布」；title=「自由画布 · Hesio」；bodyLength=938；API 8 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects/hesio/canvas→200，GET /api/projects/hesio→200，GET /api/notifications?limit=1→200，GET /api/items?project=hesio&page=1&pageSize=100→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/projects\/he |
| 前端渲染（headless Chrome） | UI-ROUTE-17 | 路由 /settings?section=data（设置 · 数据导出、备份与恢复）渲染 | PASS | hash=#/settings?section=data；h1=「设置」；title=「设置 · Hesio」；bodyLength=1918；API 8 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/auth/sessions→200）；数据加载断言 ^\/api\/projects$ 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-18 | 路由 /members?project=hesio（项目成员）渲染 | PASS | hash=#/members?project=hesio；h1=「项目成员」；title=「项目成员 · Hesio」；bodyLength=1442；API 7 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio→200）；数据加载断言 ^\/api\/projects$ & ^\/api\/projects\/hesio$ 均命中；预期 401 守卫探针 0 次 |
| 前端渲染（headless Chrome） | UI-ROUTE-19 | 路由 /departments?project=hesio（部门承接与子事项指派）渲染 | PASS | hash=#/departments?project=hesio；h1=「部门承接与子事项指派」；title=「部门承接与指派 · Hesio」；bodyLength=569；API 11 个 2xx 调用（GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/projects→200，GET /api/notifications?limit=1→200，GET /api/projects/hesio/departments→200，GET /api/projects/hesio/department-undertakings→200，GET /api/projects/hesio/agents→200， |
| 前端渲染（headless Chrome） | UI-LIST | 列表视图：六视图切换含「列表」并高亮、写角色 9 列表头、状态快速筛选写回 URL 且仅显示已完成 | PASS | 列表 URL /project/hesio/list：页签 ["看板","时间轴","关系图","列表","自由画布","项目资料"]，表头 9 列，状态条 ["全部24","待开始10","处理中5","待验收2","已完成7","已取消0","草稿0"]，默认 24 行；状态筛选已完成 → URL 带 status=done 仅显示已完成 → 全部恢复 24 行 |
| 前端渲染（headless Chrome） | UI-CANVAS | 自由画布：六视图高亮「自由画布」、新建资料卡并刷新持久化、放入事项后真实鼠标拖动坐标落库并刷新保留、移出/删除后恢复且无运行时错误 | PASS | 画布 /project/hesio/canvas：初始 0 节点 / 托盘 24 项；资料卡「E2E 画布资料卡」新建（琥珀色+链接）→ 刷新保留 → 删除；放入事项节点  (cnode_3251e17946d14ed8a4cfbfaba4b8373a) 坐标 48,48 → 鼠标拖动并落库 → 刷新保留 → 移出并恢复托盘；缩放 100%→110%→100% |
| 前端渲染（headless Chrome） | UI-GUARD | 路由守卫：未登录访问 /workbench 跳转 /login?redirect=/workbench，退出后 /auth/me=401；重新登录后 /contribution 正常渲染 | PASS | 页面内退出 204 → 重新加载 /workbench 被守卫重定向到 #/login?redirect=/workbench（h1=「让沟通 直接落成工作」，退出后 /auth/me=401）；重新登录 200 → 访问 /contribution：hash=#/contribution?project=hesio，h1=「贡献确认」，API：POST /api/auth/login→200，GET /api/auth/me→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/notifications/events→200，GET /api/notifications?limit=1→200，GET /api/projects→200，GET /api/projects/hesio→20；预期 40 |
| 前端渲染（headless Chrome） | UI-SETTINGS | 设置页与顶栏入口：5 套主题即时切换并同步 URL；帮助弹窗可开可关；头像菜单可进设置；点击搜索栏或 Ctrl+K 就地打开搜索并聚焦 | PASS | 主题卡片 5 张；纸张→theme=paper、attr=paper、bg=rgb(243, 241, 236)、active=纸张、search=?e2e=31&theme=paper；恢复默认→ledger；帮助弹窗 455 字，Esc 已关闭；头像菜单项 ["个人设置","外观与主题","帮助与快捷键","退出登录"] → hash=#/settings?section=appearance；Ctrl+K 就地打开浮层 {"open":true,"path":"#/settings","cls":"gs-input","tag":"INPUT"}，Esc 关闭后 {"open":false,"path":"#/settings"}；点击搜索栏 {"open":true,"path":"#/settings","cls":"gs-input","tag":"INPUT"} |
| 前端渲染（headless Chrome） | UI-CONTRIB | UI-CONTRIB 贡献证据界面全流程：空态/提交/事实生成/确认/异议处理/补充/更正/只读/筛选/CSV/通知 | PASS | 原子断言 93 通过 / 0 失败；临时项目 CTU9015（贡献界面验证 939015，编号 CTU9015）；界面截图 contrib-01..18 写入 .runtime/shots；CSV 下载 .runtime/downloads-contrib |
| 前端渲染（headless Chrome） | UI-DELIVERABLE | FR-17 成果附件浏览器全流程：上传校验/版本历史/下载/角色只读/归档 | PASS | 真实 Chrome：member 备份按钮禁用；owner 在设置页下载 hesio-backup-package-UF740433.zip（3397 字节）→ 同一 owner 通过隐藏 ZIP input 恢复为新项目 UF740433-2 → 自动跳转新项目看板并打开新 ID 事项详情 → 3 个交付物保留、2 个真实附件记录；恢复后附件下载=成功、字节一致=true；截图 E:\Hesio\.runtime\shots\deliverable-740433-backup-package-options.png、E:\Hesio\.runtime\shots\deliverable-740433-package-restored-item.png；真实 Chrome：owner 上传 v2（71 B）→ 下载字节一致；member 追加 v3；viewer 只读下载字节一致；归档后仅 |
| 前端渲染（headless Chrome） | UI-ACCOUNT | 账户安全界面全流程：设备列表 / 撤销其他设备 / 改密校验与所有其他会话撤销 | PASS | 真实 Chrome：3 台设备（Chrome 当前 / Firefox / Safari）→ UI 撤销 Firefox → 两组本地校验 + 服务端错误当前密码 → 取消重开清空 → 成功改密撤销 Safari、保留当前浏览器，旧密码 401 新密码 200；截图 E:\Hesio\.runtime\shots\account-740433-security-list.png、E:\Hesio\.runtime\shots\account-740433-security-after-revoke.png、E:\Hesio\.runtime\shots\account-740433-password-error.png、E:\Hesio\.runtime\shots\account-740433-password-success.png、E:\Hesio\.runtime\shots\ac |
| 前端渲染（headless Chrome） | UI-PROFILE | 个人资料界面全流程：编辑资料弹层 / 本地与服务端校验 / 取消重开 / 保存与刷新持久化 / 新邮箱登录 / 清空邮箱 / 窄屏 | PASS | 真实 Chrome：设置页账号卡片 → 编辑资料弹层（预填/焦点/说明）→ 本地空姓名/超长/非法邮箱拦截 → 服务端 email_taken 409 字段回显并保留输入 → 取消重开清空 → trim 保存/新邮箱登录/旧邮箱 401 → 刷新持久化 → 无变化提示 → 清空邮箱；截图 E:\Hesio\.runtime\shots\profile-740433-dialog-open.png、E:\Hesio\.runtime\shots\profile-740433-dialog-local-validation.png、E:\Hesio\.runtime\shots\profile-740433-dialog-server-conflict.png、E:\Hesio\.runtime\shots\profile-740433-dialog-saved.png、E:\Hesio\.r |
| 前端渲染（headless Chrome） | UI-CALENDAR | 项目日历 .ics 导出：设置数据面板入口、真实下载文件、成员可读、owner 专属备份边界、无控制台异常 | PASS | 真实 Chrome 1440×1080：owner / member / viewer 均在「设置 → 数据导出、备份与恢复」选择项目并点击日历按钮，Chrome 实际下载并保存 hesio-calendar-UC740433.ics（3 个 VEVENT，排除了已取消事项）；owner JSON 备份可用，member/viewer 备份按钮禁用；截图 E:\Hesio\.runtime\shots\calendar-740433-owner-entry.png、E:\Hesio\.runtime\shots\calendar-740433-owner-downloaded.png、E:\Hesio\.runtime\shots\calendar-740433-member-downloaded.png、E:\Hesio\.runtime\shots\calendar-740433-vi |
| 前端渲染（headless Chrome） | UI-BLOCK-RELEASE | 阻塞登记必须填写解除条件；解除必须先填写依据并留痕；旧阻塞兼容；viewer 只读；无控制台异常 | PASS | 真实 Chrome 1440×1080：owner 登记阻塞时解除条件必填并展示；解除弹层要求依据非空，成功后清空四字段并 toast；旧式无解除条件阻塞显示兼容提示且同样凭依据解除；viewer 只可见未完成状态与条件、无写按钮。截图 E:\Hesio\.runtime\shots\block-release-740433-validation.png、E:\Hesio\.runtime\shots\block-release-740433-owner-blocked.png、E:\Hesio\.runtime\shots\block-release-740433-owner-released.png |
| 前端渲染（headless Chrome） | UI-BATCH-EDIT | owner 列表勾选两个事项批量修改负责人/验收人/阶段/截止日期：前端校验、成功提示与刷新；已取消项禁选；服务端 409 时弹层错误且整批回滚；viewer 无批量入口；无控制台异常 | PASS | owner 初次打开弹层：role=dialog/aria-modal/title/焦点正确；4 个字段默认不修改；未选字段与日期留空两项前端校验均提示且弹层不关闭；真实 Chrome 1440×1080：owner 批量条初始 0/3、已取消事项复选框禁用；勾选甲/乙后弹层 role=dialog 且打开获焦，4 个字段默认不修改，空字段与空日期两项前端校验提示；提交负责人→新成员、验收人清空、阶段→第二阶段、截止日期→2027-05-20 成功关闭并提示「已批量更新 2 个事项」，行与 API 均更新，未选丙保持不变；弹层打开期间取消乙后提交显示已取消错误、弹层不关闭、甲日期仍 2027-05-20（整批回滚），刷新后乙禁选且表头全选仅选 2 项可编辑事项；viewer 无批量条/无复选框/无弹层。截图 E:\Hesio\.runtime\shots\batch-edit-740433 |
| 前端渲染（headless Chrome） | UI-AUDIT | owner 打开操作审计：12 类动作选项含取消/重开，真实筛选仅显示匹配动作；本地日期边界正确；导出本页仅当前页、导出全部筛选结果跨页且为带 BOM 的完整 CSV；viewer 直访只看到无权错误且导出禁用 | PASS | owner 初始：12 动作选项标签正确，首屏 20 条最新为 reopen/cancel 并显示中文标签，total 来自服务端真实筛选结果，页面无 180 天文案。；本页导出：文件 审计日志-2026-12-30.csv，20 行数据与页面 20 条一致，含 BOM/中文动作/正确转义。；全量导出：文件 hesio-audit.csv，BOM + 11 列表头 + 26 行 update（页面仅 20 条），动作代码/中文标签/项目过滤正确。；viewer 直访 project 审计：table 显示错误态「当前项目角色无权执行此操作 重试」，无行/无目标标题泄露，两个导出按钮均 disabled；owner 全流程无浏览器异常。截图 E:\Hesio\.runtime\shots\audit-ui-740433-owner-initial.png、E:\Hesio\.runtime\ |
| 前端渲染（headless Chrome） | UI-CONTRIB-CSV | UI-CONTRIB-CSV 贡献复盘导出公式中和：表单自由文本经真实浏览器下载后仍为 14 列文本 | PASS | 原子断言 30 通过 / 0 失败；贡献复盘 CSV 下载位于 .runtime/downloads-contrib-csv，截图 contrib-csv-01-loaded.png |
| 前端渲染（headless Chrome） | UI-ISSUE-ACCEPT | 真实 Chrome：列表识别并筛选问题；详情「开始处理」进入进行中；验收条件新增/改文/上移/移除，保留已完成勾选并持久化；viewer 只读；工作台待确认行点击后定位并滚动到贡献记录，无效定位自动清理 | PASS | 真实 Chrome 1440×1080：问题类型在列表筛选与详情正确显示；owner 点击开始处理进入处理中并持久化；验收条件先真实勾选一条，随后新增/改文/上移/移除，前端空值校验提示且不改 API，保存后保留已完成勾选、新条件为待验证、移除项消失、刷新后顺序与状态持久化；viewer 无管理/开始/勾选入口且点击行不改状态；成员工作台待确认行显示事项编号并直达贡献记录，目标卡片 is-focused + aria-current 且滚动到视口内；无效 contribution 自动清理 query 且无残留高亮。截图 E:\Hesio\.runtime\shots\issue-acceptance-740433-*.png |
| 前端渲染（headless Chrome） | UI-SSE | 真实 Chrome 通知实时通道：TopBar 与搜索页共享唯一 SSE、ready 对齐权威未读、跨端新通知即时置顶、已读跳转/未读/全部已读同步角标；断网后自动重连补回漏掉的通知；仅 SSE 被阻断时显示重连降级，REST 手动刷新可继续对账，恢复后实时推送重新有效 | PASS | 初始 live：未读=2、通知行=2、SSE 请求=1；截图 E:\Hesio\.runtime\shots\notification-realtime-740433-initial-live-shared.png；点击跳转 hash=#/items/NT740433-0003；返回后已读行存在标为未读，SSE 请求仍=1；断网降级=offline（实时通知不可用，可手动刷新）；恢复后重连 live 并补回「你被指派了事项 NT740433-0004」，SSE 请求累计 2 次；真实 Chrome 1440×1080、Asia/Shanghai：单 SSE 共享连接（全程共发起 4 次连接/重连请求，无重复并行握手），REST 与 SSE 未读数/列表一致；跨端指派实时到达、点读跳事项详情并同步角标、返回仍单连接、标未读/全部已读均持久化；断网降级「实时通知不可用，可手动刷新」后恢复自动重 |

## 备注

- 已停止子进程 headless Chrome（pid=7488）
- 已停止子进程 headless Chrome（pid=35200）
- 已停止子进程 headless Chrome（pid=33180）
- 已停止子进程 headless Chrome（pid=33316）
- 已停止子进程 headless Chrome（pid=19552）
- 已停止子进程 headless Chrome（pid=13944）
- 已停止子进程 headless Chrome（pid=19680）
- 已停止子进程 headless Chrome（pid=13244）
- 已停止子进程 headless Chrome（pid=18188）
- 已停止子进程 headless Chrome（pid=31420）
- 已停止子进程 headless Chrome（pid=10344）
- 已停止子进程 headless Chrome（pid=25688）
- 已停止子进程 Hesio API server（pid=24096）
- 服务端进程退出码 1；日志尾部：…java.base/java.util.concurrent.ScheduledThreadPoolExecutor$ScheduledFutureTask.run(ScheduledThreadPoolExecutor.java:305) ~[na:na] ⏎ 	at java.base/java.util.concurrent.ThreadPoolExecutor.runWorker(ThreadPoolExecutor.java:1144) ~[na:na] ⏎ 	at java.base/java.util.concurrent.ThreadPoolExecutor$Worker.run(ThreadPoolExecutor.java:642) ~[na:na] ⏎ 	at java.base/java.lang.Thread.run(Thread.java:1583) ~[na:na]

> 本报告由 `node scripts/verify-e2e.mjs --local` 自动生成；覆盖 API 契约、四条主流程、AI 任务提取与协作、FR-01 成员管理、FR-05 项目资料库、FR-06 自由画布、FR-07 影响视野、FR-08 事项取消与重开、FR-09 计划版本与依赖变更、FR-10 贡献证据、FR-11 通知与订阅、FR-12 数据可携带/归档只读与结项处置、FR-13 数据约束，以及真实无头 Chrome 的全部主路由渲染与各业务界面全流程检查（含设置页、事项列表、自由画布、项目成员、贡献证据、成果附件、账户安全、个人资料、项目日历与阻塞解除条件等）。