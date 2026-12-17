# Hesio API 契约 v1.0

> 状态：**t1 已实现**（服务端骨架 + 鉴权 + 项目/事项只读与创建 + 审计查询）。
> 对齐：`docs/requirements`（需求 v0.7）、`docs/Hesio软件设计规格说明书v1.0.docx`（SDS v1.0）。
> 服务端实现：`server/src/app.ts`，路由均挂在 `/api` 前缀下。
> 共享类型：`server/src/types.ts`（唯一类型来源，只增不改）。

---

## 1. 通用约定

| 项目 | 约定 |
| --- | --- |
| Base URL | 生产：`https://<host>/api`；本地：`http://127.0.0.1:3001/api` |
| 编码 | UTF-8，请求/响应均为 `application/json` |
| 时间 | ISO 8601 字符串；服务端统一输出 UTC 且固定 3 位毫秒（如 `2025-11-19T02:30:00.000Z`，整秒也保留 `.000Z`），保证按文本排序与时间顺序一致 |
| 日期 | 严格的公历日历日 `YYYY-MM-DD`（如 `2025-12-01`），由 `CalendarDates.isValid` 校验并拒绝 `2026-02-29`、`2026-02-30` 等不存在的日期（`400 validation_error`，`details` 指向对应字段）；`null` 仍可清空可空日期 |
| 字段命名 | camelCase |
| 认证 | HttpOnly Cookie `hesio_session`，详见 §2 |
| 同源 | 不启用 CORS。生产由 Nginx 同源反代 `/api`；本地开发由 Vite `server.proxy` 转发 |
| 请求体上限 | 2 MB |

### 1.1 成功响应

- 单资源：直接返回对象（如 `ProjectDetail`、`ItemDto`）。
- 集合：
  - **分页集合**统一返回 `{ total, items, page, pageSize }`；
  - **不分页的简单集合**返回 `{ items }`（如项目列表、阶段、成员）。
- 创建成功：`201 Created` + 新资源对象。
- 删除/登出成功：`204 No Content`，无响应体。

### 1.2 错误响应

所有错误统一为：

```json
{
  "error": {
    "code": "forbidden",
    "message": "当前项目角色无权执行此操作"
  }
}
```

校验错误额外带 `details`：

```json
{
  "error": {
    "code": "validation_error",
    "message": "请求参数不合法",
    "details": [{ "path": "title", "message": "标题不能为空" }]
  }
}
```

### 1.3 错误码表

| HTTP | code | 含义 | 典型 message |
| --- | --- | --- | --- |
| 400 | `validation_error` | 参数/查询串校验失败 | 请求参数不合法 |
| 401 | `unauthorized` | 未登录、Session 过期或无效 | 请先登录 |
| 401 | `invalid_credentials` | 登录用户名/密码错误 | 用户名或密码不正确 |
| 403 | `forbidden` | 已登录但无项目权限 | 你不是该项目成员，无权访问 / 当前项目角色无权执行此操作 |
| 404 | `not_found` | 资源或接口不存在 | 项目不存在 / 接口不存在 |
| 409 | `conflict` | 唯一键冲突等并发冲突 | 事项编号冲突，请重试 |
| 409 | `dependency_cycle` | 事项依赖形成环 | 依赖关系形成环，无法创建 |
| 413 | `payload_too_large` | 请求体超过 2 MB | — |
| 413 | `file_too_large` | 成果附件上传超过 20 MB（见 §25） | 成果文件不能超过 20 MB |
| 500 | `internal_error` | 未预期异常（不泄露堆栈） | 服务器内部错误 |

### 1.4 分页约定

- 查询参数：`page`（默认 `1`，≥1）、`pageSize`（默认 `20`，1–100）。
- 响应：`{ "total": 42, "items": [...], "page": 1, "pageSize": 20 }`。
- 排序由各端点定义；未定义时按业务稳定顺序（事项按 `position, createdAt`，审计按 `createdAt DESC`）。

---

## 2. 认证与权限

### 2.1 Session 方案

- 登录成功后服务端生成 **32 字节随机 opaque token**，通过 `Set-Cookie` 下发：
  - 名称：`hesio_session`
  - `HttpOnly`
  - `SameSite=Lax`
  - `Path=/`
  - `Max-Age = SESSION_TTL_DAYS × 86400`（默认 7 天）
  - `Secure`：由环境变量 `COOKIE_SECURE=true` 开启；生产 HTTPS 必须开启
- 服务端只保存 token 的 SHA-256（`sessions.token_hash`），不落明文。
- 登录时会删除该浏览器旧的 Session，防止 Session 固定。
- 登出删除当前 Session 并清 Cookie（幂等：未登录调用也返回 204）。
- 前端 `web/src/api/*` 必须使用 `fetch(..., { credentials: 'include' })`（或同源默认）。

### 2.2 角色矩阵

项目角色存于 `project_members.role`：

| 能力 | owner | member | viewer |
| --- | :-: | :-: | :-: |
| 查看项目/阶段/成员/事项 | ✅ | ✅ | ✅ |
| 创建事项（`POST .../items`） | ✅ | ✅ | ❌ 403 |
| 查看审计日志（`GET .../audit-logs`） | ✅ | ❌ 403 | ❌ 403 |
| 后续：编辑事项、讨论、变更、贡献确认 | ✅ | ✅（按契约） | ❌ |

规则：

- 未登录访问受保护端点 → `401 unauthorized`，**优先于**项目权限判断。
- 已登录但非项目成员 → `403 forbidden`（“你不是该项目成员，无权访问”）。
- 是成员但角色不足 → `403 forbidden`（“当前项目角色无权执行此操作”）。
- 管理员不跨项目：除 `GET /projects` 外，所有项目端点都要求项目成员身份。

---

## 3. 端点清单（v1.0，已实现）

| # | 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | GET | `/api/health` | 公开 | 健康检查 |
| 2 | POST | `/api/auth/login` | 公开 | 登录 |
| 2a | POST | `/api/auth/register` | 公开 | 自助注册（登录页「注册新账号」，成功即登录） |
| 3 | POST | `/api/auth/logout` | 公开（幂等） | 登出 |
| 4 | GET | `/api/auth/me` | 登录 | 当前用户 |
| 5 | GET | `/api/projects` | 登录 | 我参与的项目 |
| 6 | GET | `/api/projects/:projectId` | 项目成员 | 项目详情（含阶段/成员） |
| 7 | GET | `/api/projects/:projectId/stages` | 项目成员 | 阶段列表 |
| 8 | GET | `/api/projects/:projectId/members` | 项目成员 | 成员列表 |
| 9 | GET | `/api/projects/:projectId/items` | 项目成员 | 事项分页/筛选 |
| 10 | POST | `/api/projects/:projectId/items` | owner/member | 创建事项 |
| 11 | GET | `/api/projects/:projectId/audit-logs` | owner | 审计日志分页 |

---

## 4. 端点详情

### 4.1 GET /api/health

公开。用于部署探活，不查库。

**200**

```json
{ "ok": true, "version": "1.0.0" }
```

### 4.2 POST /api/auth/login

公开。`username` 字段可传用户名或邮箱（大小写不敏感）；仅 `users.type='human'` 可登录。

**请求**

```json
{ "username": "chen", "password": "demo1234", "remember": true }
```

`remember`：可选布尔值，缺省为 `true`（保持原有行为）。`true` 时会话 Cookie 带 `Max-Age`（默认 7 天，`HESIO_SESSION_TTL_DAYS` 可调），关闭浏览器后仍有效；`false` 时不写 `Max-Age`，成为浏览器会话 Cookie（关闭浏览器即失效，服务端会话仍按 TTL 过期）。登录页「在此设备保持登录 7 天」勾选框即对应此字段。

**200**

```json
{
  "user": {
    "id": "u-chen",
    "name": "陈晓豪",
    "shortName": "陈",
    "username": "chen",
    "email": "chen.xh@hesio.team",
    "type": "human",
    "title": "项目负责人",
    "avatarColor": "#4F46E5",
    "createdAt": "2025-11-01T01:00:00.000Z"
  }
}
```

响应头：

```http
Set-Cookie: hesio_session=<opaque-token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800
```

`remember:false` 时：

```http
Set-Cookie: hesio_session=<opaque-token>; Path=/; HttpOnly; SameSite=Lax
```

**401**

```json
{ "error": { "code": "invalid_credentials", "message": "用户名或密码不正确" } }
```

演示账号（`seed`）：`chen` / `li` / `zhou` / `lin` / `wang` / `zhao`，密码统一 `demo1234`。
`zhao` 为 viewer（只读演示）。

### 4.2.1 POST /api/auth/register

公开。登录页「注册新账号」使用；成功创建 `users.type='human'` 账号并直接建立 Session（响应带 `Set-Cookie`，与登录相同），同时写入 `user/create` 与 `session/login` 两条审计。服务端 `HESIO_SEED=false`（默认）启动时库为空，这是获得第一个账号的入口。

**请求**

```json
{ "username": "alice", "name": "Alice", "password": "change-me-123", "email": "alice@example.com" }
```

- `username`：必填，3–32 位字母 / 数字 / 下划线，全局唯一（冲突 409 `username_taken`）；
- `name`：必填，不超过 40 个字符；
- `password`：必填，6–100 位；
- `email`：选填；格式非法 400，已被占用 409 `email_taken`。

**201**

```json
{ "user": { "id": "u_…", "username": "alice", "name": "Alice", "type": "human" } }
```

响应头同 4.2：`Set-Cookie: hesio_session=<opaque-token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`。

**400** `validation_error`，`error.details` 为 `[{ path, message }]`：

```json
{ "error": { "code": "validation_error", "message": "请求参数不合法", "details": [ { "path": "username", "message": "用户名需为 3–32 位字母、数字或下划线" } ] } }
```

**409** `username_taken`（「用户名已被使用」）/ `email_taken`（「邮箱已被注册」）。

### 4.3 POST /api/auth/logout

公开、幂等。有有效 Session 时写 `logout` 审计并删除该 Session；无论是否登录都清 Cookie 并返回 **204**。

### 4.4 GET /api/auth/me

需要登录。

**200**

```json
{
  "user": {
    "id": "u-chen",
    "name": "陈晓豪",
    "shortName": "陈",
    "username": "chen",
    "email": "chen.xh@hesio.team",
    "type": "human",
    "title": "项目负责人",
    "avatarColor": "#4F46E5",
    "createdAt": "2025-11-01T01:00:00.000Z"
  }
}
```

**401**

```json
{ "error": { "code": "unauthorized", "message": "请先登录" } }
```

### 4.5 GET /api/projects

登录后可访问，返回当前用户参与的全部项目（按创建时间）。

**200**

```json
{
  "items": [
    {
      "id": "hesio",
      "key": "HES",
      "name": "Hesio 团队协作平台",
      "goal": "打造一个真正能落地的团队协作平台",
      "color": "var(--c-primary)",
      "status": "active",
      "role": "owner",
      "currentStage": {
        "id": "hesio:development",
        "key": "development",
        "name": "开发",
        "order": 2,
        "startDate": "2025-11-20",
        "endDate": "2025-11-26"
      },
      "startDate": "2025-11-08",
      "dueDate": "2025-12-01",
      "memberCount": 6,
      "itemCount": 24,
      "createdAt": "2025-11-01T01:00:00.000Z",
      "updatedAt": "2025-11-01T01:00:00.000Z"
    }
  ]
}
```

### 4.6 GET /api/projects/:projectId

项目成员可访问。返回 `ProjectDetail` = `ProjectSummary` + `stages` + `members`。

**200（节选）**

```json
{
  "id": "hesio",
  "key": "HES",
  "name": "Hesio 团队协作平台",
  "role": "owner",
  "status": "active",
  "currentStage": { "id": "hesio:development", "key": "development", "name": "开发", "order": 2, "startDate": "2025-11-20", "endDate": "2025-11-26" },
  "stages": [
    { "id": "hesio:requirements", "key": "requirements", "name": "需求", "order": 0, "startDate": "2025-11-08", "endDate": "2025-11-14" }
  ],
  "members": [
    {
      "user": { "id": "u-chen", "name": "陈晓豪", "shortName": "陈", "username": "chen", "email": "chen.xh@hesio.team", "type": "human", "title": "项目负责人", "avatarColor": "#4F46E5", "createdAt": "2025-11-01T01:00:00.000Z" },
      "role": "owner",
      "joinedAt": "2025-11-01T01:00:00.000Z"
    }
  ],
  "memberCount": 6,
  "itemCount": 24,
  "startDate": "2025-11-08",
  "dueDate": "2025-12-01",
  "createdAt": "2025-11-01T01:00:00.000Z",
  "updatedAt": "2025-11-01T01:00:00.000Z"
}
```

**403**（不区分「项目不存在」与「非成员」，避免泄露项目存在性）

```json
{ "error": { "code": "forbidden", "message": "无权访问该项目" } }
```

### 4.7 GET /api/projects/:projectId/stages

**200**

```json
{
  "items": [
    { "id": "hesio:requirements", "key": "requirements", "name": "需求", "order": 0, "startDate": "2025-11-08", "endDate": "2025-11-14" },
    { "id": "hesio:design", "key": "design", "name": "设计", "order": 1, "startDate": "2025-11-14", "endDate": "2025-11-20" }
  ]
}
```

### 4.8 GET /api/projects/:projectId/members

**200**

```json
{
  "items": [
    {
      "user": { "id": "u-chen", "name": "陈晓豪", "shortName": "陈", "username": "chen", "email": "chen.xh@hesio.team", "type": "human", "title": "项目负责人", "avatarColor": "#4F46E5", "createdAt": "2025-11-01T01:00:00.000Z" },
      "role": "owner",
      "joinedAt": "2025-11-01T01:00:00.000Z"
    }
  ]
}
```

### 4.9 GET /api/projects/:projectId/items

查询参数：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `page` | int | 1 | 页码 |
| `pageSize` | int | 20 | 1–100 |
| `status` | enum | — | `draft` / `todo` / `doing` / `review` / `done` |
| `type` | enum | — | `task` / `milestone` / `decision` |
| `ownerId` | string | — | 负责人用户 id |
| `stageId` | string | — | 阶段 id（如 `hesio:development`） |
| `q` | string | — | 标题/编号模糊搜索（≤200 字符） |

**200**

```json
{
  "total": 24,
  "page": 1,
  "pageSize": 20,
  "items": [
    {
      "id": "HE-0142",
      "code": "HE-0142",
      "title": "登录态与权限模型落地",
      "type": "task",
      "status": "review",
      "projectId": "hesio",
      "stageId": "hesio:development",
      "stage": { "id": "hesio:development", "key": "development", "name": "开发", "order": 2, "startDate": "2025-11-20", "endDate": "2025-11-26" },
      "owner": { "id": "u-li", "name": "李思远", "shortName": "李" },
      "reviewer": { "id": "u-chen", "name": "陈晓豪", "shortName": "陈" },
      "collaborators": [],
      "startDay": 4,
      "endDay": 10,
      "dueDate": "2025-11-22",
      "blocked": false,
      "blockReason": null,
      "tags": [],
      "description": null,
      "acceptance": [{ "id": "acc_...", "text": "未登录访问返回 401", "done": true, "order": 0 }],
      "deliverables": [],
      "dependsOn": [],
      "downstream": [],
      "createdAt": "2025-11-19T01:00:00.000Z",
      "updatedAt": "2025-11-19T01:00:00.000Z"
    }
  ]
}
```

说明：

- `items` 含 milestone（`type='milestone'`）；演示数据共 24 条（21 条事项 + 3 个里程碑）。
- `acceptance` 已按 `order` 排序；`deliverables` 按上传时间倒序。
- `dependsOn` 为上游依赖，`downstream` 为被依赖的下游。

### 4.10 POST /api/projects/:projectId/items

权限：`owner` / `member`。

**请求体**

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `title` | string | ✅ | — | 1–200 字符 |
| `type` | enum | | `task` | `task` / `milestone` / `decision` |
| `status` | enum | | `todo` | `draft` / `todo` / `doing` / `review` / `done` |
| `description` | string \| null | | `null` | ≤20000 |
| `stageId` | string \| null | | 当前阶段 | 必须属于本项目 |
| `ownerId` | string \| null | | 当前用户 | 必须是项目成员 |
| `reviewerId` | string \| null | | `null` | 必须是项目成员 |
| `dueDate` | `YYYY-MM-DD` \| null | | `null` | |
| `blocked` | boolean | | `false` | |
| `blockReason` | string \| null | | `null` | ≤2000 |
| `dependsOn` | string[] | | `[]` | 事项 id；必须属于本项目；不得成环 |
| `acceptance` | `{text, done?}[]` | | `[]` | `text` 1–500 |
| `tags` | string[] | | `[]` | 每项 ≤50，最多 20 |

**请求示例**

```json
{
  "title": "接口联调：事项看板",
  "type": "task",
  "status": "todo",
  "stageId": "hesio:development",
  "ownerId": "u-li",
  "dueDate": "2025-12-01",
  "dependsOn": ["HE-0142"],
  "acceptance": [
    { "text": "看板 12 屏数据均来自 API", "done": false },
    { "text": "保留 mock 开关", "done": false }
  ],
  "tags": ["frontend"]
}
```

**201**：返回完整 `ItemDto`（同 §4.9 单项）。

- 编号由服务端生成：`<PROJECT_KEY>-<4 位序号>`（Hesio 项目为 `HE-####`，如 `HE-0167`；其他演示项目按各自的 project_key），不接收客户端编号。
- 创建事项写审计：`action=create`, `targetType=item`, `targetId=<id>`。

**400**：参数错误、阶段不属于项目、负责人/验收人不是成员、依赖事项不存在。

**409**：

```json
{ "error": { "code": "dependency_cycle", "message": "依赖关系形成环，无法创建" } }
```

### 4.11 GET /api/projects/:projectId/audit-logs

权限：`owner`。审计表只追加（数据库触发器禁止 UPDATE/DELETE）。

查询参数：`page` / `pageSize` / `action`（`create` / `update` / `accept` / `reject` / `approve` / `block` / `archive` / `login` / `logout`）。

**200**

```json
{
  "total": 7,
  "page": 1,
  "pageSize": 20,
  "items": [
    {
      "id": "aud_seed_1",
      "actor": { "id": "u-chen", "name": "陈晓豪", "shortName": "陈" },
      "action": "create",
      "targetType": "item",
      "targetId": "HE-0142",
      "targetLabel": "HE-0142 · 登录态与权限模型落地",
      "projectId": "hesio",
      "ip": "127.0.0.1",
      "detail": "创建事项",
      "createdAt": "2025-11-19T02:30:00.000Z"
    }
  ]
}
```

---

## 5. 共享 DTO

完整定义见 `server/src/types.ts`，此处列出前端需要稳定的形状。

### 5.1 UserRef / UserPublic

```ts
interface UserRef { id: string; name: string; shortName: string }
interface UserPublic extends UserRef {
  username: string;
  email: string | null;
  type: 'human' | 'agent';
  title: string | null;
  avatarColor: string | null;
  createdAt: string;
}
```

> `password_hash`、`passwordHash` 永不出现在任何响应中。

### 5.2 ProjectSummary / ProjectDetail

```ts
interface ProjectSummary {
  id: string;
  key: string;
  name: string;
  goal: string | null;
  color: string | null;
  status: 'active' | 'archived';
  role: ProjectRole;
  currentStage: StageDto | null;
  startDate: string | null;
  dueDate: string | null;
  memberCount: number;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}
interface ProjectDetail extends ProjectSummary {
  stages: StageDto[];
  members: ProjectMemberDto[];
}
```

### 5.3 ItemDto

```ts
interface ItemDto {
  id: string; code: string; title: string;
  type: 'task' | 'milestone' | 'decision';
  status: 'draft' | 'todo' | 'doing' | 'review' | 'done';
  projectId: string;
  stageId: string | null;
  stage: StageDto | null;
  owner: UserRef | null;
  reviewer: UserRef | null;
  collaborators: UserRef[];
  startDay: number | null;
  endDay: number | null;
  dueDate: string | null;
  blocked: boolean;
  blockReason: string | null;
  tags: string[];
  description: string | null;
  acceptance: AcceptanceDto[];
  deliverables: DeliverableDto[];
  dependsOn: ItemRef[];
  downstream: ItemRef[];
  createdAt: string;
  updatedAt: string;
}
```

### 5.4 AuditLogDto

```ts
interface AuditLogDto {
  id: string;
  actor: UserRef | null;
  action: 'create' | 'update' | 'accept' | 'reject' | 'approve' | 'block' | 'archive' | 'login' | 'logout';
  targetType: string | null;
  targetId: string | null;
  targetLabel: string;
  projectId: string | null;
  ip: string | null;
  detail: string | null;
  createdAt: string;
}
```

---

## 6. 后续模块契约预留（t1 未实现）

以下端点属于 FR-02/FR-04/FR-05/FR-07/FR-11/FR-13 的后续实现任务；路径和权限遵循本契约的通用约定，具体请求/响应将在对应任务完成时**追加**到本文档（只增不改）。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/projects/:projectId/discussions` | 成员 | 讨论列表（`{items}`） |
| POST | `/api/projects/:projectId/discussions` | owner/member | 发起讨论 |
| GET | `/api/discussions/:discussionId` | 成员 | 讨论详情 + `messages` |
| POST | `/api/discussions/:discussionId/messages` | owner/member | 回复讨论 |
| POST | `/api/discussions/:discussionId/convert` | owner/member | 讨论转事项 |
| GET | `/api/projects/:projectId/change-requests` | 成员 | 变更列表（分页） |
| POST | `/api/projects/:projectId/change-requests` | owner/member | 发起计划变更 |
| POST | `/api/change-requests/:changeRequestId/approve` | owner | 通过变更 |
| POST | `/api/change-requests/:changeRequestId/reject` | owner | 驳回变更 |
| GET | `/api/projects/:projectId/contributions` | 成员 | 贡献矩阵 |
| POST | `/api/contributions/:rowId/confirm` | owner | 确认贡献 |
| POST | `/api/contributions/:rowId/dispute` | owner | 标记争议 |
| GET | `/api/notifications` | 登录 | 我的通知（`{items}`） |
| POST | `/api/notifications/:notificationId/read` | 登录 | 单条已读 |
| POST | `/api/notifications/read-all` | 登录 | 全部已读 |
| GET | `/api/projects/:projectId/delegations` | 成员 | 委派/承接记录 |
| POST | `/api/items/:itemId/delegate` | owner/member | 委派给 AI 协作成员 |
| POST | `/api/items/:itemId/accept-delegation` | 成员 | 承接 |
| POST | `/api/items/:itemId/return-delegation` | 成员 | 退回 |
| PATCH | `/api/items/:itemId` | owner/member | 更新事项（含状态流转） |
| POST | `/api/items/:itemId/deliverables` | owner/member | 上传成果元数据 |
| GET | `/api/projects/:projectId/board` | 成员 | 看板聚合（阶段×状态） |

约定：所有写操作必须写 `audit_log`；`FR-13` 的 AI 协作成员在 `users.type='agent'` 中表示，不接入外部大模型。

---

## 7. 前端接入约定

- 所有请求集中在 `web/src/api/*`（`client.ts` 负责 baseURL、credentials、错误归一化），视图层不得直接 `fetch`。
- 保留 mock 开关：`VITE_USE_MOCK=true` 时走 `web/src/mock/*`；默认走真实 API。
- 错误处理统一读取 `error.code`，不要依赖 message 文案做逻辑分支。
- 登录过期（401）统一跳转登录页；403 提示无权限，不重试。
- 时间展示使用浏览器本地时区格式化 ISO 字符串。

---

## 8. 版本与变更

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| 1.0 | 2025-11-19 | t1：健康检查、Cookie Session 认证、项目/阶段/成员/事项查询与创建、审计查询；建立通用错误/分页/角色约定 |
| 1.1 | 2026-12-15 | 新增 AI 任务提取：负责人配置官方/自定义 API 与自动提取间隔；手动/定时分析讨论生成待审核事项建议，审批后创建正式事项；官方 AI 额度钱包与演示订阅 |
| 1.2 | 2026-12-16 | 完整化 FR-13 AI 协作成员：工具/权限目录、项目 AI 成员新增/编辑/移除（仅 owner）；补齐委派「完成」终态与「退回」；退回时负责人交还委派人；新增 API-33/API-34/AG-01/AG-02/AG-03 自动化验证；AI 成员同项目同名唯一校验 |

---

## 9. AI 任务提取（/api/ai）

### 9.1 角色与约定

- 读取设置/建议/运行记录：项目任一成员（`owner`/`member`/`viewer`）；**保存设置、测试连接、发起分析、审批建议仅项目负责人（`owner`）**，其他角色 `403`（`FORBIDDEN`）。
- 官方额度按登录用户计（跨项目共享）；自定义 API 不消耗额度。自定义 API 的 Key 以 AES-256-GCM 加密落库，响应只返回掩码（`apiKeyMasked`、`hasApiKey`），不回传明文。
- 建议状态：`pending`（待审核）/ `approved`（已采纳）/ `rejected`（已驳回）。建议只是草稿，**只有 approve 才会创建正式事项**。
- 自动提取由服务端进程内定时任务驱动（默认每 60s 检查一次，启动 20s 后开始）：仅当项目 `autoEnabled=true` 且讨论出现新文本消息、距上次分析已满 `intervalMinutes` 时触发，`trigger='schedule'`、`createdBy=null`，并通知负责人。

### 9.2 端点清单

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/projects/:projectId/ai/settings` | 成员 | 读取 AI 设置（含 `provider`/`baseUrl`/`model`/`hasApiKey`/`apiKeyMasked`/`autoEnabled`/`intervalMinutes` 等） |
| PUT | `/api/projects/:projectId/ai/settings` | owner | 保存设置；`apiKey` 省略或空则保持原 Key，`apiKey:""` 会清空并通过校验错误提示 |
| POST | `/api/projects/:projectId/ai/test` | owner | 测试当前（或请求体覆盖的）服务商连通性，返回 `{ ok, ... }` |
| POST | `/api/projects/:projectId/ai/extractions` | owner | 手动分析讨论 `{ discussionId }` → 运行记录 + 本轮 `proposalCount`（`trigger='manual'`） |
| GET | `/api/projects/:projectId/ai/proposals?status=&discussionId=` | 成员 | 建议列表 `{ items, counts, pendingCount }`，每条含 `type`/`title`/`description`/`acceptance`/`suggestedOwnerId`/`dueDate`/`confidence`/`status`/`createdItemId` 等 |
| GET | `/api/projects/:projectId/ai/runs?limit=` | 成员 | 最近运行记录 `{ items }`（含 `provider`/`model`/`status`/`trigger`/`proposalCount`/`creditCost`/`latencyMs`/`promptTokens`/`completionTokens`） |
| POST | `/api/ai/proposals/:proposalId/approve` | owner | 采纳建议 → `201` `{ proposal, item }`；可传 `title`/`description`/`type`/`ownerId`/`stageId`/`reviewerId`/`dueDate`/`acceptance` 修订草稿；缺负责人 `400`，非 pending `409` |
| POST | `/api/ai/proposals/:proposalId/reject` | owner | 驳回 `{ reason }` → `{ proposal }`；`reason` 可选（≤300 字，超出截断）并写入建议记录与审计；非 pending `409` |
| GET | `/api/ai/wallet` | 登录 | 当前用户额度钱包：`credits`/`plan`/`demoCheckout` 等 |
| POST | `/api/ai/wallet/subscribe` | 登录 | 演示开通/续费专业版 `{ plan: "pro" }`：额度 `+300`、写入流水；`demo-checkout=false` 时返回 `501 checkout_disabled` |

### 9.3 采纳创建的正式事项

- `code` 按项目序生成；`tags` 追加「AI 提取」；`description` 末尾注明「由 AI 从讨论《…》提取，经项目负责人采纳后创建」；写入审计并通知事项负责人。
- 校验：`provider` 仅 `official`/`custom`；`intervalMinutes` 范围 1–1440；`baseUrl` 必须为合法 URL；`plan` 仅 `pro`。非法入参统一 `400`。建议类型归一化为 `task`/`milestone`/`decision`，其他值回落为 `task`。

### 9.4 额度与流水

- 新用户首个钱包：`free_grant +20`（`HESIO_AI_FREE_CREDITS`）。
- 官方 AI 每次成功提取 `-1`（`consume`，扣项目负责人的额度）；自定义 API 不扣额度。分析前检查负责人余额，`≤0` 时不调用模型并记录一条失败运行，提示「官方 AI 额度已用完，请项目负责人开通专业版额度或改用自定义 API」。
- 专业版演示订阅：`+300 subscribe`（`HESIO_AI_PRO_CREDITS`，`HESIO_AI_PRO_PRICE` 仅作展示）。
- 流水表 `ai_credit_ledger` 只追加，不提供修改/删除接口。

---

## 10. FR-13 AI 协作成员与委派（`/api/projects/:projectId/agents`、`/api/agent-delegations`）

### 10.1 角色与约定

- 读取目录、AI 成员列表、委派记录：项目任一成员（`owner`/`member`/`viewer`）。**新增/编辑/移除 AI 成员仅项目负责人（`owner`）**；其他角色 `403 FORBIDDEN`。工具/权限目录登录即可读取；未登录 `401 UNAUTHORIZED`。
- AI 成员是 `users.type='agent'` 的成员（不可登录），由新增接口创建（`id` 形如 `u-ai…`、`username` 形如 `ai_<8位hex>`），同时成为项目 `member` 并在 `project_agents` 中保存配置。种子账号 `u-agent`（何小协）没有配置行，列表中以默认值呈现（`configured=false`、`roleTitle='AI 协作成员'`、`accessScope='project'`、能力/工具为空）。
- 同一项目内 AI 成员姓名唯一（忽略大小写与首尾空格）：新增撞名或改名撞名返回 `400 validation_error`，`details` 中 `path='name'`、提示「项目内已存在同名 AI 成员「…」，请换一个名称」；编辑时保留自己原名不算冲突；不同项目允许同名（唯一性按项目维度校验，不占 `users.name` 全局约束）。
- 移除成员会删除 `project_agents` 配置与项目成员关系，但保留 `users` 行、历史委派与审计（审计为 `update` 动作，记录移除）；若该成员仍有 `pending`/`accepted` 委派则 `409 agent_has_active_delegations`。
- 委派状态机：`pending → accepted → completed`；`pending` 或 `accepted` 均可 `→ returned`。`completed`/`returned` 为终态，再次操作 `409 invalid_delegation_status`。委派时事项负责人（`owner_id`）改为该 AI 成员；退回时若事项负责人仍是该成员则交还委派发出人。

### 10.2 端点清单

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/agents/catalog` | 登录 | 可调用工具与访问权限目录 `{ tools:[{id,label,description}], accessScopes:[{id,label,description}] }`；工具：`summarize_discussion`/`extract_tasks`/`search_context`/`analyze_dependencies`/`draft_acceptance`；权限：`project`（全部）/`analysis`（仅分析，不可承接）/`readonly`（只读检索） |
| GET | `/api/projects/:projectId/agents` | 成员 | 项目 AI 成员配置列表 `{ items:[AgentProfile] }`（含默认未配置的种子 agent；`delegationStats:{pending,accepted,completed,returned,total}`） |
| POST | `/api/projects/:projectId/agents` | owner | 新增 AI 成员 → `201 AgentProfile`。请求体 `{ name, roleTitle?, responsibilities?, capabilities?, tools?, accessScope? }` |
| PATCH | `/api/projects/:projectId/agents/:userId` | owner | 部分更新配置（仅传入的字段生效；`roleTitle:""` 回落默认值）→ `AgentProfile`；配置不存在 `404 agent_not_found` |
| DELETE | `/api/projects/:projectId/agents/:userId` | owner | 移除 AI 成员 → `{ ok:true, id }`；有未结束委派 `409 agent_has_active_delegations` |
| GET | `/api/projects/:projectId/delegations?itemId=` | 成员 | 项目委派记录（可按事项过滤）`{ items:[Delegation] }`；已移除 AI 成员的历史记录仍返回 |
| POST | `/items/:itemId/delegate` | owner/member | 委派事项 `{ agentId, note? }`（`note` ≤500 字）→ `201 Delegation`，状态 `pending/delegated`，事项负责人改为 `agentId` |
| POST | `/api/agent-delegations/:delegationId/accept` | 承接 agent 本人 / owner / member | 仅 `pending` 可接受 → `Delegation`（`status=accepted`，`action=accepted`）；否则 `409 invalid_delegation_status` |
| POST | `/api/agent-delegations/:delegationId/complete` | 承接 agent 本人 / owner / member | 仅 `accepted` 可完成 → `Delegation`（`status=completed`，`action=completed`，`note` 可附交付说明 ≤500 字）；否则 `409 invalid_delegation_status`；通知发出人「委派已完成」 |
| POST | `/api/agent-delegations/:delegationId/return` | 承接 agent 本人 / owner / member | `pending`/`accepted` 退回 `{ reason?, note? }`（`reason` 优先，≤500 字）→ `Delegation`（`status=returned`，`action=returned`）；备注保留原内容并追加「\n退回原因：…」；负责人交还发出人；通知发出人「委派被退回」；其他状态 `409` |

### 10.3 请求校验与数据形状

- 新增/编辑字段：`name` 必填（新建）、≤40 字、同一项目内唯一（忽略大小写与首尾空格）；`roleTitle` ≤60 字；`responsibilities` ≤500 字；`capabilities` 字符串数组，每项非空且 ≤40 字，去重后最多 8 个；`tools` 必须全部来自目录（未知工具报 `400 validation_error`，details 示例「不支持的可调用工具：xxx」），按选择顺序去重保存；`accessScope` ∈ `project`/`analysis`/`readonly`。非法入参统一 `400 validation_error`，`details` 为 `[{path,message}]`。
- 委派校验：`agentId` 必填；目标必须同时是 `users.type='agent'` 且为该项目成员，否则 `400 agent_not_found`（已移除/未配置的成员同样 400）；`accessScope≠project` → `403 agent_scope_denied`；同一事项已有 `pending`/`accepted` 委派 → `409 delegation_exists`；事项不在该项目 `404 item_not_found`。
- `Delegation` 字段：`id`、`projectId`、`itemId`、`fromUser`、`toAgent`（`UserRef`）、`action`（`delegated`/`accepted`/`completed`/`returned`）、`status`（`pending`/`accepted`/`completed`/`returned`）、`note`、`createdAt`、`updatedAt`。
- `AgentProfile` 字段：`id`、`name`、`username`、`type='agent'`、`roleTitle`、`title`（同 roleTitle）、`responsibilities`、`capabilities[]`、`tools[]`、`accessScope`、`configured`、`updatedAt`、`delegationStats`。
- 审计：AI 成员新增/编辑/移除写 `target_type='project_agent'`（动作 `create`/`update`）；委派记录写 `target_type='agent_delegation'`（委派 `create`；接受 `accept`；完成 `update`；退回 `reject`）。全部只追加。
- 通知：委派时通知承接成员「你收到新的委派：…」；接受/完成/退回通知发出人「委派已被接受」「委派已完成」「委派被退回」（`linkTo=/items/:itemId`）。委派类通知不参与 60 秒同标题去重，保证每次状态流转都留一条可追溯通知。

### 10.4 自动化验证对照

- `scripts/e2e/api-checks.mjs`：`API-30` 目录与授权、`API-31` 委派接受与完成、`API-33` 成员配置全流程（权限/校验/标签与工具去重/**同名新增与撞名改名 400、保留原名允许**/编辑/移除/审计）、`API-34` 委派闭环（范围拒绝/接受/退回两条路径/完成/通知/活动委派阻止移除/移除后行为）。
- `scripts/e2e/agents-checks.mjs`：`AG-01` 表结构与 CHECK 约束、数据完整性；`AG-02` 每条委派均有 `create` 审计、结束时无遗留 `pending`/`accepted` 委派；`AG-03` 项目内 AI 成员姓名唯一、同一身份不跨项目复用配置。
- `scripts/e2e/ui-checks.mjs`：`UI-ROUTE-14`（`/agents?project=…`）渲染与成员页接口请求检查；真实浏览器全链路另以 `.runtime/ui-agents-check.mjs` 人工回归（成员新增/编辑/移除、重名拦截、事项详情委派—接受—完成、列表内接受/退回、负责人归还、移除拦截，截图见 `.runtime/shots/agents-*.png`）。

