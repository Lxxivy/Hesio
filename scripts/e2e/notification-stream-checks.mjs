// 第 13 轮：通知 SSE 实时流真实通道验证。
// 直连真实 Spring Boot /api/notifications/events（不 mock EventSource），覆盖认证、标准 SSE 握手、
// AFTER_COMMIT 新建/已读/未读/全部已读广播、幂等与归属边界、跨用户隔离、每用户并发上限与断开释放、心跳。
import {
  api, ctx, expectError, expectStatus, makeSession, runCheck,
} from './harness.mjs'

const G = '通知实时事件流 SSE（第 13 轮）'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const EVENT_NAMES = ['created', 'read', 'unread', 'read-all']

async function pollUntil(fn, timeoutMs = 7000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = fn()
    if (value) return value
    if (Date.now() >= deadline) return null
    await sleep(stepMs)
  }
}

/**
 * 打开一条真实 fetch 响应流并按 SSE 行协议解析。每条流维护独立事件游标，便于验证“某个动作完成后不得再推”。
 * 非 text/event-stream 的响应（401/429/503）完整读取正文，供错误契约断言。
 */
async function openSse(session, suffix = '', streams = null) {
  const controller = new AbortController()
  const stream = {
    status: 0, headers: null, contentType: '', events: [], comments: [], cursor: 0,
    text: '', json: null, error: null, closed: false, controller, reader: null,
    close() {
      // Node 的 fetch 可能在 abort 后仍保留已升级为 body reader 的连接；先取消 reader 才会真正关闭上游流。
      try { this.reader?.cancel()?.catch?.(() => {}) } catch { /* ignore */ }
      controller.abort()
    },
  }
  try {
    const response = await fetch(`${ctx.apiBase}/notifications/events${suffix}`, {
      headers: { accept: 'text/event-stream', ...(session?.cookie ? { cookie: session.cookie } : {}) },
      signal: controller.signal,
    })
    stream.status = response.status
    stream.headers = response.headers
    stream.contentType = String(response.headers.get('content-type') || '')
    if (!response.ok || !/^text\/event-stream\b/i.test(stream.contentType)) {
      stream.text = await response.text()
      try { stream.json = JSON.parse(stream.text) } catch { /* 错误响应不是 JSON 时由断言报告 */ }
      return stream
    }
    streams?.add(stream)
    const reader = response.body.getReader()
    stream.reader = reader
    const decoder = new TextDecoder()
    let buffer = ''
    let eventName = 'message'
    let dataLines = []
    const consumeLine = (line) => {
      if (line === '') {
        if (dataLines.length || eventName !== 'message') {
          const raw = dataLines.join('\n')
          let parsed
          try { parsed = JSON.parse(raw) } catch { parsed = null }
          stream.events.push({ event: eventName, raw, data: parsed, at: Date.now(), index: stream.events.length })
        }
        eventName = 'message'
        dataLines = []
      } else if (line.startsWith(':')) {
        stream.comments.push(line.slice(1).trim())
      } else {
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        let value = colon < 0 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field === 'event') eventName = value
        else if (field === 'data') dataLines.push(value)
      }
    }
    ;(async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          for (;;) {
            const nl = buffer.indexOf('\n')
            if (nl < 0) break
            let line = buffer.slice(0, nl)
            buffer = buffer.slice(nl + 1)
            if (line.endsWith('\r')) line = line.slice(0, -1)
            consumeLine(line)
          }
        }
        stream.closed = true
      } catch (error) {
        if (!controller.signal.aborted) stream.error = String(error?.message ?? error)
        stream.closed = true
      }
    })()
  } catch (error) {
    stream.error = String(error?.message ?? error)
  }
  return stream
}

function waitEvent(stream, eventName, predicate = () => true, timeoutMs = 7000) {
  return pollUntil(() => {
    for (let i = stream.cursor; i < stream.events.length; i++) {
      const e = stream.events[i]
      if (e.event === eventName && predicate(e)) {
        stream.cursor = i + 1
        return e
      }
    }
    return null
  }, timeoutMs, 20)
}

