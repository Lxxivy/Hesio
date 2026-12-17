#!/usr/bin/env node
// Hesio 端到端验证入口（Spring Boot + MySQL 8 栈）：
//   一次性 E2E 库（hesio_test，重建后由服务端启动时建表 + seed）
//   → 真实 Spring Boot jar（随机端口）→ 静态托管 + /api 反代 → API 契约与各功能域用例 → 四条主流程
//   → headless Chrome 全部主路由渲染与各业务界面全流程检查。
// 用法：node scripts/verify-e2e.mjs --local
// 前置：MySQL 8 已在 127.0.0.1:3307 就绪（node scripts/dev-mysql.mjs）；JDK 21 可用（JAVA_HOME 或 PATH）。
// 退出码：0 = 全部 PASS（或显式 SKIP）；1 = 存在 FAIL；2 = 参数错误。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REPORT,
  ROOT,
  SERVER_DIR,
  WEB_DIR,
  addResult,
  ctx,
  getFreePort,
  results,
  runCheck,
  runPnpm,
  softNotes,
  startStaticProxy,
  stopChild,
  stripAnsi,
  tail,
  waitFor,
} from './e2e/harness.mjs';
import { E2E_DB, MYSQL_PORT, mysqlQuery, resetE2eDatabase } from './e2e/db-mysql.mjs';
import { runApiChecks } from './e2e/api-checks.mjs';
import { runAgentsChecks } from './e2e/agents-checks.mjs';
import { runFlows } from './e2e/flows.mjs';
import { runAiChecks } from './e2e/ai-checks.mjs';
import { runCanvasChecks } from './e2e/canvas-checks.mjs';
import { runDataChecks } from './e2e/data-checks.mjs';
import { runMembersChecks } from './e2e/members-checks.mjs';
import { runContribChecks } from './e2e/contrib-checks.mjs';
import { runNotifChecks } from './e2e/notif-checks.mjs';
import { runResourcesChecks } from './e2e/resources-checks.mjs';
import { runImpactChecks } from './e2e/impact-checks.mjs';
import { runArchiveChecks } from './e2e/archive-checks.mjs';
import { runArchiveCloseoutChecks } from './e2e/archive-closeout-checks.mjs';
import { runHierarchyChecks } from './e2e/hierarchy-checks.mjs';
import { runLifecycleChecks } from './e2e/lifecycle-checks.mjs';
import { runPlanVersionChecks } from './e2e/plan-version-checks.mjs';
import { runDepartmentsChecks } from './e2e/departments-checks.mjs';
import { runDeliverableFileChecks } from './e2e/deliverable-file-checks.mjs';
import { runBackupPackageChecks } from './e2e/backup-package-checks.mjs';
import { runDateChecks } from './e2e/date-checks.mjs';
import { runAccountChecks } from './e2e/account-checks.mjs';
import { runProfileChecks } from './e2e/profile-checks.mjs';
import { runCalendarChecks } from './e2e/calendar-checks.mjs';
import { runBlockReleaseChecks } from './e2e/block-release-checks.mjs';
import { runBatchEditChecks } from './e2e/batch-edit-checks.mjs';
import { runAuditChecks } from './e2e/audit-checks.mjs';
import { runIssueAcceptanceChecks } from './e2e/issue-acceptance-checks.mjs';
import { runNotificationStreamChecks } from './e2e/notification-stream-checks.mjs';
import { runUiChecks } from './e2e/ui-checks.mjs';
import { runContribUiChecks } from './e2e/contrib-ui-checks.mjs';
import { runContributionCsvChecks } from './e2e/contribution-csv-checks.mjs';
import { runDeliverableUiChecks } from './e2e/ui-deliverable-checks.mjs';
import { runAccountUiChecks } from './e2e/ui-account-checks.mjs';
import { runProfileUiChecks } from './e2e/ui-profile-checks.mjs';
import { runCalendarUiChecks } from './e2e/ui-calendar-checks.mjs';
import { runBlockReleaseUiChecks } from './e2e/ui-block-release-checks.mjs';
import { runBatchEditUiChecks } from './e2e/ui-batch-edit-checks.mjs';
import { runAuditUiChecks } from './e2e/ui-audit-checks.mjs';
import { runIssueAcceptanceUiChecks } from './e2e/ui-issue-acceptance-checks.mjs';
import { runNotificationRealtimeUiChecks } from './e2e/ui-notification-stream-checks.mjs';

