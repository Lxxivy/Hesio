# Hesio 部署手册（Spring Boot + MySQL 8）

> 适用版本：v1.0。当前部署形态为**单机单体**：Nginx 托管前端构建物并把 `/api` 同源反向代理到 Spring Boot（默认 `127.0.0.1:3001`），业务数据存 MySQL 8（库 `hesio`）。
> 旧 Node/Fastify + SQLite 版的一键部署脚本 `scripts/deploy.sh` 已随技术栈切换下线（仅存本机 `.legacy/`，不入库）；本手册是现行部署方式的唯一依据。

---

## 1. 部署拓扑

| 组件 | 路径 / 地址 | 说明 |
| --- | --- | --- |
| Nginx | `:443`（示例） | `/` 托管 `/opt/hesio/web`（`web/dist` 构建物）；`/api/` 反代到 `127.0.0.1:3001` |
| API 进程 | `/opt/hesio/server/hesio-server-1.0.0.jar` | Java 21 运行，systemd 服务 `hesio-server.service`，只监听回环地址 |
| MySQL 8 | `127.0.0.1:3306`（建议） | 库 `hesio`，字符集 `utf8mb4`；连接串由 `HESIO_DB_URL` 指定 |
| 会话 | MySQL 表 `sessions` | 服务端随机会话令牌，HttpOnly Cookie `hesio_session`，默认 7 天过期 |
| 成果附件 | `HESIO_FILES_DIR/deliverables`（建议 `/opt/hesio/data/files`） | 后端本地磁盘保存真实上传文件（随机 UUID 键），**不进数据库、不随项目 JSON/普通完整备份导出**；需与数据库一同备份。含附件备份包（ZIP）可将附件本体打包并从包恢复到新项目（恢复时写入目标实例本目录并分配新存储键） |

服务端启动时自动执行幂等建表（`schema.sql`，当前 36 张表，含 `item_deliverable_files` 附件元数据表）、重建 3 个完整性触发器，并在 `users` 表为空且 `HESIO_SEED=true` 时写入演示数据（`db/seed-data.json`）。**不需要手工执行迁移或 seed**。

## 2. 前置条件

### 2.1 服务器
- Linux x64、systemd、Nginx；
- Java 21 运行时（JDK 21 亦可）；
- MySQL 8.0（InnoDB、`utf8mb4`）。

数据库账号（需对 `hesio` 库有 CREATE/ALTER/INDEX/TRIGGER 权限，因为启动时要建表建触发器）：

```sql
CREATE DATABASE hesio CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'hesio'@'127.0.0.1' IDENTIFIED BY '请替换为强密码';
GRANT ALL PRIVILEGES ON hesio.* TO 'hesio'@'127.0.0.1';
FLUSH PRIVILEGES;
```

> 若 MySQL 开启了 binlog（8.0 默认开启），创建触发器需要有 `SUPER` 或 `log_bin_trust_function_creators=1`。服务端启动时会先 `DROP TRIGGER IF EXISTS` 再重建；遇到 `This function has none of DETERMINISTIC…` 类报错时，在 `my.cnf` 的 `[mysqld]` 段加 `log_bin_trust_function_creators=1` 后重启 MySQL，或由 DBA 执行 `SET GLOBAL log_bin_trust_function_creators=1;`。

### 2.2 本机（开发 / 构建机）
- Node.js ≥ 20、pnpm；JDK 21（`JAVA_HOME` 指向 JDK 安装目录，Gradle Wrapper 首次会联网下载 Gradle 发行版与依赖）；
- 本地开发无需预装 MySQL 服务：`pnpm run dev` 会用 `scripts/dev-mysql.mjs` 在 `127.0.0.1:3307` 拉起一个独立的 MySQL 8 实例（数据目录 `.runtime/mysql/data`，不碰本机 3306 的 MySQL80 服务）。`HESIO_MYSQL_HOME` 可覆盖 `mysqld.exe` 所在目录，`HESIO_MYSQL_PORT` 可改端口。
- 依赖安装：`pnpm run setup`。

## 3. 本地构建与验证

```bash
pnpm run setup          # 安装 web 依赖
pnpm run build          # Gradle bootJar → server/build/libs/hesio-server-1.0.0.jar；pnpm --dir web run build → web/dist
pnpm run dev            # 起本地 MySQL(3307，若未运行) + Spring Boot(3001) + Vite(5175)
```