## 11. 事项列表视图（纯前端，`/project/:projectId/list`）

列表是 FR-06 项目页新增的第 4 个视图，不新增后端接口：页面读取 `GET /api/projects/:projectId` 与 `GET /api/items?project=:projectId&page=1&pageSize=100`（分页拉全量后在前端完成筛选计数、关键词匹配、排序与分组；与看板共用同一套 `/api/items` 查询参数约定）。筛选条件（`owner/type/stage/status/blocked/q`）保存在 URL 查询串；分组/排序/密度只保存在 `localStorage`（`hesio:list-config:<projectId>`），不影响服务端与其它视图。完整交互说明见 `Hesio-UI原型设计说明.md` 第 9.3 节。

- `scripts/e2e/ui-checks.mjs`：`UI-ROUTE-15` 验证 `/project/:projectId/list` 渲染与接口请求（项目详情 + 事项列表）；`UI-LIST` 在种子项目上验证四视图切换含「列表」并高亮、写角色 9 列表头（含首列批量选择复选框）、状态条与默认配置，并在真实浏览器点击「已完成」「全部」验证 `status=done` 写回 URL、行状态过滤与恢复。
- 真实浏览器全流程回归另见 `.runtime/ui-list-check.mjs`（临时项目 5 条不同状态/类型/截止日/标签/验收/依赖事项：默认排序与各列渲染、类型/关键词/状态/负责人/仅我负责/清除筛选、分组与组内排序、密度切换与刷新后 localStorage 持久、视图切换透传 query、标题链接/Enter 进入详情与浏览器后退、看板「仅我负责」回归、空项目新建入口，截图 `.runtime/shots/list-*.png`）。

## 12. 自由画布（FR-06，`/api/projects/:projectId/canvas`）

实现：`server/src/main/java/com/hesio/api/canvas/CanvasController.java`、`CanvasService.java`；表 `canvas_nodes`（`schema.sql`）；前端 `web/src/views/CanvasView.vue`、`web/src/api/canvas.js`。

### 12.1 角色与数据约定

- 读取：项目任意成员（owner / member / viewer）；写入（新增、编辑、拖动、删除）：owner / member；viewer 写入 `403 forbidden`（由 `ProjectAccessService` 统一校验）；项目归档后所有写操作 `409 project_archived`，读取仍返回 200 且 `archived=true`。
- 画布是展示层布局，与事项业务属性分离：`item` 节点仅引用 `items.id`，状态/负责人/截止日期/阻塞等由服务端实时 JOIN 事项返回；拖动只更新 `canvas_nodes.x/y`，不修改 `items` 的任何列（含 `updated_at`）。`note` 节点是独立资料卡，不参与看板/列表/依赖/阻塞/验收。
- 节点 DTO（`CanvasNode`）：`{ id, projectId, kind: "item"|"note", itemId, title, body, linkUrl, color, x, y, z, createdBy, createdByName, createdAt, updatedAt, item }`。item 节点：`itemId` 非空、`title` 取自事项标题、`body/linkUrl/color` 为 null，`item = { id, code, title, status, type, dueDate, ownerId, ownerName, blocked }`；note 节点：`itemId=null`、`item=null`、`body/linkUrl` 为字符串（缺省 `""`）、`color` 缺省 `slate`。
- 常量：坐标 `0 ≤ x,y ≤ 4000`；单次布局最多 500 个位置；资料卡 `title` ≤ 80（必填）、`body` ≤ 2000、`linkUrl` ≤ 500 且须以 `http://` 或 `https://` 开头（可为空）；`color ∈ {slate, amber, blue, green, rose, violet}`。
- 错误码：`404 canvas_node_not_found`（节点不存在或不属于该项目）、`409 canvas_node_exists`（同一事项已在画布中，唯一键 `uk_canvas_item(project_id,item_id)`）、`400 canvas_item_readonly`（试图编辑事项节点）、`400 validation_error`（`details:[{path,message}]`；布局路径形如 `positions[2].x`，节点字段为 `kind/x/y/itemId/title/body/linkUrl/color/content`）、`409 project_archived`、`403 forbidden`。

### 12.2 端点清单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/projects/:projectId/canvas` | 返回 `{ projectId, role, archived, nodes: CanvasNode[] }`，按 `z_index, created_at, id` 排序；初始为空数组。 |
| POST | `/api/projects/:projectId/canvas/nodes` | 201 创建节点。`{ kind:"item", itemId, x?, y? }` 放入事项（未给坐标自动分配，重复放入 409，跨项目/不存在事项 400 `itemId`）；`{ kind:"note", title, body?, linkUrl?, color?, x?, y? }` 新建资料卡。写 `create` 审计（事项节点说明「仅展示位置，不改变事项业务属性」）。 |
| PATCH | `/api/projects/:projectId/canvas/layout` | 批量保存拖动位置。Body `{ positions: [{ id, x, y }] }` → `{ ok:true, updated, received }`。校验逐条进行（`positions[i].id/.x/.y`）；同一节点重复出现 400；id 为空/重复、x/y 非数字或越界均 400。仅坐标真正变化的节点计 `updated` 并各写一条 `update` 审计（含前后坐标 diff）；重复提交相同坐标 `updated=0` 且不写审计（幂等）。任一 id 不存在或属于其他项目 404 `canvas_node_not_found`。 |
| PATCH | `/api/projects/:projectId/canvas/nodes/:nodeId` | 仅编辑资料卡：可改 `title/body/linkUrl/color` 的任意子集（至少一个，否则 400 `content`）；事项节点 400 `canvas_item_readonly`。成功返回更新后的 CanvasNode，写 `update` 审计（字段 diff）。 |
| DELETE | `/api/projects/:projectId/canvas/nodes/:nodeId` | 移出事项节点或删除资料卡，返回 `{ ok:true, id }`。事项本体与依赖/验收记录保留；写 `update` 审计（说明「移出工作事项节点（仅移出展示…）」或「删除画布资料卡」）。 |

### 12.3 持久化约束与审计

- `canvas_nodes(id, project_id, kind, item_id, title, body, link_url, color, x, y, z_index, created_by, created_at, updated_at)`；外键 `fk_canvas_project→projects`（CASCADE）、`fk_canvas_item→items`（CASCADE）、`fk_canvas_creator→users`（SET NULL）；`CHECK chk_canvas_ref`：item 必带 `item_id`、note 不带；`CHECK` 约束 kind 仅 item/note 且坐标非负；唯一键 `uk_canvas_item(project_id, item_id)`；索引 `idx_canvas_project(project_id, z_index)`。
- 审计 `target_type=canvas_node`：每个节点创建记一条 `create`；每次有实际变化的布局保存、每次资料卡编辑、每次移出/删除各记一条 `update`；归档动作另记 `project/archive`，归档后的写入尝试被拒绝且不产生任何画布审计或数据修改。

### 12.4 自动化验证对照

- `scripts/e2e/canvas-checks.mjs`：`CV-01` 权限/初始空画布/新增事项与资料卡/字段校验与错误路径；`CV-02` 批量保存（updated/received）、重复保存幂等、越权/跨项目/404/校验、事项业务字段与 `updated_at` 不变；`CV-03` 资料卡编辑/删除、事项节点只读、viewer 只读、移出后再次放入、归档后所有写入 409 且无部分修改；`CV-04` 表结构/外键/唯一键/CHECK 约束终态、`canvas_nodes` 持久化、审计计数与说明。
- `scripts/e2e/ui-checks.mjs`：`UI-ROUTE-16` 验证 `/project/:projectId/canvas` 路由渲染与接口请求；`UI-CANVAS` 在全新种子库的空画布上验证五视图切换高亮、新建资料卡并刷新持久、从托盘放入事项、真实鼠标拖动并落库、刷新保留、移出恢复托盘、无运行时错误。
- 真实浏览器全流程另见 `.runtime/ui-canvas-check.mjs`（临时项目 4 事项 + 资料卡：空态、放入全部、四类状态/类型/阻塞/里程碑标签、新建与校验、真实鼠标拖动事项与资料卡、120% 缩放与刷新保留、仅我负责/类型筛选、viewer 只读、member 协作、归档只读、390px 窄屏、删除资料卡/移出事项确认与取消、再次放入，截图 `.runtime/shots/canvas-*.png`）。

## 13. 数据导出、备份与恢复（FR-12 数据可携带）

实现：`server/src/main/java/com/hesio/api/data/ProjectDataController.java`、`ProjectDataService.java`；前端 `web/src/views/SettingsView.vue`（设置页「数据导出、备份与恢复」面板，`#settings-data` / `?section=data`）、`web/src/api/data.js`；端到端用例 `scripts/e2e/data-checks.mjs`。

### 13.1 角色、格式与安全边界

- **导出**：项目任意成员（owner / member / viewer）可调用 `export`；非成员 `403 forbidden`，未登录 `401`，项目不存在 `404 project_not_found`。JSON 导出 `hesio.export.v1` 的 `scope` 对 owner 为 `"owner"`（含 `data.auditLog`），对 member/viewer 为 `"read"`（不含审计）；其余业务数据范围相同。CSV 仅事项明细，任何项目成员可导出。
- **备份**：仅项目 owner 可调用 JSON `backup` 或含附件 `backup-package`（`ProjectAccessService.OWNER_ONLY`，member/viewer `403 forbidden`）；备份恒含审计日志。`backup-package` 用 `GET /api/projects/:projectId/backup-package`，响应 `application/zip`，文件名 `hesio-backup-package-<key>.zip`。
- **恢复**：任意已登录的账号可调用 JSON `restore` 或含附件 `restore-package`（不要求是备份来源项目的成员）；`type=agent` 的 AI 协作成员账号 `403 forbidden`（"AI 协作成员账号不能执行备份恢复"）；未登录 `401`。`restore-package` 的请求体为 ZIP 文件原始字节（`application/zip`），成功 `201`，响应结构与 JSON 恢复相同并带 `restore.backupPackage=true`。
- **不导出的数据**：密码哈希、会话、AI API 密钥（`ai_settings` 整体不导出）、AI 提取建议 `ai_proposals`、AI 运行记录 `ai_runs`、钱包 `ai_wallets` 与额度流水 `ai_credit_ledger`、通知 `notifications`、成果附件元数据 `item_deliverable_files`；`users` 快照仅含公开资料字段（用户名、姓名、头像色等，不含密码/邮箱隐私以外的凭证）。`project_agents` 与 `agent_delegations` 属于项目协作数据，随导出与备份返回；部门四表 `project_departments`、`department_members`、`department_undertakings`、`department_assignments` 同样属于项目协作数据，在 JSON 导出（owner/member/viewer 范围一致，审计仍仅 owner）与完整备份中返回。成果附件本体保存在文件系统，**不进入项目 JSON/CSV、普通完整备份、审计或清单 `data`**；`deliverables` 行仅保留名称/版本/大小等元数据，不携带存储键、原始附件名、SHA-256 或二进制，详见 §25。含附件备份包是唯一把附件二进制带入下载文件的端点，但它仍不把 `item_deliverable_files`、物理存储键或二进制写入清单 `data`：ZIP 另有 `attachments/<旧交付物ID>.bin` 条目与受校验的 `deliverableFiles` 元数据，详见 §13.6。
- **大小与响应头**：前端读取 JSON 备份文件上限 8 MB 并原样提交原始文本；含附件 ZIP 前端读取上限 96 MB（服务端同时校验真实字节上限）。JSON 导出、JSON 备份及两个恢复响应 `Content-Type: application/json`，CSV 为 `text/csv; charset=UTF-8`，含附件备份包为 `application/zip`；四个下载端点均带 `Content-Disposition: attachment; filename="…"`。

### 13.2 端点清单

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/projects/:projectId/export?format=json\|csv` | `format` 省略或空白按 `json`；不支持的格式 `400`（"不支持的导出格式：…（仅支持 json 或 csv）"）。JSON 文件名 `hesio-export-<key>.json`、CSV 文件名 `hesio-items-<key>.csv`（`<key>` 为项目 key 过滤 `[A-Za-z0-9_-]` 后的值）。JSON 响应顶层 `{format:"hesio.export.v1", exportedAt, exportedBy:{id,name,username?}, scope:"owner"\|"read", project:项目头, summary:各集合计数, data}`。 |
| GET | `/api/projects/:projectId/backup` | 文件名 `hesio-backup-<key>.json`。响应顶层 `{format:"hesio.backup.v1", version:1, exportedAt, exportedBy, project, summary, checksum, data}`。 |
| POST | `/api/projects/restore` | 请求体为备份文件**原始文本**（`Content-Type: application/json` 或 `text/plain`，不要求先解析再序列化；校验和基于服务端收到的 `data` 重新计算）。成功 `201`：`{project:<新项目详情>, restore:{sourceProjectId, sourceProjectKey, sourceProjectName, backupExportedAt, checksum, restored:{stages,members,projectAgents,agentDelegations,items,acceptance,deliverables,dependencies,discussions,messages,changeRequests,changeRequestItems,contributionRows,canvasNodes,departments,departmentMembers,departmentUndertakings,departmentAssignments}, skippedMembers:[{userId,username,role}], skippedAgents:[userId…], skippedDepartments:[{id,name,reason}], skippedDepartmentMembers:[{departmentId,agentId,reason}], skippedDepartmentUndertakings:[{id,itemId,reason}], skippedDepartmentAssignments:[{id,childItemId,reason}], aiSettingsRestored:false}}`。 |
| GET | `/api/projects/:projectId/backup-package` | 仅 owner；下载 `hesio-backup-package-<key>.zip`（`application/zip`）。ZIP 根为 `backup.json` 与 `attachments/<旧deliverableId>.bin`；清单 `format:"hesio.backup.package.v1"`、`version:1`、`exportedAt`、`exportedBy`、`project`、`summary`（含 `deliverableFiles`）、`checksum`、`data`（普通完整备份的全部集合并追加 `deliverableFiles` 元数据）。详见 §13.6。 |
| POST | `/api/projects/restore-package` | 请求体为 ZIP 原始字节（`application/zip`），不接受已解析 JSON。成功 `201`，响应结构同 `/restore`，并附 `restore.backupPackage:true`、`restored.deliverableFiles`（新项目真实落盘附件数）；失败 `400 invalid_backup` / `413 package_too_large` / `401` / `403`，整份事务回滚并清理已写入的附件文件。详见 §13.6。 |

`data` 集合：`project`（项目自身字段）、`stages`、`members`（成员 + 用户公开资料）、`projectAgents`、`agentDelegations`、`items`、`acceptance`、`deliverables`、`dependencies`、`discussions`、`messages`、`changeRequests`、`changeRequestItems`、`contributionRows`、`canvasNodes`、`resources`、`resourceLinks`、`departments`、`departmentMembers`、`departmentUndertakings`、`departmentAssignments`、`users`（用户快照）、`auditLog`（仅 owner 导出与备份）。`summary` 为这些集合的计数摘要，checksum 覆盖包含部门四表在内的完整 `data`；`checksum` 为 `"sha256:" + 十六进制(SHA-256(服务端 JSON 序列化后的 data))`，对同一份数据连续备份结果稳定。

### 13.3 CSV 事项表

- 列顺序固定 13 列：`编号,标题,类型,状态,阶段,负责人,验收完成/总数,依赖,截止日期,是否阻塞,阻塞原因,创建时间,更新时间`；每个项目一行表头，行序按 `position, code`；验收列为 `已完成/总数`（无验收 `0/0`），依赖为前置（该事项依赖的）事项编号以 `; ` 连接，阻塞为 `是`/`否`。
- UTF-8 BOM 开头（原始字节 `EF BB BF`），行结束符 CRLF；字段含逗号、双引号、换行或回车时用双引号包裹并把内部 `"` 转义为 `""`；字段以 `= + - @ \t \r` 开头时前置单引号 `'` 防表格公式注入（先加单引号再按需加引号）。状态/类型/阶段等为存储原值（如 `doing` / `task` / 阶段名）。

### 13.4 恢复校验与映射规则

- 校验顺序（失败均为 `400 invalid_backup`，不写入任何数据，不消耗或改动原项目）：空体/纯空白 → `备份文件为空，请选择有效的 Hesio 备份 JSON 文件`；非 JSON → `备份文件不是有效的 JSON`；非对象 → `备份文件格式不正确`；`format != hesio.backup.v1` → `不支持的备份格式：仅接受 Hesio 生成的 hesio.backup.v1 备份文件`；`version != 1` → `不支持的备份版本`；缺 `data` 对象 → `备份文件缺少 data 数据`；缺 `checksum` 或不匹配 → `备份校验失败：文件可能已被修改或损坏`；缺 `project` → `备份文件缺少项目信息`。
- 恢复在单个事务中创建**新项目**，从不覆盖已有项目；`project_key` 与原 key 冲突时追加 `-2`、`-3`…（截断 24 字符以内），项目 `id` 同步唯一化，新事项编号前缀取新 key 大写；恢复者成为新项目 `owner`，原 `owner`（若能按用户名映射到现有账号且不是恢复者）保留为 `member`，其余成员按用户名映射并保留 `member`/`viewer` 角色，无法映射的人类成员跳过并列入 `skippedMembers`；同名用户由当前账号接管。
- 恢复的项目状态一律为 `active`，`current_stage` 指向映射后的阶段；阶段、成员、AI 成员配置 `project_agents`（角色头衔、职责、能力标签、工具、访问范围，`created_by` 映射不到时归恢复者）、委派历史、事项（标题/类型/状态/负责人/验收人/日期/阻塞/标签/协作人/位置与时间戳）、验收条件、交付物（仅元数据，**不恢复附件本体/`item_deliverable_files`**）、依赖、讨论与消息、计划变更、贡献确认、画布节点（含浮点坐标与资料卡内容）全部以新主键重建，原内部引用关系保持；各表写入时会话安全地限制取值域（如非法类型/状态回退默认值）。AI 成员无法按用户名映射到既有 `type=agent` 用户时跳过并列入 `skippedAgents`（不新建 AI 用户）。
- **部门四表映射**：在阶段、成员、AI 成员、委派、事项及资料等恢复之后、统计之前写入；四表全部属于可携带的业务数据，仅在新项目内重建：
  - `departments`：读取备份 `departments`（`ORDER BY created_at,id`），按源 `id` 生成新的 `dept_` 主键；名称去首尾空白，空则记「未命名部门」，截断至 80；描述截断至 500；`created_by` 按用户名映射，缺失归恢复者。经理 `manager_agent_id` 必须能映射到已有账号（按备份 `users` 快照用户名），否则整条跳过 `manager_unavailable`；源 ID 缺失/重复或部门名（不区分大小写）重复的部门跳过 `duplicate_id` / `duplicate_name`。默认时间戳缺失时用恢复时刻。
  - `departmentMembers`：仅处理所属部门成功恢复的成员行；按用户名映射 `agent_id`，与恢复后的经理为同一人的跳过 `manager_already_leads`，同一部门同一账号再次出现跳过 `duplicate_member`，缺失为 `department_unavailable` / `agent_unavailable`；不复制账号。
  - `departmentUndertakings`：按源承接 `id` 生成新的 `du_` 主键；`item_id`、`department_id` 取已恢复的事项/部门新 ID，经理与 `requested_by` 按用户名映射；`status` 固定合法值 `active`，保留说明（≤500）与时间戳。源 ID 缺失/重复 -> `duplicate_id`，事项未恢复 -> `item_unavailable`，部门未恢复 -> `department_unavailable`，经理/发起人未映射 -> `manager_unavailable` / `requester_unavailable`，同一事项第二条承接 -> `item_already_undertaken`（均列入跳过报告，不落库）。承接中的冻结经理/部门快照随行保留。
  - `departmentAssignments`：只处理能够引用到已恢复承接、子事项、执行成员、经理与 `assigned_by` 的追加式历史；分别生成新的 `da_` 主键并映射引用，经理/执行成员/指派人以备份快照和用户名映射保留当时快照，`previous_owner_id` 按用户名映射为恢复后的原负责人（源值为空时保留 `null`，无法映射跳过 `previous_owner_unavailable`），说明（≤500）与时间戳保留。已撤回行同时保留 `revoked_at`（截断至 32）、`revoke_reason`（≤500）并将 `revoked_by` 映射为恢复后的撤回人（源值缺失或无法映射跳过 `revoked_by_unavailable`）；`active_child_item_id` 是由数据库按撤回状态计算的生成列，恢复时由新行自动生成，不沿用备份值。跳过原因包括 `duplicate_id`、`undertaking_unavailable`、`child_unavailable`、`assignee_unavailable`、`manager_unavailable`、`assigned_by_unavailable`、`revoked_by_unavailable`、`previous_owner_unavailable`、`child_already_assigned`；其中 `child_already_assigned` 只拦截同一子事项的第二条**生效中**指派，已撤回历史不占用该名额，因此同一子事项可恢复多条撤回历史加至多一条生效指派。**不校验子事项当前是否仍为承接父项的直接子项**：上级关系可被合法改挂，而指派历史只追加，原始备份中已经存在的指派即使子项后来改挂也仍恢复并保留。
  - 恢复结果 `restore.restored` 追加 `departments`、`departmentMembers`、`departmentUndertakings`、`departmentAssignments`（均为新项目内 COUNT 实测，不是源记录条数）；四个 `skippedDepartment*` 数组为跳过明细，每条含源标识和 `reason`，无跳过时为空数组。部门名称按不区分大小写去重；跳过不会导致 400，坏 JSON/校验和/不可恢复的事项环等仍按原规则整份拒绝。`project` JSON 导出/完整备份共用同一套部门集合查询与 checksum 覆盖。
- **不恢复**：通知、AI 提取建议与运行记录、AI 设置（因此页面提示恢复后需重新配置官方/自定义 AI）、钱包与额度流水；恢复本身只在新项目写一条 `create` 审计（`target_type=project`，说明「从备份恢复项目」并附恢复统计 diff）。`ai_settings` 等敏感数据保留在源项目，不受恢复影响。数据约束错误在事务内回滚并转换为 `400 invalid_backup`（"备份数据无法恢复：…"）。

### 13.5 前端面板与自动化验证对照

- 设置页（任何已登录用户可见）：项目下拉仅列出当前账号有权访问的项目，显示 `名称 · 角色`；`导出项目 JSON`、`导出事项 CSV` 对所有角色可用（浏览器下载对应附件）；`生成并下载完整备份` 与 `.data-backup-package`「下载含附件备份包（ZIP）」仅 owner 可用，非 owner 按钮禁用并提示；`从备份恢复…` 读取 JSON 上限 8 MB，先在客户端判断是否为 JSON 及 `format`，最终以服务端校验为准；`.data-restore-package-btn`「从含附件备份包恢复…」选择 ZIP，读取上限 96 MB 后原样提交，最终以服务端校验为准；成功 toast 显示恢复摘要（事项/讨论/画布节点数；部门数大于 0 时追加「N 个部门」；含附件恢复时显示「N 个成果附件」；有跳过时追加「未匹配成员」或「部门或承接记录未匹配已跳过」条数），并跳转到新项目看板 `/project/<新 id>/board`。面板下方「项目 JSON」「含附件备份包（ZIP）」「恢复规则」说明区分：JSON 只保留附件元数据，ZIP 才包含真实附件并附 SHA-256 校验与 96/20/64 MB 上限，部门配置与承接/指派历史可携带、主键重映射与快照保留、孤立记录跳过报告、缺失或损坏不静默跳过。无项目时面板显示空态说明。导出/备份通过 Blob 下载并提示成功；失败显示服务端可读消息。
- `scripts/e2e/data-checks.mjs`：`DT-01` 导出权限与范围（viewer/member/owner 均可、非成员 403、匿名 401）、JSON 结构/脱敏（无密码、无 aiSettings、无凭证）、CSV 字节级 BOM/表头/转义/公式注入防护；`DT-02` 备份仅 owner、格式/版本/校验和稳定性与摘要、连续两次 checksum 一致、备份附件头；`DT-03` 恢复参数校验（匿名 401、空体/非 JSON/错误 format/错误 version/缺 data/篡改 data/伪造 checksum/直接提交导出文件均 400 且不创建项目）；`DT-04` 同库往返恢复（成员映射、原 owner 降级、引用重建、画布小数坐标与 checksum 保持、审计仅一条、原项目不被修改、再次恢复生成独立副本、项目隔离）。部门数据可携带与撤回历史另由 `scripts/e2e/departments-checks.mjs` 的 `DP-06`～`DP-08` 覆盖（见 §24.6）。
- `scripts/e2e/ui-checks.mjs` 的 `UI-ROUTE-17` 验证 `/settings?section=data` 路由渲染；真实浏览器全流程见 `.runtime/ui-data-check.mjs`（导出下载、owner 生成备份、member 禁用备份、上传损坏备份报错、合法备份恢复跳转新项目并核对事项与审计、截图 `.runtime/shots/data-*.png`）。

### 13.6 含附件备份包（ZIP，FR-12 × FR-17）

- **下载** `GET /api/projects/:projectId/backup-package`：仅项目 owner（member/viewer `403 forbidden`，未登录 `401`）；成功 `200 application/zip`，`Content-Disposition: attachment; filename="hesio-backup-package-<key>.zip"`，带 `Content-Length`。ZIP 条目只有根清单 `backup.json` 与每个已登记且有实际文件的交付物对应的 `attachments/<旧deliverableId>.bin`；仅有元数据的旧交付物不产生附件条目。清单 `format:"hesio.backup.package.v1"`、`version:1`、`exportedAt`、`exportedBy`、`project`、`summary`（含 `deliverableFiles`）、`checksum`、`data`（普通完整备份的全部业务集合，再追加 `deliverableFiles` 数组，每项含 `deliverable_id`、`original_name`、`mime_type`、`file_size`、`sha256`、`created_at`）。清单**不含**物理存储键、附件二进制或附件正文；`data` 的 checksum 覆盖含 `deliverableFiles` 元数据的完整数据。附件合计超过 64 MB 或清单超过 32 MB 返回 `413 package_too_large`；源文件缺失 `409 deliverable_file_unavailable`，大小或 SHA-256 不一致 `409 deliverable_file_corrupt`，均不返回不完整备份。
- **从包恢复** `POST /api/projects/restore-package`：请求体是 ZIP 原始字节（`application/zip`），任意已登录人类账号可用，AI 协作成员账号 `403 forbidden`，未登录 `401`。空体 `400 invalid_backup`；ZIP 文件本体超过 96 MB 或解压后单附件超过 20 MB / 全部附件超过 64 MB / 清单超过 32 MB 返回 `413 package_too_large`。只允许根 `backup.json` 一次和 `attachments/<旧deliverableId>.bin`（ID 限 `[A-Za-z0-9_-]{1,80}`）；目录条目、重复清单或重复附件、未知条目、越界路径、伪 ZIP、非 ZIP 条目均 `400 invalid_backup`。解包后重新校验清单的 `format`/`version`/`data`/`checksum`，并要求 `deliverableFiles` 为数组且逐项对应清单中的交付物（原交付物存在、名称合法、文件尺寸与 SHA-256 与实际条目一致；缺附件、多余附件、重复交付物均拒绝整份包）。
- **恢复语义**：所有校验通过后才在一个事务中调用普通恢复的新项目映射逻辑，并同步为每个附件经 `DeliverableStorage` 生成**新随机存储键**写入新实例 `HESIO_FILES_DIR`，在 `item_deliverable_files` 重建原文件名、大小、SHA-256 与登记时间；历史无文件的元数据交付物保持 `hasFile=false`。原项目与原附件文件不变，失败回滚并删除本次已写出的新文件，不留孤儿记录。成功 `201 application/json`：结构与 §13.2 JSON 恢复相同，`restore.backupPackage:true`、`restored.deliverableFiles` 为新保存的附件数（旧元数据不计），`restore.aiSettingsRestored:false`；新项目只追加一条 `create` 审计（`target_type=project`，说明来自含附件备份包）。JSON 恢复保持 `restore.backupPackage:false`、`restored.deliverableFiles:0` 且不恢复任何附件本体。通知、AI 设置/建议/运行、钱包与额度流水仍不恢复。
- **前端设置页**：`.data-backup-package`「下载含附件备份包（ZIP）」仅 owner 可点，非 owner disabled 并显示原因；`.data-restore-package-btn`「从含附件备份包恢复…」+ 隐藏 `.data-restore-package-input`（accept `.zip,application/zip,application/x-zip-compressed`）选择 ZIP，前端读取上限 96 MB，恢复中显示「正在校验含附件备份包、恢复项目并保存附件，请稍候…」，成功后 toast 摘要包含 `restored.deliverableFiles` 的「N 个成果附件」并跳转到新项目看板。数据说明区分：JSON 备份只保留附件登记元数据，含附件 ZIP 才包含文件本体并附 SHA-256 校验；显示包 96 MB / 单附件 20 MB / 合计 64 MB 上限，损坏/缺失/超限不会静默跳过；`.data-format-note` 文案「JSON / CSV / ZIP · 备份 SHA-256 校验」。
- **自动化**：`scripts/e2e/backup-package-checks.mjs` 的 `BP-01`（下载权限/响应头/条目白名单/字节一致/清单格式与校验稳定/无存储键或无正文，普通 JSON 与备份保持不变）、`BP-02`（新项目、新主键与新存储键、角色降级与隔离、实际下载字节与原名/大小/SHA-256、新旧文件互不影响、单条 create 审计、旧元数据与 JSON 恢复不携带附件）、`BP-03`（匿名/空体/伪 ZIP/重复或未知条目/越界/目录/清单篡改/缺或多余附件/哈希不符等拒绝且无新项目、无残留文件）已注册全量验证。`scripts/e2e/ui-deliverable-checks.mjs` 的 `UI-DELIVERABLE` 真实浏览器验证 owner 下载 ZIP、恢复为新项目、详情「资料」页列出附件并下载得到相同字节、视图无溢出和控制台零异常；最新全量 **189/189 PASS**。

---

## 14. 项目成员管理（FR-01 成员与角色补全）

实现：`server/src/main/java/com/hesio/api/projects/ProjectsController.java`、`ProjectsService.java`（成员查询、候选检索与写操作校验）；前端 `web/src/views/MembersView.vue`（路由 `/#/members?project=…`）、`web/src/api/projects.js`、`web/src/api/endpoints.js`；端到端用例 `scripts/e2e/members-checks.mjs`（`MB-01`～`MB-06`）与 `scripts/e2e/ui-checks.mjs`（`UI-ROUTE-18`）。第 3 节端点表中的 `GET /api/projects/:projectId/members` 为基础读取；本节为完整的成员邀请、角色与负责人管理层。

### 14.1 角色与不变量

- 成员角色取值 `owner`（负责人）、`member`（成员）、`viewer`（只读）。每个项目有且仅有一个 `owner`，由 `projects.owner_id` 与 `project_members.role='owner'` 共同表达，成员行 `(project_id, user_id)` 唯一。
- 读取成员名单：任何项目成员（owner / member / viewer）均可；写操作（候选检索、邀请、改角色/转让、移除）**仅现任 owner**，其余角色与项目外账号返回 `403 forbidden`。未登录 `401 unauthorized`；项目不存在 `404 not_found`（`项目不存在`）。
- **只管理人类账号**：成员接口仅接受 `users.type='human'` 的目标。AI 协作成员（`type='agent'`）的生命周期归第 10 节 AI 协作接口（`project_agents` 画像与 `project_members` 成员关系同步维护）；通过成员接口邀请/改角色/移除 AI 账号一律 `400 validation_error` 拒绝，不产生无画像的 AI 成员或孤立的 AI 配置。
- 所有写操作单事务执行并写入一条只追加审计；失败尝试不写审计、不改变数据。写操作均以服务端校验为准，返回最新完整成员名单（见 14.2）。

### 14.2 成员与候选 DTO

- 成员响应形如 `{ "items": [ { "user": { "id", "username", "name", "shortName", "email", "type", "title", "avatarColor", "createdAt" }, "role": "owner|member|viewer", "joinedAt": "ISO8601" } ] }`。按 `owner → member → viewer` 排序，同角色按 `joined_at ASC, name ASC`；AI 成员以其成员角色（通常 `member`）参与排序，`user.type='agent'`。不返回密码哈希或会话。
- 候选用户为同类公开资料对象（`id/username/name/shortName/email/type/title/avatarColor/createdAt`，不含凭证），始终 `type='human'` 且不是当前项目成员。
- 校验错误统一 `400 validation_error`，`error.details` 为 `[{ path, message }]`；业务冲突 `409 conflict`；未找到 `404 not_found`。

