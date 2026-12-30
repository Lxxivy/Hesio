# Hesio

Hesio 是面向团队协作的沟通与工作组织平台。它把讨论、任务、资料、交付物、验收与贡献记录放在同一个项目上下文中，让团队知道**在做什么、由谁负责、进展如何、结果在哪里**。

项目为可运行的全栈单体应用，覆盖需求 v0.7 的主要业务闭环，支持 Docker 交付、本地开发和自动化验证。

## 功能概览

- **项目与成员**：工作台、项目、成员与角色（负责人 / 成员 / 只读成员）、项目设置和操作审计。
- **事项与计划**：看板、列表、画布视图，事项层级与依赖、阻塞与解除依据、验收条件、计划变更与版本快照、取消与重开、批量编辑。
- **讨论与实时协同**：围绕项目发起讨论并沉淀为事项；新消息、回复、新讨论及讨论列表预览通过 SSE 实时更新，通知中心同样支持实时通知与断线重连后的数据对账。
- **资料与交付**：项目资料库与引用、贡献确认与证据记录、交付物附件与版本历史、影响视野、项目日历导出。
- **搜索与运营**：全局搜索、通知与订阅、操作审计、CSV / JSON 导出、完整备份与恢复、项目归档。
- **AI 与组织协作**：AI 任务提取（OpenAI 兼容接口或 DeepSeek）、AI 协作成员、部门承接与子事项指派。
- **界面体验**：Vue 3 响应式界面、多套外观主题、快捷键、项目上下文持久化和浏览器历史管理。

## 技术栈

| 层 | 技术与位置 |
| --- | --- |
| 前端 | Vue 3 + Vite，`web/` |
| 后端 | Java 21 + Spring Boot 3.5 + Spring JDBC，`server/` |
| 数据库 | MySQL 8，`server/src/main/resources/db/schema.sql` |
| 实时通信 | 服务端推送的 SSE 事件流 |
| 交付 | Docker Compose、Nginx、离线运行包 |
| 验证 | Node.js API 检查 + 真实无头 Chrome 浏览器回归，`scripts/` |

## 快速开始

### 方式一：下载 Docker 离线包

适合直接发给组员，无需安装 Java、Node.js 或 MySQL。

