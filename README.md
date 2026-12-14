# Hesio

面向团队协作的沟通与工作组织软件：把讨论、任务、交付、验收与反馈围绕同一件工作展开，让信息、责任与贡献可追溯。

当前仓库已是可运行的全栈单体应用：`web/`（Vue 3 + Vite）通过同源 `/api` 接入 `server/`（Node.js 22 + TypeScript + Fastify + SQLite），覆盖 FR-01～FR-13 / UC-01～UC-09 的演示闭环。

## 快速开始

环境要求：Node.js ≥ 22、pnpm 10+（推荐 11）。

```bash
pnpm run setup
pnpm run dev
```

打开 <http://127.0.0.1:5175>。`setup` 会安装前后端依赖、执行数据库迁移并写入演示种子；`dev` 同时启动 API（`http://127.0.0.1:3001/api`）和 Vite（`:5175`，`/api` 代理到 3001）。

演示账号（密码均为 `demo1234`）：

| 账号 | 角色 | 说明 |
| --- | --- | --- |
| `chen` | owner | Hesio 项目负责人，审批/管理权限 |
| `zhou` | member | 事项、讨论、贡献的日常参与者 |
| `zhao` | viewer | 只读成员，写操作返回 403 |
| `wang`、`li`、`lin`、`agent` | member/agent | 其他成员与 AI 协作成员演示数据 |

种子数据在 `server/data/hesio.db`。重置演示库：`pnpm --dir server run seed -- --force`。

## 本地开发

```bash
# 只启动 API（tsx watch，默认 127.0.0.1:3001）
pnpm --dir server run dev

# 只启动前端（默认 live 模式，/api 代理到 3001）
pnpm --dir web run dev

# 前端 mock 模式（不请求服务端，便于纯 UI 调试）
VITE_API_MODE=mock pnpm --dir web run dev

# 数据库
pnpm --dir server run migrate
pnpm --dir server run seed
```

前端统一通过 `web/src/api/*` 访问接口，视图层不直接 `fetch`；`VITE_API_MODE=live|mock`、`VITE_API_BASE` 在 `web/src/api/mode.js` 中解析。

## 构建与测试

```bash
# 服务端类型检查、测试、构建
pnpm --dir server run typecheck
pnpm --dir server run test
pnpm --dir server run build

# 前端真实接口生产构建
VITE_API_MODE=live VITE_API_BASE=/api pnpm --dir web run build

# 本地生产态冒烟（临时库 + 真实 HTTP，3 个请求）
node scripts/smoke.mjs --local

# 端到端验证（构建 + API 契约 + 四条主流程 + 12 屏 headless Chrome）
node scripts/verify-e2e.mjs --local
```

最近一次服务端测试为 **73/73 通过**，端到端验证为 **55/55 通过**（详见 `docs/design/verification.md`）。

## 部署

生产形态为 Nginx 同源托管 `web/dist` 并反代 `/api` 到 Fastify，systemd 管理 API，SQLite 位于 `/var/lib/hesio/hesio.db`。

```bash
DEPLOY_HOST=<SERVER_IP> DEPLOY_KEY=~/.ssh/<KEY> bash scripts/deploy.sh
```

完整的服务器准备、systemd/Nginx 配置、首次种子、健康检查、备份与回滚步骤见 **[docs/design/deploy.md](docs/design/deploy.md)**。当前工作站的 SSH 22/443 端口在交付时均不可达，远程部署未执行；网络恢复后按手册重跑即可。

## 技术结构

```text
web/                      Vue 3 + Vite 前端（12 个路由屏，统一 API 客户端）
server/
  src/app.ts              Fastify 应用装配，全部路由挂 /api
  src/modules/<域>/       认证、项目、事项、讨论、变更、贡献、通知、搜索、审计、Agent
  src/db/migrations/      SQLite 迁移（审计表触发器禁止 UPDATE/DELETE）
  src/db/seed.ts          从 web 原型 mock 生成的演示数据
scripts/
  dev.mjs                 本地前后端联合启动
  smoke.mjs               生产态 3 请求冒烟
  deploy.sh               单机构建/上传/迁移/重启/健康检查
  verify-e2e.mjs          端到端验证入口
docs/design/              API 契约、验证报告、部署手册与设计资料
```

鉴权为自建账号 + HttpOnly / SameSite=Lax Cookie Session；角色 `owner` / `member` / `viewer` 由服务端强校验。所有写操作落审计表；错误统一 `{error:{code,message}}`，分页集合统一 `{total,items,page,pageSize}`。

## 文档

- 需求：`docs/requirements/`
- 软件设计规格（SDS v1.0）：`docs/design/Hesio软件设计规格说明书v1.0.docx`
- API 契约：`docs/design/api-contract.md`
- 验证报告：`docs/design/verification.md`
- 部署手册：`docs/design/deploy.md`

## 范围与非目标

- 已实现需求 v0.7 的主要业务闭环；FR-13 的 AI 协作成员为最小实现（参与者类型 `agent` + 委派/承接记录与展示），不接入外部大模型。
- 不引入状态管理库、UI 组件库、WebSocket/实时推送、SSO、多租户。
- 单机 SQLite 部署，不面向多实例/高并发横向扩展；生产加固项见部署手册的「已知限制」。

## 获取项目

```bash
git clone https://github.com/Lxxivy/Hesio.git
cd Hesio
pnpm run setup
pnpm run dev
```