### 14.3 端点

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/projects/:projectId/members` | 项目成员 | 成员名单 `{items}`（见 14.2） |
| GET | `/api/projects/:projectId/member-candidates?q=…&limit=…` | owner | 检索可邀请的人类账号候选 `{items:[user]}` |
| POST | `/api/projects/:projectId/members` | owner | 邀请用户加入项目，成功 `201 {items}`（加入后的完整名单） |
| PATCH | `/api/projects/:projectId/members/:userId` | owner | 变更角色；`role=owner` 即原子转让负责人，成功 `200 {items}` |
| DELETE | `/api/projects/:projectId/members/:userId` | owner | 移除成员，成功 `200 {items}`（移除后的完整名单） |

**候选检索 `GET …/member-candidates`**：`q` 必填（服务端先做 JS 风格 trim，空白返回校验错误「请输入姓名、用户名或邮箱关键词」；长度上限 60，超出「关键词不能超过 60 个字符」）。`limit` 可选，默认 `8`，须为 1–20 的整数，否则校验错误「limit 必须是 1–20 的整数」。匹配在全部人类账号中对 `username / name / short_name / email` 做**整串不区分大小写子串**匹配（SQL `LOCATE`，`%`、`_` 按字面，不做分词）；排除 `type≠'human'` 与已是项目成员的用户。排序：用户名或邮箱与关键词完全相等者优先，其次 `name ASC, id ASC`，最多 `limit` 条。非 owner 含普通成员/只读成员返回 `403 forbidden`。

**邀请 `POST …/members`**：请求体 `{ "userId": "<用户 id>", "role": "member" | "viewer" | "owner" }`；`userId` 必填非空字符串，`role` 省略时默认 `member`，非法取值校验错误。规则与错误：

- 用户不存在 → `404 not_found`「用户不存在」；目标 `type='agent'` → `400 validation_error`「仅支持邀请人类账号；AI 协作成员请在「AI 协作」页管理」；已是成员 → `409 conflict`「该用户已是项目成员」。
- 邀请为普通成员/只读直接写入；**邀请接口永远不会授予负责人**：目标是现任负责人（或任一已有成员）时先命中「该用户已是项目成员」，其他非成员用户传 `role='owner'` → `409 conflict`「项目已存在负责人，请使用角色变更接口转让」（转让必须走 PATCH）。
- 成功后立即可用：被邀请者会话无需刷新即获得对应角色权限（成员可写、只读仅读），项目列表可见；审计动作 `create`。

**变更角色 / 转让负责人 `PATCH …/members/:userId`**：请求体 `{ "role": "owner" | "member" | "viewer" }`（必填，枚举非法 → `400 validation_error`）。规则与错误：

- 目标不是项目成员 → `404 not_found`「该项目中没有此成员」；目标为 AI 成员 → `400 validation_error`「AI 协作成员的职责与权限请在「AI 协作」页管理」；新旧角色相同 → `400 validation_error`「角色未发生变化」。
- 非 `owner` 的新角色：直接更新目标成员行（`member` ↔ `viewer` 即时生效——降为只读立即失去写权限，升为成员立即获得写权限）。若目标是现任负责人且试图改为非 owner → `409 conflict`「不能直接降级负责人，请先转让负责人」（不能绕过转让直接产生无 owner 状态）。
- `role='owner'`：**转让负责人**。同一事务内先把原负责人成员行更新为 `member`，再把目标成员行更新为 `owner`，并更新 `projects.owner_id=目标用户` 与 `projects.updated_at`；不限目标原角色（`member` 或 `viewer` 均可被转让）。完成后原负责人立即失去 owner 专属能力（管理成员、备份、审批等）并成为普通成员，新负责人立即获得完整管理权，唯一 owner 不变量保持；审计只写一条 `update`。
- 成功响应 `200 {items}` 为更新后的完整成员名单。

**移除成员 `DELETE …/members/:userId`**：目标不是成员 → `404 not_found`「该项目中没有此成员」；目标为 AI 成员 → `400 validation_error`「AI 协作成员请在「AI 协作」页移除」；目标是现任负责人 → `409 conflict`「不能移除项目负责人，请先转让负责人」。成功后删除 `project_members` 关系并返回剩余名单 `200 {items}`：被移除者立即失去项目全部读写与项目可见性，但 `users` 账号、历史操作审计与其已创建的事项/讨论保留；可再次通过邀请恢复成员关系。

### 14.4 审计留痕

- 每次成功写操作在 `audit_log` 追加一条记录（`actor` 为操作者、`project_id` 为项目），`target_type="project_member"`，`target_id="<projectId>:<userId>"`：
  - 邀请：`action="create"`，`message="新增项目成员"`，`label="<key> · <userId> (<role>)"`，`before=null`，`after={userId, role}`。
  - 变更角色：`action="update"`，`message="变更项目成员角色"`，`label="<key> · <userId> (<旧角色> → <新角色>)"`，`before={userId, role:<旧>}`，`after={userId, role:<新>}`（`before/after` 只记录被 PATCH 的目标成员；所有成员角色与 `projects.owner_id` 的完整结果见同一事务与响应名单）。
  - 转让负责人：同样只追加一条 `action="update"`，`message="变更项目成员角色"`，`target_id` 指向新负责人，`before={userId:<新负责人>, role:<其原角色>}`、`after={userId:<新负责人>, role:"owner"}`；原负责人降为 `member` 体现在成员名单与成员表中，不另写一条审计。
  - 移除：`action="update"`，`message="移除项目成员"`，`label="<key> · <userId>"`，`before={userId, role:<旧>}`，`after=null`。
- 被拒绝的邀请/改角色/移除（403、404、409、400）不产生新的审计记录；`audit_log` 由数据库触发器保持只追加（不可 UPDATE/DELETE）。

### 14.5 前端与自动化对照

- 前端入口「项目成员」页 `/#/members?project=…`（侧栏及 `web/src/router/index.js`，`api/projects.js` 的 `listMembers / searchMemberCandidates / addProjectMember / updateProjectMemberRole / removeProjectMember`）。页面结构、交互与截图说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.7 节。UI 为纯前端调用既有 REST 接口，无额外后端专用端点。
- `scripts/e2e/members-checks.mjs`：`MB-01` 候选检索（仅 owner；姓名/用户名/不区分大小写、`%` 字面、排除已有成员与 AI 账号、分页边界、非法查询）；`MB-02` 邀请成员与角色权限（201、立即生效、只读不可写/不可管理、重复/非法/越权拒绝并写审计）；`MB-03` 角色变更与负责人转让（成员↔只读、角色未变/非法/非成员/负责人自降被拒、转让后新负责人完整管理权、唯一 owner 不变量）；`MB-04` 移除成员（权限、立即失效、重复 404、重新邀请恢复、候选恢复）；`MB-05` AI 成员隔离（成员接口不得邀请/改角色/移除 AI 账号，AI 协作接口移除后成员关系同步清理）；`MB-06` 审计与不变量（每条成功写操作恰一条审计、失败不写、目标/动作/前后值、`owner_id` 与成员角色一致）。
- 修复记录（2026-12-16）：此前通用成员写接口未限制账号类型——owner 可通过 `POST/PATCH/DELETE /members` 直接操作 AI 成员账号，可能生成缺少 `project_agents` 画像的 AI 成员或移除成员后残留画像；本轮新增 `assertHumanMemberTarget` 硬化并由 `MB-05` 回归。成员管理界面此前完全缺失，本轮补齐前端与自动化。

## 15. 贡献证据生命周期（FR-10，`/api/contributions`）

实现位于 `server/src/main/java/com/hesio/api/contributions/`（`ContributionsController`、`ContributionsService`），前端入口 `web/src/views/ContributionView.vue`（`/#/contribution?project=…`）与 `web/src/api/contributions.js`。旧版 `POST /contributions/:id/confirm`、`POST /contributions/:id/dispute` 保持兼容；本轮新增手工提交、按事实生成、补充、更正与负责人处理异议。所有接口要求已登录（未登录 `401`），错误体统一 `{error:{code,message,details?}}`；校验失败 `400 validation_error` 时 `details` 为 `[{path,message}]` 数组。

### 15.1 权限总览

- 读取列表：项目 `owner` / `member` / `viewer` 均可；非项目成员 `403`（或项目不存在 `404`）。
- 手工提交 / 按事实生成 / 补充 / 更正：项目 `owner` 或 `member`；`viewer` 拒绝（`403 forbidden`）；AI 协作成员账号同样 `403`（「AI 协作成员不能提交/生成/修改贡献记录」）。普通成员只能为本人提交、生成，且只能确认/异议/补充/更正**本人**的记录；替他人操作 `403`。负责人可对任意人类成员（`owner`/`member`，不含 `viewer` 与 AI 成员）执行上述操作。
- `confirm` / `dispute`（旧版决策接口）：负责人任意记录；成员仅本人；`viewer` `403`（「查看者无权确认贡献」）。`resolve`（处理异议）：**仅项目负责人**。历史汇总行（`member_id` 指向旧成员 id 且无对应本系统成员）仍可读，列表不受影响。

### 15.2 贡献记录 DTO

```json
{
  "id": "ctr...", "projectId": "p...",
  "member": { "id": "u...", "name": "张三", "username": "zhangsan", "type": "human" },
  "title": "完成接口联调", "summary": "…", "source": "manual | generated | legacy", "revision": 3,
  "submittedBy": { "id": "u...", "name": "张三" }, "submittedAt": "ISO-8601",
  "items": [{ "itemId": "i...", "title": "接口联调" }],
  "types": ["交付", "复核"], "kinds": ["delivery", "review"],
  "evidence": [{ "label": "压测报告", "ref": "report:loadtest-9" }],
  "history": [{ "id": "cev...", "type": "submit|confirm|dispute|supplement|correct|resolve", "actor": { "id": "u...", "name": "…" }, "at": "ISO-8601", "note": "…" }],
  "status": "pending | confirmed | disputed", "note": "确认备注或异议说明", "createdAt": "…", "updatedAt": "…"
}
```

- `types` 为中文标签、`kinds` 为规范键；固定顺序 **交付 `delivery` → 协助 `assistance` → 决策 `decision` → 复核 `review`**。请求只接受英文 `kinds`（字符串数组，非空、≤4、不重复、仅上述四值；否则 `issues` 指向 `kinds`），落库 `types_json` 为中文标签。
- `source=manual|generated` 的 `title/summary/history/submittedBy/submittedAt` 保存在 `meta_json`；历史种子行 `meta_json` 为空，读取时回退旧列：`source=legacy`、`revision=1`、`history=[]`、`title` 可能为 `null`，并按旧自由文本 `types` 派生 `kinds`（不改写旧数据）。
- `history` 事件类型：`submit`（提交，初始）、`confirm`（确认，note 可空）、`dispute`（异议，note 为理由）、`supplement`（补充，note 为补充说明，附 `addedEvidence:[…]`）、`correct`（更正，note 为原因，附 `changes:[{field,label,from,to}]`）、`resolve`（负责人处理，note 为处理说明，附 `outcome:"confirmed"|"pending"`）。每次实际变化 `revision+1`。

### 15.3 端点详情

**列表 `GET /api/contributions?project=<id>&member=<userId>&status=<pending|confirmed|disputed>`**

- `project` 必填；`member`、`status` 选填（`status` 仅接受三种枚举，否则 `400 validation_error`；`member` 传空串报校验错误）。返回 `200 { items: [DTO…] }`，按项目内 `sort_order ASC, member_name ASC, created_at ASC`。`project` 缺省或空为 `400 validation_error`，非项目成员 `403`。

**手工提交 `POST /api/contributions`**（成功 `201`，返回创建后的 DTO）

- 请求体 `{ projectId, title, summary?, kinds:[...], itemIds?:[itemId], evidence?:[{label,ref?}], memberId? }`。
- `projectId` 必填非空字符串；`title` 必填字符串、trim 后 2–120 字；`summary` 选填、trim 后 ≤1000 字（可空）；`kinds` 必填合法；`itemIds` 选填字符串数组 ≤10，每项须为**本项目**已有事项 id（错误 path `itemIds`：「链接不存在或不属于该项目」等）；`evidence` 选填数组 ≤10，每项对象 `{label, ref?}`：`label` 必填字符串 trim 非空 ≤120，`ref` 选填字符串 trim 后 ≤300（空串视为无）。
- `memberId` 缺省为操作者本人；非负责人指定他人 `403 forbidden`「只有项目负责人可以为其他成员提交贡献记录」；目标不是本项目 `owner/member` → `400 validation_error`（path `memberId`「贡献成员不存在或不属于该项目」）；目标是 AI 成员 → `400 bad_request`「AI 协作成员不能作为贡献主体」。
- 创建 `contribution_rows`：`status=pending`、`note=NULL`、`types_json` 中文标签、`evidence_json` 规整后的数组、`meta_json` 初始 `version:1, source:"manual", submittedBy, submittedAt, revision:1, history:[submit]`，`sort_order` 项目内递增。

**按客观事实生成草稿 `POST /api/contributions/generate`**（`200`）

- 请求体 `{ projectId, memberId? }`；不调用任何 AI 模型，纯 SQL 事实汇总。
- 目标成员：负责人省略 `memberId` → 本项目全部人类 `owner/member`（负责人优先、加入时间、姓名排序）；指定则仅该成员（须为合法人类贡献者）；普通成员只能本人（传他人 `403 forbidden`「只能为自己生成贡献证据」）；查看者由写权限拦截 `403`。
- 事实来源与 `ref`（同一套事实已出现在任一现存贡献记录的 `evidence[].ref` 中即视为已引用）：
  - `delivery`：`items.status='done' AND owner_id=成员` → `item:<itemId>`，label「完成事项 <code>「<title>」」；
  - `review`：`items.status='done' AND reviewer_id=成员` → `review:<itemId>`，label「验收通过事项 <code>「<title>」」；
  - `decision`：`change_requests.status='approved' AND applicant_id=成员` → `change:<changeId>`，label「发起并获批变更 <code>「<title>」」；
  - `assistance`：`messages.author_id=成员 AND kind='text'` 按讨论聚合 → `discussion:<discussionId>`，label「参与讨论「<title>」并发言 <n> 次」。
- 对每个目标：过滤已引用事实；无任何事实 → `skipped:[{memberId, memberName, reason:"no_facts"}]`；事实全部已引用 → `skipped:[…, reason:"duplicate"}]`；否则新建一条草稿：`title="项目事实贡献汇总"`、`summary="根据已完成事项、验收记录、已批准变更与讨论发言自动生成，请成员确认、补充或更正。"`、`source=generated`、`status=pending`、`revision=1`，`types/kinds` 按出现事实类型规范排序，`items` 为有事实关联的事项去重列表，`evidence` 含对应 `label/ref`，初始事件 `submit`（note 说明由事实生成的类型与条数）。返回 `200 { items:[新 DTO…], skipped:[…] }`。负责人未传 `memberId` 时仅给**新建了草稿**的成员发「贡献证据草稿已生成：<成员名>」，并给负责人发「贡献待确认：<title>」（操作者本人不发）；无新草稿时 `items:[]`。

**确认 `POST /api/contributions/:id/confirm`**（`200`，返回 DTO）

- 请求体 `{ note? }`：`note` 选填字符串，trim 后 ≤2000（超限或非字符串 `400 validation_error`）。
- 记录不存在 `404 not_found`「贡献记录不存在」；无权限 `403`；当前 `status=disputed` → `409 conflict`「贡献记录存在待处理的异议，请由项目负责人先处理异议」。其余状态更新为 `confirmed` 并写入 `note`（未传则清空）；若已是 `confirmed` 且 `note` 未变（或未传）则**幂等**返回原 DTO，不升版、不追加事件/审计。实际变化时追加 `confirm` 事件、`revision+1`、`updated_at`，写一条 `action=accept` 审计（`target_type=contribution,target_id=<id>`，detail「确认贡献：<note>」或「确认贡献」）。通知：本接口不额外发确认通知（确认由本人或负责人执行）。

**提出异议 `POST /api/contributions/:id/dispute`**（`200`，返回 DTO）

- 请求体必须是对象且 `note` 必填字符串、trim 后非空 ≤2000（缺省/null → `400 validation_error`；理由全空白 → `400`「提出异议时必须填写理由」）。
- 权限同上（owner 任意、成员本人）。对 `pending`/`confirmed` 记录提出异议 → `status=disputed`、`note=理由`；已是 `disputed` 且理由相同则幂等返回，不升版；已是 `disputed` 且理由不同则追加新的 `dispute` 事件、`revision+1`。实际变化追加 `dispute` 事件并写 `action=reject` 审计（detail「异议贡献：<note>」）。通知：操作者不是负责人时通知负责人；操作者不是贡献成员时通知贡献成员；标题均为「贡献异议：<成员名>」，detail「<操作者> 对「<项目名>」的贡献记录提出异议：<note>」，`kind=system`，`linkTo=/contribution?project=<projectId>`，同标题不去重（每次实际异议各发一条，幂等调用不重复发）。

**补充证据 `POST /api/contributions/:id/supplement`**（`200`，返回 DTO）

- 请求体 `{ note, evidence? }`：`note` 必填字符串 trim 1–1000（错误 path `note`）；`evidence` 选填，若提供须为合法数组（≤10，每条校验同创建）并**追加**到原佐证末尾，原有佐证不删除、不覆盖；可只补充说明不追加佐证。
- 当前 `status=disputed` → `409 conflict`「贡献记录存在待处理的异议，请由项目负责人先处理异议」；必须由负责人先 `resolve` 为 `confirmed`（再提出新异议前可补充）或 `pending`（退回补充）后才可补充，防止绕过异议处理直接改回待确认。
- 成功：`status` 强制回到 `pending`、`note=NULL`、`revision+1`，追加 `supplement` 事件（含 `note` 与 `addedEvidence`），写 `action=update` 审计（detail「补充贡献证据：<note>」）。通知：负责人不是操作者时通知负责人「贡献已补充：<title>」；贡献成员不是操作者时通知成员「贡献记录已更新：<title>」；detail 均为「<操作者> 补充了贡献证据：<note>」，link 同贡献页。

**更正证据 `POST /api/contributions/:id/correct`**（`200`，返回 DTO）

- 请求体 `{ note, title?, summary?, kinds?, itemIds?, evidence? }`：`note` 必填字符串 trim 1–1000；至少提供一个可更正字段（出现 key 即算提供，否则 `400 validation_error` path `body`「至少提供一个需要更正的字段（title、summary、kinds、itemIds、evidence）」）。提供字段的校验规则：`title` 2–120；`summary` ≤1000（可空串）；`kinds` 合法非空；`itemIds` ≤10 且均属本项目；`evidence` 为 ≤10 的合法数组（按完整新数组替换旧佐证）。
- 服务端逐字段与旧值比较，仅值变化的字段进入 `changes`：`title`(标题)、`summary`(说明)、`kinds`(贡献类型，from/to 为中文标签数组)、`itemIds`(关联事项，from/to 为 `{itemId,title}` 数组)、`evidence`(佐证，from/to 为完整佐证数组)。**所有提供字段均无实际变化**时直接返回更新前 DTO，不升版、不写历史/审计、不发通知。
- 有变化：追加 `correct` 事件（含 `changes`）、`revision+1`、`updated_at`；状态迁移：原 `confirmed` → 退回 `pending` 并 `note=NULL`；原 `pending` 保持 `pending`；原 `disputed` 保持 `disputed` 与原 `note`（异议仍待负责人处理）。写 `action=update` 审计（detail「更正贡献证据：<note>（<变更字段中文标签、>）」）。通知：负责人不是操作者 →「贡献已更正：<title>」；贡献成员不是操作者 →「贡献记录已更新：<title>」；detail「<操作者> 更正了贡献证据：<note>（<字段标签…>）」。

**处理异议 `POST /api/contributions/:id/resolve`**（`200`，返回 DTO）

- 请求体 `{ outcome:"confirmed"|"pending", note }`：仅负责人（其他角色 `403 forbidden`「只有项目负责人可以处理贡献异议」）；`outcome` 缺失或非枚举 → `400 validation_error`（path `outcome`「必须指定处理结果（confirmed 或 pending）」/「处理结果只能为 confirmed 或 pending」）；`note` 必填 trim 1–2000（path `note`）；当前状态不是 `disputed` → `409 conflict`「贡献记录当前没有待处理的异议」。
- `outcome=confirmed`：`status=confirmed`、`note=处理说明`（保留为确认备注），追加 `resolve` 事件（`outcome:"confirmed"`），写 `action=accept` 审计 detail「处理贡献异议（确认贡献）：<note>」；`outcome=pending`：`status=pending`、`note=NULL`（退回成员补充），追加 `resolve` 事件（`outcome:"pending"`），写 `action=update` 审计 detail「处理贡献异议（退回补充）：<note>」。两者均 `revision+1`、`updated_at` 更新。通知：贡献成员不是操作者时通知成员，标题「贡献异议已处理：<title>（确认贡献|退回补充）」，detail「<操作者> 处理了「<项目名>」的贡献异议：<note>；结果：<确认贡献|退回补充>」，link 贡献页；同标题不去重。

### 15.4 持久化、迁移与审计

- `contribution_rows` 仍以 `types_json`（中文标签数组）、`items_json`（`[{itemId,title}]`）、`evidence_json`（`[{label,ref?}]`）保存列表字段，以 `title/summary/submittedBy/submittedAt/source/revision/history` 存入 `meta_json`（`version:1`）。`DatabaseInitializer` 启动时检查 `information_schema.COLUMNS`，旧库缺少 `meta_json` 时幂等执行 `ALTER TABLE contribution_rows ADD COLUMN meta_json TEXT NULL`；旧行 `meta_json` 为 `NULL` 不回填，按 15.2 兼容读取。新库由 `db/schema.sql` 直接建列。
- 审计动作与明细：`create`（手工提交「提交贡献证据：…」/生成「由项目事实生成贡献证据：…」）、`update`（补充、更正、处理异议退回补充）、`accept`（确认贡献、处理异议确认贡献）、`reject`（提出异议）。全部 `target_type=contribution, target_id=<贡献 id>`，label 为「<成员名> 的贡献记录」。拒绝的请求不写审计、不改记录、不发通知。
- 通知 `kind=system`，链接统一 `/contribution?project=<projectId>`，`dedupeWindowMs=0`。手工提交：非负责人操作通知负责人「贡献待确认：<title>」；非贡献成员操作通知成员同标题（代提交提醒）。生成：见 15.3。确认/异议/补充/更正/处理：见各端点。通知读取走既有 `GET /api/notifications`。

### 15.5 前端与自动化对照

- `web/src/api/contributions.js` 封装 `listContributions / submitContribution / generateContributions / confirmContribution / disputeContribution / supplementContribution / correctContribution / resolveContribution`（旧 `confirmContribution`、`disputeContribution` 兼容沿用）。界面说明见 `docs/design/Hesio-UI原型设计说明.md` 第 9.6 节；前端 `补充` 按钮在 `disputed` 记录上隐藏，与后端 409 防护一致；CSV 由浏览器对当前项目全部记录生成（不新增导出端点），通过共享 `web/src/utils/csv.js` 的 `csvText` 先中和以 `=` `+` `-` `@` TAB 或 CR 开头的单元格再按 RFC 4180 转义，服务端原文不变（第 11 轮，见 §33）。
- `scripts/e2e/contrib-checks.mjs`：`CT-01` 权限与校验（提交、生成、确认/异议/处理/补充/更正的 401/403/404/409/400，成员/负责人/查看者/AI 账户边界）；`CT-02` 客观事实生成与幂等（四类事实、跳过原因、重复生成不重复、通知）；`CT-03` 生命周期与版本（确认、重复幂等、异议、异议期间禁止确认与补充、处理异议两种结果、补充/更正/字段级 changes、已确认更正退回待确认、disputed 更正保持 disputed）；`CT-04` 权限与输入边界（权限、空白/超长、数组上限、kinds 顺序与重复/非法、跨项目事项、额外字段或错误结构拒绝等）；`CT-05` 持久化与留痕（`meta_json` 与响应一致、版本/历史、审计动作/明细计数、通知矩阵、历史种子行向后兼容）。真实浏览器全流程 `scripts/e2e/contrib-ui-checks.mjs`（`UI-CONTRIB`）覆盖提交→确认→异议→退回→成员补充/更正→确认→CSV 导出并核对最终 DTO/历史/通知；`scripts/e2e/contribution-csv-checks.mjs`（`UI-CONTRIB-CSV`）以用户可控字段中的公式触发符、逗号/引号/换行夹具及真实 Chrome 下载验证复盘 CSV 的公式中和与 14 列结构、API 原文保持不变（§33）。
- 修复记录（2026-12-16）：本轮把原先仅「确认/异议」的接口扩成 FR-10 全生命周期并补齐证据元数据；`POST /contributions` 返回 `201 Created`；`disputed` 期间禁止 `supplement`（否则会清空异议备注、回到待确认），由 `CT-03` 回归。

## 16. 搜索与事件通知（FR-11）

搜索端点继续沿用前文契约，按项目成员身份过滤可见结果。本章描述既有通知接口的 FR-11 扩展、分发语义与新增订阅端点；第 6 节末早期端点总表中的 `GET /notifications`、`POST /notifications/:id/read`、`POST /notifications/read-all` 仍然可用，响应以本章为准（列表由旧分页形状统一为 `{ items, unread }`，已读/未读/全部已读均幂等）。

### 16.1 数据模型与迁移

- **`notifications`**：沿用既有列 `id, user_id, kind, title, detail, link_to, read, created_at, read_at`，新增可空列 `project_id VARCHAR(64)`（事件所属项目；不设外键，删除项目不自动清理既有通知，删除用户时通知随 `user_id` 外键级联清理）。`kind` 六类：`assign`（事项指派）、`review`（验收与审核，含验收通过与驳回、AI 提取待审核提醒）、`mention`（讨论 @ 提及）、`change`（计划变更待审批/退回/已生效）、`system`（AI 委派动态、贡献确认/复核/补充更正/异议等协作动态）、`blocked`（登记阻塞与解除阻塞）。`read` 为 `0/1`，`read_at` 为 UTC ISO 时间或 `NULL`。
- **`notification_subscriptions`**：`user_id, project_id, kind` 联合主键，`enabled TINYINT(0/1) NOT NULL DEFAULT 1`，`updated_at VARCHAR(32) NOT NULL`；`user_id` 外键 `users(id) ON DELETE CASCADE`，`project_id` 外键 `projects(id) ON DELETE CASCADE`，`kind` 受 `chk_notif_subscription_kind` CHECK 约束为上述六类。无记录等价于该类已订阅，因此默认全部开启，不为新成员/新项目预填行。
- **幂等迁移**：`DatabaseInitializer` 启动时检查 `information_schema.COLUMNS`，旧库缺少 `notifications.project_id` 时执行 `ALTER TABLE notifications ADD COLUMN project_id VARCHAR(64) NULL`；旧库两张通知表的 `kind` CHECK 缺少 `blocked` 时重建为六类具名约束（`chk_notifications_kind`、`chk_notif_subscription_kind`），先去掉 MySQL `CHECK_CLAUSE` 中反斜杠/反引号并压缩空白再识别，重复启动跳过。`notification_subscriptions` 由 `CREATE TABLE IF NOT EXISTS` 幂等建立。旧通知 `project_id IS NULL` 不回填，仍可在全局列表读取和标记已读/未读，但不参与按项目筛选，也不受订阅开关影响；新通知均由服务端事件生产者写入所属 `projectId`。不新增搜索/通知相关的业务数据导出格式，通知与订阅仍不进入 FR-12 备份/恢复。

### 16.2 通知 DTO 与端点

- **通知 DTO**：`{ id, userId, projectId, kind, title, detail, linkTo, read: boolean, createdAt, readAt }`。`id` 形如 `ntf_<uuid-no-dash>`，`createdAt` 为 UTC `YYYY-MM-DDTHH:mm:ss.SSSZ`。
- **列表** `GET /api/notifications?unread=&kind=&projectId=&limit=`（登录；仅当前会话用户）：
  - `unread` 传 `1`/`true`/`yes`（不区分大小写）只看未读；省略或其他值不过滤。`kind` 先 `trim`，非空时必须是六类之一，否则 `400 validation_error`，`details` 项 `{ path: "kind", message: "未知的通知事件类型：<kind>" }`。`limit` 省略默认 `50`，传值按整数强制转换并限制 `1..100`，非法（非数字、非整数、越界）`400 validation_error`（`path: "limit"`）。多个参数问题一次收集在同一次 400 中。
  - `projectId` 非空时先校验当前用户仍为该项目的成员：**非成员不报错，直接返回空 `items`**；成员仅得到该项目归属的通知。不传 `projectId` 时返回当前用户全部通知（包括退出项目前留下的历史及 `project_id IS NULL` 旧通知）。无通知/无项目/未读为 0 均为正常 `200`。
  - 排序：未读在前、已读在后（`read ASC`），同组按 `created_at DESC, id DESC`；`items` 长度最多 `limit`。`unread` 始终是当前用户的**全部未读总数**，不受 `unread/kind/projectId/limit` 筛选影响。响应 `{ items: NotificationDto[], unread: number }`。
- **标记已读** `POST /api/notifications/{notificationId}/read`（登录；请求体可省略）→ `200` 更新后的完整通知 DTO。仅可操作 `user_id` 等于当前用户的通知；不存在或属于他人统一 `404 not_found`「通知不存在」，不泄露存在性。未读→`read=true` 并写 `read_at`；已读重复调用幂等，返回最新 DTO。副作用仅限通知表，不改变事项/验收/贡献状态，不追加业务审计。
- **标回未读** `POST /api/notifications/{notificationId}/unread` → `200` 更新后的完整通知 DTO。权限与不存在语义同上；已读→`read=false` 且 `read_at=NULL`；已未读重复调用幂等。
- **全部已读** `POST /api/notifications/read-all` → `200 { updated: number }`，将当前用户全部未读通知置已读并写 `read_at`，只统计并更新实际从未读变为已读的行数；无未读时 `{ updated: 0 }`。不触及其他用户。

### 16.3 通知订阅端点

- **读取目录** `GET /api/notifications/subscriptions`（登录）→ `200 { kinds: [{ key, label, description }], projects: [ProjectSubscription] }`。
  - `kinds` 顺序固定：`assign` 事项指派「事项被指派或转交给我」；`review` 验收与审核「验收通过 / 驳回，以及 AI 提取的待审核提醒」；`mention` @ 提及「讨论消息中被 @ 提及」；`change` 计划变更「变更申请被退回、驳回、审批与生效」；`system` 系统与协作「AI 委派动态、贡献确认与更正等协作通知」；`blocked` 阻塞提醒「事项被登记阻塞或解除阻塞」。
  - `projects` 列出当前用户作为成员加入的**全部项目**（含已归档；归档排在活动项目之后，再按名称/id 稳定排序）。`ProjectSubscription = { projectId, name, status, role, kinds: { assign, review, mention, change, system, blocked: boolean }, pausedKinds: string[], updatedAt: string|null }`：`kinds` 对六类逐一给出有效值（缺少行→`true`，否则 `enabled`）；`pausedKinds` 是当前为 `false` 的 key 列表；`updatedAt` 是该用户在该项目所有订阅行中最大的 `updated_at`，从未保存过为 `null`。不是成员的项目不会出现在目录中。
- **保存订阅** `PUT /api/notifications/subscriptions/{projectId}`（登录，仅能为自己的订阅写入；请求体 `{ "kinds": { ... } }`）：
  - 权限：当前用户不是 `projectId` 的项目成员（包括项目不存在）→ `404 not_found`「项目不存在或你不是项目成员」；无需 owner，普通成员/只读成员可管理自己的订阅。
  - 校验（先全量校验再写入）：请求体缺失/非对象或 `kinds` 不是非空对象 → `400 validation_error`（`path: "kinds"`，如「kinds 必须是非空的订阅对象」）；出现六类之外的 key → `400`，`path: "kinds.<key>"`，消息「未知的通知事件类型：<key>」；值不是布尔 `true/false` → `400`，`path: "kinds.<key>"`，消息「订阅开关必须是布尔值」。多个问题在一次响应中返回，**任一项非法则不落任何一行**。
  - 写入语义：部分更新，只为请求中出现的 key 以 `INSERT ... ON DUPLICATE KEY UPDATE` 写入 `enabled` 与 `updated_at`（UTC ISO）；未出现的类型保持原值（无行仍默认开启）。可用 `{ "kinds": { "blocked": false } }` 只关闭阻塞提醒，不会隐式打开/关闭其他类型。成功 `200 { ok: true, kinds: {六类当前有效布尔值}, project: ProjectSubscription|null }`（保存后当前用户必然仍是成员，因此返回该项目的订阅条目；`kinds` 与目录同形）。
  - 生效边界：订阅只影响**之后**由通知服务分发的新通知。关闭某类时，匹配 `(user_id, project_id, kind)` 的订阅为 `false` 就跳过写入并返回 `null`：不新增通知、不占去重记录，业务动作继续成功并正常响应；已经存在的通知不删除、不标已读，仍可全局读取/筛选/标记。重新打开并成功保存后，后续新事件重新送达；不会补发关闭期间的事件。

### 16.4 分发规则、生产者与去重

- **入口统一**：业务模块在业务校验与写入成功后调用 `NotificationsService.notify(NotifyInput)`（字段 `userId, kind, title, detail, linkTo, projectId, dedupeWindowMs`，后四项可链式设置）。标题 `trim` 后为空直接忽略；对带 `projectId` 的项目事件，先验证接收人当前是该项目成员且 `(user_id, project_id, kind)` 未暂停，否则跳过写入并返回 `null`，不产生通知也不抛业务错误。通知写入与业务动作在同一数据库事务内完成，本契约不承诺通知表自身故障时业务可独立提交；被订阅/成员校验抑制的通知不影响业务成功。
- **60 秒去重**：`dedupeWindowMs` 默认 `60000`，按 `(user_id, kind, title, COALESCE(link_to, ''))` 在 `created_at >= now - window` 内查找已有通知；命中则返回既有通知 DTO、不插入新行。调用方传 `0` 关闭去重窗口（用于同一事项连续委派生命周期、贡献状态流转、AI 定时提取的待审核提醒等必须逐条可见的事件）；单次 `notify` 内去重与订阅判定均在插入前完成。
- **事件生产者与实际文案/链接**（所有项目事件均带所属 `projectId`，链接不带域名；前端 `linkTo` 进入对应路由并在目标页按权限加载）：
  - `assign`：`ItemsController` 创建/更新事项导致负责人变更走 `notifyItemAssigned`；`ChangesService` 审批通过应用变更事项变更后走同一 helper；`AgentsService` 新委派直接向 AI 接受者写 `assign`。只有新负责人非操作人且（更新场景）确实改变时才通知；同一人重复指派给自己不通知。
  - `review`：`ItemsController` 验收通过/驳回走 `notifyReviewResult`（仅 `fromStatus=review` 且负责人非操作人；通过标题「验收通过：<code>」、驳回标题「验收驳回：<code>」，驳回带原因时详情含原因，指向 `/items/<id>`）；`AiExtractionService` 为项目负责人生成待审核事项草稿时写「AI 提取了 N 条待审核事项」，链接 `/ai?project=<pid>&tab=review`，定时触发去重窗为 0、手动触发默认去重；`AgentsService` 委派生命周期 `accept/complete/return` 写 `system` 类。
  - `mention`：`DiscussionsService` 解析讨论新消息中 `@成员姓名` / `@成员简称` 的提及（当前项目成员名单中的 `name`/`short_name`，不按 `@username` 匹配），被提及的成员（非发言人，每人一次）收到「<操作人> 在讨论中提到了你」，详情为截断至 120 字符并加省略号的消息摘要，链接 `/discussions?project=<pid>&discussion=<did>`；接收人只来自项目当前成员，非项目成员不会被提及分发。
  - `change`：`ChangesService` 在待审批（通知指定审批人，未指定时通知项目负责人；均排除提交人）、需修改/驳回（通知申请人）、审批通过并应用后通知受影响事项及递归下游事项的负责人（排除操作人）时写入。标题如「待审批变更 <code>：<title>」「<code> 需要修改」「<code> 已被驳回」「计划变更 <code> 已生效」；退回/驳回的详情为原因，生效详情含影响事项数量与预览，链接指向对应变更上下文或首个受影响事项。
  - `system`：`AgentsService` 的「委派已被接受 / 委派已完成 / 委派被退回」通知委派发起人，链接事项；`ContributionsService` 的待确认、提交/生成、补充/更正、异议与处理结果通知相关人员，链接 `/contribution?project=<pid>`；去重窗均为 0，确保状态连续变化可见。
  - `blocked`：`ItemsService.blockItem` 登记阻塞后调用 `notifyItemBlocked(..., true, reason)`，通知项目负责人（当前事项负责人本人）；`unblockItem` 成功解除后调用 `notifyItemBlocked(..., false, null)`，通知该负责人。操作人就是负责人时不通知自己；阻塞被拒、无权限或重复同态操作不产生通知；防重窗默认 60 秒。详情：登记「<操作人> 将「<标题>」登记为阻塞」并在有原因时追加「：<原因>」，解除「<操作人> 解除了「<标题>」的阻塞」；链接 `/items/<itemId>`。退订 `blocked` 时仅抑制通知，阻塞/解除业务与状态不变；恢复订阅后新事件重新送达。

