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

# 端到端验证：重建 hesio_test 库 → 启动真实 jar（随机端口）→ 静态托管/反代 → API 契约 → 四条主流程 → 12 条路由 + 设置页/顶栏交互 headless Chrome
pnpm run e2e
```

端到端验证脚本是 `scripts/verify-e2e.mjs`（`--local`、`--skip-build`、`--skip-ui`、`--api-base`、`--web-base`），最新运行结果与逐项明细见 `docs/design/verification.md`。

## 技术结构

```text
web/                               Vue 3 + Vite 前端（13 个路由页面，含 /settings 设置页；统一 API 客户端，5 套外观主题）
server/
  build.gradle / gradlew*          Gradle Wrapper（Spring Boot 3.5.5、Java 21）
  src/main/java/com/hesio/
    HesioApplication.java
    api/auth|health|projects|items|discussions|changes|contributions|notifications|search|audit|agents/
                                    Controller + Service（REST，全部挂 /api）
    common/                         统一错误体、会话鉴权过滤器、审计、项目访问控制、JSON/ID 小工具
    config/DatabaseInitializer.java schema.sql 幂等执行 + 触发器安装 + 种子数据
  src/main/resources/
    application.yml                 端口/数据源/会话/Cookie 配置（可用环境变量覆盖）
    db/schema.sql                   MySQL 8 表结构（16 张业务表 + schema_migrations）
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

界面入口：左下角「外观」色点或右上角头像菜单 →「外观与主题」/ 设置页可切换 5 套主题（工单板、纸张、蓝图、冷雾、高对比）；顶栏支持 `Ctrl/⌘+K` 聚焦搜索、通知跳转定位、帮助与快捷键弹窗。

## 文档

- 需求：`docs/requirements/`
- 软件设计规格（SDS v1.0）：`docs/design/Hesio软件设计规格说明书v1.0.docx`
- API 契约：`docs/design/api-contract.md`
- 验证报告：`docs/design/verification.md`
- 界面设计说明与截图：`docs/design/Hesio-UI原型设计说明.md`、`docs/design/screenshots/`
- 部署手册：`docs/design/deploy.md`（Spring Boot + MySQL 8 单机部署：systemd、Nginx 反代、环境变量、备份与排障）

## 范围与非目标

- 已实现需求 v0.7 的主要业务闭环；FR-13 的 AI 协作成员为最小实现（参与者类型 `agent` + 委派/承接记录与展示），不接入外部大模型。
- 不引入状态管理库、UI 组件库、WebSocket/实时推送、SSO、多租户。
- 单实例 Spring Boot + 单机 MySQL 8 部署，不面向多实例/高并发横向扩展。

## 获取项目

```bash
git clone https://github.com/Lxxivy/Hesio.git
cd Hesio
pnpm run setup
pnpm run dev
```
