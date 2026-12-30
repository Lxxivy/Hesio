// 前端 21 个 hash 路由中的 19 个页面（含设置页数据面板 ?section=data、项目成员 /members、部门承接 /departments）的 headless Chrome 渲染检查（CDP，无第三方依赖）；项目资料库、资料详情两路由由专属真实浏览器脚本覆盖完整交互。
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
    { id: 'UI-ROUTE-02', path: '/register', label: '注册页', anonymous: true },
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
      apiExpect: [
        new RegExp(`^/api/items\\?.*project=${pid}`),
        /^\/api\/items\/[^/]+\/downstream$/,
        /^\/api\/items\/[^/]+\/impact$/,
      ],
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
      // 规范路由为单数 /contribution；未知路径（含复数 /contributions）会回落 #/workbench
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
    {
      id: 'UI-ROUTE-13',
      // 页面加载后会把 URL 规范为带 project 与 tab=review；导航用完整 path，断言用不含查询串的 expectPath（与 probe.path 口径一致）
      path: `/ai?project=${pid}&tab=review`,
      expectPath: '/ai',
      label: 'AI 任务提取',
      apiExpect: [
        /^\/api\/projects$/,
        new RegExp(`^/api/projects/${pid}/ai/settings$`),
        new RegExp(`^/api/projects/${pid}/ai/proposals$`),
        new RegExp(`^/api/projects/${pid}/ai/runs\\?limit=`),
        /^\/api\/ai\/wallet$/,
      ],
    },
    {
      id: 'UI-ROUTE-14',
      path: `/agents?project=${pid}`,
      expectPath: '/agents',
      label: 'AI 协作成员',
      apiExpect: [
        /^\/api\/projects$/,
        new RegExp(`^/api/projects/${pid}$`),
        new RegExp(`^/api/projects/${pid}/agents$`),
        new RegExp(`^/api/projects/${pid}/delegations$`),
        new RegExp(`^/api/projects/${pid}/items(\\?|$)`),
        /^\/api\/agents\/catalog$/,
      ],
    },
    {
      id: 'UI-ROUTE-15',
      path: `/project/${pid}/list`,
      expectPath: `/project/${pid}/list`,
      label: '事项列表',
      apiExpect: [
        /^\/api\/projects$/,
        new RegExp(`^/api/projects/${pid}$`),
        new RegExp(`^/api/items\\?project=${pid}(&|$)`),
      ],
    },
    {
      id: 'UI-ROUTE-16',
      path: `/project/${pid}/canvas`,
      expectPath: `/project/${pid}/canvas`,
      label: '自由画布',
      apiExpect: [
        /^\/api\/projects$/,
        new RegExp(`^/api/projects/${pid}$`),
        new RegExp(`^/api/items\\?project=${pid}(&|$)`),
        new RegExp(`^/api/projects/${pid}/canvas$`),
      ],
    },
    {
      id: 'UI-ROUTE-17',
      path: '/settings?section=data',
      expectPath: '/settings',
      label: '设置 · 数据导出、备份与恢复',
      apiExpect: [/^\/api\/projects$/],
    },
    {
      id: 'UI-ROUTE-18',
      path: `/members?project=${pid}`,
      expectPath: '/members',
      label: '项目成员',
      apiExpect: [/^\/api\/projects$/, new RegExp(`^/api/projects/${pid}$`)],
    },
    {
      id: 'UI-ROUTE-19',
      path: `/departments?project=${pid}`,
      expectPath: '/departments',
      label: '部门承接与子事项指派',
      apiExpect: [
        /^\/api\/projects$/,
        new RegExp(`^/api/projects/${pid}$`),
        new RegExp(`^/api/projects/${pid}/agents$`),
        new RegExp(`^/api/projects/${pid}/departments$`),
        new RegExp(`^/api/projects/${pid}/department-undertakings$`),
      ],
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

    // --- 16 个路由：先以匿名态打开 /login 与 /register ---
    const anonymousRoutes = routes.filter((route) => route.anonymous);
    const appRoutes = routes.filter((route) => !route.anonymous);
    let loginSucceeded = false;
    let loginFailure = '';

    for (const route of anonymousRoutes) {
      await runCheck(G, route.id, `路由 ${route.path}（${route.label}）渲染`, async (c) => {
        const result = await openAndAssert(route, route.expectPath ?? route.path, { allowAuthProbe: true });
        finishRouteCheck(c, route, route.expectPath ?? route.path, result);
      });
    }

    // --- 注册页校验：空提交给出字段级错误，且不发起注册请求 ---
    await runCheck(G, 'UI-REGISTER', '注册页：空提交显示字段级校验错误（不调用 /auth/register），并有返回登录入口', async (c) => {
      const collector = resetCollector('UI-REGISTER', { allowAuthProbe: true });
      await freshNavigate('/register');
      const waiter = await waitForProbe(cdp, (probe) => probe.path === '#/register' && probe.h1s.length >= 1, { timeoutMs: 12_000, intervalMs: 150 });
      await delay(400);
      const probe = await readProbe();
      c.ok(Boolean(waiter.ok) && probe?.path === '#/register', `注册页未渲染：hash=${probe?.hash ?? '?'}`);
      c.ok((probe?.bodyText ?? '').includes('注册'), '注册页正文包含「注册」');
      const loginLink = await evalJs(cdp, "Boolean(document.querySelector('a[href*=\"/login\"]')) || /返回登录/.test(document.body.innerText)");
      c.ok(Boolean(loginLink), '注册页有返回登录入口');
      const click = await evalJs(
        cdp,
        `(() => { const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes('注册并进入')); if (!b) return { clicked: false }; b.click(); return { clicked: true }; })()`,
      );
      c.ok(Boolean(click?.clicked), '未找到「注册并进入」按钮');
      await delay(350);
      const errs = await evalJs(cdp, "Array.from(document.querySelectorAll('.field-err')).map((el) => (el.textContent || '').trim()).filter(Boolean)");
      c.ok(Array.isArray(errs) && errs.length >= 3, `空提交后应出现至少 3 条字段错误，实际 ${JSON.stringify(errs)}`);
      const calls = (collector.apiCalls ?? []).map((call) => call.path);
      c.ok(!calls.some((p) => /^\/api\/auth\/register/.test(p)), `空提交不应调用注册接口：${JSON.stringify(calls)}`);
      const failures = [...new Set([...collectorFailures(collector), ...(await readWindowErrors()).filter(Boolean).map((text) => `DOM 错误事件：${text}`)])];
      c.eq(failures.length, 0, `运行时错误：${failures.slice(0, 6).join(' | ')}`);
      c.note(`hash=${probe?.hash}；h1=「${probe?.h1s?.[0] ?? ''}」；空提交字段错误 ${errs?.length ?? 0} 条：${JSON.stringify(errs).slice(0, 220)}；API：${calls.join(', ') || '无'}`);
    });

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

    // --- 旧入口 /index 与未知路径：已无原型索引页，已登录时一律回落到工作台 ---
    await runCheck(G, 'UI-INDEX-AUTH', '旧入口 /index 与未知路径：已登录时回落到 #/workbench 工作台（无原型索引页 / 演示数据字样）', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证 /index 回落：${loginFailure}`);
        return;
      }
      const collector = resetCollector('UI-INDEX-AUTH', { allowAuthProbe: false });
      await freshNavigate('/index');
      const waiter = await waitForProbe(cdp, (probe) => probe.ready === 'complete' && probe.path === '#/workbench' && probe.h1s.length >= 1, { timeoutMs: 15_000, intervalMs: 150 });
      await delay(1000);
      const probe = await readProbe();
      const apiCalls = collector.apiCalls ?? [];
      const apiBrief = apiCalls.map((call) => `${call.method} ${call.path}→${call.status}`).join('，') || '无';
      c.ok(Boolean(waiter.ok), `已登录访问 /index 未回落到 #/workbench：hash=${probe?.hash ?? '?'} h1=${JSON.stringify(probe?.h1s ?? [])}`);
      c.eq(probe?.path, '#/workbench', '最终路由路径');
      c.ok(!/原型索引|演示数据|UI 原型|软件原型/.test(probe?.bodyText ?? ''), `页面仍出现原型字样：${(probe?.bodyText ?? '').match(/.{0,12}(原型索引|演示数据|UI 原型|软件原型).{0,20}/)?.[0] ?? ''}`);
      c.ok(apiCalls.some((call) => /^\/api\/projects$/.test(call.path) && call.status === 200), `未观测到 GET /api/projects→200（实际 API：${apiBrief}）`);
      c.ok(apiCalls.some((call) => /^\/api\/items\?/.test(call.path) && call.status === 200), `未观测到 GET /api/items→200（实际 API：${apiBrief}）`);
      const failures = [...new Set(collectorFailures(collector))];
      c.eq(failures.length, 0, `运行时错误：${failures.slice(0, 6).join(' | ')}`);
      await freshNavigate('/no-such-page');
      const waiter2 = await waitForProbe(cdp, (p) => p.ready === 'complete' && p.path === '#/workbench' && p.h1s.length >= 1, { timeoutMs: 12_000, intervalMs: 150 });
      await delay(300);
      const probe2 = await readProbe();
      c.ok(Boolean(waiter2.ok) && probe2?.path === '#/workbench', `未知路径未回落到 #/workbench：hash=${probe2?.hash ?? '?'}`);
      c.note(`hash=${probe?.hash}；h1=「${probe?.h1s?.[0] ?? ''}」；bodyLength=${probe?.bodyLength}；API：${apiBrief.slice(0, 300)}；未知路径 → ${probe2?.hash}`);
    });

    // --- 其余已登录路由 ---
    for (const route of appRoutes) {
      await runCheck(G, route.id, `路由 ${route.path}（${route.label}）渲染`, async (c) => {
        if (!loginSucceeded) {
          c.fail(`前置页面登录未成功，无法验证已登录路由：${loginFailure}`);
          return;
        }
        const result = await openAndAssert(route, route.expectPath ?? route.path, { allowAuthProbe: false });
        finishRouteCheck(c, route, route.expectPath ?? route.path, result);
      });
    }

    // --- 路由守卫：未登录访问受保护路由 → /login?redirect=…；重新登录后进入贡献页（规范路由为单数 /contribution） ---
    await runCheck(G, 'UI-LIST', '列表视图：六视图切换含「列表」并高亮、写角色 9 列表头、状态快速筛选写回 URL 且仅显示已完成', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证列表视图：${loginFailure}`);
        return;
      }
      const collector = resetCollector('UI-LIST', { allowAuthProbe: false });
      const listPath = `/project/${targets.projectId}/list`;
      await freshNavigate(listPath);
      let ready = false;
      for (let i = 0; i < 90; i++) {
        const ok = await evalJs(
          cdp,
          "document.readyState === 'complete' && location.hash.split('?')[0] === " + JSON.stringify('#' + listPath) + " && document.querySelector('h1')?.textContent.trim() === '事项列表' && document.querySelectorAll('.lv-table .lv-row').length > 0",
        ).catch(() => false);
        if (ok) {
          ready = true;
          break;
        }
        await delay(150);
      }
      c.ok(ready, '列表页未在 13.5 秒内渲染出标题「事项列表」与表格行');
      const view = ready
        ? await evalJs(
            cdp,
            `(() => ({
              tabs: [...document.querySelectorAll('.toolbar .segment .seg-btn')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()),
              active: document.querySelector('.toolbar .segment .seg-btn.is-active')?.textContent.trim() || '',
              cols: [...document.querySelectorAll('.lv-table thead th')].map((x) => x.textContent.trim()),
              chips: [...document.querySelectorAll('.status-chip')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()),
              rows: document.querySelectorAll('.lv-table .lv-row').length,
              group: document.querySelector('.lv-group')?.value || '',
              sort: document.querySelector('.lv-sort')?.value || '',
              density: document.querySelector('.density-toggle .seg-btn.is-active')?.textContent.trim() || '',
            }))()`,
          )
        : null;
      c.eq(JSON.stringify(view?.tabs), JSON.stringify(['看板', '时间轴', '关系图', '列表', '自由画布', '项目资料']), '六视图切换项');
      c.eq(view?.active, '列表', '高亮的视图页签');
      c.eq(JSON.stringify(view?.cols), JSON.stringify(['', '事项', '状态', '负责人', '阶段', '截止日期', '验收进度', '依赖', '验收人']), '写角色列表表头 9 列（首列为批量选择复选框）');
      c.ok((view?.chips?.length ?? 0) >= 6, `状态快速筛选条应有至少 6 项（全部/待开始/处理中/待验收/已完成/草稿），实际 ${JSON.stringify(view?.chips ?? [])}`);
      c.eq(view?.group, 'none', '默认分组');
      c.eq(view?.sort, 'updated_desc', '默认排序');
      c.eq(view?.density, '舒适', '默认密度');
      // 点击状态快速筛选「已完成」：写回 URL status=done，且表格只剩已完成事项
      await evalJs(cdp, "(() => { const b = [...document.querySelectorAll('.status-chip')].find((x) => x.textContent.replace(/\\s+/g, ' ').includes('已完成')); if (!b) return 'missing'; b.click(); return 'clicked'; })()");
      let filtered = false;
      for (let i = 0; i < 50; i++) {
        filtered = await evalJs(
          cdp,
          `(() => {
            if (!location.hash.includes('status=done')) return false;
            const rows = [...document.querySelectorAll('.lv-table .lv-row')];
            return rows.length > 0 && rows.every((r) => r.querySelector('.col-status .pill')?.textContent.trim() === '已完成') && [...document.querySelectorAll('.status-chip')].find((x) => x.textContent.includes('已完成'))?.getAttribute('aria-selected') === 'true';
          })()`,
        ).catch(() => false);
        if (filtered) break;
        await delay(150);
      }
      c.ok(filtered, '点击「已完成」后 URL 未带 status=done、行未全部为已完成或筛选条未高亮');
      // 再点「全部」恢复，不改变配置默认值
      await evalJs(cdp, "(() => { const b = [...document.querySelectorAll('.status-chip')].find((x) => x.textContent.replace(/\\s+/g, ' ').includes('全部')); if (!b) return 'missing'; b.click(); return 'clicked'; })()");
      let restored = false;
      for (let i = 0; i < 50; i++) {
        restored = await evalJs(
          cdp,
          "!location.hash.includes('status=done') && document.querySelectorAll('.lv-table .lv-row').length === " + Number(view?.rows ?? 0),
        ).catch(() => false);
        if (restored) break;
        await delay(150);
      }
      c.ok(restored, '点击「全部」后未清除 status=done 或未恢复全部行');
      const failures = [...new Set([...collectorFailures(collector), ...(await readWindowErrors()).filter(Boolean).map((text) => `DOM 错误事件：${text}`)])];
      c.eq(failures.length, 0, `列表视图运行时错误：${failures.join(' | ')}`);
      c.note(`列表 URL /project/${targets.projectId}/list：页签 ${JSON.stringify(view?.tabs)}，表头 ${view?.cols?.length ?? 0} 列，状态条 ${JSON.stringify(view?.chips)}，默认 ${view?.rows ?? 0} 行；状态筛选已完成 → URL 带 status=done 仅显示已完成 → 全部恢复 ${view?.rows ?? 0} 行`);
    });

    // --- 自由画布：真实浏览器内新建资料卡、刷新持久化、删除；从未上画布放入事项、真实鼠标拖动、刷新持久化后移出 ---
    await runCheck(G, 'UI-CANVAS', '自由画布：六视图高亮「自由画布」、新建资料卡并刷新持久化、放入事项后真实鼠标拖动坐标落库并刷新保留、移出/删除后恢复且无运行时错误', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证自由画布：${loginFailure}`);
        return;
      }
      const collector = resetCollector('UI-CANVAS', { allowAuthProbe: false });
      const canvasPath = `/project/${targets.projectId}/canvas`;
      const pid = targets.projectId;
      const noteTitle = 'E2E 画布资料卡';
      const noteBody = '只用于自动化检查，验证后删除。';
      const noteLink = 'https://example.com/hesio-canvas';
      await freshNavigate(canvasPath);
      const waitCanvas = async (expr, attempts = 100) => {
        for (let i = 0; i < attempts; i++) {
          const ok = await evalJs(cdp, expr).catch(() => false);
          if (ok) return true;
          await delay(150);
        }
        return false;
      };
      const readCanvas = () =>
        evalJs(
          cdp,
          `(() => ({
            h1: document.querySelector('h1.page-title')?.textContent.trim() || '',
            tabs: [...document.querySelectorAll('.toolbar .segment .seg-btn')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()),
            active: document.querySelector('.toolbar .segment .seg-btn.is-active')?.textContent.trim() || '',
            zoom: document.querySelector('.cv-zoom-val')?.textContent.trim() || '',
            save: document.querySelector('.cv-save')?.textContent.replace(/\\s+/g, ' ').trim() || '',
            addText: document.querySelector('.cv-add-note')?.textContent.replace(/\\s+/g, ' ').trim() || '',
            tray: document.querySelectorAll('.cv-tray-chip').length,
            nodes: [...document.querySelectorAll('.cv-world .cv-node')].map((n) => ({ id: n.dataset.nodeId, kind: n.dataset.kind, x: Number(n.dataset.x), y: Number(n.dataset.y), cls: n.className })),
            notes: [...document.querySelectorAll('.cv-world .cv-node--note')].map((n) => ({ id: n.dataset.nodeId, cls: n.className, color: n.dataset.color, title: n.querySelector('.cv-note-title')?.textContent.trim() || '', badge: n.querySelector('.cv-note-badge')?.textContent.trim() || '', text: n.textContent.replace(/\\s+/g, ' ').trim(), link: n.querySelector('a[href]')?.getAttribute('href') || '' })),
          }))()`,
        );
      // 全新种子库的画布初始为空：允许渲染空态（.cv-empty），后续再从托盘放入事项节点
      const ready = await waitCanvas(
        `document.readyState === 'complete' && location.hash.split('?')[0] === ${JSON.stringify('#' + canvasPath)} && document.querySelector('h1.page-title')?.textContent.trim() === '自由画布' && (document.querySelectorAll('.cv-world .cv-node').length > 0 || Boolean(document.querySelector('.cv-empty')))`,
      );
      c.ok(ready, '自由画布未在 15 秒内渲染标题「自由画布」与画布内容（节点或空态）');
      const before = ready ? await readCanvas() : null;
      c.eq(JSON.stringify(before?.tabs), JSON.stringify(['看板', '时间轴', '关系图', '列表', '自由画布', '项目资料']), '六视图切换项');
      c.eq(before?.active, '自由画布', '高亮的视图页签');
      c.eq(before?.zoom, '100%', '默认缩放比例');
      c.eq(before?.save, '布局实时保存', '初始保存状态');
      c.ok((before?.addText ?? '').includes('新建资料卡'), `可写成员应看到「新建资料卡」按钮，实际 ${JSON.stringify(before?.addText)}`);
      c.ok((before?.tray ?? 0) > 0, `种子项目应有未在画布上的工作事项（托盘 chips），实际 ${before?.tray}`);
      // 缩放按钮
      await evalJs(cdp, "document.querySelector('.cv-zoom-in')?.click()");
      const zoomIn = await waitCanvas("document.querySelector('.cv-zoom-val')?.textContent.trim() !== '100%'", 30);
      const zoomed = zoomIn ? await evalJs(cdp, "document.querySelector('.cv-zoom-val')?.textContent.trim() || ''") : '';
      c.eq(zoomed, '110%', '点击放大后的缩放比例（步长 10%）');
      await evalJs(cdp, "document.querySelector('.cv-zoom-out')?.click()");
      c.ok(await waitCanvas("document.querySelector('.cv-zoom-val')?.textContent.trim() === '100%'", 30), '点击缩小后未回到 100%');
      // 新建资料卡
      await evalJs(cdp, "document.querySelector('.cv-add-note')?.click()");
      c.ok(await waitCanvas("Boolean(document.querySelector('.cv-note-modal'))", 30), '点击「新建资料卡」后未出现资料卡弹层');
      const filled = await evalJs(
        cdp,
        `(() => {
          const setVal = (sel, value) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
            desc.set.call(el, value);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          };
          const okTitle = setVal('.cv-note-modal .cv-note-title-input', ${JSON.stringify(noteTitle)});
          const okBody = setVal('.cv-note-modal .cv-note-body-input', ${JSON.stringify(noteBody)});
          const okLink = setVal('.cv-note-modal .cv-note-link-input', ${JSON.stringify(noteLink)});
          document.querySelector('.cv-note-modal .cv-swatch[data-color="amber"]')?.click();
          return { okTitle, okBody, okLink };
        })()`,
      );
      c.ok(filled?.okTitle && filled?.okBody && filled?.okLink, `资料卡表单未全部填入：${JSON.stringify(filled)}`);
      await delay(120);
      await evalJs(cdp, "document.querySelector('.cv-note-modal .cv-note-save')?.click()");
      const created = await waitCanvas(
        `!document.querySelector('.cv-note-modal') && document.querySelectorAll('.cv-world .cv-node--note').length === ${Number(before?.notes?.length ?? 0) + 1}`,
      );
      c.ok(created, '保存资料卡后弹层未关闭或画布上的资料卡数量未 +1');
      const afterCreate = created ? await readCanvas() : null;
      const createdNotes = (afterCreate?.notes ?? []).filter((n) => n.title === noteTitle);
      c.eq(createdNotes.length, 1, '画布上出现新建的资料卡');
      c.ok((createdNotes[0]?.cls ?? '').includes('cv-note-amber'), `资料卡应使用所选琥珀色，实际 class=${createdNotes[0]?.cls}`);
      c.ok((createdNotes[0]?.badge ?? '').includes('资料卡'), `资料卡应显示「资料卡」徽标，实际 ${JSON.stringify(createdNotes[0]?.badge)}`);
      c.ok((createdNotes[0]?.text ?? '').includes(noteBody), '资料卡应显示说明文字');
      c.ok((createdNotes[0]?.link ?? '') === noteLink, `资料卡应展示资料链接，实际 ${JSON.stringify(createdNotes[0]?.link)}`);
      c.ok(/^已保存 \d{2}:\d{2}:\d{2}$/.test(afterCreate?.save ?? ''), `创建资料卡后保存状态应为「已保存 HH:MM:SS」，实际 ${JSON.stringify(afterCreate?.save)}`);
      const noteId = createdNotes[0]?.id;
      c.ok(Boolean(noteId), '新建资料卡应有节点 id');
      // 刷新后资料卡仍在（服务端持久化）
      await freshNavigate(canvasPath);
      c.ok(
        await waitCanvas(
          `Boolean(document.querySelector('.cv-world .cv-node[data-node-id=' + JSON.stringify(${JSON.stringify(noteId)}) + ']')) && document.querySelectorAll('.cv-world .cv-node--note').length === ${Number(before?.notes?.length ?? 0) + 1}`,
        ),
        '刷新页面后新建的资料卡未从服务端恢复',
      );
      // 删除资料卡（确认弹层）
      await evalJs(
        cdp,
        `(() => { const n = document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(noteId)} + '"]'); n?.querySelector('.cv-delete-note')?.click(); })()`,
      );
      c.ok(await waitCanvas("Boolean(document.querySelector('.cv-confirm-modal'))", 30), '删除资料卡未弹出确认框');
      const noteConfirm = await evalJs(
        cdp,
        `(() => ({ title: document.querySelector('.cv-confirm-modal .cv-modal-title')?.textContent.trim() || '', text: document.querySelector('.cv-confirm-modal .cv-confirm-text')?.textContent.replace(/\\s+/g, ' ').trim() || '' }))()`,
      );
      c.eq(noteConfirm?.title, '删除这张资料卡？', '资料卡删除确认标题');
      c.ok((noteConfirm?.text ?? '').includes(noteTitle) && (noteConfirm?.text ?? '').includes('不会影响任何工作事项'), `资料卡删除确认说明不完整：${noteConfirm?.text}`);
      await evalJs(cdp, "document.querySelector('.cv-confirm-modal .cv-confirm-ok')?.click()");
      c.ok(
        await waitCanvas(
          `!document.querySelector('.cv-confirm-modal') && !document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(noteId)} + '"]') && document.querySelectorAll('.cv-world .cv-node--note').length === ${Number(before?.notes?.length ?? 0)}`,
        ),
        '确认后资料卡未从画布移除',
      );
      // 从未上画布托盘放入一个工作事项
      const beforeIds = (before?.nodes ?? []).map((n) => n.id);
      await evalJs(cdp, "document.querySelector('.cv-tray-chip')?.click()");
      const placed = await waitCanvas(`document.querySelectorAll('.cv-world .cv-node').length === ${(before?.nodes?.length ?? 0) + 1} && document.querySelectorAll('.cv-world .cv-node--item').length === ${(before?.nodes ?? []).filter((n) => n.kind === 'item').length + 1}`);
      c.ok(placed, '点击托盘中的工作事项后画布未新增事项节点');
      const afterPlace = placed ? await readCanvas() : null;
      const placedNode = (afterPlace?.nodes ?? []).find((n) => !beforeIds.includes(n.id));
      c.ok(Boolean(placedNode?.id), '应能识别新放入的事项节点 id');
      c.eq(afterPlace?.tray, Number(before?.tray ?? 0) - 1, '放入后未上画布托盘数量应 -1');
      c.eq(afterPlace?.nodes?.filter((n) => n.kind === 'note').length, Number(before?.notes?.length ?? 0), '放入事项不应改变资料卡数量');
      const placedItem = await evalJs(
        cdp,
        `(() => { const n = document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode?.id ?? '')} + '"]'); return { text: n?.textContent.replace(/\\s+/g, ' ').trim() || '', hasStatus: Boolean(n?.querySelector('.pill')), hasOwner: Boolean(n?.querySelector('.cv-owner')), code: n?.querySelector('.cv-code')?.textContent.trim() || '' }; })()`,
      );
      c.ok(Boolean(placedItem?.code) && placedItem?.hasStatus && placedItem?.hasOwner, `放入的事项节点应实时展示编号/状态/负责人：${JSON.stringify(placedItem)}`);
      // 真实鼠标拖动该事项节点
      const dragRect = await evalJs(
        cdp,
        `(() => { const n = document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode?.id ?? '')} + '"]'); if (!n) return null; n.scrollIntoView({ block: 'center', inline: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + Math.min(120, r.width / 2), y: r.top + 20, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()`,
      );
      c.ok(Boolean(dragRect && dragRect.w > 100 && dragRect.y > 0 && dragRect.y < dragRect.vh), `放置的事项节点不在可视区域内，无法拖动：${JSON.stringify(dragRect)}`);
      if (dragRect) {
        const sx = Math.round(dragRect.x);
        const sy = Math.round(dragRect.y);
        const dx = 96;
        const dy = 64;
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy, button: 'none', buttons: 0 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 8; i++) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx + Math.round((dx * i) / 8), y: sy + Math.round((dy * i) / 8), button: 'left', buttons: 1 });
          await delay(30);
        }
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sx + dx, y: sy + dy, button: 'left', buttons: 0, clickCount: 1 });
        const moved = await waitCanvas(
          `(() => { const n = document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode.id)} + '"]'); return Boolean(n) && (Number(n.dataset.x) !== ${Number(placedNode.x)} || Number(n.dataset.y) !== ${Number(placedNode.y)}); })()`,
          50,
        );
        c.ok(moved, `真实鼠标拖动后节点 data-x/data-y 未变化（原 ${placedNode?.x},${placedNode?.y}）`);
        const dragged = moved ? await readCanvas() : null;
        const movedNode = (dragged?.nodes ?? []).find((n) => n.id === placedNode.id);
        c.ok(Math.abs((movedNode?.x ?? 0) - (Number(placedNode.x) + dx)) <= 3 && Math.abs((movedNode?.y ?? 0) - (Number(placedNode.y) + dy)) <= 3, `拖动位移应约为 +${dx},+${dy}（缩放 100%）：原 ${placedNode.x},${placedNode.y} → ${movedNode?.x},${movedNode?.y}`);
        // 等待服务端持久化坐标与 DOM 一致
        let persisted = false;
        for (let i = 0; i < 60; i++) {
          persisted = await evalJs(
            cdp,
            `(async () => { const r = await fetch('/api/projects/${pid}/canvas', { credentials: 'include' }); if (!r.ok) return false; const j = await r.json(); const s = (j.nodes || []).find((n) => n.id === ${JSON.stringify(placedNode.id)}); return Boolean(s) && s.x === ${Number(movedNode?.x)} && s.y === ${Number(movedNode?.y)} && s.kind === 'item'; })()`,
          ).catch(() => false);
          if (persisted) break;
          await delay(120);
        }
        c.ok(persisted, '拖动后服务端 /canvas 返回的节点坐标与页面不一致（未落库）');
        await delay(200);
        const savedUi = await evalJs(cdp, "({ save: document.querySelector('.cv-save')?.textContent.replace(/\\s+/g, ' ').trim() || '', toast: document.querySelector('.toast, .app-toast')?.textContent || '' })");
        c.ok(/^已保存 \d{2}:\d{2}:\d{2}$/.test(savedUi?.save ?? '') && !(savedUi?.save ?? '').includes('失败'), `拖动保存后状态应为已保存，实际 ${JSON.stringify(savedUi?.save)}`);
        // 刷新后拖动坐标与服务端一致
        await freshNavigate(canvasPath);
        const restored = await waitCanvas(`Boolean(document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode.id)} + '"]')) && document.querySelectorAll('.cv-world .cv-node').length === ${(before?.nodes?.length ?? 0) + 1}`);
        c.ok(restored, '刷新后放入的事项节点未从服务端恢复');
        const afterReload = restored ? await readCanvas() : null;
        const reloadedNode = (afterReload?.nodes ?? []).find((n) => n.id === placedNode.id);
        c.eq(JSON.stringify(reloadedNode ? { x: reloadedNode.x, y: reloadedNode.y } : null), JSON.stringify(movedNode ? { x: movedNode.x, y: movedNode.y } : null), '刷新后保留拖动后的坐标');
        c.eq(afterReload?.tray, Number(before?.tray ?? 0) - 1, '刷新后未上画布托盘数量保持 -1');
        // 移出事项节点（仅移出展示，不删除事项）
        await evalJs(cdp, `(() => { const n = document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode.id)} + '"]'); n?.querySelector('.cv-remove-item')?.click(); })()`);
        c.ok(await waitCanvas("Boolean(document.querySelector('.cv-confirm-modal'))", 30), '移出事项未弹出确认框');
        const itemConfirm = await evalJs(
          cdp,
          `(() => ({ title: document.querySelector('.cv-confirm-modal .cv-modal-title')?.textContent.trim() || '', text: document.querySelector('.cv-confirm-modal .cv-confirm-text')?.textContent.replace(/\\s+/g, ' ').trim() || '' }))()`,
        );
        c.eq(itemConfirm?.title, '从画布移出这个事项？', '移出事项确认标题');
        c.ok((itemConfirm?.text ?? '').includes('重新放入') && (itemConfirm?.text ?? '').includes('不会'), `移出确认说明应强调可重新放入且不删事项：${itemConfirm?.text}`);
        await evalJs(cdp, "document.querySelector('.cv-confirm-modal .cv-confirm-ok')?.click()");
        c.ok(
          await waitCanvas(`!document.querySelector('.cv-confirm-modal') && !document.querySelector('.cv-world .cv-node[data-node-id="' + ${JSON.stringify(placedNode.id)} + '"]') && document.querySelectorAll('.cv-world .cv-node').length === ${before?.nodes?.length ?? 0} && document.querySelectorAll('.cv-tray-chip').length === ${Number(before?.tray ?? 0)}`),
          '移出后画布节点数/托盘数量未恢复为初始值',
        );
        const itemStill = await evalJs(cdp, `(async () => { const r = await fetch('/api/items/${encodeURIComponent(placedItem?.code || '')}', { credentials: 'include' }); return r.status; })()`).catch(() => 0);
        c.eq(itemStill, 200, '移出画布后工作事项本身仍应存在（/api/items/{code} = 200）');
        const f = await readCanvas();
        c.eq(f.nodes.length, before?.nodes?.length, '场景结束时画布节点数恢复初始值');
        c.eq(f.notes.length, before?.notes?.length, '场景结束时资料卡数量恢复初始值');
      }
      const failures = [...new Set([...collectorFailures(collector), ...(await readWindowErrors()).filter(Boolean).map((text) => `DOM 错误事件：${text}`)])];
      c.eq(failures.length, 0, `自由画布运行时错误：${failures.join(' | ')}`);
      c.note(`画布 /project/${pid}/canvas：初始 ${before?.nodes?.length ?? 0} 节点 / 托盘 ${before?.tray ?? 0} 项；资料卡「${noteTitle}」新建（琥珀色+链接）→ 刷新保留 → 删除；放入事项节点 ${placedNode?.code ?? ''} (${placedNode?.id ?? '-'}) 坐标 ${placedNode?.x},${placedNode?.y} → 鼠标拖动并落库 → 刷新保留 → 移出并恢复托盘；缩放 100%→110%→100%`);
    });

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
      // 匿名访问旧入口 /index 同样被守卫送往登录页
      await freshNavigate('/index');
      const idxGuard = await waitForProbe(cdp, (probe) => probe.path === '#/login' && probe.h1s.length >= 1, { timeoutMs: 12_000, intervalMs: 150 });
      await delay(300);
      const probeIdx = await readProbe();
      c.ok(Boolean(idxGuard.ok) && probeIdx?.path === '#/login', `未登录访问 /index 未跳转到 /login：实际 hash=${probeIdx?.hash ?? '?'}`);
      c.ok(String(probeIdx?.hash ?? '').includes('redirect='), `匿名 /index 跳转地址应带 redirect 参数：${probeIdx?.hash ?? '?'}`);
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

    // --- 设置页与顶栏入口：主题切换、帮助弹窗、头像菜单、就地全局搜索 ---
    await runCheck(G, 'UI-SETTINGS', '设置页与顶栏入口：5 套主题即时切换并同步 URL；帮助弹窗可开可关；头像菜单可进设置；点击搜索栏或 Ctrl+K 就地打开搜索并聚焦', async (c) => {
      if (!loginSucceeded) {
        c.fail(`前置页面登录未成功，无法验证设置页：${loginFailure}`);
        return;
      }
      const collector = resetCollector('UI-SETTINGS', { allowAuthProbe: false });
      await freshNavigate('/settings');
      const waiter = await waitForProbe(cdp, (p) => p.ready === 'complete' && p.path === '#/settings' && p.h1s.length >= 1, { timeoutMs: 15_000, intervalMs: 150 });
      await delay(700);
      const probe = await readProbe();
      c.ok(Boolean(waiter.ok), `访问 /settings 未渲染：hash=${probe?.hash ?? '?'} h1=${JSON.stringify(probe?.h1s ?? [])}`);
      c.ok((probe?.h1s ?? []).includes('设置'), `设置页主标题应为「设置」，实际 ${JSON.stringify(probe?.h1s ?? [])}`);
      const themes = await evalJs(cdp, "Array.from(document.querySelectorAll('.theme-card')).map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())");
      c.eq(Array.isArray(themes) ? themes.length : 0, 5, `设置页应渲染 5 张主题卡片，实际 ${JSON.stringify(themes)}`);

      // 切到「纸张」：令牌、本地存储、html[data-theme]、URL 同步
      await evalJs(cdp, `(() => { const b = [...document.querySelectorAll('.theme-card')].find((el) => el.innerText.includes('纸张')); b && b.click(); return Boolean(b); })()`);
      await delay(450);
      const picked = await evalJs(cdp, `({ theme: localStorage.getItem('hesio-theme'), attr: document.documentElement.getAttribute('data-theme'), search: location.search, bg: getComputedStyle(document.body).backgroundColor, active: document.querySelector('.theme-card.is-active .tc-name')?.textContent })`);
      c.eq(picked?.theme, 'paper', '选择「纸张」后 localStorage 主题');
      c.eq(picked?.attr, 'paper', '选择「纸张」后 html[data-theme]');
      c.ok(String(picked?.search ?? '').includes('theme=paper'), `地址栏应带 theme=paper：${picked?.search ?? ''}`);
      c.eq(picked?.active, '纸张', '激活的主题卡片');
      c.eq(picked?.bg, 'rgb(243, 241, 236)', '纸张主题页面背景色');
      // 恢复默认主题「工单板」
      await evalJs(cdp, `(() => { const b = [...document.querySelectorAll('.theme-card')].find((el) => el.innerText.includes('工单板')); b && b.click(); return Boolean(b); })()`);
      await delay(350);
      const restored = await evalJs(cdp, `({ theme: localStorage.getItem('hesio-theme'), attr: document.documentElement.getAttribute('data-theme') })`);
      c.eq(restored?.theme, 'ledger', '恢复默认主题后 localStorage');

      // 帮助弹窗：点击顶栏「帮助」打开，Esc 关闭
      await evalJs(cdp, "document.querySelector('button[aria-label=\"帮助\"]')?.click()");
      await delay(450);
      const helpText = await evalJs(cdp, "document.querySelector('.help')?.innerText ?? ''");
      c.ok(/帮助与快捷键/.test(helpText), `点击顶栏帮助未弹出帮助弹窗（文本前 60 字：${helpText.slice(0, 60)}）`);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await delay(350);
      c.eq(await evalJs(cdp, "Boolean(document.querySelector('.help'))"), false, 'Esc 后帮助弹窗应关闭');

      // 头像菜单 → 外观与主题 → 回到设置页
      await evalJs(cdp, "document.querySelector('.me')?.click()");
      await delay(350);
      const menu = await evalJs(cdp, "Array.from(document.querySelectorAll('.mm-item')).map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())");
      c.ok(Array.isArray(menu) && menu.some((t) => t.includes('外观与主题')) && menu.some((t) => t.includes('退出登录')), `头像菜单项不完整：${JSON.stringify(menu)}`);
      await evalJs(cdp, `(() => { const b = [...document.querySelectorAll('.mm-item')].find((el) => el.innerText.includes('外观与主题')); b && b.click(); return Boolean(b); })()`);
      await delay(500);
      const afterMenu = await readProbe();
      c.ok(String(afterMenu?.hash ?? '').includes('#/settings'), `点击「外观与主题」应进入设置页：hash=${afterMenu?.hash ?? '?'}`);

      // Ctrl+K 在设置页就地打开全局搜索浮层并聚焦输入框，不离开当前页面
      await evalJs(cdp, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))");
      let gsAfterK = null;
      for (let i = 0; i < 40; i += 1) {
        gsAfterK = await evalJs(cdp, "({ open: Boolean(document.querySelector('.gs-panel')), path: location.hash.split('?')[0], cls: String(document.activeElement?.className ?? ''), tag: String(document.activeElement?.tagName ?? '') })");
        if (gsAfterK?.open && gsAfterK?.tag === 'INPUT' && gsAfterK?.cls.includes('gs-input')) break;
        await delay(100);
      }
      c.ok(Boolean(gsAfterK?.open), 'Ctrl+K 未打开全局搜索浮层');
      c.eq(gsAfterK?.path, '#/settings', `Ctrl+K 不应离开当前页面：hash=${gsAfterK?.path ?? '?'}`);
      c.ok(gsAfterK?.tag === 'INPUT' && String(gsAfterK?.cls).includes('gs-input'), `Ctrl+K 后全局搜索输入框未获焦：${JSON.stringify(gsAfterK)}`);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await delay(300);
      const gsAfterEsc = await evalJs(cdp, "({ open: Boolean(document.querySelector('.gs-panel')), path: location.hash.split('?')[0] })");
      c.ok(!gsAfterEsc?.open && gsAfterEsc?.path === '#/settings', `Esc 应仅关闭搜索浮层并留在设置页：${JSON.stringify(gsAfterEsc)}`);

      // 鼠标点击顶部搜索栏：与快捷键相同，就地打开并自动聚焦
      await evalJs(cdp, "document.querySelector('.topbar button.search')?.click()");
      let gsAfterClick = null;
      for (let i = 0; i < 40; i += 1) {
        gsAfterClick = await evalJs(cdp, "({ open: Boolean(document.querySelector('.gs-panel')), path: location.hash.split('?')[0], cls: String(document.activeElement?.className ?? ''), tag: String(document.activeElement?.tagName ?? '') })");
        if (gsAfterClick?.open && gsAfterClick?.tag === 'INPUT' && gsAfterClick?.cls.includes('gs-input')) break;
        await delay(100);
      }
      c.ok(Boolean(gsAfterClick?.open), '点击顶栏搜索栏未打开全局搜索浮层');
      c.eq(gsAfterClick?.path, '#/settings', `点击顶栏搜索栏不应跳转到通知页：hash=${gsAfterClick?.path ?? '?'}`);
      c.ok(gsAfterClick?.tag === 'INPUT' && String(gsAfterClick?.cls).includes('gs-input'), `点击顶栏搜索栏后输入框未获焦：${JSON.stringify(gsAfterClick)}`);
      await evalJs(cdp, "document.querySelector('.gs-close')?.click()");
      await delay(250);

      const failures = [...new Set([...collectorFailures(collector), ...(await readWindowErrors()).filter(Boolean).map((text) => `DOM 错误事件：${text}`)])];
      c.eq(failures.length, 0, `设置页与顶栏交互运行时错误：${failures.slice(0, 6).join(' | ')}`);
      c.note(`主题卡片 ${themes?.length ?? 0} 张；纸张→theme=${picked?.theme}、attr=${picked?.attr}、bg=${picked?.bg}、active=${picked?.active}、search=${picked?.search}；恢复默认→${restored?.theme}；帮助弹窗 ${helpText.length} 字，Esc 已关闭；头像菜单项 ${JSON.stringify(menu)} → hash=${afterMenu?.hash}；Ctrl+K 就地打开浮层 ${JSON.stringify(gsAfterK)}，Esc 关闭后 ${JSON.stringify(gsAfterEsc)}；点击搜索栏 ${JSON.stringify(gsAfterClick)}`);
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
