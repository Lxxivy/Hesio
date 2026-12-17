// Hesio 端到端验证公共工具：断言登记、HTTP 会话、静态代理、CDP 浏览器驱动。
// 由 scripts/verify-e2e.mjs 及同目录 api-checks/flows/ui-checks 复用。

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT = path.resolve(__dirname, '..', '..');
export const SERVER_DIR = path.join(ROOT, 'server');
export const WEB_DIR = path.join(ROOT, 'web');
export const DEFAULT_REPORT = path.join(ROOT, 'docs', 'design', 'verification.md');

export const results = [];
export const softNotes = [];
export const ctx = { opts: null, apiBase: '', state: {}, sessions: new Map() };
export const S = ctx.state;
export const sessions = ctx.sessions;

// ---------------------------------------------------------------------------
// 结果登记 / 断言
// ---------------------------------------------------------------------------

export function addResult(group, id, title, ok, detail = '') {
  const status = ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL';
  results.push({ group, id, title, status, detail: String(detail ?? '') });
  const mark = status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : 'SKIP';
  console.log(`[${mark}] ${id} ${title}`);
  if (status === 'FAIL') console.log(`       ${String(detail).split('\n').join('\n       ').slice(0, 1200)}`);
  return status;
}

export function brief(value, max = 220) {
  let text;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  if (text === undefined) text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export class Check {
  constructor() {
    this.notes = [];
    this.failures = [];
  }

  note(text) {
    this.notes.push(String(text));
  }

  fail(message) {
    this.failures.push(String(message));
  }

  ok(condition, label) {
    if (!condition) this.failures.push(label);
    return Boolean(condition);
  }

  eq(actual, expected, label) {
    if (!Object.is(actual, expected)) {
      this.failures.push(`${label}：期望 ${brief(expected)}，实际 ${brief(actual)}`);
      return false;
    }
    return true;
  }

  includes(list, value, label) {
    if (!Array.isArray(list) || !list.includes(value)) {
      this.failures.push(`${label}：${brief(list, 280)} 中未包含 ${brief(value)}`);
      return false;
    }
    return true;
  }

  match(value, regex, label) {
    if (typeof value !== 'string' || !regex.test(value)) {
      this.failures.push(`${label}：${brief(value)} 不匹配 ${regex}`);
      return false;
    }
    return true;
  }

  deepAccess(obj, pathParts, label) {
    let value = obj;
    for (const part of pathParts) value = value?.[part];
    return this.ok(value !== undefined && value !== null && value !== '', label);
  }
}

export function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function runCheck(group, id, title, fn) {
  const c = new Check();
  let ok = false;
  try {
    await fn(c);
    ok = c.failures.length === 0;
  } catch (error) {
    c.failures.push(`执行异常：${error?.stack ?? error?.message ?? String(error)}`);
    ok = false;
  }
  const detail = ok
    ? c.notes.join('；') || '通过（无补充证据）'
    : [...c.failures, ...(c.notes.length ? [`证据：${c.notes.join('；')}`] : [])].join('；');
  addResult(group, id, title, ok, detail);
  return ok;
}

// ---------------------------------------------------------------------------
// 进程 / 端口
// ---------------------------------------------------------------------------

export function stripAnsi(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

export function tail(text, max = 800) {
  const clean = stripAnsi(text).trim();
  if (clean.length <= max) return clean;
  return `…${clean.slice(-max)}`;
}

export function runPnpm(args, opts = {}) {
  const started = Date.now();
  const r = spawnSync('pnpm', args, {
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts.timeoutMs ?? 240_000,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error,
    ms: Date.now() - started,
    display: `pnpm ${args.join(' ')}`,
  };
}

export function runNode(script, args, env) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: SERVER_DIR,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error, ms: Date.now() - started };
}

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function waitFor(fn, { timeoutMs = 12_000, intervalMs = 150, label = '条件' } = {}) {
  const start = Date.now();
  let last;
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  const extra = lastError ? `；最后错误：${lastError.message}` : `；最后结果：${brief(last)}`;
  throw new Error(`等待超时（${timeoutMs}ms）：${label}${extra}`);
}

export async function stopChild(child, label) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
    const start = Date.now();
    while (child.exitCode === null && Date.now() - start < 6_000) await delay(100);
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  softNotes.push(`已停止子进程 ${label}（pid=${child.pid}）`);
}

