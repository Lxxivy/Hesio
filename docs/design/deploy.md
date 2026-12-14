# Hesio 部署手册

> 适用版本：v1.0（server `1.0.0`）。部署形态为**单机单体应用**：Fastify API + SQLite + 静态 Vue 构建物 + Nginx 同源反向代理。
> 权威实现：`scripts/deploy.sh`（构建、上传、备份、迁移、systemd、Nginx、健康检查一次性完成）。`deploy/` 下的 unit/nginx 文件是本机部署参考，因 `/deploy/` 被 `.gitignore` 忽略，不随仓库分发；等价内容内嵌在部署脚本中。

---

## 1. 部署拓扑

| 组件 | 路径 / 地址 | 说明 |
| --- | --- | --- |
| API 进程 | `/opt/hesio/server` | `node dist/index.js`，只监听 `127.0.0.1:3000` |
| 静态站点 | `/var/www/hesio` | `web/dist` 产物，Nginx 直接托管 |
| SQLite | `/var/lib/hesio/hesio.db` | 目录仅 `hesio` 用户可写 |
| systemd | `hesio-api.service` | `User=hesio`，启动前自动执行幂等迁移 |
| Nginx | `sites-available/hesio` | 80 端口 ACME/跳转，443 终止 TLS；`/api/` 反代到 3000 |
| 日志 | `journalctl -u hesio-api`；`/var/log/nginx/hesio-*.log` | 应用与访问日志分离 |

同源约束：前端只请求相对路径 `/api/*`，不使用 CORS，不使用 Cookie `Domain`；`VITE_API_MODE=live`、`VITE_API_BASE=/api` 在构建时注入。

---

## 2. 前置条件

### 2.1 服务器

- Ubuntu 22.04/24.04/26.04 x86_64，root SSH 或可 `sudo` 的部署账号；
- Node.js **≥ 22**（`node -v`；与 `server/package.json` 的 `engines` 一致）；
- pnpm（建议 11.x，与仓库 lockfile v9 兼容）；
- Nginx ≥ 1.18，`curl`、`openssl`、`runuser`；
- **已签发的 TLS 证书**：默认读取 `/etc/letsencrypt/live/<DEPLOY_HOST>/` 下的 `fullchain.pem` 与 `privkey.pem`；证书不存在时脚本会拒绝启动，避免用 `Secure` Cookie 跑在 HTTP 上；
- 安全组/防火墙放行 22、80、443；3000 不对公网开放。

首次准备：

```bash
sudo apt-get update
sudo apt-get install -y nginx curl openssl build-essential python3
# Node.js 22（示例，按发行版调整）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo corepack enable
sudo corepack prepare pnpm@11 --activate
node -v && pnpm -v
```

证书（如尚未申请，示例；IP 证书需 CA 支持 IP SAN）：

```bash
sudo certbot certonly --standalone -d <DOMAIN_OR_IP>
```

已有证书放在其他目录时，通过 `TLS_CERT_DIR=/path/to/live-dir` 覆盖。

### 2.2 本机

- Node.js ≥ 22、pnpm、`bash`、`tar`、`ssh`、`scp`；
- 能免交互 SSH 登录目标机（脚本使用 `BatchMode=yes`，不会提示密码）：

```bash
ssh -i ~/.ssh/hesio_aliyun root@47.118.54.204 'echo ok'
```

- Windows 建议用 Git Bash 或 WSL 运行；`scripts/deploy.sh` 已处理 Git Bash 的路径转换。

---

## 3. 本地构建与冒烟（不依赖服务器）

```bash
pnpm --dir server install --frozen-lockfile
pnpm --dir server run build
pnpm --dir web install --frozen-lockfile
VITE_API_MODE=live VITE_API_BASE=/api pnpm --dir web run build
node scripts/smoke.mjs --local
```

期望输出：

```text
PASS  GET  /api/health -> 200 ok=true version=1.0.0
PASS  POST /api/auth/login -> 200 user=陈晓豪 (chen)
PASS  GET  /api/projects -> 200 items=3
SMOKE PASS (local: 3/3 请求通过)
```

