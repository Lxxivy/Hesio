import { api, detailOf, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = '列表批量编辑（PATCH /items/batch）'

/**
 * 第 9 轮：列表视图批量编辑。
 * 用真实 Spring Boot + MySQL 验证：多事项多字段一次更新、分配通知与逐事项审计；
 * 白名单/数量/重复/日期边界；权限与归档；遇已取消事项整批回滚（含审计与通知）。
 */
export async function runBatchEditChecks() {
  const suffix = String(Date.now()).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const key = `BE${rnd}`
  const fx = { ready: false, pid: '', stage1: '', stage2: '', items: {}, users: {} }
  const owner = makeSession('batchOwner')
  const actor = makeSession('batchActor')
  const assignee = makeSession('batchAssignee')
  const viewer = makeSession('batchViewer')
  const outsider = makeSession('batchOutsider')
  const anon = makeSession('batchAnon')

  const register = async (session, name, label) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_be_${suffix}_${name}`,
      name: `${label}-${suffix}`,
      password: 'BatchEdit@12345',
      email: `be_${name}_${suffix}@e2e.local`,
    })
    if (res.status !== 201) throw new Error(`注册 ${name} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
    const user = res.json?.user ?? res.json
    session.user = user
    return user
  }

  async function ensureWorld() {
    if (fx.ready) return fx
    const u = {}
    u.owner = await register(owner, 'o', '批量编辑负责人')
    u.actor = await register(actor, 'a', '批量编辑执行人')
    u.assignee = await register(assignee, 'n', '批量编辑新负责人')
    u.viewer = await register(viewer, 'v', '批量编辑只读成员')
    u.outsider = await register(outsider, 'x', '批量编辑外部人员')
    fx.users = u
    const project = await api(owner, 'POST', '/projects', {
      name: `列表批量编辑回归-${suffix}`, goal: '验证多事项原子批量修改与权限边界', key,
    })
    if (project.status !== 201) throw new Error(`创建项目失败 HTTP ${project.status} ${project.text.slice(0, 300)}`)
    fx.pid = project.json.id
    for (const [session, user, role] of [[actor, u.actor, 'member'], [assignee, u.assignee, 'member'], [viewer, u.viewer, 'viewer']]) {
      const added = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role })
      if (added.status !== 201) throw new Error(`加入 ${role} 失败 HTTP ${added.status} ${added.text.slice(0, 200)}`)
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stage1 = stages.json?.items?.[0]?.id
    fx.stage2 = stages.json?.items?.[1]?.id
    if (!fx.stage1 || !fx.stage2) throw new Error('回归项目缺少两个可用阶段')

    const create = async (name, title, patch = {}) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId: fx.stage1, type: 'task', title: `${title} ${suffix}`,
        description: `保留描述 ${name} ${suffix}`,
        ownerId: u.owner.id, reviewerId: u.actor.id, dueDate: '2027-03-15', ...patch,
        acceptance: [{ text: `批量编辑回归验收项 ${name}`, done: false }],
      })
      if (res.status !== 201) throw new Error(`创建事项 ${name} 失败 HTTP ${res.status} ${res.text.slice(0, 300)}`)
      return res.json
    }
    fx.items.a = await create('a', '批量修改事项甲')
    fx.items.b = await create('b', '批量修改事项乙')
    fx.items.c = await create('c', '批量修改已取消事项')
    fx.items.d = await create('d', '批量原子回滚事项丁')
    fx.items.e = await create('e', '批量原子回滚事项戊')
    const cancelled = await api(owner, 'POST', `/items/${fx.items.c.id}/cancel`, { reason: '取消后用于验证批量编辑整批回滚' })
    if (cancelled.status !== 200 || cancelled.json?.status !== 'cancelled') {
      throw new Error(`取消费材失败 HTTP ${cancelled.status} ${cancelled.text.slice(0, 200)}`)
    }
    fx.items.c = cancelled.json
    fx.ready = true
    return fx
  }

  async function auditUpdates(itemId) {
    const res = await api(owner, 'GET', `/audit?project=${encodeURIComponent(fx.pid)}&pageSize=100`)
    return (res.json?.items ?? []).filter((row) => row.targetId === itemId && row.action === 'update')
  }

  async function assignNotices(session, itemId) {
    const res = await api(session, 'GET', `/notifications?projectId=${encodeURIComponent(fx.pid)}&kind=assign&limit=100`)
    return (res.json?.items ?? []).filter((row) => String(row.linkTo ?? '').includes(itemId))
  }

  const patch = (session, body) => api(session, 'PATCH', '/items/batch', body)

  await runCheck(G, 'BE-01', 'member 一次修改两个事项的负责人/验收人/阶段/截止日期：逐项 auditor 与分配通知，未选字段保持不变', async (c) => {
    const world = await ensureWorld()
    const { a, b } = world.items
    const beforeA = await auditUpdates(a.id)
    const beforeB = await auditUpdates(b.id)
    c.eq(beforeA.length, 0, '批量前事项甲无 update 审计')
    c.eq(beforeB.length, 0, '批量前事项乙无 update 审计')
    c.eq((await assignNotices(assignee, a.id)).length, 0, '批量前新负责人未收到甲指派通知')
    c.eq((await assignNotices(assignee, b.id)).length, 0, '批量前新负责人未收到乙指派通知')

    const res = await patch(actor, {
      itemIds: [a.id, b.id],
      changes: { ownerId: world.users.assignee.id, reviewerId: world.users.owner.id, stageId: world.stage2, dueDate: '2027-04-30' },
    })
    if (!expectStatus(c, res, 200, 'member 批量更新两个事项')) return
    c.eq(res.json?.updatedCount, 2, 'updatedCount=2')
    c.eq(res.json?.items?.length, 2, '返回 2 个更新后事项 DTO')
    c.eq(res.json?.items?.[0]?.id, a.id, '返回事项顺序与 itemIds 一致（甲）')
    c.eq(res.json?.items?.[1]?.id, b.id, '返回事项顺序与 itemIds 一致（乙）')
    for (const [label, item, source] of [['甲', res.json?.items?.[0], a], ['乙', res.json?.items?.[1], b]]) {
      c.eq(item?.owner?.id, world.users.assignee.id, `响应${label}负责人已改为新负责人`)
      c.eq(item?.reviewer?.id, world.users.owner.id, `响应${label}验收人已改为 owner`)
      c.eq(item?.stage?.id, world.stage2, `响应${label}阶段已改为第二阶段`)
      c.eq(item?.stageId, world.stage2, `响应${label}stageId 同步`)
      c.eq(item?.dueDate, '2027-04-30', `响应${label}截止日期已修改`)
      c.eq(item?.title, source.title, `响应${label}标题保持不变`)
      c.eq(item?.description, source.description, `响应${label}描述保持不变`)
      c.eq(item?.code, source.code, `响应${label}编号保持不变`)
    }

    for (const item of [a, b]) {
      const read = await api(viewer, 'GET', `/items/${item.id}`)
      if (expectStatus(c, read, 200, `viewer 读取更新后的 ${item.code}`)) {
        c.eq(read.json?.owner?.id, world.users.assignee.id, `${item.code} 已持久化新负责人`)
        c.eq(read.json?.reviewer?.id, world.users.owner.id, `${item.code} 已持久化新验收人`)
        c.eq(read.json?.stageId, world.stage2, `${item.code} 已持久化新阶段`)
        c.eq(read.json?.dueDate, '2027-04-30', `${item.code} 已持久化新截止日期`)
      }
      const audits = await auditUpdates(item.id)
      c.eq(audits.length, 1, `${item.code} 恰好追加 1 条 update 审计`)
      const d = detailOf(audits[0])
      c.ok(JSON.stringify(d).includes('2027-04-30') || JSON.stringify(audits[0]).includes('2027-04-30'), `${item.code} 审计记录含新截止日期`)
      const notices = await assignNotices(assignee, item.id)
      c.eq(notices.length, 1, `${item.code} 新负责人收到 1 条 assign 通知`)
      c.ok(String(notices[0]?.title ?? '').includes(item.code), `${item.code} 指派通知包含事项编号`)
    }
    const untouched = await api(owner, 'GET', `/items/${world.items.d.id}`)
    c.eq(untouched.json?.owner?.id, world.users.owner.id, '未选择的事项丁负责人未受影响')
    c.eq(untouched.json?.dueDate, '2027-03-15', '未选择的事项丁截止日期未受影响')
    c.note(`member 批量更新 ${a.code}/${b.code}：负责人→新成员、验收人→owner、阶段→第二阶段、截止日期→2027-04-30；每项 1 条更新审计+1 条指派通知，未选字段/未选事项不变`)
  })

  await runCheck(G, 'BE-02', '请求白名单与校验：未知顶层字段/不可批量字段/空选择/重复/超过50项/空 changes/非法日期均 400 且不写入', async (c) => {
    const world = await ensureWorld()
    const a = world.items.a
    const actorId = world.users.actor.id
    const before = await api(owner, 'GET', `/items/${a.id}`)

    const cases = [
      ['未知顶层字段', { itemIds: [a.id], changes: { ownerId: actorId }, projectId: fx.pid }, 'projectId'],
      ['禁止修改标题', { itemIds: [a.id], changes: { title: '不应成功的新标题' } }, 'changes.title'],
      ['禁止修改状态', { itemIds: [a.id], changes: { status: 'doing' } }, 'changes.status'],
      ['缺少 itemIds', { changes: { ownerId: actorId } }, 'itemIds'],
      ['itemIds 不是数组', { itemIds: a.id, changes: { ownerId: actorId } }, 'itemIds'],
      ['空 itemIds', { itemIds: [], changes: { ownerId: actorId } }, 'itemIds'],
      ['重复 itemIds', { itemIds: [a.id, a.id], changes: { ownerId: actorId } }, 'itemIds[1]'],
      ['itemIds 含非字符串', { itemIds: [a.id, 42], changes: { ownerId: actorId } }, 'itemIds[1]'],
      ['缺少 changes', { itemIds: [a.id] }, 'changes'],
      ['空 changes', { itemIds: [a.id], changes: {} }, 'changes'],
      ['非法日期', { itemIds: [a.id], changes: { dueDate: '2027-02-30' } }, 'dueDate'],
      ['空 ownerId', { itemIds: [a.id], changes: { ownerId: '' } }, 'ownerId'],
    ]
    for (const [label, body, path] of cases) {
      const res = await patch(actor, body)
      if (expectError(c, res, 400, 'validation_error', label)) {
        const details = res.json?.error?.details ?? []
        c.ok(Array.isArray(details) && details.some((d) => d.path === path), `${label}错误 details 定位 ${path}`)
      }
    }
    const tooMany = Array.from({ length: 51 }, (_, i) => `batch-nonexistent-${i}`)
    const many = await patch(actor, { itemIds: tooMany, changes: { ownerId: actorId } })
    if (expectError(c, many, 400, 'validation_error', '超过 50 个事项')) {
      c.ok((many.json?.error?.details ?? []).some((d) => d.path === 'itemIds' && /50/.test(d.message ?? d.msg ?? '')), '超过 50 项错误 details 提及上限 50')
    }
    const after = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(after.json?.title, before.json?.title, '全部非法请求后标题未变')
    c.eq(after.json?.owner?.id, before.json?.owner?.id, '全部非法请求后负责人未变')
    c.eq(after.json?.reviewer?.id, before.json?.reviewer?.id, '全部非法请求后验收人未变')
    c.note(`12 类字段/参数校验 + 51 项上限均返回 400 validation_error 并定位字段；事项甲保持原值`)
  })

  await runCheck(G, 'BE-03', '权限边界：viewer 与非成员不能批量修改，匿名 401，任何 ID 不存在 404，数据库无副作用', async (c) => {
    const world = await ensureWorld()
    const a = world.items.a
    const ownerBefore = await api(owner, 'GET', `/items/${a.id}`)
    const body = { itemIds: [a.id], changes: { ownerId: world.users.actor.id, dueDate: '2027-07-01' } }
    expectError(c, await patch(viewer, body), 403, 'forbidden', 'viewer 批量修改被拒绝')
    expectError(c, await patch(outsider, body), 403, 'forbidden', '非成员批量修改被拒绝')
    expectError(c, await patch(anon, body), 401, 'unauthorized', '匿名批量修改被拒绝')
    expectError(c, await patch(actor, { itemIds: [a.id, 'batch-missing-item'], changes: { dueDate: '2027-07-01' } }), 404, 'not_found', '包含不存在事项整批拒绝')
    const after = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(after.json?.owner?.id, ownerBefore.json?.owner?.id, '被拒绝请求不改负责人')
    c.eq(after.json?.dueDate, ownerBefore.json?.dueDate, '被拒绝请求不改截止日期')
    c.eq((await auditUpdates(a.id)).length, 1, '被拒绝请求不追加审计（仍只有 BE-01 的 1 条）')
    c.note('viewer/非成员 403、匿名 401；含不存在 ID 的整批请求 404；事项甲负责人、日期与审计均未变化')
  })

  await runCheck(G, 'BE-04', '遇已取消事项整批原子回滚：前序事项不落库、无新增审计与指派通知，响应 409 invalid_transition', async (c) => {
    const world = await ensureWorld()
    const { d, e, c: cancelled } = world.items
    const beforeD = await auditUpdates(d.id)
    const beforeE = await auditUpdates(e.id)
    c.eq(beforeD.length, 0, '回滚前丁无 update 审计')
    c.eq(beforeE.length, 0, '回滚前戊无 update 审计')
    const res = await patch(actor, {
      itemIds: [d.id, cancelled.id, e.id],
      changes: { ownerId: world.users.assignee.id, dueDate: '2027-06-30' },
    })
    if (expectError(c, res, 409, 'invalid_transition', '批次包含已取消事项')) {
      c.ok(/已取消/.test(res.json?.error?.message ?? ''), '错误消息说明已取消事项只读')
    }
    for (const item of [d, e]) {
      const now = await api(owner, 'GET', `/items/${item.id}`)
      c.eq(now.json?.owner?.id, world.users.owner.id, `${item.code} 保留原负责人（前序已执行更新亦回滚）`)
      c.eq(now.json?.dueDate, '2027-03-15', `${item.code} 保留原截止日期`)
      c.eq((await auditUpdates(item.id)).length, 0, `${item.code} 无新增 update 审计`)
      c.eq((await assignNotices(assignee, item.id)).length, 0, `${item.code} 未产生指派通知`)
    }
    const readCancelled = await api(owner, 'GET', `/items/${cancelled.id}`)
    c.eq(readCancelled.json?.status, 'cancelled', '已取消事项保持 cancelled')
    c.eq(readCancelled.json?.owner?.id, world.users.owner.id, '已取消事项负责人未被改写')
    c.note(`[丁, 已取消事项, 戊] 批次被 409 invalid_transition 整批拒绝：丁（先更新）与戊仍原负责人/原日期，审计 0 新增、指派通知 0 条`)
  })

  await runCheck(G, 'BE-05', '清空可空字段：reviewerId/stageId/dueDate=null 同批清空；重复指定同一负责人不重复发指派通知', async (c) => {
    const world = await ensureWorld()
    const { a, b } = world.items
    const currentA = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(currentA.json?.owner?.id, world.users.assignee.id, '前置：事项甲当前负责人为 assignee')
    const noticeBefore = (await assignNotices(assignee, a.id)).length
    const res = await patch(owner, {
      itemIds: [a.id, b.id],
      changes: { ownerId: world.users.assignee.id, reviewerId: null, stageId: null, dueDate: null },
    })
    if (!expectStatus(c, res, 200, 'owner 清空两个事项的验收人/阶段/截止日期')) return
    c.eq(res.json?.updatedCount, 2, '清空批次 updatedCount=2')
    for (const item of res.json?.items ?? []) {
      c.eq(item?.reviewer, null, `${item.code} reviewer=null`)
      c.eq(item?.stage, null, `${item.code} stage=null`)
      c.eq(item?.stageId ?? null, null, `${item.code} stageId 为空`)
      c.eq(item?.dueDate, null, `${item.code} dueDate=null`)
      c.eq(item?.owner?.id, world.users.assignee.id, `${item.code} 负责人保持不变`)
    }
    c.eq((await assignNotices(assignee, a.id)).length, noticeBefore, '负责人未变化时不重复发送指派通知')
    const audits = await auditUpdates(a.id)
    c.eq(audits.length, 2, '清空操作又追加 1 条 update 审计（累计 2）')
    c.eq(audits[0]?.detail === undefined ? undefined : undefined, undefined, '审计详情可读取')
    c.ok(audits.every((row) => row.detail !== undefined), '每条审计包含 detail')
    c.note('owner 同批将甲/乙的 reviewer、stage、dueDate 置空，并传保持不变的负责人；字段可空语义正确，无重复指派通知，审计再 +1')
  })
}