// ---------------------------------------------------------------------------
// 静态托管 + /api 反向代理（等价 Nginx 同源部署；vite preview 本身无代理配置）
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export async function startStaticProxy(distDir, apiBase) {
  const prefix = path.resolve(distDir) + path.sep;
  const server = createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
        // 等价 Nginx location /api 反代：所有方法（含 POST/PATCH/DELETE 与请求体）原样转发
        const headers = {};
        for (const name of ['cookie', 'accept', 'content-type', 'user-agent', 'origin', 'referer']) {
          if (req.headers[name]) headers[name] = req.headers[name];
        }
        let body;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          body = Buffer.concat(chunks);
          if (body.length === 0) body = undefined;
        }
        const wantsEventStream = /text\/event-stream/i.test(String(req.headers.accept ?? ''));
        const controller = new AbortController();
        const upstream = await fetch(`${apiBase}${parsed.pathname}${parsed.search}`, {
          method: req.method,
          headers,
          body,
          // SSE 是长连接：不能沿用普通 API 的 20s 超时，也不可等待完整响应体后再转发。
          signal: wantsEventStream ? controller.signal : AbortSignal.timeout(20_000),
        });
        if (wantsEventStream && upstream.ok && /^text\/event-stream\b/i.test(upstream.headers.get('content-type') ?? '')) {
          res.writeHead(upstream.status, {
            'content-type': upstream.headers.get('content-type') ?? 'text/event-stream;charset=UTF-8',
            'cache-control': upstream.headers.get('cache-control') ?? 'no-cache, no-transform',
            'x-accel-buffering': upstream.headers.get('x-accel-buffering') ?? 'no',
          });
          res.flushHeaders();
          res.on('close', () => controller.abort());
          try {
            for await (const chunk of upstream.body) {
              if (res.destroyed) break;
              if (!res.write(Buffer.from(chunk))) {
                await new Promise((resolve, reject) => {
                  res.once('drain', resolve);
                  res.once('close', () => reject(new Error('client closed SSE proxy stream')));
                });
              }
            }
            if (!res.writableEnded) res.end();
          } catch {
            if (!res.destroyed) res.end();
          } finally {
            controller.abort();
          }
          return;
        }
        const outHeaders = {
          'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        };
        const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
        if (cookies.length > 0) outHeaders['set-cookie'] = cookies;
        res.writeHead(upstream.status, outHeaders);
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      if (parsed.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      let rel;
      try {
        rel = decodeURIComponent(parsed.pathname);
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('bad path');
        return;
      }
      if (rel === '/') rel = '/index.html';
      const file = path.resolve(distDir, `.${rel}`);
      if (file !== path.resolve(distDir) && !file.startsWith(prefix)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('forbidden');
        return;
      }
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[ext] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(readFileSync(file));
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'proxy_error', message: String(error?.message ?? error) } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ---------------------------------------------------------------------------
// HTTP 会话（手动管理 cookie）
// ---------------------------------------------------------------------------

export function makeSession(name) {
  const session = { name, cookie: '', user: null };
  ctx.sessions.set(name, session);
  return session;
}

/**
 * 以 owner 身份归档项目：先读取归档前置检查，再对每个阻断项做显式结项处置（默认 waived）。
 * 供只关心中立归档后写屏障的业务回归使用；结项处置规则本身由 archive-closeout-checks 覆盖。
 */
export async function archiveWithCloseout(session, projectId, options = {}) {
  const chk = await api(session, 'GET', `/projects/${projectId}/archive-check`);
  if (chk.status !== 200) return chk;
  const blockers = Array.isArray(chk.json?.blockers) ? chk.json.blockers : [];
  const payload = { status: 'archived' };
  const note = typeof options.note === 'string' ? options.note : '';
  if (blockers.length || note) {
    payload.closeout = {
      ...(note ? { note } : {}),
      resolutions: blockers.map((b) => ({
        kind: b.kind,
        id: b.id,
        disposition: options.disposition === 'carry_over' ? 'carry_over' : 'waived',
        note: '端到端归档回归：确认不再推进',
        ...(options.disposition === 'carry_over' && options.followUpOwnerId
          ? { followUpOwnerId: options.followUpOwnerId }
          : {}),
      })),
    };
  }
  return api(session, 'PATCH', `/projects/${projectId}`, payload);
}

export async function api(session, method, pathname, body) {
  const headers = { accept: 'application/json' };
  if (session.cookie) headers.cookie = session.cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(`${ctx.apiBase}${pathname}`, {
      method,
      headers,
      body: payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    throw new Error(`${method} ${pathname} 请求失败：${error?.message ?? error}`);
  }
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const first = raw.split(';')[0];
    const idx = first.indexOf('=');
    if (idx <= 0) continue;
    const name = first.slice(0, idx).trim();
    const value = first.slice(idx + 1).trim();
    if (name === 'hesio_session') session.cookie = value ? `${name}=${value}` : '';
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, method, path: pathname, headers: response.headers, setCookies, text, json };
}

export function expectStatus(c, res, expected, label) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    c.fail(`${label}：期望 HTTP ${allowed.join('/')}，实际 ${res.status}；响应 ${brief(res.text, 240)}`);
    return false;
  }
  return true;
}