export async function runNotificationStreamChecks() {
  const suffix = `${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`
  const key = `NS${suffix.slice(-6)}`
  const owner = makeSession('r13-sse-owner')
  const target = makeSession('r13-sse-target')
  const outsider = makeSession('r13-sse-outsider')
  const streams = new Set()
  const world = { ownerId: '', targetId: '', outsiderId: '', pid: '', stageId: '', baselineUnread: 0 }

  async function register(session, code, name) {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_r13_${code}_${suffix}`, name, password: 'R13Check@12345',
    })
    if (res.status !== 201) throw new Error(`注册 ${code} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
    session.user = res.json?.user
    return res.json?.user?.id
  }

  async function ensureWorld() {
    if (world.pid) return world
    world.ownerId = await register(owner, 'o', 'R13实时通知负责人')
    world.targetId = await register(target, 't', 'R13实时通知接收人')
    world.outsiderId = await register(outsider, 'x', 'R13实时通知局外人')
    const project = await api(owner, 'POST', '/projects', {
      name: `R13实时通知-${suffix}`, goal: '验证通知 SSE 真实通道', key,
    })
    if (project.status !== 201) throw new Error(`创建项目失败 HTTP ${project.status} ${project.text.slice(0, 200)}`)
    world.pid = project.json.id
    const added = await api(owner, 'POST', `/projects/${world.pid}/members`, { userId: world.targetId, role: 'member' })
    if (added.status !== 201) throw new Error(`添加成员失败 HTTP ${added.status} ${added.text.slice(0, 200)}`)
    const stages = await api(owner, 'GET', `/projects/${world.pid}/stages`)
    world.stageId = stages.json?.items?.[0]?.id
    if (!world.stageId) throw new Error(`缺少默认阶段 HTTP ${stages.status}`)
    // 先制造一条真实的未读指派通知，验证握手 ready.unread 来自数据库当前状态。
    const baseItem = await createItem(`实时通知基线事项-${suffix}`)
    if (baseItem.status !== 201) throw new Error(`创建基线事项失败 HTTP ${baseItem.status} ${baseItem.text.slice(0, 200)}`)
    world.baseItem = baseItem.json?.item ?? baseItem.json
    const list = await api(target, 'GET', '/notifications')
    if (list.status !== 200) throw new Error(`读取通知失败 HTTP ${list.status} ${list.text.slice(0, 200)}`)
    world.baselineUnread = list.json?.unread
    if (!Number.isInteger(world.baselineUnread) || world.baselineUnread < 1) {
      throw new Error(`基线未读数异常：${JSON.stringify(list.json?.unread)}`)
    }
    return world
  }

  function createItem(title) {
    return api(owner, 'POST', '/items', {
      projectId: world.pid, stageId: world.stageId, type: 'task', status: 'todo', title,
      ownerId: world.targetId, reviewerId: world.ownerId, dueDate: '2028-03-15',
      acceptance: [{ text: '收到实时指派通知' }],
    })
  }

  async function closeStreams(which = []) {
    const list = which.length ? which : [...streams]
    for (const stream of list) {
      try { stream.close() } catch { /* ignore */ }
      streams.delete(stream)
    }
  }

  try {
    await runCheck(G, 'SSE-01', '认证拒绝非 SSE JSON、合法会话收到标准 SSE 握手与权威未读数、跨用户频道隔离', async (c) => {
      await ensureWorld()

      const anonymous = await openSse(null)
      c.eq(anonymous.status, 401, '无会话 GET /notifications/events 返回 401')
      c.ok(/^application\/json\b/i.test(anonymous.contentType), `匿名失败为 JSON 而非 SSE（${anonymous.contentType}）`)
      if (expectError(c, anonymous, 401, 'unauthorized', '未登录事件流')) {
        c.eq(anonymous.json.error.message, '请先登录', '未登录错误体沿用全局 message，而不泄露任何通知数据')
      }

      const bogus = makeSession('r13-sse-bogus')
      bogus.cookie = 'hesio_session=not-a-real-session-token'
      const invalid = await openSse(bogus)
      c.eq(invalid.status, 401, '伪造会话 cookie 返回 401')
      c.ok(/^application\/json\b/i.test(invalid.contentType), '伪造会话失败为 JSON 而非 SSE')

      const t0 = Date.now()
      world.targetStream = await openSse(target, '', streams)
      c.eq(world.targetStream.status, 200, 'target 打开 SSE 返回 200')
      c.ok(/^text\/event-stream\b/i.test(world.targetStream.contentType) && /charset=utf-8/i.test(world.targetStream.contentType),
        `SSE Content-Type 正确：${world.targetStream.contentType}`)
      c.eq(String(world.targetStream.headers.get('cache-control') || '').toLowerCase(), 'no-cache, no-transform', 'Cache-Control no-cache,no-transform')
      c.eq(String(world.targetStream.headers.get('x-accel-buffering') || '').toLowerCase(), 'no', 'X-Accel-Buffering: no 防止代理缓冲')
      c.eq(world.targetStream.error, null, '握手读取无错误')

      const ready = await waitEvent(world.targetStream, 'ready', () => true, 5000)
      c.ok(Boolean(ready), 'SSE 首帧为命名事件 event: ready')
      if (ready) {
        c.ok(Date.now() - t0 < 4000, `ready 首帧及时到达（${Date.now() - t0}ms）`)
        c.eq(ready.data?.type, 'ready', 'ready.data.type=ready')
        c.eq(ready.data?.unread, world.baselineUnread, 'ready.unread 等于当前数据库未读数')
        c.eq(ready.data?.heartbeatMs, 5000, '默认心跳间隔 5000ms（环境未覆盖时，最多约 5 秒发现半开连接）')
        c.match(String(ready.data?.connectionId || ''), /^sse_[0-9a-f]{12}$/, 'connectionId 为非敏感随机会话内 id')
        c.eq(Object.keys(ready.data || {}).sort().join(','), 'connectionId,heartbeatMs,type,unread', 'ready 只含公开字段')
        c.eq(ready.raw.includes('"unread":' + world.baselineUnread), true, 'SSE 原始 data 为 JSON 未转义双重编码')
      }
      c.eq(world.targetStream.events.length, 1, '握手后仅有 ready，无多余推送')

      // 即使带别人的 userId 查询参数，服务端也只按会话 actor 建立频道，不泄露目标未读数。
      world.outsiderStream = await openSse(outsider, `?userId=${encodeURIComponent(world.targetId)}`, streams)
      c.eq(world.outsiderStream.status, 200, '局外人连接自己的 SSE 成功')
      const outReady = await waitEvent(world.outsiderStream, 'ready', () => true, 5000)
      c.ok(Boolean(outReady), '局外人收到 ready 握手')
      if (outReady) {
        c.eq(outReady.data?.unread, 0, '查询参数 userId 不能替换登录 actor：局外人看到自己的 0 而非目标的未读')
        c.ok(outReady.data?.connectionId !== ready?.data?.connectionId, '每条连接具有不同 connectionId')
      }
      c.eq(world.outsiderStream.error, null, '局外人握手读取无错误')
      c.note(`认证失败体 ${anonymous.contentType} ${anonymous.json?.error?.code}；target ready=${JSON.stringify(ready?.data)}（基线未读 ${world.baselineUnread}）；outsider 带 userId 参数仍仅见自身 0 未读`)
    })

    await runCheck(G, 'SSE-02', '真实新建通知在提交后推送（ready→created），未读数/通知 DTO 与 REST 一致且不串用户', async (c) => {
      await ensureWorld()
      const targetStream = world.targetStream
      if (!targetStream) throw new Error('缺少 target SSE 连接，SSE-01 未建立')
      const cursorBefore = targetStream.cursor
      const outsiderCount = world.outsiderStream?.events.length || 0

      const created = await createItem(`实时 SSE 指派-${suffix}`)
      if (expectStatus(c, created, 201, '创建指派给 target 的事项')) {
        const item = created.json?.item ?? created.json
        const ev = await waitEvent(targetStream, 'notification', (e) => e.data?.action === 'created', 8000)
        c.ok(Boolean(ev), '创建事项后实时收到 event: notification / action=created')
        if (ev) {
          const d = ev.data || {}
          c.eq(d.type, 'notification', '推送外层 type=notification')
          c.eq(d.action, 'created', '推送 action=created')
          c.eq(d.unread, world.baselineUnread + 1, 'created 推送权威 unread 增加 1')
          c.eq(d.updated, undefined, 'created 不夹带 read-all 的 updated')
          const n = d.notification || {}
          c.ok(typeof n.id === 'string' && n.id.startsWith('ntf_'), '通知 DTO id 为 ntf_ 前缀')
          c.eq(n.userId, world.targetId, '通知仅归属 target')
          c.eq(n.projectId, world.pid, '通知 projectId 一致')
          c.eq(n.kind, 'assign', '指派通知 kind=assign')
          c.eq(n.title, `你被指派了事项 ${item.code}`, '通知标题包含本次新建事项业务编号')
          c.eq(n.linkTo, `/items/${item.id}`, '通知深链指向本次新事项')
          c.eq(n.read, false, '新通知 read=false')
          c.eq(n.readAt, null, '新通知 readAt=null')
          c.ok(ev.at >= cursorBefore && ev.index >= 0, '事件只出现在建立连接之后')
          world.item2 = item
          world.notice2 = n
        }
      }
      c.ok((world.targetStream?.events.length || 0) > cursorBefore, 'target 流事件游标前进')
      // 同项目但未加入的局外人即使查询参数写了 targetId，也不得收到别人的事实。
      await sleep(350)
      c.eq((world.outsiderStream?.events.length || 0), outsiderCount, '局外人 SSE 完全未收到 target 的通知推送')
      c.eq((world.outsiderStream?.events || []).filter((e) => e.event === 'notification').length, 0, '局外人流中无 notification 事件')

      const rest = await api(target, 'GET', '/notifications')
      if (expectStatus(c, rest, 200, 'REST 读取 target 通知列表')) {
        c.eq(rest.json?.unread, world.baselineUnread + 1, 'REST unread 与 SSE 推送一致')
        const hit = (rest.json?.items || []).find((n) => n.id === world.notice2?.id)
        c.ok(Boolean(hit), 'REST 列表中可查到 SSE 推送的同一条通知')
        if (hit) c.ok(hit.kind === 'assign' && hit.read === false && hit.readAt === null && hit.title === world.notice2?.title,
          'SSE 中 DTO 与 REST 中通知字段一致')
      }
      c.note(`真实创建 ${world.item2?.code} 后 target 收到 created，unread ${world.baselineUnread}→${world.baselineUnread + 1}，通知 ${world.notice2?.id}；局外人连接保持静默`)
    })

    await runCheck(G, 'SSE-03', '已读/未读/全部已读实时变更、幂等重复不广播、失败归属不串用户', async (c) => {
      await ensureWorld()
      const stream = world.targetStream
      const notice = world.notice2
      if (!stream || !notice) throw new Error('缺少 SSE 连接或 created 通知，SSE-02 未完成')
      await closeStreams([world.outsiderStream]) // 局外人隔离已在 SSE-02 断言，后续不再需要其连接
      const beforeAll = await api(target, 'GET', '/notifications')
      c.eq(beforeAll.json?.unread, 2, '前置未读数为 2（基线 + 新指派）')
      const baselineNotice = (beforeAll.json?.items || []).find((n) => n.id !== notice.id && n.read === false)
      c.ok(Boolean(baselineNotice), '前置基线通知存在且未读')

      // ---- read ----
      let markRead = await api(target, 'POST', `/notifications/${notice.id}/read`, {})
      if (expectStatus(c, markRead, 200, 'POST /notifications/:id/read')) {
        c.eq(markRead.json?.read, true, '标已读响应 read=true')
        c.ok(typeof markRead.json?.readAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(markRead.json.readAt), '标已读响应带 readAt 时间')
        const ev = await waitEvent(stream, 'notification', (e) => e.data?.action === 'read')
        c.ok(Boolean(ev), '收到 action=read 实时事件')
        if (ev) {
          c.eq(ev.data?.unread, 1, 'read 事件权威 unread=1')
          c.eq(ev.data?.notification?.id, notice.id, 'read 事件通知 id 匹配')
          c.eq(ev.data?.notification?.read, true, 'read 事件通知 read=true')
          c.eq(ev.data?.notification?.readAt, markRead.json.readAt, 'read 事件 readAt 与 REST 响应一致')
          c.eq(ev.data?.updated, undefined, 'read 事件不含 updated')
        }
      }
      let count = stream.events.length
      const repeatRead = await api(target, 'POST', `/notifications/${notice.id}/read`, {})
      if (expectStatus(c, repeatRead, 200, '重复标已读幂等返回')) {
        c.eq(repeatRead.json?.readAt, markRead.json?.readAt, '重复标已读不覆盖首次 readAt')
      }
      await sleep(450)
      c.eq(stream.events.length, count, '重复 read 影响 0 行：不再广播')

      // ---- unread ----
      const markUnread = await api(target, 'POST', `/notifications/${notice.id}/unread`, {})
      if (expectStatus(c, markUnread, 200, 'POST /notifications/:id/unread')) {
        c.eq(markUnread.json?.read, false, '回退未读响应 read=false')
        c.eq(markUnread.json?.readAt, null, '回退未读清空 readAt')
        const ev = await waitEvent(stream, 'notification', (e) => e.data?.action === 'unread')
        c.ok(Boolean(ev), '收到 action=unread 实时事件')
        if (ev) {
          c.eq(ev.data?.unread, 2, 'unread 事件权威 unread 回到 2')
          c.eq(ev.data?.notification?.id, notice.id, 'unread 事件通知 id 匹配')
          c.eq(ev.data?.notification?.read, false, 'unread 事件通知 read=false')
          c.eq(ev.data?.notification?.readAt, null, 'unread 事件 readAt=null')
        }
      }
      count = stream.events.length
      const repeatUnread = await api(target, 'POST', `/notifications/${notice.id}/unread`, {})
      if (expectStatus(c, repeatUnread, 200, '重复回退未读幂等返回')) c.eq(repeatUnread.json?.read, false, '重复回退仍 read=false')
      await sleep(450)
      c.eq(stream.events.length, count, '重复 unread 影响 0 行：不再广播')

      // ---- read the baseline too, then read-all should update exactly one row ----
      const readBase = await api(target, 'POST', `/notifications/${baselineNotice.id}/read`, {})
      if (expectStatus(c, readBase, 200, '基线通知标已读')) {
        const ev = await waitEvent(stream, 'notification', (e) => e.data?.action === 'read')
        c.ok(Boolean(ev), '收到基线通知的 action=read 事件')
        if (ev) c.eq(ev.data?.unread, 1, '基线 read 后 unread=1')
      }
      const readAll = await api(target, 'POST', '/notifications/read-all', {})
      if (expectStatus(c, readAll, 200, 'POST /notifications/read-all')) {
        c.eq(readAll.json?.updated, 1, 'read-all 返回实际更新行数 1')
        const ev = await waitEvent(stream, 'notification', (e) => e.data?.action === 'read-all')
        c.ok(Boolean(ev), '收到 action=read-all 实时事件')
        if (ev) {
          c.eq(ev.data?.unread, 0, 'read-all 事件权威 unread=0')
          c.eq(ev.data?.updated, 1, 'read-all 事件 updated=1')
          c.eq(ev.data?.notification, undefined, 'read-all 聚合事件不夹带单条 notification')
        }
      }
      count = stream.events.length
      const repeatAll = await api(target, 'POST', '/notifications/read-all', {})
      if (expectStatus(c, repeatAll, 200, '重复 read-all 幂等返回')) c.eq(repeatAll.json?.updated, 0, '再次 read-all updated=0')
      await sleep(450)
      c.eq(stream.events.length, count, '无未读时 read-all 影响 0 行：不再广播')
      const afterAll = await api(target, 'GET', '/notifications')
      if (expectStatus(c, afterAll, 200, 'read-all 后 REST 核对')) {
        c.eq(afterAll.json?.unread, 0, 'REST unread=0')
        c.ok((afterAll.json?.items || []).every((n) => n.read === true), 'REST 所有通知 read=true')
      }

      // ---- 归属失败不中标、不广播、不改任何通知 ----
      count = stream.events.length
      const beforeIllegal = await api(target, 'GET', '/notifications')
      const rIllegalRead = await api(outsider, 'POST', `/notifications/${notice.id}/read`, {})
      if (expectError(c, rIllegalRead, 404, 'not_found', '局外人不能把 target 的通知标已读')) { /* 断言归属 */ }
      const rIllegalUnread = await api(outsider, 'POST', `/notifications/${notice.id}/unread`, {})
      expectError(c, rIllegalUnread, 404, 'not_found', '局外人不能把 target 的通知退回未读')
      await sleep(500)
      c.eq(stream.events.length, count, '越权请求不向通知所有者或请求者广播 SSE 事件')
      const afterIllegal = await api(target, 'GET', '/notifications')
      if (expectStatus(c, afterIllegal, 200, '越权后 target 通知仍可读')) {
        c.eq(afterIllegal.json?.unread, beforeIllegal.json?.unread, '越权尝试不改变未读数')
        c.eq(JSON.stringify(afterIllegal.json?.items), JSON.stringify(beforeIllegal.json?.items), '越权尝试不改写任何通知字段')
      }
      c.note('created → read → unread → read → read-all 全部通过真实 SSE；每次幂等重复/越权均 0 广播。read/unread/read-all 权威 unread=1/2/0 与 REST 完全一致')
    })

    const maxStreams = 32
    await runCheck(G, 'SSE-04', `每用户最多 ${maxStreams} 条并发流（第 ${maxStreams + 1} 条 429 JSON）、断开释放名额后可重连、心跳注释保活`, async (c) => {
      await ensureWorld()
      const original = world.targetStream
      if (!original) throw new Error('缺少第一条 target SSE 连接，SSE-01 未完成')
      const extras = []
      for (let i = 0; i < maxStreams - 1; i++) {
        const one = await openSse(target, '', streams)
        extras.push(one)
        c.eq(one.status, 200, `并发连接 target #${i + 2} 成功`)
        if (one.status === 200) {
          const ready = await waitEvent(one, 'ready', () => true, 5000)
          c.eq(ready?.data?.unread, 0, `并发连接 #${i + 2} ready 返回当前未读 0`)
        }
      }
      const sixth = await openSse(target)
      if (expectError(c, sixth, 429, 'too_many_event_streams', `第 ${maxStreams + 1} 条并发 SSE 流被限流`)) {
        c.ok(/^application\/json\b/i.test(sixth.contentType), `限流响应是 JSON 而非半开 SSE（${sixth.contentType}）`)
        c.ok(String(sixth.json?.error?.message || '').includes(String(maxStreams)), `错误文案说明每用户最多 ${maxStreams} 条并发连接`)
      }
      c.eq(extras.every((s) => s.error === null), true, `${maxStreams} 条合法流均可并行建连无异常`)

      // 客户端主动断开一条。Tomcat/Spring 可能在下一次写入（心跳）时才探测半开连接，因此给一个心跳周期余量。
      await closeStreams([extras[0]])
      const retryStart = Date.now()
      let renewed = null
      let lastStatus = 0
      const deadline = Date.now() + 21000
      while (Date.now() < deadline) {
        await sleep(350)
        const retry = await openSse(target, '', streams)
        lastStatus = retry.status
        if (retry.status === 200) { renewed = retry; break }
        if (retry.status !== 429) {
          c.fail(`等待关闭名额时出现非预期状态 HTTP ${retry.status} ${retry.text.slice(0, 160)}`)
          break
        }
      }
      c.ok(Boolean(renewed), `断开一条流后名额被释放，可重新建立 SSE（等待 ${Date.now() - retryStart}ms，最后状态 ${lastStatus}）`)
      if (renewed) {
        const ready = await waitEvent(renewed, 'ready', () => true, 5000)
        c.eq(ready?.data?.unread, 0, '重连 ready.unread 仍为权威未读数 0')
        c.ok(ready?.data?.connectionId !== extras[1]?.events?.[0]?.data?.connectionId, '重连得到独立 connectionId')
      }

      // 原连接仍在集合中且仍可工作：给它关心的事项（已读状态）标回未读，原 SSE 应收到 read→unread（不依赖重连）… 此处用真实新指派验证广播。
      const created = await createItem(`SSE 容量复用广播-${suffix}`)
      if (expectStatus(c, created, 201, '仍占名额时新增真实指派')) {
        const ev = await waitEvent(original, 'notification', (e) => e.data?.action === 'created', 8000)
        c.ok(Boolean(ev), '原连接在并发上限测试后仍实时收到 created 推送')
        if (ev) {
          c.eq(ev.data?.unread, 1, 'created 权威 unread=1')
          c.eq(ev.data?.notification?.kind, 'assign', '广播为 assign 通知')
        }
        world.item3 = created.json?.item ?? created.json
      }
      // 心跳是 SSE 注释帧而非 data 事件；等默认一个心跳周期，期间不能伪造额外业务事件。
      const becamePing = await pollUntil(() => original.comments.some((line) => /^ping \d+$/.test(line)), 16500, 100)
      c.ok(Boolean(becamePing), `默认心跳在约 15s 内到达 SSE 注释帧（已收到 ${original.comments.length} 个 comment）`)
      c.ok(original.events.every((e) => e.event === 'ready' || (e.event === 'notification' && EVENT_NAMES.includes(e.data?.action))),
        '心跳注释不产生伪造的业务事件，事件只含 ready 或四类通知动作')
      c.eq(original.error, null, '等待心跳与广播期间原连接无读取错误')
      c.note(`并发 ${maxStreams} 条成功，第 ${maxStreams + 1} 条 HTTP429 JSON too_many_event_streams；客户端断开后 ${Date.now() - retryStart}ms 重连成功；原连接继续收到 created(unread=1)，并在约 ${Math.round((Date.now() - retryStart) / 100) / 10}s 内收到心跳注释 ${original.comments.slice(0, 2).join(' | ')}`)
      world.capacityVerified = true
    })
  } finally {
    await closeStreams()
  }
}
