import {
  runCheck,
  api,
  expectStatus,
  expectError,
  makeSession,
  ctx,
} from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const KINDS = ['assign', 'review', 'mention', 'change', 'system', 'blocked']
const G = 'FR-11 通知与订阅'

/**
 * FR-11 通知中心与订阅（真实 Spring Boot + MySQL）。
 * 覆盖：事件生产者（指派/验收/提及）与 projectId 归属、去重、旧行兼容；
 * 已读/未读/全部已读/筛选/越权隔离；订阅目录、默认全开、校验与持久化；
 * 退订实际抑制分发并可恢复；成员移出后的项目隔离与历史可见性。
 */
export async function runNotifChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = { key: `NF${rnd}A`, key2: `Q${rnd}B`, pid: '', pid2: '' }
  const db = { db: ctx.opts.dbName }
  const q = (sql, params = []) => mysqlQuery(sql, params, db)
  const num = (v) => Number(v ?? 0)
  const issueOf = (res, path) => {
    const list = Array.isArray(res.json?.error?.details) ? res.json.error.details : []
    return list.find((i) => i && i.path === path)
  }
  const notifRows = (userId) => q(
    'SELECT id, user_id, project_id, kind, title, detail, link_to, `read`, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at ASC, id ASC',
    [userId],
  )
  const subRows = (userId, projectId = null) => projectId
    ? q('SELECT user_id, project_id, kind, enabled, updated_at FROM notification_subscriptions WHERE user_id = ? AND project_id = ? ORDER BY kind ASC', [userId, projectId])
    : q('SELECT user_id, project_id, kind, enabled, updated_at FROM notification_subscriptions WHERE user_id = ? ORDER BY project_id ASC, kind ASC', [userId])
  const entryOf = (res, pid) => (res.json?.projects ?? []).find((p) => p.projectId === pid)
  const allTrue = (kinds) => KINDS.every((k) => kinds?.[k] === true)

  const owner = makeSession('notifOwner')
  const a = makeSession('notifA')
  const b = makeSession('notifB')
  const v = makeSession('notifViewer')
  const outsider = makeSession('notifOutsider')
  const u = {}
  const register = async (session, key, name, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_nf_${token}_${key}`,
      name,
      password: 'Notif@12345',
      email: `nf_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  // ───────────────────────── NF-01：生产者、DTO、项目归属与去重 ─────────────────────────
  await runCheck(G, 'NF-01', '通知生产者：指派/验收/提及落库 project_id，DTO 完整、@提及识别、同标题去重且不影响业务', async (c) => {
    // 注册时 short_name 取姓名首字；让五个人首字互不相同，避免 @甲 被其他 short_name（如「通」）误匹配。
    u.owner = await register(owner, 'owner', `负责人通知-${suffix}`, c)
    u.a = await register(a, 'a', `甲通知-${suffix}`, c)
    u.b = await register(b, 'b', `乙通知-${suffix}`, c)
    u.v = await register(v, 'v', `只读通知-${suffix}`, c)
    u.x = await register(outsider, 'x', `外部通知-${suffix}`, c)
    if (!u.owner || !u.a || !u.b || !u.v || !u.x) return

    const pr = await api(owner, 'POST', '/projects', { name: `通知中心回归 ${suffix}`, goal: '验证 FR-11 通知与订阅', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[u.a, 'member'], [u.b, 'member'], [u.v, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加成员 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取阶段')) return
    fx.stageId = st.json?.items?.[0]?.id
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    const newItem = (actor, body) => api(actor, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, type: 'task',
      acceptance: [{ text: '满足验收条件', done: false }], ...body,
    })
    const patch = (actor, id, body) => api(actor, 'PATCH', `/items/${id}`, body)

    const disc = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: '通知回归讨论' })
    if (!expectStatus(c, disc, 201, '创建讨论')) return
    fx.disc1 = disc.json
    // 事实 1：提及
    if (!expectStatus(c, await api(a, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: `@${u.a.name} 请确认接口联调结论与验收排期。` }), 201, '甲提及自己（由负责人@甲）')) return
    // 这里消息作者是甲，@甲不会通知自己；改为负责人发消息 @甲、@乙。
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: `@${u.a.name} 请确认接口联调结论与验收排期。` }), 201, '负责人提及甲')) return
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: `@${u.b.name} 请补充压测报告中的并发数据。` }), 201, '负责人提及乙')) return

    // 事实 2：负责人创建并指派给甲、乙
    const t1 = await newItem(owner, { title: `通知回归交付事项 ${suffix}`, ownerId: u.a.id, reviewerId: u.a.id })
    if (!expectStatus(c, t1, 201, '创建事项 t1 指派甲')) return
    fx.t1 = t1.json
    const t2 = await newItem(owner, { title: `通知回归被打回事项 ${suffix}`, ownerId: u.a.id, reviewerId: u.a.id })
    if (!expectStatus(c, t2, 201, '创建事项 t2 指派甲')) return
    fx.t2 = t2.json
    const t3 = await newItem(owner, { title: `通知回归乙验收事项 ${suffix}`, ownerId: u.b.id, reviewerId: u.b.id })
    if (!expectStatus(c, t3, 201, '创建事项 t3 指派乙')) return
    fx.t3 = t3.json

    // 事实 3：验收通过与驳回
    if (!expectStatus(c, await patch(owner, fx.t1.id, { status: 'doing' }), 200, 't1→doing')) return
    if (!expectStatus(c, await patch(owner, fx.t1.id, { status: 'review' }), 200, 't1→review')) return
    if (!expectStatus(c, await patch(owner, fx.t1.id, { status: 'done' }), 200, 't1→done 验收通过')) return
    if (!expectStatus(c, await patch(owner, fx.t2.id, { status: 'doing' }), 200, 't2→doing')) return
    if (!expectStatus(c, await patch(owner, fx.t2.id, { status: 'review' }), 200, 't2→review')) return
    if (!expectStatus(c, await patch(owner, fx.t2.id, { status: 'doing', reason: '证据与交付范围不符，请补充' }), 200, 't2 驳回→doing')) return
    if (!expectStatus(c, await patch(owner, fx.t3.id, { status: 'doing' }), 200, 't3→doing')) return
    if (!expectStatus(c, await patch(owner, fx.t3.id, { status: 'review' }), 200, 't3→review')) return
    if (!expectStatus(c, await patch(owner, fx.t3.id, { status: 'done' }), 200, 't3→done')) return

    const listA = await api(a, 'GET', '/notifications')
    if (!expectStatus(c, listA, 200, '甲通知列表')) return
    const aItems = listA.json?.items ?? []
    c.eq(aItems.length, 5, '甲收到 5 条：指派 2、验收 2、提及 1')
    c.eq(listA.json?.unread, 5, '甲未读 5')
    const find = (items, kind, code) => items.find((n) => n.kind === kind && n.title.includes(code))
    const aAssign1 = find(aItems, 'assign', fx.t1.code)
    const aReviewPass = find(aItems, 'review', `验收通过：${fx.t1.code}`)
    const aReviewReject = find(aItems, 'review', `验收驳回：${fx.t2.code}`)
    const aMention = aItems.find((n) => n.kind === 'mention')
    if (!c.ok(aAssign1 && aReviewPass && aReviewReject && aMention, '甲的通知类型/标题齐全（指派、验收通过、验收驳回、提及）')) return

    for (const [n, label] of [[aAssign1, '指派'], [aReviewPass, '验收通过'], [aReviewReject, '验收驳回'], [aMention, '提及']]) {
      for (const key of ['id', 'userId', 'projectId', 'kind', 'title', 'detail', 'linkTo', 'createdAt']) {
        c.ok(typeof n[key] === 'string' && n[key].length > 0, `${label}通知 ${key} 为非空字符串`)
      }
      c.eq(n.projectId, fx.pid, `${label}通知 projectId 归属项目`)
      c.eq(n.userId, u.a.id, `${label}通知 userId 归属收件人`)
      c.eq(n.read, false, `${label}通知初始未读`)
      c.eq(n.readAt, null, `${label}通知初始 readAt 为空`)
      c.match(n.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, `${label}通知 createdAt 为 ISO 时间`)
    }
    c.eq(aAssign1.title, `你被指派了事项 ${fx.t1.code}`, '指派通知标题')
    c.eq(aAssign1.detail, `${u.owner.name} 将「${fx.t1.title}」指派给你`, '指派通知 detail 含操作者与事项标题')
    c.eq(aAssign1.linkTo, `/items/${fx.t1.id}`, '指派通知 linkTo 指向事项详情')
    c.eq(aReviewPass.detail, `${u.owner.name} 验收通过了「${fx.t1.title}」`, '验收通过 detail')
    c.eq(aReviewPass.linkTo, `/items/${fx.t1.id}`, '验收通过 linkTo')
    c.ok(aReviewReject.detail.includes('驳回') && aReviewReject.detail.includes('证据与交付范围不符'), '验收驳回 detail 带驳回原因')
    c.eq(aReviewReject.linkTo, `/items/${fx.t2.id}`, '验收驳回 linkTo')
    c.eq(aMention.title, `${u.owner.name} 在讨论中提到了你`, '提及通知标题')
    c.ok(aMention.detail.includes('接口联调结论与验收排期'), '提及通知 detail 为消息摘要')
    c.eq(aMention.linkTo, `/discussions?project=${fx.pid}&discussion=${fx.disc1.id}`, '提及通知 linkTo 指向所属项目的讨论上下文')
    c.ok(!aItems.some((n) => n.kind === 'mention' && n.detail.includes('并发数据')), '甲不会收到仅 @乙 的消息提及')

    const rowsA = notifRows(u.a.id)
    c.eq(rowsA.length, 5, 'DB 中甲 5 行通知')
    c.eq(rowsA.filter((r) => r.project_id === fx.pid).length, 5, 'DB 中甲的通知均落库 project_id')
    c.eq(num(rowsA.filter((r) => r.kind === 'assign').length), 2, 'DB 指派生 2 行')
    c.eq(rowsA.filter((r) => r['read'] === '0').length, 5, 'DB 通知 read=0 未读')
    c.ok(rowsA.some((r) => r.kind === 'assign' && r.title === `你被指派了事项 ${fx.t1.code}` && r.project_id === fx.pid), 'DB 指派标题与 project_id 和 DTO 一致')

    const listB = await api(b, 'GET', '/notifications')
    if (expectStatus(c, listB, 200, '乙通知列表')) {
      const bItems = listB.json?.items ?? []
      const tally = (k) => bItems.filter((n) => n.kind === k).length
      c.eq(bItems.length, 3, '乙收到 3 条：指派 1、验收 1、提及 1')
      c.eq([tally('assign'), tally('review'), tally('mention')].join(','), '1,1,1', '乙通知类型计数')
      c.eq(listB.json?.unread, 3, '乙未读 3')
      c.ok(bItems.every((n) => n.projectId === fx.pid && n.userId === u.b.id), '乙通知归属正确')
      c.ok(bItems.some((n) => n.kind === 'mention' && n.detail.includes('并发数据')), '乙收到被 @ 的提及')
    }
    for (const [session, label] of [[owner, '负责人（均为操作者）'], [v, '只读成员'], [outsider, '非成员']]) {
      const res = await api(session, 'GET', '/notifications')
      if (!expectStatus(c, res, 200, `${label}通知列表`)) continue
      c.eq((res.json?.items ?? []).length, 0, `${label}未收到通知`)
      c.eq(res.json?.unread, 0, `${label}未读为 0`)
    }

    // 去重：同一事项仅标题更新不重复指派通知；同项目同标题同链接的 @ 提及在窗口内不重复落库。
    if (!expectStatus(c, await patch(owner, fx.t1.id, { title: `${fx.t1.title}（补充说明）` }), 200, '负责人仅修改事项标题')) return
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: `@${u.a.name} 再次提醒：本窗口内不重复通知。` }), 201, '窗口内再次 @甲')) return
    const afterDedupe = await api(a, 'GET', '/notifications')
    if (expectStatus(c, afterDedupe, 200, '去重后甲通知列表')) {
      c.eq((afterDedupe.json?.items ?? []).length, 5, '重复指派/窗口内重复提及不新增通知')
      c.eq(afterDedupe.json?.unread, 5, '去重后未读数不变')
    }
    c.eq(notifRows(u.a.id).length, 5, 'DB 去重后仍为 5 行')
    const detail = await api(owner, 'GET', `/items/${fx.t1.id}`)
    if (expectStatus(c, detail, 200, '标题更新后读取事项')) {
      c.eq(detail.json?.title, `${fx.t1.title}（补充说明）`, '标题业务修改生效')
      c.eq(detail.json?.status, 'done', '通知去重不影响事项状态')
    }
    fx.t1TitleB = `${fx.t1.title}（补充说明）`
    c.note('甲 5 条（指派 2 / 验收 2 / 提及 1，projectId 全部归属）；乙 3 条；负责人/只读/非成员 0 条；去重后仍 5 行且标题修改生效')
  })

  // ───────────────────────── NF-02：已读、未读、筛选、越权与旧行兼容 ─────────────────────────
  await runCheck(G, 'NF-02', '通知已读/未读/全部已读：幂等、仅本人可操作、未读过滤与 kind/projectId 筛选、旧行 project_id=NULL 兼容', async (c) => {
    if (!fx.pid || !fx.t1) { c.fail('NF-01 夹具缺失'); return }
    const anon = makeSession('notifAnon')
    const list0 = await api(a, 'GET', '/notifications')
    if (!expectStatus(c, list0, 200, '甲初始通知列表')) return
    const items0 = list0.json?.items ?? []
    const target = items0.find((n) => n.kind === 'assign' && n.title.includes(fx.t1.code))
    const second = items0.find((n) => n.id !== target?.id && n.kind === 'review')
    if (!target || !second) { c.fail('缺少用于已读验证的通知（指派/验收）'); return }
    fx.assignN = target.id

    await expectError(c, await api(anon, 'GET', '/notifications'), 401, null, '未登录不能读取通知')
    await expectError(c, await api(anon, 'POST', `/notifications/${target.id}/read`), 401, null, '未登录不能标记已读')
    await expectError(c, await api(anon, 'POST', '/notifications/read-all'), 401, null, '未登录不能全部已读')
    await expectError(c, await api(b, 'POST', `/notifications/${target.id}/read`), 404, 'not_found', '乙不能标记甲的已读')
    await expectError(c, await api(outsider, 'POST', `/notifications/${target.id}/read`), 404, 'not_found', '非成员不能标记甲的已读')
    await expectError(c, await api(a, 'POST', '/notifications/no-such-notification/read'), 404, 'not_found', '不存在的通知返回 404')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 5, '越权尝试不影响甲的未读数')

    const lim = await api(a, 'GET', '/notifications?limit=2')
    if (expectStatus(c, lim, 200, 'limit=2 查询')) {
      c.eq((lim.json?.items ?? []).length, 2, 'limit=2 只返回 2 条')
      c.eq(lim.json?.unread, 5, 'limit 不影响 unread 总数')
    }
    await expectError(c, await api(a, 'GET', '/notifications?limit=0'), 400, 'validation_error', 'limit=0 非法')
    await expectError(c, await api(a, 'GET', '/notifications?limit=101'), 400, 'validation_error', 'limit=101 超上限')
    const badKind = await api(a, 'GET', '/notifications?kind=bogus')
    if (expectError(c, badKind, 400, 'validation_error', '未知 kind 被拒绝')) {
      c.includes((badKind.json?.error?.details ?? []).map((i) => i?.path), 'kind', '未知 kind 的 issue path')
      c.ok(issueOf(badKind, 'kind')?.message?.includes('未知的通知事件类型'), '未知 kind 的 issue 指明事件类型')
    }
    for (const [kind, expected] of [['assign', 2], ['review', 2], ['mention', 1]]) {
      const res = await api(a, 'GET', `/notifications?kind=${kind}`)
      if (!expectStatus(c, res, 200, `kind=${kind} 筛选`)) continue
      c.eq((res.json?.items ?? []).length, expected, `kind=${kind} 返回 ${expected} 条`)
      c.ok((res.json?.items ?? []).every((n) => n.kind === kind), `kind=${kind} 结果类型一致`)
      c.eq(res.json?.unread, 5, `kind=${kind} 不影响 unread 总数`)
    }
    const proj = await api(a, 'GET', `/notifications?projectId=${fx.pid}`)
    if (expectStatus(c, proj, 200, '按项目筛选')) {
      c.eq((proj.json?.items ?? []).length, 5, '按项目筛选返回甲的 5 条')
      c.ok((proj.json?.items ?? []).every((n) => n.projectId === fx.pid), '按项目筛选结果 projectId 一致')
    }
    const otherProj = await api(outsider, 'GET', `/notifications?projectId=${fx.pid}`)
    if (expectStatus(c, otherProj, 200, '非成员按项目筛选不报错')) {
      c.eq((otherProj.json?.items ?? []).length, 0, '非成员按项目筛选为空，不泄露通知')
    }

    // 标记已读（幂等）
    const r1 = await api(a, 'POST', `/notifications/${target.id}/read`)
    let stamp1 = null
    if (expectStatus(c, r1, 200, '甲标记指派通知已读')) {
      c.eq(r1.json?.id, target.id, '标记已读返回同一通知')
      c.eq(r1.json?.read, true, '标记已读后 read=true')
      c.match(r1.json?.readAt, /^\d{4}-\d{2}-\d{2}T/, '标记已读写入 readAt')
      stamp1 = r1.json?.readAt
    }
    const r2 = await api(a, 'POST', `/notifications/${target.id}/read`)
    if (expectStatus(c, r2, 200, '重复标记已读幂等')) {
      c.eq(r2.json?.read, true, '重复已读仍为 true')
      c.eq(r2.json?.readAt, stamp1, '重复已读不覆盖首次 readAt')
    }
    const unread1 = await api(a, 'GET', '/notifications?unread=1')
    if (expectStatus(c, unread1, 200, 'unread=1 查询')) {
      c.eq((unread1.json?.items ?? []).length, 4, '未读筛选返回 4 条')
      c.eq(unread1.json?.unread, 4, '未读数降为 4')
      c.ok(!(unread1.json?.items ?? []).some((n) => n.id === target.id), '未读筛选不包含已读通知')
      c.ok((unread1.json?.items ?? []).every((n) => n.read === false), '未读筛选结果全部 read=false')
    }
    const unreadAssign = await api(a, 'GET', '/notifications?unread=1&kind=assign')
    if (expectStatus(c, unreadAssign, 200, 'unread=1&kind=assign 组合筛选')) {
      c.eq((unreadAssign.json?.items ?? []).length, 1, '未读的指派通知仅剩 1 条')
      c.eq(unreadAssign.json?.items?.[0]?.projectId, fx.pid, '组合筛选结果归属项目')
    }
    const assignAll = await api(a, 'GET', '/notifications?kind=assign')
    if (expectStatus(c, assignAll, 200, '已读后按类型筛选仍返回全部')) {
      c.eq((assignAll.json?.items ?? []).length, 2, 'kind=assign 不因已读而隐藏已读项')
      c.ok((assignAll.json?.items ?? []).some((n) => n.id === target.id && n.read === true), '已读项仍在类型筛选结果中')
    }

    // 退回未读
    await expectError(c, await api(b, 'POST', `/notifications/${target.id}/unread`), 404, 'not_found', '乙不能退回甲的已读')
    const u1 = await api(a, 'POST', `/notifications/${target.id}/unread`)
    if (expectStatus(c, u1, 200, '甲将通知退回未读')) {
      c.eq(u1.json?.read, false, '退回未读后 read=false')
      c.eq(u1.json?.readAt, null, '退回未读清空 readAt')
    }
    const u2 = await api(a, 'POST', `/notifications/${target.id}/unread`)
    if (expectStatus(c, u2, 200, '对未读通知再次退回幂等')) {
      c.eq(u2.json?.read, false, '幂等退回仍未读')
      c.eq(u2.json?.readAt, null, '幂等退回 readAt 仍为空')
    }
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 5, '退回未读后未读恢复为 5')
    let rows = notifRows(u.a.id)
    c.eq(rows.find((r) => r.id === target.id)?.['read'], '0', 'DB 中退回未读 read=0')
    c.eq(rows.find((r) => r.id === target.id)?.read_at, null, 'DB 中退回未读 read_at 置空')

    // 部分已读 → 全部已读
    await expectStatus(c, await api(a, 'POST', `/notifications/${target.id}/read`), 200, '再次标记指派已读')
    await expectStatus(c, await api(a, 'POST', `/notifications/${second.id}/read`), 200, '标记验收通知已读')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 3, '已读 2 条后未读 3')
    const readAll = await api(a, 'POST', '/notifications/read-all')
    if (expectStatus(c, readAll, 200, '甲全部已读')) {
      c.eq(readAll.json?.updated, 3, '全部已读仅更新剩余 3 条未读')
    }
    const allAfter = await api(a, 'GET', '/notifications')
    if (expectStatus(c, allAfter, 200, '全部已读后查询')) {
      c.eq(allAfter.json?.unread, 0, '未读数归零')
      c.eq((allAfter.json?.items ?? []).length, 5, '历史通知仍全部保留')
      c.ok((allAfter.json?.items ?? []).every((n) => n.read === true && typeof n.readAt === 'string'), '全部通知 read=true 且带 readAt')
    }
    const readAllAgain = await api(a, 'POST', '/notifications/read-all')
    if (expectStatus(c, readAllAgain, 200, '再次全部已读幂等')) c.eq(readAllAgain.json?.updated, 0, '无未读时 updated=0')
    const bReadAll = await api(b, 'POST', '/notifications/read-all')
    if (expectStatus(c, bReadAll, 200, '乙全部已读')) c.eq(bReadAll.json?.updated, 3, '乙自身 3 条被标记已读')
    c.eq((await api(b, 'GET', '/notifications')).json?.unread, 0, '乙未读归零')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 0, '乙操作不影响甲')

    // 旧数据兼容：project_id 为 NULL 的历史通知仍可读、可已读、不被项目筛选带入。
    const legacyId = `ntf-legacy-${token}`
    q(
      'INSERT INTO notifications (id, user_id, project_id, kind, title, detail, link_to, `read`, created_at, read_at) VALUES (?, ?, NULL, ?, ?, ?, ?, 0, ?, NULL)',
      [legacyId, u.a.id, 'system', '历史系统通知', '旧数据 project_id 为空', '/workbench', '2025-01-01T00:00:00.000Z'],
    )
    fx.legacyId = legacyId
    const mixed = await api(a, 'GET', '/notifications')
    if (expectStatus(c, mixed, 200, '含旧行的通知列表')) {
      const legacy = (mixed.json?.items ?? []).find((n) => n.id === legacyId)
      c.eq(mixed.json?.unread, 1, '旧未读通知计入 unread')
      c.eq((mixed.json?.items ?? []).length, 6, '旧行与新行一并返回')
      c.ok(!!legacy, '旧行出现在列表')
      if (legacy) {
        c.eq(legacy.projectId, null, '旧行 projectId 为 null')
        c.eq(legacy.kind, 'system', '旧行保留 kind')
        c.eq(legacy.linkTo, '/workbench', '旧行保留 linkTo')
        c.eq(legacy.createdAt, '2025-01-01T00:00:00.000Z', '旧行保留 createdAt')
        c.eq(legacy.read, false, '旧行 read=false')
      }
    }
    const onlyLegacy = await api(a, 'GET', '/notifications?unread=1')
    if (expectStatus(c, onlyLegacy, 200, '仅未读筛选含旧行')) {
      c.eq((onlyLegacy.json?.items ?? []).length, 1, '未读只剩旧行')
      c.eq(onlyLegacy.json?.items?.[0]?.id, legacyId, '未读项即旧行')
    }
    const byProj = await api(a, 'GET', `/notifications?projectId=${fx.pid}`)
    if (expectStatus(c, byProj, 200, '项目筛选排除 project_id=NULL 旧行')) {
      c.eq((byProj.json?.items ?? []).length, 5, '项目筛选只返回归属项目的 5 条')
      c.ok(!(byProj.json?.items ?? []).some((n) => n.id === legacyId), '项目筛选不含旧行')
    }
    const legacyRead = await api(a, 'POST', `/notifications/${legacyId}/read`)
    if (expectStatus(c, legacyRead, 200, '旧行可标记已读')) c.eq(legacyRead.json?.read, true, '旧行已读生效')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 0, '旧行已读后未读归零')
    rows = notifRows(u.a.id)
    c.eq(rows.length, 6, 'DB 中甲共 6 行（5 条业务 + 1 条旧数据）')
    c.note('未登录 401；越权 404；kind=assign/review/mention 分别 2/2/1 且 unread 恒定；已读/退回幂等；read-all 更新 3 后二次 0；project_id=NULL 旧行可读可已读且被项目筛选排除')
  })

  // ───────────────────────── NF-03：订阅目录、默认值、校验与持久化 ─────────────────────────
  await runCheck(G, 'NF-03', '通知订阅：目录与默认全开、按项目独立、空/未知/非布尔原子拒绝、部分更新持久化且不产生通知', async (c) => {
    if (!fx.pid || !u.a) { c.fail('前置夹具缺失'); return }
    const pr2 = await api(owner, 'POST', '/projects', { name: `通知隔离项目 ${suffix}`, goal: '验证订阅按项目隔离', key: fx.key2 })
    if (!expectStatus(c, pr2, 201, '创建第二个项目')) return
    fx.pid2 = pr2.json?.id ?? ''
    if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid2}/members`, { userId: u.a.id, role: 'member' }), 201, '甲加入第二个项目')) return

    const cat = await api(a, 'GET', '/notifications/subscriptions')
    if (!expectStatus(c, cat, 200, 'GET /notifications/subscriptions')) return
    const kinds = cat.json?.kinds ?? []
    c.eq(kinds.map((k) => k.key).join(','), KINDS.join(','), '订阅目录 6 类事件及固定顺序')
    c.ok(kinds.every((k) => typeof k.label === 'string' && k.label.length > 0 && typeof k.description === 'string' && k.description.length > 0), '每类事件有标签与说明')
    const aEntry = entryOf(cat, fx.pid)
    const aEntry2 = entryOf(cat, fx.pid2)
    c.ok(!!aEntry && !!aEntry2, '甲的订阅项目含两个已加入项目')
    if (aEntry) {
      c.eq(aEntry.role, 'member', '甲在项目 1 角色 member')
      c.eq(aEntry.name, `通知中心回归 ${suffix}`, '订阅条目含项目名')
      c.eq(aEntry.status, 'active', '订阅条目含项目状态')
      c.ok(allTrue(aEntry.kinds), '无记录时六类事件默认全部订阅')
      c.eq((aEntry.pausedKinds ?? []).length, 0, '默认无暂停类型')
      c.eq(aEntry.updatedAt, null, '默认未设置 updatedAt 为空')
    }
    for (const pid of [fx.pid, fx.pid2]) {
      const e2 = entryOf(cat, pid)
      if (e2) c.eq(KINDS.map((k) => e2.kinds?.[k]).join(','), KINDS.map(() => 'true').join(','), `${pid === fx.pid ? '项目 1' : '项目 2'} kinds 六键均为 true`)
    }
    const ownerCat = await api(owner, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, ownerCat, 200, '负责人订阅列表')) {
      c.eq(entryOf(ownerCat, fx.pid)?.role, 'owner', '负责人的订阅条目角色为 owner')
      c.ok(allTrue(entryOf(ownerCat, fx.pid)?.kinds), '负责人的项目订阅默认全开')
    }
    const outCat = await api(outsider, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, outCat, 200, '非成员订阅列表')) {
      c.eq((outCat.json?.projects ?? []).length, 0, '非成员订阅项目列表为空')
      c.eq((outCat.json?.kinds ?? []).length, 6, '非成员仍可取得订阅目录')
    }
    await expectError(c, await api(makeSession('notifAnon2'), 'GET', '/notifications/subscriptions'), 401, null, '未登录不能读取订阅')
    c.eq(subRows(u.a.id).length, 0, '初始无订阅覆盖行（全部走默认）')

    // 校验：空、未知、非布尔、混合，一次原子拒绝
    for (const [label, body] of [['空对象', {}], ['kinds 为空对象', { kinds: {} }]]) {
      const res = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, body)
      if (expectError(c, res, 400, 'validation_error', `${label} 被拒绝`)) {
        c.includes((res.json?.error?.details ?? []).map((i) => i?.path), 'kinds', `${label} 的 issue path 为 kinds`)
        c.ok(issueOf(res, 'kinds')?.message?.includes('kinds 必须是非空的订阅对象'), `${label} 提示 kinds 必须是非空订阅对象`)
      }
    }
    const unknown = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { bogus: true } })
    if (expectError(c, unknown, 400, 'validation_error', '未知事件类型被拒绝')) {
      c.includes((unknown.json?.error?.details ?? []).map((i) => i?.path), 'kinds.bogus', '未知事件 issue path 精确到键')
      c.ok(issueOf(unknown, 'kinds.bogus')?.message?.includes('未知的通知事件类型：bogus'), '未知事件 issue 说明事件名')
    }
    const nonBool = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: 'yes' } })
    if (expectError(c, nonBool, 400, 'validation_error', '非布尔开关被拒绝')) {
      c.includes((nonBool.json?.error?.details ?? []).map((i) => i?.path), 'kinds.assign', '非布尔 issue path 精确到键')
      c.ok(issueOf(nonBool, 'kinds.assign')?.message?.includes('订阅开关必须是布尔值'), '非布尔 issue 说明开关必须为布尔值')
    }
    const mixed = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: true, bogus: true, review: 'no' } })
    if (expectError(c, mixed, 400, 'validation_error', '混合非法值整体拒绝')) {
      const paths = (mixed.json?.error?.details ?? []).map((i) => i?.path).sort()
      c.eq(paths.join(','), 'kinds.bogus,kinds.review', '混合请求一次返回两个 issue')
    }
    await expectError(c, await api(outsider, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: false } }), 404, 'not_found', '非成员不能写订阅（按项目不存在处理）')
    await expectError(c, await api(makeSession('notifAnon3'), 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: false } }), 401, null, '未登录不能写订阅')
    c.eq(subRows(u.a.id).length, 0, '全部非法请求不产生任何持久化')
    const afterBad = await api(a, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, afterBad, 200, '非法请求后读取订阅')) {
      const e = entryOf(afterBad, fx.pid)
      c.ok(allTrue(e?.kinds) && e?.updatedAt === null, '非法请求后订阅仍为默认全开')
    }

    // 部分更新：只写 assign=false
    const s1 = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: false } })
    if (!expectStatus(c, s1, 200, '甲关闭项目 1 指派通知')) return
    c.eq(s1.json?.ok, true, '保存返回 ok=true')
    c.eq((s1.json?.kinds ?? []).length, 6, '保存响应返回 6 类目录')
    let saved = s1.json?.project
    c.ok(!!saved, '保存响应含 project 条目')
    if (saved) {
      c.eq(saved.projectId, fx.pid, '保存响应 projectId')
      c.eq(saved.kinds?.assign, false, 'assign 被关闭')
      c.ok(saved.kinds?.review === true && saved.kinds?.mention === true && saved.kinds?.change === true && saved.kinds?.system === true && saved.kinds?.blocked === true, '未提交的类型保持默认开启')
      c.eq((saved.pausedKinds ?? []).join(','), 'assign', 'pausedKinds 仅 assign')
      c.ok(typeof saved.updatedAt === 'string' && saved.updatedAt.length > 0, '保存后 updatedAt 非空')
    }
    fx.aSub1At = saved?.updatedAt
    let rowsA = subRows(u.a.id, fx.pid)
    c.eq(rowsA.length, 1, '仅写入一行（assign）')
    c.eq(rowsA[0]?.kind, 'assign', '持久化 kind=assign')
    c.eq(rowsA[0]?.enabled, '0', '持久化 enabled=0')
    c.eq(rowsA[0]?.updated_at, fx.aSub1At, '持久化 updated_at 与响应一致')
    c.eq(rowsA[0]?.project_id, fx.pid, '持久化 project_id 正确')
    c.eq(subRows(u.a.id, fx.pid2).length, 0, '项目 2 不产生任何行（按项目隔离）')
    c.eq(subRows(u.b.id).length, 0, '乙的订阅不被甲修改')
    const bCat = await api(b, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, bCat, 200, '乙读取订阅')) {
      const e = entryOf(bCat, fx.pid)
      c.ok(allTrue(e?.kinds) && e?.updatedAt === null, '乙在项目 1 仍默认全开')
    }
    const ownerAgain = await api(owner, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, ownerAgain, 200, '负责人再次读取订阅')) {
      const e = entryOf(ownerAgain, fx.pid)
      c.ok(allTrue(e?.kinds) && e?.updatedAt === null, '负责人订阅不受成员甲影响')
    }
    const aRead1 = await api(a, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, aRead1, 200, '甲回读订阅')) {
      const e = entryOf(aRead1, fx.pid)
      c.eq(e?.kinds?.assign, false, '回读 assign=false')
      c.eq(e?.updatedAt, fx.aSub1At, '回读 updatedAt 一致')
      c.ok(allTrue(entryOf(aRead1, fx.pid2)?.kinds), '回读项目 2 仍默认全开')
    }

    // 第二次部分更新：只提交 review/system=false，保留 assign=false
    const s2 = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { review: false, system: false } })
    if (!expectStatus(c, s2, 200, '甲关闭 review 与 system')) return
    saved = s2.json?.project
    c.ok(saved?.kinds?.assign === false && saved?.kinds?.review === false && saved?.kinds?.mention === true && saved?.kinds?.change === true && saved?.kinds?.system === false && saved?.kinds?.blocked === true, '部分更新保留既有 assign=false 并仅改动提交的两类')
    c.eq((saved?.pausedKinds ?? []).join(','), 'assign,review,system', 'pausedKinds 按目录顺序列出三类暂停')
    c.ok(typeof saved?.updatedAt === 'string' && saved.updatedAt.length > 0, '第二次保存 updatedAt 非空')
    fx.aSub2At = saved?.updatedAt
    rowsA = subRows(u.a.id, fx.pid)
    c.eq(rowsA.length, 3, '累计 3 行订阅覆盖（assign/review/system）')
    const byKind = Object.fromEntries(rowsA.map((r) => [r.kind, r]))
    c.eq([byKind.assign?.enabled, byKind.review?.enabled, byKind.system?.enabled].join(','), '0,0,0', '三类均为 enabled=0')
    c.eq(byKind.assign?.updated_at, fx.aSub1At, '未提交的 assign 行 updated_at 保持不变')
    c.eq(byKind.review?.updated_at, fx.aSub2At, 'review 行 updated_at 为最新')
    c.eq(byKind.system?.updated_at, fx.aSub2At, 'system 行 updated_at 为最新')

    // 第二个项目独立保存，不串项目
    const s3 = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid2}`, { kinds: { change: false } })
    if (!expectStatus(c, s3, 200, '甲在项目 2 关闭 change')) return
    c.eq(s3.json?.project?.kinds?.change, false, '项目 2 change=false')
    c.ok(allTrue({ ...s3.json?.project?.kinds, change: true }), '项目 2 其余类型仍开启')
    c.eq((s3.json?.project?.pausedKinds ?? []).join(','), 'change', '项目 2 pausedKinds 仅 change')
    c.eq(subRows(u.a.id, fx.pid2).length, 1, '项目 2 一行覆盖')
    const aRead2 = await api(a, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, aRead2, 200, '再次回读甲订阅')) {
      c.eq((aRead2.json?.projects ?? []).length, 2, '甲仍看到两个项目')
      const e1 = entryOf(aRead2, fx.pid)
      c.eq((e1?.pausedKinds ?? []).join(','), 'assign,review,system', '项目 1 暂停集合不被项目 2 的保存覆盖')
      c.eq(e1?.updatedAt, fx.aSub2At, '项目 1 updatedAt 不被项目 2 修改')
      const e2 = entryOf(aRead2, fx.pid2)
      c.eq((e2?.pausedKinds ?? []).join(','), 'change', '项目 2 暂停集合为 change')
      c.ok(allTrue({ ...e2?.kinds, change: true }), '项目 2 其余五类仍为 true')
    }
    c.eq(notifRows(u.a.id).length, 6, '保存订阅开关本身不产生任何通知')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 0, '保存订阅后未读仍为 0')
    c.note('目录 6 类默认全开；空/未知/非布尔/混合/非成员 404/未登录 401 全部拒绝且零写入；assign→review,review+system→项目 2 change 三次部分保存行数 3+1 与 updated_at/pausedKinds 均逐项核对')
  })

  // ───────────────────────── NF-04：退订抑制分发、恢复后送达、业务不失败 ─────────────────────────
  await runCheck(G, 'NF-04', '订阅生效：关闭指派/验收/提及后真实生产者不再落通知且业务成功，恢复后送达，历史保留', async (c) => {
    if (!fx.t1 || !fx.t2 || !fx.disc1 || !u.a || !u.owner) { c.fail('前置夹具缺失'); return }
    const newItem = (actor, body) => api(actor, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, type: 'task',
      acceptance: [{ text: '满足验收条件', done: false }], ...body,
    })
    const patch = (actor, id, body) => api(actor, 'PATCH', `/items/${id}`, body)
    const rowsA = () => notifRows(u.a.id)
    const baseCount = rowsA().length
    c.eq(baseCount, 6, '初始甲 6 行（5 业务 + 1 旧行）')

    // 关闭期间：assign
    const t4 = await newItem(owner, { title: `通知抑制事项 ${suffix}`, ownerId: u.a.id, reviewerId: u.a.id })
    if (!expectStatus(c, t4, 201, '关闭 assign 期间创建并指派 t4')) return
    fx.t4 = t4.json
    c.eq(fx.t4.owner?.id, u.a.id, '业务成功：t4 负责人仍为甲')
    c.eq(fx.t4.status, 'todo', '业务成功：t4 初始待开始')
    c.eq(rowsA().length, baseCount, 'assign 关闭时不新增指派通知')
    c.ok(!rowsA().some((r) => r.kind === 'assign' && r.title.includes(fx.t4.code)), 'DB 中不存在 t4 指派通知')

    // 关闭期间：review（t2 当前 doing）
    const r2a = await patch(owner, fx.t2.id, { status: 'review' })
    const r2b = await patch(owner, fx.t2.id, { status: 'done' })
    if (!expectStatus(c, r2a, 200, 't2→review') || !expectStatus(c, r2b, 200, 't2→done 验收通过（review 关闭）')) return
    c.eq(r2b.json?.status, 'done', '业务成功：t2 验收通过状态为 done')
    c.eq(rowsA().length, baseCount, 'review 关闭时验收通过不新增通知')
    c.ok(!rowsA().some((r) => r.title === `验收通过：${fx.t2.code}`), 'DB 中不存在 t2 验收通过通知')
    c.eq(rowsA().filter((r) => r.kind === 'review').length, 2, '之前已送达的 2 条验收历史仍保留')

    // 关闭期间：mention
    const offMention = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { mention: false } })
    if (!expectStatus(c, offMention, 200, '甲关闭 mention')) return
    c.eq((offMention.json?.project?.pausedKinds ?? []).join(','), 'assign,review,mention,system', '关闭提及后暂停集合按目录顺序')
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: `@${u.a.name} 退订期间的提及不应通知。` }), 201, '关闭 mention 期间负责人 @甲')) return
    c.eq(rowsA().length, baseCount, 'mention 关闭时 @提及不落通知')
    c.eq(rowsA().filter((r) => r.kind === 'mention').length, 1, '历史 1 条提及仍保留')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 0, '关闭期间未读保持 0')

    // 恢复 assign / review / mention，system 保持关闭
    const on = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: true, review: true, mention: true } })
    if (!expectStatus(c, on, 200, '甲恢复 assign/review/mention')) return
    const pk = on.json?.project?.kinds
    c.ok(pk?.assign === true && pk?.review === true && pk?.mention === true && pk?.change === true && pk?.system === false, '恢复三类后仅 system 保持关闭')
    c.eq((on.json?.project?.pausedKinds ?? []).join(','), 'system', 'pausedKinds 仅剩 system')
    const rowsOn = subRows(u.a.id, fx.pid)
    const en = Object.fromEntries(rowsOn.map((r) => [r.kind, r.enabled]))
    c.eq(rowsOn.length, 4, '恢复后订阅覆盖行 4 条（未提交的 change 仍无行）')
    c.eq([en.assign, en.review, en.mention, en.system, en.change ?? 'none'].join(','), '1,1,1,0,none', 'DB enabled 与恢复结果一致')

    // 恢复后：assign 送达
    const t5 = await newItem(owner, { title: `通知恢复回归 ${suffix}`, ownerId: u.a.id, reviewerId: u.a.id })
    if (!expectStatus(c, t5, 201, '恢复后创建并指派 t5')) return
    fx.t5 = t5.json
    let un = await api(a, 'GET', '/notifications?unread=1')
    let uItems = un.json?.items ?? []
    let n = uItems.find((x) => x.kind === 'assign' && x.title === `你被指派了事项 ${fx.t5.code}`)
    if (!c.ok(!!n, '恢复后指派通知送达') || !expectStatus(c, un, 200, '恢复后未读列表')) {
      c.fail(`恢复后未读列表：${un.status} ${un.text?.slice(0, 240)}`)
    }
    if (n) {
      c.eq(n.detail, `${u.owner.name} 将「${fx.t5.title}」指派给你`, '恢复后指派 detail')
      c.eq(n.linkTo, `/items/${fx.t5.id}`, '恢复后指派 linkTo')
      c.eq(n.projectId, fx.pid, '恢复后指派 projectId')
      c.eq(n.userId, u.a.id, '恢复后指派收件人')
      c.eq(n.read, false, '恢复后指派未读')
      c.eq(n.readAt, null, '恢复后指派 readAt 为空')
    }
    c.eq(un.json?.unread, 1, '恢复后未读 1')
    c.eq(rowsA().length, baseCount + 1, '恢复后 assign 落库 1 行')

    // 仅标题更新：去重仍生效，不重复指派
    fx.t5Title = `${fx.t5.title}（补充说明）`
    const titleOnly = await patch(owner, fx.t5.id, { title: fx.t5Title })
    if (!expectStatus(c, titleOnly, 200, '派发后仅修改 t5 标题')) return
    c.eq(titleOnly.json?.title, fx.t5Title, '标题更新生效')
    c.eq(rowsA().length, baseCount + 1, '仅改标题不重复派发通知')
    c.eq((await api(a, 'GET', '/notifications?unread=1')).json?.unread, 1, '仅改标题后未读仍为 1')

    // 恢复后：review 送达
    for (const st of ['doing', 'review', 'done']) {
      const res = await patch(owner, fx.t5.id, { status: st })
      if (!expectStatus(c, res, 200, `t5→${st}`)) return
      if (st === 'done') c.eq(res.json?.status, 'done', 't5 验收通过')
    }
    un = await api(a, 'GET', '/notifications?unread=1')
    uItems = un.json?.items ?? []
    n = uItems.find((x) => x.kind === 'review' && x.title === `验收通过：${fx.t5.code}`)
    if (expectStatus(c, un, 200, '验收恢复后未读列表')) {
      c.eq(un.json?.unread, 2, '验收送达后未读 2')
      if (c.ok(!!n, '恢复后验收通过通知送达')) {
        c.eq(n.detail, `${u.owner.name} 验收通过了「${fx.t5Title}」`, '恢复后验收 detail 使用更新后的标题')
        c.eq(n.linkTo, `/items/${fx.t5.id}`, '恢复后验收 linkTo')
        c.eq(n.projectId, fx.pid, '恢复后验收 projectId')
        c.eq(n.read, false, '恢复后验收未读')
      }
    }
    c.eq(rowsA().length, baseCount + 2, '恢复后验收落库 1 行（累计 +2）')

    // 恢复后：mention 送达（新讨论 → 新链接，不受旧窗口去重影响）
    const disc2 = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: `通知恢复讨论 ${suffix}` })
    if (!expectStatus(c, disc2, 201, '创建第二个讨论')) return
    fx.disc2 = disc2.json
    const msgText = `@${u.a.name} 恢复提及通知后的回归确认消息。`
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc2.id}/messages`, { body: msgText }), 201, '恢复后 @甲')) return
    un = await api(a, 'GET', '/notifications?unread=1')
    uItems = un.json?.items ?? []
    n = uItems.find((x) => x.kind === 'mention' && x.linkTo === `/discussions?project=${fx.pid}&discussion=${fx.disc2.id}`)
    if (expectStatus(c, un, 200, '提及恢复后未读列表')) {
      c.eq(un.json?.unread, 3, '提及送达后未读 3')
      if (c.ok(!!n, '恢复后提及通知送达')) {
        c.eq(n.title, `${u.owner.name} 在讨论中提到了你`, '恢复后提及标题')
        c.ok(n.detail.includes('恢复提及通知后的回归确认消息'), '恢复后提及 detail 含消息摘要')
        c.eq(n.projectId, fx.pid, '恢复后提及 projectId')
        c.eq(n.read, false, '恢复后提及未读')
      }
    }
    c.eq(rowsA().length, baseCount + 3, '恢复后提及落库 1 行（累计 +3，共 9 行）')
    c.eq(rowsA().filter((r) => r.project_id === fx.pid).length, 8, '项目 1 通知 8 行全部带 project_id；旧行 project_id 仍 NULL')
    c.eq(notifRows(u.b.id).length, 3, '乙的通知数量不受甲订阅影响')
    // 恢复 change 类型：仅修改开关不产生通知
    const ch = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { change: true } })
    if (expectStatus(c, ch, 200, '甲恢复 change 订阅')) c.eq(ch.json?.project?.kinds?.change, true, 'change=true 已保存')
    c.eq(subRows(u.a.id, fx.pid).length, 5, '五类订阅覆盖全部显式保存')
    c.eq(rowsA().length, baseCount + 3, '修改订阅开关不产生通知')
    c.note('assign 关闭→t4 未通知；review 关闭→t2 通过未通知；mention 关闭→@未通知；全部业务成功；恢复后 t5 指派/验收与新讨论提及各送达 1 条（未读 1→2→3，行 6→7→8→9），历史 2 条验收/1 条提及仍在')
  })

  // ───────────────────────── NF-05：成员移出后的项目范围与历史 ─────────────────────────
  await runCheck(G, 'NF-05', '成员移出后的通知隔离：项目筛选隐藏历史但通知保留可读可标记，移出后新 @ 不再送达，订阅不可再写', async (c) => {
    if (!fx.pid || !fx.pid2 || !fx.disc2 || !fx.t5) { c.fail('前置夹具缺失'); return }
    const before = notifRows(u.a.id)
    c.eq(before.length, 9, '移出前甲共 9 行通知')
    c.eq(before.filter((r) => r.project_id === fx.pid).length, 8, '移出前项目 1 有 8 行')
    const subBefore = subRows(u.a.id, fx.pid)
    c.eq(subBefore.length, 5, '移出前甲在项目 1 有 5 条订阅覆盖')
    const del = await api(owner, 'DELETE', `/projects/${fx.pid}/members/${u.a.id}`)
    if (!expectStatus(c, del, [200, 204], '负责人将甲移出项目 1')) return
    const memAfter = await api(owner, 'GET', `/projects/${fx.pid}/members`)
    if (expectStatus(c, memAfter, 200, '移出后成员列表')) c.ok(!(memAfter.json?.items ?? []).some((m) => (m.userId ?? m.user?.id ?? m.id) === u.a.id), '甲已不在成员列表')

    const cat = await api(a, 'GET', '/notifications/subscriptions')
    if (expectStatus(c, cat, 200, '移出后读取甲的订阅')) {
      const pids = (cat.json?.projects ?? []).map((p) => p.projectId)
      c.eq(pids.length, 1, '移出后订阅项目仅剩仍在的项目 2')
      c.eq(pids[0], fx.pid2, '订阅仍含项目 2')
      c.ok(!pids.includes(fx.pid), '订阅项目不再包含被移出的项目 1')
      const e2 = entryOf(cat, fx.pid2)
      c.eq((e2?.pausedKinds ?? []).join(','), 'change', '项目 2 的 change=false 保留')
      c.ok(allTrue({ ...e2?.kinds, change: true }), '项目 2 其他类型仍为 true')
      c.eq((cat.json?.kinds ?? []).length, 6, '订阅目录保持完整（六类）')
    }
    const filtered = await api(a, 'GET', `/notifications?projectId=${fx.pid}`)
    if (expectStatus(c, filtered, 200, '移出后按原项目筛选通知')) {
      c.eq((filtered.json?.items ?? []).length, 0, '非成员按项目筛选返回空列表（不泄露历史通知）')
      c.eq(filtered.json?.unread, 3, 'unread 仍为账号全局未读 3')
    }
    const filteredUnread = await api(a, 'GET', `/notifications?unread=1&projectId=${fx.pid}`)
    if (expectStatus(c, filteredUnread, 200, '移出后按项目+未读筛选')) c.eq((filteredUnread.json?.items ?? []).length, 0, '项目+未读组合筛选同样为空')
    const mine = await api(a, 'GET', '/notifications')
    if (expectStatus(c, mine, 200, '移出后读取个人全部通知')) {
      const list = mine.json?.items ?? []
      c.eq(list.length, 9, '个人通知中心仍保留全部 9 条历史')
      c.eq(list.filter((n) => n.projectId === fx.pid).length, 8, '其中 8 条仍带原 projectId')
      c.eq(list.filter((n) => n.projectId === null).length, 1, '旧数据 1 条 projectId 为 null')
      c.eq(mine.json?.unread, 3, '全局未读仍为 3')
      c.eq(list.filter((n) => n.read === false).length, 3, '未读项全部来自原项目 1 的历史事件')
    }
    const other = await api(a, 'GET', `/notifications?projectId=${fx.pid2}`)
    if (expectStatus(c, other, 200, '移出后按仍在的项目 2 筛选')) c.eq((other.json?.items ?? []).length, 0, '项目 2 无通知')

    const deniedSub = await api(a, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { assign: true } })
    await expectError(c, deniedSub, 404, 'not_found', '移出后不能再写原项目订阅')
    c.eq(subRows(u.a.id, fx.pid).length, 5, '被拒绝的订阅写入不改动原行')
    c.eq(subRows(u.a.id, fx.pid)[0]?.updated_at, subBefore[0]?.updated_at, '原订阅行 updated_at 未被触碰')

    // 移出后不再收到原项目的 @ 提及
    if (!expectStatus(c, await api(owner, 'POST', `/discussions/${fx.disc2.id}/messages`, { body: `@${u.a.name} 移出后不应再收到提醒。` }), 201, '移出后负责人在原讨论 @甲')) return
    c.eq(notifRows(u.a.id).length, 9, '移出后原项目的 @ 不再落库')
    c.eq((await api(a, 'GET', '/notifications')).json?.unread, 3, '移出后未读仍为 3')

    // 历史通知仍可在个人通知中心标记已读
    const mineNow = await api(a, 'GET', '/notifications')
    const unreadItems = (mineNow.json?.items ?? []).filter((n) => n.read === false)
    const t5Assign = unreadItems.find((n) => n.kind === 'assign' && n.title.includes(fx.t5.code))
    if (c.ok(!!t5Assign, '移出后仍能看到原项目的未读历史通知')) {
      const rd = await api(a, 'POST', `/notifications/${t5Assign.id}/read`)
      if (expectStatus(c, rd, 200, '移出后标记历史通知已读')) {
        c.eq(rd.json?.read, true, '历史通知已读生效')
        c.eq(rd.json?.projectId, fx.pid, '历史通知仍保留原 projectId')
      }
      c.eq((await api(a, 'GET', '/notifications')).json?.unread, 2, '个人未读由 3 降为 2')
      c.eq((await api(a, 'GET', `/notifications?projectId=${fx.pid}`)).json?.items?.length, 0, '已读历史仍不通过项目筛选泄露')
    }
    c.eq(notifRows(u.a.id).length, 9, '移出与标记已读不删除任何通知行')
    c.eq(notifRows(u.a.id).filter((r) => r.project_id === fx.pid).length, 8, '原项目通知行仍保留 8 条')
    c.eq(subRows(u.a.id, fx.pid).length, 5, '移出后订阅覆盖行保留（范围不可见）')
    c.eq(notifRows(u.b.id).length, 3, '乙的历史通知不受甲移出影响')
    c.note('移出后订阅项目仅项目 2（change 仍 false）；按原项目筛选 0 条但 unread=3；个人通知仍 9 条（8 条原项目 + 1 条 NULL 旧行）；原 @ 不落库；历史通知可标记已读（未读 3→2）；DB 行保留 9/8/5/3')
  })

  // ───────────────────────── NF-06：阻塞 / 解除阻塞事件通知 ─────────────────────────
  await runCheck(G, 'NF-06', '阻塞事件通知：登记/解除阻塞通知负责人并落库 project_id，本人操作不通知，退订 blocked 抑制分发且业务成功，恢复后送达', async (c) => {
    if (!fx.pid || !fx.stageId || !u.b || !u.owner) { c.fail('前置夹具缺失'); return }
    const newItem = (actor, body) => api(actor, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, type: 'task',
      acceptance: [{ text: '满足验收条件', done: false }], ...body,
    })
    const rowsB = () => notifRows(u.b.id)
    const baseB = rowsB().length
    c.eq(baseB, 3, '阻塞回归前乙有 3 条历史通知')

    const t6 = await newItem(owner, { title: `阻塞回归事项 ${suffix}`, ownerId: u.b.id, reviewerId: u.b.id })
    if (!expectStatus(c, t6, 201, '创建并指派阻塞回归事项 t6')) return
    fx.t6 = t6.json
    c.eq(fx.t6.owner?.id, u.b.id, 't6 负责人为乙')
    c.eq(rowsB().length, baseB + 1, '创建并指派 t6 产生 1 条指派通知')
    c.eq((await api(b, 'GET', '/notifications')).json?.unread, 1, '阻塞前乙未读 1（t6 指派）')

    const blockReason = '等待供应商接口联调排期'
    const blocked = await api(owner, 'POST', `/items/${fx.t6.id}/block`, { reason: blockReason, waitingOn: '供应商' })
    if (!expectStatus(c, blocked, 200, '负责人登记 t6 阻塞')) return
    c.eq(blocked.json?.blocked, true, '登记阻塞后事项 blocked=true')
    c.eq(blocked.json?.blockReason, blockReason, 'blockReason 保存原因')
    c.eq(rowsB().length, baseB + 2, '负责人登记阻塞后乙新增 1 条阻塞通知')
    let un = await api(b, 'GET', '/notifications?unread=1')
    if (!expectStatus(c, un, 200, '阻塞后乙未读列表')) return
    c.eq(un.json?.unread, 2, '阻塞送达后乙未读 2')
    let bn = (un.json?.items ?? []).find((n) => n.kind === 'blocked' && n.title === `事项被阻塞：${fx.t6.code}`)
    if (!c.ok(!!bn, '乙收到登记阻塞通知（kind=blocked）')) return
    c.eq(bn.detail, `${u.owner.name} 将「${fx.t6.title}」登记为阻塞：${blockReason}`, '阻塞通知 detail 含操作者、事项标题和原因')
    c.eq(bn.linkTo, `/items/${fx.t6.id}`, '阻塞通知 linkTo 指向事项详情')
    c.eq(bn.projectId, fx.pid, '阻塞通知 projectId 归属项目')
    c.eq(bn.userId, u.b.id, '阻塞通知收件人为事项负责人乙')
    c.eq(bn.read, false, '阻塞通知初始未读')
    c.eq(bn.readAt, null, '阻塞通知初始 readAt 为空')
    c.match(bn.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, '阻塞通知 createdAt 为 ISO 时间')
    fx.blockedNtfId = bn.id
    let dbRow = rowsB().find((r) => r.id === bn.id)
    c.eq(dbRow?.kind, 'blocked', 'DB 阻塞通知 kind=blocked')
    c.eq(dbRow?.project_id, fx.pid, 'DB 阻塞通知落库 project_id')
    c.eq(dbRow?.title, `事项被阻塞：${fx.t6.code}`, 'DB 阻塞通知标题与 DTO 一致')

    await expectError(c, await api(owner, 'POST', `/items/${fx.t6.id}/block`, { reason: '重复登记' }), 409, 'conflict', '已阻塞事项重复登记返回 409')
    c.eq(rowsB().length, baseB + 2, '重复登记失败不新增通知')

    const unblocked = await api(owner, 'DELETE', `/items/${fx.t6.id}/block`)
    if (!expectStatus(c, unblocked, 200, '负责人解除 t6 阻塞')) return
    c.eq(unblocked.json?.blocked, false, '解除阻塞后事项 blocked=false')
    c.eq(unblocked.json?.blockReason, null, '解除阻塞清空 blockReason')
    c.eq(rowsB().length, baseB + 3, '负责人解除阻塞后乙再新增 1 条通知')
    un = await api(b, 'GET', '/notifications?unread=1')
    if (!expectStatus(c, un, 200, '解除阻塞后乙未读列表')) return
    c.eq(un.json?.unread, 3, '解除通知送达后乙未读 3')
    bn = (un.json?.items ?? []).find((n) => n.kind === 'blocked' && n.title === `阻塞已解除：${fx.t6.code}`)
    if (!c.ok(!!bn, '乙收到解除阻塞通知')) return
    c.eq(bn.detail, `${u.owner.name} 解除了「${fx.t6.title}」的阻塞`, '解除阻塞通知 detail 含操作者与事项标题')
    c.eq(bn.linkTo, `/items/${fx.t6.id}`, '解除阻塞通知 linkTo 指向事项详情')
    c.eq(bn.projectId, fx.pid, '解除阻塞通知归属项目')
    c.eq(bn.userId, u.b.id, '解除阻塞通知收件人乙')
    c.eq(bn.read, false, '解除阻塞通知未读')
    c.eq(bn.readAt, null, '解除阻塞通知 readAt 为空')
    await expectError(c, await api(owner, 'DELETE', `/items/${fx.t6.id}/block`), 409, 'conflict', '再次解除未阻塞事项返回 409')
    c.eq(rowsB().length, baseB + 3, '重复解除失败不新增通知')

    // 事项负责人本人操作阻塞/解除：业务生效，但不给自己发通知。
    const selfBlock = await api(b, 'POST', `/items/${fx.t6.id}/block`, { reason: '负责人自行登记阻塞' })
    if (!expectStatus(c, selfBlock, 200, '乙登记自己负责的事项阻塞')) return
    c.eq(selfBlock.json?.blocked, true, '乙本人登记阻塞生效')
    c.eq(rowsB().length, baseB + 3, '负责人本人登记阻塞不通知自己')
    const selfUnblock = await api(b, 'DELETE', `/items/${fx.t6.id}/block`)
    if (!expectStatus(c, selfUnblock, 200, '乙解除自己负责的事项阻塞')) return
    c.eq(selfUnblock.json?.blocked, false, '乙本人解除阻塞生效')
    c.eq(rowsB().length, baseB + 3, '负责人本人解除阻塞不通知自己')
    c.eq((await api(b, 'GET', '/notifications')).json?.unread, 3, '本人阻塞/解除操作不改变乙未读数')

    // 退订 blocked：登记与解除仍成功，但不再落通知。
    const off = await api(b, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { blocked: false } })
    if (!expectStatus(c, off, 200, '乙关闭项目 1 的 blocked 订阅')) return
    c.eq(off.json?.project?.kinds?.blocked, false, 'blocked 开关为 false')
    c.eq((off.json?.project?.pausedKinds ?? []).join(','), 'blocked', 'pausedKinds 仅 blocked')
    c.eq((off.json?.kinds ?? []).length, 6, '保存响应仍返回六类目录')
    c.eq(subRows(u.b.id, fx.pid).length, 1, '仅持久化 blocked 1 行订阅覆盖')
    c.eq(subRows(u.b.id, fx.pid)[0]?.kind, 'blocked', '持久化 kind=blocked')
    c.eq(subRows(u.b.id, fx.pid)[0]?.enabled, '0', '持久化 enabled=0')
    const offBlock = await api(owner, 'POST', `/items/${fx.t6.id}/block`, { reason: '退订期间不应通知' })
    if (!expectStatus(c, offBlock, 200, '退订期间负责人登记 t6 阻塞')) return
    c.eq(offBlock.json?.blocked, true, 'blocked 关闭时登记阻塞业务仍成功')
    c.eq(rowsB().length, baseB + 3, 'blocked 关闭时登记阻塞不落通知')
    const offUnblock = await api(owner, 'DELETE', `/items/${fx.t6.id}/block`)
    if (!expectStatus(c, offUnblock, 200, '退订期间负责人解除 t6 阻塞')) return
    c.eq(offUnblock.json?.blocked, false, 'blocked 关闭时解除阻塞业务仍成功')
    c.eq(rowsB().length, baseB + 3, 'blocked 关闭时解除阻塞不落通知')
    c.eq((await api(b, 'GET', '/notifications')).json?.unread, 3, '退订期间乙未读保持 3')
    c.eq(rowsB().filter((r) => r.kind === 'blocked').length, 2, '乙 DB 中仍只有 t6 早期阻塞/解除 2 条历史')

    // 恢复 blocked 后，用新事项 t7 验证送达（新 code 规避同一标题 60s 去重窗口）。
    const on = await api(b, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { blocked: true } })
    if (!expectStatus(c, on, 200, '乙恢复 blocked 订阅')) return
    c.eq(on.json?.project?.kinds?.blocked, true, 'blocked 开关恢复 true')
    c.eq((on.json?.project?.pausedKinds ?? []).length, 0, '恢复后 pausedKinds 清空')
    const t7 = await newItem(owner, { title: `阻塞恢复回归 ${suffix}`, ownerId: u.b.id, reviewerId: u.b.id })
    if (!expectStatus(c, t7, 201, '恢复 blocked 后创建并指派 t7')) return
    fx.t7 = t7.json
    c.eq(rowsB().length, baseB + 4, '恢复后新建指派 t7 落库 1 行')
    const onBlock = await api(owner, 'POST', `/items/${fx.t7.id}/block`, { reason: '恢复后阻塞通知' })
    if (!expectStatus(c, onBlock, 200, '恢复 blocked 后登记 t7 阻塞')) return
    c.eq(onBlock.json?.blocked, true, '恢复后登记阻塞生效')
    c.eq(rowsB().length, baseB + 5, '恢复 blocked 后登记阻塞落库 1 行')
    un = await api(b, 'GET', '/notifications?unread=1')
    if (!expectStatus(c, un, 200, '恢复后阻塞通知未读列表')) return
    c.eq(un.json?.unread, 5, '恢复后指派+阻塞送达，乙未读 5')
    bn = (un.json?.items ?? []).find((n) => n.kind === 'blocked' && n.title === `事项被阻塞：${fx.t7.code}`)
    if (c.ok(!!bn, '恢复订阅后再次收到登记阻塞通知')) {
      c.eq(bn.detail, `${u.owner.name} 将「${fx.t7.title}」登记为阻塞：恢复后阻塞通知`, '恢复后阻塞 detail')
      c.eq(bn.linkTo, `/items/${fx.t7.id}`, '恢复后阻塞 linkTo')
      c.eq(bn.projectId, fx.pid, '恢复后阻塞 projectId')
    }
    const onUnblock = await api(owner, 'DELETE', `/items/${fx.t7.id}/block`)
    if (!expectStatus(c, onUnblock, 200, '恢复 blocked 后解除 t7 阻塞')) return
    c.eq(onUnblock.json?.blocked, false, '恢复后解除阻塞生效')
    c.eq(rowsB().length, baseB + 6, '恢复 blocked 后解除阻塞落库 1 行')
    un = await api(b, 'GET', '/notifications?unread=1')
    if (!expectStatus(c, un, 200, '恢复后解除通知未读列表')) return
    c.eq(un.json?.unread, 6, '恢复后解除送达，乙未读 6')
    bn = (un.json?.items ?? []).find((n) => n.kind === 'blocked' && n.title === `阻塞已解除：${fx.t7.code}`)
    if (c.ok(!!bn, '恢复订阅后再次收到解除阻塞通知')) {
      c.eq(bn.detail, `${u.owner.name} 解除了「${fx.t7.title}」的阻塞`, '恢复后解除 detail')
      c.eq(bn.linkTo, `/items/${fx.t7.id}`, '恢复后解除 linkTo')
      c.eq(bn.projectId, fx.pid, '恢复后解除 projectId')
    }
    c.eq(rowsB().filter((r) => r.kind === 'blocked').length, 4, 'DB 中乙共 4 条 blocked 通知（t6 与 t7 各阻塞/解除）')
    c.eq(rowsB().filter((r) => r.kind === 'blocked' && r.project_id === fx.pid).length, 4, '4 条 blocked 通知均归属项目 1')
    c.eq(subRows(u.b.id, fx.pid).length, 1, '恢复后订阅覆盖仍为 1 行')
    c.eq(subRows(u.b.id, fx.pid)[0]?.enabled, '1', '恢复后订阅覆盖 enabled=1')
    c.eq(notifRows(u.a.id).length, 9, '阻塞回归不影响甲的既存通知行数')
    c.note('t6：指派+1→阻塞+1（原因/操作者/link/projectId/未读完整）→重复阻塞409→解除+1→本人阻塞/解除共0通知；退订 blocked 后阻塞/解除业务成功但 0 通知；恢复后 t7 阻塞/解除各+1，乙 3→9 行、blocked 4 行、未读 0→6')
  })

  return { fx }
}