- 本地访问：<http://127.0.0.1:5175>（Vite 把 `/api` 代理到 3001）。
- 默认空库：`HESIO_SEED` 默认 `false`，启动后没有任何账号与业务数据，请在登录页「注册新账号」创建自己的账号。
- 演示账号（仅当 `HESIO_SEED=true` 且 `users` 表为空启动时写入）：`chen` / `zhou` / `zhao` / `li` / `wang` / `lin`，密码均为 `demo1234`（`agent` 是智能体成员，不可登录）。
- 一键端到端验证：`pnpm test`（即 `node scripts/verify-e2e.mjs --local`）——会构建前后端、重建一次性库 `hesio_test`、随机端口起 jar、静态托管 dist 并做同源反代冒烟，依次运行 API 契约、各业务域回归（含通知实时流 `SSE-01`～`SSE-04`、FR-17 成果附件 `DF-01`～`DF-04`，隔离临时 `HESIO_FILES_DIR`；日期合法性 `DATE-01`）、主流程（`FLOW-A`～`D`）及无头浏览器 UI 路由/专项（含真实 Chrome 的 `UI-SSE`、`UI-DELIVERABLE`；最新共 189 项），结果写入 `docs/design/verification.md`。只验 API 可加 `--skip-ui`，复用已构建产物加 `--skip-build`（本轮实测含前后端构建为 **189/189 PASS、FAIL 0、SKIP 0**；`--skip-build` 为 PASS 187、SKIP 2）。

## 4. 服务器部署（手工步骤）

### 4.1 目录与用户

```bash
sudo useradd --system --home /opt/hesio --shell /usr/sbin/nologin hesio
sudo mkdir -p /opt/hesio/server /opt/hesio/web /opt/hesio/data/files /etc/hesio
sudo cp server/build/libs/hesio-server-1.0.0.jar /opt/hesio/server/
sudo cp -r web/dist/. /opt/hesio/web/
sudo chown -R hesio:hesio /opt/hesio
```

### 4.2 环境变量文件 `/etc/hesio/hesio.env`

```ini
PORT=3001
HESIO_DB_URL=jdbc:mysql://127.0.0.1:3306/hesio?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false
HESIO_DB_USER=hesio
HESIO_DB_PASSWORD=请替换为强密码
HESIO_SEED=false
HESIO_COOKIE_SECURE=true
HESIO_SESSION_TTL_DAYS=7
HESIO_FILES_DIR=/opt/hesio/data/files
HESIO_NOTIFICATIONS_SSE_ENABLED=true
HESIO_NOTIFICATIONS_SSE_HEARTBEAT_MS=5000
HESIO_NOTIFICATIONS_SSE_TIMEOUT_MS=0
HESIO_NOTIFICATIONS_SSE_MAX_CONNECTIONS_PER_USER=32
```

```bash
sudo chown root:hesio /etc/hesio/hesio.env && sudo chmod 640 /etc/hesio/hesio.env
```

- `HESIO_SEED`：默认 `false`，不写任何数据。设为 `true` 时仅在 `users` 表为空时写入演示数据（演示账号密码是公开的，仅用于演示与自动化测试）；**正式上线保持 `false`**，由第一位用户在登录页「注册新账号」（`POST /api/auth/register`）创建账号，再在工作台「新建项目」创建项目并成为负责人。
- `HESIO_COOKIE_SECURE=true`：站点走 HTTPS 时开启（会话 Cookie 带 `Secure`）；纯 HTTP 调试时保持 `false`。
- `HESIO_FILES_DIR=/opt/hesio/data/files`：FR-17 成果附件真实文件的本地根目录（默认 `./data/files`，相对服务进程工作目录）。该目录必须仅由 `hesio` 用户可写，**不要**纳入 Nginx `/opt/hesio/web` 静态站点或任何静态 location 暴露；附件只能通过鉴权端点 `GET /api/deliverables/:id/file` 读取。更换目录或迁机时可整体复制该目录并保持数据库备份与目录快照一致，也可在产品内由项目负责人下载「含附件备份包（ZIP）」并在目标实例恢复为新项目（目标实例需配置可写的 `HESIO_FILES_DIR`，附件会落盘并分配新存储键；包上限 96 MB、单附件 20 MB、合计 64 MB）。
- `HESIO_NOTIFICATIONS_SSE_*`：FR-11 通知实时事件流的四个可选参数（完整默认值见第 6 节），演示/测试可用上例显式固定。默认启用 SSE、心跳 5 秒、不设主动超时、每用户最多 32 条并发连接；它们只管 `GET /api/notifications/events` 的推送通道，不改变通知写入或 REST 列表。设为禁用或通道失败时业务接口仍工作；状态在单 JVM 内存中，无数据库迁移或额外存储目录。

