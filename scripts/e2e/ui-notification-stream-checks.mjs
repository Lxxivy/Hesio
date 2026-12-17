// 第 13 轮真实浏览器回归：通知 SSE 共享单连接、权威未读数、跨端实时推送、
// 标已读/未读/全部已读、断网自动重连补账、仅 SSE 不可用时的降级与手动刷新。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'NotifyUi@12345'
const LIVE_HINT = '新通知会自动同步到此列表'
const RECONNECT_HINT = '实时连接中断，重连中…'
const OFFLINE_HINT = '实时通知不可用，可手动刷新'
const EXPECTED_TRANSPORT_LOGS = [
  /WebSocket connection to 'wss?:\/\/127\.0\.0\.1:5175\//i,
  /\[vite\].*(?:WebSocket|connection|failed|closed|reconnect)/i,
  /Failed to load resource: net::ERR_/i,
  /net::ERR_(?:INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED|BLOCKED_BY_CLIENT|FAILED|ABORTED)/i,
]

export async function runNotificationRealtimeUiChecks() {
  const webBase = String(S.webBase ?? ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-SSE', '第 13 轮通知 SSE 真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-SSE', '第 13 轮通知 SSE 真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'notification-realtime-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const owner = makeSession('ui-sse-owner')
  const target = makeSession('ui-sse-target')
  const fx = { pid: '', key: '', stageId: '', ownerUser: null, targetUser: null }
  let chrome = null
  let cdp = null
  let navSeq = 0
  const exceptions = []
  const consoleErrors = []
  const streamRequests = []

  await runCheck(
    G,
    'UI-SSE',
    '真实 Chrome 通知实时通道：TopBar 与搜索页共享唯一 SSE、ready 对齐权威未读、跨端新通知即时置顶、已读跳转/未读/全部已读同步角标；断网后自动重连补回漏掉的通知；仅 SSE 被阻断时显示重连降级，REST 手动刷新可继续对账，恢复后实时推送重新有效',
    async (c) => {
      const register = async (session, key, name) => {
        const res = await api(session, 'POST', '/auth/register', {
          username: `rt${key}_${STAMP}`, name, password: PASSWORD, email: `rt${key}_${STAMP}@e2e.local`,
        })
        if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
        return res.json.user
      }
      fx.ownerUser = await register(owner, 'o', `实时通知负责人${STAMP}`)
      fx.targetUser = await register(target, 't', `实时通知成员${STAMP}`)
      fx.key = `nt${STAMP}`
      const projectRes = await api(owner, 'POST', '/projects', {
        name: `实时通知界面回归-${STAMP}`, goal: '验证 SSE 通知真实浏览器实时体验与降级恢复', key: fx.key,
      })
      if (projectRes.status !== 201) throw new Error(`创建项目失败 HTTP ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
      fx.pid = projectRes.json.id
      const memberRes = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.targetUser.id, role: 'member' })
      if (memberRes.status !== 201) throw new Error(`添加成员失败 HTTP ${memberRes.status} ${memberRes.text.slice(0, 200)}`)
      const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
      fx.stageId = stages.json?.items?.[0]?.id
      if (!fx.stageId) throw new Error('实时通知回归项目缺少默认阶段')

      const createAssigned = async (title) => {
        const created = await api(owner, 'POST', '/items', {
          projectId: fx.pid, stageId: fx.stageId, type: 'task', title,
          description: '通知 SSE 真实浏览器回归夹具', ownerId: fx.targetUser.id, reviewerId: fx.ownerUser.id,
          dueDate: '2028-03-15', acceptance: [{ text: '前端收到实时通知并同步未读角标', done: false }],
        })
        if (created.status !== 201) throw new Error(`创建事项失败 HTTP ${created.status} ${created.text.slice(0, 200)}`)
        const item = created.json?.item ?? created.json
        if (!item?.id || !item?.code) throw new Error(`创建事项响应缺少 id/code：${created.text.slice(0, 220)}`)
        return item
      }
      const listNotifications = async () => {
        const res = await api(target, 'GET', '/notifications')
        if (res.status !== 200) throw new Error(`读取通知失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
        return res.json
      }
      const seedItems = [await createAssigned(`实时通知基线一-${STAMP}`), await createAssigned(`实时通知基线二-${STAMP}`)]
      const baseline = await listNotifications()
      if (baseline.unread < 1 || !Array.isArray(baseline.items)) throw new Error(`通知基线不合法：${JSON.stringify(baseline).slice(0, 240)}`)
      const baselineIds = baseline.items.map((n) => String(n.id)).sort()

      const debugPort = await getFreePort()
      chrome = await launchChrome(debugPort, path.join(scratch, `chrome-${STAMP}`))
      cdp = await Cdp.connect(debugPort)
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Network.enable')
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
      try { await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' }) } catch { /* 可沿用系统时区 */ }
      cdp.on((method, params) => {
        if (method === 'Network.requestWillBeSent') {
          const url = String(params?.request?.url ?? '')
          if (/\/api\/notifications\/events(?:\?|$)/.test(url)) streamRequests.push(url)
        }
        if (method === 'Runtime.exceptionThrown') {
          const d = params?.exceptionDetails
          exceptions.push(String(d?.exception?.description ?? d?.text ?? 'exception'))
        }
        if (method === 'Runtime.consoleAPICalled' && params?.type === 'error') {
          consoleErrors.push((params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
        }
      })
      const js = (expr) => evalJs(cdp, expr)
      async function waitFor(expr, timeoutMs = 15000) {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
          try { if (await js(expr)) return true } catch { /* 页面跳转/重载期间重试 */ }
          await delay(100)
        }
        return false
      }
      async function shot(name) {
        await delay(220)
        const png = await cdp.send('Page.captureScreenshot', { format: 'png' })
        const file = path.join(shotsDir, `notification-realtime-${STAMP}-${name}.png`)
        writeFileSync(file, Buffer.from(png.data, 'base64'))
        return file
      }
      async function setOffline(value) {
        await cdp.send('Network.emulateNetworkConditions', {
          offline: value, latency: 0, downloadThroughput: value ? 0 : -1, uploadThroughput: value ? 0 : -1,
          connectionType: value ? 'none' : 'wifi',
        })
      }
      const snapshot = () => js(`(() => {
        const root = document.querySelector('[data-notifications-panel]')
        const bell = document.querySelector('[data-notify-bell]')
        const norm = (v) => String(v ?? '').replace(/\\s+/g, ' ').trim()
        const allRead = [...document.querySelectorAll('[data-notifications-panel] .nt-head-actions .link-btn')]
          .find((el) => norm(el.textContent) === '全部已读')
        const refresh = [...document.querySelectorAll('.page-actions button.btn')]
          .find((el) => norm(el.textContent) === '刷新通知')
        const rows = [...document.querySelectorAll('[data-notifications-panel] .nt-row')].map((row) => ({
          id: String(row.dataset.notificationId), kind: row.dataset.kind, read: row.dataset.read,
          pending: row.dataset.pending === '1', unreadClass: row.classList.contains('is-unread'),
          pendingClass: row.classList.contains('is-pending'),
          title: norm(row.querySelector('.nt-title')?.textContent),
          detail: norm(row.querySelector('.nt-detail')?.textContent),
          unreadBtn: !!row.querySelector('.nt-unread-btn'), rowBtnDisabled: !!row.querySelector('.nt--btn')?.disabled,
        }))
        return {
          hash: location.hash, path: location.pathname + location.search,
          pageTitle: norm(document.querySelector('.page-title')?.textContent),
          panel: !!root, bell: !!bell,
          unread: root ? Number(root.getAttribute('data-unread')) : null,
          badge: norm(root?.querySelector('.nt-head .badge')?.textContent),
          streamState: root?.dataset.streamStatus || null,
          streamText: norm(root?.querySelector('.nt-stream')?.textContent),
          streamTitle: root?.querySelector('.nt-stream')?.getAttribute('title') || '',
          streamDot: !!root?.querySelector('.nt-stream-dot'),
          bellState: bell?.getAttribute('data-stream-status') || null,
          bellUnread: bell ? Number(bell.getAttribute('data-unread')) : null,
          bellTitle: bell?.getAttribute('title') || '', bellAria: bell?.getAttribute('aria-label') || '',
          bellDot: !!bell?.querySelector('.dot'), bellDisabled: !!bell?.disabled,
          bellStreamDot: !!bell?.querySelector('.stream-dot'),
          allReadPresent: !!allRead, allReadDisabled: allRead ? !!allRead.disabled : null,
          refreshDisabled: refresh ? !!refresh.disabled : null,
          unreadChip: norm([...root?.querySelectorAll('.nt-seg .chip') || []].map((el) => el.textContent).join(' ')),
          rows,
        }
      })()`)
      async function waitSnapshot(predicate, timeoutMs = 15000) {
        const start = Date.now()
        let last = null
        while (Date.now() - start < timeoutMs) {
          try { last = await snapshot(); if (last && predicate(last)) return last } catch { /* 路由或资源切换期间重试 */ }
          await delay(100)
        }
        return null
      }
      const rowOf = (snap, id) => snap.rows.find((r) => r.id === String(id))
      const liveTitle = (unread) => unread ? `通知（${unread} 条未读）` : '通知'
      const bellTitle = (unread, hint) => hint ? `${liveTitle(unread)} · ${hint}` : liveTitle(unread)
      const setSessionCookie = async (session) => {
        const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
        if (!value) throw new Error('会话未携带 hesio_session')
        await cdp.send('Network.clearBrowserCookies')
        await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
      }
      try {
        // ---------- 1. 登录后唯一连接与权威未读 ----------
        await setSessionCookie(target)
        await cdp.send('Page.navigate', { url: `${webBase}/?ui=notify-${STAMP}-${++navSeq}#/search` })
        const initial = await waitSnapshot((s) => s.pageTitle === '搜索与通知' && s.panel && s.bell
          && s.streamState === 'live' && s.bellState === 'live' && s.rows.length === baseline.items.length, 18000)
        if (!initial) {
          c.fail(`通知页未进入 live/基线列表：${(await js('location.hash + " | " + document.body.innerText.slice(0, 420)'))}`)
          return
        }
        c.eq(initial.streamState, 'live', '搜索页通知面板 SSE 状态为 live')
        c.eq(initial.bellState, 'live', 'TopBar 铃铛共享状态为 live')
        c.eq(initial.streamText, '实时已连接', '连接就绪文案显示“实时已连接”')
        c.eq(initial.streamTitle, LIVE_HINT, '实时状态提示说明新通知自动同步')
        c.eq(initial.unread, baseline.unread, 'ready 后通知面板未读数与 REST 权威值一致')
        c.eq(initial.bellUnread, baseline.unread, 'TopBar 铃铛未读数与 REST 权威值一致')
        c.eq(initial.badge, String(baseline.unread), '通知标题徽标显示权威未读数')
        c.eq(initial.bellAria, liveTitle(baseline.unread), '铃铛 aria-label 正确包含未读数')
        c.eq(initial.bellTitle, liveTitle(baseline.unread), 'live 时铃铛 title 不附加故障提示')
        c.eq(initial.bellDot, baseline.unread > 0, '存在未读时铃铛显示未读圆点')
        c.eq(initial.bellStreamDot, true, '已登录时铃铛旁显示实时状态点')
        c.eq(initial.allReadPresent && initial.allReadDisabled, false, '存在未读时“全部已读”保持可用')
        c.eq(initial.rows.length, baseline.items.length, '通知列表初始条数与 REST 一致')
        c.eq(initial.rows.map((r) => r.id).sort().join(','), baselineIds.join(','), '通知列表 id 集合与 REST 完全一致')
        c.ok(initial.rows.every((r) => r.read === '0' && r.unreadClass && !r.unreadBtn), '基线未读行均无高亮错位并只有标已读入口')
        c.eq(streamRequests.length, 1, 'TopBar 与 SearchView 同时订阅只建立一条 /api/notifications/events 连接')
        const initialShot = await shot('initial-live-shared')
        c.note(`初始 live：未读=${baseline.unread}、通知行=${baseline.items.length}、SSE 请求=${streamRequests.length}；截图 ${initialShot}`)

        // ---------- 2. 跨端新建指派：无需刷新实时到达并同步所有角标 ----------
        const reqBeforePush = streamRequests.length
        const liveItem = await createAssigned(`实时到达的新指派-${STAMP}`)
        const liveTitleText = `你被指派了事项 ${liveItem.code}`
        const expectedUnread1 = baseline.unread + 1
        const pushed = await waitSnapshot((s) => s.streamState === 'live' && s.unread === expectedUnread1
          && s.bellUnread === expectedUnread1 && s.rows.length === baseline.items.length + 1
          && s.rows.some((r) => r.title === liveTitleText && r.read === '0' && r.unreadClass), 8000)
        c.ok(!!pushed, `跨端创建事项后无需刷新，页面自动出现未读通知「${liveTitleText}」并同步未读数`)
        if (!pushed) throw new Error(`实时推送未生效：SSE 请求=${streamRequests.length}，当前=${JSON.stringify(await snapshot()).slice(0, 620)}`)
        c.eq(pushed.unread, expectedUnread1, '推送到达后通知面板未读数加一')
        c.eq(pushed.bellUnread, expectedUnread1, '推送到达后 TopBar 未读数同步加一')
        c.eq(pushed.badge, String(expectedUnread1), '实时推送后徽标数字同步')
        c.eq(pushed.bellAria, liveTitle(expectedUnread1), '实时推送后铃铛 aria-label 同步')
        c.eq(pushed.bellDot, true, '实时推送后铃铛显示未读圆点')
        c.eq(pushed.rows[0].title, liveTitleText, '未读通知按最新优先置顶')
        c.eq(pushed.rows[0].kind, 'assign', '指派通知 kind=assign')
        c.ok(pushed.rows[0].detail.includes(`实时到达的新指派-${STAMP}`), '指派通知详情含事项标题，说明 DTO 完整')
        c.eq(streamRequests.length, reqBeforePush, '实时推送不另建 SSE 连接')
        const afterPushRest = await listNotifications()
        c.eq(afterPushRest.unread, expectedUnread1, 'REST 服务端未读数与浏览器角标一致')
        c.eq(pushed.rows[0].id, String(afterPushRest.items.find((n) => n.title === liveTitleText)?.id ?? ''), '实时行 id 对应服务端通知记录')
        const liveId = pushed.rows[0].id
        const pushShot = await shot('realtime-assigned')

        // ---------- 3. 点击未读行：标已读 + 事项路由跳转，历史返回后单连接保持 ----------
        const clickRead = await js(`(() => {
          const row = [...document.querySelectorAll('[data-notifications-panel] .nt-row')]
            .find((r) => r.dataset.notificationId === ${JSON.stringify(liveId)})
          const b = row?.querySelector('.nt--btn')
          if (!b || b.disabled) return false
          b.click(); return true
        })()`)
        c.eq(clickRead, true, '点击新未读通知主按钮')
        const routed = await waitFor(`!document.querySelector('[data-notifications-panel]') && location.hash.includes(${JSON.stringify(String(liveItem.id))})`, 8000)
        c.eq(routed, true, '点击带链接的通知后跳转到对应事项详情路由')
        const detailUrl = await js('location.hash')
        const onDetail = await waitSnapshot((s) => !s.panel && s.bellState === 'live' && s.bellUnread === expectedUnread1 - 1, 8000)
        c.ok(!!onDetail, '事项详情页保留 TopBar，标已读后铃铛未读数实时减一')
        c.eq(onDetail?.bellUnread, baseline.unread, '点读后铃铛未读回到基线值')
        c.eq(onDetail?.bellAria, liveTitle(baseline.unread), '点读后铃铛 aria-label 同步')
        c.eq((await listNotifications()).unread, baseline.unread, '点读后 REST 未读数一致')
        const readRowRest = (await listNotifications()).items.find((n) => String(n.id) === liveId)
        c.eq(readRowRest?.read, true, '点读后服务端该通知 read=true')
        c.eq(streamRequests.length, reqBeforePush, '路由跳转（TopBar 常驻）仍保持唯一 SSE 连接')

        const backOk = await js('history.back(); true')
        c.eq(backOk, true, '浏览器返回到搜索通知页')
        const back = await waitSnapshot((s) => s.pageTitle === '搜索与通知' && s.panel && s.streamState === 'live'
          && s.rows.length === baseline.items.length + 1 && rowOf(s, liveId)?.read === '1', 12000)
        c.ok(!!back, '返回搜索页重新挂载后，单例实时连接复用且新通知显示为已读')
        if (!back) throw new Error(`返回搜索页未恢复：${JSON.stringify(await snapshot()).slice(0, 620)}`)
        const backRow = rowOf(back, liveId)
        c.ok(backRow.read === '1' && backRow.unreadClass === false, '已读行不再是未读高亮样式')
        c.eq(backRow.unreadBtn, true, '已读行提供“标为未读”入口')
        c.eq(backRow.title, liveTitleText, '重新加载后该通知仍精确保留一条')
        c.eq(back.unread, baseline.unread, '返回搜索页后未读数保持已读结果')
        c.eq(back.rows.filter((r) => r.title === liveTitleText).length, 1, '点击标已读不造成列表重复')
        c.eq(streamRequests.length, reqBeforePush, 'SearchView 卸载重挂只 retain 现有单例连接，不新建第二条 SSE')
        c.note(`点击跳转 hash=${detailUrl}；返回后已读行存在标为未读，SSE 请求仍=${streamRequests.length}`)

        // ---------- 4. 标为未读 / 全部已读 ----------
        const clickUnread = await js(`(() => {
          const row = [...document.querySelectorAll('[data-notifications-panel] .nt-row')]
            .find((r) => r.dataset.notificationId === ${JSON.stringify(liveId)})
          const b = row?.querySelector('.nt-unread-btn')
          if (!b || b.disabled) return false
          b.click(); return true
        })()`)
        c.eq(clickUnread, true, '点击已读行的“标为未读”')
        const expectedUnread2 = baseline.unread + 1
        const unreadAgain = await waitSnapshot((s) => rowOf(s, liveId)?.read === '0' && s.unread === expectedUnread2
          && s.bellUnread === expectedUnread2 && rowOf(s, liveId)?.unreadClass === true && rowOf(s, liveId)?.unreadBtn === false, 9000)
        c.ok(!!unreadAgain, '标为未读后行恢复未读高亮、提而未读入口隐藏且两处未读数加一')
        const unreadRest = await listNotifications()
        c.eq(unreadRest.unread, expectedUnread2, '标为未读后 REST 未读数一致')
        c.eq(unreadRest.items.find((n) => String(n.id) === liveId)?.read, false, '标为未读后服务端 read=false')
        const unreadShot = await shot('marked-unread')

        const clickAllRead = await js(`(() => {
          const b = [...document.querySelectorAll('[data-notifications-panel] .nt-head-actions .link-btn')]
            .find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === '全部已读')
          if (!b || b.disabled) return false
          b.click(); return true
        })()`)
        c.eq(clickAllRead, true, '点击“全部已读”')
        const allRead = await waitSnapshot((s) => s.unread === 0 && s.bellUnread === 0 && s.badge === '0'
          && s.rows.length === baseline.items.length + 1 && s.rows.every((r) => r.read === '1' && !r.unreadClass && r.unreadBtn)
          && s.allReadDisabled === true, 9000)
        c.ok(!!allRead, '全部已读后所有行变为已读并出现标未读入口')
        if (!allRead) throw new Error(`全部已读未收敛：${JSON.stringify(await snapshot()).slice(0, 620)}`)
        c.eq(allRead.unread, 0, '全部已读后通知面板未读为 0')
        c.eq(allRead.badge, '0', '全部已读后标题徽标显示 0')
        c.eq(allRead.bellUnread, 0, '全部已读后 TopBar 未读为 0')
        c.eq(allRead.bellAria, '通知', '无未读时铃铛 aria-label 为“通知”')
        c.eq(allRead.bellTitle, '通知', '无未读且 live 时铃铛 title 为“通知”无故障尾巴')
        c.eq(allRead.bellDot, false, '无未读时铃铛不显示圆点')
        c.eq(allRead.allReadDisabled, true, '无未读时“全部已读”禁用')
        c.ok(allRead.unreadChip.includes('未读 0'), '未读筛选 chip 计数同步归零')
        const allReadRest = await listNotifications()
        c.eq(allReadRest.unread, 0, '全部已读后 REST 未读数为 0')
        c.ok(allReadRest.items.length >= baseline.items.length + 1 && allReadRest.items.every((n) => n.read === true), 'REST 返回的页面已加载通知全部 read=true')
        c.eq(streamRequests.length, reqBeforePush, '标已读/未读/全部已读均由同一条 SSE 推送或本地权威状态更新，无新建连接')
        const allReadShot = await shot('all-read')

        // ---------- 5. 断网：SSE 显示离线/重连，期间错过通知，恢复后自动对账 ----------
        await setOffline(true)
        const down = await waitSnapshot((s) => s.streamState !== 'live' && s.bellState === s.streamState
          && ['offline', 'reconnecting'].includes(s.streamState), 8000)
        c.ok(!!down, '模拟断网后浏览器离开 live 状态并进入 offline/reconnecting 降级')
        if (!down) throw new Error(`断网后未离开 live：${JSON.stringify(await snapshot()).slice(0, 620)}`)
        const downHint = down.streamState === 'offline' ? OFFLINE_HINT : RECONNECT_HINT
        c.eq(down.streamText, downHint, `断网状态面板显示对应提示：${downHint}`)
        c.eq(down.bellTitle, bellTitle(0, downHint), '断网时铃铛 title 带降级说明但未读数仍为最后权威值')
        c.eq(down.bellAria, '通知', '降级提示不污染铃铛 aria-label')
        c.eq(down.refreshDisabled, false, '降级期间“刷新通知”保持可点击')
        const offlineItem = await createAssigned(`断网期间错过的新指派-${STAMP}`)
        const offlineTitle = `你被指派了事项 ${offlineItem.code}`
        const restWhileOffline = await listNotifications()
        c.eq(restWhileOffline.unread, 1, '断网期间服务端照常生成新通知且 REST 可读到未读 1')
        await delay(900)
        const missed = await snapshot()
        c.eq(missed.unread, 0, '断网导致 SSE 收不到推送时页面未读数暂未变化')
        c.eq(missed.rows.length, baseline.items.length + 1, '断网期间页面通知列表未提前变化')
        c.eq(missed.rows.some((r) => r.title === offlineTitle), false, '断网错过的新通知尚未出现在页面')
        c.ok(['offline', 'reconnecting'].includes(missed.streamState), '断网期间降级状态保持')
        const offlineShot = await shot('offline-degraded')

        const requestsBeforeRestore = streamRequests.length
        await setOffline(false)
        const recovered = await waitSnapshot((s) => s.streamState === 'live' && s.bellState === 'live'
          && s.streamText === '实时已连接' && s.unread === 1 && s.bellUnread === 1
          && s.rows.length === baseline.items.length + 2
          && s.rows.some((r) => r.title === offlineTitle && r.read === '0' && r.unreadClass), 15000)
        c.ok(!!recovered, '恢复网络后 SSE 自动重连到 live，并自动拉取漏掉的 1 条未读通知')
        if (!recovered) throw new Error(`断网恢复未对账：${JSON.stringify(await snapshot()).slice(0, 660)}`)
        c.eq(recovered.unread, 1, '重连后通知面板采用新权威未读数 1')
        c.eq(recovered.bellUnread, 1, '重连后 TopBar 未读角标同步恢复为 1')
        c.eq(recovered.badge, '1', '重连后标题徽标为 1')
        c.eq(recovered.bellAria, liveTitle(1), '重连后铃铛 aria-label 同步包含 1 条未读')
        c.eq(recovered.bellTitle, liveTitle(1), '重连 live 后铃铛 title 去掉故障提示')
        c.eq(recovered.bellDot, true, '重连补回未读后铃铛圆点重新出现')
        c.eq(recovered.rows.filter((r) => r.title === offlineTitle).length, 1, '重连后漏掉的通知只出现一条')
        c.eq(recovered.rows.find((r) => r.title === offlineTitle)?.kind, 'assign', '重连补回的通知保留完整 kind')
        c.eq(recovered.rows.map((r) => r.id).sort().join(','), [...new Set(recovered.rows.map((r) => r.id))].sort().join(','), '重连对账后列表无重复 id')
        c.eq((await listNotifications()).unread, 1, '断网恢复后 REST 权威未读数与页面同步')
        c.ok(streamRequests.length > requestsBeforeRestore, '断网恢复后确实重新建立了 EventSource 连接')
        c.eq(recovered.streamState, 'live', '页面恢复状态明确为 live')
        const recoveredShot = await shot('reconnected-caught-up')
        c.note(`断网降级=${down.streamState}（${downHint}）；恢复后重连 live 并补回「${offlineTitle}」，SSE 请求累计 ${streamRequests.length} 次`)

        // ---------- 6. 仅 SSE 被阻断：REST 可用但自动推送中断；手动刷新可对账且不谎称 live ----------
        await cdp.send('Network.setBlockedURLs', { urls: ['*/api/notifications/events*'] })
        await setOffline(true)
        const cut = await waitSnapshot((s) => s.streamState !== 'live', 6000)
        c.ok(!!cut, '临时离线切断既有 SSE 连接用于构造“仅 SSE 不可用”场景')
        await setOffline(false)
        const degraded = await waitSnapshot((s) => s.streamState === 'reconnecting' && s.bellState === 'reconnecting'
          && s.streamText === '重连中…', 9000)
        c.ok(!!degraded, '网络已恢复但 SSE 端点被阻断时状态停在 reconnecting，不伪装为可用')
        if (!degraded) throw new Error(`未进入仅 SSE 不可用降级：${JSON.stringify(await snapshot()).slice(0, 660)}`)
        c.eq(degraded.bellTitle, bellTitle(1, RECONNECT_HINT), '仅 SSE 不可用时铃铛 title 带重连中提示且未读数仍为最后权威值')
        c.eq(degraded.unread, 1, '仅 SSE 不可用初期面板保持上一权威未读数 1')
        c.eq(degraded.refreshDisabled, false, '仅 SSE 不可用时 REST 刷新按钮仍可用')
        const blockedShot = await shot('sse-blocked-reconnecting')

        const degradedItem = await createAssigned(`仅 SSE 不可用时的新指派-${STAMP}`)
        const degradedTitle = `你被指派了事项 ${degradedItem.code}`
        const degradedRest = await listNotifications()
        c.eq(degradedRest.unread, 2, 'SSE 阻断但 REST 正常：服务端未读增至 2')
        await delay(1000)
        const stale = await snapshot()
        c.eq(stale.streamState, 'reconnecting', 'SSE 重试失败后仍保持重连状态')
        c.eq(stale.unread, 1, '推送中断期间页面未读数不会凭空变化')
        c.eq(stale.rows.length, baseline.items.length + 2, '推送中断期间新通知不会进入列表')
        c.eq(stale.rows.some((r) => r.title === degradedTitle), false, 'SSE-only 阻断时确实收不到新通知')
        c.eq(stale.bellTitle, bellTitle(1, RECONNECT_HINT), '推送中断期间铃铛持续展示重连提示')

        const refreshed = await js(`(() => {
          const b = [...document.querySelectorAll('.page-actions button.btn')]
            .find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === '刷新通知')
          if (!b || b.disabled) return false
          b.click(); return true
        })()`)
        c.eq(refreshed, true, '降级期间点击“刷新通知”手动走 REST 对账')
        const manual = await waitSnapshot((s) => s.unread === 2 && s.bellUnread === 2 && s.badge === '2'
          && s.rows.length === baseline.items.length + 3
          && s.rows.some((r) => r.title === degradedTitle && r.read === '0' && r.unreadClass)
          && s.streamState === 'reconnecting', 9000)
        c.ok(!!manual, '手动刷新后 REST 通知与权威未读 2 立即对账，同时 SSE 状态仍诚实保持 reconnecting')
        if (!manual) throw new Error(`手动刷新降级对账未完成：${JSON.stringify(await snapshot()).slice(0, 680)}`)
        c.eq(manual.bellAria, liveTitle(2), '手动对账后铃铛 aria-label 同步 2 条未读')
        c.eq(manual.bellTitle, bellTitle(2, RECONNECT_HINT), '手动对账后铃铛 title 同时展示新未读与重连提示')
        c.eq(manual.bellDot, true, '手动对账后铃铛未读圆点出现')
        c.eq(manual.rows.filter((r) => r.title === degradedTitle).length, 1, '手动刷新补回的通知只出现一条')
        c.eq(manual.streamState, 'reconnecting', '手动 REST 刷新不会把中断的 SSE 伪标为 live')
        c.eq(manual.streamText, '重连中…', '手动刷新后仍显示重连中')
        const manualShot = await shot('manual-refresh-while-sse-down')

        await cdp.send('Network.setBlockedURLs', { urls: [] })
        const healed = await waitSnapshot((s) => s.streamState === 'live' && s.bellState === 'live'
          && s.streamText === '实时已连接' && s.unread === 2 && s.bellUnread === 2
          && s.rows.length === baseline.items.length + 3 && s.bellTitle === liveTitle(2), 18000)
        c.ok(!!healed, '解除 SSE 端点阻断后自动退避重试成功回到 live，且保留对账后的未读与列表')
        if (!healed) throw new Error(`SSE 恢复 live 超时：${JSON.stringify(await snapshot()).slice(0, 680)}`)
        c.eq(healed.bellTitle, liveTitle(2), '恢复 live 后铃铛 title 去除重连提示')
        c.eq(healed.rows.map((r) => r.id).sort().join(','), [...new Set(healed.rows.map((r) => r.id))].sort().join(','), '恢复 live 后对账列表无重复 id')
        c.eq(healed.rows.filter((r) => r.title === degradedTitle).length, 1, '恢复 live 后手动补回的通知不重复')
        c.ok(healed.allReadDisabled === false, '恢复后仍有 2 条未读，“全部已读”可用')
        const healedShot = await shot('sse-restored-live')

        // 恢复后真实再推一条，确认不是只改了状态文字。
        const finalItem = await createAssigned(`恢复后再次实时到达-${STAMP}`)
        const finalTitle = `你被指派了事项 ${finalItem.code}`
        const pushedAgain = await waitSnapshot((s) => s.streamState === 'live' && s.unread === 3 && s.bellUnread === 3
          && s.badge === '3' && s.rows.length === baseline.items.length + 4
          && s.rows.some((r) => r.title === finalTitle && r.read === '0' && r.unreadClass), 9000)
        c.ok(!!pushedAgain, '恢复 live 后服务端再次产生指派通知，页面重新获得自动推送能力')
        c.eq((await listNotifications()).unread, 3, '最终服务端未读数与浏览器角标一致为 3')
        c.eq(pushedAgain?.bellTitle, liveTitle(3), '最终 live 铃铛无故障提示并显示 3 条未读')
        c.eq(pushedAgain?.rows.filter((r) => r.title === finalTitle).length, 1, '最终实时推送的新通知只有一条')
        const finalShot = await shot('final-live-again')

        // ---------- 7. 异常日志、收尾证据 ----------
        const unexpectedExceptions = exceptions.slice()
        const unexpectedConsole = consoleErrors.filter((msg) => !EXPECTED_TRANSPORT_LOGS.some((re) => re.test(msg)))
        c.eq(unexpectedExceptions.length, 0, `全程无未捕获 JavaScript 异常：${unexpectedExceptions.slice(0, 4).join(' | ')}`)
        c.eq(unexpectedConsole.length, 0, `除明确的离线/SSE 阻断传输日志外无 console.error：${unexpectedConsole.slice(0, 4).join(' | ')}`)
        c.note(`真实 Chrome 1440×1080、Asia/Shanghai：单 SSE 共享连接（全程共发起 ${streamRequests.length} 次连接/重连请求，无重复并行握手），REST 与 SSE 未读数/列表一致；跨端指派实时到达、点读跳事项详情并同步角标、返回仍单连接、标未读/全部已读均持久化；断网降级「${downHint}」后恢复自动重连补回漏掉的「${offlineTitle}」；仅阻断 SSE 时保持 reconnecting，手动刷新 REST 可对账 2 条未读且未伪称 live，解除阻断自动恢复并再次实时收到「${finalTitle}」。忽略的预期传输 error 日志 ${consoleErrors.length - unexpectedConsole.length} 条，未捕获异常 ${exceptions.length} 条。截图 ${initialShot}、${pushShot}、${unreadShot}、${allReadShot}、${offlineShot}、${recoveredShot}、${blockedShot}、${manualShot}、${healedShot}、${finalShot}`)
      } finally {
        try {
          if (cdp) {
            await cdp.send('Network.setBlockedURLs', { urls: [] }).catch(() => {})
            await cdp.send('Network.emulateNetworkConditions', {
              offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'wifi',
            }).catch(() => {})
          }
        } catch { /* ignore */ }
      }
    },
  )

  try { cdp?.close?.() } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
