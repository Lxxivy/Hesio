#!/usr/bin/env node
// Hesio 部署冒烟：健康检查 → 登录 → 项目列表，共三个真实 HTTP 请求。
//
// 用法：
//   node scripts/smoke.mjs --local
//       使用 server/dist + 临时 SQLite 库自动 migrate/seed，在随机端口启动真实服务端，
//       跑完三个请求后关闭并删除临时库。
//   node scripts/smoke.mjs --url https://47.118.54.204
//       对已运行的服务端做只读冒烟（登录会写一条 session/审计，属于预期行为）。
//
// 退出码：0 = 三个请求全部通过；1 = 失败；2 = 参数错误。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const SERVER_ENTRY = path.join(SERVER_DIR, 'dist', 'index.js');
const SEED_ENTRY = path.join(SERVER_DIR, 'dist', 'db', 'seed.js');
const SESSION_COOKIE = 'hesio_session';

const USAGE = `Hesio 冒烟测试（health / login / projects）

用法：
  node scripts/smoke.mjs --local [选项]
  node scripts/smoke.mjs --url <base-url> [选项]

选项：
  --username <name>   登录用户名（默认 chen）
  --password <pass>   登录密码（默认 demo1234；演示账号统一密码）
  --timeout <ms>      等待服务端就绪 / 单请求超时（默认 15000）
  --keep-temp         本地模式失败后保留临时目录，便于排查
  --help, -h          显示本帮助

本地模式会运行 dist/db/seed.js，用 web/src/mock/data.js 生成演示数据；
因此仓库需包含 web/ 源码。生产服务器只跑 --url 模式。`;

