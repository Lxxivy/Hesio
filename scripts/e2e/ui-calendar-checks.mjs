// 第 7 轮真实浏览器回归：设置 · 项目日历 .ics 导出入口。
// owner / member / viewer 均可在设置的数据面板选择项目并真实下载 .ics；owner 专属备份仍只读禁用。
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'CalendarUi@12345'
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
const unfold = (text) => text.replace(/\r\n[ \t]/g, '')

async function waitDownloaded(dir, expectedName, timeoutMs = 14000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const names = existsSync(dir) ? readdirSync(dir) : []
    if (names.some((name) => name.endsWith('.crdownload'))) {
      await delay(120)
      continue
    }
    if (names.includes(expectedName)) return expectedName
    await delay(120)
  }
  return null
}

export async function runCalendarUiChecks() {
  const webBase = String(ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-CALENDAR', '项目日历 .ics 导出浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-CALENDAR', '项目日历 .ics 导出浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'calendar-ui')
  const downloadDir = path.join(scratch, 'downloads')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(downloadDir, { recursive: true })

  const owner = makeSession('ui-cal-owner')
  const member = makeSession('ui-cal-member')
  const viewer = makeSession('ui-cal-viewer')
  const fx = {}
  let chrome = null
  let cdp = null
  let navSeq = 0
  const errors = []

  await runCheck(G, 'UI-CALENDAR', '项目日历 .ics 导出：设置数据面板入口、真实下载文件、成员可读、owner 专属备份边界、无控制台异常', async (c) => {
    // ---------- API 夹具：项目 + 三种角色 + 待办/进行中/已完成/已取消事项 ----------
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `cal_ui_${key}_${STAMP}`, name: label, password: PASSWORD, email: `cal_ui_${key}_${STAMP}@e2e.local`,
      })
      if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json.user
    }
    const ownerUser = await register(owner, 'o', `日历界面负责人-${STAMP}`)
    const memberUser = await register(member, 'm', `日历界面成员-${STAMP}`)
    const viewerUser = await register(viewer, 'v', `日历界面访客-${STAMP}`)
    fx.key = `UC${STAMP}`
    const projectRes = await api(owner, 'POST', '/projects', {
      name: `界面日历导出-${STAMP}`, goal: '验证项目中每个具备读取权限的角色都可在设置页真实下载日历文件', key: fx.key,
    })
    if (projectRes.status !== 201) throw new Error(`创建项目失败 HTTP ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
    fx.pid = projectRes.json.id
    for (const [user, role] of [[memberUser, 'member'], [viewerUser, 'viewer']]) {
      const r = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role })
      if (r.status !== 201) throw new Error(`添加 ${role} 失败 HTTP ${r.status} ${r.text.slice(0, 200)}`)
    }
    const stageRes = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    const stageId = stageRes.json?.items?.[0]?.id
    if (!stageId) throw new Error('项目没有默认阶段')
    fx.stageId = stageId
    const titleBase = `界面日历-${STAMP}`
    const createItem = async (suffix, extra = {}) => {
      const r = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId, ownerId: ownerUser.id, type: 'task', title: `${titleBase}-${suffix}`,
        acceptance: [{ text: '验证设置页导出的日历与事项一致' }], ...extra,
      })
      if (r.status !== 201) throw new Error(`创建事项 ${suffix} 失败 HTTP ${r.status} ${r.text.slice(0, 200)}`)
      return r.json
    }
    fx.todo = await createItem('待办', { dueDate: '2027-06-10' })
    fx.doing = await createItem('进行中', { status: 'doing', dueDate: '2027-06-11' })
    fx.done = await createItem('已完成', { status: 'done', dueDate: '2027-06-12' })
    const cancelled = await createItem('已取消', { dueDate: '2027-06-13' })
    const cancelRes = await api(owner, 'POST', `/items/${cancelled.id}/cancel`, { reason: '验证日历导出不含已取消事项', downstreamAction: 'detach' })
    if (cancelRes.status !== 200) throw new Error(`取消事项失败 HTTP ${cancelRes.status} ${cancelRes.text.slice(0, 200)}`)
    const baseline = await api(owner, 'GET', `/projects/${fx.pid}/calendar.ics`)
    if (baseline.status !== 200) throw new Error(`日历基线导出失败 HTTP ${baseline.status}`)
    c.eq((baseline.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, 'API 基线：待办/进行中/已完成共 3 个事件，取消事项被排除')

    // ---------- 启动真实无头 Chrome ----------
    const debugPort = await getFreePort()
    chrome = await launchChrome(debugPort, path.join(scratch, `chrome-${STAMP}`))
    cdp = await Cdp.connect(debugPort)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
    cdp.on((message) => {
      if (message.method === 'Runtime.exceptionThrown') {
        const d = message.params?.exceptionDetails
        errors.push(String(d?.exception?.description ?? d?.text ?? 'exception'))
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        errors.push((message.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
      }
    })
    try {
      await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    } catch {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true })
    }

    const js = (expr) => evalJs(cdp, expr)
    const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
    const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
    const click = (selector) => js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true })()`)
    async function waitFor(expr, timeoutMs = 15000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        try { if (await js(expr)) return true } catch { /* retry */ }
        await delay(110)
      }
      return false
    }
    async function shot(name) {
      await delay(180)
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const file = path.join(shotsDir, `calendar-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    const setSessionCookie = async (session) => {
      const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
      if (!value) throw new Error('会话未携带 hesio_session')
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
    }
    const navSettings = async (session, role) => {
      await setSessionCookie(session)
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=calendar-${STAMP}-${++navSeq}#/settings` })
      const ready = await waitFor(`location.hash.startsWith('#/settings') && !!document.querySelector('#settings-data .data-export-calendar') && [...document.querySelectorAll('#data-project option')].some((o) => o.value === ${JSON.stringify(fx.pid)})`)
      if (!ready) throw new Error(`${role} 设置页数据面板/项目选项未渲染：hash=${await js('location.hash')} body=${(await text('.page')).slice(0, 220)}`)
    }
    const chooseProject = async () => {
      await js(`(() => { const s=document.querySelector('#data-project'); if (!s) return false;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(fx.pid)});
        s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
      return waitFor(`document.querySelector('#data-project')?.value === ${JSON.stringify(fx.pid)} && !document.querySelector('.data-export-calendar')?.disabled`)
    }
    const clearDownloads = () => {
      for (const name of readdirSync(downloadDir)) rmSync(path.join(downloadDir, name), { force: true })
    }
    const expectedFile = `hesio-calendar-${fx.key}.ics`
    const checkDownloaded = async (role) => {
      const file = path.join(downloadDir, expectedFile)
      c.ok(existsSync(file), `${role} 点击后浏览器下载 ${expectedFile}`)
      if (!existsSync(file)) return
      const body = readFileSync(file, 'utf8')
      const unfolded = unfold(body)
      c.ok(body.startsWith('BEGIN:VCALENDAR\r\n') && body.endsWith('END:VCALENDAR\r\n'), `${role} 下载文件是 CRLF 的 RFC 5545 日历文本`)
      c.eq((body.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, `${role} 下载日历包含 3 个未取消且有截止日期的事项`)
      c.ok(['20270610', '20270611', '20270612'].every((d) => unfolded.includes(`DTSTART;VALUE=DATE:${d}\r\n`)), `${role} 下载日历包含三个截止日期（待办/进行中/已完成）`)
      c.ok(unfolded.includes(`SUMMARY:${fx.todo.code} · ${fx.todo.title}\r\n`) && unfolded.includes(`SUMMARY:${fx.done.code} · ${fx.done.title}\r\n`), `${role} 下载日历标题与事项一致`)
      c.ok(!unfolded.includes(`${titleBase}-已取消`), `${role} 下载日历不含已取消事项`)
      c.ok(unfolded.includes('X-WR-CALNAME:') && unfolded.includes(`UID:hesio-item-${fx.todo.id}@hesio.local`), `${role} 下载日历包含日历名称与稳定 UID`)
    }

    // ---------- owner：入口文案/位置/标题/可用性 + 真实点击下载 + 成功提示 ----------
    await navSettings(owner, 'owner')
    c.ok(await chooseProject(), 'owner 可选择创建的项目作为导出范围')
    c.ok(await exists('#settings-data .data-actions .data-export-calendar'), 'owner 的数据面板显示「导出项目日历（.ics）」按钮')
    c.eq(norm(await text('.data-export-calendar')), '导出项目日历（.ics）', 'owner 看到的日历导出按钮文案正确')
    c.eq(await js(`document.querySelector('.data-export-calendar')?.getAttribute('type')`), 'button', '日历导出按钮 type=button')
    c.ok((await js(`document.querySelector('.data-export-calendar')?.getAttribute('title') || ''`)).includes('RFC 5545'), '日历导出按钮 title 说明 RFC 5545 用途')
    const ownerButtons = await js(`[...document.querySelectorAll('#settings-data .data-actions .data-export-json, #settings-data .data-actions .data-export-csv, #settings-data .data-actions .data-export-calendar, #settings-data .data-actions .data-backup')].map((e) => e.className.split(' ').find((n) => n.startsWith('data-')))`)
    c.eq(ownerButtons.join(','), 'data-export-json,data-export-csv,data-export-calendar,data-backup', '日历导出按钮紧随导出 JSON/CSV，位于备份按钮之前')
    c.ok(await js(`(() => { const b=document.querySelector('.data-export-calendar'); const r=b.getBoundingClientRect(); return !b.disabled && r.width > 0 && r.height > 0 })()`), 'owner 的日历导出按钮为可用状态且可见')
    c.ok(!(await js(`document.querySelector('.data-backup')?.disabled`)), 'owner 的 JSON 备份按钮仍可用（原 owner 专属能力未受影响）')
    await js(`document.querySelector('#settings-data').scrollIntoView({ block: 'center' }); true`)
    await delay(250)
    const ownerEntryShot = await shot('owner-entry')
    clearDownloads()
    c.ok(await click('.data-export-calendar'), 'owner 点击日历导出按钮')
    const ownerDl = await waitDownloaded(downloadDir, expectedFile)
    c.eq(ownerDl, expectedFile, 'owner 页面触发真实浏览器文件下载，文件名取自服务端 Content-Disposition')
    await checkDownloaded('owner')
    c.ok(await waitFor(`(document.querySelector('.toast-message')?.innerText || '').includes('已导出项目日历（.ics）')`), 'owner 下载后看到「已导出项目日历（.ics）」成功提示')
    c.eq(norm(await text('.data-export-calendar')), '导出项目日历（.ics）', 'owner 下载完成后按钮文案从 busy 状态恢复')
    c.ok(!(await js(`document.querySelector('.data-export-calendar')?.disabled`)), 'owner 下载完成后按钮恢复可用')
    const ownerDoneShot = await shot('owner-downloaded')

    // ---------- member：无 owner 专属备份权限，但仍能真实导出日历 ----------
    await navSettings(member, 'member')
    c.ok(await chooseProject(), 'member 可选择项目作为日历导出范围')
    c.ok(await js(`(() => { const b=document.querySelector('.data-export-calendar'); return !!b && !b.disabled })()`), 'member 的日历导出按钮可见且可用')
    c.ok(await js(`document.querySelector('.data-backup')?.disabled === true`), 'member 的 owner 专属 JSON 备份按钮保持禁用（原始只读边界未被放宽）')
    c.ok(await js(`document.querySelector('.data-backup-package')?.disabled === true`), 'member 的 ZIP 备份包按钮保持禁用')
    clearDownloads()
    c.ok(await click('.data-export-calendar'), 'member 点击日历导出按钮')
    c.eq(await waitDownloaded(downloadDir, expectedFile), expectedFile, 'member 页面触发真实浏览器日历下载')
    await checkDownloaded('member')
    c.ok(await waitFor(`(document.querySelector('.toast-message')?.innerText || '').includes('已导出项目日历（.ics）')`), 'member 下载后看到成功提示')
    const memberShot = await shot('member-downloaded')

    // ---------- viewer（只读成员）：仍可下载日历，其他备份控件禁用 ----------
    await navSettings(viewer, 'viewer')
    c.ok(await chooseProject(), 'viewer 可选择项目作为日历导出范围')
    c.ok(await js(`(() => { const b=document.querySelector('.data-export-calendar'); return !!b && !b.disabled })()`), 'viewer 的日历导出按钮可见且可用')
    c.ok(await js(`document.querySelector('.data-backup')?.disabled === true`), 'viewer 的 owner 专属 JSON 备份按钮保持禁用')
    c.eq(await js(`document.querySelector('#data-project')?.selectedOptions?.[0]?.textContent?.includes('只读成员')`), true, 'viewer 的项目选项标明「只读成员」')
    clearDownloads()
    c.ok(await click('.data-export-calendar'), 'viewer 点击日历导出按钮')
    c.eq(await waitDownloaded(downloadDir, expectedFile), expectedFile, 'viewer 页面触发真实浏览器日历下载')
    await checkDownloaded('viewer')
    c.ok(await waitFor(`(document.querySelector('.toast-message')?.innerText || '').includes('已导出项目日历（.ics）')`), 'viewer 下载后看到成功提示')
    const viewerShot = await shot('viewer-downloaded')

    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome 1440×1080：owner / member / viewer 均在「设置 → 数据导出、备份与恢复」选择项目并点击日历按钮，Chrome 实际下载并保存 ${expectedFile}（3 个 VEVENT，排除了已取消事项）；owner JSON 备份可用，member/viewer 备份按钮禁用；截图 ${ownerEntryShot}、${ownerDoneShot}、${memberShot}、${viewerShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