`smoke.mjs --local` 会新建临时 SQLite、执行迁移与种子、随机端口启动 `server/dist/index.js`（`NODE_ENV=production`、`DB_PATH`、`SESSION_SECRET`、`COOKIE_SECURE=false`），结束后清理；不会触碰 `server/data/`。

---

## 4. 一键部署（推荐）

```bash
DEPLOY_HOST=47.118.54.204 \
DEPLOY_KEY=~/.ssh/hesio_aliyun \
bash scripts/deploy.sh
```

脚本按顺序执行：

1. `pnpm install --frozen-lockfile` + `server` / `web` 生产构建；
2. 用仓库 `seed` 在本地生成演示 SQLite（仅首次或 `--reset-db` 时传到服务器）；
3. 打包 `server/{dist,package.json,pnpm-lock.yaml,pnpm-workspace.yaml}` 与 `web/dist`，`scp` 到 `/tmp/hesio-deploy-*`；
4. 服务器上备份当前 `server/dist`、`web`、DB、unit、Nginx 站点到 `/opt/hesio/backups/<时间戳>/`；
5. 停 `hesio-api`，解包 server，`pnpm install --prod --frozen-lockfile`（`better-sqlite3` 在服务器 Node 上重新安装，不能上传 Windows 的 `node_modules`）；
6. 首次部署安装种子库；执行 `dist/db/migrate.js`（幂等）；
7. 写 systemd unit：保留已有 `SESSION_SECRET`，首次部署自动生成 32 字节随机密钥；`daemon-reload`、`enable`、`restart`；
8. 轮询 `http://127.0.0.1:3000/api/health`，失败则打印 `journalctl` 并非零退出；
9. 替换 `web/dist`，写 Nginx 站点（80 ACME/跳转、443 静态 + `/api/` 反代），移除已停用 `aiplat` 的 enabled 残留，`nginx -t` 后 reload；
10. 校验 `https://<DEPLOY_HOST>/api/health`（本机 `--resolve`），成功输出 release、backup 与 health。

常用选项：

| 选项 | 用途 |
| --- | --- |
| `--skip-build` | 复用现有 `server/dist`、`web/dist`（本地已构建时更快） |
| `--no-seed` | 不生成/不安装种子库（保留服务器现有 DB） |
| `--reset-db` | **危险**：用种子库替换服务器 DB（迁移前会把旧 DB 备份到备份目录） |
| `--dry-run` | 只构建、打包、生成本地种子库，不连接服务器 |
| `--host` / `--key` / `--port` | 等价于 `DEPLOY_HOST` / `DEPLOY_KEY` / `DEPLOY_PORT` |

其他可覆盖环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DEPLOY_USER` | `root` | SSH 用户；需 root 或等价权限 |
| `APP_DIR` | `/opt/hesio/server` | API 发布目录 |
| `WEB_DIR` | `/var/www/hesio` | 静态根目录 |
| `DATA_DIR` | `/var/lib/hesio` | 数据目录，systemd 只写这里 |
| `DB_PATH` | `${DATA_DIR}/hesio.db` | 必须位于 `DATA_DIR` 下 |
| `SERVICE_NAME` | `hesio-api` | systemd 服务名 |
| `TLS_CERT_DIR` | `/etc/letsencrypt/live/${DEPLOY_HOST}` | 证书目录 |
| `ACME_ROOT` | `/var/www/aiplat-challenge` | HTTP-01 challenge 根目录 |
| `PUBLIC_URL` | 空 | 设置后额外校验 `${PUBLIC_URL}/api/health` |

首次部署建议先 dry-run 检查产物：

```bash
DEPLOY_HOST=47.118.54.204 bash scripts/deploy.sh --dry-run --skip-build
```

---

## 5. 首次部署后的验证

```bash
# 1) 服务状态
sudo systemctl status hesio-api --no-pager
sudo journalctl -u hesio-api -n 80 --no-pager

# 2) 直连 API（绕过 Nginx）
curl -fsS http://127.0.0.1:3000/api/health

# 3) 同源 HTTPS
curl -fsS https://47.118.54.204/api/health

# 4) 真实登录/列表冒烟（3 个请求）
node scripts/smoke.mjs --url https://47.118.54.204