const USAGE = [
  'Hesio 端到端验证脚本（Spring Boot + MySQL 8）',
  '',
  '用法：',
  '  node scripts/verify-e2e.mjs --local [选项]',
  '  node scripts/verify-e2e.mjs --api-base <url> [--web-base <url>] [选项]',
  '',
  '选项：',
  '  --local            本地模式：构建 server(Spring Boot jar)/web → 重建 hesio_test 库 → 启动真实服务端（随机端口）',
  '                     → 启动静态托管 + /api 反向代理（等价 Nginx 同源部署）→ API 契约与各功能域用例 → 四条主流程',
  '                     → headless Chrome 全部主路由渲染与各业务界面全流程检查',
  '  --api-base <url>   远程模式：对已启动的服务端执行 API 契约与主流程；ctx 数据会被写入，请仅指向一次性 seed 实例',
  '  --web-base <url>   远程模式：前端站点地址（/api 需同源可访问）；提供后执行浏览器渲染检查',
  '  --skip-build       跳过 server/web 构建，复用已有 jar 与 web/dist（仅 --local）',
  '  --skip-ui          跳过 headless Chrome 渲染与界面检查（API 契约 + 各功能域用例 + 主流程仍执行）',
  '  --report <file>    报告输出路径（默认 docs/design/verification.md）',
  '  --help, -h         显示本帮助',
  '',
  '环境变量：JAVA_HOME（JDK 21）；CHROME_PATH（可选，指定 Chrome/Edge 可执行文件）；HESIO_MYSQL_HOME（MySQL 安装目录）。',
].join('\n');

function parseArgs(argv) {
  const opts = { local: false, apiBase: '', webBase: '', skipBuild: false, skipUi: false, report: DEFAULT_REPORT, help: false, error: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--local') opts.local = true;
    else if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--skip-ui') opts.skipUi = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--api-base') opts.apiBase = argv[++i] ?? '';
    else if (a === '--web-base') opts.webBase = argv[++i] ?? '';
    else if (a === '--report') opts.report = path.resolve(argv[++i] ?? '');
    else if (!opts.error) opts.error = `未知参数：${a}`;
  }
  return opts;
}

class StopRun extends Error {}

function findJar() {
  const dir = path.join(SERVER_DIR, 'build', 'libs');
  if (!existsSync(dir)) return '';
  const jar = readdirSync(dir).find((name) => name.endsWith('.jar') && !name.endsWith('-plain.jar') && !name.endsWith('.original'));
  return jar ? path.join(dir, jar) : '';
}

function javaExecutable() {
  if (process.env.JAVA_HOME) {
    const exe = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (existsSync(exe)) return exe;
  }
  return 'java';
}

function runGradleBootJar() {
  const started = Date.now();
  const r = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'gradlew.bat bootJar --console=plain'], {
        cwd: SERVER_DIR, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 600_000,
      })
    : spawnSync('./gradlew', ['bootJar', '--console=plain'], {
        cwd: SERVER_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600_000,
      });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error, ms: Date.now() - started };
}