### 4.3 systemd 单元 `/etc/systemd/system/hesio-server.service`

```ini
[Unit]
Description=Hesio API (Spring Boot)
After=network.target mysql.service
Wants=mysql.service

[Service]
Type=simple
User=hesio
Group=hesio
EnvironmentFile=/etc/hesio/hesio.env
ExecStart=/usr/bin/java -Xms256m -Xmx512m -jar /opt/hesio/server/hesio-server-1.0.0.jar
Restart=on-failure
RestartSec=5
SuccessExitStatus=143
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now hesio-server
sudo systemctl status hesio-server --no-pager
```

日志应出现：`schema ready (… statements)`、`integrity triggers ready`、`Tomcat started on port 3001`、`Started HesioApplication`。

### 4.4 Nginx 站点（示例）

```nginx
server {
    listen 443 ssl http2;
    server_name hesio.example.com;

    ssl_certificate     /etc/letsencrypt/live/hesio.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hesio.example.com/privkey.pem;

    root  /opt/hesio/web;
    index index.html;

    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location /api/ {
        proxy_pass http://127.0.0.1:3001;   # 不带 URI，原样保留 /api 前缀
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        # FR-11 通知 SSE（/api/notifications/events）需要逐帧流式转发；心跳默认每 5 秒，60 秒读超时足够。
        proxy_buffering off;
        proxy_cache off;
        # FR-17 单文件上限 20 MB、multipart 上限 21 MB；放宽到 25m 让应用自己返回可读 JSON 413。
        client_max_body_size 25m;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

> 后端未开启 CORS：请保持前端与 `/api` 同源（同域名经 Nginx 反代），不要把 Vite 开发端口直接对外。`/opt/hesio/web` 需对 Nginx 工作进程可读（`hesio:hesio` 且目录 755 即可）。
>
> `proxy_buffering off` 使通知 SSE 的 `ready`/`notification`/心跳及时到达浏览器（后端还发送 `Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`）；如果前面还有 CDN/WAF/负载均衡，同样需关闭对事件流的响应缓冲/变换，且读空闲超时不能短于心跳间隔。只对这些响应禁用缓冲；静态缓存、普通 API 和附件上传保持原配置。前端每用户默认最多 32 条 SSE 连接是单后端实例口径，浏览器多标签页会分别占一条。

## 5. 首次部署后的验证

```bash
# 1) 进程与端口
systemctl is-active hesio-server
ss -ltnp | grep -E '3001|443'

# 2) 健康检查（经 Nginx）
curl -fsS https://hesio.example.com/api/health          # {"ok":true,"version":"1.0.0"}

# 3) 注册 / 登录冒烟（-c 保存 Cookie，-b 带上 Cookie）
#    空库首次使用：注册一个账号（201，响应 Set-Cookie）
curl -sS -c /tmp/hesio.jar -H 'Content-Type: application/json' \
  -d '{"username":"alice","name":"Alice","password":"change-me-123"}' \
  https://hesio.example.com/api/auth/register
#    之后每次登录
curl -sS -c /tmp/hesio.jar -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"change-me-123"}' \
  https://hesio.example.com/api/auth/login