export function expectError(c, res, expectedStatus, expectedCode, label) {
  if (!expectStatus(c, res, expectedStatus, label)) return false;
  const error = res.json?.error;
  if (!isObj(error)) {
    c.fail(`${label}：错误响应不符合 {error:{code,message}}：${brief(res.text, 200)}`);
    return false;
  }
  let ok = true;
  if (typeof error.code !== 'string' || !error.code) {
    c.fail(`${label}：error.code 缺失/非字符串（${brief(error)}）`);
    ok = false;
  }
  if (typeof error.message !== 'string' || !error.message) {
    c.fail(`${label}：error.message 缺失/非字符串（${brief(error)}）`);
    ok = false;
  }
  if (expectedCode && error.code !== expectedCode) {
    c.fail(`${label}：error.code 期望 ${expectedCode}，实际 ${brief(error.code)}`);
    ok = false;
  }
  return ok;
}

export function expectPaginated(c, res, label) {
  if (!expectStatus(c, res, 200, label)) return false;
  const body = res.json;
  if (!isObj(body)) {
    c.fail(`${label}：响应不是 JSON 对象`);
    return false;
  }
  let ok = true;
  ok = c.ok(typeof body.total === 'number', `${label}：total 非数字`) && ok;
  ok = c.ok(Array.isArray(body.items), `${label}：items 非数组`) && ok;
  ok = c.ok(typeof body.page === 'number', `${label}：page 非数字`) && ok;
  ok = c.ok(typeof body.pageSize === 'number', `${label}：pageSize 非数字`) && ok;
  if (Array.isArray(body.items) && typeof body.pageSize === 'number') {
    ok = c.ok(body.items.length <= body.pageSize, `${label}：items.length(${body.items.length}) > pageSize(${body.pageSize})`) && ok;
  }
  return ok;
}

export function expectKeys(c, obj, keys, label) {
  if (!isObj(obj)) {
    c.fail(`${label}：不是对象（${brief(obj)}）`);
    return false;
  }
  let ok = true;
  for (const key of keys) {
    if (!(key in obj)) {
      c.fail(`${label}：缺少字段 ${key}（实际键：${Object.keys(obj).join(',')}）`);
      ok = false;
    }
  }
  return ok;
}

export function idsOf(items, key = 'id') {
  return Array.isArray(items) ? items.map((item) => item?.[key]) : [];
}

export function jsonDetail(audit) {
  try {
    return JSON.parse(audit?.detail ?? '');
  } catch {
    return null;
  }
}

export function detailOf(auditEntry) {
  const parsed = jsonDetail(auditEntry);
  return isObj(parsed) ? parsed : {};
}

export function readAudit(dbPath, sql, ...params) {
  // 延迟加载，避免 scripts 目录没有 better-sqlite3 时在非本地模式报错
  return withDb(dbPath, (db) => db.prepare(sql).all(...params));
}