# 5) 浏览器打开站点，用演示账号登录
#    chen / demo1234（owner），zhou / demo1234（member），zhao / demo1234（viewer）
```

`smoke.mjs --url` 只读：`GET /api/health`、`POST /api/auth/login`、`GET /api/projects`；不会写业务数据，但登录会写 `sessions` 与 `audit_log`（审计表只追加）。

---

## 6. 运行参数（systemd Environment）

生产 unit 由 `scripts/deploy.sh` 生成；手工安装时可用 `deploy/hesio-api.service` 作参考（该目录不入库）。

| 变量 | 值 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `production` | 生产模式；禁止执行 seed |
| `HOST` | `127.0.0.1` | 仅本机监听 |
| `PORT` | `3000` | Nginx upstream 对应端口 |
| `DB_PATH` | `/var/lib/hesio/hesio.db` | 也兼容 `DATABASE_PATH`（优先级更高） |
| `SESSION_SECRET` | 随机 64 hex | 首选部署生成并保留；轮换会使所有会话失效 |
| `COOKIE_SECURE` | `true` | HTTPS 下必须为 true |
| `TRUST_PROXY` | `true` | 位于 Nginx 后，用于正确识别协议/IP |
| `SESSION_TTL_DAYS` | `7` | Cookie/会话有效期 |

服务端只依赖环境变量，不读取 `.env` 文件。unit 内含密钥，权限设为 `0600`。

服务单元要点（完整内容见 `scripts/deploy.sh`）：

```ini
[Service]
User=hesio
WorkingDirectory=/opt/hesio/server
Environment=DB_PATH=/var/lib/hesio/hesio.db
Environment=SESSION_SECRET=<64-hex>
ExecStartPre=/usr/bin/node dist/db/migrate.js
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
ProtectSystem=strict
ReadWritePaths=/var/lib/hesio
StateDirectory=hesio
```

---

## 7. 手工部署（脚本不可用时）

以下步骤与脚本等价，供无 bash/受限网络时参照。命令均以在仓库根目录执行为前提。

### 7.1 构建并打包

```bash
pnpm --dir server install --frozen-lockfile
pnpm --dir server run build
pnpm --dir web install --frozen-lockfile
VITE_API_MODE=live VITE_API_BASE=/api pnpm --dir web run build

tar -czf /tmp/hesio-server.tgz -C server \
  dist package.json pnpm-lock.yaml pnpm-workspace.yaml
tar -czf /tmp/hesio-web.tgz -C web/dist .
```

首次部署的演示库（本地执行；`NODE_ENV` 必须不是 `production`）：

```bash
cd server
NODE_ENV=development DATABASE_PATH=/tmp/hesio-seed.db pnpm run seed
cd ..
```

### 7.2 服务器目录与用户

```bash
sudo useradd --system --home-dir /opt/hesio --no-create-home \
  --shell /usr/sbin/nologin hesio || true
sudo install -d -o root -g root -m 0755 /opt/hesio/server /var/www/hesio
sudo install -d -o hesio -g hesio -m 0750 /var/lib/hesio
```

### 7.3 上传并安装

```bash
scp /tmp/hesio-server.tgz /tmp/hesio-web.tgz root@HOST:/tmp/
sudo systemctl stop hesio-api 2>/dev/null || true
sudo tar -xzf /tmp/hesio-server.tgz -C /opt/hesio/server
sudo find /var/www/hesio -mindepth 1 -maxdepth 1 -exec rm -rf {} +
sudo tar -xzf /tmp/hesio-web.tgz -C /var/www/hesio
cd /opt/hesio/server && sudo pnpm install --prod --frozen-lockfile
```

首次部署数据库（已有数据库时跳过；替换前务必停服并备份）：

```bash
sudo install -o hesio -g hesio -m 0640 /tmp/hesio-seed.db /var/lib/hesio/hesio.db
sudo runuser -u hesio -- env NODE_ENV=production \
  DB_PATH=/var/lib/hesio/hesio.db /usr/bin/node /opt/hesio/server/dist/db/migrate.js