### 16.5 权限、审计与兼容摘要

- 所有通知/订阅端点要求登录（`401`）；普通成员、只读成员均可读取自己的通知目录和管理自己的订阅；不能通过 `notificationId` 读取或标记他人通知（`404` 统一「通知不存在」）；不能为未加入的项目写订阅（`404`）；退出项目后其历史通知在全局列表保留可读可标记，但 `GET /notifications?projectId=<旧项目>` 不再返回，新的 @/指派等不再向非成员送达，订阅目录也不再列出该项目。重新加入后其已有订阅行按原值生效。
- 已读/未读/全部已读与订阅保存是个人偏好/状态，不改业务表，不写业务审计日志；通知的产生源自成功的业务动作，该动作本身按其契约记录审计。通知读取接口只返回通知 DTO，不返回被通知业务对象的受保护字段；深链目标路由由各页面/API 再次鉴权，越权时给出无权限/未找到状态，不因曾收到通知而获得访问权。
- 第 16 章新增/调整代码：`server/src/main/java/com/hesio/api/notifications/{NotificationsController,NotificationsService}.java`、`config/DatabaseInitializer.java`、`resources/db/schema.sql`，以及各生产者的项目归属/通知调用点（`items/ItemsService` 与 `ItemsController`、`changes/ChangesService`、`discussions/DiscussionsService`、`agents/AgentsService`、`contributions/ContributionsService`、`ai/AiExtractionService`）；前端 `web/src/api/{notifications,endpoints}.js`、`web/src/views/SearchView.vue`、`web/src/views/ChangeRequestView.vue`、`web/src/views/DiscussionsView.vue`、`web/src/router/index.js`。界面细节见 `docs/design/Hesio-UI原型设计说明.md` 第 9.8 节；自动化见 `scripts/e2e/notif-checks.mjs` 的 `NF-01`～`NF-06`（接入 `scripts/verify-e2e.mjs`、`pnpm run e2e`）与真实浏览器 `.runtime/ui-notif-check.mjs`；修复记录：通知列表响应统一 `{items, unread}`，旧读取端已同步；旧变更/讨论深链由详情视图自身反查并规范化项目参数；旧库通知表自动补 `project_id` 并重建包含 `blocked` 的 `kind` CHECK。

---

## 17. 项目资料库（FR-05，`ResourcesService`）

### 17.1 模型、权限与错误

- **数据模型**：沿用既有 `resources` 与 `resource_links`（无需迁移）。`resources.kind ∈ {doc, decision, outcome}`，中文标签分别为「文档」「决策记录」「成果」；`title ≤ 200` 必填，`summary ≤ 500`、`content ≤ 20000`、`source ≤ 500` 可选；输出字段 `id, projectId, kind, kindLabel, title, summary, content, source, createdBy, createdAt, updatedAt`。空字符串可选字段落库为 `null`（读取时的默认值由前端处理）；输入字符串一律 `trim`。
- **权限**：所有端点要求登录（`401`）。资料、引用与事项资料页只读要求当前用户是项目成员（owner/member/viewer），写入（新建、编辑、删除、添加关联、解除关联）仅 owner/member。写请求在权限校验后、写入前检查项目 `archived`：归档项目返回 `409 project_archived`「项目已归档，资料库只读，不能修改资料或引用」；已归档时读端点仍返回内容并带 `archived: true, canEdit: false`。非成员或只读角色写返回 `403 forbidden`；不存在的资料返回 `404 not_found`「资料不存在」。
- **响应可访问性字段**：列表、详情与事项资料页响应都带 `role, archived, canEdit`；`canEdit = !archived && (role ∈ {owner, member})`，只读/归档不提供写入口，但服务端仍做最终强制校验。
- **校验**：失败统一 `400 validation_error`，`details[]` 为 `{path, message}`；字段缺失/非字符串给「必须为字符串」、必填为空给「不能为空」、超长给「不能超过 N 个字符」。`PATCH` 至少要出现 `kind/title/summary/content/source` 之一，否则 `details[0] = {path: "body", message: "至少提供一个可修改字段：kind、title、summary、content、source"}`。

### 17.2 端点