export function withDb(dbPath, fn) {
  const requireFromServer = createRequire(path.join(SERVER_DIR, 'package.json'));
  const Database = requireFromServer('better-sqlite3');
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

import { createRequire } from 'node:module';

export const SESSION_TTL_SECONDS = 604800; // 7 天

export function checkCookie(c, res, label) {
  const raw = res.setCookies.find((item) => item.startsWith('hesio_session='));
  if (!c.ok(Boolean(raw), `${label}：Set-Cookie 未设置 hesio_session（实际 ${brief(res.setCookies)}）`)) return;
  c.match(raw, /HttpOnly/i, `${label}：Cookie 缺 HttpOnly`);
  c.match(raw, /SameSite=Lax/i, `${label}：Cookie 缺 SameSite=Lax`);
  c.match(raw, /Path=\/(;|$)/i, `${label}：Cookie 缺 Path=/`);
  c.match(raw, new RegExp(`Max-Age=${SESSION_TTL_SECONDS}`, 'i'), `${label}：Cookie Max-Age 非 ${SESSION_TTL_SECONDS}`);
  c.ok(!/;\s*Secure(;|$)/i.test(raw), `${label}：本地 HTTP 下 Cookie 不应带 Secure`);
}

export async function doLogin(c, session, username, password, expectedId, label) {
  const res = await api(session, 'POST', '/auth/login', { username, password });
  if (!expectStatus(c, res, 200, label)) return res;
  session.user = res.json?.user ?? null;
  c.eq(session.user?.id, expectedId, `${label}：user.id`);
  c.ok(Boolean(session.cookie), `${label}：未保存会话 Cookie`);
  return res;
}

// ---------------------------------------------------------------------------
// Chrome DevTools Protocol（Node 内置 WebSocket，无额外依赖）
// ---------------------------------------------------------------------------

export class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
  }

  static async connect(port, timeoutMs = 15_000) {
    const start = Date.now();
    let lastError;
    while (Date.now() - start < timeoutMs) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1200) })).json();
        const page = list.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
        if (page) {
          const cdp = new Cdp(page.webSocketDebuggerUrl);
          await cdp.open();
          return cdp;
        }
      } catch (error) {
        lastError = error;
      }
      await delay(200);
    }
    throw new Error(`无法连接 Chrome DevTools（端口 ${port}）：${lastError?.message ?? 'timeout'}`);
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('Chrome DevTools WebSocket 连接失败')));
      this.ws.addEventListener('message', (event) => this.onMessage(event.data));
    });
  }

  onMessage(data) {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${pending.method}：${message.error.message}`));
      else pending.resolve(message.result);
    } else if (message.method) {
      for (const listener of this.listeners) {
        try {
          listener(message.method, message.params ?? {});
        } catch {
          /* 事件监听不得影响 CDP 主循环 */
        }
      }
    }
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(listener) {
    this.listeners.push(listener);
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

export async function evalJs(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    const details = result.exceptionDetails;
    throw new Error(`页面脚本异常：${details.exception?.description ?? details.text ?? 'unknown'}`);
  }
  return result.result?.value;
}

export const PROBE_EXPR = `(() => {
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const hs = [...document.querySelectorAll('h1')].map((el) => norm(el.innerText));
  return {
    href: location.href,
    hash: location.hash,
    path: location.hash.split('?')[0],
    title: document.title,
    h1s: hs,
    bodyLength: norm(document.body ? document.body.innerText : '').length,
    bodyText: norm(document.body ? document.body.innerText : '').slice(0, 1500),
    ready: document.readyState
  };
})()`;

export function newCollector(route) {
  return { route, exceptions: [], consoleErrors: [], failedRequests: [], unexpectedHttp: [], expectedErrors: [], authProbe401: 0 };
}

export function collectorFailures(collector) {
  const failures = [];
  for (const text of collector.exceptions) failures.push(`未捕获异常：${text}`);
  for (const text of collector.consoleErrors) failures.push(`console.error：${text}`);
  for (const text of collector.failedRequests) failures.push(`网络请求失败：${text}`);
  for (const item of collector.unexpectedHttp) failures.push(`非预期 HTTP ${item.status} ${item.method} ${item.url}`);
  return failures;
}

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export async function launchChrome(debugPort, userDataDir) {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('未找到 Chrome/Edge，可通过 CHROME_PATH 指定可执行文件');
  const args = [
    `--remote-debugging-port=${debugPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-translate',
    '--hide-scrollbars',
    '--mute-audio',
    '--window-size=1440,900',
    '--force-device-scale-factor=1',
    '--disable-features=Translate,MediaRouter,OptimizationHints,msEdgeSidebarV2',
    '--password-store=basic',
    '--use-mock-keychain',
    'about:blank',
  ];
  if (process.env.CHROME_NO_SANDBOX === '1') args.unshift('--no-sandbox');
  const child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 30_000) stderr = stderr.slice(-15_000);
  });
  child.on('error', () => {});
  const start = Date.now();
  while (Date.now() - start < 20_000) {
    if (child.exitCode !== null) throw new Error(`Chrome 提前退出（code=${child.exitCode}）：${tail(stderr, 500)}`);
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return { child, chromePath };
    } catch {
      /* 继续等待 */
    }
    await delay(200);
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  throw new Error(`Chrome DevTools 未在 20s 内就绪：${tail(stderr, 500)}`);
}

export async function waitForProbe(cdp, predicate, { timeoutMs = 10_000, intervalMs = 150, label = '页面条件' } = {}) {
  let lastProbe = null;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      lastProbe = await evalJs(cdp, PROBE_EXPR);
      if (predicate(lastProbe)) return { ok: true, probe: lastProbe };
    } catch {
      /* 导航中执行上下文可能被销毁，继续轮询 */
    }
    await delay(intervalMs);
  }
  try {
    lastProbe = await evalJs(cdp, PROBE_EXPR);
  } catch {
    /* ignore */
  }
  return { ok: false, probe: lastProbe };
}