function renderReport(meta) {
  const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const row of results) counts[row.status] = (counts[row.status] ?? 0) + 1;
  const exitCode = counts.FAIL > 0 ? 1 : 0;
  const lines = [];
  lines.push('# Hesio 端到端验证报告（Spring Boot + MySQL 8）', '');
  lines.push(`- 运行标识：\`${meta.runTag}\``);
  lines.push(`- 运行时间：${meta.startedAt} ～ ${meta.finishedAt}（${(meta.durationMs / 1000).toFixed(1)} s）`);
  lines.push(`- 运行模式：${meta.mode}`);
  lines.push('- 技术栈：Vue 3 + Vite 6（`web/`）；Java 21 + Spring Boot 3.5.5 + JdbcTemplate（`server/`）；MySQL 8（InnoDB，utf8mb4）');
  lines.push(`- 服务端 HTTP：${meta.apiBase || '—'}；前端站点：${meta.webBase || '—'}`);
  lines.push(`- 数据库：${meta.database}`);
  lines.push(`- 运行环境：Node ${meta.node}，pnpm ${meta.pnpm || '—'}，${meta.platform}`);
  lines.push(`- 命令：\`node scripts/verify-e2e.mjs ${meta.commandArgs}\``);
  lines.push(`- 结果：**合计 ${results.length} 项，PASS ${counts.PASS} / FAIL ${counts.FAIL} / SKIP ${counts.SKIP}** → ${exitCode === 0 ? '全部通过' : '存在失败项'}`, '');

  const groups = new Map();
  for (const row of results) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }
  lines.push('## 分组统计', '', '| 分组 | 合计 | PASS | FAIL | SKIP |', '| --- | ---: | ---: | ---: | ---: |');
  for (const [group, rows] of groups) {
    const g = { PASS: 0, FAIL: 0, SKIP: 0 };
    for (const row of rows) g[row.status] += 1;
    lines.push(`| ${group} | ${rows.length} | ${g.PASS} | ${g.FAIL} | ${g.SKIP} |`);
  }
  lines.push('', '## 检查明细', '', '| 分组 | 编号 | 检查项 | 结果 | 说明 |', '| --- | --- | --- | --- | --- |');
  const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 400);
  for (const row of results) {
    lines.push(`| ${cell(row.group)} | ${cell(row.id)} | ${cell(row.title)} | ${row.status} | ${cell(row.detail)} |`);
  }
  lines.push('');
  if (softNotes.length) {
    lines.push('## 备注', '');
    for (const note of softNotes) lines.push(`- ${note}`);
    lines.push('');
  }
  if (meta.runnerError) lines.push('## 运行器异常', '', '```', meta.runnerError, '```', '');
  lines.push('> 本报告由 `node scripts/verify-e2e.mjs --local` 自动生成；覆盖 API 契约、四条主流程、AI 任务提取与协作、FR-01 成员管理、FR-05 项目资料库、FR-06 自由画布、FR-07 影响视野、FR-08 事项取消与重开、FR-09 计划版本与依赖变更、FR-10 贡献证据、FR-11 通知与订阅、FR-12 数据可携带/归档只读与结项处置、FR-13 数据约束，以及真实无头 Chrome 的全部主路由渲染与各业务界面全流程检查（含设置页、事项列表、自由画布、项目成员、贡献证据、成果附件、账户安全、个人资料、项目日历与阻塞解除条件等）。');
  return { markdown: lines.join('\n'), counts, exitCode };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (opts.error) {
    console.error(opts.error);
    console.error('');
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (opts.local && (opts.apiBase || opts.webBase)) {
    console.warn('[warn] --local 已指定，忽略 --api-base/--web-base（本地模式自起服务端与静态代理）');
    opts.apiBase = '';
    opts.webBase = '';
  }
  const started = new Date();
  opts.startedAt = started;
  opts.runTag = `${started.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
  ctx.opts = opts;

  const meta = {
    runTag: opts.runTag,
    startedAt: started.toISOString(),
    finishedAt: '',
    durationMs: 0,
    mode: opts.local
      ? `本地模式（--local：重建 ${E2E_DB} 库 + 自启 Spring Boot jar + 静态托管/反代 + headless Chrome）`
      : '远程模式（--api-base/--web-base：外部已启动服务）',
    node: process.version,
    pnpm: '',
    platform: `${process.platform} ${os.release()}`,
    apiBase: '',
    webBase: '',
    database: '',
    commandArgs: process.argv.slice(2).join(' '),
    runnerError: '',
  };

  let serverProc = null;
  let serverLog = '';
  let proxy = null;
  let uiReady = false;

  try {
    try {
      const pnpmVersion = runPnpm(['--version'], { timeoutMs: 20_000 });
      meta.pnpm = stripAnsi(pnpmVersion.stdout).trim().split(/\r?\n/).pop() ?? '';
    } catch {
      meta.pnpm = '';
    }

    if (opts.local) {
      opts.dbName = E2E_DB;
      meta.database = `MySQL 8 · 127.0.0.1:${MYSQL_PORT} · 库 \`${E2E_DB}\`（每次运行 DROP + CREATE 重建，由服务端启动时自动建表与写入种子）`;

      let serverBuildOk = false;
      let webBuildOk = false;
      if (opts.skipBuild) {
        const jar = findJar();
        serverBuildOk = Boolean(jar);
        webBuildOk = existsSync(path.join(WEB_DIR, 'dist', 'index.html'));
        addResult('环境与构建', 'ENV-01', '服务端构建（Spring Boot bootJar）', serverBuildOk ? null : false, serverBuildOk ? `--skip-build：复用既有 jar（${path.basename(jar)}）` : '--skip-build 但 server/build/libs 下没有可执行 jar');
        addResult('环境与构建', 'ENV-02', '前端构建 pnpm --dir web run build', webBuildOk ? null : false, webBuildOk ? '--skip-build：复用既有 web/dist（index.html 存在）' : '--skip-build 但缺少 web/dist/index.html');
      } else {
        const sb = runGradleBootJar();
        const jar = findJar();
        serverBuildOk = sb.status === 0 && Boolean(jar);
        addResult('环境与构建', 'ENV-01', '服务端构建（Spring Boot bootJar，Gradle Wrapper）', serverBuildOk, serverBuildOk ? `exit 0（${sb.ms} ms）；产物 server/build/libs/${path.basename(jar)}` : `exit ${sb.status}（${sb.ms} ms）\n${tail(`${sb.stdout}\n${sb.stderr}`, 1200)}`);
        const wb = runPnpm(['--dir', 'web', 'run', 'build'], { timeoutMs: 240_000 });
        webBuildOk = wb.status === 0 && existsSync(path.join(WEB_DIR, 'dist', 'index.html'));
        addResult('环境与构建', 'ENV-02', '前端构建 pnpm --dir web run build', webBuildOk, webBuildOk ? `exit 0（${wb.ms} ms）；产物 web/dist/index.html 就绪` : `exit ${wb.status}（${wb.ms} ms）\n${tail(`${wb.stdout}\n${wb.stderr}`, 900)}`);
      }
      if (!serverBuildOk) throw new StopRun('服务端构建失败或缺少可执行 jar，无法启动本地服务端，后续检查中止');

      // --- ENV-03：重建一次性 E2E 库（MySQL） ---
      let resetError = '';
      try {
        resetE2eDatabase();
      } catch (e) {
        resetError = String(e?.message ?? e);
      }
      const resetOk = resetError === '';
      addResult('环境与构建', 'ENV-03', `重建一次性 MySQL 库 ${E2E_DB}（DROP + CREATE；服务端启动时自动建表 + seed）`, resetOk, resetOk ? `mysql -u root -P ${MYSQL_PORT}：\`${E2E_DB}\` 已重建为空库` : resetError);
      if (!resetOk) throw new StopRun('无法重建 E2E 数据库，后续检查中止（请先运行 node scripts/dev-mysql.mjs）');

      // --- ENV-04：启动真实服务端（Spring Boot jar，随机端口） ---
      const serverPort = await getFreePort();
      const apiOrigin = `http://127.0.0.1:${serverPort}`;
      ctx.apiBase = `${apiOrigin}/api`;
      meta.apiBase = ctx.apiBase;
      const jar = findJar();
      const jdbc = `jdbc:mysql://127.0.0.1:${MYSQL_PORT}/${E2E_DB}?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&allowPublicKeyRetrieval=true&useSSL=false`;
      const serverStartedAt = Date.now();
      opts.filesDir = mkdtempSync(path.join(os.tmpdir(), 'hesio-e2e-files-'));
      serverProc = spawn(javaExecutable(), ['-jar', jar], {
        cwd: SERVER_DIR,
        env: {
          ...process.env,
          PORT: String(serverPort),
          HESIO_DB_URL: jdbc,
          HESIO_DB_USER: 'hesio',
          HESIO_DB_PASSWORD: 'hesio_dev',
          HESIO_SEED: 'true',
          HESIO_COOKIE_SECURE: 'false',
          HESIO_FILES_DIR: opts.filesDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      serverProc.stdout.on('data', (chunk) => { serverLog += String(chunk); if (serverLog.length > 60_000) serverLog = serverLog.slice(-30_000); });
      serverProc.stderr.on('data', (chunk) => { serverLog += String(chunk); if (serverLog.length > 60_000) serverLog = serverLog.slice(-30_000); });
      serverProc.on('error', (error) => { serverLog += `\n[spawn error] ${error?.message ?? error}`; });
      const healthOk = await runCheck('环境与构建', 'ENV-04', `启动真实服务端 java -jar ${path.basename(jar)}（127.0.0.1:${serverPort}，随机端口，${E2E_DB} 库）`, async (c) => {
        const res = await waitFor(async () => {
          if (serverProc.exitCode !== null) throw new Error(`服务端提前退出（code=${serverProc.exitCode}）：${tail(serverLog, 500)}`);
          try {
            const r = await fetch(`${ctx.apiBase}/health`, { signal: AbortSignal.timeout(1500) });
            return r.status === 200 ? r : null;
          } catch {
            return null;
          }
        }, { timeoutMs: 90_000, intervalMs: 300, label: 'GET /api/health 就绪' });
        const body = await res.json().catch(() => null);
        c.eq(res.status, 200, 'GET /api/health 状态码');
        c.eq(body?.ok, true, 'health.ok');
        c.ok(typeof body?.version === 'string' && body.version.length > 0, 'health.version 非空字符串');
        c.note(`GET /api/health → 200 ok=${body?.ok} version=${body?.version}（就绪耗时 ${Date.now() - serverStartedAt} ms，pid=${serverProc.pid}）；环境 PORT=${serverPort}、HESIO_DB_URL=…/${E2E_DB}、HESIO_SEED=true`);
      });
      if (!healthOk) throw new StopRun('本地服务端未能就绪，后续检查中止');

      // --- ENV-05：启动后基线（种子计数 + 触发器） ---
      await runCheck('环境与构建', 'ENV-05', `服务端启动自动建表 + seed 基线（7 用户 / 3 项目 / 24 事项 / 4 讨论 / 3 变更 / 9 审计等）+ 审计只追加触发器`, async (c) => {
        const one = async (sql) => Number(mysqlQuery(sql, [], { db: E2E_DB })[0]?.n ?? -1);
        const counts = {
          users: await one('SELECT COUNT(*) AS n FROM users'),
          agents: await one("SELECT COUNT(*) AS n FROM users WHERE type = 'agent'"),
          projects: await one('SELECT COUNT(*) AS n FROM projects'),
          stages: await one('SELECT COUNT(*) AS n FROM stages'),
          members: await one('SELECT COUNT(*) AS n FROM project_members'),
          items: await one('SELECT COUNT(*) AS n FROM items'),
          discussions: await one('SELECT COUNT(*) AS n FROM discussions'),
          messages: await one('SELECT COUNT(*) AS n FROM messages'),
          changes: await one('SELECT COUNT(*) AS n FROM change_requests'),
          contributions: await one('SELECT COUNT(*) AS n FROM contribution_rows'),
          notifications: await one('SELECT COUNT(*) AS n FROM notifications'),
          audit: await one('SELECT COUNT(*) AS n FROM audit_log'),
          delegations: await one('SELECT COUNT(*) AS n FROM agent_delegations'),
          sessions: await one('SELECT COUNT(*) AS n FROM sessions'),
          dependencies: await one('SELECT COUNT(*) AS n FROM item_dependencies'),
          acceptance: await one('SELECT COUNT(*) AS n FROM item_acceptance'),
          deliverables: await one('SELECT COUNT(*) AS n FROM item_deliverables'),
          changeItems: await one('SELECT COUNT(*) AS n FROM change_request_items'),
        };
        c.eq(counts.users, 7, 'users');
        c.eq(counts.agents, 1, 'type=agent 用户数');
        c.eq(counts.projects, 3, 'projects');
        c.eq(counts.members, 14, 'project_members');
        c.eq(counts.items, 24, 'items');
        c.eq(counts.discussions, 4, 'discussions');
        c.eq(counts.messages, 10, 'messages');
        c.eq(counts.changes, 3, 'change_requests');
        c.eq(counts.contributions, 7, 'contribution_rows');
        c.eq(counts.notifications, 5, 'notifications');
        c.eq(counts.audit, 9, 'audit_log');
        c.eq(counts.delegations, 0, 'agent_delegations');
        c.eq(counts.sessions, 0, 'sessions');
        const tables = await one("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()");
        c.ok(tables >= 17, `表数量 ${tables} ≥ 17`);
        const triggers = mysqlQuery(
          "SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME",
          [],
          { db: E2E_DB },
        ).map((row) => row.name);
        c.includes(triggers, 'trg_audit_log_no_update', '审计只追加触发器（禁改）');
        c.includes(triggers, 'trg_audit_log_no_delete', '审计只追加触发器（禁删）');
        c.includes(triggers, 'trg_item_dependencies_no_cycle', '依赖环路触发器存在');
        c.note(`服务端启动自动建表 + seed：users=${counts.users}（agent ${counts.agents}）、projects=${counts.projects}、stages=${counts.stages}、project_members=${counts.members}、items=${counts.items}、item_dependencies=${counts.dependencies}、item_acceptance=${counts.acceptance}、item_deliverables=${counts.deliverables}、discussions=${counts.discussions}、messages=${counts.messages}、change_requests=${counts.changes}（change_request_items=${counts.changeItems}）、contribution_rows=${counts.contributions}、notifications=${counts.notifications}、audit_log=${counts.audit}、agent_delegations=${counts.delegations}、sessions=${counts.sessions}；表 ${tables} 张；触发器 [${triggers.join(', ')}]`);
      });

      // --- ENV-06：静态托管 + /api 反向代理 ---
      if (!opts.skipUi && webBuildOk) {
        proxy = await startStaticProxy(path.join(WEB_DIR, 'dist'), apiOrigin);
        ctx.state.webBase = proxy.url;
        meta.webBase = proxy.url;
        await runCheck('环境与构建', 'ENV-06', '静态托管 dist + /api 反向代理（等价 Nginx 同源部署）冒烟', async (c) => {
          const page = await fetch(`${proxy.url}/`);
          const html = await page.text();
          c.eq(page.status, 200, 'GET / 状态码');
          c.match(String(page.headers.get('content-type') ?? ''), /text\/html/i, 'GET / Content-Type');
          c.ok(html.includes('id="app"'), 'index.html 含 Vue 挂载点 #app');
          const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1] ?? html.match(/src="([^"]+\.js)"/)?.[1] ?? '';
          if (c.ok(Boolean(asset), 'index.html 引用入口脚本')) {
            const js = await fetch(`${proxy.url}${asset.startsWith('/') ? '' : '/'}${asset}`);
            c.eq(js.status, 200, `入口脚本 ${asset} 状态码`);
            c.match(String(js.headers.get('content-type') ?? ''), /javascript/i, '入口脚本 Content-Type');
          }
          const h = await fetch(`${proxy.url}/api/health`);
          const hj = await h.json().catch(() => null);
          c.eq(h.status, 200, '代理 GET /api/health 状态码');
          c.eq(hj?.ok, true, '代理 /api/health ok');
          c.note(`静态入口 ${proxy.url}/ → 200 text/html（含 #app）；入口脚本 ${asset} → 200；代理 ${proxy.url}/api/health → 200 ok=${hj?.ok}`);
        });
      } else if (!opts.skipUi && !webBuildOk) {
        addResult('前端渲染（headless Chrome）', 'UI-ENV', '前端构建产物可用', false, 'web build 失败或缺少 web/dist/index.html，无法启动静态托管与 headless Chrome 渲染检查');
      }
      uiReady = !opts.skipUi && webBuildOk;
    } else {
      const rawApiBase = opts.apiBase.replace(/\/+$/, '');
      ctx.apiBase = /\/api$/.test(rawApiBase) ? rawApiBase : `${rawApiBase}/api`;
      meta.apiBase = ctx.apiBase;
      meta.database = '外部服务（未重建数据库；远程模式会写入 ctx 数据，请仅指向一次性 seed 实例）';
      if (opts.webBase) {
        ctx.state.webBase = opts.webBase.replace(/\/+$/, '');
        meta.webBase = ctx.state.webBase;
        uiReady = !opts.skipUi;
      }
    }

    // --- API 契约 ---
    await runApiChecks();
    // --- FR-13 数据约束（AI 协作成员与委派：表结构 / 完整性 / 闭环后置条件） ---
    await runAgentsChecks();
    // --- AI 任务提取（自定义 API stub / 审批 / 官方额度） ---
    await runAiChecks();
    // --- FR-06 自由画布（权限 / 节点 / 布局 / 归档 / 持久化与审计） ---
    await runCanvasChecks();
    // --- FR-12 数据可携带性（导出 / 备份 / 恢复 / 注入防护） ---
    await runDataChecks();
    // --- FR-01 项目成员管理（邀请候选 / 角色 / 转让 / 移除 / AI 成员隔离 / 成员审计） ---
    await runMembersChecks();
    // --- FR-10 贡献证据（人工提交 / 确认与异议 / 补充更正 / 按客观事实生成 / 审计通知 / 旧行兼容） ---
    await runContribChecks();
    // --- FR-11 通知中心与订阅（事件归属 / 已读未读 / 订阅校验与持久化 / 抑制与恢复分发 / 移出隔离） ---
    await runNotifChecks();
    // --- FR-05 项目资料库（CRUD / 权限与归档 / 引用关联 / 搜索 / 导出备份恢复）
    await runResourcesChecks();
    // --- FR-07 影响视野（只读闭包 / 最长路径 / 等待传导 / 瓶颈证据 / 排期状态 / waitingOn 持久化）
    await runImpactChecks();
    // --- FR-12 归档只读（真实业务夹具 / 写入屏障 / 通知审计不增 / owner 解除归档与恢复）
    await runArchiveChecks();
    // --- FR-12 归档结项处置（只读预检 / 非法清单原子拒绝 / 混合处置快照与审计 / 复档追加记录 / 零阻断归档）
    await runArchiveCloseoutChecks();
    // --- FR-08 事项取消与重开（detach/retain 下游 / 阻塞清理 / 重开依赖重算 / 取消阻塞通知 / 历史审计）
    await runLifecycleChecks();
    // --- FR-09 计划版本与基线重核（批准快照 / 基线陈旧拦截 / rebase 保留意图 / 依赖差异与审计）
    await runPlanVersionChecks();
    // --- FR-03 事项层级与分解（父子读模型 / 环与权限校验 / 子树移动 / 导出备份恢复重映射） ---
    await runHierarchyChecks();
    // --- FR-13 部门承接与指派（部门配置 / owner 承接 / 子项改派 / 历史快照 / 拒绝审计 / 归档只读） ---
    await runDepartmentsChecks();
    // --- FR-17 成果附件（上传持久化 / 独立鉴权下载 / 旧版本不可覆盖 / 权限与归档 / 大小边界） ---
    await runDeliverableFileChecks();
    // --- FR-12 含附件备份包（owner 专属 ZIP 下载 / 清单校验 / 附件往返恢复 / 拒绝与回滚） ---
    await runBackupPackageChecks();
    // --- 日期输入可靠性（项目/事项/规划变更：拒绝不存在的日历日，真实闰日与 null 保持可用） ---
    await runDateChecks();
    // --- 账户安全（登录设备列表与隔离 / 撤销其他设备 / 修改密码校验、会话撤销与旧密码失效） ---
    await runAccountChecks();
    // --- 个人资料（姓名/邮箱自助更新：字段白名单、校验原子性、简称与登录凭据联动、审计与会话保持） ---
    await runProfileChecks();
    // --- 第 7 轮：项目日历 .ics 导出（RFC 5545 / UTF-8 折行 / 截止日期过滤 / 成员只读边界 / 归档只读） ---
    await runCalendarChecks();
    // --- 第 8 轮：阻塞解除条件与依据（条件裁剪/可见性与影响分析/有依据方能解除/审计/备份恢复/旧接口兼容） ---
    await runBlockReleaseChecks();
    // --- 第 9 轮：列表批量编辑（多事项多字段原子更新 / 校验 / 权限 / 回滚 / 审计与通知） ---
    await runBatchEditChecks();
    await runAuditChecks();
    // --- 第 12 轮第一批：问题类型 / 验收条件整单维护 / AI 问题提取 ---
    await runIssueAcceptanceChecks();
    // --- 第 13 轮：通知 SSE 实时通道（认证 / 握手 / 提交后事件 / 幂等隔离 / 并发上限释放 / 心跳） ---
    await runNotificationStreamChecks();
    // --- 四条核心主流程 ---
    await runFlows();
    // --- 前端渲染 ---
    if (opts.skipUi) {
      addResult('前端渲染（headless Chrome）', 'UI-00', '前端全部主路由渲染与界面检查', null, '--skip-ui：按要求跳过 headless Chrome 渲染检查（API 契约、各功能域用例与主流程已执行）');
    } else if (uiReady) {
      await runUiChecks();
      // --- FR-10 贡献证据真实浏览器界面全流程（提交/生成/确认/异议/补充/更正/只读/筛选/CSV/通知） ---
      await runContribUiChecks();
      // --- FR-17 成果附件真实浏览器全流程（上传/校验/版本/下载/只读/归档） ---
      await runDeliverableUiChecks();
      // --- 第 4 轮 账户安全真实浏览器全流程（登录设备列表 / 撤销设备 / 改密校验与会话撤销） ---
      await runAccountUiChecks();
      // --- 第 5 轮 个人资料真实浏览器全流程（编辑资料弹层 / 本地与服务端校验 / 取消重开 / 保存持久化 / 清空邮箱） ---
      await runProfileUiChecks();
      // --- 第 7 轮 项目日历 .ics 真实浏览器全流程（设置数据面板 / owner+member+viewer 真实下载 / owner 专属备份边界） ---
      await runCalendarUiChecks();
      // --- 第 8 轮 阻塞解除条件与依据真实浏览器全流程（登记必填 / 依据留痕 / 旧阻塞兼容 / 只读角色） ---
      await runBlockReleaseUiChecks();
      // --- 第 9 轮 列表批量编辑真实浏览器全流程（多选/全选/弹层/成功刷新/409 回滚/只读） ---
      await runBatchEditUiChecks();
      // --- 第 10 轮 审计筛选与导出真实浏览器全流程（动作标签/日期边界/本页与全量 CSV/viewer 错误态） ---
      await runAuditUiChecks();
      // --- 第 11 轮 贡献复盘 CSV 表格公式中和真实浏览器回归（= + - @ 引导字段/引号、逗号、换行/14 列） ---
      await runContributionCsvChecks();
      // --- 第 12 轮 问题类型 / 开始处理 / 验收条件可维护 / 工作台直达贡献定位 真实浏览器全流程 ---
      await runIssueAcceptanceUiChecks();
      // --- 第 13 轮 通知 SSE 实时通道真实浏览器全流程（自动重连/实时角标/列表即时更新/降级与手动对账） ---
      await runNotificationRealtimeUiChecks();
    } else {
      addResult('前端渲染（headless Chrome）', 'UI-00', '前端全部主路由渲染与界面检查', null, '未提供 --web-base（远程模式）或前端产物不可用，跳过浏览器渲染检查');
    }
  } catch (error) {
    if (error instanceof StopRun) {
      addResult('环境与构建', 'ENV-STOP', '后续检查因前置环境失败而中止', false, error.message);
    } else {
      meta.runnerError = String(error?.stack ?? error?.message ?? error);
      addResult('环境与构建', 'E2E-RUNNER', '验证脚本未预期异常', false, meta.runnerError);
    }
  } finally {
    try {
      if (proxy) await proxy.close();
    } catch {
      /* ignore */
    }
    if (serverProc) {
      try {
        await stopChild(serverProc, 'Hesio API server');
      } catch {
        /* ignore */
      }
    }
    if (serverLog && serverProc && serverProc.exitCode && serverProc.exitCode !== 0) {
      softNotes.push(`服务端进程退出码 ${serverProc.exitCode}；日志尾部：${tail(serverLog, 400).replace(/\r?\n/g, ' ⏎ ')}`);
    }
    if (opts.filesDir) {
      try { rmSync(opts.filesDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  // --- 报告 ---
  const finished = new Date();
  meta.finishedAt = finished.toISOString();
  meta.durationMs = finished.getTime() - started.getTime();
  let rendered;
  try {
    rendered = renderReport(meta);
    writeFileSync(opts.report, rendered.markdown, 'utf8');
  } catch (reportError) {
    console.error(`[error] 写入验证报告失败：${reportError?.stack ?? reportError}`);
    process.exitCode = 1;
    return;
  }
  console.log('\n================ Hesio E2E 汇总 ================');
  console.log(`合计 ${results.length} 项：PASS ${rendered.counts.PASS} / FAIL ${rendered.counts.FAIL} / SKIP ${rendered.counts.SKIP}`);
  for (const row of results) {
    if (row.status === 'FAIL') console.log(`  FAIL ${row.id} ${row.title}`);
  }
  console.log(`报告：${opts.report}`);
  console.log(`退出码：${rendered.exitCode}`);
  console.log('================================================');
  process.exitCode = rendered.exitCode;
}

await main();