1. 打开 [GitHub Releases](https://github.com/Lxxivy/Hesio/releases)，下载并校验 `hesio-docker-1.0.0.zip`。
2. 完整解压到普通目录，进入解压后的文件夹。
3. Windows 双击 `start.bat`；Linux / macOS 执行：

   ```bash
   chmod +x start.sh stop.sh
   ./start.sh
   ```

4. 打开 <http://localhost:18080/>。首次启动为空库，在登录页点击「注册新账号」创建账号即可。
5. 停止服务使用 `stop.bat` 或 `./stop.sh`。项目数据保存在 Docker 命名卷中，普通停止不会丢失。

> 已发布的离线包对应 `v1.0.0` 发版快照。如果需要包含仓库最新修复，请使用下面的「从源码运行 Docker」。端口、数据卷、配置与排错详见 [DOCKER.md](DOCKER.md)。

### 方式二：从源码运行 Docker

需要 Docker Desktop（Windows / macOS）或 Docker Engine + Compose v2。

```bash
git clone https://github.com/Lxxivy/Hesio.git
cd Hesio
pnpm install --frozen-lockfile
pnpm run build
docker compose build
docker compose up -d --wait
```

完成后访问 <http://localhost:18080/>。修改源码后，需要重新执行 `pnpm run build` 和 `docker compose build`，再重建容器。

### 方式三：本地开发

环境要求：Node.js ≥ 20、pnpm 10+、JDK 21（`JAVA_HOME` 或 `PATH`）、MySQL 8。

```bash
pnpm run setup   # 安装前端依赖
pnpm run dev     # 启动本地 MySQL、Spring Boot 与 Vite
```

打开 <http://127.0.0.1:5175/>。`pnpm run dev` 会使用 MySQL 的 `mysqld` 在项目内启动独立开发实例，不触碰系统已有服务；Windows 下默认从标准安装目录查找 MySQL，可用 `HESIO_MYSQL_HOME` 指定。数据库连接及外部 MySQL 配置见 [DOCKER.md](DOCKER.md) 与 [部署手册](docs/design/deploy.md)。

首次启动会自动建表，默认不写入演示数据。需要演示账号时，可以 `HESIO_SEED=true pnpm run dev` 在空库启动（预置账号密码为 `demo1234`）。

## 测试与验证

```bash
pnpm test                    # 全量端到端验证：构建、重启测试库、API 契约、真实浏览器检查
pnpm run build:web           # 仅构建前端 → web/dist
pnpm run build:server        # 仅构建服务端 jar → server/build/libs/
```

`pnpm test` 使用独立的 `hesio_test` 数据库，并会重建其中的数据，请勿指向生产库。最近一次完整结果、逐项证据及已知边界见 [验证报告](docs/design/verification.md)；正式测试文档位于 [docs/testing](docs/testing/)。

## 项目结构

```text
web/                        前端：页面、组件、API 客户端、SSE 订阅与主题
server/                     后端：Controller / Service、鉴权、审计、实时事件中心
  src/main/java/com/hesio/  业务代码（api、common、config 等）
  src/main/resources/db/    MySQL 表结构、触发器与演示种子数据
scripts/                    本地启动、构建、冒烟及 API / 浏览器回归脚本
docs/                       需求、设计、接口、部署与测试文档
docker/                     容器相关配置
release/                    离线运行包产物
DOCKER.md                   Docker 使用、配置与排错
```

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [需求文档](docs/requirements/) | 需求构思与 v0.5～v0.7 规格说明 |
| [软件设计规格说明书](docs/design/Hesio软件设计规格说明书v1.0.docx) | 系统总体设计 |
| [API 契约](docs/design/api-contract.md) | 接口、字段、错误码、权限与兼容边界 |
| [UI 原型设计说明](docs/design/Hesio-UI原型设计说明.md) | 页面结构、交互规则与界面约定 |
| [验证报告](docs/design/verification.md) | 自动化与真实浏览器验证结果 |
| [测试用例文档](docs/testing/Hesio测试用例文档v1.0.docx) | 沿用模板 04 的原始表式和样式，78 条完整用例每例一页（[PDF](docs/testing/Hesio测试用例文档v1.0.pdf)） |
| [系统测试报告](docs/testing/Hesio系统测试报告v1.0.docx) | 沿用模板 05 的原始章节和样式，汇总测试项目、实测结果与需求结论（[PDF](docs/testing/Hesio系统测试报告v1.0.pdf)） |
| [测试执行记录工作簿](docs/testing/Hesio测试执行记录工作簿v1.0.xlsx) | 与测试用例、报告配套的逐项执行台账 |
| [Docker 指南](DOCKER.md) | 离线包、镜像构建、配置、数据卷与排错 |
| [部署手册](docs/design/deploy.md) | 单机部署、反向代理与运维 |

## 使用边界

- 当前定位为**单实例**部署，面向团队日常协作与课程 / 项目交付，不面向多实例、多活或高并发横向扩展。
- 实时能力基于 SSE 内存广播，不保存或重放历史事件，不提供跨实例总线、离线消息、邮件或短信推送；REST 数据仍是最终依据。
- AI 任务提取支持兼容 OpenAI 的 API 或 DeepSeek；钱包、额度和支付为演示逻辑，不接入真实计费。模型输出需要使用者核对后采纳。
- 附件保存在部署环境的本地文件目录，迁移和备份方式以部署手册为准。系统不提供在线文档协同编辑、视频会议或完整 OA / 工单替代能力。
- 自动化验证与更多边界说明以 [验证报告](docs/design/verification.md) 和 [API 契约](docs/design/api-contract.md) 为准。