curl -sS -b /tmp/hesio.jar https://hesio.example.com/api/projects
curl -sS -b /tmp/hesio.jar https://hesio.example.com/api/notifications
```

浏览器打开站点：空库（`HESIO_SEED=false`，默认）先点「注册新账号」创建账号并登录；以 `HESIO_SEED=true` 启动的演示环境可用 `chen / demo1234` 登录。登录后应能进入工作台、项目看板等页面；新账号没有项目时在工作台点「新建项目」创建第一个项目，系统会自动生成默认阶段并把你设为负责人。

## 6. 运行参数

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3001` | HTTP 监听端口（`server.port`） |
| `HESIO_DB_URL` | `jdbc:mysql://127.0.0.1:3307/hesio?...` | JDBC 连接串（生产改为 3306 或实际地址） |
| `HESIO_DB_USER` / `HESIO_DB_PASSWORD` | `hesio` / `hesio_dev` | 数据库账号（生产务必改密码） |
| `HESIO_SEED` | `false` | 设为 `true` 时在空库首次启动时写入演示种子数据（仅演示/测试用） |
| `HESIO_COOKIE_SECURE` | `false` | HTTPS 站点请设 `true` |
| `HESIO_SESSION_TTL_DAYS` | `7` | 会话有效期（天） |
| `HESIO_SESSION_SECRET` | 空 | 预留，当前会话令牌为随机值存库，可不设置 |
| `HESIO_FILES_DIR` | `./data/files` | 成果附件真实文件存储根目录；生产建议 `/opt/hesio/data/files`（属主 `hesio`、不对外静态暴露） |
| `HESIO_NOTIFICATIONS_SSE_ENABLED` | `true` | 通知 SSE 开关（`hesio.notifications.sse.enabled`）；`false` 时 `/api/notifications/events` 返回 `503 event_stream_disabled`，不启动心跳/分发线程 |
| `HESIO_NOTIFICATIONS_SSE_HEARTBEAT_MS` | `5000` | 心跳注释 `: ping <毫秒时间戳>` 间隔，单位毫秒（最小有效值 100）；也通过 `ready.heartbeatMs` 告知客户端 |
| `HESIO_NOTIFICATIONS_SSE_TIMEOUT_MS` | `0` | 连接主动超时毫秒；`0` 表示不主动超时（负值按 0），半开连接由心跳写失败回收 |
| `HESIO_NOTIFICATIONS_SSE_MAX_CONNECTIONS_PER_USER` | `32` | 每用户并发 SSE 上限（小于 1 按 1）；超出新连接在建立流前返回 `429 too_many_event_streams`，不挤出旧连接 |

## 7. 备份与回滚

```bash
# 逻辑备份（含触发器；建议每天定时）
mysqldump --single-transaction --routines --triggers -u hesio -p hesio > hesio_$(date +%F).sql

# 同时备份上传的成果附件本体（与数据库备份取相近时点）
tar -C /opt/hesio -czf /var/backups/hesio-files_$(date +%F).tgz data/files

# 回滚数据库
mysql -u root -p hesio < hesio_2026-12-15.sql

# 回滚附件目录（停服后先保存当前目录，再解包）
sudo systemctl stop hesio-server
sudo tar -C /opt/hesio -xzf /var/backups/hesio-files_2026-12-15.tgz
sudo chown -R hesio:hesio /opt/hesio/data/files
sudo systemctl start hesio-server

# 回滚应用：保留上一版 jar 与 dist，覆盖 /opt/hesio/* 后重启
sudo systemctl restart hesio-server && sudo systemctl reload nginx
```

- 会话存表，回滚应用版本不影响已有登录（Cookie 名、格式未变）。
- 审计表 `audit_log` 由触发器保证只能追加；恢复备份会整体覆盖当天增量，请先另存当前库。
- `mysqldump` **不包含** `HESIO_FILES_DIR/deliverables/` 下的成果附件本体；项目 JSON 导出和产品内 JSON「完整备份」也只带交付物元数据、不带二进制。生产备份应继续让 MySQL 备份与附件目录归档配套保存和恢复，否则用 JSON 恢复后交付物只剩元数据（页面明确显示「仅元数据记录，无附件文件」）。产品内「含附件备份包（ZIP）」是另一种可携带附件本体的路径：项目 owner 在设置页数据面板下载，恢复时在目标实例 `HESIO_FILES_DIR` 保存真实文件并分配新键；该包不是数据库整库备份，仍不能替代 MySQL 备份，且单包受限 96 MB（单附件 20 MB、合计 64 MB），更适用于项目级迁移和恢复演练。

## 8. 日志与排障

