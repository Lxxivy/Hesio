// 第 10 轮真实浏览器回归：审计动作筛选（含取消/重开）、本地日期筛选、
// 当前页 / 全量筛选 CSV 下载，以及普通成员直访时的错误态。
import path from 'node:path'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'AuditUi@12345'
const SERVER_HEADER = ['记录ID', '时间（UTC）', '操作人', '操作类型', '动作代码', '对象类型', '对象ID', '对象', '项目ID', '来源IP', '详情']
const PAGE_HEADER = ['时间', '操作人', '操作', '对象', '项目', '来源 IP', '详情']
const OPTION_LABELS = ['全部操作', '新建', '更新', '删除', '验收通过', '验收驳回', '审批通过', '登记阻塞', '取消事项', '重开事项', '归档', '登录', '登出']
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

function parseCsv(raw) {
  let text = String(raw ?? '')
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell); cell = ''
    } else if (ch === '\r') {
      // CRLF：换行由 \n 负责消费
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

export async function runAuditUiChecks() {
  const webBase = String(S.webBase ?? ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-AUDIT', '第 10 轮审计筛选/导出真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-AUDIT', '第 10 轮审计筛选/导出真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'audit-ui')
  const downloadDir = path.join(scratch, 'downloads')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(downloadDir, { recursive: true })

  const owner = makeSession('ui-audit-owner')
  const viewer = makeSession('ui-audit-viewer')
  const fx = { pid: '', key: '', ownerUser: null, viewerUser: null, item: null, title: '' }
  let chrome = null
  let cdp = null
  let navSeq = 0
  const errors = []

  await runCheck(G, 'UI-AUDIT', 'owner 打开操作审计：12 类动作选项含取消/重开，真实筛选仅显示匹配动作；本地日期边界正确；导出本页仅当前页、导出全部筛选结果跨页且为带 BOM 的完整 CSV；viewer 直访只看到无权错误且导出禁用', async (c) => {
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `aui_${key}_${STAMP}`, name: label, password: PASSWORD, email: `aui_${key}_${STAMP}@e2e.local`,
      })
      if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json.user
    }
    fx.ownerUser = await register(owner, 'o', `审计界面负责人${STAMP}`)
    fx.viewerUser = await register(viewer, 'v', `审计界面访客${STAMP}`)
    fx.key = `au${STAMP}`
    fx.title = `审计界面事项-${STAMP}`
    const projectRes = await api(owner, 'POST', '/projects', {
      name: `审计界面回归-${STAMP}`, goal: '验证真实浏览器的审计筛选、时区边界与 CSV 下载', key: fx.key,
    })
    if (projectRes.status !== 201) throw new Error(`创建审计项目失败 HTTP ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
    fx.pid = projectRes.json.id
    const memberRes = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.viewerUser.id, role: 'viewer' })
    if (memberRes.status !== 201) throw new Error(`添加 viewer 失败 HTTP ${memberRes.status}`)
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    const stageId = stages.json?.items?.[0]?.id
    if (!stageId) throw new Error('审计回归项目缺少默认阶段')
    const created = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId, type: 'task', title: fx.title, description: '审计界面回归夹具',
      ownerId: fx.ownerUser.id, reviewerId: fx.ownerUser.id, dueDate: '2027-08-20',
      acceptance: [{ text: '审计界面回归验收项', done: false }],
    })
    if (created.status !== 201) throw new Error(`创建审计事项失败 HTTP ${created.status} ${created.text.slice(0, 200)}`)
    fx.item = created.json

    // 24 次更新使 total 超过默认 pageSize=20，才能区分“本页导出”和“全部筛选结果”。
    for (let i = 1; i <= 24; i++) {
      const patched = await api(owner, 'PATCH', `/items/${fx.item.id}`, { description: `审计导出分页样本 ${i} / ${STAMP}` })
      if (patched.status !== 200) throw new Error(`生成第 ${i} 条 update 审计失败 HTTP ${patched.status}`)
    }
    const cancelled = await api(owner, 'POST', `/items/${fx.item.id}/cancel`, { reason: '审计界面回归：产生取消动作' })
    if (cancelled.status !== 200) throw new Error(`取消事项失败 HTTP ${cancelled.status}`)
    // 只有已完成事项可以重开；用第二个事项走 doing → review → done → reopen 产生 reopen 审计。
    const doneCreated = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId, type: 'task', title: `审计界面重开夹具-${STAMP}`, description: '用于产生 reopen 审计',
      ownerId: fx.ownerUser.id, reviewerId: fx.ownerUser.id, dueDate: '2027-08-21',
      acceptance: [{ text: '重开夹具验收项', done: false }],
    })
    if (doneCreated.status !== 201) throw new Error(`创建重开审计事项失败 HTTP ${doneCreated.status} ${doneCreated.text.slice(0, 200)}`)
    for (const status of ['doing', 'review', 'done']) {
      const moved = await api(owner, 'PATCH', `/items/${doneCreated.json.id}`, { status })
      if (moved.status !== 200) throw new Error(`重开夹具推进到 ${status} 失败 HTTP ${moved.status} ${moved.text.slice(0, 200)}`)
    }
    const reopened = await api(owner, 'POST', `/items/${doneCreated.json.id}/reopen`, { reason: '审计界面回归：产生重开动作' })
    if (reopened.status !== 200) throw new Error(`重开事项失败 HTTP ${reopened.status} ${reopened.text.slice(0, 200)}`)

    const debugPort = await getFreePort()
    chrome = await launchChrome(debugPort, path.join(scratch, `chrome-${STAMP}`))
    cdp = await Cdp.connect(debugPort)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
    try { await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' }) } catch { /* 若版本不支持，沿用系统时区 */ }
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    try { await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true }) } catch { /* 老版本无 Browser 域 */ }
    cdp.on((message) => {
      if (message.method === 'Runtime.exceptionThrown') {
        const d = message.params?.exceptionDetails
        errors.push(String(d?.exception?.description ?? d?.text ?? 'exception'))
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        errors.push((message.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
      }
    })
    const js = (expr) => evalJs(cdp, expr)
    const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
    const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
    async function waitFor(expr, timeoutMs = 15000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        try { if (await js(expr)) return true } catch { /* 页面跳转期间重试 */ }
        await delay(110)
      }
      return false
    }
    async function shot(name) {
      await delay(180)
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const file = path.join(shotsDir, `audit-ui-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    const setInput = (selector, value) => js(`(() => {
      const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    const setSelectAt = (selector, index, value) => js(`(() => {
      const el=document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!el) return 'missing';
      el.value=${JSON.stringify(value)};
      if (el.value !== ${JSON.stringify(value)}) return 'no-option:'+el.value;
      el.dispatchEvent(new Event('change', { bubbles: true })); return el.value })()`)
    const clickButton = (scope, label) => js(`(() => {
      const root=document.querySelector(${JSON.stringify(scope)}); if (!root) return false;
      const b=[...root.querySelectorAll('button')].find(el => el.innerText.replace(/\\s+/g,' ').trim() === ${JSON.stringify(label)} && !el.disabled);
      if (!b) return false; b.click(); return true;
    })()`)
    const setSessionCookie = async (session) => {
      const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
      if (!value) throw new Error('会话未携带 hesio_session')
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
    }
    const acts = () => js("[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim())")
    const openAudit = async (session, label) => {
      await setSessionCookie(session)
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=audit-${STAMP}-${++navSeq}#/audit?project=${encodeURIComponent(fx.pid)}` })
      const ready = await waitFor(`document.querySelector('.page-title')?.innerText.trim() === '操作审计与项目归档' && !document.querySelector('.table-panel .state-panel') && document.querySelectorAll('.table-panel .tbody .td-act').length > 0`, 18000)
      if (!ready) throw new Error(`${label} 审计页未加载：hash=${await js('location.hash')} body=${(await text('.page')).slice(0, 300)}`)
    }
    const clearDownloads = () => {
      for (const name of readdirSync(downloadDir)) rmSync(path.join(downloadDir, name), { recursive: true, force: true })
    }
    async function waitCsv(timeoutMs = 15000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        const names = readdirSync(downloadDir)
        const csv = names.find((n) => n.toLowerCase().endsWith('.csv'))
        if (csv && !names.some((n) => n.endsWith('.crdownload')) && statSync(path.join(downloadDir, csv)).size > 0) return path.join(downloadDir, csv)
        await delay(140)
      }
      return ''
    }

    // ---------- owner：初始加载与动作词表 ----------
    await openAudit(owner, 'owner initial')
    c.eq(await js('Intl.DateTimeFormat().resolvedOptions().timeZone'), 'Asia/Shanghai', '浏览器时区固定为 Asia/Shanghai，便于验证本地日到 UTC 的转换')
    c.eq(await text('.page-title'), '操作审计与项目归档', 'owner 到达操作审计页')
    c.eq(await exists('.table-panel .state-panel--error'), false, 'owner 加载审计日志没有错误态')
    const options = await js("[...document.querySelectorAll('.filters select')[1].options].map(o=>o.textContent.trim())")
    c.eq(options.join(','), OPTION_LABELS.join(','), '动作下拉为 全部操作 + 12 类动作（含 删除/取消事项/重开事项）且顺序/标签正确')
    c.eq(await js("document.querySelectorAll('.filters select')[1].options.length"), 13, '动作下拉共 13 个选项')
    const initialActs = await acts()
    const scopedAll = await api(owner, 'GET', `/audit?project=${fx.pid}&pageSize=100`)
    c.eq(scopedAll.status, 200, '读取项目范围审计总数 200')
    c.ok(scopedAll.json.total > 20, `夹具产生超过一页的审计记录（total=${scopedAll.json.total}）`)
    c.eq(initialActs.length, 20, '首屏仅展示默认一页 20 条')
    c.eq(initialActs[0], '重开事项', '最新一条操作显示为「重开事项」（不再显示原始代码 reopen）')
    c.ok(initialActs.includes('取消事项'), '首屏包含「取消事项」记录（原始代码 cancel 已本地化）')
    c.ok(initialActs.indexOf('更新') >= 0 && initialActs.indexOf('取消事项') >= 0, '首屏混合展示重开/取消/更新，动作标签均正确')
    c.ok(initialActs.includes('更新'), '首屏包含更新记录')
    c.ok((await text('.f-note')).includes(`共 ${scopedAll.json.total} 条`), '筛选说明显示真实 total')
    c.ok((await text('.sum')).includes('筛选结果') && (await text('.sum')).includes('本页记录') && (await text('.sum')).includes('20'), '统计条显示筛选结果/本页记录，不再用虚构 180 天文案')
    c.eq((await js('document.body.innerText')).includes('180 天'), false, '页面不再出现不实的 180 天保留文案')
    c.ok(await exists('.pager'), 'total 超过每页 20 时显示分页')
    const initialShot = await shot('owner-initial')
    c.note('owner 初始：12 动作选项标签正确，首屏 20 条最新为 reopen/cancel 并显示中文标签，total 来自服务端真实筛选结果，页面无 180 天文案。')

    // ---------- 动作筛选：cancel / reopen / update ----------
    c.eq(await setSelectAt('.filters select', 1, 'cancel'), 'cancel', '动作下拉选择 cancel')
    const cancelExpected = await api(owner, 'GET', `/audit?project=${fx.pid}&action=cancel&pageSize=100`)
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length>0 && a.every(x=>x==='取消事项') && (document.querySelector('.f-note')?.innerText||'').includes('共 ${cancelExpected.json.total} 条') })()`, 12000), '选择「取消事项」后仅显示取消动作且 total 与 API 一致')
    const cancelActs = await acts()
    c.ok(cancelActs.length > 0 && cancelActs.every((a) => a === '取消事项'), '取消动作筛选后每行操作列为「取消事项」')
    c.ok((await text('.sum')).includes('取消事项'), '统计条操作类型同步显示「取消事项」')
    c.ok((await js("document.querySelectorAll('.table-panel .tbody .td-act.is-key').length")) === cancelActs.length, '取消事项作为关键操作带 is-key 样式')
    const cancelShot = await shot('owner-filter-cancel')

    c.eq(await setSelectAt('.filters select', 1, 'reopen'), 'reopen', '动作下拉选择 reopen')
    const reopenExpected = await api(owner, 'GET', `/audit?project=${fx.pid}&action=reopen&pageSize=100`)
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length>0 && a.every(x=>x==='重开事项') && (document.querySelector('.f-note')?.innerText||'').includes('共 ${reopenExpected.json.total} 条') })()`, 12000), '选择「重开事项」后仅显示重开动作且 total 与 API 一致')
    const reopenActs = await acts()
    c.ok(reopenActs.length > 0 && reopenActs.every((a) => a === '重开事项'), '重开动作筛选后每行操作列为「重开事项」')
    c.ok((await text('.sum')).includes('重开事项'), '统计条操作类型同步显示「重开事项」')
    c.ok(cancelActs.length !== reopenActs.length || cancelActs[0] !== reopenActs[0], '取消/重开是真实不同的筛选结果（不是静态标签变化）')

    c.eq(await setSelectAt('.filters select', 1, 'update'), 'update', '动作下拉选择 update')
    const updateExpected = await api(owner, 'GET', `/audit?project=${fx.pid}&action=update&pageSize=100`)
    c.ok(updateExpected.json.total > 20, `update 动作超过一页（total=${updateExpected.json.total}）`)
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length===20 && a.every(x=>x==='更新') && (document.querySelector('.f-note')?.innerText||'').includes('共 ${updateExpected.json.total} 条') })()`, 12000), '选择「更新」后显示前 20 条更新记录且 total 与 API 一致')
    c.ok((await acts()).every((a) => a === '更新'), '更新筛选后当前页所有操作列均为「更新」')
    c.ok((await text('.pager-info')).startsWith('1 / 2'), 'update 筛选 total>20 时分页为 1 / 2')
    c.ok(await clickButton('.pager', '下一页'), '点击下一页翻到第 2 页')
    c.ok(await waitFor(`(document.querySelector('.pager-info')?.innerText||'').replace(/\\s+/g,' ').trim() === '2 / 2' && document.querySelectorAll('.table-panel .tbody .td-act').length > 0 && [...document.querySelectorAll('.table-panel .tbody .td-act')].every(e=>e.innerText.trim()==='更新')`, 12000), '第 2 页仍仅显示更新动作')
    c.ok((await text('.sum')).includes('2/2'), '统计条页码同步 2/2')
    const secondPageCount = (await acts()).length
    c.eq(secondPageCount, updateExpected.json.total - 20, '第 2 页显示剩余更新记录')
    const updateShot = await shot('owner-filter-update-page2')

    // 返回第 1 页后再重置筛选
    c.ok(await clickButton('.pager', '上一页'), '点击上一页回到第 1 页')
    c.ok(await waitFor(`(document.querySelector('.pager-info')?.innerText||'').replace(/\\s+/g,' ').trim() === '1 / 2'`, 8000), '回到第 1 页')
    c.ok(await clickButton('.filters', '重置'), '点击筛选区「重置」')
    const myAll = await api(owner, 'GET', '/audit?pageSize=100')
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length===20 && a.includes('重开事项') && a.includes('取消事项') && (document.querySelector('.f-note')?.innerText||'').includes('我的全部项目') && (document.querySelector('.f-note')?.innerText||'').includes('共 ${myAll.json.total} 条') })()`, 12000), '重置后清空动作并恢复全部项目视图（最新 20 条含取消/重开）')
    c.eq(await js("document.querySelectorAll('.filters select')[1].value"), '', '重置后动作下拉回到全部操作')
    c.eq(await js("document.querySelector('.filters select').value"), '', '重置后项目下拉回到全部（我负责的项目）')
    c.eq(await js("document.querySelector('.filters input.f-actor').value"), '', '重置后操作人为空')
    c.ok((await text('.sum')).includes('全部'), '重置后统计条操作类型为全部')
    const afterResetActs = await acts()
    c.eq(afterResetActs.length, 20, '重置后的全部记录仍只显示第 1 页 20 条')

    // ---------- 本地日期边界：昨天结束日应排除今天所有记录；今天起始日应包含 ----------
    const dayString = (offset) => js(`(() => { const d=new Date(); d.setDate(d.getDate()+(${offset})); const p=n=>String(n).padStart(2,'0'); return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()) })()`)
    const today = await dayString(0)
    const yesterday = await dayString(-1)
    c.eq(await setInput('.filters input.f-date[title="结束日期"]', yesterday), yesterday, `结束日期填写浏览器本地昨天 ${yesterday}`)
    c.ok(await clickButton('.filters', '应用筛选'), '点击应用筛选（to=昨天）')
    c.ok(await waitFor(`(document.querySelector('.f-note')?.innerText||'').includes('共 0 条') && !!document.querySelector('.table-panel .state-panel') && !document.querySelector('.table-panel .state-panel')?.innerText.includes('正在加载')`, 12000), '截止昨天（本地日）不包含今天 01:xx UTC / 09:xx 本地的记录：total=0')
    c.ok((await text('.table-panel')).includes('没有审计记录'), '昨天截止的空结果显示空态说明')
    c.eq((await acts()).length, 0, '日期排除后没有任何审计行')
    const emptyDateShot = await shot('owner-date-yesterday')

    c.eq(await setInput('.filters input.f-date[title="结束日期"]', ''), '', '清空结束日期')
    c.eq(await setInput('.filters input.f-date[title="起始日期"]', today), today, `起始日期填写浏览器本地今天 ${today}`)
    c.ok(await clickButton('.filters', '应用筛选'), '点击应用筛选（from=今天）')
    c.ok(await waitFor(`document.querySelectorAll('.table-panel .tbody .td-act').length>0 && (document.querySelector('.f-note')?.innerText||'').includes('共 ${myAll.json.total} 条')`, 12000), '从本地今天 00:00 起包含今天的全部审计记录（起止边界按本地日转 UTC）')
    c.ok((await acts()).length === 20, '今天起始日筛选后加载第一页 20 条')
    c.eq(await js("document.querySelector('.filters input.f-date[title=\"起始日期\"]').value"), today, '起始日期输入保持显示所选本地日')
    const dateShot = await shot('owner-date-today')
    c.ok(await clickButton('.filters', '重置'), '日期筛选后点击重置')
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length===20 && a.includes('重开事项') && a.includes('取消事项') })()`, 12000), '重置后恢复全部 20 条含取消/重开')
    c.eq(await js("document.querySelector('.filters input.f-date[title=\"起始日期\"]').value"), '', '重置后起始日期为空')
    c.eq(await js("document.querySelector('.filters input.f-date[title=\"结束日期\"]').value"), '', '重置后结束日期为空')

    // ---------- 导出本页 CSV：客户端当前页 20 条，带 BOM / 字段与页面一致 ----------
    const visibleBeforePageExport = await acts()
    clearDownloads()
    c.ok(await js("(() => { const b=document.querySelector('[data-action=\"export-audit-page\"]'); if(!b || b.disabled) return false; b.click(); return true })()"), '点击「导出本页 CSV」')
    const pageFile = await waitCsv()
    c.ok(Boolean(pageFile), '浏览器触发本页 CSV 下载并落盘')
    const pageRaw = pageFile ? readFileSync(pageFile, 'utf8') : ''
    c.eq(pageRaw.charCodeAt(0), 0xFEFF, '本页 CSV 以 UTF-8 BOM 开头')
    const pageRows = parseCsv(pageRaw)
    c.eq(JSON.stringify(pageRows[0]), JSON.stringify(PAGE_HEADER), '本页 CSV 表头为时间/操作人/操作/对象/项目/来源IP/详情')
    c.eq(pageRows.length - 1, visibleBeforePageExport.length, `本页 CSV 仅导出当前页 ${visibleBeforePageExport.length} 条，而非全部 ${myAll.json.total} 条`)
    c.eq(pageRows.slice(1).map((r) => r[2]).join('|'), visibleBeforePageExport.join('|'), '本页 CSV 每行操作标签与当前页面顺序一致（含重开事项/取消事项）')
    c.ok(pageRaw.includes('重开事项') && pageRaw.includes('取消事项'), '本页 CSV 保留重开/取消中文标签')
    c.eq(pageRows.slice(1).every((r) => r.length === PAGE_HEADER.length), true, '本页 CSV 引号与逗号转义后每行列数一致')
    const pageFileBase = path.basename(pageFile)
    c.ok(/^审计日志-\d{4}-\d{2}-\d{2}\.csv$/.test(pageFileBase), `本页下载文件名含日期：${pageFileBase}`)
    c.note(`本页导出：文件 ${pageFileBase}，${pageRows.length - 1} 行数据与页面 20 条一致，含 BOM/中文动作/正确转义。`)

    // ---------- 导出全部筛选结果：action=update 过滤下 total>20，CSV 应跨页全量 ----------
    c.eq(await setSelectAt('.filters select', 1, 'update'), 'update', '为全量导出重新选择 update（total ${updateExpected.json.total}）')
    c.ok(await waitFor(`(() => { const a=[...document.querySelectorAll('.table-panel .tbody .td-act')].map(e=>e.innerText.trim()); return a.length===20 && a.every(x=>x==='更新') && (document.querySelector('.f-note')?.innerText||'').includes('共 ${updateExpected.json.total} 条') })()`, 12000), '全量导出前 update 筛选已加载第 1 页 20 条 / 共 ${updateExpected.json.total} 条')
    clearDownloads()
    c.ok(await js("(() => { const b=document.querySelector('[data-action=\"export-audit-all\"]'); if(!b || b.disabled) return false; b.click(); return true })()"), '点击「导出全部筛选结果」')
    const allFile = await waitCsv()
    c.ok(Boolean(allFile), '浏览器触发导出全部筛选结果下载并落盘')
    c.ok(await waitFor(`document.querySelector('[data-action="export-audit-all"]')?.disabled === false && (document.querySelector('[data-action="export-audit-all"]')?.innerText||'').includes('导出全部筛选结果')`, 8000), '导出完成后按钮恢复「导出全部筛选结果」且可用')
    const allRaw = allFile ? readFileSync(allFile, 'utf8') : ''
    c.eq(allRaw.charCodeAt(0), 0xFEFF, '全量导出 CSV 以 UTF-8 BOM 开头')
    const allRows = parseCsv(allRaw)
    c.eq(JSON.stringify(allRows[0]), JSON.stringify(SERVER_HEADER), '全量导出 CSV 表头为服务端 11 列规范字段')
    c.eq(allRows.length - 1, updateExpected.json.total, `全量导出数据行数=${updateExpected.json.total} 等于筛选 total（跨页，而非仅当前页 20 条）`)
    c.ok(allRows.slice(1).every((r) => r.length === SERVER_HEADER.length), '全量导出每行列数一致（RFC 4180 转义）')
    c.ok(allRows.slice(1).every((r) => r[4] === 'update' && r[3] === '更新'), '全量导出每行动作代码=update、中文标签=更新（筛选条件被后端应用）')
    c.ok(allRows.slice(1).every((r) => r[8] === fx.pid), '重置后导出全部结果仍仅包含本人 owner 项目的数据')
    c.ok(allRows.slice(1).some((r) => String(r[10] ?? '').includes('审计导出分页样本')), '全量导出含夹具的分页样本详情')
    c.eq(allRows.slice(1).some((r) => r[3] === '取消事项' || r[3] === '重开事项'), false, '全量导出只含 update，不混入取消/重开动作')
    const exportShot = await shot('owner-export-all')
    c.note(`全量导出：文件 ${path.basename(allFile)}，BOM + 11 列表头 + ${allRows.length - 1} 行 update（页面仅 20 条），动作代码/中文标签/项目过滤正确。`)

    c.ok(errors.length === 0, `owner 浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)

    // ---------- viewer：直访审计页只有权限错误，不显示数据，导出按钮禁用 ----------
    errors.length = 0
    await setSessionCookie(viewer)
    await cdp.send('Page.navigate', { url: `${webBase}/?ui=audit-${STAMP}-${++navSeq}#/audit?project=${encodeURIComponent(fx.pid)}` })
    c.ok(await waitFor(`document.querySelector('.page-title')?.innerText.trim() === '操作审计与项目归档' && !!document.querySelector('.table-panel .state-panel--error') && !(document.querySelector('.table-panel .state-panel--error')?.innerText||'').includes('正在加载')`, 18000), 'viewer 直访审计页加载完成并显示权限错误态')
    const viewerError = await text('.table-panel .state-panel--error')
    c.ok(viewerError.includes('无权') || viewerError.includes('权限'), `viewer 看到无权访问提示：${viewerError.slice(0, 100)}`)
    c.eq(await js("document.querySelectorAll('.table-panel .tbody .tr').length"), 0, 'viewer 看不到任何审计行')
    // 筛选下拉框仍会展示动作选项标签；这里只检查表格/结果区域，确认没有泄露任何被拒绝的审计数据。
    const viewerBody = await text('.table-panel')
    c.eq(viewerBody.includes(fx.title), false, 'viewer 的表格区域不泄露审计目标事项标题')
    c.eq(viewerBody.includes('取消事项') || viewerBody.includes('重开事项'), false, 'viewer 空表不展示被拒绝的审计动作数据')
    c.eq(await js("document.querySelector('[data-action=\"export-audit-page\"]')?.disabled"), true, 'viewer 的导出本页按钮禁用')
    c.eq(await js("document.querySelector('[data-action=\"export-audit-all\"]')?.disabled"), true, 'viewer 的导出全部筛选结果按钮禁用')
    c.eq((await js("document.querySelector('.sum')?.innerText || ''")).includes('180 天'), false, 'viewer 页面也无虚构 180 天文案')
    const viewerShot = await shot('viewer-forbidden')
    const viewerErrors = errors.filter((e) => !/Failed to load resource|403|Forbidden/i.test(e))
    c.ok(viewerErrors.length === 0, `viewer 页面无脚本异常（忽略预期的 403 资源日志）：${viewerErrors.slice(0, 4).join(' | ')}`)
    c.note(`viewer 直访 project 审计：table 显示错误态「${viewerError.slice(0, 80)}」，无行/无目标标题泄露，两个导出按钮均 disabled；owner 全流程无浏览器异常。截图 ${initialShot}、${cancelShot}、${updateShot}、${emptyDateShot}、${dateShot}、${exportShot}、${viewerShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