```

### 7.4 systemd

```bash
sudo install -m 0600 deploy/hesio-api.service /etc/systemd/system/hesio-api.service
# 编辑 SESSION_SECRET（openssl rand -hex 32）与 node 路径；确认 DB_PATH
sudo systemctl daemon-reload
sudo systemctl enable --now hesio-api
curl -fsS http://127.0.0.1:3000/api/health
```

若手工安装时 `ExecStartPre` 迁移失败，先看 `journalctl -u hesio-api -n 80`；不要跳过迁移直接启动。

### 7.5 Nginx

```bash
sudo install -m 0644 deploy/nginx-hesio.conf /etc/nginx/sites-available/hesio
sudo ln -sfn /etc/nginx/sites-available/hesio /etc/nginx/sites-enabled/hesio
# 若旧的 aiplat 站点仍启用且服务已停：sudo rm -f /etc/nginx/sites-enabled/aiplat
sudo nginx -t && sudo systemctl reload nginx
```

替换配置中的 `server_name`、证书路径与 `root`；`location /api/` 必须代理到 `127.0.0.1:3000`，且站点中不能同时存在旧的 `/api` location。

---

## 8. 备份与回滚

### 8.1 自动备份

每次部署在 `/opt/hesio/backups/<YYYYMMDD-HHMMSS>/` 保存：

- `server-dist.tgz`、`package.json`、lock/workspace（旧 API 产物与依赖清单）；
- `web.tgz`（旧静态站点）；
- `hesio.db`（停服后的 SQLite 一致性拷贝）；
- `hesio-api.service`、`nginx-hesio.conf`（旧配置）。

脚本保留最近 5 份备份。数据库是单文件 SQLite，停服拷贝即可作为一致性备份；不要用 `cp` 抢在写事务中拷贝 WAL 模式数据库。

### 8.2 回滚步骤

```bash
sudo systemctl stop hesio-api
sudo rm -rf /opt/hesio/server/dist
sudo tar -xzf /opt/hesio/backups/<STAMP>/server-dist.tgz -C /opt/hesio/server
sudo cp -a /opt/hesio/backups/<STAMP>/{package.json,pnpm-lock.yaml,pnpm-workspace.yaml} /opt/hesio/server/ 2>/dev/null || true
cd /opt/hesio/server && sudo pnpm install --prod --frozen-lockfile

sudo find /var/www/hesio -mindepth 1 -maxdepth 1 -exec rm -rf {} +
sudo tar -xzf /opt/hesio/backups/<STAMP>/web.tgz -C /var/www/hesio

