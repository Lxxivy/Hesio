// 前端 12 个 hash 路由的 headless Chrome 渲染检查（CDP，无第三方依赖）。
// 断言：路由路径正确、页面有且可读到主标题（h1）、无未捕获异常 / console.error / 非预期失败请求 / 非预期 4xx-5xx。

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  Cdp,
  PROBE_EXPR,
  ROOT,
  S,
  addResult,
  api,
  collectorFailures,
  ctx,
  evalJs,
  findChrome,
  getFreePort,
  launchChrome,
  makeSession,
  newCollector,
  runCheck,
  stopChild,
  waitForProbe,
} from './harness.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const G = '前端渲染（headless Chrome）';

async function resolveRouteTargets() {
  let chen = ctx.sessions.get('chen');
  if (!chen || !chen.cookie) {
    chen = makeSession('ui-chen');
    await api(chen, 'POST', '/auth/login', { username: 'chen', password: 'demo1234' });
    ctx.sessions.set('chen', chen);
  }
  let projectId = 'hesio';
  let itemId = 'HE-0142';
  try {
    const projects = await api(chen, 'GET', '/projects');
    const list = projects.json?.items ?? [];
    const hesio = list.find((entry) => entry.key === 'hesio' || entry.id === 'hesio' || /Hesio|协同|工作/.test(String(entry.name ?? '')));
    if (hesio?.id) projectId = hesio.id;
    const item = await api(chen, 'GET', '/items/HE-0142');
    if (item.json?.id) itemId = item.json.id;
  } catch {
    /* 使用种子默认值；路由检查本身会暴露问题 */
  }
  return { projectId, itemId, source: 'GET /api/projects 与 GET /api/items/HE-0142 实取' };
}

function routeList(targets) {
  const pid = targets.projectId;
  const iid = targets.itemId;
  return [
    { id: 'UI-ROUTE-01', path: '/login', label: '登录页', anonymous: true },
    { id: 'UI-ROUTE-02', path: '/index', label: '原型索引页', anonymous: true },
    {
      id: 'UI-ROUTE-03',
      path: '/workbench',
      label: '工作台',
      apiExpect: [/^\/api\/projects$/, /^\/api\/items\?/],
    },
    {
      id: 'UI-ROUTE-04',
      path: `/project/${pid}/board`,
      label: '看板',
      apiExpect: [new RegExp(`^/api/projects/${pid}$`), new RegExp(`^/api/items\\?.*project=${pid}`)],
    },
    {
      id: 'UI-ROUTE-05',
      path: `/project/${pid}/timeline`,
      label: '时间轴',
      apiExpect: [new RegExp(`^/api/projects/${pid}$`), new RegExp(`^/api/items\\?.*project=${pid}`)],
    },
    {
      id: 'UI-ROUTE-06',
      path: `/project/${pid}/graph`,
      label: '关系图',
      apiExpect: [new RegExp(`^/api/items\\?.*project=${pid}`), /^\/api\/items\/[^/]+\/downstream$/],
    },
    {
      id: 'UI-ROUTE-07',
      path: `/item/${iid}`,
      label: '事项详情',
      apiExpect: [new RegExp(`^/api/items/${iid}$`), new RegExp(`^/api/projects/${pid}$`)],
    },
    {
      id: 'UI-ROUTE-08',
      path: '/discussions',
      label: '讨论',
      apiExpect: [/^\/api\/projects$/, /^\/api\/discussions\?.*project=/, /^\/api\/discussions\/[^/?]+$/],
    },
    {
      id: 'UI-ROUTE-09',
      path: '/changes',
      label: '计划变更',
      apiExpect: [/^\/api\/projects$/, /^\/api\/changes\?.*project=/, /^\/api\/changes\/[^/?]+$/],
    },
    {
      // 规范路由为单数 /contribution（web/src/router/index.js:63）；未知路径（含复数 /contributions）会回落 #/index
      id: 'UI-ROUTE-10',
      path: '/contribution',
      label: '贡献确认',
      apiExpect: [/^\/api\/projects$/, /^\/api\/contributions\?.*project=/, new RegExp(`^/api/projects/${pid}$`)],
    },
    {
      id: 'UI-ROUTE-11',
      path: '/search',
      label: '搜索',
      apiExpect: [/^\/api\/notifications/],
    },
    {
      id: 'UI-ROUTE-12',
      path: '/audit',
      label: '审计',
      apiExpect: [/^\/api\/audit(\?|$)/],
    },
  ];
}

