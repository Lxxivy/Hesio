import {
  ctx,
  runCheck,
  api,
  expectStatus,
  expectError,
  expectKeys,
  makeSession,
  archiveWithCloseout,
} from './harness.mjs'

const G = 'FR-08 取消与重开'

/**
 * FR-08 事项取消与重开（真实 Spring Boot + MySQL）。
 * 覆盖：todo/doing 取消（原因必填、默认 detach 或显式 retain、下游元数据）；
 * 已取消终态只读 + 新依赖拒绝但保留依赖可移除；done 重开回 todo、重算上下游依赖并保留验收；
 * 权限/参数/非法流转；阻塞清理与通知订阅（blocked 类型）；搜索/导出/审计/重开历史。
 */
export async function runLifecycleChecks() {
  const token = Date.now().toString(36).slice(-6)
  const suffix = String(Date.now()).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const owner = makeSession('lcOwner')
  const actor = makeSession('lcActor')
  const bob = makeSession('lcBob')
  const viewer = makeSession('lcViewer')
  const outsider = makeSession('lcOutsider')
  const anon = makeSession('lcAnon')
  const ids = {}
  const state = {}

  const register = async (session, key, name) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_lc_${token}_${key}`,
      name: `${name}-${suffix}`,
      password: 'Lifecycle@12345',
      email: `lc_${key}_${token}@e2e.local`,
    })
    if (res.status !== 201) {
      throw new Error(`lifecycle fixture 注册 ${key} 失败：HTTP ${res.status} ${res.text.slice(0, 300)}`)
    }
    const user = res.json?.user ?? res.json
    if (!user?.id) throw new Error(`lifecycle fixture 注册 ${key} 未返回 user.id：${res.text.slice(0, 300)}`)
    session.user = user
    return user
  }

  // 共享操作者（顺序注册，保证测试数据可辨识）。
  ids.owner = (await register(owner, 'owner', '生命周期负责人')).id
  ids.actor = (await register(actor, 'actor', '生命周期执行人')).id
  ids.bob = (await register(bob, 'bob', '生命周期协作人')).id
  ids.viewer = (await register(viewer, 'viewer', '生命周期只读者')).id
  ids.outsider = (await register(outsider, 'outsider', '生命周期外部人')).id

  let keySeq = 0
  const nextKey = () => `L${rnd}${++keySeq}`

  async function setupProject(name, roles) {
    const pr = await api(owner, 'POST', '/projects', {
      name: `${name} ${suffix}`,
      goal: '验证 FR-08 事项取消、重开与下游联动',
      key: nextKey(),
    })
    if (pr.status !== 201) throw new Error(`生命周期 fixture 创建项目失败：${pr.status} ${pr.text.slice(0, 300)}`)
    const pid = pr.json.id
    for (const [session, uid, role] of roles) {
      const mr = await api(owner, 'POST', `/projects/${pid}/members`, { userId: uid, role })
      if (mr.status !== 201) throw new Error(`生命周期 fixture 添加成员失败：${mr.status} ${mr.text.slice(0, 300)}`)
    }
    const st = await api(owner, 'GET', `/projects/${pid}/stages`)
    if (st.status !== 200 || !st.json?.items?.[0]?.id) {
      throw new Error(`生命周期 fixture 读取阶段失败：${st.status} ${st.text.slice(0, 300)}`)
    }
    return { pid, stageId: st.json.items[0].id }
  }

  const newItem = (session, fx, body) => api(session, 'POST', '/items', {
    projectId: fx.pid,
    stageId: fx.stageId,
    type: 'task',
    acceptance: [{ text: '完成可验收的交付内容', done: false }],
    ...body,
  })

  const pathsOf = (res) => (Array.isArray(res.json?.error?.details) ? res.json.error.details : [])
    .map((d) => d?.path)
  const messageAt = (res, path) => (Array.isArray(res.json?.error?.details) ? res.json.error.details : [])
    .find((d) => d?.path === path)?.message ?? ''

  const move = async (c, session, id, steps, label) => {
    for (const [status, extra] of steps) {
      const res = await api(session, 'PATCH', `/items/${id}`, { status, ...(extra ?? {}) })
      if (!expectStatus(c, res, 200, `${label} → ${status}`)) return false
    }
    return true
  }

  const getItem = (session, id) => api(session, 'GET', `/items/${id}`)

  const notifList = (session, pid, kind) => api(
    session,
    'GET',
    `/notifications?projectId=${encodeURIComponent(pid)}&kind=${encodeURIComponent(kind)}&limit=100`,
  )
  const notificationsMatching = (res, title) => (res.json?.items ?? [])
    .filter((n) => n.title === title || String(n.title ?? '').includes(title))

  async function auditOf(projectId) {
    const res = await api(owner, 'GET', `/audit?project=${encodeURIComponent(projectId)}&pageSize=100`)
    const rows = res.json?.items ?? []
    return { res, rows }
  }
  const detailOf = (row) => {
    if (row?.detail && typeof row.detail === 'object') return row.detail
    try { return JSON.parse(row?.detail ?? '{}') } catch { return {} }
  }

  // ───────────────────────── LC-01：doing 取消，默认 detach ─────────────────────────
  await runCheck(G, 'LC-01', 'doing 阻塞事项取消：清空阻塞快照、detach 删除直接依赖、下游自动解除并用新状态展示、写审计与变更通知', async (c) => {
    const fx = await setupProject('取消默认解绑回归', [
      [actor, ids.actor, 'member'],
      [bob, ids.bob, 'member'],
    ])
    const a = await newItem(owner, fx, {
      title: `取消主事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob,
    })
    if (!expectStatus(c, a, 201, '创建主事项 A')) return
    const A = a.json
    const b = await newItem(owner, fx, {
      title: `下游依赖事项 ${suffix}`, ownerId: ids.bob, reviewerId: ids.actor, dependsOn: [A.id],
    })
    if (!expectStatus(c, b, 201, '创建依赖 A 的下游 B')) return
    const B = b.json
    c.eq(B.dependsOn?.length, 1, 'B 初始有 1 个前置依赖')
    c.eq(B.dependsOn?.[0]?.id, A.id, 'B 的前置为 A')

    if (!await move(c, actor, A.id, [['doing']], 'A')) return
    const unmetStart = await api(bob, 'PATCH', `/items/${B.id}`, { status: 'doing' })
    expectError(c, unmetStart, 409, 'dependencies_unmet', 'A 未完成时 B 不能开始')
    c.ok(Array.isArray(unmetStart.json?.error?.details)
      && unmetStart.json.error.details.some((d) => d.code === A.code), '依赖未满足的 details 指向 A')

    const blocked = await api(bob, 'POST', `/items/${A.id}/block`, {
      reason: '等待接口联调结果', waitingOn: '  联调环境  ',
    })
    if (!expectStatus(c, blocked, 200, 'bob 登记 A 阻塞')) return
    c.eq(blocked.json.blocked, true, 'A blocked=true')
    c.eq(blocked.json.waitingOn, '联调环境', 'waitingOn 去首尾空白并保存')

    const cancelled = await api(owner, 'POST', `/items/${A.id}/cancel`, {
      reason: '  需求撤回，停止投入  ',
    })
    if (!expectStatus(c, cancelled, 200, 'owner 取消 A（默认 detach）')) return
    const dto = cancelled.json
    c.eq(dto.status, 'cancelled', 'A 状态 cancelled')
    c.eq(dto.cancelReason, '需求撤回，停止投入', '取消原因 trim 后保存')
    c.ok(typeof dto.cancelledAt === 'string' && dto.cancelledAt.length > 0, 'cancelledAt 已写入')
    c.eq(dto.cancelledBy?.id, ids.owner, 'cancelledBy 引用实际操作者')
    c.eq(dto.cancelledBy?.name, owner.user.name, 'cancelledBy 展示姓名')
    c.eq(dto.reopenedAt, null, '首次取消 reopenedAt=null')
    c.eq(dto.blocked, false, '取消清空 blocked')
    c.eq(dto.blockReason, null, '取消清空 blockReason')
    c.eq(dto.waitingOn, null, '取消清空 waitingOn')
    c.eq(dto.downstreamAction, 'detach', '默认 downstreamAction=detach')
    c.eq(dto.dependenciesDetached, 1, 'detach 删除 1 条依赖边')
    c.eq(dto.affectedDownstream?.length, 1, 'affectedDownstream 返回直接下游')
    c.eq(dto.affectedDownstream?.[0]?.id, B.id, '受影响下游为 B')
    c.eq(dto.affectedDownstream?.[0]?.status, 'todo', '下游状态元数据为取消前状态')
    c.eq(dto.affectedDownstream?.[0]?.ownerId, ids.bob, '下游返回 ownerId')
    c.eq(dto.acceptance?.length, 1, '验收条件保留')

    const gotA = await getItem(owner, A.id)
    if (!expectStatus(c, gotA, 200, '重读 A')) return
    c.eq(gotA.json.status, 'cancelled', '持久化 A 状态 cancelled')
    c.eq(gotA.json.cancelledBy?.id, ids.owner, '持久化 cancelledBy')
    c.eq(gotA.json.blocked, false, '持久化阻塞已清空')

    const gotB = await getItem(owner, B.id)
    if (!expectStatus(c, gotB, 200, '重读下游 B')) return
    c.eq(gotB.json.dependsOn?.length, 0, 'detach 后 B 不再依赖 A')
    c.eq(gotB.json.dependenciesMet, true, 'B dependenciesMet=true')
    c.eq(gotB.json.unmetDependencies?.length, 0, 'B unmetDependencies 为空')
    const bStart = await api(bob, 'PATCH', `/items/${B.id}`, { status: 'doing' })
    if (!expectStatus(c, bStart, 200, '解绑后 B 可立即开始')) return
    c.eq(bStart.json.status, 'doing', 'B 进入 doing')

    // 已取消为终态：任何写入均被拒绝且不产生新状态。
    expectError(c, await api(actor, 'PATCH', `/items/${A.id}`, { title: '取消后改名' }), 409, 'invalid_transition', '取消后不可编辑')
    expectError(c, await api(actor, 'PATCH', `/items/${A.id}`, { status: 'doing' }), 409, 'invalid_transition', '取消后不可推进')
    expectError(c, await api(actor, 'POST', `/items/${A.id}/block`, { reason: '再次阻塞' }), 409, 'invalid_transition', '取消后不可阻塞')
    expectError(c, await api(actor, 'DELETE', `/items/${A.id}/block`), 409, 'invalid_transition', '取消后不可解除阻塞')
    expectError(c, await api(actor, 'POST', `/items/${A.id}/deliverables`, { name: '取消后的交付物', version: 'v1', status: 'submitted' }), 409, 'invalid_transition', '取消后不可追加交付物')
    expectError(c, await api(actor, 'PATCH', `/items/${A.id}/acceptance`, {
      acceptanceId: A.acceptance?.[0]?.id, done: true,
    }), 409, 'invalid_transition', '取消后不可调整验收')
    const audit = await auditOf(fx.pid)
    if (!expectStatus(c, audit.res, 200, '查询项目审计')) return
    const row = audit.rows.find((r) => r.action === 'cancel' && r.targetId === A.id)
    c.ok(!!row, '审计存在 A 的 cancel 记录')
    if (row) {
      c.eq(row.actor?.id, ids.owner, 'cancel 审计 actor=owner')
      c.eq(row.targetType, 'item', 'cancel 审计 targetType=item')
      const d = detailOf(row)
      c.ok(String(d.message ?? '').includes('doing → cancelled'), '审计 message 记录 doing → cancelled')
      c.ok(String(d.message ?? '').includes('需求撤回，停止投入'), '审计 message 含取消原因')
      c.eq(d.before?.status, 'doing', '审计 before 状态 doing')
      c.eq(d.before?.blocked, true, '审计 before 保留 blocked 快照')
      c.eq(d.before?.waitingOn, '联调环境', '审计 before 保留 waitingOn')
      c.eq(d.after?.status, 'cancelled', '审计 after 状态 cancelled')
      c.eq(d.after?.blocked, false, '审计 after blocked=false')
      c.eq(d.after?.waitingOn, null, '审计 after waitingOn=null')
      c.eq(d.extra?.reason, '需求撤回，停止投入', '审计 extra.reason 已规范化')
      c.eq(d.extra?.downstreamAction, 'detach', '审计 extra.downstreamAction=detach')
      c.eq(d.extra?.dependenciesDetached, 1, '审计 extra.dependenciesDetached=1')
      c.eq(d.extra?.affectedDownstream?.[0]?.id, B.id, '审计 extra 记录受影响下游')
    }

    // 通知：事项 owner、reviewer 与受影响下游 owner 去重，排除操作者；这里 actor 与 bob 各收到一条。
    const title = `事项已取消：${A.code}`
    for (const [label, sess] of [['事项 owner', actor], ['reviewer/下游 owner', bob]]) {
      const nl = await notifList(sess, fx.pid, 'change')
      if (!expectStatus(c, nl, 200, `${label} 通知列表`)) return
      const hits = notificationsMatching(nl, title)
      c.eq(hits.length, 1, `${label} 只收到一条取消变更通知`)
      if (hits[0]) {
        c.eq(hits[0].kind, 'change', '取消通知 kind=change')
        c.ok(String(hits[0].detail).includes('需求撤回，停止投入'), '通知 detail 含取消原因')
        c.ok(String(hits[0].detail).includes('受影响的下游事项 1 项'), '通知 detail 说明下游处置')
        c.eq(hits[0].linkTo, `/items/${A.id}`, '通知 linkTo 指向事项详情')
        c.eq(hits[0].read, false, '新通知未读')
      }
    }
    state.p1 = { ...fx, A, B }
  })

  // ───────────────────────── LC-02：显式 retain 保留依赖 ─────────────────────────
  await runCheck(G, 'LC-02', '停用阻塞保留依赖（retain）：已取消上游保持为未满足前置，下游必须先移除依赖才能开始；新依赖被拒；普通成员可取消', async (c) => {
    const fx = await setupProject('取消保留依赖回归', [
      [actor, ids.actor, 'member'],
      [bob, ids.bob, 'member'],
    ])
    const r = await newItem(owner, fx, {
      title: `保留上游事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob,
    })
    if (!expectStatus(c, r, 201, '创建上游 R')) return
    const R = r.json
    const d = await newItem(owner, fx, {
      title: `受阻下游事项 ${suffix}`, ownerId: ids.bob, reviewerId: ids.actor, dependsOn: [R.id],
    })
    if (!expectStatus(c, d, 201, '创建下游 D')) return
    const D = d.json
    const e = await newItem(owner, fx, {
      title: `待新增依赖事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob,
    })
    if (!expectStatus(c, e, 201, '创建待加依赖 E')) return
    const E = e.json

    if (!await move(c, actor, R.id, [['doing']], 'R')) return
    const blockedD = await api(bob, 'PATCH', `/items/${D.id}`, { status: 'doing' })
    expectError(c, blockedD, 409, 'dependencies_unmet', 'R 进行中时 D 不能开始')

    const cancelled = await api(actor, 'POST', `/items/${R.id}/cancel`, {
      reason: '技术路线废弃', downstreamAction: 'retain',
    })
    if (!expectStatus(c, cancelled, 200, '成员 actor 取消 R（retain）')) return
    const dto = cancelled.json
    c.eq(dto.status, 'cancelled', 'R 状态 cancelled')
    c.eq(dto.cancelledBy?.id, ids.actor, '普通成员可作为 cancelledBy')
    c.eq(dto.cancelledBy?.name, actor.user.name, 'cancelledBy 为实际取消成员')
    c.eq(dto.downstreamAction, 'retain', '响应 downstreamAction=retain')
    c.eq(dto.dependenciesDetached, 0, 'retain 不删除依赖')
    c.eq(dto.affectedDownstream?.length, 1, '返回受影响直接下游')
    c.eq(dto.affectedDownstream?.[0]?.id, D.id, '影响 D')

    const gotD = await getItem(owner, D.id)
    if (!expectStatus(c, gotD, 200, '重读 D')) return
    c.eq(gotD.json.dependsOn?.length, 1, 'D 仍保留对 R 的依赖')
    c.eq(gotD.json.dependsOn?.[0]?.id, R.id, 'D 的前置仍为 R')
    c.eq(gotD.json.dependsOn?.[0]?.status, 'cancelled', '依赖引用返回 cancelled 状态')
    c.eq(gotD.json.dependenciesMet, false, '已取消的保留上游不算满足')
    c.eq(gotD.json.unmetDependencies?.length, 1, 'D 有 1 个未满足前置')
    c.eq(gotD.json.unmetDependencies?.[0]?.id, R.id, 'unmetDependencies 指向 R')
    const startD = await api(bob, 'PATCH', `/items/${D.id}`, { status: 'doing' })
    expectError(c, startD, 409, 'dependencies_unmet', 'retain 后 D 不能开始')
    c.ok(Array.isArray(startD.json?.error?.details)
      && startD.json.error.details.some((x) => x.code === R.code), '未满足 details 指向已取消的 R')

    // 已取消的事项不能作为新依赖目标（添依赖或新建事项带 dependsOn）。
    const addToCancelled = await api(actor, 'POST', `/items/${E.id}/dependencies`, { dependsOnItemId: R.id })
    expectError(c, addToCancelled, 409, 'invalid_transition', 'live 事项不能新增依赖到已取消事项')
    c.ok(String(addToCancelled.json?.error?.message ?? '').includes('已取消'), '新增依赖拒绝信息说明已取消')
    const createDep = await newItem(owner, fx, {
      title: `新建依赖已取消事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob, dependsOn: [R.id],
    })
    expectError(c, createDep, 409, 'invalid_transition', '新建事项不能依赖已取消事项')

    // 影响分析在取消后仍能表示该关系，而不是把已取消节点丢弃。
    const impact = await api(owner, 'GET', `/items/${R.id}/impact`)
    if (!expectStatus(c, impact, 200, '读取已取消 R 的影响分析')) return
    c.eq(impact.json.focus?.status, 'cancelled', '影响分析 focus 保留 cancelled 状态')
    c.eq(impact.json.downstream?.directCount, 1, '影响分析仍列出直接下游 D')
    c.eq(impact.json.downstream?.reachableCount, 1, '影响分析可达下游 1 项')
    c.eq(impact.json.downstream?.items?.[0]?.id, D.id, '受影响下游项为 D')
    c.eq(impact.json.downstream?.items?.[0]?.status, 'todo', '下游摘要展示当前状态 todo')

    // 取消不可重开（仅 done 可重开）；不要误把 cancelled 当可逆。
    expectError(c, await api(actor, 'POST', `/items/${R.id}/reopen`, { reason: '尝试重开已取消事项' }), 409, 'invalid_transition', '已取消事项不可重开')

    // 下游负责人可移除对已取消上游的依赖，之后恢复可执行。
    const removed = await api(bob, 'DELETE', `/items/${D.id}/dependencies/${R.id}`)
    if (!expectStatus(c, removed, 200, 'D 的负责人移除对 R 的依赖')) return
    c.eq(removed.json.dependsOn?.length, 0, '移除后 dependsOn 为空')
    c.eq(removed.json.dependenciesMet, true, '移除后 D dependenciesMet=true')
    c.eq(removed.json.unmetDependencies?.length, 0, '移除后无未满足前置')
    const dStart = await api(bob, 'PATCH', `/items/${D.id}`, { status: 'doing' })
    if (!expectStatus(c, dStart, 200, '移除依赖后 D 可开始')) return
    c.eq(dStart.json.status, 'doing', 'D 进入 doing')

    const audit = await auditOf(fx.pid)
    if (!expectStatus(c, audit.res, 200, '查询项目审计')) return
    const row = audit.rows.find((x) => x.action === 'cancel' && x.targetId === R.id)
    c.ok(!!row, '审计存在 R 的 cancel 记录')
    if (row) {
      c.eq(row.actor?.id, ids.actor, 'cancel 审计记录成员 actor')
      const d = detailOf(row)
      c.ok(String(d.message ?? '').includes('doing → cancelled'), '审计 message 为 doing → cancelled')
      c.eq(d.after?.status, 'cancelled', '审计 after=cancelled')
      c.eq(d.extra?.downstreamAction, 'retain', '审计记录 retain')
      c.eq(d.extra?.dependenciesDetached, 0, '审计记录未删除依赖')
      c.eq(d.extra?.affectedDownstream?.[0]?.id, D.id, '审计记录受影响 D')
    }

    const nb = await notifList(bob, fx.pid, 'change')
    if (!expectStatus(c, nb, 200, 'bob 变更通知')) return
    const nbHits = notificationsMatching(nb, `事项已取消：${R.code}`)
    c.eq(nbHits.length, 1, '下游/reviewer bob 去重后仅一条取消通知')
    if (nbHits[0]) {
      c.ok(String(nbHits[0].detail).includes('技术路线废弃'), '下游通知包含取消原因')
      c.ok(String(nbHits[0].detail).includes('受影响的下游事项 1 项'), 'retain 下游通知说明受影响项数')
      c.eq(nbHits[0].linkTo, `/items/${R.id}`, '下游通知 linkTo=R')
    }
    const na = await notifList(actor, fx.pid, 'change')
    if (!expectStatus(c, na, 200, 'actor 变更通知')) return
    c.eq(notificationsMatching(na, `事项已取消：${R.code}`).length, 0, '操作者本人不收取消通知')
  })

  // ───────────────────────── LC-03：权限、参数、非法流转与归档保护 ─────────────────────────
  await runCheck(G, 'LC-03', '权限与校验：匿名/只读/非成员/归档均拒绝；原因必填去空白限长；下游处置枚举；仅 todo/doing 可取消、仅 done 可重开；归档后写保护', async (c) => {
    const fx = await setupProject('取消重开权限回归', [
      [actor, ids.actor, 'member'],
      [bob, ids.bob, 'member'],
      [viewer, ids.viewer, 'viewer'],
    ])
    const mk = async (title, ownerId = ids.actor) => {
      const r = await newItem(owner, fx, { title: `${title} ${suffix}`, ownerId, reviewerId: ids.bob })
      if (!expectStatus(c, r, 201, `创建 ${title}`)) return null
      return r.json
    }
    const X = await mk('权限待开始事项')
    const Y = await mk('权限已完成事项')
    const Z = await mk('权限评审中事项')
    const W = await mk('权限归档写保护事项')
    if (!X || !Y || !Z || !W) return
    if (!await move(c, owner, Y.id, [['doing'], ['review'], ['done']], 'Y')) return
    if (!await move(c, owner, Z.id, [['doing'], ['review']], 'Z')) return

    // 权限：匿名 401；非成员 / viewer 403（取消与重开都覆盖）。
    expectError(c, await api(anon, 'POST', `/items/${X.id}/cancel`, { reason: '匿名尝试' }), 401, 'unauthorized', '匿名取消')
    expectError(c, await api(outsider, 'POST', `/items/${X.id}/cancel`, { reason: '外部人尝试' }), 403, 'forbidden', '非成员取消')
    expectError(c, await api(viewer, 'POST', `/items/${X.id}/cancel`, { reason: '只读者尝试' }), 403, 'forbidden', '只读者取消')
    expectError(c, await api(anon, 'POST', `/items/${Y.id}/reopen`, { reason: '匿名尝试重开' }), 401, 'unauthorized', '匿名重开')
    expectError(c, await api(outsider, 'POST', `/items/${Y.id}/reopen`, { reason: '外部人尝试重开' }), 403, 'forbidden', '非成员重开')
    expectError(c, await api(viewer, 'POST', `/items/${Y.id}/reopen`, { reason: '只读者尝试重开' }), 403, 'forbidden', '只读者重开')

    // 取消参数校验：缺省 / null / 空白 / 非字符串 / 超长 / 下游枚举。
    const cancelCases = [
      ['缺省 reason', {}, 400, 'validation_error', 'reason', null],
      ['reason=null', { reason: null }, 400, 'validation_error', 'reason', null],
      ['空白 reason', { reason: '   ' }, 400, 'validation_error', 'reason', '必须填写取消原因'],
      ['数字 reason', { reason: 123 }, 400, 'validation_error', 'reason', null],
      ['501 字 reason', { reason: '长'.repeat(501) }, 400, 'validation_error', 'reason', '500'],
      ['非法 downstreamAction', { reason: '合法取消原因', downstreamAction: 'destroy' }, 400, 'validation_error', 'downstreamAction', 'detach'],
    ]
    for (const [label, body, status, code, path, fragment] of cancelCases) {
      const r = await api(actor, 'POST', `/items/${X.id}/cancel`, body)
      if (!expectError(c, r, status, code, `取消校验：${label}`)) continue
      c.ok(pathsOf(r).includes(path), `${label} → details.path=${path}`)
      if (fragment) c.ok(messageAt(r, path).includes(fragment), `${label} → 提示包含「${fragment}」`)
    }

    // 重开参数校验（控制器先校验参数，再判断状态）。
    const reopenCases = [
      ['缺省 reason', undefined, 'reason', null],
      ['{}', {}, 'reason', null],
      ['reason=null', { reason: null }, 'reason', null],
      ['空白 reason', { reason: '   ' }, 'reason', '必须填写重开原因'],
      ['数字 reason', { reason: 123 }, 'reason', null],
      ['501 字 reason', { reason: '长'.repeat(501) }, 'reason', '500'],
    ]
    for (const [label, body, path, fragment] of reopenCases) {
      const r = await api(actor, 'POST', `/items/${Y.id}/reopen`, body)
      if (!expectError(c, r, 400, 'validation_error', `重开校验：${label}`)) continue
      c.ok(pathsOf(r).includes(path), `${label} → details.path=${path}`)
      if (fragment) c.ok(messageAt(r, path).includes(fragment), `${label} → 提示包含「${fragment}」`)
    }

    // 非法状态流转。
    expectError(c, await api(actor, 'POST', `/items/${Z.id}/cancel`, { reason: '评审中事项不应可取消' }), 409, 'invalid_transition', 'review 状态不可取消')
    expectError(c, await api(actor, 'POST', `/items/${Y.id}/cancel`, { reason: '已完成事项不应可取消' }), 409, 'invalid_transition', 'done 状态不可取消')
    expectError(c, await api(actor, 'POST', `/items/${X.id}/reopen`, { reason: '待开始事项不应可重开' }), 409, 'invalid_transition', 'todo 状态不可重开')
    // 参数错误不应改变状态。
    const keepX = await getItem(owner, X.id)
    const keepY = await getItem(owner, Y.id)
    const keepZ = await getItem(owner, Z.id)
    if (expectStatus(c, keepX, 200, '校验后读取 X') && expectStatus(c, keepY, 200, '校验后读取 Y') && expectStatus(c, keepZ, 200, '校验后读取 Z')) {
      c.eq(keepX.json.status, 'todo', 'X 仍为 todo')
      c.eq(keepY.json.status, 'done', 'Y 仍为 done')
      c.eq(keepY.json.reopenedAt, null, '非法重开未写 reopenedAt')
      c.eq(keepZ.json.status, 'review', 'Z 仍为 review')
    }

    // 归档后的生命周期写操作也必须被项目写保护拒绝。
    const archived = await archiveWithCloseout(owner, fx.pid)
    if (!expectStatus(c, archived, 200, '归档回归项目')) return
    c.eq(archived.json?.status, 'archived', '项目已归档')
    expectError(c, await api(actor, 'POST', `/items/${W.id}/cancel`, { reason: '归档后尝试取消' }), 409, 'project_archived', '归档后禁止取消')
    expectError(c, await api(actor, 'POST', `/items/${Y.id}/reopen`, { reason: '归档后尝试重开' }), 409, 'project_archived', '归档后禁止重开')
    const wAfter = await getItem(owner, W.id)
    const yAfter = await getItem(owner, Y.id)
    if (wAfter.status === 200 && yAfter.status === 200) {
      c.eq(wAfter.json.status, 'todo', '归档后 W 状态未变')
      c.eq(wAfter.json.cancelReason, null, '归档后 W 未写取消原因')
      c.eq(yAfter.json.status, 'done', '归档后 Y 仍为 done')
      c.eq(yAfter.json.reopenedAt, null, '归档后 Y 未写 reopenedAt')
    } else {
      c.fail('归档后读取 W/Y 失败')
    }
  })

  // ───────────────────────── LC-04：todo 取消清阻塞、阻塞通知与新类型订阅 ─────────────────────────
  await runCheck(G, 'LC-04', 'todo 被阻塞事项取消清空阻塞；阻断/解除阻断通知送达事项负责人；blocked 订阅可关闭/恢复且抑制实际分发', async (c) => {
    const fx = await setupProject('阻塞通知与取消回归', [
      [actor, ids.actor, 'member'],
      [bob, ids.bob, 'member'],
    ])
    const mk = async (title) => {
      const r = await newItem(owner, fx, { title: `${title} ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob })
      if (!expectStatus(c, r, 201, `创建 ${title}`)) return null
      return r.json
    }
    const U = await mk('阻塞待取消事项')
    const V = await mk('阻塞解除通知事项')
    const W = await mk('订阅抑制事项')
    if (!U || !V || !W) return

    const blockU = await api(bob, 'POST', `/items/${U.id}/block`, {
      reason: '等待第三方证书', waitingOn: '  供应商交付  ',
    })
    if (!expectStatus(c, blockU, 200, 'bob 登记 U 阻塞')) return
    c.eq(blockU.json.blocked, true, 'U blocked=true')
    c.eq(blockU.json.waitingOn, '供应商交付', 'U waitingOn trim 持久化')
    c.eq(blockU.json.status, 'todo', 'U 仍为 todo')
    const nb = await notifList(actor, fx.pid, 'blocked')
    if (!expectStatus(c, nb, 200, 'actor blocked 通知列表')) return
    const hitU = notificationsMatching(nb, `事项被阻塞：${U.code}`)
    c.eq(hitU.length, 1, 'U 负责人收到一条阻塞通知')
    if (hitU[0]) {
      c.eq(hitU[0].kind, 'blocked', '阻塞通知 kind=blocked')
      c.eq(hitU[0].projectId, fx.pid, '阻塞通知带 projectId')
      c.ok(String(hitU[0].detail).includes('等待第三方证书'), '阻塞通知含原因')
      c.ok(String(hitU[0].detail).includes('bob') || String(hitU[0].detail).includes(bob.user.name), '阻塞通知含操作者')
      c.eq(hitU[0].linkTo, `/items/${U.id}`, '阻塞通知 linkTo 指向 U')
    }

    // todo 状态显式可以取消，取消时清空阻塞字段并保留阻塞审计 before。
    const cu = await api(actor, 'POST', `/items/${U.id}/cancel`, { reason: '外部依赖无法按期满足' })
    if (!expectStatus(c, cu, 200, '负责人取消 todo 且被阻塞的 U')) return
    c.eq(cu.json.status, 'cancelled', 'U cancelled')
    c.eq(cu.json.blocked, false, '取消清空 blocked')
    c.eq(cu.json.blockReason, null, '取消清空 blockReason')
    c.eq(cu.json.waitingOn, null, '取消清空 waitingOn')
    c.eq(cu.json.cancelReason, '外部依赖无法按期满足', '保存取消原因')
    c.eq(cu.json.downstreamAction, 'detach', '默认 detach')
    c.eq(cu.json.dependenciesDetached, 0, '无依赖时 detached=0')
    c.eq(cu.json.affectedDownstream?.length, 0, 'affectedDownstream 为空')
    expectError(c, await api(bob, 'POST', `/items/${U.id}/block`, { reason: '取消后重新阻塞' }), 409, 'invalid_transition', '取消后不可再次阻塞')
    expectError(c, await api(bob, 'DELETE', `/items/${U.id}/block`), 409, 'invalid_transition', '取消后不可解除阻塞')
    const audit = await auditOf(fx.pid)
    if (!expectStatus(c, audit.res, 200, '查询审计')) return
    const cancelRow = audit.rows.find((r) => r.action === 'cancel' && r.targetId === U.id)
    c.ok(!!cancelRow, '存在 U cancel 审计')
    if (cancelRow) {
      const d = detailOf(cancelRow)
      c.eq(d.before?.status, 'todo', 'todo 取消审计 before.status=todo')
      c.eq(d.before?.blocked, true, '审计 before 保留 blocked=true')
      c.ok(String(d.message).includes('todo → cancelled'), 'todo 可取消')
      c.eq(d.after?.blocked, false, '取消审计 after.blocked=false')
      c.eq(d.after?.waitingOn, null, '取消审计 after.waitingOn=null')
    }
    // 取消不会删除历史 blocked 通知，但会生成 review 变更通知（bob 为 reviewer）。
    const actorBlockedAfter = await notifList(actor, fx.pid, 'blocked')
    c.eq(notificationsMatching(actorBlockedAfter, `事项被阻塞：${U.code}`).length, 1, '取消后历史阻塞通知保留')
    const bobChange = await notifList(bob, fx.pid, 'change')
    c.eq(notificationsMatching(bobChange, `事项已取消：${U.code}`).length, 1, 'U 的 reviewer 收到取消变更通知')

    // 解除阻塞通知。
    if (!expectStatus(c, await api(bob, 'POST', `/items/${V.id}/block`, { reason: '等待压测窗口' }), 200, '登记 V 阻塞')) return
    const un = await api(bob, 'DELETE', `/items/${V.id}/block`)
    if (!expectStatus(c, un, 200, 'bob 解除 V 阻塞')) return
    c.eq(un.json.blocked, false, 'V 解除阻塞后 blocked=false')
    c.eq(un.json.blockReason, null, 'V blockReason=null')
    c.eq(un.json.waitingOn, null, 'V waitingOn=null')
    const nv = await notifList(actor, fx.pid, 'blocked')
    const hitVBlock = notificationsMatching(nv, `事项被阻塞：${V.code}`)
    const hitVUn = notificationsMatching(nv, `阻塞已解除：${V.code}`)
    c.eq(hitVBlock.length, 1, 'V 负责人收到一条阻塞通知')
    c.eq(hitVUn.length, 1, 'V 负责人收到一条解除阻塞通知')
    if (hitVUn[0]) {
      c.eq(hitVUn[0].kind, 'blocked', '解除通知 kind 仍为 blocked')
      c.eq(hitVUn[0].linkTo, `/items/${V.id}`, '解除通知 linkTo=V')
      c.ok(String(hitVUn[0].detail).includes('解除'), '解除通知 detail 说明解除')
      c.ok(String(hitVUn[0].detail).includes('等待压测窗口') === false, '解除通知不复述阻塞原因')
    }

    // blocked 订阅：仅新类型 blocked=false，其余保持默认；真实抑制分发，恢复后新事件送达。
    const off = await api(actor, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { blocked: false } })
    if (!expectStatus(c, off, 200, 'actor 关闭 P 的 blocked 订阅')) return
    const subs1 = await api(actor, 'GET', '/notifications/subscriptions')
    if (!expectStatus(c, subs1, 200, '读取 actor 订阅')) return
    const p1 = (subs1.json?.projects ?? []).find((p) => p.projectId === fx.pid)
    c.ok(!!p1, '订阅目录包含 P')
    c.eq(p1?.kinds?.blocked, false, 'blocked 订阅已持久化关闭')
    c.eq(p1?.kinds?.assign, true, '关闭 blocked 不影响其它类型默认订阅')
    if (!expectStatus(c, await api(bob, 'POST', `/items/${W.id}/block`, { reason: '等待法务审批' }), 200, '退订期间登记 W 阻塞')) return
    const muted = await notifList(actor, fx.pid, 'blocked')
    if (!expectStatus(c, muted, 200, '退订后 actor blocked 通知')) return
    c.eq(notificationsMatching(muted, `事项被阻塞：${W.code}`).length, 0, 'blocked 退订后阻塞通知不落库/不分发')

    if (!expectStatus(c, await api(actor, 'PUT', `/notifications/subscriptions/${fx.pid}`, { kinds: { blocked: true } }), 200, '重新开启 blocked 订阅')) return
    const subs2 = await api(actor, 'GET', '/notifications/subscriptions')
    const p2 = (subs2.json?.projects ?? []).find((p) => p.projectId === fx.pid)
    c.eq(p2?.kinds?.blocked, true, 'blocked 订阅恢复为 true')
    if (!expectStatus(c, await api(bob, 'DELETE', `/items/${W.id}/block`), 200, '恢复订阅后登记解除 W 阻塞')) return
    const after = await notifList(actor, fx.pid, 'blocked')
    if (!expectStatus(c, after, 200, '恢复后 actor blocked 通知')) return
    c.eq(notificationsMatching(after, `事项被阻塞：${W.code}`).length, 0, '退订期间的阻塞通知不会补发')
    const unW = notificationsMatching(after, `阻塞已解除：${W.code}`)
    c.eq(unW.length, 1, '恢复订阅后的新事件（解除阻塞）正常送达')
    if (unW[0]) c.ok(String(unW[0].detail).includes('解除'), '恢复后的解除通知内容正确')
  })

  // ───────────────────────── LC-05：done 重开、依赖重算、重复执行与历史 ─────────────────────────
  await runCheck(G, 'LC-05', 'done 事项重开：必填原因、回到 todo 清空取消/阻塞快照、保留验收与 reopenedAt；重算上下游依赖，重开上游阻断下游再开始，恢复完成后流程可再次执行', async (c) => {
    const fx = await setupProject('重开依赖重算回归', [
      [actor, ids.actor, 'member'],
      [bob, ids.bob, 'member'],
    ])
    const create = async (body) => {
      const r = await newItem(owner, fx, body)
      if (!expectStatus(c, r, 201, `创建 ${body.title}`)) return null
      return r.json
    }
    const X = await create({ title: `上游基础事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob })
    if (!X) return
    if (!await move(c, owner, X.id, [['doing'], ['review'], ['done']], 'X')) return
    const E = await create({
      title: `待重开交付事项 ${suffix}`, ownerId: ids.actor, reviewerId: ids.bob, dependsOn: [X.id],
    })
    if (!E) return
    if (!await move(c, owner, E.id, [['doing'], ['review'], ['done']], 'E(首次)')) return
    const F = await create({
      title: `下游复用事项 ${suffix}`, ownerId: ids.bob, reviewerId: ids.actor, dependsOn: [E.id],
    })
    if (!F) return
    if (!await move(c, owner, F.id, [['doing'], ['review'], ['done']], 'F(首次)')) return

    const gotE0 = await getItem(owner, E.id)
    if (expectStatus(c, gotE0, 200, '重开前读取 E')) {
      c.eq(gotE0.json.status, 'done', 'E 首次完成')
      c.eq(gotE0.json.reopenedAt, null, '首次完成未重开过')
      c.eq(gotE0.json.dependenciesMet, true, 'E 前置 X 已完成')
      c.eq(gotE0.json.dependsOn?.length, 1, 'E 依赖元数据保留')
      c.eq(gotE0.json.acceptance?.length, 1, 'E 有验收条目')
    }

    const reopenedE = await api(actor, 'POST', `/items/${E.id}/reopen`, { reason: '  验收后发现遗漏，需要返工  ' })
    if (!expectStatus(c, reopenedE, 200, 'E 负责成员重开已完成 E')) return
    const er = reopenedE.json
    c.eq(er.status, 'todo', '重开后回到 todo')
    c.ok(typeof er.reopenedAt === 'string' && er.reopenedAt.length > 0, '记录 reopenedAt')
    c.eq(er.cancelReason, null, '重开后 cancelReason=null')
    c.eq(er.cancelledAt, null, '重开后 cancelledAt=null')
    c.eq(er.cancelledBy, null, '重开后 cancelledBy=null')
    c.eq(er.blocked, false, '重开后 blocked=false')
    c.eq(er.blockReason, null, '重开后 blockReason=null')
    c.eq(er.waitingOn, null, '重开后 waitingOn=null')
    c.eq(er.dependenciesMet, true, '重开后立即重算：前置 X 仍完成')
    c.eq(er.unmetDependencies?.length, 0, '重开后无未满足前置')
    c.eq(er.affectedDownstream?.length, 1, '返回受影响直接下游 F')
    c.eq(er.affectedDownstream?.[0]?.id, F.id, '受影响下游为 F')
    c.eq(er.affectedDownstream?.[0]?.status, 'done', '受影响下游元数据当前 done')
    c.eq(er.affectedDownstream?.[0]?.ownerId, ids.bob, '受影响下游带 ownerId')
    c.eq(er.acceptance?.length, 1, '重开保留验收条件')

    const fAfterE = await getItem(owner, F.id)
    if (!expectStatus(c, fAfterE, 200, '重开 E 后读取 F')) return
    c.eq(fAfterE.json.status, 'done', '重开 E 不擅自改动已完成 F 的状态')
    c.eq(fAfterE.json.dependenciesMet, false, 'F 的上游 E 未完成后 dependenciesMet=false')
    c.ok(Array.isArray(fAfterE.json.unmetDependencies) && fAfterE.json.unmetDependencies.some((u) => u.id === E.id && u.status === 'todo'), 'F 的 unmetDependencies 指出 E(todo)')

    // E 的变更通知：E.owner=actor 是操作者被排除，E.reviewer/F.owner=bob（去重）；仅 bob 收到。
    const nb = await notifList(bob, fx.pid, 'change')
    if (!expectStatus(c, nb, 200, 'bob 变更通知')) return
    const nE = notificationsMatching(nb, `事项已重开：${E.code}`)
    c.eq(nE.length, 1, 'bob 收到一条 E 重开通知')
    if (nE[0]) {
      c.eq(nE[0].kind, 'change', '重开通知 kind=change')
      c.ok(String(nE[0].detail).includes('验收后发现遗漏，需要返工'), '通知原因 trim 后展示')
      c.ok(String(nE[0].detail).includes('待重开交付事项') || String(nE[0].detail).includes(E.code), '重开通知含事项标题/编号')
      c.eq(nE[0].linkTo, `/items/${E.id}`, '重开通知 linkTo=E')
      c.eq(nE[0].read, false, '重开通知未读')
    }
    const na = await notifList(actor, fx.pid, 'change')
    if (expectStatus(c, na, 200, 'actor 变更通知')) {
      c.eq(notificationsMatching(na, `事项已重开：${E.code}`).length, 0, '执行重开的 actor 本人不收重开通知')
    }

    let audit = await auditOf(fx.pid)
    if (!expectStatus(c, audit.res, 200, '查询审计')) return
    let row = audit.rows.find((r) => r.action === 'reopen' && r.targetId === E.id)
    c.ok(!!row, '存在 E 的 reopen 审计')
    if (row) {
      c.eq(row.actor?.id, ids.actor, 'reopen 审计 actor=actor')
      const d = detailOf(row)
      c.ok(String(d.message).includes('done → todo'), '审计 message 记录 done → todo')
      c.ok(String(d.message).includes('验收后发现遗漏，需要返工'), '审计 message 含原因')
      c.eq(d.before?.status, 'done', '审计 before.status=done')
      c.eq(d.before?.blocked, false, '审计 before.blocked=false')
      c.eq(d.after?.status, 'todo', '审计 after.status=todo')
      c.eq(d.after?.blocked, false, '审计 after.blocked=false')
      c.eq(d.extra?.reason, '验收后发现遗漏，需要返工', '审计 extra.reason 已规范化')
      c.eq(d.extra?.dependenciesMet, true, '审计 extra.dependenciesMet=true')
      c.eq(d.extra?.unmetDependencies?.length, 0, '审计 extra.unmetDependencies 为空')
      c.eq(d.extra?.affectedDownstream?.[0]?.id, F.id, '审计记录受影响 F')
    }

    // 重开最上游 X：E 必须重新评估为未满足，不能开始；F 状态不动。
    const reopenedX = await api(actor, 'POST', `/items/${X.id}/reopen`, {
      reason: '关键前置返工，需重新评审',
    })
    if (!expectStatus(c, reopenedX, 200, '重开最上游 X')) return
    c.eq(reopenedX.json.status, 'todo', 'X 回到 todo')
    c.ok(typeof reopenedX.json.reopenedAt === 'string' && reopenedX.json.reopenedAt.length > 0, 'X 记录 reopenedAt')
    const eBlockedByX = await getItem(owner, E.id)
    if (!expectStatus(c, eBlockedByX, 200, '重开 X 后读取 E')) return
    c.eq(eBlockedByX.json.status, 'todo', 'E 仍为 todo，不自动开始')
    c.eq(eBlockedByX.json.dependenciesMet, false, 'X 重开后 E dependenciesMet=false')
    c.ok(eBlockedByX.json.unmetDependencies?.some((u) => u.id === X.id && u.status === 'todo'), 'E 未满足前置含 X(todo)')
    const denied = await api(actor, 'PATCH', `/items/${E.id}`, { status: 'doing' })
    expectError(c, denied, 409, 'dependencies_unmet', '重开的上游未完成时 E 不能再次开始')
    c.ok(Array.isArray(denied.json?.error?.details) && denied.json.error.details.some((d) => d.code === X.code), '重新开始被拒 details 指向 X')

    // 恢复 X 完成 → E 重新可执行 → 再完成 E → F 前置重新满足。
    if (!await move(c, owner, X.id, [['doing'], ['review'], ['done']], 'X(二次)')) return
    const eReady = await getItem(owner, E.id)
    if (expectStatus(c, eReady, 200, '完成 X 后读取 E')) {
      c.eq(eReady.json.dependenciesMet, true, 'X 再次完成后 E dependenciesMet=true')
      c.eq(eReady.json.dependsOn?.[0]?.status, 'done', '依赖引用返回 X 最新 done 状态')
      c.eq(eReady.json.unmetDependencies?.length, 0, 'E 无未满足前置')
    }
    const eRetry = await api(actor, 'PATCH', `/items/${E.id}`, { status: 'doing' })
    if (!expectStatus(c, eRetry, 200, '依赖满足后 E 可再次开始')) return
    if (!await move(c, owner, E.id, [['review'], ['done']], 'E(二次)')) return
    const eDoneAgain = await getItem(owner, E.id)
    const fReady = await getItem(owner, F.id)
    if (expectStatus(c, eDoneAgain, 200, 'E 二次完成后读取')) {
      c.eq(eDoneAgain.json.status, 'done', 'E 再次完成')
      c.ok(typeof eDoneAgain.json.reopenedAt === 'string' && eDoneAgain.json.reopenedAt.length > 0, 'E 保留最近重开时间作为历史')
    }
    if (expectStatus(c, fReady, 200, 'E 二次完成后读取 F')) {
      c.eq(fReady.json.dependenciesMet, true, '上游恢复完成后 F 依赖重新满足')
      c.eq(fReady.json.unmetDependencies?.length, 0, 'F 无未满足前置')
      c.eq(fReady.json.status, 'done', 'F 保持 done')
    }
    audit = await auditOf(fx.pid)
    const reopens = audit.rows.filter((r) => r.action === 'reopen')
    c.eq(reopens.length, 2, 'E 与 X 各有一条 reopen 审计（保留历史）')
    state.p5 = { ...fx, X, E, F }
  })

  // ───────────────────────── LC-06：搜索/导出/CSV/审计对已取消与重开历史的识别 ─────────────────────────
  await runCheck(G, 'LC-06', '下游能力：取消事项能在状态筛选与全局搜索中识别；JSON 导出保留取消/重开字段与边；CSV 输出 cancelled 且不阻塞；导出审计包含 reopen 历史', async (c) => {
    const p1 = state.p1
    const p5 = state.p5
    if (!p1 || !p5) { c.fail('缺少前置场景数据（LC-01/LC-05）'); return }
    const { pid, A, B } = p1
    // 状态筛选：cancelled 可查询且仅返回取消事项。
    const listed = await api(owner, 'GET', `/items?projectId=${pid}&status=cancelled&pageSize=100`)
    if (!expectStatus(c, listed, 200, '按 status=cancelled 筛选项目事项')) return
    const foundA = (listed.json?.items ?? []).find((i) => i.id === A.id)
    c.ok(!!foundA, '事项列表包含已取消 A')
    c.eq(foundA?.status, 'cancelled', '列表 A 状态 cancelled')
    c.eq(foundA?.cancelledBy?.id, ids.owner, '列表 DTO 保留 cancelledBy')
    c.eq(foundA?.cancelReason, '需求撤回，停止投入', '列表 DTO 保留 cancelReason')
    c.ok((listed.json?.items ?? []).every((i) => i.status === 'cancelled'), 'cancelled 筛选不混入其它状态')
    c.ok(!(listed.json?.items ?? []).some((i) => i.id === B.id), 'detach 后的 B 不混入取消列表')

    // 全局搜索：已取消不是被删除，仍可以按关键词检索并看到取消状态。
    const q = encodeURIComponent(A.title)
    const searched = await api(owner, 'GET', `/search?q=${q}&project=${pid}`)
    if (!expectStatus(c, searched, 200, '搜索已取消事项')) return
    const hit = (searched.json?.matters ?? []).find((m) => m.id === A.id)
    c.ok(!!hit, '搜索结果 matters 包含已取消 A')
    c.eq(hit?.status, 'cancelled', '搜索结果带 status=cancelled')
    c.eq(hit?.code, A.code, '搜索结果带事项编号')
    c.eq(hit?.projectId, pid, '搜索结果带项目 ID')

    // JSON 导出：字段落库完整，detach 的边确实不在了，历史通知/审计不丢。
    const exp = await api(owner, 'GET', `/projects/${pid}/export?format=json`)
    if (!expectStatus(c, exp, 200, '导出 P1 JSON')) return
    c.eq(exp.json?.format, 'hesio.export.v1', '导出格式标识')
    const exA = (exp.json?.data?.items ?? []).find((i) => i.id === A.id)
    c.ok(!!exA, 'JSON 导出 items 包含已取消 A')
    c.eq(exA?.status, 'cancelled', '导出行 status=cancelled')
    c.eq(exA?.cancel_reason, '需求撤回，停止投入', '导出行保留 cancel_reason')
    c.eq(exA?.cancelled_by, ids.owner, '导出行保留 cancelled_by')
    c.ok(typeof exA?.cancelled_at === 'string' && exA.cancelled_at.length > 0, '导出行保留 cancelled_at')
    c.eq(exA?.reopened_at, null, '未重开的取消事项 reopened_at=null')
    c.ok(!(exp.json?.data?.dependencies ?? []).some((d) => d.depends_on_item_id === A.id || d.item_id === A.id), 'detach 后导出依赖集合不含 A 的边')
    c.ok((exp.json?.data?.auditLog ?? []).some((a) => a.action === 'cancel' && a.target_id === A.id), 'owner 导出包含 cancel 审计历史')

    // CSV：包含取消行，状态列为 cancelled、阻塞列为否（取消已清阻塞状态）。
    const csv = await api(owner, 'GET', `/projects/${pid}/export?format=csv`)
    if (!expectStatus(c, csv, 200, '导出 P1 CSV')) return
    const csvLines = String(csv.text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)
    const header = csvLines[0] ?? ''
    c.ok(header.includes('状态') && header.includes('是否阻塞'), 'CSV 表头含状态与是否阻塞')
    const cancelLine = csvLines.find((ln) => ln.startsWith(`${A.code},`))
    c.ok(!!cancelLine, 'CSV 包含已取消 A 行')
    c.ok(String(cancelLine ?? '').includes(',cancelled,'), 'CSV 行状态列为 cancelled')
    c.ok(String(cancelLine ?? '').includes(',否,'), 'CSV 已取消行是否阻塞列为否')

    // 重开历史：JSON 导出保留最近 reopened_at、历史 reopenedAt 值、以及审计 reopen 记录。
    const exp5 = await api(owner, 'GET', `/projects/${p5.pid}/export?format=json`)
    if (!expectStatus(c, exp5, 200, '导出 P5 JSON')) return
    const exE = (exp5.json?.data?.items ?? []).find((i) => i.id === p5.E.id)
    c.ok(!!exE, 'JSON 导出包含重开过的 E')
    c.eq(exE?.status, 'done', 'E 二次完成后的导出状态 done')
    c.ok(typeof exE?.reopened_at === 'string' && exE.reopened_at.length > 0, '导出行保留 reopened_at 重开时间')
    c.eq(exE?.cancel_reason, null, '重开历史不残留 cancel_reason')
    c.eq(exE?.blocked, 0, '重开后 completed 行 blocked=0')
    const exportAudit = exp5.json?.data?.auditLog ?? []
    const reopenAudit = exportAudit.filter((a) => a.action === 'reopen')
    c.eq(reopenAudit.length, 2, '导出审计含 2 条 reopen 历史')
    const reE = reopenAudit.find((a) => a.target_id === p5.E.id)
    c.ok(!!reE, '导出审计含 E 的 reopen')
    if (reE) {
      const d = detailOf(reE)
      c.ok(String(d.message ?? '').includes('done → todo'), '导出审计 detail 保留重开前后状态')
      c.ok(String(d.message ?? '').includes('验收后发现遗漏，需要返工'), '导出审计 detail 保留重开原因')
      c.eq(d.extra?.dependenciesMet, true, '导出审计 detail 保留当时依赖重算结果')
    }
    // 搜索恢复完成的事项展示最新状态 done。
    const qE = encodeURIComponent(p5.E.title)
    const searchedE = await api(owner, 'GET', `/search?q=${qE}&project=${p5.pid}`)
    if (expectStatus(c, searchedE, 200, '搜索二次完成的重开事项')) {
      const hitE = (searchedE.json?.matters ?? []).find((m) => m.id === p5.E.id)
      c.eq(hitE?.status, 'done', '搜索对重开并再次完成的 E 返回最新状态 done')
    }
  })
}