sudo cp -a /opt/hesio/backups/<STAMP>/hesio-api.service /etc/systemd/system/
sudo cp -a /opt/hesio/backups/<STAMP>/nginx-hesio.conf /etc/nginx/sites-available/hesio
sudo systemctl daemon-reload
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl start hesio-api
```

如果新版本已执行不兼容的 schema 迁移，仅回滚代码不够；停服后用备份的 `hesio.db` 覆盖 `/var/lib/hesio/hesio.db`（并删除 `-wal`/`-shm`），再启动旧版本。迁移脚本只前进、不自动降级。

### 8.3 数据库单独备份

```bash
sudo systemctl stop hesio-api
sudo cp -a /var/lib/hesio/hesio.db /var/lib/hesio/backups/hesio-$(date +%F-%H%M).db
sudo systemctl start hesio-api
```

---

## 9. 日志与排障

```bash
sudo systemctl status hesio-api --no-pager
sudo journalctl -u hesio-api -f
sudo tail -f /var/log/nginx/hesio-error.log
sudo tail -f /var/log/nginx/hesio-access.log
sudo nginx -t
curl -i http://127.0.0.1:3000/api/health
curl -i https://<HOST>/api/health
```

| 现象 | 优先检查 |
| --- | --- |
| 502/504 | `systemctl status hesio-api`；API 是否监听 3000；Nginx upstream 是否 3000 |
| 401 循环 | `COOKIE_SECURE=true` 但通过 HTTP 访问；`TRUST_PROXY`；浏览器是否拒绝自签证书 |
| 登录 500 | `journalctl`；DB 权限（`hesio` 用户需可写 DB 目录）；迁移是否成功 |
| 静态 404 | `/var/www/hesio/index.html` 是否存在；Nginx `root`；SPA fallback |
| `nginx -t` 证书错误 | `TLS_CERT_DIR`、证书续期时间、私钥权限（nginx 用户需可读） |
| 部署脚本健康检查失败 | 脚本已打印最后 60 行 journal；修复后重跑（未 `--reset-db` 不会覆盖 DB） |
| 22 端口超时 | 本机网络/安全组/白名单；脚本不重试 SSH，避免误判与重复部署 |

SQLite 诊断（只读）：

```bash
sqlite3 /var/lib/hesio/hesio.db 'select count(*) from users; select count(*) from items;'
```

---

## 10. 安全与运维注意事项

- `SESSION_SECRET` 只存在于 `/etc/systemd/system/hesio-api.service`（0600）；轮换后所有登录会话立即失效。
- SQLite 文件权限 `0640 hesio:hesio`；不要用 root 直接启动 API，否则会生成 root 所有的 WAL 文件导致服务无法写。
- 所有 API 写操作落 `audit_log`；审计表由 DB 触发器禁止 UPDATE/DELETE，不要尝试清理“测试审计”。
- 生产环境演示账号密码均为 `demo1234`，仅用于验收/演示。对公网开放前应改为真实账号体系或限制访问范围；当前版本没有改密接口。
- 定期备份 `/var/lib/hesio/hesio.db` 与 `/etc/letsencrypt`；证书续期后执行 `systemctl reload nginx`。
- `/api` 只允许同源；不要额外加 CORS 或把 3000 暴露到公网。
- 静态资源可长缓存；`index.html` 必须 no-store/no-cache，避免发版后客户端加载旧入口。

---

## 11. 已知限制

- 单机 SQLite，不支持多实例/并发写横向扩展；部署过程会短暂停服（秒级），不承诺零停机。
- 部署脚本的 systemd/Nginx 配置为单站点、单 API 实例设计；同机多站点需自行拆分 `server_name` 与 upstream。
- `scripts/deploy.sh` 要求目标机已有有效证书；脚本不自动申请/续期证书。无证书时必须先完成 §2.1。
- 种子演示数据中，campus 项目因 `projects.project_key` 唯一约束使用 `CAMP-####` 作为新事项前缀，但保留了一条历史编号 `HE-0162`（「内测邀请名单整理」）。这是演示数据遗留，不影响主项目 Hesio 的 `HE-####` 编号一致性与接口行为。
- 生产构建仍会打包 `mock` 数据 chunk（仅用于本地 mock 开关/种子来源之一），但 `VITE_API_MODE=live` 下运行时不会回退到 mock；验收以真实 API 请求为准。
- 本版本未接入外部大模型；FR-13 的 agent 参与者、委派/承接仅为最小实现（参与者类型 + 记录与展示）。
- 本文件不覆盖多机、容器编排、对象存储、CDN、WAF、监控告警等生产增强项。

---

## 12. 本次部署记录

| 项 | 结果 |
| --- | --- |
| 本地构建 | `pnpm --dir server run build` PASS；`pnpm --dir web run build`（live）PASS |
| 本地冒烟 | `node scripts/smoke.mjs --local` PASS（3/3） |
| 远程 SSH | 2026-12-15 共 3 次尝试，均 exit 255、无 banner：① `ssh -p 22`（ConnectTimeout=12s）超时；② `ssh -p 22`（ConnectTimeout=15s）返回 `connect to host 47.118.54.204 port 22: Connection timed out`；③ `ssh -p 443`（ConnectTimeout=15s）返回 `connect to host 47.118.54.204 port 443: Connection timed out`。判定为网络/安全组不可达，按约定停止重试 |
| 远程部署 | 未执行（22/443 均不可达）；部署脚本与配置已交付，可在网络恢复后直接重跑 |

> SSH 可达后执行：`DEPLOY_HOST=47.118.54.204 DEPLOY_KEY=~/.ssh/hesio_aliyun bash scripts/deploy.sh --skip-build`，再按 §5 验证并记录实际 release/健康结果。
