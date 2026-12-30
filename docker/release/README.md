# Hesio 1.0.0 · Docker 离线部署包

这是可以直接发给组员的 Hesio 运行包。目标电脑不需要安装 Java、Node.js 或 MySQL，只要能运行 Docker 即可。镜像已经导出在本包里，首次启动不需要联网拉取镜像。

## 1. 准备环境

- Windows 10/11 或常见 Linux/macOS，**x86_64（amd64）** 架构。
- 已安装并启动 Docker Desktop（Windows/macOS），或 Docker Engine + Docker Compose v2（Linux）。
- 建议至少 4 GB 可用内存、3 GB 可用磁盘空间。
- 先完整解压收到的 ZIP，再运行解压目录里的脚本；不要直接在压缩软件预览窗口里双击。

## 2. 一键启动

**Windows：** 双击 `start.bat`。第一次会自动载入离线镜像，通常需要几十秒到几分钟；看到 `Ready: http://localhost:18080` 后会打开浏览器。

**Linux / macOS：** 在终端进入解压目录后执行：

```sh
chmod +x start.sh stop.sh
./start.sh
```

启动脚本会依次载入三个镜像（本机已有则跳过）、启动三个容器并等待健康检查通过。也可以访问 <http://localhost:18080/>；默认共用一个服务端和数据库，团队成员在页面上分别注册自己的账号即可。

首次启动时数据库为空，**没有预置账号或默认密码**：打开登录页，点击「注册新账号」创建第一个账号，然后新建项目即可。

## 3. 包括哪些组件

| 组件 | 镜像 | 作用 | 是否对宿主机开放端口 |
| --- | --- | --- | --- |
| Web | `hesio-web:1.0.0`（Nginx + 已构建前端） | 网页入口，并把 `/api` 转发给后端 | **是**，默认 `18080` → 容器 `80` |
| Server | `hesio-server:1.0.0`（Java 21 运行时 + 可执行 JAR） | Hesio REST/SSE 服务、数据库初始化 | 否，仅 Docker 内部网络 `3001` |
| MySQL | `mysql:8.0.43` | 业务数据、会话、审计数据 | 否，仅 Docker 内部网络 `3306` |

持久化数据位于两个 Docker 命名卷：

- `hesio_mysql_data`：MySQL 数据。
- `hesio_hesio_files`：成果附件等上传文件。

容器停止、重启或仅执行普通 `docker compose down` 都不会删除这两个卷。**`docker compose down -v` 会清空卷并永久删除业务数据，本包脚本不会自动执行它。**

## 4. 停止、查看状态与排错

在本目录打开终端，或 Windows 直接双击 `stop.bat`（Unix 执行 `./stop.sh`）可停止服务，数据会保留，再次启动即可恢复。

| 操作 | Windows / Linux / macOS 通用命令 |
| --- | --- |
| 看状态 | `docker compose ps` |
| 启动或恢复 | `start.bat` / `./start.sh`，或直接 `docker compose up -d --wait` |
| 停止但保留数据 | `stop.bat` / `./stop.sh`，或 `docker compose down` |
| 看后端日志 | `docker compose logs --tail 100 server` |
| 持续跟踪日志 | `docker compose logs -f server` |
| 健康检查 | 浏览器打开 <http://localhost:18080/api/health>，正常返回 `{"ok":true,"version":"1.0.0"}` |

常见问题：

- **提示 Docker Engine is not running**：先打开 Docker Desktop，等它完成启动再重试。
- **端口被占用**：把 `.env.example` 复制为 `.env`，将 `HESIO_HTTP_PORT=18080` 改成其他空闲端口（如 `18081`），然后重新运行启动脚本；实际访问地址也相应改成 `http://localhost:18081`。某些 Windows 电脑会保留一段端口，换一个端口通常即可。
- **容器没有就绪**：`docker compose ps` 查看是哪一项不健康，再用 `docker compose logs --tail 100 server` 或 `docker compose logs --tail 100 mysql` 查看原因。

## 5. 配置（可选）

默认值仅适合本机试用。需要修改时，在解压目录把 `.env.example` 复制为 `.env` 并填写；脚本和 `docker compose` 会自动读取。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `HESIO_HTTP_PORT` | `18080` | 映射到宿主机的网页端口 |
| `TZ` | `Asia/Shanghai` | 服务时区 |
| `MYSQL_ROOT_PASSWORD` | `hesio_root_dev` | MySQL root 密码 |
| `MYSQL_DATABASE` / `MYSQL_USER` / `MYSQL_PASSWORD` | `hesio` / `hesio` / `hesio_dev` | 业务库名、账号、密码 |
| `HESIO_COOKIE_SECURE` | `false` | 仅通过 HTTPS 访问时设为 `true` |
| `HESIO_SEED` | `false` | 正常部署保持 `false`；设为 `true` 且用户表为空时写入演示数据，不需要用于试用 |
| `HESIO_AI_SECRET` | `hesio-dev-ai-secret` | AI API Key 加密密钥；有人使用自定义 AI 凭据时应更换为随机长字符串 |
| `HESIO_AI_OFFICIAL_API_KEY` | 空 | 可选的官方 AI 服务密钥；不配置不影响核心协作功能 |

注意：

1. **先改密码，再第一次启动。** MySQL 只在数据卷第一次初始化时使用这些密码。已经启动过再改 `.env` 里的密码，不会自动修改数据库里的旧密码，可能造成后端连不上库。不要在已有数据的卷上随意变更数据库名或用户。
2. 准备把服务开放给其他电脑或用于真实团队资料时，请先创建 `.env`，替换 `MYSQL_ROOT_PASSWORD`、`MYSQL_PASSWORD`、`HESIO_AI_SECRET` 为足够强的随机值，并妥善保存，不要把含真实密钥的 `.env` 发给别人或提交到仓库。
3. 默认通过 HTTP 提供页面，适合本机或可信内网试用。若对公网开放，请在其前面配置 HTTPS 反向代理并设置 `HESIO_COOKIE_SECURE=true`。
4. 程序本体可离线运行；只有主动使用依赖外部大模型的 AI 功能时，才需要另行配置对应密钥并允许访问相关 API 地址。

## 6. 手动操作与校验（可选）

不通过脚本也可以运行：

```sh
docker load -i images/hesio-images-1.0.0.tar.gz
docker compose up -d --wait
```

镜像归档的 SHA-256 记录在 `images/hesio-images-1.0.0.tar.gz.sha256`。在 Linux 可用 `cd images && sha256sum -c hesio-images-1.0.0.tar.gz.sha256` 校验；Windows PowerShell 可用 `Get-FileHash .\images\hesio-images-1.0.0.tar.gz -Algorithm SHA256` 对比记录值。若网盘转发时还提供了 ZIP 的 `.sha256` 文件，可先校验 ZIP 完整性。

本包中的镜像是 `linux/amd64` 版本。Windows x64、Linux x64 和 Intel 芯片的 Mac 可原生运行；Apple Silicon 机器需要 Docker 的 amd64 仿真，未作为默认验证环境。