function parseArgs(argv) {
  const opts = {
    local: false,
    url: '',
    username: 'chen',
    password: 'demo1234',
    timeout: 15_000,
    keepTemp: false,
    help: false,
    error: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        opts.error = `${arg} 需要一个参数值`;
        return '';
      }
      i += 1;
      return next;
    };
    if (arg === '--local') opts.local = true;
    else if (arg === '--url') opts.url = value();
    else if (arg === '--username') opts.username = value();
    else if (arg === '--password') opts.password = value();
    else if (arg === '--timeout') {
      const raw = value();
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) opts.error = '--timeout 需要正整数毫秒';
      else opts.timeout = parsed;
    } else if (arg === '--keep-temp') opts.keepTemp = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else opts.error = `未知参数：${arg}`;
    if (opts.error) break;
  }
  if (!opts.help && !opts.error && Boolean(opts.local) === Boolean(opts.url)) {
    opts.error = '需要且只能指定 --local 或 --url <base-url>';
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function normalizeApiBase(raw) {
  const base = raw.replace(/\/+$/, '');
  return base.endsWith('/api') ? base : `${base}/api`;
}

async function request(base, route, options = {}) {
  const response = await fetch(`${base}${route}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(options.timeout ?? 15_000),
    ...options,
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { response, body, text };
}

function getSessionCookie(response) {
  const headers = response.headers;
  const rawValues =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of rawValues) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(raw);
    if (match) return match[1];
  }
  return '';
}

function describeError(result) {
  if (result?.body?.error?.message) {
    return `${result.response.status} ${result.body.error.code}: ${result.body.error.message}`;
  }
  return `${result?.response?.status ?? '?'} ${String(result?.text ?? '').slice(0, 300)}`;
}

async function waitForHealth(base, child, logs, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '服务端尚未监听';
  while (Date.now() < deadline) {
    if (child?.exitCode !== null) {
      throw new Error(`服务端进程提前退出（exit ${child.exitCode}）：\n${logs()}`);
    }
    try {
      const result = await request(base, '/health', { timeout: 1000 });
      if (result.response.status === 200 && result.body?.ok === true) return result;
      lastError = `健康检查返回 ${describeError(result)}`;
    } catch (error) {
      lastError = error?.cause?.code || error?.message || String(error);
    }
    await sleep(150);
  }
  throw new Error(`等待服务端就绪超时（${timeoutMs}ms）：${lastError}\n${logs()}`);
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function runLocal(opts) {
  if (!existsSync(SERVER_ENTRY) || !existsSync(SEED_ENTRY)) {
    throw new Error('未找到 server/dist（先运行 pnpm --dir server run build）');
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'hesio-smoke-'));
  const dbPath = path.join(tempDir, 'hesio.db');
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}/api`;
  let child;

  try {
    const seed = spawnSync(process.execPath, [SEED_ENTRY], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'development', DATABASE_PATH: dbPath },
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (seed.status !== 0) {
      throw new Error(
        `seed 失败（exit ${seed.status}）\n${seed.stdout || ''}${seed.stderr || ''}`,
      );
    }

    let output = '';
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        DB_PATH: dbPath,
        SESSION_SECRET: 'hesio-smoke-session-secret',
        COOKIE_SECURE: 'false',
        TRUST_PROXY: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const collect = (chunk) => {
      output = `${output}${chunk.toString()}`.slice(-8000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const logs = () => output.trim() || '(无服务端日志)';

    const health = await waitForHealth(base, child, logs, opts.timeout);
    const version = health.body?.version ?? 'unknown';
    console.log(`PASS  GET  /api/health -> 200 ok=true version=${version}`);

    const login = await request(base, '/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: opts.username, password: opts.password }),
      timeout: opts.timeout,
    });
    if (login.response.status !== 200 || !login.body?.user) {
      throw new Error(`登录失败：${describeError(login)}`);
    }
    const cookie = getSessionCookie(login.response);
    if (!cookie) throw new Error('登录成功但响应没有 hesio_session cookie');
    console.log(
      `PASS  POST /api/auth/login -> 200 user=${login.body.user.name} (${login.body.user.username})`,
    );

    const projects = await request(base, '/projects', {
      headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
      timeout: opts.timeout,
    });
    if (projects.response.status !== 200 || !Array.isArray(projects.body?.items)) {
      throw new Error(`项目列表失败：${describeError(projects)}`);
    }
    console.log(
      `PASS  GET  /api/projects -> 200 items=${projects.body.items.length}`,
    );
  } finally {
    await stopChild(child);
    if (opts.keepTemp) {
      console.error(`临时目录保留：${tempDir}`);
    } else {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

async function runRemote(opts) {
  const base = normalizeApiBase(opts.url);
  const health = await request(base, '/health', { timeout: opts.timeout });
  if (health.response.status !== 200 || health.body?.ok !== true) {
    throw new Error(`健康检查失败：${describeError(health)}`);
  }
  console.log(`PASS  GET  /api/health -> 200 ok=true version=${health.body.version ?? 'unknown'}`);

  const login = await request(base, '/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: opts.username, password: opts.password }),
    timeout: opts.timeout,
  });
  if (login.response.status !== 200 || !login.body?.user) {
    throw new Error(`登录失败：${describeError(login)}`);
  }
  const cookie = getSessionCookie(login.response);
  if (!cookie) throw new Error('登录成功但响应没有 hesio_session cookie');
  console.log(
    `PASS  POST /api/auth/login -> 200 user=${login.body.user.name} (${login.body.user.username})`,
  );

  const projects = await request(base, '/projects', {
    headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
    timeout: opts.timeout,
  });
  if (projects.response.status !== 200 || !Array.isArray(projects.body?.items)) {
    throw new Error(`项目列表失败：${describeError(projects)}`);
  }
  console.log(
    `PASS  GET  /api/projects -> 200 items=${projects.body.items.length}`,
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`参数错误：${opts.error}\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  try {
    if (opts.local) {
      await runLocal(opts);
      console.log('SMOKE PASS (local: 3/3 请求通过)');
    } else {
      await runRemote(opts);
      console.log(`SMOKE PASS (${normalizeApiBase(opts.url)}: 3/3 请求通过)`);
    }
  } catch (error) {
    console.error(`SMOKE FAIL: ${error?.message || error}`);
    process.exitCode = 1;
  }
}

await main();