export async function runUiChecks() {
  const opts = ctx.opts;
  const webBase = String(S.webBase ?? '').replace(/\/+$/, '');
  if (!webBase) {
    addResult(G, 'UI-ENV', '前端站点地址可用', false, '缺少 webBase（静态站点/代理未启动）');
    return;
  }
  const chromePath = findChrome();
  if (!chromePath) {
    addResult(G, 'UI-ENV', '本机 Chrome/Edge 可用', false, '未找到 Chrome/Edge 可执行文件，请通过 CHROME_PATH 指定');
    return;
  }
  let targets;
  try {
    targets = await resolveRouteTargets();
  } catch (error) {
    targets = { projectId: 'hesio', itemId: 'HE-0142', source: `解析失败：${String(error?.message ?? error)}` };
  }
  const routes = routeList(targets);
  const webApi = `${webBase}/api/`;

  const debugPort = await getFreePort();
  const profileDir = path.join(opts.tempDir ?? ROOT, 'chrome-profile');
  mkdirSync(profileDir, { recursive: true });

  let chrome = null;
  let cdp = null;
  let activeCollector = newCollector('boot');
  const inflight = new Map();
  let docSeq = 0;

  try {
    chrome = await launchChrome(debugPort, profileDir);
    cdp = await Cdp.connect(debugPort);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    try {
      await cdp.send('Log.enable');
    } catch {
      /* Log 域不可用时不阻塞 */
    }
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__e2eErrors = [];
        window.addEventListener('error', (event) => {
          window.__e2eErrors.push('window.error: ' + (event.message || String(event.error || 'unknown')));
        });
        window.addEventListener('unhandledrejection', (event) => {
          const reason = event.reason;
          window.__e2eErrors.push('unhandledrejection: ' + (reason && reason.message ? reason.message : String(reason)));
        });
      `,
    });
    cdp.on((method, params) => {
      if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails ?? {};
        const text = d.exception?.description ?? d.text ?? 'unknown exception';
        activeCollector.exceptions.push(String(text).split('\n')[0]);
        return;
      }
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        const text = (params.args ?? [])
          .map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description ?? arg.unserializableValue ?? arg.type ?? ''))
          .join(' ')
          .trim();
        if (!text) return;
        if (/favicon\.ico/i.test(text)) return;
        if (/auth\/me/.test(text) && /401/.test(text) && activeCollector.allowAuthProbe) return;
        activeCollector.consoleErrors.push(text.slice(0, 500));
        return;
      }
      if (method === 'Log.entryAdded') {
        const entry = params.entry ?? {};
        if (entry.level !== 'error') return;
        const text = String(entry.text ?? '').slice(0, 400);
        const url = String(entry.url ?? '');
        if (/favicon\.ico/i.test(url) || /favicon\.ico/i.test(text)) return;
        // 未登录时的 /auth/me 401 是守卫的预期探针，不计为错误
        if (/\/api\/auth\/me(\?|$)/.test(url) && /401|Unauthorized/i.test(text)) return;
        activeCollector.consoleErrors.push(`${text}${url ? ` @ ${url.replace(webBase, '')}` : ''}`);
        return;
      }
      if (method === 'Network.requestWillBeSent') {
        const request = params.request ?? {};
        const url = String(request.url ?? '');
        if (!/^https?:/i.test(url)) return;
        inflight.set(params.requestId, {
          url,
          method: String(request.method ?? 'GET'),
          collector: activeCollector,
          status: null,
        });
        return;
      }
      if (method === 'Network.responseReceived') {
        const rec = inflight.get(params.requestId);
        if (!rec) return;
        const status = params.response?.status ?? 0;
        rec.status = status;
        const col = rec.collector;
        if (rec.url.startsWith(webApi)) {
          const pathname = rec.url.slice(webBase.length);
          col.apiCalls.push({ method: rec.method, path: pathname, status });
          if (status >= 400) {
            if (status === 401 && /^\/api\/auth\/me(\?|$)/.test(pathname) && col.allowAuthProbe) {
              col.authProbe401 += 1;
            } else {
              col.unexpectedHttp.push({ status, method: rec.method, url: pathname });
            }
          }
        } else if (status >= 400) {
          col.failedRequests.push(`HTTP ${status} ${rec.method} ${rec.url.replace(webBase, '')}`);
        }
        return;
      }
      if (method === 'Network.loadingFailed') {
        const rec = inflight.get(params.requestId);
        if (!rec) return;
        const errorText = String(params.errorText ?? '');
        if (params.canceled || errorText === 'net::ERR_ABORTED') return;
        rec.collector.failedRequests.push(`${rec.method} ${rec.url.replace(webBase, '')} (${errorText})`);
      }
    });

    const resetCollector = (route, { allowAuthProbe = false } = {}) => {
      const col = newCollector(route);
      col.allowAuthProbe = allowAuthProbe;
      col.apiCalls = [];
      activeCollector = col;
      return col;
    };

    const freshNavigate = async (hashPath) => {
      docSeq += 1;
      // 在 # 前加查询参数以强制整页加载，确保每个路由都是全新的渲染而不是复用上一页内存
      const url = `${webBase}/?e2e=${docSeq}${hashPath.startsWith('/') ? '' : '/'}${hashPath.startsWith('#') ? hashPath : `#${hashPath}`}`;
      await cdp.send('Page.navigate', { url });
    };

    const readProbe = async () => evalJs(cdp, PROBE_EXPR);
    const readWindowErrors = async () => {
      try {
        return await evalJs(cdp, 'Array.isArray(window.__e2eErrors) ? window.__e2eErrors.slice() : []');
      } catch {
        return [];
      }
    };

    const openAndAssert = async (route, expectedPath, { allowAuthProbe }) => {
      const collector = resetCollector(route.id, { allowAuthProbe });
      await freshNavigate(route.path);
      const minBody = route.anonymous ? 20 : 40;
      const expectedHash = `#${expectedPath}`;
      const waiter = await waitForProbe(
        cdp,
        (probe) => probe.ready === 'complete' && probe.path === expectedHash && probe.h1s.length >= 1 && probe.bodyLength >= minBody,
        { timeoutMs: 15_000, intervalMs: 150, label: `路由 ${route.path} 渲染` },
      );
      await delay(900);
      const probe = await readProbe();
      const windowErrors = await readWindowErrors();
      // 对未登录守卫重定向场景，最终路径以重定向后的地址为准；由调用方决定 expectedPath
      return { collector, waiter, probe, windowErrors };
    };

    const finishRouteCheck = (c, route, expectedPath, result) => {
      const { collector, waiter, probe, windowErrors } = result;
      const expectedHash = `#${expectedPath}`;
      c.ok(Boolean(waiter?.ok) || (probe?.path === expectedHash && probe?.h1s?.length >= 1), `路由 ${route.path}（${route.label}）未渲染出主标题：实际 hash=${probe?.hash ?? '?'} h1=${JSON.stringify(probe?.h1s ?? [])} bodyLength=${probe?.bodyLength ?? '?'}`);
      c.eq(probe?.path, expectedHash, '最终路由路径');
      c.ok(Array.isArray(probe?.h1s) && probe.h1s.length >= 1 && probe.h1s[0].length > 0, '主标题 h1 存在且非空');
      c.ok(typeof probe?.title === 'string' && probe.title.length > 0, 'document.title 非空');
      c.ok(probe?.bodyLength >= (route.anonymous ? 20 : 40), `页面可见文本过少（bodyLength=${probe?.bodyLength ?? 0}）`);
      if (!route.anonymous) c.ok(probe?.path !== '#/login', '已登录访问受保护路由不应被踢回登录页');
      const domErrors = (windowErrors ?? []).filter(Boolean).map((text) => `DOM 错误事件：${text}`);
      const failures = [...new Set([...collectorFailures(collector), ...domErrors])];
      c.eq(failures.length, 0, `运行时错误：${failures.slice(0, 6).join(' | ')}`);
      const apiCalls = collector.apiCalls ?? [];
      const apiOk = apiCalls.filter((call) => call.status >= 200 && call.status < 300);
      const apiBrief = apiCalls.map((call) => `${call.method} ${call.path}→${call.status}`).join('，') || '无';
      for (const pattern of route.apiExpect ?? []) {
        const matched = apiCalls.some((call) => call.status >= 200 && call.status < 300 && pattern.test(call.path));
        c.ok(matched, `数据加载：未观测到匹配 ${pattern} 的 2xx 响应（实际 API：${apiBrief}）`);
      }
      const apiExpectNote = (route.apiExpect ?? []).length > 0 ? `；数据加载断言 ${route.apiExpect.map((pattern) => pattern.source).join(' & ')} 均命中` : '';
      c.note(`hash=${probe?.hash}；h1=「${probe?.h1s?.[0] ?? ''}」；title=「${probe?.title ?? ''}」；bodyLength=${probe?.bodyLength}；API ${apiOk.length} 个 2xx 调用（${apiBrief.slice(0, 300)}）${apiExpectNote}；预期 401 守卫探针 ${collector.authProbe401 ?? 0} 次`);
    };

    // --- 12 个路由：先以匿名态打开 /login 与 /index ---
    const anonymousRoutes = routes.filter((route) => route.anonymous);
    const appRoutes = routes.filter((route) => !route.anonymous);
    let loginSucceeded = false;
    let loginFailure = '';

    for (const route of anonymousRoutes) {
      await runCheck(G, route.id, `路由 ${route.path}（${route.label}）渲染`, async (c) => {
        const result = await openAndAssert(route, route.path, { allowAuthProbe: true });
        finishRouteCheck(c, route, route.path, result);
      });
    }

    // --- 页面内真实登录（cookie 由浏览器持有，验证 HttpOnly Cookie 链路） ---
    await runCheck(G, 'UI-LOGIN', '登录页真实登录：POST /api/auth/login → cookie 生效 → /api/auth/me 返回 chen', async (c) => {
      resetCollector('UI-LOGIN', { allowAuthProbe: true });
      // 确认当前停在 /login（上一步可能已因异常离开）
      let before = await readProbe();
      if (before.path !== '#/login') {
        await freshNavigate('/login');
        const back = await waitForProbe(cdp, (probe) => probe.path === '#/login' && probe.h1s.length >= 1, { timeoutMs: 10_000 });
        before = back.probe ?? before;
      }
      c.eq(before?.path, '#/login', '登录前位于 /login');
      c.ok((before?.bodyText ?? '').includes('登录'), '登录页正文包含「登录」');
      const loginRes = await evalJs(
        cdp,
        `(async () => {
          const r = await fetch('/api/auth/login', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'chen', password: 'demo1234' }) });
          let j = null; try { j = await r.json(); } catch {}
          return { status: r.status, user: j && j.user ? j.user.id : null };
        })()`,
      );
      c.eq(loginRes?.status, 200, '页面内 POST /api/auth/login 状态码');
      c.eq(loginRes?.user, 'u-chen', '登录响应 user.id');
      loginSucceeded = loginRes?.status === 200 && loginRes?.user === 'u-chen';
      if (!loginSucceeded) loginFailure = `页面内登录失败：${JSON.stringify(loginRes)}`;
      await delay(250);
      const meRes = await evalJs(
        cdp,
        `(async () => {
          const r = await fetch('/api/auth/me', { credentials: 'include' });
          let j = null; try { j = await r.json(); } catch {}
          return { status: r.status, user: j && j.user ? j.user.id : null };
        })()`,
      );
      c.eq(meRes?.status, 200, '登录后 GET /api/auth/me 状态码');
      c.eq(meRes?.user, 'u-chen', '登录后会话用户');
      // /login 为匿名设计，登录后页面本身可能仍停在 /login（直到导航），这里不断言路径变化
      const failures = [...new Set(collectorFailures(activeCollector))];
      c.eq(failures.length, 0, `登录过程运行时错误：${failures.join(' | ')}`);
      c.note(`登录前 hash=${before?.hash}、h1=「${before?.h1s?.[0] ?? ''}」；页面内 fetch 登录 ${loginRes?.status}（${loginRes?.user}），随后 /auth/me ${meRes?.status}（${meRes?.user}）→ HttpOnly cookie 生效`);
    });

    // --- 附加：已登录访问 /index（原型索引页应定位到真实项目与事项入口，而不是显示定位失败） ---
    await runCheck(G, 'UI-INDEX-AUTH', '已登录访问 /index：原型索引页定位真实项目/事项入口（无「项目定位失败」）', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证已登录的 /index：${loginFailure}`);
        return;
      }
      const collector = resetCollector('UI-INDEX-AUTH', { allowAuthProbe: false });
      await freshNavigate('/index');
      const waiter = await waitForProbe(cdp, (probe) => probe.ready === 'complete' && probe.path === '#/index' && probe.h1s.length >= 1, { timeoutMs: 15_000, intervalMs: 150 });
      await delay(1000);
      const probe = await readProbe();
      const links = await evalJs(cdp, "Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href') || '')");
      const apiCalls = collector.apiCalls ?? [];
      const apiBrief = apiCalls.map((call) => `${call.method} ${call.path}→${call.status}`).join('，') || '无';
      c.ok(Boolean(waiter.ok), `已登录访问 /index 未渲染出主标题：hash=${probe?.hash ?? '?'} h1=${JSON.stringify(probe?.h1s ?? [])}`);
      c.eq(probe?.path, '#/index', '最终路由路径');
      c.ok(!(probe?.bodyText ?? '').includes('项目定位失败'), `页面出现「项目定位失败」：${(probe?.bodyText ?? '').match(/项目定位失败[^。]{0,80}/)?.[0] ?? ''}`);
      c.ok((probe?.bodyText ?? '').includes('Hesio') || (probe?.bodyText ?? '').length > 100, '原型索引页正文已渲染');
      const projectHref = `/project/${targets.projectId}/board`;
      c.ok((links ?? []).some((href) => href.includes(projectHref)), `未在页面链接中找到真实项目入口（期望含 ${projectHref}；实际链接 ${JSON.stringify((links ?? []).slice(0, 8))}）`);
      c.ok((links ?? []).some((href) => /^#?\/item\/[^/?#]+/.test(href.replace(/^#/, '')) || /#\/item\//.test(href)), `未在页面链接中找到真实事项入口（实际链接 ${JSON.stringify((links ?? []).slice(0, 8))}）`);
      c.ok(apiCalls.some((call) => /^\/api\/projects$/.test(call.path) && call.status === 200), `未观测到 GET /api/projects→200（实际 API：${apiBrief}）`);
      c.ok(apiCalls.some((call) => new RegExp(`^/api/projects/${targets.projectId}/items\\?`).test(call.path) && call.status === 200), `未观测到 GET /api/projects/${targets.projectId}/items→200（实际 API：${apiBrief}）`);
      const failures = [...new Set(collectorFailures(collector))];
      c.eq(failures.length, 0, `运行时错误：${failures.slice(0, 6).join(' | ')}`);
      c.note(`hash=${probe?.hash}；h1=「${probe?.h1s?.[0] ?? ''}」；bodyLength=${probe?.bodyLength}；页面链接 ${JSON.stringify((links ?? []).slice(0, 8))}；API：${apiBrief.slice(0, 300)}`);
    });

    // --- 其余 10 个已登录路由 ---
    for (const route of appRoutes) {
      await runCheck(G, route.id, `路由 ${route.path}（${route.label}）渲染`, async (c) => {
        if (!loginSucceeded) {
          c.fail(`前置页面登录未成功，无法验证已登录路由：${loginFailure}`);
          return;
        }
        const result = await openAndAssert(route, route.path, { allowAuthProbe: false });
        finishRouteCheck(c, route, route.path, result);
      });
    }

    // --- 路由守卫：未登录访问受保护路由 → /login?redirect=…；重新登录后进入贡献页（规范路由为单数 /contribution） ---
    await runCheck(G, 'UI-GUARD', '路由守卫：未登录访问 /workbench 跳转 /login?redirect=/workbench，退出后 /auth/me=401；重新登录后 /contribution 正常渲染', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证守卫：${loginFailure}`);
        return;
      }
      const col1 = resetCollector('UI-GUARD-logout', { allowAuthProbe: true });
      const logoutRes = await evalJs(
        cdp,
        `(async () => { const r = await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }); return { status: r.status }; })()`,
      );
      c.eq(logoutRes?.status, 204, '页面内 POST /api/auth/logout 状态码');
      await freshNavigate('/workbench');
      const guarded = await waitForProbe(cdp, (probe) => probe.path === '#/login' && probe.h1s.length >= 1, { timeoutMs: 12_000, intervalMs: 150 });
      await delay(500);
      const probe1 = await readProbe();
      c.ok(Boolean(guarded.ok), `未登录访问 /workbench 未跳转到 /login：实际 hash=${probe1?.hash ?? '?'} h1=${JSON.stringify(probe1?.h1s ?? [])}`);
      c.eq(probe1?.path, '#/login', '未登录访问 /workbench 后的路径');
      c.ok(String(probe1?.hash ?? '').includes('redirect='), `跳转地址应带 redirect 参数：${probe1?.hash ?? '?'}`);
      c.ok(decodeURIComponent(String(probe1?.hash ?? '')).includes('/workbench'), 'redirect 参数应回指 /workbench');
      c.ok((probe1?.h1s?.length ?? 0) >= 1 && (probe1?.bodyText ?? '').includes('登录'), '守卫跳转后登录页正常渲染');
      // 已退出：受保护 API 应为 401
      const meAfterLogout = await evalJs(
        cdp,
        `(async () => { const r = await fetch('/api/auth/me', { credentials: 'include' }); return { status: r.status }; })()`,
      );
      c.eq(meAfterLogout?.status, 401, '退出后 /api/auth/me 状态码');
      // 重新登录后访问贡献页（规范路由 /contribution）
      const col2 = resetCollector('UI-GUARD-alias', { allowAuthProbe: true });
      const relogin = await evalJs(
        cdp,
        `(async () => {
          const r = await fetch('/api/auth/login', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'chen', password: 'demo1234' }) });
          return { status: r.status };
        })()`,
      );
      c.eq(relogin?.status, 200, '守卫验证后重新登录状态码');
      await freshNavigate('/contribution');
      const alias = await waitForProbe(cdp, (probe) => probe.path === '#/contribution' && probe.h1s.length >= 1, { timeoutMs: 12_000, intervalMs: 150 });
      await delay(900);
      const probe2 = await readProbe();
      const apiCalls2 = col2.apiCalls ?? [];
      const apiBrief2 = apiCalls2.map((call) => `${call.method} ${call.path}→${call.status}`).join('，') || '无';
      c.ok(Boolean(alias.ok), `重新登录后访问 /contribution 未渲染：实际 hash=${probe2?.hash ?? '?'} h1=${JSON.stringify(probe2?.h1s ?? [])}`);
      c.eq(probe2?.path, '#/contribution', '贡献页路径');
      c.ok((probe2?.h1s?.length ?? 0) >= 1, '贡献页有主标题');
      c.ok(apiCalls2.some((call) => call.status === 200 && /^\/api\/contributions\?.*project=/.test(call.path)), `重新登录后 /contribution 未加载贡献数据（实际 API：${apiBrief2}）`);
      const failures = [...new Set([...collectorFailures(col1), ...collectorFailures(col2), ...(await readWindowErrors()).filter(Boolean).map((text) => `DOM 错误事件：${text}`)])];
      c.eq(failures.length, 0, `守卫流程运行时错误：${failures.join(' | ')}`);
      c.note(`页面内退出 ${logoutRes?.status} → 重新加载 /workbench 被守卫重定向到 ${probe1?.hash}（h1=「${probe1?.h1s?.[0] ?? ''}」，退出后 /auth/me=${meAfterLogout?.status}）；重新登录 ${relogin?.status} → 访问 /contribution：hash=${probe2?.hash}，h1=「${probe2?.h1s?.[0] ?? ''}」，API：${apiBrief2.slice(0, 220)}；预期 401 守卫探针 ${col1.authProbe401} 次`);
    });
  } catch (error) {
    addResult(G, 'UI-ENV', 'headless Chrome 启动与 CDP 连接', false, `${String(error?.message ?? error)}\n${String(error?.stack ?? '').split('\n').slice(1, 4).join('\n')}`);
  } finally {
    try {
      cdp?.close();
    } catch {
      /* ignore */
    }
    if (chrome?.child) {
      try {
        await stopChild(chrome.child, 'headless Chrome');
      } catch {
        /* ignore */
      }
    }
  }
}
