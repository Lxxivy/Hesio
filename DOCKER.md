# Docker 构建、验证与交付

Hesio 的 Docker 方案把运行环境拆成三个容器：**Web（Nginx + 前端静态文件）→ Server（Java 21 运行时 + JAR）→ MySQL 8.0**。只有 Web 对宿主机发布端口，默认入口是 <http://localhost:18080/>；后端和数据库只通过 Compose 内部网络访问。

## 发给组员

离线发行包随 [GitHub Releases · Hesio v1.0.0](https://github.com/Lxxivy/Hesio/releases/tag/v1.0.0) 发布：下载 `hesio-docker-1.0.0.zip` 及同页的 `hesio-docker-1.0.0.zip.sha256`。仓库里的 `release/` 是重新打包时的本地产物目录，已加入 `.gitignore`，不提交二进制；发给组员请使用 Release 页的附件。对方只需要 x86_64 Docker（Windows 推荐 Docker Desktop），**不需要安装 Java、Node 或 MySQL，也不需要下载源码或联网拉镜像**：

1. 核对 ZIP 的 SHA-256 与 `.sha256` 文件一致（PowerShell：`(Get-FileHash .\hesio-docker-1.0.0.zip -Algorithm SHA256).Hash`；Linux：`sha256sum -c hesio-docker-1.0.0.zip.sha256`），再完整解压，进入 `hesio-docker-1.0.0`。
2. Windows 双击 `start.bat`；Linux/macOS 执行 `chmod +x start.sh stop.sh && ./start.sh`。
3. 脚本在需要时自动执行 `docker load` 导入三个镜像，再启动并等待三个服务健康，随后打开 <http://localhost:18080/>。
4. 首次使用是空库，点击登录页「注册新账号」创建自己的账号。不要使用本地开发用的演示账号作为正式账号。

ZIP 里包含运行专用 Compose（无 `build:` 段、`pull_policy: never`）、`.env.example`、启动/停止脚本、中文使用说明以及 `images/hesio-images-1.0.0.tar.gz`。停止用 `stop.bat` / `./stop.sh`，正常停止不会删除数据卷。**不要在仍有要保留数据的环境执行 `docker compose down -v`**。完整的使用、配置和排错说明见发行包内 `README.md`；仓库中的模板与说明位于 `docker/release/`。

## 从源码构建

需要 Docker Desktop 或 Docker Engine + Compose v2；本机构建还沿用 `README.md` 的 Node.js、pnpm、JDK 21 环境。当前 `server/Dockerfile` 与 `web/Dockerfile` 是运行镜像，构建上下文只复制已经构建好的产物，以缩小镜像：

```powershell
pnpm install --frozen-lockfile
pnpm run build
docker compose build
docker compose up -d --wait
```

`pnpm run build` 生成 `server/build/libs/hesio-server-1.0.0.jar` 和 `web/dist/`；`docker compose build` 再生成 `hesio-server:1.0.0`（Temurin 21 JRE）和 `hesio-web:1.0.0`（Nginx + 静态文件）。`docker compose up` 会按健康检查顺序拉取/使用 `mysql:8.0.43` 并启动；首次需要联网获取基础镜像或依赖。修改源码后要重新执行 `pnpm run build` 再重建镜像，单纯 `docker compose build` 不会编译源码。

当前镜像为 **linux/amd64**。`web`、`server` 均以非 root / 非特权方式运行；server 容器内进程为 `uid=10001(hesio)`。`server` 暴露 3001、MySQL 暴露 3306，仅容器网络内可达，不建议添加宿主机端口映射（本地调试确需时可自行临时映射）。

## 文件与职责

| 文件 | 用途 |
| --- | --- |
| `docker-compose.yml` | 源码仓库使用的 Compose；`server`、`web` 含 `build`，可直接构建并运行 |
| `server/Dockerfile`、`server/.dockerignore` | Java 运行镜像；只接收 host 构建好的 `hesio-server-1.0.0.jar` |
| `web/Dockerfile`、`web/.dockerignore` | Nginx 运行镜像；只接收 `dist/` 与 `nginx.docker.conf` |
| `web/nginx.docker.conf` | 同源托管 SPA、`/api` 反向代理、SSE 逐跳转发、关闭代理缓冲与长读超时、安全响应头；上传请求体上限 25m |
| `.env.example` | 端口、时区、数据库/应用密钥、SSE 与可选 AI 配置示例，复制为 `.env` 生效，`.env` 不入库 |
| `docker/release/` | 发给组员的离线运行模板与脚本；`README.md` 是对方看到的完整手册 |
| `scripts/docker-smoke.mjs` | 面向运行栈的真实 HTTP/SSE/中文上传下载冒烟脚本，无第三方依赖 |
| `scripts/package-docker.mjs` | 重新导出镜像、计算 SHA-256 并生成离线 ZIP |

## 数据、端口与生效方式

- 默认端口 `${HESIO_HTTP_PORT:-18080}:80`。本机 `8080` 落在 Windows 的保留端口区间时会出现 `bind: ... forbidden by its access controls`，因此默认用 18080；如仍冲突，复制 `.env.example` 为 `.env` 改 `HESIO_HTTP_PORT` 后重新 `docker compose up -d`。
- `hesio_mysql_data` 持久化 MySQL 数据库；`hesio_hesio_files` 持久化 `/opt/hesio/data/files` 下的附件实体。`docker compose down` 保留卷，`down -v` 会永久删除它们。
- `server` 每次启动幂等初始化表结构、触发器和迁移；`HESIO_SEED` 默认 `false`，首次启动为空库，不会自动创建演示账号。需要演示数据时才临时设 `true`（且仅用户表为空时生效）。
- 数据库密码只在 `mysql_data` 卷首次初始化时写入。已有数据后只改 `.env` 的 `MYSQL_*_PASSWORD` 不会修改库内账号密码，会导致认证失败；请在首次启动前确定密码。
- 默认 `hesio_root_dev` / `hesio_dev` / `hesio-dev-ai-secret` 仅为本机演示便捷值，不是生产密钥。开放给其他人访问前，按 `.env.example` 建立 `.env` 并换成强随机值；HTTPS 入口才设 `HESIO_COOKIE_SECURE=true`，公网使用应由 HTTPS 反向代理终止 TLS。
- 正常本地运行不需要官方 AI 密钥；使用官方或自定义 AI 需要用户自行配置相应服务与网络。

## 重新构建运行栈

```powershell
docker compose build
docker compose up -d --wait --wait-timeout 120
docker compose ps
```

本机验证环境的运行状态应为：`mysql`、`server`、`web` 均为 healthy。查看日志用 `docker compose logs --tail 100 <service>`；停止并保留数据用 `docker compose down`。若只是改了 Nginx 配置，重建 `web` 即可；只改运行环境配置通常 `docker compose up -d` 即可，但镜像内环境变量或模型配置变化需要重建/重导镜像。

## 验证记录（2026-12-30，本机实际执行）

- **真实栈冒烟**：`node scripts/docker-smoke.mjs` 通过，经 Nginx 访问页面、SPA 回退、缓存、健康接口、未登录 401、注册/会话、创建中文项目与事项、SSE、multipart 上传/下载逐字节一致、下载安全响应头与匿名 401。上传中文名正常，响应头 `X-Content-Type-Options` 仅一个 `nosniff`。
- **数据库初始化**：实际 MySQL 为 8.0.43，库字符集 `utf8mb4` / `utf8mb4_0900_ai_ci`；初始化 36 张表、3 个触发器（`trg_audit_log_no_delete`、`trg_audit_log_no_update`、`trg_item_dependencies_no_cycle`）；附件以 `uid=10001(hesio)` 写入挂载卷。
- **重启持久化**：用已知账号注册并创建项目、事项、上传 86 字节中文附件，登录下载并核对 SHA-256；执行 `docker compose down --remove-orphans`（不带 `-v`，容器和网络被删、卷保留）再 `docker compose up -d --wait`。重建后的新容器中重新登录成功，原项目仍存在，同一交付物下载字节与 SHA-256 完全一致（`aa25704cf19a4c41c3956739693dd5869bc8f5867fcf32842b94f36e0393e622`）。
- **上传边界**：经 Nginx 与后端真实请求，20 MiB 文件接受（201，记录文件大小 20,971,520）；21 MiB 返回后端 JSON 413 `file_too_large`；26 MiB 超过 Nginx 25m 限制返回 413。页面上传表单会先拦截超过 20 MB 的文件并提示「成果文件不能超过 20 MB」；统一请求层对非 JSON 错误保留通用提示，不直接显示网关 HTML。
- **离线包**：先移除本机测试容器、测试卷和三个应用镜像引用，再把最终 ZIP 解压到含空格的新目录，核对 ZIP 与镜像归档的 SHA-256。运行包内 `start.bat --no-browser` 实际完成 `docker load` 与 Compose 启动；全新库为 36 张表、0 个用户、0 个项目，健康接口返回 `{"ok":true,"version":"1.0.0"}`，入口页为 200，`node scripts/docker-smoke.mjs` 全部通过。再运行 `stop.bat` 确认容器移除而两个卷保留，运行 `start.bat --no-browser` 确认不重复导入镜像且冒烟创建的用户、项目、成果记录和附件记录各 1 条均保留。归档校验值见 `release/`。测试用账号、项目与附件仅存在于测试卷，不出现在镜像或发行包中。

以上是本机 Windows + Docker Desktop 的验证范围，不等同于对所有操作系统、抗攻击能力或真实生产流量的保证。Windows 启停脚本已在最终离线包中实际执行；POSIX 启停脚本做了 shell 语法与 LF 行尾检查，未在独立 Linux/macOS 主机上实跑。仓库原有的 `pnpm run test` 独立覆盖业务端到端，本 Docker 文档不替代那些测试。

## 重新生成离线包

在代码或镜像更新后，于仓库根目录执行：

```powershell
pnpm run build
docker compose build
node scripts/package-docker.mjs
```

脚本会重建 `release/hesio-docker-1.0.0/` 与 `release/hesio-docker-1.0.0.zip`，通过 `docker save` 导出 `mysql:8.0.43`、`hesio-server:1.0.0`、`hesio-web:1.0.0` 为 gzip 压缩归档，并写镜像与整包的 SHA-256 文件。它会清理同名 staging 目录与归档，但不会清理 Docker 镜像或业务数据卷。仅重建/重新打包文档或脚本且已有正确镜像时，可加 `--reuse-images` 复用已有压缩包，节省几分钟；升级程序版本时不要用该参数。
