#!/usr/bin/env node
/**
 * Hesio 冒烟检查（3 个真实 HTTP 请求）：GET /api/health → POST /api/auth/login → GET /api/projects。
 *
 *   node scripts/smoke.mjs                       默认 http://127.0.0.1:3001/api
 *   node scripts/smoke.mjs --url http://host:3001/api
 *   node scripts/smoke.mjs --username chen --password demo1234
 *
 * 退出码：0 全部通过；1 失败；2 参数错误。登录会写一条 session 与 audit_log（属预期行为）。
 */
const USAGE = '用法：node scripts/smoke.mjs [--url <api-base>] [--username <name>] [--password <pass>]';

const args = process.argv.slice(2);
const opts = { url: 'http://127.0.0.1:3001/api', username: 'chen', password: 'demo1234' };
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--url') opts.url = args[++i];
  else if (a === '--username') opts.username = args[++i];
  else if (a === '--password') opts.password = args[++i];
  else if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  else { console.error(`未知参数：${a}\n${USAGE}`); process.exit(2); }
}
const base = String(opts.url || '').replace(/\/+$/, '');

let failed = 0;
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`);
  if (!cond) failed += 1;
};

try {
  const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(8000) });
  const hj = await health.json().catch(() => null);
  ok(health.status === 200 && hj?.ok === true, `GET ${base}/health`, `→ ${health.status} ${JSON.stringify(hj)}`);

  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: opts.username, password: opts.password }),
    signal: AbortSignal.timeout(8000),
  });
  const lj = await login.json().catch(() => null);
  const setCookie = login.headers.getSetCookie?.() ?? [login.headers.get('set-cookie') ?? ''];
  const cookie = setCookie.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ');
  ok(login.status === 200 && lj?.user?.username === opts.username && cookie.includes('hesio_session='), `POST ${base}/auth/login（${opts.username}）`, `→ ${login.status} 用户 ${lj?.user?.name ?? '?'}`);

  const projects = await fetch(`${base}/projects`, { headers: { cookie }, signal: AbortSignal.timeout(8000) });
  const pj = await projects.json().catch(() => null);
  const items = Array.isArray(pj?.items) ? pj.items : [];
  ok(projects.status === 200 && items.length >= 1 && items.some((p) => p.id === 'hesio'), `GET ${base}/projects（带会话 Cookie）`, `→ ${projects.status} total=${pj?.total} ${items.map((p) => p.projectKey || p.id).join(',')}`);
} catch (error) {
  failed += 1;
  console.error(`FAIL  ${error?.message ?? error}`);
}

process.exit(failed ? 1 : 0);