| 现象 | 排查 |
| --- | --- |
| 服务起不来 | `journalctl -u hesio-server -n 200 --no-pager`；多为数据库连不上或账号权限不足 |
| 启动报触发器/函数权限错 | 见 2.1 的 `log_bin_trust_function_creators=1` |
| 页面正常但接口 401 | `HESIO_COOKIE_SECURE=true` 而站点是 HTTP；或浏览器禁用了 Cookie |
| 接口 502 | API 未起；`curl http://127.0.0.1:3001/api/health` 直连确认 |
| 中文乱码 | 连接串需 `characterEncoding=utf8`；库与表均为 `utf8mb4` |
| 上传成果附件返回 Nginx 413 HTML 或约 1 MB 即失败 | 检查 `/api/` 的 `client_max_body_size` 至少 `25m`；应用自身的限制是单文件 20 MB、multipart 21 MB，超限返回 JSON `413 file_too_large` |
| 新上传/下载附件 404「成果附件不存在」或页面显示「仅元数据」 | 核对 `HESIO_FILES_DIR` 是否指向实际数据目录、进程用户对 `deliverables/` 是否有读写权限、该目录是否随数据库备份一并迁入；数据库里的附件元数据行缺失也会视为无附件 |
| 顶栏/通知中心长期显示「正在连接实时通知…」「重连中…」或断线后无法自动恢复 | 浏览器直接访问 `GET /api/notifications/events`（带登录 Cookie）应切换为 `text/event-stream` 并立即收到 `event: ready`；检查 Nginx/上游是否开启响应缓冲、`proxy_read_timeout` 是否短于心跳、HTTP/1.1 代理配置是否正确。`503 event_stream_disabled` 表示 `HESIO_NOTIFICATIONS_SSE_ENABLED=false`；`503 event_stream_unavailable` 表示分发器关闭或计数异常；`429 too_many_event_streams` 表示该用户连接已满（例如多标签/未关闭的调试客户端），断开旧连接或重启客户端后重连。仅 SSE 不可用时页面会保持非 live 状态并仍可通过「刷新通知」走 REST 对账，不会伪造实时成功 |
| 重新初始化演示数据 | 停服后 `DROP DATABASE hesio; CREATE DATABASE hesio …`，以 `HESIO_SEED=true` 启动；要回到空库则去掉该变量（默认 `false`）重启 |

## 9. 安全与运维注意事项

- 生产保持 `HESIO_SEED=false` 并在登录页自建账号，不要带入演示账号；`hesio_dev` 只是本地默认值。注册接口是公开的，面向公网开放时建议在网关层限制注册入口或增加邀请校验。
- Cookie 为 HttpOnly 会话令牌，配合 HTTPS + `HESIO_COOKIE_SECURE=true` 使用；服务端不做 CSRF token（同站 Cookie，写接口为 JSON 请求）。
- MySQL 只监听回环 / 内网，不对公网开放 3306；`hesio` 账号只授予 `hesio.*`。
- 审计只追加由数据库触发器强制；不要给应用账号 `DROP`/`SUPER` 级权限，以免绕过。
- Java 进程以 `hesio` 系统用户运行，jar 与 dist 只读属主为 `hesio`。
- 附件目录不要放在 Web 根目录下，也不要给 Nginx 增加直接指向 `deliverables/` 的静态路径；下载安全响应头由 Spring Boot 控制器设置。MP/病毒扫描等不在本版范围。

## 10. 已知限制

- 提供自助注册（登录页 `POST /api/auth/register`，字段 `username` / `name` / `password`，可选 `email`），登录后可在账号设置中自助编辑个人资料、校验当前密码后修改密码（保留当前会话、撤销其他设备会话）以及查看并退出其他登录设备；暂无找回密码、邮箱验证、账号停用与管理员后台，这些操作仍需直接维护数据库。项目成员与角色通过项目内成员接口管理。
- 不内置 TLS 与静态托管，均由 Nginx 承担；后端不启用 CORS，要求同源部署。
- 单机单体：会话表 + MySQL，无 Redis / 共享会话，不支持多实例水平扩展。
- 通知 SSE 的已认证连接表、每用户并发计数、心跳与待发队列都在单个 Spring Boot JVM 内存中（默认心跳 5 秒、每用户上限 32、队列 4096）；没有跨实例广播、事件持久化或断线重放，队列满会丢弃待发实时事件。它只加速在线界面更新，REST 通知列表/未读数仍是权威来源，重连或手动刷新会重新对账；重启/切换实例后客户端自动重连即可。要横向扩展后端须替换为共享消息通道，本版不提供。
- 成果附件使用本地磁盘（单节点）；不支持多实例共享对象存储、断点续传、在线预览、OCR 或病毒扫描；项目 JSON/CSV 与普通 JSON 备份不包含文件本体。项目级跨机迁移可在设置页下载含附件备份包（ZIP，owner、校验清单与每个附件 SHA-256，包 96 MB/单附件 20 MB/合计 64 MB）并从包恢复；整库迁移或容灾仍须按第 7 节同时迁移 MySQL 备份与 `HESIO_FILES_DIR` 附件目录，含附件 ZIP 不替代数据库备份。
- 旧的 Node/SQLite 一键部署（`scripts/deploy.sh`、`/opt/hesio/server` 的 `node dist/index.js`、`/var/lib/hesio/hesio.db`、`aiplat` 站点）已随本版切换废弃，请勿混用。