| 方法 | 路径 | 成功 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/projects/:projectId/resources` | `200` | 资料列表与类型计数。查询 `kind=doc\|decision\|outcome`（空白忽略，非法 `400`，`path: "kind"`「资料类型须为 doc、decision 或 outcome」）；`q` 最长 100 字符，超出 `400`，在标题、摘要、正文、来源中做不区分大小写的 `LIKE` 包含匹配，`%`、`_`、`\` 按字面匹配。结果按 `updated_at DESC, id ASC` 最多 50 条。响应 `{ projectId, role, archived, canEdit, resources: ResourceDto[], counts: { all, doc, decision, outcome } }`，`counts` 始终统计整个项目的资料，不受 `q/kind` 影响。 |
| POST | `/api/projects/:projectId/resources` | `201` | 新建资料，必填 `kind, title`；请求体可含 `summary, content, source`。`created_by = 当前用户`，写入后返回完整详情 DTO。审计 `action=create, target_type=resource`。 |
| GET | `/api/resources/:resourceId` | `200` | 资料详情：在 ResourceDto 基础上增加 `itemLinkCount, resourceLinkCount, linkCount, linkedItems[], relatedResources[], role, archived, canEdit`。`linkedItems[]` 每项 `{linkId, context, linkedBy, linkedAt, item:{id, code, title, type, status, projectName, updatedAt}}`；`relatedResources[]` 每项 `{linkId, context, linkedBy, linkedAt, resource:{id, title, kind, kindLabel, summary, projectId, updatedAt}}`；关联按 `created_at DESC, id DESC`。 |
| PATCH | `/api/resources/:resourceId` | `200` | 部分更新可编辑字段，校验见 17.1；只改提交的字段并刷新 `updated_at`。成功返回完整详情。审计 `action=update`，记录前后快照（`kind,title,summary,content,source`）。 |
| DELETE | `/api/resources/:resourceId` | `200` | 删除资料及全部出边/入边关联（包括以它为目标的资料↔资料入边）；事项与对端资料保留。响应 `{ ok: true, id, title, removedLinks }`（`removedLinks` 为删除前关联总数）。审计 `action=delete`。 |
| POST | `/api/resources/:resourceId/links` | `201` | 添加引用/关联，见 17.3。响应 `{ id, projectId, resourceId, targetType, targetId, context, createdBy, createdAt }`（`resourceId/targetId` 为存储后的规范值）。 |
| DELETE | `/api/resource-links/:linkId` | `200` | 解除一条关联，只删关联行；成功返回 `{ ok: true, id, resourceId, targetType, targetId }`。不存在 `404 not_found`「关联不存在」。写权限与归档规则同资料写。 |
| GET | `/api/items/:itemId/resources` | `200` | 事项的引用资料列表（供事项详情读取）。按事项所属项目鉴权；事项不存在 `404`「事项不存在」。响应 `{ itemId, itemCode, itemTitle, projectId, role, archived, canEdit, resources: ResourceDto[] }`，每项额外带 `linkId, context, linkedBy, linkedAt`（`linkedBy` 为 `{id, name, shortName}`，创建者为空时 `null`），按关联时间倒序。 |

### 17.3 关联语义

- 请求体 `{ targetType: "item" | "resource", targetId, context? }`；`targetType` 缺失/非枚举给 `path: "targetType"`「关联对象类型须为 item 或 resource」，`targetId` 必填 ≤ 64（字符串），`context` 可选 ≤ 500。
- **目标必须在同一项目**：`item` 用 `items.id`（非事项编号 code），`resource` 用 `resources.id`。目标不存在或属于其他项目返回 `404 target_not_found`（事项「关联事项不存在或不属于当前项目」/资料「关联资料不存在或不属于当前项目」）；资料关联自身返回 `400 invalid_link`「资料不能关联自身」。
- **规范化与去重**：`item` 边存 `(resource_id=资料, target_type='item', target_id=事项)`；`resource` 边只存一条无向边，按两个资源 id 字典序取小者为 `resource_id`、大者为 `target_id`（与发起方向无关）。同一规范三元组重复创建（任意方向）返回 `409 link_exists`「该对象已关联，不能重复添加」；一个资料可关联多个不同目标，一个事项可被多份资料引用。
- **删除级联**：删除资料时出边随外键级联，指向该资料的 `target_type='resource'` 入边由服务显式清理；另一端资料与所有事项不变。解除单条关联只删该行，`itemLinkCount/resourceLinkCount/linkCount` 与两端详情即时更新。
- **审计**：新建/编辑/删除资料分别记 `create/update/delete`；添加关联、解除关联记在发起资料上的 `update`（消息「关联资料：…」/「关联事项：<事项编号> <标题>」/「取消资料关联：…」，记录关联差异）。不发送通知，不改变事项状态、负责人或更新时间。

### 17.4 跨模块与自动化

- 全局搜索（FR-11）对有权查看项目中的资料标题/摘要/正文/来源等字段返回命中；FR-12 JSON 导出、完整备份/校验与同库恢复包含资料及引用，恢复为新项目时重建 `resources/resource_links` 并映射创建者/负责人，不产生跨项目或悬空关联。资料与引用属于本地业务数据，不需要新增后台任务或迁移；`server/src/main/resources/db/schema.sql` 中两张表及 `fk_resources_*`/`fk_resource_links_*` 约束是最终来源。
- 实现：`server/src/main/java/com/hesio/api/resources/{ResourcesController,ResourcesService}.java`；`web/src/api/resources.js`、`web/src/views/{ResourcesView,ResourceDetailView}.vue`、`ItemDetailView.vue` 资料引用区、`ProjectViewTabs.vue` 第 6 页签与路由（`/project/:projectId/resources`、`/resources/:resourceId`）。
- 自动化：`scripts/e2e/resources-checks.mjs` 的 `RS-01` CRUD/校验/列表计数/删除/审计；`RS-02` 非成员/只读/跨项目写入拒绝与归档只读；`RS-03` 事项与资料引用、反向可见、去重、解除、级联与审计；`RS-04` 全局搜索命中、通配符转义与权限过滤；`RS-05` 备份恢复资料与引用。真实 Chrome 专项 `.runtime/ui-res-check.mjs` 覆盖界面全链路；界面细节见 `docs/design/Hesio-UI原型设计说明.md` 第 9.9 节。

## 18. 事项影响视野与等待对象（FR-07，`ImpactService`）

### 18.1 只读分析端点与访问控制

`GET /api/items/:itemId/impact` 返回以该事项为焦点的上下游、等待传导、下游热点与排期提示。要求已登录（匿名 `401`）且为事项所属项目的成员（owner/member/viewer 均可读；非成员 `403 forbidden`；事项不存在 `404 not_found`「事项不存在」）。分析只读取当前库内事项与 `item_dependencies`，**无写入、无审计动作、无通知**；权限与实时数据每次重新查询，不信任旧快照。只装载同一项目的事项，只采用两端都在该项目的依赖边，忽略自环或跨项目脏边；图由数据库触发器保证无环，算法仍做访问集合防护。`generatedAt` 为 `Asia/Shanghai` 当前时间截断到秒的 ISO 偏移时间戳，`schedule.asOf` 为同一时区的评估日期 `YYYY-MM-DD`。

### 18.2 响应结构

```jsonc
{
  "projectId": "p-…",
  "generatedAt": "2026-12-16T08:30:00+08:00",
  "focus": { /* NodeSummary：焦点事项 */ },
  "upstream":   { "directCount": 1, "reachableCount": 3, "items": [ /* NodeSummary[]，按编号升序 */ ] },
  "downstream": { "directCount": 2, "reachableCount": 6, "items": [ /* NodeSummary[]，按编号升序 */ ] },
  "longestPath": { "hops": 3, "items": [ /* 从焦点到最深下游，含首尾；无下游时 hops=0, items=[] */ ] },
  "waitingFor": [ /* 未完成的直接前置 NodeSummary，按编号升序 */ ],
  "waitingBy":  [ /* 当前事项未完成时，未完成的直接下游 NodeSummary，按编号升序 */ ],
  "bottlenecks": [
    {
      "item": { /* 下游热点 NodeSummary */ },
      "kinds": ["blocked", "convergence", "branching"],
      "evidence": ["已登记阻塞：…；等待：…", "有 2 个直接前置受 <焦点编号> 影响，多路交付在此汇聚"],
      "affectedPrereqCount": 2,
      "directDownstreamCount": 2,
      "reachableDownstreamCount": 4
    }
  ],
  "schedule": {
    "asOf": "2026-12-16",
    "status": "conflict", // conflict | undetermined | ordered | clear | done
    "summary": "…",
    "focusDueDate": "2026-01-29", // 无有效日期时 null
    "focusOverdue": false,
    "pendingDownstreamCount": 3,
    "datedDownstreamCount": 2,
    "conflicts": [
      { "item": { /* NodeSummary */ }, "focusDueDate": "2026-01-29", "downstreamDueDate": "2026-01-20", "daysEarly": 9 }
    ],
    "unscheduled": [ /* 未完成且无有效计划日期的直接/传递下游 NodeSummary */ ]
  }
}
```

- **`NodeSummary`**：`id, code, title, type, status, owner, stage, dueDate, blocked, blockReason, waitingOn`。`owner` 为 `{id, name, shortName} | null`，`stage` 为 `{id, name} | null`；`dueDate` 为登记的日期字符串（缺失/非法为 `null`）；仅 `blocked=true` 时返回 `blockReason`、`waitingOn`，否则二者为 `null`。
- **可达集合**：`upstream.reachableCount/items` 是沿 `item → depends_on` 方向可到达的全部祖先（不含焦点），`downstream` 沿被依赖方向得到全部后代（不含焦点）；`directCount` 只算直接相邻项。`items` 为完整 `NodeSummary`，不是图对象整包。
- **`longestPath`**：以边数（跳数）最大为准，从焦点出发；多条同长路径按事项编号字典序更小者选定；`hops = items.length - 1`，无下游时 `0`。它是图上的最长依赖链，不代表工期或关键路径法计算结果。
- **`waitingFor`**：直接前置中 `status != done` 的项（状态、阻塞均不改变筛选条件）；已完成前置不算等待。**`waitingBy`**：焦点 `status != done` 时，直接下游中未完成的项；焦点已完成时为空数组。两者都只列直接相邻项，可达下游的数量由 `downstream` / `bottlenecks` 给出。
- **阻塞/等待下钻**：`impact` 自身不写库。登记/解除阻塞后再次 GET 即反映最新 `blocked/blockReason/waitingOn`；历史数据、上下游状态与日期一律以数据库现值为准。

### 18.3 热点与排期判定

- **热点范围**：仅遍历 `downstream` 可达后代（不含焦点、更不含上游或已完成上报的无关项）。每项按以下条件独立识别，可同时命中多类并保持 `blocked → convergence → branching` 顺序：
  - `blocked`：该下游 `blocked=true`。证据带阻塞原因（原因空时为「原因未填写」）及等待对象（有 `waitingOn` 时追加「；等待：…」）。
  - `convergence`：该下游的直接前置中，属于「焦点或焦点可达下游」的数量 `affectedPrereqCount >= 2`，即多条受焦点影响的路径在这里汇合。
  - `branching`：该下游在图中的直接下游数 `directDownstreamCount >= 2`，即推进它之后还有多路下游要等它；`reachableDownstreamCount` 为它自己的可达后代数（不含自身）。
  - 三类都不满足的下游不进入 `bottlenecks`；数组按事项编号稳定遍历。`kinds` 为上述英文枚举，展示中文由前端映射（阻塞 / 依赖汇合 / 多路分支）。
- **日期解析**：仅 `YYYY-MM-DD` 且能由 `LocalDate` 解析的 `due_date` 视为有效日期；空、非法格式或不存在日期按未排期处理。比较只针对有效日期，**同日不冲突**（只有严格早于焦点日期才记提前）。
- **统计口径**：`pending` = 可达后代的未完成项（`status != done`），`pendingDownstreamCount = |pending|`；`datedDownstreamCount` = pending 中具有有效日期的数量（无论是否冲突）；`unscheduled` = 焦点未完成时 pending 中无有效日期的项；`focusOverdue = 焦点未完成 && 焦点有有效日期 && 焦点日期 < asOf`。已完成后代不进入 pending、冲突或未排期列表。
- **状态机（按顺序判定）**：
  1. 焦点已完成 → `done`，清空 `conflicts` 与 `unscheduled`，摘要说明不再阻塞下游；
  2. 否则 pending 为空 → `clear`（若逾期则在摘要中提示，但不再有未完成下游冲突）；
  3. 否则焦点无有效日期 → `undetermined`，摘要说明无法比较 pending 数量项的时间窗口；
  4. 否则（双方日期齐全）：存在 `conflict`（pending 下游日期早于焦点日期，逐项给出 `daysEarly = 焦点日期 − 下游日期` 的天数正数）→ `conflict`，摘要可同时提示仍有 `unscheduled` 数量项无法判断；
  5. 否则存在未排期 pending 下游 → `undetermined`；
  6. 否则全部未完成下游均有日期且不早于焦点 → `ordered`，摘要仍明确「未估算工期与资源产能，交付可行性尚不能确认」。
- **定位**：排期传导是「已登记计划日期与依赖方向的顺序提示」，不是甘特图排程、关键路径法或交付承诺；前端不得把 `ordered` 渲染为「无风险/可按时交付」。

### 18.4 阻塞等待对象 `waitingOn`（FR-07 增量）

- **存储**：`items.waiting_on VARCHAR(200) NULL`（位于 `block_reason` 之后，由 `schema.sql` 定义）；旧库由 `DatabaseInitializer.migrateItemColumns()` 检查 `information_schema.COLUMNS` 后幂等 `ALTER TABLE` 补列，历史数据为 `NULL`。
- **请求**：`POST /api/items/:itemId/block` 的 JSON 体新增可选字符串 `waitingOn`。`reason` 仍必填（1～2000）；`waitingOn` 先做字符串类型检查与 trim，≤200 字符、允许空串（落库为空则存 `NULL`）；超长或非字符串返回 `400 validation_error`，`details[].path = "waitingOn"`，校验在写入之前完成（即使事项已阻塞，也先校验输入）。`POST` 仅 owner/member，viewer `403`；重复阻塞仍 `409`。
- **生命周期**：登记时同时写 `blocked=1, block_reason, waiting_on`；解除 `DELETE /api/items/:itemId/block` 时置 `blocked=0, block_reason=NULL, waiting_on=NULL`（重复解除 `409`）；解除后再次登记可写入新的等待对象。`GET /api/items/:itemId`、列表/看板/图等事项 DTO 增加 `waitingOn`（未阻塞时为 `null`），并进入影响分析的焦点、上下游摘要、等待列表与热点证据。既有阻塞/解除通知文案与去重不变。
- **审计**：沿用 `action=block` / `action=unblock`（目标 `item`），前后快照新增 `waitingOn` 字段；解除记录 before 中保留旧等待对象、after 为 `null`，重新登记记录新的 after 值。
- **实现与回归**：`ItemsService.blockItem/unblockItem/toItemDto`、`ItemsController.blockItem` 校验；`graph` 页前端调用 `getImpact(itemId)`（`web/src/api/items.js`、`endpoints.items.impact`）。`scripts/e2e/impact-checks.mjs` 的 `IM-01` 验证角色/匿名/不存在/跨项目闭包过滤；`IM-02` 下游闭包、最长路径、等待前置/下游与等待对象摘要；`IM-03` 三类热点及其证据、非热点排除；`IM-04` 冲突/无序/缺排期/同日/逾期/已完成/下游均完成；`IM-05` `waitingOn` 落库、裁剪、直接驱动影响分析、解除/重阻塞清空与更新、超长/缺原因/viewer 拒绝、审计前后值。真实浏览器脚本 `.runtime/ui-impact-check.mjs` 验证 GraphView 与阻塞表单交互（第 9.10 节）。

## 19. 项目归档只读屏障与解除归档

本节定义 `projects.status = archived` 时的写保护。归档状态是服务端持久化的项目事实，不依赖前端隐藏按钮；正常读权限、搜索结果和 `project_archived` 错误都不会向无权访问者暴露项目内容。

### 19.1 归档、解除归档与错误

- **归档**：`PATCH /api/projects/:projectId`，仅项目负责人（`owner`）可执行，且请求体只能包含 `status: "archived"` 与可选 `closeout`（见第 20 节）。存在未完成事项或待处理交付物时必须提交完整结项处置清单，校验失败返回 `400 validation_error` 且不改变项目状态、不写归档记录或审计。成功后 `projects.status` 为 `archived`，项目仍在可访问项目列表和只读查询中；`action=archive`、`target=project` 的追加审计带前后快照及结项信息。
- **解除归档**：`PATCH /api/projects/:projectId`，JSON 必须**恰好**为 `{ "status": "active" }`（不能同时携带 `name/goal/dueDate` 等其他字段）。仅项目负责人可执行；成功后 `status=active`，写入 `action=update` 的审计，原项目及所有历史记录不丢失。
- **归档态下其他 PATCH**：包括仅更新标题/日期/负责人等，或解除归档同时夹带修改，统一返回 `409`，错误体 `error.code = "project_archived"`。这防止负责人在一次请求中绕过只读屏障。若请求未通过身份认证、成员/角色或参数校验，则沿用原有 `401/403/400/404` 响应；归档保护不会放宽任何权限。
- **通用错误**：已归档项目的任何受保护写入返回 HTTP `409`、`error.code = "project_archived"`、消息「项目已归档，仅支持只读查阅；请由项目负责人先解除归档再修改」。请求被拒绝时不得发生业务写入、审计新增或通知副作用。
- **状态边界**：重复归档（已 `archived` 再提交 `archived`）与其他非法迁移按上述归档态规则拒绝；非负责人尝试归档或解除归档为 `403`；不存在的项目保持 `404`。`status` 仍为既有合法值集合，不新增项目状态类型。

### 19.2 服务端执行范围

- **项目与成员（`ProjectsService`）**：更新项目（除合规解除归档）、添加成员、修改成员角色、负责人转让、移除成员均先做归档检查。`ProjectsController` 与 `ProjectsService` 使用同一 `ProjectAccessService` 判定。
- **事项（`ItemsService`）**：事项创建、编辑、删除、状态流转/验收/退回、验收条件勾选、交付成果、依赖增删、阻塞/解除阻塞及所有写入辅助路径均通过服务层 `assertProjectWritable`/写角色检查冻结。只读查询（项目/事项列表、详情、影响分析、图、时间线、搜索、审计与通知读取）不冻结。
- **AI 协作与提取**：`AgentsController` 的 AI 成员创建、编辑、删除、委派与委派动作（接受/完成/退回）在归档时拒绝；`AiController` 的 AI 配置写入及提取入口由 `requireWritableProjectAccess` 冻结；`AiExtractionService` 手动提取与后台自动调度都不得到达模型调用点。`AiExtractionService` 的自动扫描对归档项目 `continue`：不调用模型、不扣额度、不写提案或通知（负责人手动提取则返回 `409 project_archived`）。
- **变更、贡献与讨论**：`ChangesController` 发起变更与审批；`ContributionsController` 提交贡献、补充/更正、事实草稿生成、确认、提出/处理异议与所有修改；`DiscussionsController` 发起讨论、消息发送、讨论转化事项均要求可写项目。
- **资料与画布**：资料写入/引用与画布节点增删改继续由既有写权限与归档保护拒绝（回归用例验证）；资料库与画布读取保留。
- **解除归档后的恢复**：不存在一次性令牌或解冻缓存。每次请求依据数据库最新 `projects.status` 判定；解除归档成功后原角色权限内的写操作立即恢复。自动提取调度在下一次扫描时重新可见该项目。

### 19.3 不冻结的账户级能力与只读能力

- 通知已读/退回未读/全部已读、通知订阅设置属于当前登录用户的个人账户行为，不是项目业务记录写入，归档期间仍可用；它们不改变项目、事项、验收或交付状态。
- 账户级钱包查询/演示订阅开通不因项目归档被冻结；它不属于项目数据写入。
- 既有项目/事项/资料的只读查询、各视图/搜索、审计日志查询、项目 JSON/CSV 导出、完整备份导出与恢复能力继续遵守各自原有权限模型；归档项目作为只读项目仍按角色可读、可导出。
- AI 协作成员等非项目成员主体不能绕过归档冻结；写路径统一检查项目状态。

### 19.4 实现落点与自动化

- **后端**：`ProjectAccessService.isArchived(Map)`、`assertWritable(Map)`（抛 409 `project_archived`）、`assertProjectWritable(Map|String)`、`requireWritableProjectAccess(ref, userId|AuthUser, String... roles)`；`ProjectsService.updateProject` 的归档状态迁移与审计；`ItemsService`/`ItemsController` 的写入口守卫；`AgentsController`、`AiController`、`AiExtractionService`、`ChangesController`、`ContributionsController`、`DiscussionsController`、`ProjectsController` 的归档冻结接入。
- **前端**：`web/src/components/ArchivedNotice.vue` 只读状态条（`status === 'archived'` 或 `project.status === 'archived'`）；审计页归档管理、二次确认与 toast；各业务视图的 `canWrite/canEdit/canManage` 同时考虑归档，写入口隐藏或禁用，只读内容继续渲染。
- **自动化入口**：`scripts/verify-e2e.mjs` 接入 `scripts/e2e/archive-checks.mjs` 与 `scripts/e2e/archive-closeout-checks.mjs`。`AR-01` 覆盖真实夹具、负责人带结项清单归档/解除归档权限、无夹带修改或重复操作；`AR-02` 覆盖项目/成员/事项/验收/交付/依赖/阻塞冻结且多角色可读、历史数据与审计/通知不变；`AR-03` 覆盖变更/贡献/讨论/资料引用/画布/AI/委派冻结、账户级钱包与订阅仍可用、被拒写不产生通知/审计；`AR-04` 覆盖仅负责人可合规解除归档、审计、恢复写入。`AC-01`～`AC-04` 与独立真实浏览器回归见第 20 节。
- **边界**：解除归档保留归档记录并恢复协作；再次归档追加新记录。结项处置仅保存说明与交接对象，不会自动创建后续事项、派工或变更原事项/交付物状态；归档结项记录不进入项目 JSON/CSV 导出与完整备份的数据副本（备份恢复的是项目业务数据快照）。

## 20. 归档前结项处置清单（FR-12，`ProjectsService`）

### 20.1 阻断项与只读预检

- **阻断项（blockers）**：① 项目内所有 `status <> 'done'` 的事项（含草稿、待办、进行中、待验收，不限事项类型；已阻塞事项仍按其未完成状态计一次，不重复计数）；按 `position, code, id` 稳定排序。② 项目内 `status IN ('submitted','rejected')` 的交付物（待验收、已驳回待重新提交）；按所属事项编号、交付物创建时间、id 排序。已完成事项、草稿/已通过交付物不阻断归档。
- **条目字段**：统一为 `kind`（`item`｜`deliverable`）、`id`、`code`（事项编号或所属事项编号）、`title`（事项或交付物名称）、`status`、`statusLabel`（中文状态；交付物为「待验收」或「已驳回，待重新提交」）、`type`、`ownerId`、`ownerName`、`stageName`、`blocked`、`dueDate`、`itemId`、`itemCode`、`itemTitle`、`version`；事项条目含负责人、阶段、阻塞标记与计划日期，交付物条目另含版本。
- **后续跟进人范围**：`followUpMembers` 取当前项目 `project_members` 中角色为 `owner`/`member` 的用户，包含项目内 AI 协作成员；`viewer`、非成员及不存在账号不可作为跟进人。字段 `id,name,username,type,role`，负责人在前、其余按姓名排序。
- **预检端点**：`GET /api/projects/:projectId/archive-check`，需登录且仅该项目 `owner` 可读；其他角色返回 `403`，参数/权限校验失败的响应不泄露预检内容。只读：不创建归档记录，不改变任何项目数据、审计或通知；已归档项目的负责人仍可读取最近归档记录。
- **预检响应**：`{ projectId, status, archived, canArchive, requiresDisposition, blockerCount, unfinishedItemCount, pendingDeliverableCount, blockers[], followUpMembers[], latestRecord, generatedAt }`。`archived = (status === 'archived')`，`canArchive = !archived`，`requiresDisposition = blockers.length > 0`。`latestRecord` 为该项目最近一次归档记录或 `null`。
- **归档记录 DTO**：`{ id, projectId, archivedBy: { id, name }, archivedAt, note, blockerCount, carryOverCount, waivedCount, resolutions[] }`。`note` 为去除首尾空白的整体说明或 `null`；每条处置项为 `{ kind, blockerId, code, title, status, disposition, note, followUpOwner }`，其中 `followUpOwner` 为 `{ id, name }` 或 `null`，`status` 是归档时冻结的原事项/交付物状态。`blockerCount` 恒等于该记录的处置项数，统计与明细来自同次归档快照；`latestRecord` 仅返回最近一条，历史归档记录各自保留在数据库。

### 20.2 `PATCH /api/projects/:projectId` 归档请求

- **请求形状**：项目进行中且请求 `status` 为 `"archived"` 时，只接受键 `status` 与可选 `closeout`；同时提交 `name/goal/description/color/dueDate/currentStage/ownerId` 等其他字段返回 `400 validation_error`，不能借归档顺带修改项目。`closeout` 只允许出现在该归档迁移中；普通更新、进行中非归档请求或 `status: "active"` 携带 `closeout` 返回 `400 validation_error`。项目已归档时不接受再次归档或任何带 `closeout` 的请求，统一 `409 project_archived`；仅裸 `{"status":"active"}` 可解除归档。
- **`closeout` 结构**：可选对象 `{ note?, resolutions? }`，未知键报 `closeout.<key>`；类型不符（非对象、`note` 非字符串、`resolutions` 非数组、条目非对象）按 `validation_error` 报告。`note` 为可选字符串，去除首尾空白后 ≤ 1000 字符，全空白视为未填写（存 `null`），非字符串或超长报 `closeout.note`。
- **逐项处置 `resolutions[]`**：仅允许键 `kind,id,disposition,note,followUpOwnerId`，其他键报未知字段。`kind` 仅 `item`/`deliverable`，`id` 必须是当前项目阻断项标识；同一 `kind+id` 只能出现一次。`disposition` 仅 `carry_over`（后续跟进）或 `waived`（不再推进）。`note` 必填字符串，去除首尾空白后必须非空且 ≤ 500 字符（空报必填/不能为空，超长报 `closeout.resolutions[i].note`）。`followUpOwnerId` 可选字符串：`carry_over` 必须提供且必须属于当前 `followUpMembers`（否则报 `closeout.resolutions[i].followUpOwnerId`）；`waived` 不得提供（空串或 `null` 视为未提供，非空报该路径）。
- **数量与完整性**：存在阻断项时，`resolutions` 必填且须恰好覆盖全部阻断项——漏项报 `closeout.resolutions` 并指出缺少的编号/标题，未知或重复项报对应条目 `id` 或根路径错误。无阻断项时无须提交 `closeout`（可省略、为 `null` 或 `{ note? }`，无 `resolutions`/空数组）；若提交非空 `resolutions` 报 `closeout.resolutions`。一次请求收集全部字段/结构/语义问题，返回 `400`、`error.code = "validation_error"`、`details[] = { path, message }`，路径使用 `closeout.note`、`closeout.resolutions[i].<字段>` 或 `closeout.resolutions`；校验在任一写入之前完成，失败不会插入记录、改变项目状态或产生审计/通知。
- **成功写入（单事务）**：① 在 `project_archive_records` 插入本次记录（ID `arc_*`，归档人取当前认证负责人，归档时间 `archivedAt`，`closeout_note`）；② 在 `project_archive_resolutions` 按提交清单落库每条处置（ID `ars_*`，保存阻断项 `kind/id/code/title/status` 快照、`disposition`、说明、后续跟进人 ID 与姓名）；③ 将 `projects.status` 更新为 `archived`、`updated_at` 为同一时间；④ 追加审计 `action=archive`、`target=project`。HTTP 响应为更新后的项目详情（与负责人读取的项目详情同形，`status = "archived"`），归档记录通过预检端点 `latestRecord` 读取。
- **不改写业务事实**：`carry_over` 不会创建新事项、委派、分配负责人或发送通知；`waived` 不会将事项/交付物改为完成或关闭。处置只保存交接意图，阻断项原状态、标题、负责人、交付物版本、验收与阻塞标记全部保持不变；归档后的只读冻结按第 19 节执行。
- **归档审计载荷**：审计保留项目归档前后状态（`before/after`），并额外记录 `archiveRecordId`、`closeoutNote`、`blockerCount`、`carryOverCount`、`waivedCount` 与逐项 `resolutions`（`kind, blockerId, code, title, disposition, note, followUpOwnerId, followUpOwnerName`）。无阻断项时动作同为 `archive`，说明为无需结项处置；有阻断项时说明为已逐项结项处置。审计仍由数据库约束保证只追加。
- **解除归档与再归档**：解除归档仅负责人且裸 `{"status":"active"}`，沿用第 19 节冻结解除和 `update` 审计，不删除任何归档记录。再次归档生成新的 `arc_*` 与新处置快照，旧记录和旧审计原样保留；`latestRecord` 按归档时间取最新。没有修改或删除归档记录的 HTTP 端点。

### 20.3 持久化模型

- `project_archive_records`：`id VARCHAR(64) PK`、`project_id`（FK → `projects.id` ON DELETE CASCADE）、`archived_by`、`archived_by_name`、`archived_at VARCHAR(32)`、`closeout_note VARCHAR(1000) NULL`、`created_at`，索引 `(project_id, archived_at)`。每次归档一条，不做覆盖更新。
- `project_archive_resolutions`：`id VARCHAR(64) PK`、`archive_id`（FK → `project_archive_records.id` ON DELETE CASCADE）、`project_id`（FK → `projects.id` ON DELETE CASCADE）、`blocker_kind`（CHECK `item`/`deliverable`）、`blocker_id`、`blocker_code`、`blocker_title`、`blocker_status`、`disposition`（CHECK `carry_over`/`waived`）、`note VARCHAR(500) NOT NULL`、`follow_up_owner_id NULL`、`follow_up_owner_name NULL`、`created_at`；唯一键 `(archive_id, blocker_kind, blocker_id)` 阻止同次归档重复处置，索引 `project_id`。
- 两张表定义在 `server/src/main/resources/db/schema.sql`，使用 `CREATE TABLE IF NOT EXISTS` 随应用启动初始化；旧数据库重启时补建，不需要修改既有事项或交付物表结构。项目删除时归档记录级联删除；日常解除归档、再次归档不会删除历史记录。

### 20.4 前端与自动化验证

- **审计与归档页**：`web/src/views/AuditView.vue` 打开归档弹层时读取 `GET /api/projects/:projectId/archive-check`，展示阻断项数、已处置进度、每条事项/交付物的状态、负责人/阶段/所属事项/当前被阻塞标签。每项可填「处置方式」「后续跟进人」（仅选择 `carry_over` 时显示）与必填处置说明（500 字），整体结项说明可选（1000 字）；全部阻断项有效处置前确认按钮禁用，校验错误/预检失败可重试；解除归档保持原确认弹层。零阻断项时有明确说明并可直接归档。
- **处置记录查看器**：已归档项目卡片为负责人增加「结项处置记录」按钮，读取 `latestRecord` 并展示归档人、归档时间、阻断项数/后续跟进数/不再推进数、整体说明以及逐项处置徽标、归档时状态、跟进人与说明，支持加载/空记录/错误重试。`web/src/api/projects.js` 增加预检读取函数，`endpoints.js` 增加对应端点。
- **后端契约回归**：`scripts/e2e/archive-closeout-checks.mjs` 的 `AC-01`～`AC-04` 已接入 `scripts/verify-e2e.mjs`，覆盖预检与角色/跟进人范围、全部校验错误零落库零审计、混合合法处置含 AI 跟进人及审计/只读、解除后记录保留与再归档追加新记录；全量 e2e 最新 119/119 通过。
- **真实浏览器回归**：`scripts/e2e/ui-closeout-checks.mjs` 在隔离临时账号/项目上以无头 Chrome 完成逐项处置（含空说明/仅选处置/仅选跟进人的禁用状态、`waived` 隐藏跟进人、进度推进、整体说明）、确认归档、提示与只读记录弹层，49 项断言全过并断言无控制台异常；既有 `scripts/e2e/ui-archive-checks.mjs` 更新为包含交付物阻断项与结项处置（62 项断言全过）。两者为独立专项脚本，不并入 `verify-e2e` 自动计数。
- **范围**：本轮实现归档前逐项处置与记录留痕；没有自动转派/新建后续事项、催办通知、处置审批或归档记录导出接口。结项处置不替代事项验收流程，负责人仍应先用正常协作流程完成可完成的工作，再对剩余项说明交接或放弃决定。

## 21. 事项取消、重开与只读生命周期（FR-08，`ItemsService`）

事项取消和重开是受权限与状态机约束的独立业务动作，不是删除或通用 `PATCH`。取消后事项成为只读历史；重开使已完成事项回到待开始并保留可再执行的流程与验收资产。所有判断在服务端事务内执行，前端隐藏按钮仅为体验优化。

### 21.1 端点与权限

- **取消** `POST /api/items/{itemId}/cancel` → `200 ItemDto & { downstreamAction, dependenciesDetached, affectedDownstream[] }`。
  - 请求体必须为 JSON 对象：`{ "reason": string, "downstreamAction"?: "detach" | "retain" }`。`reason` 去除首尾空白后必填、长度 `1..500`；`downstreamAction` 省略等价于 `detach`，其它任何值均非法。
  - 仅项目写角色 `owner`/`member` 可调用；匿名 `401 unauthorized`，非成员或只读 `viewer` `403 forbidden`，不存在的 `itemId` 同受访问校验保护，不泄露对象内容。已归档项目的写保护先于业务执行，返回 `409 project_archived` 且不改事项、不写审计或通知。
  - 仅 `todo` / `doing` 可取消，`draft`/`review`/`done`/`cancelled` 均返回 `409 invalid_transition`（消息「仅待开始或进行中的事项可以取消，当前状态：…」）。参数校验（`400 validation_error`）先于状态判断，失败不产生任何持久化副作用。
  - `downstreamAction=detach`（默认）：在同一事务内 `DELETE FROM item_dependencies WHERE depends_on_item_id = :itemId`，删除所有直接下游指向当前事项的边，`dependenciesDetached` 为实际删除行数；下游其它依赖不变，不强制改写下游状态，其 `dependenciesMet/unmetDependencies` 随关系重算。
  - `downstreamAction=retain`：不删除任何依赖边，`dependenciesDetached=0`。下游仍以已取消事项为直接前置，`dependenciesMet=false`、`unmetDependencies` 包含该已取消前置（`id/code/title/status=cancelled/type`），下游需要先移除该历史依赖才能开始；之后仍可从下游侧删除该依赖边。
  - `affectedDownstream` 在删除边之前读取，是该事项取消前的全部直接下游引用（按编号/ID 稳定排序），每项 `{ id, code, title, status, ownerId }`；没有下游为空数组。该数组是响应元数据，不回写下游。
- **重开** `POST /api/items/{itemId}/reopen` → `200 ItemDto & { affectedDownstream[] }`。
  - 请求体 `{ "reason": string }`，去除首尾空白后必填、长度 `1..500`；权限与归档保护同取消。
  - 仅 `done` 可重开，其它状态返回 `409 invalid_transition`（消息「仅已完成的事项可以重开，当前状态：…」）；重开成功为 `done → todo`。
  - 响应里的 `dependenciesMet` / `unmetDependencies` 来自重开后的实时依赖计算，`affectedDownstream` 为直接下游引用（`status` 是其当前状态），不会自动改变下游状态。重开上游后，依赖它的下游可能仍是 `done`/`doing`/`todo`，但其依赖评估立即反映未满足前置；下游再次开始仍受既有前置必须完成约束（`409 dependencies_unmet`）。
- **依赖写入保护**：创建事项时的 `dependsOn` 与 `POST /api/items/{itemId}/dependencies` 均拒绝将 `status=cancelled` 的事项作为新前置，返回 `409 invalid_transition`「已取消的事项不能作为新的前置依赖」；这不是把取消视为完成或删除。已存在的依赖（包括 `retain` 保留的边）可从下游侧用 `DELETE /api/items/{itemId}/dependencies/{dependsOnItemId}` 移除。

### 21.2 参数校验

- 校验问题统一收集为 `400 validation_error`，`error.details[] = { path, message }`；涉及字段 `reason` / `downstreamAction`，`reason` 去空白后写入。
- `reason` 缺省、`null`、非字符串、纯空白、空串、超过 500 字均为 `reason` 错误（空/空白提示「必须填写取消原因」或「必须填写重开原因」）；`downstreamAction=null`/非字符串/未知值均为 `downstreamAction` 错误（提示含「detach」「retain」）。请求体缺省或非对象按空对象处理，因而缺 `reason` 返回 400。

### 21.3 状态、持久化与历史

- **取消成功**：`items.status='cancelled'`、`cancel_reason=<规范化原因>`、`cancelled_at=<UTC ISO>`、`cancelled_by=<实际调用者 id>`、`reopened_at=NULL`；同时清空阻塞快照 `blocked=0`、`block_reason=NULL`、`waiting_on=NULL`。不删除事项、验收条目、交付物、依赖（除 `detach` 删下游指向它的边）、讨论、贡献或通知。`cancelReason`、`cancelledAt`、`cancelledBy`（公开用户引用）以及 `reopenedAt` 通过事项 DTO 返回。
- **取消后只读**：`cancelled` 为终态，不是可再次流转的进行中状态；`PATCH /api/items/{id}` 修改内容或状态、验收勾选、追加/调整交付物、登记/解除阻塞、增加依赖等其它写入口均被拒绝为 `409 invalid_transition`（权限不足仍按原规则 401/403；归档项目为 `409 project_archived`）。既有验收、交付物和审计通知历史仍可读取/导出；列表状态筛选 `status=cancelled`、搜索、详情、导出均识别此状态，不把它当作 `done` 或删除项。归档预检中已取消事项与已完成事项一样不算未完成事项阻断项；但若其名下仍有待验收/被驳回交付物，该交付物仍按自己的状态独立列为归档阻断项。
- **重开成功**：`status='todo'`、`reopened_at=<UTC ISO>`，并清空 `cancel_reason/cancelled_at/cancelled_by`、`blocked/block_reason/waiting_on`。不修改验收条目或交付物（保留最近验收状态供返工继续使用）。如果该事项重开后再次完成，`reopened_at` 保留为最近一次重开时间直到下次取消/重开更新；完整每次重开/取消记录由审计保存。
- **迁移**：`items` 表增加可空列 `cancel_reason TEXT`、`cancelled_at VARCHAR(32)`、`cancelled_by VARCHAR(64)`、`reopened_at VARCHAR(32)`，`status` CHECK 包含 `cancelled`；`schema.sql` 为新库直接建列，`DatabaseInitializer` 对旧库检查 `information_schema.COLUMNS` 幂等补列，不重写既有行。正常/旧事项不会被自动取消或重开。

### 21.4 审计、通知与导出

- **审计**：取消成功追加 `action="cancel"`、`targetType="item"`、`targetId=<itemId>`；重开成功追加 `action="reopen"`。`detail.before/after` 为事项状态快照（含 `status/blocked/blockReason/waitingOn/...`），`detail.message` 分别包含 `doing → cancelled` / `todo → cancelled`（或对应原状态）与 `done → todo` 及原因；`detail.extra` 包含 `reason`；取消含 `downstreamAction`、`dependenciesDetached`、`affectedDownstream`，重开含当时的 `dependenciesMet`、`unmetDependencies`、`affectedDownstream`。校验失败、权限拒绝、状态非法、归档冻结均不写审计；每次成功动作独立追加，重开不删除此前审批/验收/取消记录。
- **变更通知**：成功取消或重开后 `NotificationsService.notifyItemLifecycle` 以 `kind="change"` 分发给事项当前 `owner`、`reviewer` 以及 `affectedDownstream[].ownerId` 的并集（稳定去重、排除操作者本人；接收人须是项目成员且未关闭该类订阅，项目归属为所属项目）。标题「事项已取消：<code>」/「事项已重开：<code>」；取消详情说明操作者、原因、受影响下游数量及已按处置方案处理（如有），重开详情说明操作者、原因、回到待开始需重新满足前置及受影响下游数量（如有）。链接 `/items/<itemId>`（前端兼容路由进入事项详情），通知随成功业务事务写入，去重沿用默认 60 秒窗；通知不改变事项状态，接收人退订 `change` 只抑制新通知不阻止取消/重开，操作者或无权接收人不会收到。历史取消/重开通知在后续状态变化后保留。
- **阻塞通知（FR-11 增量）**：登记阻塞 `POST /api/items/{id}/block` 与解除 `DELETE /api/items/{id}/block` 在成功写入后通知当前事项负责人（操作人即负责人时排除），`kind="blocked"`，标题「事项被阻塞：<code>」/「阻塞已解除：<code>」，链接 `/items/<itemId>`；详情带原因/`waitingOn`（解除不含原因）。`blocked` 是第六种通知类型，受项目订阅开关控制。重复同态/校验失败不额外通知；退订仅抑制之后的新通知，登记/解除业务仍成功，恢复后仅送达后续新事件。详见第 16 节。
- **列表、搜索与导出兼容**：`GET /api/items?status=cancelled` 精确返回已取消状态，可与其他既有筛选合用；`GET /api/search` 的 `matters` 返回匹配已取消事项及最新状态（重开后再次完成返回 `done`）；FR-12 JSON 导出事项行保留 `cancel_reason/cancelled_at/cancelled_by/reopened_at` 与依赖集合的当前真实边，审计集合包含 `cancel/reopen` 历史；CSV 行状态列为 `cancelled`、是否阻塞为「否」或最新重开后的相应状态；导出字段与备份/恢复仍遵守第 13 节的校验、映射与权限。

### 21.5 实现落点与自动化

- 后端：`ItemsService.cancelItem/reopenItem/directDownstream/notifyItemLifecycle`、`ItemsController` 的 `/items/{itemId}/cancel` 与 `/items/{itemId}/reopen` 及参数校验、`NotificationsService.notifyItemLifecycle/notifyItemBlocked`、`schema.sql` 与 `DatabaseInitializer` 列迁移、依赖新增/创建中的已取消上游保护。
- 前端：`web/src/api/items.js` 的 `cancelItem/reopenItem`、`ItemDetailView.vue` 取消/重开弹层与只读/等待横幅、`StatusPill.vue` 已取消样式、`BoardView.vue` 只读已取消列，以及列表/时间轴/关系图/画布/工作台的状态与入口适配。
- 契约回归：`scripts/e2e/lifecycle-checks.mjs` 的 `LC-01`～`LC-06`（`FR-08 取消与重开`）已接入 `scripts/verify-e2e.mjs` 与 `pnpm run e2e`。覆盖：取消阻塞中 doing 的清理/审计/通知/detach、retain 的未满足前置与新依赖拒绝、401/403/400/409 与归档保护、todo 取消与 `blocked` 通知/订阅退订恢复、done 重开重算依赖并再次执行、搜索/JSON/CSV/导出审计；全量 `verify-e2e` 最新 189/189 通过。
- 真实浏览器：`scripts/e2e/ui-lifecycle-checks.mjs` 独立运行于本地 dev 栈（`HESIO_API` / `HESIO_WEB` 可覆盖），注册隔离临时用户/项目并验证 28 项断言（owner 真实表单登录、空原因拦截、detach 默认/retain、取消后只读与验收不可点、下游等待警示、重开空值拦截/回待开始/重算提示、viewer 无写按钮与运行时零异常），截图输出 `.runtime/shots/lifecycle-*.png`。该 UI 专项不计入 `verify-e2e` 自动计数。

## 22. 计划变更基线、版本快照与依赖校验（FR-09，`ChangesService`）

计划变更仍是「先申请、审批通过后才生效」：申请冻结提出时的 `before` 快照和拟生效的 `after`；批准时若申请所依据的计划已变化则拒绝静默覆盖，由申请人或项目 owner 通过 rebase 在当前计划上重新核对同一组调整意图。每次批准统一写入事项、依赖和不可变计划版本；退回、驳回不改变当前计划，也不递增版本。

### 22.1 端点与权限

- **发起申请（增量字段）** `POST /api/changes`，仍为项目写角色可用、201 返回 `ChangeRequestDto`。请求体原有 `projectId`（或兼容 `project`）、`title`、`reason`、`items[]`、`reviewers[]` 约束不变；`items[]` 每项现除 `status/stageId/ownerId/dueDate/startDay/endDay` 外接受 `dependsOnItemIds`。创建时在锁内把 `baseline_version` 记为当前计划版本（首次为 0），并将 `before.items` 冻结为申请涉及事项的原快照、`after.items[].changes` 仅保存所申请字段。历史申请该列为 `NULL`，接口兼容读取。
  - `dependsOnItemIds` 是可选的字符串数组（最多 100 项，元素为非空字符串、服务去重），语义是该事项**完整的期望前置集合**而非仅追加；省略字段表示不改该事项的依赖，空数组表示移除全部直接前置。仅在选择调整依赖时需传完整目标集合。
  - 负责人必须是项目成员（可被指派角色），`stageId` 若提供且非空必须属于本项目；依赖必须属于同一项目且不能自依赖（`400 badRequest`）。若目标集合新增了当前已取消的前置（旧依赖集合已有该边则允许保留），返回 `409 invalid_transition`「已取消的事项不能作为新的前置依赖」。将多事项 patch 合并到当前完整依赖图后若出现有向环，返回 `409 dependency_cycle`「计划中的依赖关系形成环，无法提交」且不落库。校验在提交时和批准前各执行一次。
  - 创建成功返回请求 DTO 并有 `audit` 发起记录；`baselineVersion` 随 DTO 暴露。`before/after` 的 `items[]` 每条含 `itemId/code/title/changes` 或 `after` 合并快照；文本摘要仍为原值/拟改值/影响说明。无效字段按既有 `400 validation_error` 与 `error.details[].path` 返回，参数失败不会插入申请或审计。
- **读取申请** `GET /api/changes` / `GET /api/changes/{changeId}`：项目可读角色（`owner`/`member`/`viewer`）可见；返回新增字段 `baselineVersion`、`appliedVersion`、`currentVersion`、`baselineReview`。
- **重新核对（rebase）** `POST /api/changes/{changeId}/rebase`，请求体可为空对象，成功 200 返回最新 `ChangeRequestDto`。仅项目写角色中**该申请的申请人或项目 owner** 可调用；其他写成员 `403 forbidden`「只有申请人或项目 owner 可以重新核对变更」；已非 `pending` 的申请 `409`「只有待审批的变更可以重新核对基线」。归档项目由统一归档保护返回 `409 project_archived` 且不写数据。服务在项目计划锁内重新读取当前完整计划，仅保留原 `after.items[].changes` 中的所申请字段与目标（不吸收审批期间别人对同一事项的改动作为本申请目标），按当前快照重算 `before/after`、影响与差异。任一目标事项已不存在返回 `409 plan_baseline_changed`「变更涉及的事项已不存在，请重新发起变更」。成功不生成新申请、不清空审批人、不生成版本；新增一条 `action="update"`、`targetType="change_request"`、`targetId=<申请ID>` 的审计，详述原因/基线从旧到新、涉及事项数。
- **批准/退回/驳回（基线增量）** `POST /api/changes/{changeId}/approve|revise|reject` 权限、状态机和既有字段不变。批准前新增：若 `baseline_version != NULL` 且 `baselineReview.differences` 非空，返回 `409 plan_baseline_changed`「计划基线已变化，请先重新核对变更差异」，`error.details` 为 `{ message, baselineVersion, currentVersion, differences }`；不产生事项更新、通知、审计或新版本。无基线历史申请（`NULL`）不阻断。批准时再次校验完整目标依赖图，失败仍按 `400 badRequest` / `409` 原样回滚。
- **计划版本列表** `GET /api/projects/{projectId}/plan-versions`，登录且为项目可读角色即可（非成员/未知项目 `403`，未登录 `401`）；返回 `{ currentVersion, total, versions[] }`，`versions` 按 `version DESC`。无版本时 `currentVersion=0, total=0, versions=[]`。每个版本项含 `id/projectId/version/changeRequestId/changeCode/changeTitle/summary/snapshot/createdBy:{ id,name,shortName? }/createdAt`；`changeRequestId` 可因原申请被删而 `NULL`（`ON DELETE SET NULL`）。

### 22.2 计划版本数据与快照结构

- **迁移（幂等）**：`change_requests` 增加可空 `baseline_version INT`、`applied_version INT`（旧行保持 `NULL`，不补写/不判定为陈旧）；`schema.sql` 与 `DatabaseInitializer` 对旧库检查 `information_schema.COLUMNS` 后补列。新表 `plan_versions`：

```sql
CREATE TABLE IF NOT EXISTS plan_versions (
  id                VARCHAR(64) PRIMARY KEY,
  project_id        VARCHAR(64) NOT NULL,
  version           INT NOT NULL,
  change_request_id VARCHAR(64) NULL,
  snapshot_json     LONGTEXT NOT NULL,
  summary_json      TEXT NULL,
  created_by        VARCHAR(64) NULL,
  created_at        VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_plan_versions_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_plan_versions_change FOREIGN KEY (change_request_id) REFERENCES change_requests(id) ON DELETE SET NULL,
  CONSTRAINT fk_plan_versions_user FOREIGN KEY (created_by) REFERENCES users(id),
  UNIQUE KEY uq_plan_versions_project_version (project_id, version),
  INDEX idx_plan_versions_project (project_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

- **`snapshot`**：写入时读取项目全部事项（按 `code ASC, id ASC`）的正式计划字段，记录 `{ id, code, title, type, status, stageId, ownerId, reviewerId, dueDate, startDay, endDay, dependsOn[] }`；`dependsOn` 为依赖 ID 升序。该 JSON 是冻结副本，后续事项编辑、依赖增删、事项删除都不修改它，也不依赖快照回滚事项；它是可回看的计划版本历史，尚无「回滚到某版本」端点。
- **`summary`**：`{ changeRequestId, code, title, appliedItems[], addedDependencies[], removedDependencies[], itemCount }`。`appliedItems` 为本次申请成功应用的事项 ID 列表；增/减依赖项各为 `{ itemId, dependsOnItemId }`；`itemCount` 为批准当下项目事项总数。版本号是项目序号 `COALESCE(MAX(version),0)+1`（首次批准为 `v1`）；计划锁在批准与 rebase 事务内串行化快照，不会跳号或生成重复版本。退回/驳回/仅 rebase 不写 `plan_versions`，`currentVersion` 只由批准推进。
- **批准副作用与留痕**：批准在同一事务写入事项字段（负责人变更保留现有通知；状态变更遵守事项服务约束）、时间线 `UPDATE items.starty_day/end_day` 并记录审计、按目标集合替换依赖边（对每条新增/移除写 `action="update", targetType="item_dependency", targetId="<itemId>-><depId>"` 的审计），更新申请为 `approved`、`applied_version=新版本`、`decided_by/decided_at`，再插入 `plan_versions` 并记录批准审计（含应用事项数与生成版本）。批准向受影响事项负责人发送 `kind="change"` 通知（沿用去重/订阅规则），既有退回/驳回通知申请人规则不变。`plan_versions` 不保存尚未批准的变更。

### 22.3 `baselineReview` 与差异定义

- **字段**：`baselineVersion` 为申请冻结时版本（`null` 表示升级前历史申请）；`appliedVersion` 仅在已批准记录生成版本；`currentVersion` 是当前项目最大版本（无版本为 0）。`baselineReview = { legacy, pending, stale, baselineVersion, currentVersion, differences[] }`。
  - `legacy` 当且仅当 `baselineVersion=null`（历史申请不参与基线阻断，只展示「历史申请 · 未记录基线」）；`pending` 当且仅当申请状态为 `pending`；`stale = pending && differences.length > 0`。
  - 对非待审批申请，`differences` 固定为空数组（已批准/退回/驳回申请不再展示实时陈旧差异），`stale=false`。
- **差异计算**：以申请冻结的 `before.items` 为基准与当前项目实时比较，先按 PLAN_FIELDS（`status, stageId, ownerId, reviewerId, dueDate, startDay, endDay, dependsOn`）逐项比较，再叠加版本差项。每个差异对象为 `{ itemId, code, title, field, before, current }`，`before` 为申请基线值、`current` 为当前实时值；旧快照若不含 `dependsOn` 字段则不比较依赖。依赖数组按 ID 排序后比较，日期/下标空值保持原样；不因对象键顺序产生伪差异。
  - 若基线版本小于当前版本，首先加入一条版本差异：`{ itemId: null, code: null, title: "计划版本", field: "planVersion", before: baselineVersion, current: currentVersion }`。
  - 若基准快照中的事项现已删除：`{ itemId, code, title, field: "item", before: "existed", current: null }`。若事项仍在但任一字段不同：`field` 为对应字段名。比较范围是申请冻结 `before.items` 中的事项及 PLAN_FIELDS；直接编辑不会推进 `plan_versions` 版本号，因此对冻结事项的字段变化即使版本号相同也会被识别为 `stale`。申请后新建且不在冻结 `before.items` 中的事项不列入差异；本申请只按自己的 `changes` 写入目标字段，不会覆盖新建事项或未申请的字段。`title/type` 属于版本快照的展示字段，不是本申请的变更字段，不参与陈旧差异比较。
- **错误 details 示例**：`409 plan_baseline_changed` 的 `error.details` 直接包含 `baselineVersion`、`currentVersion` 与 `differences`：

```json
{
  "code": "plan_baseline_changed",
  "message": "计划基线已变化，请先重新核对变更差异",
  "details": {
    "message": "计划基线已变化，请先重新核对变更差异",
    "baselineVersion": 1,
    "currentVersion": 2,
    "differences": [
      { "itemId": null, "code": null, "title": "计划版本", "field": "planVersion", "before": 1, "current": 2 },
      { "itemId": "itm_x", "code": "PRJ-0001", "title": "原事项标题", "field": "dueDate", "before": "2026-12-20", "current": "2026-12-24" }
    ]
  }
}
```

- **重新核对后的 `before`** 为最新现状，`after` 仍按原 `changes` 目标字段合并；`baselineVersion=currentVersion`、`baselineReview.stale=false`。若审批人随后直接再改被覆盖字段，下一次 `GET`/批准会重新报告差异；`approved` 后 `baselineReview.stale=false` 且差异清空。

### 22.4 前端接入与验证

- **API 客户端**：`web/src/api/changes.js` 增加 `rebaseChange(changeId)`（POST rebase、空对象体）与 `listPlanVersions(projectId)`；既有 `getChange/listChanges` DTO 自动带新字段。
- **页面**：`web/src/views/ChangeRequestView.vue` 详情顶部 `.pv-bar` 展示 `当前计划 vN`、待审批的 `申请基线 vX` 或 `历史申请 · 未记录基线`、已批准 `已应用为 vN`、一致/陈旧提示；`baselineReview.stale` 时 `.baseline-alert[role=alert]` 列出 `.baseline-diffs/.baseline-diff-item`，`canRebase` 为申请人或 owner 时出现 `.btn-rebase`，按钮文案为「按当前计划重新核对」，其余写角色看到 `.baseline-hint`（提示等待申请人或 owner 核对）。rebase 调用成功后以返回 DTO 刷新并把基线条带置为一致；失败内联错误保留详情。版本历史位于详情下部 `<section class="block version-history">` 的 `.pv-history/.pv-entry` 列表（仅已有版本时显示），展示每个版本的 v 号、来源申请编号/标题、创建人与时间、`pv-summary` 摘要；展开 `.pv-details` 可查看 `snapshot` 每个事项的编号/标题/状态/负责人及依赖（`dependsOn` 为空显示无前置）。申请表单对每个目标事项提供依赖选择器 `.dep-builder-row/.dep-builder-item`：勾选事项后先加载其现有前置并显示 `.dep-builder-status`，失败显示 `.dep-builder-error[role=alert]` 且禁用选择器；加载完成后 `.dep-chip.is-original`（带 `.dep-chip-mark`「已有」）列出全部现有前置，可用 `.dep-chip-x` 移除，也可通过 `.create-dep-select` 添加新增前置（带 `+` 标记）；未改动不显示 `.dep-builder-note`，有变动时提示依赖调整将在提交后进入待审批、批准时统一校验并生效。表单提交完整目标集合 `items[].dependsOnItemIds`（包括空数组以清空前置），批准后依赖才真正生效。
- **路由/权限**：计划版本列表在变更页内展示，无需新路由；只读 viewer 可读版本历史但所有决策、rebase 和创建入口仍受项目写角色约束。归档只读屏障沿用统一服务端规则。
- **契约回归**：`scripts/e2e/plan-version-checks.mjs` 以组「FR-09 计划版本与依赖变更」注册 5 个用例并接入 `scripts/verify-e2e.mjs`：空态/创建基线与新依赖校验、批准生成 v1 快照与响应字段、直接改动或新批准导致陈旧后批准 `409` 不落库/不升版、owner 或申请人 rebase 保留原目标并写审计、退回不升版以及重新核对后批准生成 v2 并冻结 v1 等。全量 `verify-e2e --local` 189 项全 PASS（189/189/0 SKIP）。
- **真实浏览器专项**：`scripts/e2e/ui-plan-version-checks.mjs` 面向本地 dev 栈的隔离临时账号/项目，通过真实登录、页面操作和 API 辅助验证：发起带依赖申请、待审批基线与版本条、审批生成 v1 及历史快照、直接编辑/批准造成基线陈旧差异提示、member 只读/owner rebase、批准生成 v2 后 v1 冻结、退回不升版；并回归「保留已有前置并追加新前置」和「仅移除已有前置」两条增量编辑路径，确认提交完整目标集合、批准后的依赖与版本摘要一致。脚本共 36 条断言全 PASS 并输出 12 张截图到 `.runtime/shots/plan-version-*.png`，不并入 `verify-e2e` 自动计数。运行环境变量、隔离账号与清理方式遵循其他 UI 专项脚本约定。

## 23. 事项层级与分解（FR-03 事项分解与归属关系，`ItemsService`）

事项层级是独立于依赖/阻塞/验收/排期的组织关系：支持单父级分解、整棵子树移动、解除上级与跨模块携带。本节的「上级/下级」不等同于依赖图中的上游/下游。

### 23.1 数据模型与迁移

- `items.parent_id VARCHAR(64) NULL`：`NULL` 表示顶层事项；每条事项至多一个直接上级。`CONSTRAINT fk_items_parent FOREIGN KEY (parent_id) REFERENCES items(id) ON DELETE SET NULL`，`INDEX idx_items_parent (parent_id)`。删除上级不会级联删除下级，直接下级回到顶层。
- `schema.sql` 为新库直接包含列、外键与索引。旧库由 `DatabaseInitializer.migrateItemColumns()` 幂等补 `parent_id`，`migrateItemParentFk()` 查询 `information_schema.TABLE_CONSTRAINTS` 后补 `fk_items_parent`；既有事项默认为顶层，不重写历史审计。
- 新表无独立层级关联表；单父级由 `items.parent_id` 唯一承载，因此子事项随父删除仅解绑，不额外产生审计或通知。

### 23.2 创建、更新与校验

- `POST /api/items`：请求体可选 `parentId`（字符串/`null`/省略）。非空值必须为同一项目内已存在事项的 ID；新建后父事项的 `children` 立即包含它。
- `PATCH /api/items/:itemId`：`parentId` 省略时保持原值；传 `null` 解除上级（变顶层）；传新 ID 将当前事项及其整棵子树移动至新上级下（仅改当前事项的直接父引用，后代父引用不变，也不改写任何状态/负责人/日期）。
- 结构校验：`parentId` 为空白串、超过 64 字符、非字符串类型返回 `400 validation_error`（`details.path="parentId"`）；指向不存在的事项返回 `400 validation_error`；指向其他项目的上级返回 `400 validation_error`（`上级事项必须属于同一项目`）。
- 环校验：把当前事项自己、直接子事项或任意跨层后代设为上级返回 `409`，`error.code="hierarchy_cycle"`（自环提示「事项不能成为自己的上级」，后代环提示「不能把事项挂到自己的下级，事项层级不能形成环」）。校验沿候选上级的父链回溯并防御既有脏数据成环。
- 校验失败（400/409）发生在写入与审计前，原 `parent_id`、下层结构及审计计数均不变；`POST` 失败不创建事项。层级不限制深度，不要求与负责人/阶段相同。

### 23.3 DTO 与读模型

`GET /api/items` 列表、`GET /api/items/:itemId` 详情及其他返回事项 DTO 的读取中，增加：

```json
{
  "parentId": "itm_parent02",
  "parent": { "id": "itm_parent02", "code": "PRJ-0001", "title": "父事项", "status": "review", "type": "decision" },
  "children": [
    { "id": "itm_child01", "code": "PRJ-0002", "title": "直接子事项 B", "status": "doing", "type": "milestone" }
  ]
}
```

- 顶层：`parentId=null`、`parent=null`；无子事项：`children=[]`。`children` 只含直接下级，按 `position ASC, code ASC` 排序，不回填孙级；读取 item 不存在/非成员边界沿用原接口。`children` 项不递归嵌套，需要逐项查看时再请求详情。
- `parent` 是实时摘要而非快照：上级标题/状态等更新后，下级本次读取即得到新值；不因父事项状态变化自动推进或回填子事项状态。仅由层级产生的父子关系不写入依赖边，不改变 `dependenciesMet`、`unmetDependencies`、`blocked`、`downstream` 或影响分析闭包。
- 搜索/导出等其他已有接口不下钻展开树；它们保留各自原有扁平语义。

### 23.4 权限、归档与审计

- 读：项目成员（含只读 viewer）可读取层级；非成员按既有事项读取返回 `403`。写：项目 `owner`/`member` 可创建带上级的事项、修改/解除上级；`viewer` 写返回 `403`，未登录 `401`；AI 委派/普通事项更新不改变权限模型。
- 已归档项目上的创建/编辑父级统一返回 `409 project_archived`，不改变层级也不写审计；解档恢复原权限。层级本身不绕过归档冻结。
- 新事项 `create` 审计的 `detail.after.parentId` 为创建时上级（顶层为 `null`）。移动/解除走事项更新 `update` 审计，`detail.before.parentId` 记录原上级、`detail.after.parentId` 记录新上级/`null`，并沿用事项更新审计的 `itemId/targetType="item"` 等既有结构；被拒的非法挂接不新增审计。

### 23.5 导出、备份与恢复

- `GET /api/projects/:projectId/export?format=csv`：表头末尾追加一列 `上级事项`，数据按事项原顺序（position, code）逐行输出；每个事项末列为直接上级的 `code`，顶层为空字符串。其余列顺序/含义不变。
- `GET /api/projects/:projectId/export?format=json` 与 `GET /api/projects/:projectId/backup`：由于 `data.items` 直接取 `items` 行，包含原始 `parent_id`（顶层为 `null`）；备份校验和仍覆盖整个响应。
- `POST /api/projects/restore`：先为新项目重生成事项新主键/新编号，再把父级引用重映射到新主键（跨项目旧 ID 永不保留）。未知父引用或自引用边被丢弃，不阻断恢复；若重映射后的父子边仍存在环，则整份备份以原有无效备份错误拒绝，不留下半恢复项目。恢复结果为新项目，不修改源项目层级。

### 23.6 前端接入与验证

- `web/src/api/items.js` 通过既有 `createItem`/`updateItem` 原样传递 `parentId`；无需新增端点。
- `web/src/views/ItemDetailView.vue`：右栏新增 `.hier-panel` 展示上级（`.hier-parent`）或顶层空态、直接子事项（`.hier-child`）与已完成子事项计数；只有写权限且非归档时显示 `.hier-add`「新建子事项」，点击跳看板 `?new=1&parent=<id>`；「编辑事项」弹层增加 `#edit-item-parent`，候选取完整项目事项（分页取全，排除当前事项及其全部后代），允许「无上级（顶层事项）」，保存发送 `parentId:null` 或目标 ID；加载候选失败仍保留当前上级显示，不静默清空。修复详情 `ownerId/reviewerId` 从嵌套 `owner/reviewer` 对象回填，否则编辑会丢负责人。事项详情「在事项板查看」和「新建子事项」使用命名路由 `board` with projectId + query，不再跳到旧 `/board` 路径。
- `web/src/views/BoardView.vue`：`?new=1` 打开新建弹层，`&parent=<id>` 预选上级并显示提示；新建弹层新增 `#np-parent`（「无上级（顶层事项）」+项目事项，取全量项目事项而非当前筛选结果）；提交创建带 `parentId`；从子事项详情跳看板不会跳错路由。
- **自动化**：`scripts/e2e/hierarchy-checks.mjs` 以组「FR-03 事项层级」注册并接入 `verify-e2e.mjs`：`HI-01`（父子/祖孙 DTO、创建审计 parentId、只读/非成员读取、父引用实时更新）、`HI-02`（自环/后代环 409、跨项目/不存在/空串/超长 400、只读 403、成员建子事项、子树移动、null 解绑、省略字段保持、审计）、`HI-03`（CSV 上级列、JSON/备份 parent_id、恢复重映射与不引用旧 ID、DB 约束/迁移可重复）。全量 `verify-e2e --local` 189/189 PASS；真实 Chrome 专项 `.runtime/ui-hierarchy-check.mjs` 34 项断言 PASS（覆盖层级展示/计数、详情→看板新建预选、编辑改挂/解绑、候选排除后代、只读视图与零控制台异常），不并入自动计数。

## 24. 部门承接与子事项指派（FR-13 / UC-09，`DepartmentsService`）

部门是把项目内 AI 协作成员组织为「经理岗位 + 执行成员」的组织单元；承接登记将父事项的责任临时交给部门经理，部门内指派再把该父事项的直接子事项交给执行成员。它是叠加在既有事项、权限与通知之上的责任分配，不新建任务层级、不改事项状态或验收流程。实现位于 `server/src/main/java/com/hesio/api/agents/DepartmentsService.java`、`DepartmentsController.java`、`DepartmentDenialAuditor.java`，前端为 `web/src/views/DepartmentsView.vue` 与 `web/src/api/departments.js`。

### 24.1 数据模型与历史快照

- `project_departments`：`id`、`project_id`、`name`（≤80）、`description`（≤500，非空默认空串）、`manager_agent_id`、`created_by`、`created_at`、`updated_at`；`UNIQUE(project_id, name)`（表排序规则 `utf8mb4_0900_ai_ci`，同项目同名冲突），项目删除时级联；同一项目内部门不能重名。
- `department_members`：`(department_id, agent_id)` 联合主键 + `created_at`，部门删除级联；仅存执行成员，经理通过 `manager_agent_id` 单独表达，二者不重叠。
- `department_undertakings`：`id`、`project_id`、`item_id`、`department_id`（删除受保护）、`manager_agent_id`、`requested_by`、`status`（当前仅 `active`）、`note`、`created_at`、`updated_at`；`UNIQUE(item_id)` 保证一个事项至多由一个部门牵头。记录保存承接时点的经理 ID 与部门 ID。
- `department_assignments`：`id`、`undertaking_id`、`project_id`、`child_item_id`（`UNIQUE`）、`assignee_id`、`manager_agent_id`、`assigned_by`、`note`、`created_at`；这是追加式历史记录，保存当时经理/执行成员以及指派人的快照，后续修改部门经理或移除执行成员不重写既有记录。
- 四表均在 `server/src/main/resources/db/schema.sql` 以 `CREATE TABLE IF NOT EXISTS` 定义并由 `DatabaseInitializer` 在启动时幂等执行，新库与旧库都可补建；外键保证父事项、子事项、项目、承接记录与用户的引用完整性。读取 DTO 的成员姓名/职务通过 `users` 实时连接取得，因此账号改名会显示最新姓名；承接时的责任归属仍以快照 ID 字段为准。

### 24.2 部门配置端点

| 方法与路径 | 权限 | 成功响应 | 说明 |
| --- | --- | --- | --- |
| `GET /api/projects/:projectId/departments` | 项目可读角色（owner/member/viewer） | `200 {items: DepartmentDTO[]}` | 按 `created_at,id` 升序；非成员或未登录按既有规则 `403/401` |
| `POST /api/projects/:projectId/departments` | 仅 owner、且非归档 | `201 DepartmentDTO` | 请求体 `{name, description?, managerAgentId, memberIds?}` |
| `PATCH /api/projects/:projectId/departments/:departmentId` | 仅 owner、且非归档 | `200 DepartmentDTO` | 局部更新；省略字段保持，`memberIds` 省略保持原执行成员，传 `[]` 清空 |
| `DELETE /api/projects/:projectId/departments/:departmentId` | 仅 owner、且非归档 | `200 {ok:true, id}` | 有承接记录时 `409 department_in_use`，无承接时级联删除执行成员配置 |

- `DepartmentDTO` 字段：`id, projectId, name, description, managerAgentId, manager{id,name,shortName,roleTitle}, members[{id,name,shortName,roleTitle}], memberIds[], memberCount, undertakingCount, createdAt, updatedAt`。`undertakingCount` 为该部门全部历史承接记录数。
- 校验：`name` 必填、去除首尾空白后 1～80 字符；`description` 可选、≤500；`managerAgentId` 必填且≤64 字符。`memberIds` 必须为字符串数组（去空白后去重，最多 50 位），显式传入经理 ID 会被忽略（经理席位独立）。缺字段、类型错误、超长统一 `400 validation_error`，`details[].path` 指出 `name/description/managerAgentId/memberIds` 等路径。
- 经理或执行成员不是本项目可协作 AI 成员时：人类账号、不存在的账号或不属于该项目时 `400 invalid_department_manager` / `invalid_department_member`；是项目 AI 成员但 `access_scope` 不是 `project`（如只读 AI）时 `403 agent_scope_denied`。项目内重名 `409 department_name_exists`，部门不存在 `404 department_not_found`。
- 经理调岗与执行成员不重叠：PATCH 只改 `managerAgentId` 而不传 `memberIds` 时，新经理若原本是执行成员会被自动移出执行名单；同时传 `memberIds` 时也按经理优先并忽略名单中的经理。不提供经理“空缺”状态。
- 审计：新增/更新/删除分别写 `audit_log.action=create/update/delete`、`target_type=department`、`target_id=部门 ID`，标题「新增部门：…」「更新部门：…」「删除部门：…」，`detail` 记录经理姓名与执行成员姓名（无成员记「无」）。失败的写请求不写部门审计。

### 24.3 承接登记端点

| 方法与路径 | 权限 | 成功响应 | 说明 |
| --- | --- | --- | --- |
| `POST /api/items/:itemId/department-undertaking` | 仅 owner、且非归档 | `201 UndertakingDTO` | 请求体 `{departmentId, note?}` |
| `GET /api/projects/:projectId/department-undertakings` | 项目可读角色 | `200 {items: UndertakingDTO[]}` | 按承接创建时间倒序；含每条承接的 `assignments[]` |

- 校验：`departmentId` 必填；`note` 跳过首尾空白后≤500（缺失/null 存为 `null`）。字段问题返回 `400 validation_error`；事项不存在 `404 item_not_found`；部门不属于项目或不存在 `404 department_not_found`；事项 `status` 为 `done` 或 `cancelled` 时 `409 item_not_open`。
- 幂等/唯一：一个事项至多有一条承接；重复 `POST` 返回 `409 undertaking_exists`，不重复发通知或写审计；当前承接部门经理已不是本项目 `accessScope=project` 的 AI 成员时，`400 department_manager_unavailable`（账号不存在/非项目 AI）或 `403 agent_scope_denied`；不自动换经理。
- 成功副作用在同一事务内：若父事项负责人尚不是部门经理，通过 `ItemsService.updateItem` 把 `ownerId` 改为经理（沿用事项更新的既有审计/时间戳逻辑）；写入 `department_undertakings`（冻结承接时点的 `manager_agent_id`、`department_id`、说明与操作人）；写 `create` 审计（`target_type=department_undertaking`、`target_label="部门承接：<编号> <标题> → <部门名>"`、`detail` 含部门、经理姓名与说明）；向经理调用通知 `notify(user=managerAgentId, kind=assign, title="部门收到承接事项：<编号> <标题>", detail="「<部门名>」经理岗位收到项目负责人的承接委托…", linkTo="/items/<itemId>", projectId=<pid>, dedupeWindowMs=0)`。
- `UndertakingDTO`：`id, projectId, departmentId, departmentName, itemId, itemCode, itemTitle, itemStatus, itemParentId, managerAgentId, manager{id,name,shortName,roleTitle}, requestedBy{id,name,shortName,roleTitle}, status, note, createdAt, updatedAt, assignments[AssignmentDTO]`；`assignments` 按 `created_at,id` 升序。

### 24.4 部门内子事项指派端点

`POST /api/department-undertakings/:undertakingId/assignments`，请求 `{childItemId, assigneeId, note?}`；成功 `201 AssignmentDTO`。它只改子事项负责人并追加指派记录，不自动修改子事项状态、阶段或父事项。同一子事项同时只允许一条生效指派（`revoked_at IS NULL`），撤回后可重新指派并生成新记录；完整撤回契约见 §24.5。

1. **鉴权与归档顺序**：先读取承接记录（不存在 `404 undertaking_not_found`）。操作人必须是承接记录快照 `manager_agent_id` 对应账号本身，或当前项目 `owner`/`member`；否则写拒绝审计并 `403 forbidden`。随后检查项目可写，归档项目上一律 `409 project_archived`（不产生业务写入/通知/业务审计，拒绝审计规则见 24.6）。`viewer`、非成员不能指派。
2. **子事项范围与状态**：`childItemId`、`assigneeId` 必填且≤64，`note` 可选≤500；缺失/类型/超长 → `400 validation_error` 且无业务副作用。子事项不存在或属于其他项目 → `404 item_not_found`；不是该承接父事项的**直接子事项**（包括无关根本事项、其他父项下的子事项）→ 先写拒绝审计再 `403 child_outside_undertaking`；子事项状态 `done`/`cancelled` → `409 child_not_open`。
3. **执行成员资格**：目标必须仍在项目成员与 `project_agents` 交集中（AI 成员），否则拒绝审计并 `403 assignee_not_in_department`；存在但不是 `access_scope=project` → 拒绝审计并 `403 agent_scope_denied`；不是该承接部门当前 `department_members` 执行成员（包括已被移出/清空名单、其他部门成员、经理本人不占执行席位）→ 拒绝审计并 `403 assignee_not_in_department`。子事项已有生效中指派的 `department_assignments` 行（`revoked_at IS NULL`）→ `409 child_already_assigned`；已撤回历史不计入该判断，直接改派端点仍不存在，改派必须先撤回再重新指派。
4. **成功事务副作用**：先读取子事项当前负责人并存为 `previous_owner_id`（即使原本就是目标执行成员也保存）；若子事项负责人不是该执行成员，通过 `ItemsService.updateItem(actor, child, {ownerId: assigneeId}, ip)` 改派并沿用事项更新审计；写入 `department_assignments`（冻结承接的 `manager_agent_id`、实际 `assigned_by`、执行成员、原负责人、说明，撤回字段为空、新行 `status=active`）；写 `create` 审计（`target_type=department_assignment`、`target_label="部门指派：<子事项编号> <标题> → <执行成员名>"`、`detail` 含承接部门、经理、执行成员与说明）；向执行成员发 `notify(user=assigneeId, kind=assign, title="部门指派新任务：<编号> <标题>", detail="来自「<部门名>」经理的指派…", linkTo="/items/<childItemId>", projectId=<pid>, dedupeWindowMs=0)`。失败路径不发通知、不改负责人、不插入指派。
5. **`AssignmentDTO`**：`id, undertakingId, projectId, childItemId, childCode, childTitle, childStatus, assigneeId, assignee{id,name,shortName,roleTitle}, managerAgentId, manager{id,name,shortName,roleTitle}, assignedBy{id,name,shortName,roleTitle}, previousOwnerId, previousOwner{id,name,shortName,roleTitle}|null, note, createdAt, status, revokedAt, revokedBy{…}|null, revokeReason`。`status` 为派生值：`revoked_at IS NULL` 时 `active`，否则 `revoked`；新指派与升级前已有指派均为 `active`；升级前的旧行 `previousOwnerId/previousOwner` 可为 `null`。`UndertakingDTO.assignments[]` 按 `created_at,id` 升序包含全部生效与已撤回历史，并新增 `activeAssignmentCount`（仅统计 `status=active` 的行）；前端四格统计的「子事项指派」同样只计生效指派。

### 24.5 指派撤回端点与历史保留

`POST /api/department-assignments/:assignmentId/revoke`，请求 `{reason}`；成功 `200`，响应为更新后的 `AssignmentDTO`（`status=revoked`）并附带 `ownerRestored: boolean`、`restoredOwnerId: string|null`。撤回只把已有指派行标记失效并释放子事项，不删除历史、不改承接/部门/父事项。

1. **鉴权与拒绝审计**：指派不存在（含跨项目随机 ID）→ `404 assignment_not_found`。操作人必须是该承接记录快照 `manager_agent_id` 本人或当前项目 `owner`/`member`；否则调用 `DepartmentDenialAuditor.record`（`REQUIRES_NEW`）写 `action=reject` 拒绝审计（`target_type=department_undertaking`，`target_id=承接 ID`，标签「拒绝撤回部门指派：非部门经理或项目写角色」），再返回 `403 forbidden`。只读成员、非成员即使可读历史也不能撤回。
2. **归档与参数校验顺序**：在确认操作人有权后先 `assertProjectWritable`，归档项目一律 `409 project_archived`，不修改撤回字段、不恢复负责人、不写业务审计/通知，也不误写拒绝审计。`reason` 必填、去首尾空白后 1～500 字符，缺失/空白/超长/非字符串 → `400 validation_error`（`details[].path=reason`）。指派已撤回 → `409 assignment_already_revoked`（不重复写审计/通知）。子事项已删除或不属于该项目 → `404 item_not_found`；子事项状态为 `done`/`cancelled` → `409 child_not_open`。
3. **成功事务与负责人恢复**：再次确认当前子事项。若当前负责人仍是本次指派的 `assignee_id`、`previous_owner_id` 非空且不等于该执行成员、并且原负责人仍是该项目成员（`project_members` 存在），则通过 `ItemsService.updateItem(actor, child, {ownerId: previousOwnerId}, ip)` 恢复负责人（沿用事项更新审计），`ownerRestored=true`、`restoredOwnerId=previousOwnerId`；否则保持现负责人不变，`ownerRestored=false`、`restoredOwnerId=null`（如期间被人工改派给其他成员，或原负责人已离开项目）。升级前创建的旧指派 `previous_owner_id` 为 `null`，撤回时仅在以上条件分支中回退使用该承接冻结的 `manager_agent_id` 作为候选原负责人。随后 `UPDATE department_assignments SET revoked_at=?, revoked_by=?, revoke_reason=? WHERE id=? AND revoked_at IS NULL`，记录撤回人与原因。
4. **审计与通知**：成功追加 `audit_log.action=update`、`target_type=department_assignment`、`target_id=指派 ID`、`target_label="撤回部门指派：<子事项编号> <标题> ← <原执行成员名>"`，`detail` 含承接部门、原执行成员、撤回原因及 `负责人恢复=是/否（负责人已被改派或原负责人不可用）`；原有 `create` 指派审计保持不变。向被撤回的执行成员发 `notify(user=assigneeId, kind=change, title="部门撤回指派：<编号> <标题>", detail="来自「<部门名>」的指派已撤回：<reason>", linkTo="/items/<childItemId>", projectId=<pid>, dedupeWindowMs=0)`。失败路径不写通知或业务审计（授权拒绝按第 1 步另记）。
5. **历史唯一性与重新指派**：`department_assignments` 新增 `previous_owner_id`、`revoked_at`、`revoked_by`、`revoke_reason` 列及 `previous_owner_id`/`revoked_by` 用户外键；虚拟生成列 `active_child_item_id = CASE WHEN revoked_at IS NULL THEN child_item_id ELSE NULL END`，唯一索引 `uq_department_assignment_active_child(active_child_item_id)` 只约束生效行，另有 `idx_department_assignment_child_history(child_item_id, created_at)`。撤回后同一子事项可再次调用 §24.4 指派端点：生成新的 `da_` ID，`previousOwnerId` 为当时负责人（通常是刚恢复的原负责人），旧 `revoked` 行与新 `active` 行并存，`assignments[]` 按创建时间返回，`activeAssignmentCount=1`。已生效时再次指派仍 `409 child_already_assigned`。旧库由 `DatabaseInitializer.migrateDepartmentAssignmentColumns()` 幂等补列、补历史索引、删除旧 `uq_department_assignment_child` 并新增生效唯一索引及外键。
6. **备份恢复**：派驻历史与撤回字段全部随项目 JSON/完整备份携带；恢复时映射原负责人/撤回人并保留快照（详见 §13.4 的 `departmentAssignments`），已撤回行不占生效唯一名额；恢复后的生效指派仍受唯一索引保护，仍可对已撤回子项重新指派。

### 24.6 拒绝审计与归档只读

- `DepartmentDenialAuditor.record` 使用 `Propagation.REQUIRES_NEW`，因此即使被拒请求随后抛 `ApiException` 回滚，也在独立事务中落一条 `audit_log`：`actor_id/actor_name` 为被拒用户、`action=reject`、`target_type=department_undertaking`、`target_id` 为承接 ID、`project_id` 为项目、`ip` 为请求来源；`target_label` 说明动作（如「拒绝部门指派：非部门经理或项目写角色」「拒绝部门指派：事项不在本部门承接范围内」「拒绝部门指派：执行成员不在本部门」「拒绝部门指派：执行成员缺少项目协作权限」），`detail` 以「授权拒绝：」开头并给出具体原因。触发条件覆盖：无项目写角色且非承接经理、越界子事项、目标非项目 AI、目标权限不足、目标不在当前部门执行名单。普通 `400` 校验失败、`404`、`409` 状态冲突不写拒绝审计。
- 所有写端点沿用 `ProjectAccessService.requireWritableProjectAccess`/`assertProjectWritable`，归档后部门增改删、承接登记、部门内指派与撤回全部 `409 project_archived` 且不改负责人、不写承接/指派/撤回字段、不写业务审计或通知；所有 `GET` 列表/详情与数据库历史快照仍可读。授权不足的请求保持既有 `403` 规则（例如只读成员调用指派/撤回不因归档变为成功），不变更既有权限边界。
- 不新增独立“撤销承接”“完成承接”或物理删除指派接口，`department_undertakings.status` 当前只允许 `active`；`department_assignments` 的 `active/revoked` 为按 `revoked_at` 派生的 DTO 状态。**数据可携带已补齐**：`ProjectDataService` 的项目 JSON 导出、完整备份与恢复现已纳入这四张部门表。导出 JSON 的 `data.departments/departmentMembers/departmentUndertakings/departmentAssignments` 与备份中同名字段一致，部门成员以所属部门归属查询，四表都计入 summary 与 checksum；恢复时重新生成 `dept_`/`du_`/`da_` 主键并按用户名映射用户引用，保留承接时经理/部门快照、追加式指派历史、原负责人及撤回快照，无法映射或重复的孤立记录逐条写入 `restore.skippedDepartment*`（原因和结构见 §13.4）。**历史指派不因后续合法改挂子事项上级而丢弃**（仅追加，不重新要求“当前仍为承接父项的直接子项”），同一子事项仅允许一条生效指派，但可保留多条已撤回历史。

### 24.7 前端接入与验证

- 前端 `web/src/views/DepartmentsView.vue`（路由 `/departments?project=…`，侧栏「部门承接」）：四格统计（子事项指派数仅计生效指派）、部门卡片、负责人可用的新增/编辑/删除弹层、开放事项的承接登记弹层、承接卡上的子事项指派弹层与撤回指派弹层；负责人可管理岗位与登记承接，负责人和普通成员可代办指派与撤回，只读成员与已归档项目有只读提示且不提供写入口。指派历史中生效行显示 `data-action="revoke-assignment"`「撤回指派」，点击打开 `aria-label="撤回部门指派"` 的弹层：显示撤回边界与将恢复的原负责人、必填撤回原因（≤500、实时字数、为空提交时显示「请填写撤回原因」，输入即清除该提示）、取消与 `data-action="submit-revoke"`「确认撤回指派」，保存中禁用。撤回成功后 toast 区分「负责人已恢复为 …」或「负责人已被改派，保留当前负责人」并刷新；已撤回行显示 `data-assignment-status="revoked"`、`is-revoked` 虚线样式、徽标「已撤回」、撤回时间/操作人/原因，不显示撤回按钮；卡片标头 `data-role="active-assignment-count"` 只数生效指派，指派下拉过滤掉当前已有生效指派的行。`web/src/api/endpoints.js` 注册 `departments/{list,create,detail,update,remove,undertakings,assign,revoke}`，`web/src/api/departments.js` 封装 `listDepartments/createDepartment/updateDepartment/deleteDepartment/listDepartmentUndertakings/createDepartmentUndertaking/assignDepartmentChild/revokeDepartmentAssignment`。
- 后端契约测试：`scripts/e2e/departments-checks.mjs` 的组「FR-13 部门承接与指派」含 `DP-A0`（事项夹具）与 `DP-01`～`DP-05`，覆盖部门 CRUD/人类或只读 AI 拒绝/重名/审计、仅 owner 承接及经理改派通知/审计、成员代办与范围/授权拒绝审计、任职调整后历史快照与删除保护、归档只读不变量；`DP-06`/`DP-07` 覆盖四表随 JSON 导出/完整备份携带、checksum 变化与稳定性、恢复为独立新项目后的主键重映射、部门/成员/承接/指派快照与真实计数、改挂后保留历史指派、源项目不被修改、无法映射的经理/成员/发起人等记录逐个跳过报告、源重复 ID 或重复部门名/重复承接/重复指派防护、非法备份仍整份拒绝；`DP-08` 覆盖撤回权限与拒绝审计、原因校验、不存在/重复撤回/关闭事项/归档拒绝、a→revoked 的历史保留与审计/通知、原负责人仍为成员时的恢复、人工改派后保留现负责人、同子项重新指派及生效唯一性、备份恢复保留撤回人与原因及原负责人并允许在恢复副本重新指派。已接入 `scripts/verify-e2e.mjs`。全量 `node scripts/verify-e2e.mjs --local` 共 189/189 PASS（含主路由检查 `UI-ROUTE-19`），明细见 `docs/design/verification.md`。
- 真实浏览器：`scripts/e2e/ui-departments-check.mjs`（无头 Chrome/CDP，独立夹具与随机端口，输出 16 张截图到 `.runtime/shots/departments-<STAMP>-*.png`）167 条断言全通过，覆盖 owner 创建/编辑部门、承接及指派流程、成员变更快照、member 代办、viewer 只读、owner 撤回与重新指派（空原因拦截、输入后错误提示消失、已撤回行、生效计数/下拉释放、历史保留与重新指派新行）及归档只读，浏览器零控制台异常；该脚本不并入 `verify-e2e` 的 189 项计数，独立执行 `node scripts/e2e/ui-departments-check.mjs`。设置页恢复摘要与说明文案随部门可携带同步更新（`SettingsView.vue`，实际恢复操作由后端 `restore` 接口验证）。

---

## 25. 成果附件上传、版本历史与安全下载（FR-17，`ItemsService` / `DeliverableStorage`）

实现：`server/src/main/java/com/hesio/api/items/ItemsController.java`（上传/下载端点）、`ItemsService.java`（事务与读模型）、`DeliverableStorage.java`（本地文件存储）、`server/src/main/java/com/hesio/common/ApiExceptionHandler.java`（multipart 错误映射）、`server/src/main/resources/application.yml`（multipart 限制与 `hesio.files.dir`）；前端 `web/src/views/ItemDetailView.vue`、`web/src/api/items.js`、`web/src/api/endpoints.js`。测试：`scripts/e2e/deliverable-file-checks.mjs`（`DF-01`～`DF-04`）及并入 `verify-e2e` 的真实浏览器 `scripts/e2e/ui-deliverable-checks.mjs`（`UI-DELIVERABLE`）。本能力补齐交付物只能记录元数据、不能携带真实成果文件的缺口。

### 25.1 端点与请求

**上传 `POST /api/items/:itemId/deliverables/upload`**（`multipart/form-data`；成功 `201`，返回新交付物 DTO）：

| 表单字段 | 必填 | 约束 |
| --- | --- | --- |
| `file` | 是 | 真实文件内容，非空且 ≤ 20 MB（20 MiB = 20,971,520 字节）。必须是 `multipart/form-data`；缺少/空文件 `400 validation_error`「请选择非空的成果文件」；超限 `413 file_too_large`「成果文件不能超过 20 MB」 |
| `name` | 否 | 成果名称，去首尾空白后 1～200 字符；缺省取安全化的原始文件名（截断至 200 字符） |
| `version` | 否 | 版本标签，去首尾空白后 1～50 字符；缺省 `v{该事项现有交付物总数 + 1}`。显式标签可重复，不提供唯一性约束（界面中的版本字段由服务端自动值只读展示） |
| `notes` | 否 | 备注文本，原始内容保留（仅 multipart 换行规范为 CRLF），≤ 2000 字符 |

- 鉴权顺序：未登录 `401`；对事项需为可写项目角色（`owner`/`member`），只读 `viewer` `403`，非成员按既有事项权限规则拒绝（不泄露）；归档项目先通过统一写屏障 `409 project_archived`。上传始终追加新版本，不修改事项状态、负责人、验收或依赖；已取消事项沿用生命周期只读校验（`assertNotCancelled`）。请求体与 multipart 参数校验失败汇总为 `400 validation_error`。
- `multipart` 限制：`spring.servlet.multipart.max-file-size=20MB`、`max-request-size=21MB`；Tomcat `max-swallow-size=25MB` 以便超限请求仍能读到完整响应。`MaxUploadSizeExceededException` → JSON `413 {error:{code:"file_too_large",message:"成果文件不能超过 20 MB"}}`；畸形 multipart → `400 validation_error`（服务端统一处理）。直接 API 上传超过 20 MB 时不会创建交付物、附件行或磁盘文件。

### 25.2 数据模型与持久化

- `item_deliverables` 保持现有字段（`id, item_id, version, name, size, uploaded_by, uploaded_at, status, notes, ...`），上传版本的 `status` 固定为 `submitted`（待验收），即使请求夹带其他状态也不生效；`size` 为服务端根据实际字节数计算的展示值（`B` / `KB` / `MB`，如 `71 B`）。
- 新增 `item_deliverable_files`：`deliverable_id VARCHAR(64) PK`（FK → `item_deliverables(id)` `ON DELETE CASCADE`）、`original_name VARCHAR(255) NOT NULL`、`mime_type VARCHAR(100) NOT NULL`、`file_size BIGINT NOT NULL CHECK (file_size >= 0)`、`sha256 CHAR(64) NOT NULL`、`storage_key VARCHAR(80) NOT NULL UNIQUE`、`created_at`。旧库由 `DatabaseInitializer` 执行幂等建表（使用 `CREATE TABLE IF NOT EXISTS`）。历史交付物没有对应行时照常可读。
- **文件存储**：`DeliverableStorage` 以 `hesio.files.dir`（环境变量 `HESIO_FILES_DIR`，默认 `./data/files`）为根，附件落在其 `deliverables/` 子目录；写入前流式生成随机 `UUID + ".bin"` 存储键。数据库只保存随机键，不保存原文件名作为路径，`load` 只接受 UUID `.bin` 形式并校验路径在根目录下。
- **名称与类型**：`safeOriginalName` 将 `\` 视作路径分隔符取 basename、移除控制字符、trim、空则 `成果附件`、按 Unicode 码点截断 255；保留中文原名（如 `成果报告 第一版.txt`）。`mime_type` 取上传声明的 MIME，去控制字符后截断 100、为空回退 `application/octet-stream`；MIME 仅作元数据，不决定下载类型。
- **哈希、版本与事务**：`store(InputStream)` 边写边计算 SHA-256，并再次拒绝超过 `MAX_BYTES` 的流；提交事务内先写文件再插入 `item_deliverables`、`item_deliverable_files` 与 `create` 审计（`target_type=deliverable`，`detail` 记录版本、名称、状态、原始名、字节数与 SHA-256，不含正文/存储键）。事务未提交（回滚）时通过 `TransactionSynchronization.afterCompletion` 删除已写文件，不留残余；超限、空文件、校验失败不落任何版本/附件/文件，也不影响已有版本。
- **读模型**：事项详情、列表、创建/更新/验收响应中的交付物 DTO 在 `deliverables[]` 内增加 `hasFile`（布尔）、`fileName`、`fileSize`、`mimeType`、`sha256`；无附件行的旧记录 `hasFile=false`、其余四个为 `null`。历史版本行不可覆盖：每次上传是新 `dlv_…` id 与新文件，旧文件与旧元数据字节不变。

### 25.3 下载端点与安全边界

`GET /api/deliverables/:deliverableId/file`（独立鉴权，不依赖先调用事项详情）：

1. 未登录 `401 unauthorized`；交付物或附件不存在、无物理文件、或当前账号不是所属项目成员时，统一 `404 not_found`「成果附件不存在」/「成果文件不存在」，避免通过状态码探测其他项目交付物存在性或旧元数据交付物。旧元数据交付物永远不可下载。
2. 可读角色 `owner`/`member`/`viewer` 均可下载；**归档后的项目仍可下载既有附件**（读取不受归档写屏障影响）；已取消事项的历史交付物按既有读权限仍可读。物理文件缺失返回 `404`，不返回空文件。
3. 响应头固定：`Content-Type: application/octet-stream`、`Content-Disposition: attachment; filename*=UTF-8''<RFC 5987 百分号编码原文件名>`、`Content-Length: <精确字节数>`、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`。即使用户上传 `.html` 且元数据 MIME 为 `text/html`，也不内联渲染，只以附件原字节下载。下载不写审计（读取操作）。

### 25.4 导出、备份与安全边界

- 项目 JSON 导出与**普通完整备份**的 `data.deliverables` 保留交付物元数据行（含 `size` 等既有字段），**不含** `item_deliverable_files` 行、`storage_key`、原附件名、SHA-256 及任何二进制正文；普通备份 checksum 因此也不覆盖文件本体。CSV 不包含附件列/内容。以 JSON 恢复时既有交付物元数据仍以新主键重建，但不复制 `item_deliverable_files`，恢复后的交付物 `hasFile=false` 并作为无附件历史记录展示；源项目文件完全不被恢复操作影响。**含附件备份包（ZIP）是跨实例迁移附件本体的正式路径**，详见 §13.6：ZIP 额外携带经验证的 `attachments/<旧deliverableId>.bin` 与 `deliverableFiles` 元数据，恢复在新实例以新随机存储键落盘并保留原名、大小、SHA-256 与登记时间；清单 `data` 仍不含物理存储键或二进制正文。包上限 96 MB、单附件 20 MB、附件合计 64 MB，缺失或损坏明确报错。
- 跨实例/跨主机迁移或容灾可使用含附件备份包（需目标实例可写 `HESIO_FILES_DIR`），或自行同步数据库与 `HESIO_FILES_DIR` 目录并保证备份时点一致；本版本仍不提供对象存储、文件自动清理/垃圾回收 API、断点续传、在线预览、病毒扫描或 OCR。`AuditLog` 的 SHA-256 仅用于核验/留痕，不提供按哈希查重去重能力；相同字节重复上传仍生成独立版本与文件。

### 25.5 前端与自动化验证

- **资料页**：事项详情「资料」标签的交付物列表与「关联资料」上方「提交成果」弹层支持真实文件选择（`<input type="file">`）、成果名称、备注、只读自动版本号；选择文件后立即显示真实文件名与精确字节数；弹层明示「不超过 20 MB」与「项目 JSON 导出与普通备份只保留附件登记信息；含附件备份包（ZIP）可携带文件本体」。带附件行显示原始文件名、字节数、上传人、待验收状态与「下载附件」；旧元数据行标注「仅元数据记录，无附件文件」且不显示下载按钮。下载通过认证 `fetch` 取 Blob，按服务端 `Content-Disposition` 中的 UTF-8 原始名保存并显示成功 toast。`viewer` 无「提交成果」入口但可下载；归档后隐藏上传入口、保留下载入口与全部历史版本。
- **接口验证 DF-01～DF-04**：`DF-01` multipart 真实上传、落盘字节一致、SHA-256、中文原名、自动版本 `v2`、版本元数据/备注/上传人及旧记录 `hasFile=false`；`DF-02` 旧版本永不被覆盖、显式版本/缺省名、`..`/反斜杠 basename、HTML 强制附件响应头、owner/member/viewer 独立下载 200 与非成员/不存在统一 404、非法上传不追加；`DF-03` 20 MB 上限 JSON 413 且无版本/无磁盘/无记录副作用、空/无文件 400、取消与归档写入屏障、归档后读下载保留；`DF-04` 上传仅一条 `create` 审计且含 SHA-256 不含正文、JSON/完整备份不含存储键与二进制但仍保留交付物元数据行、附件元数据表独立保留。`DF-01`～`DF-04` 已注册到 `scripts/verify-e2e.mjs`。
- **真实浏览器 UI-DELIVERABLE**：`scripts/e2e/ui-deliverable-checks.mjs` 已并入 `verify-e2e` 前端渲染组，覆盖 owner 真实选文件上传 v2 → 中文原名下载且逐字节一致 → member 追加 v3 → viewer 只读仍可下载 → 归档后只读、无提交入口、历史 3 行/下载保留 → 设置页 owner 下载含附件 ZIP 备份包 → 上传该 ZIP 从包恢复（toast 与跳转到新项目、原 owner 降为 member）→ 新项目「资料」标签列出 3 个交付物（2 个真实附件）→ 下载恢复后的附件且与原始字节一致、旧项目保持不变 → 820px 无横向溢出 → 零控制台异常；截图输出 `.runtime/shots/deliverable-<STAMP>-*.png`。含附件 ZIP 的后端边界由 `scripts/e2e/backup-package-checks.mjs` 的 `BP-01`～`BP-03` 覆盖（见 §13.6），也已注册 `verify-e2e`。全量最新结果 **189/189 PASS（FAIL 0 / SKIP 0）**，见 `docs/design/verification.md`。界面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.17 与设置页数据说明 §9.5。

## 26. 业务日期合法性校验（可靠性回归）

### 26.1 规则

- `CalendarDates.isValid(String value)` 是 HTTP 入口统一的 `YYYY-MM-DD` 日历日校验：先用 `^\d{4}-\d{2}-\d{2}$` 拒绝非四位数年月日或带时间/时区的值，再用 `LocalDate.parse`（`DateTimeFormatter.ISO_LOCAL_DATE`，严格日历）确认日期真实存在；`null` 与非字符串不由此函数放行。
- 合法值包括普通日期与真实闰日（`2024-02-29`、`2000-02-29`、`2028-02-29`）；不存在的日期（`2026-02-29`、`2026-02-30`、`2026-04-31`、`1900-02-29`、`2026-13-01`、`2026-00-10`）一律 `400 validation_error`，`details[{path,message}]` 中对应字段的 message 为「日期须为有效的 YYYY-MM-DD」。这是既有格式校验的收紧，不接受其他日期格式或时间部分。
- 仅校验显式提交的日期字段；`null` 仍按既有语义清空可空日期。本修复不新增 `startDate` 的项目排期/可开工日推导语义，只阻止不可能日期进入存储后被影响分析静默视为未排期。

### 26.2 覆盖入口

- `POST /api/projects`、`PATCH /api/projects/:projectId`：`startDate`、`dueDate`。
- `POST /api/items`、`PATCH /api/items/:itemId`、`POST /api/projects/:projectId/items`：`dueDate`（项目内嵌建事项与独立建事项共用 `CalendarDates`）。
- `POST /api/changes` 的 `items[].dueDate`（`ChangesController.parseItemPatch`）：非法日期随请求整体 `400 validation_error`，不创建变更申请；合法的闰日日期申请进入 pending 并在 `after.items[].after.dueDate` 中保留原值。当前变更 API 没有独立的 PATCH 编辑端点，不在此范围。
- `POST /api/discussions/:discussionId/convert`：`dueDate` 非法时 `400 validation_error` 且讨论仍保持未转换（`convertedItemId` 不变）；合法闰日可正常转事项并保留 `dueDate`。
- AI 抽取服务原有 `LocalDate.parse` 严格日期校验保持；`AuditLogService` 的查询时间参数不是业务日期字段，不在本次修改范围。

### 26.3 验证

- 单元测试 `server/src/test/java/com/hesio/common/CalendarDatesTest.java`（2 项，含合法闰年/非法日期边界）；
- HTTP 端到端 `scripts/e2e/date-checks.mjs` 的 `DATE-01`（已接入 `verify-e2e`）：项目创建/更新、独立事项创建/更新、项目嵌套创建事项、变更申请创建、讨论转事项的非法日期拒绝，逐项核对数据无副作用；合法闰日、`null` 清空与正常更新保持可用。

## 27. 账号安全：登录设备管理、撤销设备与修改密码

实现：`server/src/main/java/com/hesio/api/auth/AuthController.java`（三个账户级端点，复用 `SessionService`、`AuditService`、`AuthContext`）；前端 `web/src/api/auth.js`、`web/src/api/endpoints.js`、`web/src/views/SettingsView.vue`。测试：`scripts/e2e/account-checks.mjs`（`ACCT-01`、`ACCT-02`）与并入 `verify-e2e` 的真实浏览器 `scripts/e2e/ui-account-checks.mjs`（`UI-ACCOUNT`）。

### 27.1 登录设备列表

- **`GET /api/auth/sessions`**（需登录）：返回当前账号自己的、尚未过期的有效会话，按 `created_at DESC, id DESC` 排序，响应 `{ "items": [{ id, createdAt, expiresAt, ip, userAgent, current }] }`。`id` 是会话业务 ID（不是 Cookie 令牌）；`current` 仅当前请求所用会话为 `true`。不返回其他账号的会话，也不返回会话令牌、Cookie 值或令牌哈希。过期会话不会被列出，也不能经撤销端点删除；未登录 `401`。IP/User-Agent 取会话创建时的请求信息（可能为空）。

### 27.2 撤销其他设备

- **`DELETE /api/auth/sessions/:sessionId`**（需登录）：只能删除属于自己的、且 `expires_at > 当前时间` 的其他会话；成功 `204 No Content`，该设备后续携旧 Cookie 的请求认证失败。删除后写 `delete` 审计：`target_type=session`、`target_label=:sessionId`、名称「登录会话」、明细「主动撤销其他登录设备的会话」，不记录令牌。
- 会话不存在、已过期或属于他人统一 `404 session_not_found`（「登录设备不存在或已失效」），不泄露他人会话存在性。试图在此端点撤销当前请求所用会话返回 `409 current_session`（「不能在此处退出当前设备，请使用『退出登录』」）；结束当前设备仍走既有 `POST /api/auth/logout`。读取列表/撤销是账户级能力，不随项目归档冻结。

### 27.3 修改密码

- **`POST /api/auth/password`**（需登录，请求体 `{ currentPassword, newPassword }`，事务执行）：字段校验失败 `400 validation_error`，`details[{path,message}]`：`currentPassword` 空「请输入当前密码」、超过 100「当前密码过长」；`newPassword` 空「请输入新密码」、少于 6「新密码至少 6 位」、超过 100「新密码过长」。旧密码不匹配 `400 invalid_current_password`（「当前密码不正确」）；新旧明文相同 `400 password_unchanged`（「新密码不能与当前密码相同」）。
- 成功：将新密码以 BCrypt 哈希写回 `users.password_hash` 并更新 `updated_at`；删除该账号除当前会话外的全部会话（含其他设备的有效/过期会话），保留当前登录；写 `update` 审计：`target_type=user`、`target_label=username`、明细「修改登录密码，撤销其他设备会话 N 个」，不记录密码明文或哈希。响应 `{ "ok": true, "revokedOtherSessions": N }`；被撤销设备的旧 Cookie 立即失效，旧密码不能再登录，新密码可登录。`sessions` 行随用户删除而级联清理，不进入项目导出/备份。

### 27.4 前端交互与验证

- **登录与安全**：`SettingsView.vue` 的 `#settings-security` 面板加载 `GET /api/auth/sessions` 展示 `.sec-device` 卡片（当前设备/其他设备徽标、IP、签发与到期时间、浏览器友好名称）；非当前设备显示 `button[data-action="revoke-session"]`「退出该设备」，成功后 toast、重新拉取列表并移除被撤销设备，已失效设备不再可操作；当前设备不提供该按钮，改由「退出登录」结束。另有刷新设备、加载/错误/空态与内联错误提示；列表明文不含会话令牌。
- **修改密码弹层**：`data-action="open-password-dialog"` 打开 Teleport 到 body 的 `role="dialog" aria-modal="true"` 弹层（`data-dialog="change-password"`），含当前密码/新密码/确认密码三输入框（对应 `autocomplete`、`aria-invalid` 与字段错误提示），Esc 或背景点击可关闭（提交中禁用）。前端校验空值、100/6～100 长度、与旧密码相同、确认不一致；服务端 `invalid_current_password` / `password_unchanged` 及字段 details 映射到对应字段。成功后 toast 区分「密码已修改」与「密码已修改，已退出其他 N 台设备」，关层清空并刷新设备列表；当前会话保持登录。取消重开会清空字段和错误；390px 移动视口弹层内容可滚动、页面不横向溢出。
- **自动化**：`ACCT-01` 验证本人设备隔离、只返回有效会话、列表不含令牌、撤销后旧会话即时失效、当前会话受保护 `409`、他人/不存在 `404`、撤销写审计；`ACCT-02` 验证旧密码错误/字段校验/新旧相同、成功后旧密码失效、新密码可登录、其他会话全部撤销、当前会话保留、BCrypt 落库且审计不泄密。`UI-ACCOUNT` 已并入 `verify-e2e` 前端组：真实 Chrome 中由多个独立会话模拟其他设备，执行展示、退出其他设备、改密校验、服务端错误回显、成功改密、旧/新密码登录、刷新与 390px 移动视口，监控控制台/运行时异常，输出 `.runtime/shots/account-<STAMP>-*.png`（6 张）。全量 `node scripts/verify-e2e.mjs --local` 为 **189/189 PASS**，报告见 `docs/design/verification.md`；页面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.19。

## 28. 个人资料：姓名与邮箱自助更新

本轮不新增表或迁移。复用 `users.name`、`users.email`、`users.short_name`、`users.updated_at` 与 `audit_log`，为已登录人类用户补齐自助资料维护。

### 28.1 接口与校验

- **`PATCH /api/auth/me`**（需登录，仅当前人类账号）：请求体 JSON `{ name?, email? }`。仅 `name`、`email` 是允许的字段。匿名请求沿用全局 `401`；AI 等非人类账号返回 `403`（「仅人类账号可修改个人资料」）。请求体为空或不是允许字段集合时返回 `400 validation_error`，`details` 为 `[{ path, message }]`。任何未允许字段（如 `username`、`id`、`type`、`passwordHash`、`avatarColor`、`status`）一律报 path 为该字段、消息「该字段不支持修改，仅可修改姓名和邮箱」的明细；混合请求中只要有一项非法就整笔拒绝，不产生部分更新。
- **`name`**：必须是字符串，去除首尾空白后不能为空且长度 1～40 字符（原文按 trim 后计）；否则 `details` 的 path 为 `name`。空值或纯空白消息「请输入姓名」，超过 40 字符消息「姓名不能超过 40 个字符」。
- **`email`**：允许 `null` 或空字符串以清空；否则必须为字符串，去除首尾空白后校验格式与长度不超过 255。格式不合法或超长时 path 为 `email`，消息均为「邮箱格式不正确」。邮箱与其他账号的邮箱冲突时返回 `409 email_taken`（「邮箱已被注册」）；服务端按 trim 后的原文保存与比较，不转换大小写。合法 `name` 字段不产生任何 `name` 错误明细。

### 28.2 更新联动、幂等与审计

- 对通过校验的字段规范化（`name` trim；`email` trim，空值归一化为 `NULL`）。若规范化后的值与数据库现有值完全相同，返回 `200` 与当前用户 DTO，不执行 UPDATE、不写审计；空对象已在前一步被拒，不算无变化成功。
- 实际更新时写 `users.name`、`users.email`、`users.updated_at=Ids.nowIso()`；当姓名变化时同步 `users.short_name` 为新姓名首字符的大写形式（中文不变；英文字母转大写），不更新 `username`、`type`、`password_hash`、`avatar_color` 或角色。当前会话保持有效，不撤销任何设备。
- 成功响应 `{ "user": { id, username, name, email, type, avatarColor, ... , shortName, ... } }`，只返回本人 DTO，绝不包含密码哈希。变更邮箱后该地址成为新的登录凭据：新邮箱配原密码可登录，旧邮箱不再可用，原用户名仍可登录；邮箱清空后 `email` 返回 `null`，邮箱登录恒失败，用户名登录仍有效。
- 每次实际更新写一条 `audit_log`：`action=update`、`actor_id` 与 `target_id` 均为本人 user id、`target_type=user`、`target_label=username`，detail JSON 记录 `message: "更新个人资料"` 及 `before`/`after` 的 `name`、`email` 值；不记录密码或会话令牌。本接口不发送项目通知，也不改变项目成员/角色或归档状态。

### 28.3 前端交互与验证

- **设置页入口**：`SettingsView.vue` 的账号卡片底部 `.acc-foot-actions` 内新增 `data-action="open-profile"`「编辑资料」按钮（与「退出登录」并列）。点击打开 `.sec-dialog-backdrop` 内的 `.sec-dialog`：`data-dialog="edit-profile"`、`role="dialog"`、`aria-modal="true"`，标题「编辑个人资料」；姓名输入 `#profile-name`（`maxlength="40"`、`autocomplete="name"`），邮箱 `#profile-email`（`type="email"`、`maxlength="255"`、`autocomplete="email"`），下方提示「修改邮箱后将使用新邮箱登录，旧邮箱不再有效；留空表示清除邮箱。」及 `.sec-dialog-note` 的简称说明。打开时预填当前值并聚焦姓名框，Esc、右上角关闭按钮（`aria-label="关闭编辑个人资料"`）或点击遮罩可取消（保存中禁用）。取消按钮 `data-action="cancel-profile"`；提交 `data-action="submit-profile"`，按钮平时为「保存资料」，提交中禁用并显示「正在保存…」。
- **前端校验与反馈**：提交时在 `novalidate` 表单中由脚本校验：空姓名显示「请输入姓名」，超过 40 显示「姓名不能超过 40 个字符」；非空邮箱格式不合法或超过 255 显示「邮箱格式不正确（留空表示不填写邮箱）」。调用 `PATCH /api/auth/me`；`email_taken` 映射为邮箱字段错误「邮箱已被注册」并保留用户输入，字段级 `validation_error` 映射到相应输入框，其他错误显示在总错误区 `.sec-form-error`。取消或重开会恢复原值并清除错误。成功后关闭弹层、显示 toast「个人资料已更新」，并用更新响应刷新全局用户状态及账号卡片；清空邮箱后卡片显示「未填写」。若资料没有变化，提示「个人资料没有变化」并结束，不生成审计；浏览器导航/刷新后资料仍保持。
- **响应式与自动化**：390×844 下账号卡片与编辑弹层无横向溢出，弹层内容可滚动；1440 桌面与窄屏均由真实无头 Chrome 验证。后端 `scripts/e2e/profile-checks.mjs` 的 `PROF-01`/`PROF-02` 覆盖匿名、白名单拒绝、原子性、姓名/邮箱校验、邮箱冲突/清空/无变化、简称同步、新旧邮箱及用户名登录、审计与会话保持；前端 `scripts/e2e/ui-profile-checks.mjs` 的 `UI-PROFILE` 覆盖弹层预填、本地与服务端校验、取消重开、保存后刷新持久化、新邮箱登录、清空邮箱、移动端与零控制台异常并截图至 `.runtime/shots/profile-<STAMP>-*.png`。两项接入 `scripts/verify-e2e.mjs`，全量最新 **189/189 PASS**。

## 29. 项目日历 .ics 导出（第 7 轮）

项目成员可将未取消且有截止日的任务导出为 RFC 5545 日历文件，导入系统日历查看排期。此能力是只读的截止日期投影，不提供日历事件写回、双向同步、提醒推送或 iTIP 邀请。

### 29.1 接口、权限与参数

- `GET /api/projects/{projectId}/calendar.ics?scope=all|open`（`ProjectCalendarController`，无需请求体）。必须携带有效登录会话（`401`）；项目不存在返回 `404`；只有 owner、member、viewer 等可读项目成员可用，非成员返回 `403`。归档项目仍可导出，不因为归档而阻断只读日历；匿名与无权限成员均不返回日历内容。
- `scope` 可省略、为空或纯空白，均归一为 `all`；否则先去除前后空白并转小写，仅接受 `all` / `open`；任一其他值返回 `400 validation_error`（消息「不支持的日历范围：…（仅支持 all 或 open）」）。`all` 包含项目全部未取消状态；`open` 仅排除 `done`。取消状态 `cancelled` 在两种范围下都排除。
- 成功响应 `200 OK`，`Content-Type: text/calendar;charset=UTF-8`，`Content-Disposition: attachment; filename="hesio-calendar-<KEY>.ics"`，`Cache-Control: no-store`。`<KEY>` 由项目 key 将不在 `[A-Za-z0-9_-]` 的字符替换为 `_` 得到，结果为空时使用 `project`。接口无数据库写操作、不新增审计或通知。

### 29.2 数据范围、字段与排序

- 数据源为 `items` 左连接负责人 `users.name` 与阶段 `stages.name`，限定本项目的 `status <> 'cancelled'`。`scope=open` 额外跳过 `done`。只输出能通过 Java `LocalDate.parse` 的 ISO 截止日（`due_date` 去除首尾空白后解析）；`NULL`、空白或不可解析的日期被静默跳过，不导致整份导出失败。因此无截止日事项不会出现在 `VEVENT` 中，也不会写入全天占位事件。
- 事件按 `due_date IS NULL, due_date ASC, position ASC, code ASC` 排序（空日期虽在 SQL 中居前但会被跳过，因此实际输出为截止日升序，同日按事项看板位置、编号升序）。每项结束日期为截止日次日且为排他结束日期：`DTSTART;VALUE=DATE:<yyyyMMdd>`、`DTEND;VALUE=DATE:<截止日+1天>`，支持闰年及跨月/跨年。
- `VCALENDAR` 固定行：`BEGIN:VCALENDAR`、`VERSION:2.0`、`PRODID:-//Hesio//Project Calendar//ZH-CN`、`CALSCALE:GREGORIAN`、`METHOD:PUBLISH`、`X-WR-CALNAME:<项目名，经文本转义；空名回退 Hesio 项目>`，最后 `END:VCALENDAR`。空项目仍返回合法 VCALENDAR 外壳，无 VEVENT。
- 每个 `VEVENT` 固定字段：`UID:hesio-item-<itemId>@hesio.local`；`DTSTAMP:<生成时的 UTC 秒级时间 yyyyMMdd'T'HHmmss'Z'>`（同一次响应内所有事件相同）；`DTSTART;VALUE=DATE` / `DTEND;VALUE=DATE` 如上；`SUMMARY:<编号> · <标题>`；`DESCRIPTION` 由换行连接的详情文本——始终含「状态：<中文状态>」「类型：<中文类型>」，负责人存在时加「负责人：<姓名>」、阶段存在时加「阶段：<名称>」；正文 trim 后非空时追加空行与正文；`X-HESIO-STATUS:<原始状态>`（`draft/todo/doing/review/done`）；`STATUS:CONFIRMED`。状态中文映射为草稿/待办/进行中/待验收/已完成；类型映射为任务/里程碑/决策。
- TEXT 值转义按 RFC 5545：`\` → `\\`、`;` → `\;`、`,` → `\,`、换行（先规范化 CRLF/CR 为 LF）→ 字面量 `\n`；其余控制字符删除，TAB 保留。每行把输入按 Unicode 码点整体切分折行：第一物理行≤75 个 UTF-8 字节，续行以单个空格开头且整行（含该空格）≤75 字节，连续折行时上下文最多 74 字节；不拆分多字节字符或代理对，不在值中引入额外运输换行。所有内容行以 CRLF 结尾。

### 29.3 前端交互与验证

- 设置页 `web/src/views/SettingsView.vue`「数据导出、备份与恢复」面板在 `.data-export-csv` 之后、完整备份按钮之前新增 `.data-export-calendar`（`type="button"`）：「导出项目日历（.ics）」，标题提示按事项截止日期导出 RFC 5545 并排除已取消事项。按钮在无项目或任何数据操作进行中禁用；点击时 `dataBusy='calendar'`，文案变「正在生成日历…」，并调用 `downloadProjectCalendar(project.id)` 取 Blob（成功才触发浏览器下载），随后 `triggerBrowserDownload`，文件名优先采用服务端响应名，回退 `hesio-calendar-<项目名片段>.ics`。成功 toast「已导出项目日历（.ics），可导入到日历应用」；失败 `notifyError` 显示服务端可读消息，`finally` 恢复按钮。
- 日历导出不改变现有角色文案或备份限制：owner 可导出 JSON/CSV、备份、附件包与日历；member/viewer 的 `.data-backup` 与 `.data-backup-package` 仍禁用，但 CSV 与日历可用。切换项目只刷新面板数据；不新增路由、不在前端持久化任何日历数据。日历请求的忙碌状态与现有导出/备份/恢复共用互斥，防止并发写下载。
- 后端验证 `scripts/e2e/calendar-checks.mjs`：`CAL-01` 用含特殊字符（分号、逗号、反斜杠、换行、中文、超长标题）的任务、里程碑、闰日与取消/无截止日事项校验外壳、转义、折行字节数、次日 DTEND、过滤、排序及 `scope=open` 差异；`CAL-02` 覆盖匿名 401、非成员 403、member/viewer 200、不存在项目 404、非法 scope 400、归档项目仍可导出、空项目无 VEVENT。`CAL-01`/`CAL-02` 已注册进 `scripts/verify-e2e.mjs` 的「项目日历导出（第 7 轮）」组。
- 浏览器验证 `scripts/e2e/ui-calendar-checks.mjs` 的 `UI-CALENDAR`：真实无头 Chrome 分别以 owner、member、viewer 登录 `/settings` 选择该随机项目后点击 `.data-export-calendar`，通过 CDP 下载目录读取真实 `.ics`（3 个未取消且有截止日事件、CRLF、日期与标题及 UID、取消项排除）；同时验证按钮在 CSV 之后、可见可用、忙碌态文案与恢复、成功 toast、成员/只读成员的备份按钮仍禁用、console/runtime 无异常，截图 `.runtime/shots/calendar-<STAMP>-*.png`。最终 `node scripts/verify-e2e.mjs --local` 计入 2 项 API 与 1 项浏览器检查后为 **189/189 PASS（SKIP 0）**。

## 30. 事项阻塞的解除条件与解除依据（第 8 轮）

登记阻塞时，写角色可以补充说明「满足什么条件才能解除」；之后解除该阻塞必须填写「解除依据」并留在审计中。它把过去只能直接清掉阻塞标志的动作，扩展为可解释、可追溯的放行记录；旧客户端登记的无条件阻塞与旧 DELETE 解除仍有兼容边界。

### 30.1 数据模型与兼容迁移

- `items` 增加可空列 `block_release_condition TEXT`，位于既有 `blocked`、`block_reason`、`waiting_on` 之后。`schema.sql` 的全新库包含该列；`DatabaseInitializer` 对旧库按 `information_schema.COLUMNS` 检查缺列后幂等 `ALTER TABLE`，无需重建数据库。
- 事项 DTO（详情、列表等 `toItemDto` 产物）增加 `releaseCondition`：仅当 `blocked` 为真且登记了条件时返回该字符串；未阻塞或旧式无条件阻塞返回 `null`。`GET /api/items/:itemId` 的阻塞块也要能读到这个字段；影响分析的阻塞节点同样返回 `releaseCondition`（非阻塞为 `null`），使前端不需猜测。
- 项目 JSON 与完整备份的 `data.items[]` 是数据库原始行，携带 `block_release_condition`（列名，不是 camelCase DTO 键）。CSV 导出列保持不变，仍只输出「是否阻塞」「阻塞原因」等，**不新增解除条件列**。恢复时 `INSERT items` 原样写回该列，保留已阻塞状态与门槛；恢复不会自动解除阻塞、不会伪造依据审计。

### 30.2 新接口、字段校验与旧接口边界

- **登记**：`POST /api/items/{itemId}/block` 请求体在原有 `reason`（必填）、`waitingOn`（可选）之外支持可选字符串 `releaseCondition`。字符串去首尾空白；缺省、`null`、空串或纯空白均存为 `NULL`；超过 1000 字符返回 `400 validation_error`（`details.path = "releaseCondition"`）。`reason` 规则、权限与已阻塞/取消等冲突行为不变。登记成功响应中的 `releaseCondition` 为规范化后的条件或 `null`。
- **解除（新）**：`POST /api/items/{itemId}/unblock`，请求 JSON `{ "evidence": "..." }`。`evidence` 必填字符串（缺失、类型错误、空串或纯空白都拒绝），去首尾空白后须为 1～1000 字符；失败返回 `400 validation_error`（`details.path = "evidence"`）。阻塞不存在/当前未阻塞返回 `409`（「事项当前未被阻塞」）。使用 owner/member 写角色；viewer、非成员 `403`，匿名 `401`；已取消等非法流转遵循原有生命周期/归档冲突响应。无论当前阻塞是否有 `releaseCondition`，POST 一律要求依据，不走旧兼容分支。
- **解除（旧客户端兼容）**：`DELETE /api/items/{itemId}/block` 保持原路径与成功响应 DTO。若当前阻塞的 `block_release_condition` 为非空字符串，则返回 `409 release_evidence_required`（消息「该阻塞登记了解除条件，请填写解除依据后再解除」）且无任何写入；如果阻塞是旧式无/空白条件，则保持旧行为直接解除。删除不产生依据，只保留 `extra=null` 的审计。前端不再调用 DELETE；它只用于既有客户端/脚本兼容。
- 成功解除（两种入口）在事务内清空 `blocked=0`、`block_reason=NULL`、`waiting_on=NULL`、`block_release_condition=NULL` 并刷新 `updated_at`；**不改变事项 status**。随后发出既有 `blocked` 通知「阻塞已解除：<编号>」，正文只写谁解除了哪个事项，不包含解除依据。对已未阻塞事项调用新或旧解除均返回冲突，不重复写审计或通知。

### 30.3 审计与事件副作用

- 登记仍写 `audit_log.action='block'`、消息「登记阻塞」的差异审计；`after` 除 `blocked/blockReason/waitingOn/status` 外新增 `releaseCondition`（规范化后的值或 null）；解除写 `action='update'`、消息「解除阻塞」，`before/after` 含 `blocked`、`blockReason`、`waitingOn`、`releaseCondition` 与状态。两种解除都把本次经过去空白校验的 `evidence` 放入本次审计的 `extra.releaseEvidence`（长度 1～1000 的字符串）；旧式无条件解除 `extra=null`。审计记录不可变，`GET /api/audit?...` 按其原有过滤分页可见；依据没有被放到事项可编辑字段、项目备份或通知中。
- 取消/重开等原生命周期清理语句同步把 `block_release_condition` 置 `NULL`，防止重新打开后残留旧条件；备份恢复保留旧条件场景已在 §30.1 说明。项目成员或负责人被移出、角色降级等不会改变已经写入的审计。

### 30.4 前端交互与验证

- `web/src/api/items.js` 增加/使用 `unblockItem(itemId, evidence)`（POST JSON，而非 DELETE）；`endpoints.js` 的 `items.unblock` 指向 `/items/:id/unblock`。详情页 `ItemDetailView.vue`：登记阻塞表单的「解除条件（必填）」textarea/输入、可空说明及前端缺失/超长提示；阻塞卡 `.bc-release` 与 `.bc-release--missing` 展示条件值或「登记时未填写解除条件」，只读成员也能看到。拥有写权限时点击解除按钮先打开 `aria-label="解除阻塞"` 的确认弹层，显示当前条件并收集「解除依据（必填）」（`.unblock-evidence`，maxlength 1000）；缺值在前端拦截并显示「请填写解除依据」，确认成功 toast「阻塞已解除」并刷新。已取消、只读/归档等场景沿用现有禁用策略。测试可用的稳定 class：`.block-release-condition`、`.unblock-evidence`、`.bc-release`。
- 自动化后端 `scripts/e2e/block-release-checks.mjs`（4 项，组「第 8 轮阻塞解除条件与依据」）注册到 `verify-e2e`：`BR-01` 登记入参规范/裁剪/必填/1000 字边界、DTO/列表/影响分析回显、写角色与只读隔离；`BR-02` 旧 DELETE 对有条件阻塞 `409 release_evidence_required`、POST 依据必填/长度/权限/当前未阻塞冲突、成功清除条件并写审计 `extra.releaseEvidence` 与不泄露到通知；`BR-03` 项目备份原样携带条件到新项目，恢复后仍不能无依据解除、可凭依据解除；`BR-04` 无/空白条件旧式阻塞 DELETE 兼容、1000 字边界与无法解除的重复冲突、取消/重开清除条件，以及旧客户端与数据关闭快照一致。
- 浏览器 `scripts/e2e/ui-block-release-checks.mjs`（`UI-BLOCK-RELEASE`，并入 `verify-e2e` 前端组）真实无头 Chrome：登记带条件阻塞时双必填与报错、详情阻塞卡展示解除条件与等待对象；填写依据解除成功与 toast；旧式无条件阻塞显示 `bc-release--missing` 缺失提示，界面同样只走带依据的解除弹层（不调用旧 DELETE）；viewer 无写按钮/无入口且无控制台运行时异常，截图 `.runtime/shots/block-release-<STAMP>-*.png`。
- 全量 `node scripts/verify-e2e.mjs --local`（含构建）为 **189/189 PASS（FAIL 0 / SKIP 0）**。若加 `--skip-build`，两项构建检查记为 SKIP，即 189 项中 PASS 187 / SKIP 2；本文与 README 中历史轮次的总数已同步到当前 189 项口径，具体运行模式以 `docs/design/verification.md` 最新报告为准。界面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.22；README 范围为更新后的第 8 轮章节。

## 31. 事项列表批量编辑（第 9 轮）

在原有列表视图和单条 `PATCH /api/items/:itemId` 之上，为项目写角色增加一次修改多个事项的部分字段的能力。它不是导入、批量删除或任意字段脚本：只支持负责人、验收人、阶段、截止日期四项，且在一次数据库事务中整批成功或整批回滚。

### 31.1 端点与请求 / 响应

- `PATCH /api/items/batch`（owner/member；viewer 与非成员 `403`，匿名 `401`）。请求为 JSON，顶层仅允许 `itemIds`、`changes`，不得携带其它键（未知键 `400 validation_error`，`details.path` 为该键，说明「批量编辑不支持该字段」）。
- `itemIds` 必填且为非空数组，最多 50 个 ID；每一项去首尾空白后须为非空、长度 ≤64 的字符串，同一 ID 不可重复，否则分别定位到 `itemIds` 或 `itemIds[i]` 返回 `400 validation_error`。空数组提示「必须选择至少一个事项」；超过上限提示「一次最多批量修改 50 个事项」。服务端不会静默合并重复 ID，也不接受跨项目或空变化。
- `changes` 必须是对象且至少一项，键仅允许 `ownerId`、`reviewerId`、`stageId`、`dueDate`（未知键在 `changes.<键>` 报错「批量编辑不支持该字段」；空对象提示「至少选择一个要修改的字段」）。请求体完全未提供或格式非对象时同样返回 `400 validation_error`。
- 四个字段沿用单条更新的字段规则、规范化与引用校验：`ownerId` 不可为空，必须是当前项目有效成员；`reviewerId` 必须是可选的当前项目成员，传 `null` 清空、省略表示不改；`stageId` 必须属于当前项目有效阶段，传 `null` 清空阶段、省略不改；`dueDate` 传 `null` 清空、省略不改，非空时须为合法公历 `YYYY-MM-DD`（含闰年等，不能是空串或非日期文本）。非法类型、空串、未知成员/阶段、越界长度及重复的数组 ID 等 12 类校验均返回 `400 validation_error`，且整个请求不会落库。空字段字符串不允许用来代替 `null` 清空。
- 成功返回 `200` 与 `{ "updatedCount": <整数>, "items": [ <ItemDTO>, ... ] }`：`updatedCount` 为本次实际处理的事项数，`items` 按 `itemIds` 的请求顺序返回更新后的完整事项读模型（包含既有 `parentId/children` 等 DTO 字段、`updatedAt`、负责人/验收人/阶段/截止日期）。响应不包装为分页，不返回审计正文。

### 31.2 权限、原子性与副作用

- 目标事项逐个由现有写权限入口读取校验：必须是存在的项目事项且当前用户具有写角色。匿名 `401`，viewer/非成员 `403`，任一不存在的 ID `404`（沿用既有目标不存在语义）；不存在的 ID 与越权目标都不会修改任何其它事项。普通只读边界沿用该入口，归档项目仍受既有归档只读约束。服务端不允许用批量接口绕过单条更新的成员管理、阶段归属、日期合法性或状态限制。
- 已取消的终态只读事项按单条更新规则拒绝：整个批次返回 `409 invalid_transition`，**不是跳过该项**（本轮未把已完成状态另列为批量禁止项，沿用单条更新规则）。一个批次中间某事项失败时事务回滚：此前的负责人/验收人/阶段/日期、`updated_at`、审计与指派通知都不存在变化，错误仍指向触发拒绝的事项（批量请求不返回部分成功结果）。
- 服务层 `batchUpdateItems` 标 `@Transactional`，按请求顺序对每个目标事项复用单条 `updateItem` 的更新行为与审计，再次从原负责人变化判断指派通知。每个目标事项各写一条 `audit_log.action='update'`（`target_type='item'`、事项 code/标题、操作者、IP、`before/after` 差异，说明为「更新事项」）；只有该事项的负责人**实际变化**才给新负责人写一条事项指派通知，旧负责人也按单条逻辑获知。负责人未变（含同批清空验收人/阶段/截止日期，或新负责人等于原负责人）不会重复发指派通知；不同事项原本负责人不同时，每个通知的收件人均取各自事项的新负责人。
- 不存在新表、新列或迁移：仍使用 `items`、既有 `audit_log`、`notifications`。`updated_at` 对实际更新的事项写入时间（单条更新语义），没有自动改标题、优先级、状态、验收进度或依赖；不触发计划版本/变更审批，也不替代因取消导致的依赖处置。此接口是 HTTP 同步调用，不引入异步批处理、实时推送或新存储。

### 31.3 前端交互（ListView.vue）

- 仅在项目写角色且列表有可见事项时渲染 `.lv-batch-bar` 批量条、表头全选和行首复选框；viewer/归档只读无勾选框、无「批量编辑」入口。批量条显示 `已选择 N / M 项`（M 为当前列表可编辑事项数），未选时「批量编辑」按钮禁用，并提示已取消事项不可批量编辑。表头全选只覆盖当前列表可见且可编辑的事项，已取消事项复选框为 `disabled`；切换筛选、排序或重新加载后，不再可见/不可编辑的选择被自动清理，不可对隐藏项偷偷提交。
- 勾选后点击「批量编辑」打开弹窗：`role="dialog"`、`aria-modal="true"`、有标题并在打开后把焦点移入弹层。四个字段默认均为不修改；「负责人」列出项目成员，**没有清空负责人选项**；「验收人」「阶段」可选择成员/阶段或「清空验收人」「清空阶段（未分阶段）」；「截止日期」可选「不修改截止日期」「清空截止日期」「设为新截止日期」，选后者才出现 type=date 的「新截止日期」输入框。输入控件带 `aria-label` 如「批量修改负责人」「批量修改验收人」「批量修改阶段」「批量修改截止日期方式」「新的截止日期」；提交按钮 `.lv-batch-submit`，关闭按钮 `aria-label="关闭批量编辑"`，弹层/遮罩 `.lv-batch-modal`/`.lv-batch-mask`。
- `buildBatchChanges()` 把清空项转成 JSON `null`、其它项仅在非空时装入 `changes`，未选任何项提示「请至少选择一项要修改的字段」并保持弹层不提交；日期设为新日期但留空提示「请选择新的截止日期」。成功后关闭弹层、重新拉取列表并显示 `role="status"` 的 `.lv-batch-notice`「已批量更新 N 个事项」；服务端错误（如 409 包含「已取消」）显示在 `role="alert"` 的 `.lv-batch-error` 内，弹层保持打开，可能在修正/取消前重复提交，期间 `submitting` 禁用按钮与输入以免重复请求。空提交或错误状态不清空已选。
- **真实缺陷修复**：`web/src/styles/base.css` 的全局 `appearance: none` 重置会让原生 `input[type=checkbox]` 呈现为没有勾号/空框的普通方块，新增列表选择列后实际截图中完全看不出复选框。已在 `ListView.vue` 的 `.lv-check` 显式恢复 `appearance: auto`（含 `-webkit-appearance` 兼容），保持 14px 原生控件并让已选/未选/表头半选可见。此项不是测试豁免：脚本增加 `getComputedStyle(...).appearance === 'auto'` 及 14px 尺寸的可视回归断言；同时 `UI-LIST` 的表头期望由 8 列更新为含空白选择列的 9 列。

### 31.4 自动化与验证

- 后端契约 `scripts/e2e/batch-edit-checks.mjs`（组「FR-01 批量编辑」）已注册进 `verify-e2e`：`BE-01` 用真实 member 对两事项批量改负责人/验收人/阶段/截止日期，验证未选字段与未选事项不变、每项恰好一条 update 审计（操作者/IP/差异）及各自新负责人收到一条指派通知；`BE-02` 覆盖缺失/错误类型/重复/空串/越界/非法引用/日期等 12 类参数与 51 项上限均为 `400 validation_error` 并定位字段、原事项不变；`BE-03` viewer/非成员匿名隔离与不存在 ID 的 404、不泄漏他人事项/不改审计；`BE-04` [丁, 已取消事项, 戊] 批次 `409 invalid_transition` 整批回滚，先处理的丁与戊也不留负责人/日期/审计/通知副作用；`BE-05` owner 同批将甲/乙的验收人、阶段、截止日期置空并保留负责人不变，验证可空语义、不重复指派通知与审计继续追加。
- 真实浏览器 `scripts/e2e/ui-batch-edit-checks.mjs`（`UI-BATCH-EDIT`，已并入 `verify-e2e` 前端渲染组）独立创建随机项目与账号，用无头 Chrome 验证表头/行复选框可见且已取消项禁选、初始 `0/3` 计数、全选只选 2 个可编辑项、打开弹层焦点与 `role="dialog"`、未选字段/空日期前端拦截并弹层不关闭、owner 提交后行与 API 更新及成功 toast、未操作丙不变；再在弹层打开期间由 API 取消乙后提交，看到含「已取消」错误且弹层保持打开，甲截止日期保持上一轮值并核对 API 证明整批回滚；刷新后乙仍禁选、表头全选仅取剩余可编辑项；viewer 无批量条/无 checkbox/无弹层、浏览器无控制台异常。证据截图 `.runtime/shots/batch-edit-<STAMP>-*.png`（selected/filled/updated/server-error；STAMP 代表当次运行标识）。截图检查还发现了 `.lv-check` 视觉问题（已在上节修复并重新构建、复跑）。
- 全量 `node scripts/verify-e2e.mjs --local`（含构建）为 **189/189 PASS（FAIL 0 / SKIP 0）**；`--skip-build` 模式为 **PASS 187 / FAIL 0 / SKIP 2**（2 项 skip 为跳过构建项），两种口径的失败数均为 0。本轮总记为第 9 轮，API 见本节，UI 细节见 `docs/design/Hesio-UI原型设计说明.md` §9.23，README 有新章节与范围边界；此前兼容的「等待谁」等旧字段/客户端规则没有改变。

## 32. 操作审计的筛选词表、时间边界与 CSV 导出（第 10 轮）

操作审计原本已有 `GET /api/audit` 和遗留项目级列表，但动作白名单与数据库的 `audit_log.action` 约束脱节，`delete`、`cancel`、`reopen` 等合法动作无法筛选；时间过滤只是对 UTC 字符串做原样比较，既没有严格日历日校验，也会把不同时区偏移的同一时刻当作不同文本。本轮在不改表、不改写审计数据、不新增写操作的前提下修复筛选并新增只读导出。

### 32.1 统一动作词表与非法值

- `AuditLogService.AUDIT_ACTIONS` 是唯一的规范动作列表，顺序为 `create`、`update`、`delete`、`accept`、`reject`、`approve`、`block`、`cancel`、`reopen`、`archive`、`login`、`logout`，与数据库 CHECK 约束对齐。中文标签分别在 `AuditLogService.ACTION_LABELS`（导出用）和前端 `AuditView.vue` 的 `ACTION_META` 维护：例如 `delete→删除`、`cancel→取消事项`、`reopen→重开事项`、`accept→验收通过`、`reject→验收驳回`、`block→登记阻塞`、`archive→归档`。
- `GET /api/audit`、`GET /api/audit/export` 与遗留 `GET /api/projects/{projectId}/audit-logs` 均接受上述 12 个动作筛选；`action` 省略或为空表示全部。非词表值统一返回 `400 validation_error`，`details` 中 `path=action` 的 message 形如 `Invalid option: expected one of "create"|...|"logout"`；错误先于查询，因此不会泄露任何记录。`GET /api/projects/{projectId}/audit-logs` 只把原来的枚举校验替换为共享词表，路径、响应形状和权限没有改变。
- 读取范围沿用原审计接口：必须已登录（匿名 `401 unauthorized`）；`project` 存在时经 `ProjectAccessService.requireProjectAccess(..., ["owner"])`，因此非该项目的 owner（包括 member、viewer 与局外人）为 `403 forbidden`，不存在项目仍为 `404`；`project` 省略时查询 `AuditLogService.ownedProjectIds(currentUser)` 即当前用户为负责人的项目，不会因不传项目扩大范围。`project=""` 空串仍为 `400 validation_error`（`details.path=project`）。

### 32.2 严格日历日与真实时刻边界

- `from`、`to` 均可选。对 `^\d{4}-\d{2}-\d{2}$` 的纯日期，先由 `CalendarDates.isValid` 严格校验真实公历日（`LocalDate.parse`），`2026-02-30`、`2026-13-01`、`2026-00-10`、`2025-02-29` 等返回 `400 validation_error`；合法闰日（如 `2024-02-29`）接受。纯日期继续沿用既有语义：`from` 为 `substr(a.created_at,1,10) >= ?`，`to` 为 `substr(a.created_at,1,10) <= ?`，即 UTC 日期字符串的闭区间，不把纯日期当作本地午夜转换。
- 非纯日期的时间边界经 `utcBoundary(raw, 错误消息)` 解析并规范为 `AuditLogsService.UTC_MILLIS`（`DateTimeFormatterBuilder.appendInstant(3)`，即 UTC 毫秒，形如 `2026-12-17T01:23:45.678Z`）再与 `audit_log.created_at` 做 `>=` / `<=` 字符串比较。尝试顺序为 `Instant.parse`（`...Z` 或带偏移）、`OffsetDateTime.parse`（`+08:00`）、无偏移的 `LocalDateTime.parse`（按 UTC），以及 `yyyy-MM-dd HH:mm`、`yyyy-MM-dd HH:mm:ss`、`yyyy-MM-dd HH:mm:ss.SSS`（按 UTC）。同一时刻的 `Z` 与 `+08:00` 写法等价；`createdAt±1ms` 作为边界能正确包含/排除对应记录；无法解析的值分别返回 `400 validation_error`，消息为「起始时间格式不正确」或「结束时间格式不正确」。`from` 晚于 `to` 不做额外校验，自然得到空结果。
- 过滤条件在 `AuditLogService.buildQuery` 统一构造，`GET /api/audit` 的分页计数/列表和 `GET /api/audit/export` 共用它。`actor` 去首尾空白后按 `a.actor_id = ? OR a.actor_name LIKE '%'+?+'%'` 匹配，空串视为未筛选。列表排序仍为 `created_at DESC, id DESC`，`page` 默认 1、`pageSize` 默认 20 最大 100；导出没有分页参数，返回全部命中且同序。

### 32.3 `GET /api/audit/export` 响应契约

- 端点：`GET /api/audit/export`（`AuditLogController.export`），查询参数只读取 `project`、`actor`、`action`、`from`、`to`；不接受或忽略 `page`/`pageSize`，也不受列表单页 100 条上限限制。成功返回 `200`、`Content-Type: text/csv;charset=UTF-8`；按 UTF-8 编码的字符串最前含 BOM（`\uFEFF`），行结束为 CRLF。响应头包含 `Content-Disposition: attachment; filename="hesio-audit.csv"` 与 `X-Content-Type-Options: nosniff`；成功导出不写审计、不更新任何表，也没有新表/列/迁移。
- 表头固定 11 列且顺序为：`记录ID`、`时间（UTC）`、`操作人`、`操作类型`、`动作代码`、`对象类型`、`对象ID`、`对象`、`项目ID`、`来源IP`、`详情`。数据每行对应一条 `audit_log`：ID 原值；时间为存储的 UTC 字符串；操作人取当前 `users.name`，无对应用户时回退 `actor_name`；操作类型为中文标签（未知代码回退代码本身）；动作代码为原始英文；对象类型/对象ID/对象标签（即 DTO 的 `targetLabel`）、项目ID、IP、`detail` 原文各占一列。null 输出为空单元；不输出 `before/after` 等对象字段，也不追加密钥或令牌。
- 每个单元格由 `csvCell` 处理：先对首字符为 `=`、`+`、`-`、`@`、TAB、CR 的文本前置单引号 `'` 以中和电子表格公式（对显示姓名等用户可控文本同样生效）；若随后含逗号、双引号、LF 或 CR，则用 RFC 4180 双引号包裹并把内部双引号翻倍。空项目/无匹配查询返回仅含 BOM 和表头的合法 CSV；不返回 `204`。错误响应不是 CSV：未登录 `401` JSON；非 owner `403 forbidden` 且无附件头、无表头；非法 action/from/to 等为 `400 validation_error` JSON。
- 前端 `web/src/api/audit.js` 的 `downloadAuditCsv(filters)` 用 `fetch` 携带 Cookie 调用 `endpoints.auditExport`（`/audit/export`），读取 Blob 与 `Content-Disposition` 文件名（缺省 `hesio-audit.csv`）；非 2xx 时解析 JSON `error` 并抛同形 `ApiError`（带 `status/code/details`），由页面 toast 展示。`listAuditLogs` 与 `downloadAuditCsv` 共用参数构造，导出不混入 `page/pageSize`。

### 32.4 前端交互与验证

- `AuditView.vue` 继续复用 `/audit` 路由（无新路由/新页面）。`ACTION_META` 补齐 12 类及中文标签，动作 `<select>` 由它生成选项，表格 `.td-act` 对 `cancel/reopen` 等使用 `is-key` 强调并显示中文，不再露出英文代码。顶部统计改为 `筛选结果=total`、`本页记录=logs.length`、`页码=page/pageCount`、`操作类型=当前动作标签或全部`；剔除原先不实的 180 天保留期提示，副标题改为「可按操作类型、操作人与本地日期筛选并导出，项目归档后历史内容仍可检索」。
- 筛选区的起始/结束 `<input type="date" class="f-input f-date">` 是浏览器本地日期；`localBoundaryIso(dateText, endOfDay)` 用 `new Date(`${dateText}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`)` 按本地时区构造，再 `toISOString()` 发送 UTC 精确时刻，所以用户选择的本地一天包含当天全部本地记录。`buildFilters()` 输出 `project/actor/action/from/to`，被 `buildQuery()`（列表分页）和 `downloadAuditCsv(buildFilters())` 共用；点击「应用筛选」时重置 `page=1`、加载并 `router.replace` 保留 `project` 查询；「重置」清空全部筛选并重新加载。
- 页头按钮顺序/语义：`button[data-action="export-audit-page"]`「导出本页 CSV」只把当前 `logs`（最多 20 条）生成七列：时间、操作人、操作、对象、项目、来源 IP、详情；时间为本地 `zh-CN` 显示格式，操作人无则「系统」，动作显示中文；每格加引号并双写内部引号，前置单引号防御公式（包括 `-`），文件带 BOM、CRLF，浏览器下载名 `审计日志-YYYY-MM-DD.csv`，成功 toast「已导出当前页审计日志」。它在 `loading || !logs.length || exportingAll` 时禁用，若被直接调用且为空则提示「当前没有可导出的审计记录」。
- `button[data-action="export-audit-all"]`「导出全部筛选结果」调用服务端端点导出全部匹配记录（不受当前页限制）；请求期间文案「正在导出…」、设置 `exportingAll` 并使两个导出按钮禁用，成功 toast「已导出当前筛选条件下的全部审计日志」，失败通过 `notifyError` 展示服务端消息，`finally` 恢复。按钮在 `loading || exportingAll || !total` 时禁用。导出不受分页切换影响；页面没有客户端的无筛选导出或绕过 owner 权限的路径。
- 真实浏览器中只读成员直接打开 `/audit?project=...`：加载列表收到 `403`，表格显示错误态「当前项目角色无权执行此操作」，无数据行；「导出本页 CSV」「导出全部筛选结果」均 `disabled`，失败请求不会下载文件，页面无 console/runtime 异常。仅 owner 可在下拉看到自己的项目。
- 自动化：`scripts/e2e/audit-checks.mjs`（组「操作审计筛选与导出（第 10 轮）」）的 `AU-01` 验证 12 个动作在 `/audit` 与遗留项目级接口均 `200` 且只含匹配 `action`，真实生成 `create/update×104/delete/cancel/reopen` 记录，非法 action 为 400 且详情列全词表；`AU-02` 用真实 delete 审计行的 `createdAt` 验证精确毫秒闭区间、`+08:00` 同一时刻、±1ms 排除，以及 `2026-02-30`、`2026-13-01`、`2026-00-10`、`not-a-date`、`2025-02-29` 均 400；`AU-03` 产生 >100 条 update 审计（列表单页最多 100）并验证导出跨页全量、头 11 列/action 标签/排序、BOM 与 RFC4180、含 `=+`、引号与逗号的 owner 显示姓名被中和且解析回单格、组合过滤与 `/audit.total` 一致、未指定 project 仅含本人 owner 项目；`AU-04` 验证匿名401、viewer403无附件头/无表头、非法 action 与日期400、viewer 列表仍403。全部已注册 `verify-e2e`。
- 浏览器：`scripts/e2e/ui-audit-checks.mjs` 的 `UI-AUDIT` 已并入 `verify-e2e` 前端渲染组，使用真实无头 Chrome 和 CDP 下载目录，在随机 owner/viewer、项目和事项夹具上验证 12 类动作选项、`cancel` 与 `reopen` 真实筛选/徽标、`update` 跨两页时总数/本页/页码、本地 `to=昨天` 排除今天和 `from=今天` 包含今天、真实点击下载本页 CSV 仅 20 行加 7 列头，以及「导出全部筛选结果」为筛选总数、11 列表头、带 BOM、跨页全量；再以 viewer 直接访问确认仅有无权错误态、两个导出按钮禁用、无控制台/运行时异常。截图输出 `.runtime/shots/audit-ui-<STAMP>-*.png`（owner 初始/筛选/下载与 viewer 无权态）。
- 本轮全量 `node scripts/verify-e2e.mjs --local`（含构建）为 **189/189 PASS**，结果见 `docs/design/verification.md`；界面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.24，README 有第 10 轮章节与范围边界。此前 API 的其它端点、数据库结构、审计不可变性与权限范围均未改变；本轮没有新增迁移、没有修改审计历史数据。

## 33. 客户端贡献复盘 CSV 的公式中和（第 11 轮，2026-12-17）

此轮不新增或修改 HTTP 端点、请求/响应字段、数据库表或权限；沿用 §15 的贡献确认接口。修复发生在浏览器生成的复盘 CSV。

- **根因**：`ContributionView.vue` 的导出只对每个单元格加双引号并双写内部引号。RFC 4180 转义只保证分列与还原文本，不能阻止 Excel/WPS 把以 `=`、`+`、`-`、`@`、TAB 或 CR 开头的单元格解释为公式；负责人、成员、项目名、标题、摘要、异议/确认备注、佐证与提交人等列都可能含有用户控制的触发字符。既有 `UI-CONTRIB` 对 BOM、14 列表头、两行记录及 API 通知的验证不足以覆盖此安全边界。
- **共享实现**：`web/src/utils/csv.js` 导出纯函数 `csvCell(value)`、`csvText(rows)`。`csvCell` 对 `String(value ?? '')` 在首字符命中 `/^[=+\-@\t\r]/` 时前置 `'`，随后按 RFC 4180 将整个值用双引号包裹并翻倍内部双引号；`csvText` 逐行 `map(csvCell).join(',')` 并用 CRLF 连接行。`ContributionView.vue`（复盘 14 列）与 `AuditView.vue`（审计本页 7 列）共同调用 `csvText`；全量审计 CSV 仍由服务端按 §32 的同等规则生成。
- **不变式**：复盘文件名 `贡献确认-<项目名||项目>.csv`、UTF-8 BOM、CRLF、14 列「项目、成员、标题、摘要、来源、修订、事项、类型、事实记录数、状态、备注、佐证、提交人、更新时间」及按钮行为保持；审计本页仍仅当前页最多 20 条与 7 列。中和只发生在客户端生成的 CSV 文本，`GET /api/contributions` 与数据库保存/返回的字段值不加前导单引号。全量导出不写审计、不改变贡献状态或通知。
- **自动化**：`scripts/e2e/contribution-csv-checks.mjs` 的 `UI-CONTRIB-CSV` 已接入 `verify-e2e` 的前端组。夹具中负责人/成员显示名分别以 `@`/`+` 开头，项目名、事项标题以 `=` 开头，贡献标题、摘要、佐证、ref 与异议备注混有 `-`、`@`、`+` 及逗号、双引号、LF；真实浏览器登录贡献确认页后点击导出，读取 Chrome 下载目录的 `贡献确认-=项目<STAMP>.csv`，以独立 RFC 4180 解析器验证 BOM、14 列表头、两条记录各 14 列、所有触发格前置 `'`、原始引号/逗号/换行保留、普通列不受污染、API 原文无前导 `'`、无控制台/运行时异常。纯函数断言另覆盖六类引导字符。
- **边界与结果**：`-1` 等正常负数也会作为文本带 `'` 显示，这是接受的安全取舍；该防护不等同于内容审核或防恶意宏。新增该项后，`node scripts/verify-e2e.mjs --local`（含构建）全量 **189/189 PASS（FAIL 0 / SKIP 0）**，`--skip-build` 为 PASS 187 / FAIL 0 / SKIP 2。详细界面证据见 `docs/design/Hesio-UI原型设计说明.md` §9.25，决策说明见 README 第 11 轮章节。

## 34. 问题类型、开始处理、验收条件整单维护与贡献定位（第 12 轮，2026-12-17）

本轮新增一种一等事项类型、验收条件整单替换端点与枚举约束迁移；开始处理复用既有状态更新，工作台/贡献定位主要发生在读模型与前端。没有新增表、权限角色、通知类型或异步任务。

### 34.1 问题类型 `issue`

- **合法值与校验**：事项与 AI 提取建议的 `type` 允许 `task`、`milestone`、`decision`、`issue`（界面标签「问题」）。`POST /api/items`、`PATCH /api/items/:itemId` 的 `type` 与 `POST /api/discussions/:discussionId/convert` 的 `type` 接受 `issue`；其他值返回 `400 validation_error`，事项请求的 `details.path=type`，不插入或更新任何数据行。创建或修改为问题类型不改变状态机、负责人/验收人规则、权限、审计动作或通知规则。
- **AI 提取**：`AiExtractionService` 的系统提示在旧三类外明确列出 `issue`（问题），建议规范化接受 `issue`；自定义 OpenAI 兼容模型返回 `type=issue` 的新建议可进入审核队列，负责人批准采纳后创建带原验收条件的问题事项。提取仍只产生待审核建议，不绕过审核直接落事项。
- **读写与导出**：`GET /api/items?projectId=…&type=issue` 与 `GET /api/projects/:projectId/items?type=issue` 按类型精确过滤；问题事项可计入既有层级/依赖/验收/阻塞/变更等流程。项目 JSON、事项 CSV、`.ics` 日历（类型标签「问题」）、完整备份、含附件 ZIP 备份包及同库恢复均接受并原样携带 `type=issue`，不新增格式版本。
- **迁移**：`schema.sql` 把 `items`/`ai_proposals` 的匿名 type CHECK 改为具名 `chk_items_type`、`chk_ai_proposals_type`，各限定四个合法值。启动时 `DatabaseInitializer.migrateIssueTypeChecks()` 查询 `information_schema`，仅对确为 type IN 列表的老 CHECK 幂等 DROP/ADD，先兼容 MySQL8 回填反斜杠/反引号与空白，不改动其他约束且不重建表或改写历史数据。

### 34.2 开始处理

没有新增 HTTP 端点或状态机迁移：已在详情进入 `doing` 的既有 `PATCH /api/items/:itemId` 状态更新继续使用。`GET /api/items/:itemId` 的 `todo` 事项在详情页由项目写角色显示 `data-action="start-item"`「开始处理」；成功后刷新为 `doing`、更新 `updatedAt` 并按既有状态流转规则写审计。viewer、非成员、已取消或归档项目不提供或不允许该动作。

### 34.3 原子替换验收条件：`PUT /api/items/:itemId/acceptance`

- **请求**：JSON 对象 `{ "acceptance": [ { "id": "可选原条件 id", "text": "条件文本" }, … ] }`。`acceptance` 必填数组，长度 1～50；每条必须为对象，`text` 必填字符串、去首尾空白后 1～500 字符；`id` 可省略或 `null`（新建），否则必须为非空白字符串且请求内不能重复。每条上的 `done` 等其他字段被忽略。缺少/非法 `acceptance`、空数组、超过 50 条、非对象、非法/空白/超长文本、非法 `id` 或重复 `id` 返回 `400 validation_error`，`details.path` 指向 `acceptance` 或对应 `acceptance[i].text` / `acceptance[i].id`。
- **语义**：按提交数组中带既有 `id` 的条目保留原条件 `id` 与 `done` 状态，仅更新文本、顺序与更新时间；省略 `id` 的条目生成新 `acc…` id，初始 `done=false`、文本为裁剪后的值；当前清单中未出现的旧条件按该事项范围删除；最终 `sort_order` 连续为 `0..n-1`，响应为最新完整 `ItemDTO`（`acceptance[].id/text/order/done`）。带 `id` 但不存在、已删除或不属于当前事项（包括跨事项）返回 `409`，整个请求不产生部分修改；取消事项等不可更新状态沿用 `409`。请求内容与顺序完全一致是无操作 `200`：不改行、不改 `updatedAt`、不写审计。本端点不接受通过 `done` 改已满足状态；勾选/取消仍走既有 `PATCH /api/items/:itemId/acceptance`。
- **权限、事务与审计**：匿名 `401`；仅项目 owner/member 可写，viewer 与非成员 `403`。锁住事项行后以当前数据库条件为准校验并事务性执行。结构实际变化时写**一条** `action=update`、`target_type=item`、`target_id=事项id` 的审计，摘要「调整验收条件」，`before/after.acceptance` 为完整 `{id,text,order,done}` 快照。不复用 `target_type=acceptance` 的勾选审计以免改变“最近验收人”推导；不写通知、不推进事项状态或验收通过。已归档项目与非可写状态继续沿用统一守卫；可写详情中，`todo` 事项点击「开始处理」复用既有状态更新进入 `doing`（界面状态标签「处理中」），不新增专用端点。

### 34.4 工作台待确认直达贡献证据

- `GET /api/contributions?project=…` 返回的每条贡献 `items[]` 保持原有快照字段，并在 `itemId` 存在且当前仍匹配事项时补充其 live `code`（如 `HESIO-0001`）；历史只有 `itemId` 的记录也可显示编号，没有匹配事项时退化为原快照/记录 id。该补充是读模型拼装，不写 `items_json`、不迁移表，不改贡献标题等快照事实。
- 工作台待确认行 `.wrow` 改为指向 `/#/contribution?project=<projectId>&contribution=<contributionId>` 的真实链接；贡献确认页读取 `contribution` 查询后恢复 `statusFilter=all`，滚动到匹配的记录并设置 `.item-panel.is-focused[data-contribution-id][aria-current="true"]`。若目标不存在、不属当前项目或项目校验回退，则清除该查询但不丢其他查询/hash；手工切换项目同样清除，刷新后重新校验恢复，已确认的记录以同 id 更新后继续保留高亮。无新端点、存储或权限变更。

### 34.5 自动化与结果

- 新增 `scripts/e2e/issue-acceptance-checks.mjs` 的 `R12-ISSUE-01`、`R12-ISSUE-02`、`R12-ACC-01`、`R12-ACC-02`、`R12-AI-01`，覆盖问题类型创建/查询/PATCH/讨论转换与非法拒绝（含 viewer `403`）、JSON/CSV/ICS/JSON备份与恢复、整单替换保留已满足/新增/删除/重排/幂等/审计/权限、13 类非法请求与未知 id 整单回滚、以及 OpenAI 兼容 stub 提取 `issue` 后采纳为问题事项；`scripts/e2e/ui-issue-acceptance-checks.mjs` 的 `UI-ISSUE-ACCEPT` 使用真实无头 Chrome 覆盖列表/详情问题标签与筛选、开始处理、验收弹层新增/改文/上移/移除并保留勾选且刷新持久化、焦点/Esc、viewer 只读、工作台待确认行点击聚焦贡献记录、无效 query 清理与零控制台异常。六项均已注册 `scripts/verify-e2e.mjs`。
- 全量 `node scripts/verify-e2e.mjs --local --report …`（含前后端构建）为 **189/189 PASS（FAIL 0 / SKIP 0）**；`--skip-build` 为 PASS 187 / SKIP 2。报告见 `docs/design/verification.md`，界面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.26，README 有第 12 轮章节与范围边界。

## 35. 通知实时事件流（SSE，FR-11，第 13 轮）

本章是在既有通知数据、REST 读写与分发规则之上新增的可选实时推送通道，供已登录用户的顶栏角标与通知中心在业务事务提交后即时更新。它不新增业务通知类型、不改变已读/未读、订阅、归档或导出规则，也没有新增业务数据表、列或迁移；通知记录及历史仍只通过既有 REST 读取。

### 35.1 `GET /api/notifications/events`

- **认证与频道**：必须携带有效登录会话，匿名或失效会话按统一鉴权返回 `401 unauthorized` JSON；服务端仅以 `AuthContext` 解析出的当前用户 id 订阅，不接受 `userId` 等参数切换频道，查询参数即使带其他用户 id 也只会收到本人的事件。成功响应切换为 `Content-Type: text/event-stream;charset=UTF-8`，并带 `Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`。非成功路径仍按统一 JSON 错误体返回，不在 SSE 流中返回业务错误。
- **握手首帧**：建立连接后立即发送 `event: ready`，`data` 为 JSON `{ "type": "ready", "unread": <非负整数>, "heartbeatMs": <毫秒>, "connectionId": "sse_<12位十六进制>" }`。`unread` 是服务端在频道锁内实时查询当前用户全部未读通知的权威计数，不受列表 `limit` 等筛选影响；`connectionId` 仅用于保活/日志排障，不含用户 id、令牌或会话；`heartbeatMs` 反映本次实例配置。握手写入与后续通知分发在同一用户频道锁内串行，避免首帧覆盖较新的通知事件。
- **通知事件**：命名事件 `notification` 的 `data` 为 JSON `{ "type": "notification", "action": "created" | "read" | "unread" | "read-all", "unread": <非负整数>, … }`。`created`、`read`、`unread` 带 `"notification": NotificationDto`（沿用 §16.2 完整字段，无新增敏感字段）；`read-all` 带 `"updated": <本次数据库实际更新的行数>`，不带单个通知。每帧 `unread` 均为发送前重新查询的权威未读总数。
- **连接错误（切换 SSE 响应前）**：超过每用户并发上限时返回 `429`、`code=too_many_event_streams`，消息说明上限，属于普通 JSON 错误（不是 SSE 事件）；服务端禁用 SSE 时返回 `503 event_stream_disabled`；分发器正在关闭/计数失败等不可用状态返回 `503 event_stream_unavailable`。单条连接后续写失败只静默移除该连接并结束它，不会向该 HTTP 流补写 JSON 错误；客户端以连接错误/关闭和重新拉取 REST 对账。认证拒绝、并发上限及首帧内容由 `SSE-01`、`SSE-04` 等自动化验证。

### 35.2 提交后投递与只推送真实变化

- **事务边界**：`NotificationsService` 仅在真实写入通知或真实改变已读状态后发布进程内领域事件 `NotificationChangeEvent(userId, action, notification, updated)`；`NotificationEventListener` 使用 `@TransactionalEventListener(phase = AFTER_COMMIT, fallbackExecution = true)` 投递给 `NotificationEventHub.broadcast`。因此嵌套调用方事务回滚、通知写入失败或校验失败不会出现“幽灵推送”；无事务同步的立即提交路径仍可投递。入队为尽力而为的旁路，发布/投递异常只记录日志，不反向影响业务写入、列表或已读接口成功返回。
- **产生事件的准确条件**：
  - `created`：`notify` 完成插入并成功读回 DTO 后发布；通知服务原有的去重命中（返回既有通知）、空标题/订阅暂停/接收人已非成员等跳过路径不插入也不发布。
  - `read` / `unread`：标记已读/退回未读使用带当前读状态条件的原子更新，仅实际变更行数大于 0 才发布；原本即为目标状态的重放、重复点击、并发重复请求不会重复广播；越权或不存在通知仍按原契约 `404`，不发布给目标用户或攻击者。
  - `read-all`：仅在当前用户实际有未读被置已读（`updated > 0`）时发布，带 `updated`；无未读时不发布。它只触达本人频道，与原有返回 `{ updated }`、只改本人通知表行的语义一致。
- **顺序与权威值**：同一用户频道的未读计数、首帧和逐连接发送在频道锁内串行；事件由一个容量 **4096** 的单线程有界队列分发。生产端并发提交可能使事件顺序与到达队列的先后一致而非按业务时间重新排序，因此事件携带重算的权威 `unread`，客户端不可用 `+1/-1` 猜总数；列表行状态更新与幂等按事件动作及最新 DTO 处理。实时通道不保证跨用户或跨连接全局顺序、不保证每个事件恰好到达一次或永久保留。
- **尽力而为与恢复**：分发队列满时丢弃待分发实时事件并记日志；无历史事件表、无 `Last-Event-ID` 重放、无离线缓存。断线期间遗漏的新建/已读事件不会补播，客户端重连收到新的 `ready.unread` 并重新调用 `GET /api/notifications`（必要时分页/按项目筛选）以服务端数据对账；因此实时通道可延迟或不可用但不改变通知持久化事实。

### 35.3 连接生命周期、限流与配置

- 每个用户默认最多 **32** 条并发 SSE；检查名额、初始未读查询及 `ready` 写入在频道锁内，占满后新的连接在切换响应前得到 `429 too_many_event_streams`，不挤出已有连接。正常完成、超时（若设置）、错误回调及发送失败会移除订阅并释放名额，空频道从映射清理。对于半开连接，Tomcat 未必能在客户端断开时立即触发回调；实现通过每轮心跳写失败识别并释放，上限约为一个心跳周期（默认 5 秒），测试以最多两次心跳等待重连验证。
- 心跳由守护调度线程按 `heartbeat-ms` 向所有存活连接发送 SSE 注释帧 `: ping <当前毫秒时间戳>`（EventSource 自动忽略注释，不作为 `notification` 派发），用于保活与探测断线。默认 `timeout-ms=0` 不主动超时；设为正数时由 `SseEmitter` 异步超时并清理。
- 配置位于 `server/src/main/resources/application.yml` 的 `hesio.notifications.sse`，均可由对应环境变量覆盖：`enabled`/`HESIO_NOTIFICATIONS_SSE_ENABLED`（默认 `true`；为 `false` 时不启动心跳与分发线程、端点返回 `503 event_stream_disabled`）；`heartbeat-ms`/`HESIO_NOTIFICATIONS_SSE_HEARTBEAT_MS`（默认 `5000`，代码最小钳制 100）；`timeout-ms`/`HESIO_NOTIFICATIONS_SSE_TIMEOUT_MS`（默认 `0`，负值钳制 0）；`max-connections-per-user`/`HESIO_NOTIFICATIONS_SSE_MAX_CONNECTIONS_PER_USER`（默认 `32`，小于 1 时钳制 1）。停机时关闭调度/分发线程并结束本 JVM 内存中的 SSE 连接，不修改数据库。
- **代理与单实例边界**：生产 Nginx 的 `/api/` 必须保持 SSE 流式透传并关闭该路径的代理缓冲（后端已发 `X-Accel-Buffering: no`，部署手册的 location 片段也显式配置）；若前置代理积压首帧超过客户端等待窗口，客户端会按失败重连并可退回 REST 手动对账。连接/分发状态全部在本 Spring Boot JVM 内存，适用于现有单实例部署；多实例之间不会经数据库或消息总线转发事件，若未来扩展多实例需要另设共享消息通道（本轮不实现，也不把单个实例的连接数当作集群全局上限）。

### 35.4 权限、兼容性与自动化

- 实时通道只增强 FR-11 通知的读取展示：仍无新的通知识别类型、业务写入权限、跨用户访问、订阅修改或审计副作用；SSE 推送的 DTO 与本人通过 `GET /api/notifications` 可读到的内容同等范围。既有 REST 端点的路径、请求、响应形状与幂等结果保持不变；`markRead`/`markUnread`/`markAllRead` 增加事务和条件更新只为保证实际状态迁移与事件一致，返回仍为最新 DTO / `{updated}`。不修改章节 16 的数据模型、迁移、订阅和备份导出边界；通知与 SSE 连接状态仍不进入 FR-12 备份/恢复。
- **代码落点**：服务端新增 `notifications/NotificationEventHub.java`、`notifications/NotificationChangeEvent.java`、`notifications/NotificationEventListener.java`，扩展 `notifications/NotificationsController.java`（`GET /events`）、`notifications/NotificationsService.java`（条件更新/事务/发布）、`resources/application.yml`；前端新增 `web/src/composables/useNotificationStream.js`，扩展 `web/src/api/notifications.js`（`buildNotificationEventsUrl`、列表请求选项）、`web/src/api/endpoints.js`、`web/src/components/TopBar.vue`、`web/src/views/SearchView.vue`；测试设施扩展 `scripts/e2e/harness.mjs`（SSE 无总超时流式透传、普通 API 保留 20 秒超时）与 `scripts/verify-e2e.mjs`。
- **回归与证据**：新增 `scripts/e2e/notification-stream-checks.mjs`（`SSE-01`～`SSE-04`，注册于 API 契约组）覆盖匿名拒绝、合法会话首帧与权威未读、跨用户隔离、真实事务提交后 `created`、`read`/`unread`/`read-all` 推送与幂等/越权不推送、按用户并发上限与第 `max+1` 条 429 JSON、断开后释放重连与心跳注释保活。新增 `scripts/e2e/ui-notification-stream-checks.mjs`（`UI-SSE`，注册于真实浏览器组）覆盖共享唯一 SSE、跨端新通知即时到达、已读跳转/退回未读/全部已读与列表及角标同步、断网退避重连并对账、仅阻断 SSE 时降级且仍可 REST 手动刷新、恢复后实时重新有效及零控制台异常。两项接入后全量 `node scripts/verify-e2e.mjs --local --report …`（含前后端构建）为 **189/189 PASS（FAIL 0 / SKIP 0）**，报告见 `docs/design/verification.md`；自行复核可用 `node scripts/e2e/notification-stream-checks.mjs`，界面说明见 `docs/design/Hesio-UI原型设计说明.md` §9.27，README 有第 13 轮章节。
