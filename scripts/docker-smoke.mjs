#!/usr/bin/env node
/**
 * Docker 部署端到端冒烟检查（只用 Node 内置 fetch，无第三方依赖）。
 *
 *   node scripts/docker-smoke.mjs
 *   node scripts/docker-smoke.mjs --url http://127.0.0.1:18080
 *
 * 通过 Nginx 同源入口验证：健康检查、SPA 回退与缓存头、注册会话、建项目/事项、
 * SSE 就绪事件、真实附件上传下载（含中文文件名、鉴权与响应头）。
 * 注意：会在目标实例创建一个随机验收账号、一个项目及一条测试成果附件。
 */
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
let base = process.env.HESIO_URL || 'http://127.0.0.1:18080';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--url') base = args[++i];
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log('用法：node scripts/docker-smoke.mjs [--url http://127.0.0.1:18080]');
    process.exit(0);
  } else {
    console.error(`未知参数：${args[i]}`);
    process.exit(2);
  }
}
base = base.replace(/\/+$/, '');
const timeout = 20000;
let failed = 0;

function check(condition, label, detail = '') {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!condition) failed += 1;
  return condition;
}

async function request(path, { method = 'GET', cookie = '', json, form, headers = {}, signal } = {}) {
  const finalHeaders = { accept: '*/*', ...headers };
  if (cookie) finalHeaders.cookie = cookie;
  let body;
  if (json !== undefined) {
    finalHeaders['content-type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers: finalHeaders,
    body,
    redirect: 'manual',
    signal: signal || AbortSignal.timeout(timeout),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  const text = buffer.toString('utf8');
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* 非 JSON 响应 */ }
  return { status: response.status, headers: response.headers, buffer, text, json: parsed };
}

const stamp = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const username = `dsmoke_${stamp}`.slice(0, 32);
const password = `Dk!7${randomBytes(8).toString('hex')}`;
const key = `DK${randomBytes(3).toString('hex').toUpperCase()}`;
let cookie = '';
let projectId = '';
let itemId = '';
let deliverableId = '';
let proof = null;

try {
  console.log(`目标：${base}`);

  // 1. 静态站点、SPA 回退、哈希资源，以及 Nginx 反代到的后端健康检查。
  const index = await request('/');
  check(index.status === 200 && index.headers.get('content-type')?.includes('text/html'),
    'GET / 返回前端入口页', `→ ${index.status}`);
  check(index.text.includes('<div id="app"></div>') && /src="\/assets\/index-[^"]+\.js"/.test(index.text),
    '入口页内容完整');
  check(index.headers.get('cache-control')?.includes('no-cache') && index.headers.get('x-content-type-options') === 'nosniff',
    '入口页 no-cache 且 nosniff');
  const spa = await request('/projects/docker-smoke-route');
  check(spa.status === 200 && spa.text === index.text, '深层 SPA 路由回退到入口页', `→ ${spa.status}`);
  const assetPath = index.text.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
  if (!assetPath) {
    check(false, '解析前端构建资源路径');
  } else {
    const asset = await request(assetPath);
    check(asset.status === 200 && asset.headers.get('cache-control')?.includes('immutable')
      && asset.headers.get('cache-control')?.includes('max-age='),
    `GET ${assetPath} 返回长期缓存资源`, `→ ${asset.status}`);
  }
  const health = await request('/api/health', { headers: { accept: 'application/json' } });
  check(health.status === 200 && health.json?.ok === true && health.json?.version === '1.0.0',
    'Nginx 反代 /api/health 到 Spring Boot', `→ ${health.status} ${health.text.trim()}`);
  check(health.headers.get('x-content-type-options') === 'nosniff', 'API 响应保留安全头');

  // 2. 通过同源入口完成真实注册，并检查未登录保护。
  const anonymous = await request('/api/projects');
  check(anonymous.status === 401, '未登录 GET /api/projects 返回 401', `→ ${anonymous.status}`);
  const registration = await request('/api/auth/register', {
    method: 'POST',
    json: { username, name: `容器验收员${stamp.slice(-2)}`, password },
  });
  const setCookies = registration.headers.getSetCookie?.() ?? [];
  cookie = setCookies
    .map((entry) => entry.split(';')[0])
    .filter(Boolean)
    .join('; ');
  check(registration.status === 201 && registration.json?.user?.username === username,
    'POST /api/auth/register 创建账号', `→ ${registration.status}`);
  check(cookie.includes('hesio_session=') && setCookies.some((entry) => /;\s*HttpOnly\b/i.test(entry)),
    '会话 Cookie 经 Nginx 下发并带 HttpOnly', `→ ${cookie.split(';')[0].split('=')[0] || '缺失'}`);
  const me = await request('/api/auth/me', { cookie });
  check(me.status === 200 && me.json?.user?.username === username,
    '带会话 GET /api/auth/me', `→ ${me.status}`);

  // 3. 写业务数据，随后用事件流、上传和下载覆盖容器内外的完整链路。
  const createdProject = await request('/api/projects', {
    method: 'POST',
    cookie,
    json: { key, name: `Docker 封装验收 ${stamp}`, goal: '验证容器部署下的核心读写、鉴权与附件持久化', stages: ['执行', '完成'] },
  });
  projectId = createdProject.json?.id ? String(createdProject.json.id) : '';
  check(createdProject.status === 201 && Boolean(projectId),
    '创建项目（中文名称）', `→ ${createdProject.status} id=${projectId || '?'}`);
  if (!projectId) throw new Error('未取得项目 id，停止后续写入');

  const createdItem = await request(`/api/projects/${encodeURIComponent(projectId)}/items`, {
    method: 'POST',
    cookie,
    json: {
      title: '验证成果上传与实时通知',
      type: 'task',
      description: '由 docker-smoke 自动创建，可删除。',
      acceptance: [{ text: '附件上传后可鉴权下载且字节一致', done: false }],
    },
  });
  itemId = createdItem.json?.id ? String(createdItem.json.id) : '';
  check(createdItem.status === 201 && Boolean(itemId),
    '项目内创建事项', `→ ${createdItem.status} id=${itemId || '?'} ${itemId ? '' : createdItem.text}`);
  if (!itemId) throw new Error('未取得事项 id，停止后续写入');

  // SSE 需要持续连接，单独处理流式读取并主动关闭，不能等整段响应结束。
  const controller = new AbortController();
  const sseTimer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${base}/api/notifications/events`, {
      headers: { cookie, accept: 'text/event-stream' },
      signal: controller.signal,
    });
    check(response.status === 200 && response.headers.get('content-type')?.includes('text/event-stream'),
      'GET /api/notifications/events 建立 SSE 流', `→ ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!/event:\s*ready/.test(received) && received.length < 8192) {
      const { done, value } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    check(/event:\s*ready/.test(received), 'SSE 在超时前收到 ready 事件');
    await reader.cancel().catch(() => {});
  } catch (error) {
    check(false, 'SSE ready 事件', String(error?.message || error));
  } finally {
    clearTimeout(sseTimer);
    controller.abort();
  }

  proof = Buffer.from(`Hesio Docker proof ${stamp}\n中文附件内容逐字节校验\n`, 'utf8');
  const form = new FormData();
  form.append('name', '容器验收附件');
  form.append('notes', '经 Nginx 上传，下载后核对字节与文件名');
  form.append('file', new Blob([proof], { type: 'text/plain' }), '容器验收 中文附件.txt');
  const upload = await request(`/api/items/${encodeURIComponent(itemId)}/deliverables/upload`, {
    method: 'POST', cookie, form, signal: AbortSignal.timeout(60000),
  });
  deliverableId = upload.json?.id ? String(upload.json.id) : '';
  check(upload.status === 201 && Boolean(deliverableId),
    '经 Nginx multipart 上传成果附件', `→ ${upload.status} id=${deliverableId || '?'}`);
  check(upload.json?.hasFile === true && upload.json?.fileName === '容器验收 中文附件.txt'
    && Number(upload.json?.fileSize) === proof.length,
  '上传响应保留中文原名与精确字节数', `→ ${upload.json?.fileName || '?'} ${upload.json?.fileSize ?? '?'} B`);
  if (!deliverableId) throw new Error('未取得交付物 id，停止下载检查');

  const download = await request(`/api/deliverables/${encodeURIComponent(deliverableId)}/file`, { cookie });
  check(download.status === 200 && proof.equals(download.buffer),
    '下载附件与上传内容逐字节一致', `→ ${download.status} ${download.buffer.length} B`);
  const disposition = download.headers.get('content-disposition') || '';
  let decodedName = '';
  try { decodedName = decodeURIComponent(disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1] || ''); } catch { /* 保持空 */ }
  check(/^attachment\b/i.test(disposition) && decodedName === '容器验收 中文附件.txt',
    'Content-Disposition 以附件形式返回并保留中文名');
  const downloadHeadersOk = download.headers.get('content-type')?.startsWith('application/octet-stream')
    && download.headers.get('x-content-type-options') === 'nosniff'
    && (download.headers.get('cache-control') || '').includes('no-store');
  check(downloadHeadersOk, '下载响应头为 octet-stream / nosniff / no-store',
    downloadHeadersOk ? '' : `→ ${JSON.stringify(Object.fromEntries(download.headers.entries()))}`);
  const anonymousDownload = await request(`/api/deliverables/${encodeURIComponent(deliverableId)}/file`);
  check(anonymousDownload.status === 401, '匿名下载附件被拒绝（401）', `→ ${anonymousDownload.status}`);

  console.log(`验收数据：username=${username} projectId=${projectId} itemId=${itemId} deliverableId=${deliverableId}`);
} catch (error) {
  check(false, '冒烟流程执行', String(error?.stack || error));
}

console.log(failed ? `\n结果：${failed} 项失败` : '\n结果：全部通过');
process.exit(failed ? 1 : 0);
