import { api, ctx, detailOf, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = 'FR-08 阻塞解除条件与依据'

/** 原样发送备份文本，避免 JSON 数字规范化改变备份校验和。 */
async function postRaw(session, pathname, text) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  if (session.cookie) headers.cookie = session.cookie
  const response = await fetch(`${ctx.apiBase}${pathname}`, {
    method: 'POST', headers, body: text, redirect: 'manual', signal: AbortSignal.timeout(25_000),
  })
  const raw = await response.text()
  let json = null
  try { json = raw ? JSON.parse(raw) : null } catch { json = null }
  return { status: response.status, method: 'POST', path: pathname, headers: response.headers, text: raw, json }
}

/**
 * FR-08 阻塞解除条件与依据（真实 Spring Boot + MySQL）。
 * 覆盖：登记解除条件、持久化/只读角色可见/影响分析、长度边界；
 * 有条件的阻塞拒绝无依据的旧 DELETE；新 POST /unblock 必填依据（1～1000 字）并留审计；
 * 解除后的清理、重复解除、权限/参数校验；项目备份恢复保留解除条件；旧客户端兼容、取消清理。
 */
export async function runBlockReleaseChecks() {
  const suffix = String(Date.now()).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = { ready: false, pid: '', key: '', stageId: '', a: null, expected: '双方签署验收单，测试负责人确认通过', evidence: '联调报告 #42 已通过，测试负责人已确认' }
  const owner = makeSession('brOwner')
  const actor = makeSession('brActor')
  const viewer = makeSession('brViewer')
  const outsider = makeSession('brOutsider')
  const anon = makeSession('brAnon')
  const restorer = makeSession('brRestorer')

  const register = async (session, key, label) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_br_${suffix}_${key}`, name: `${label}-${suffix}`, password: 'BlockRelease@12345',
      email: `br_${key}_${suffix}@e2e.local`,
    })
    if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 300)}`)
    const user = res.json?.user ?? res.json
    if (!user?.id) throw new Error(`注册 ${key} 未返回 user.id：${res.text.slice(0, 200)}`)
    session.user = user
    return user
  }

  async function ensureWorld() {
    if (fx.ready) return
    const u = {}
    u.owner = await register(owner, 'o', '解除条件负责人')
    u.actor = await register(actor, 'a', '解除条件执行人')
    u.viewer = await register(viewer, 'v', '解除条件只读者')
    u.outsider = await register(outsider, 'x', '解除条件外部人')
    await register(restorer, 'r', '解除条件恢复员')
    fx.key = `BR${rnd}`
    const pr = await api(owner, 'POST', '/projects', {
      name: `阻塞解除条件回归-${suffix}`, goal: '验证阻塞解除条件与依据闭环', key: fx.key,
    })
    if (pr.status !== 201) throw new Error(`创建项目失败 HTTP ${pr.status} ${pr.text.slice(0, 300)}`)
    fx.pid = pr.json.id
    for (const [session, usr, role] of [[actor, u.actor, 'member'], [viewer, u.viewer, 'viewer']]) {
      const mr = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: usr.id, role })
      if (mr.status !== 201) throw new Error(`添加 ${role} 失败 HTTP ${mr.status} ${mr.text.slice(0, 300)}`)
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stageId = st.json?.items?.[0]?.id
    if (!fx.stageId) throw new Error('项目没有默认阶段')
    fx.users = u
    fx.ready = true
  }

  async function newItem(c, title) {
    const res = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, type: 'task', title: `${title} ${suffix}`,
      ownerId: fx.users.actor.id, reviewerId: fx.users.owner.id,
      acceptance: [{ text: '阻塞解除条件经核实并留下依据', done: false }],
    })
    if (!expectStatus(c, res, 201, `创建事项「${title}」`)) return null
    return res.json
  }

  async function auditFor(itemId) {
    const ar = await api(owner, 'GET', `/audit?project=${encodeURIComponent(fx.pid)}&pageSize=100`)
    return { status: ar.status, rows: (ar.json?.items ?? []).filter((e) => e.targetId === itemId) }
  }

  await runCheck(G, 'BR-01', '登记解除条件：裁剪持久化、viewer 可读、列表/影响分析带出、空白兼容与 1001 字校验', async (c) => {
    await ensureWorld()
    const a = await newItem(c, '解除条件主事项')
    if (!a) return
    fx.a = a
    const blocked = await api(actor, 'POST', `/items/${a.id}/block`, {
      reason: '等待外部接口联调结果', waitingOn: '  外部验收组  ', releaseCondition: `  ${fx.expected}  `,
    })
    if (!expectStatus(c, blocked, 200, 'member 登记带解除条件的阻塞')) return
    c.eq(blocked.json?.blocked, true, '阻塞已登记')
    c.eq(blocked.json?.waitingOn, '外部验收组', '等待对象裁剪后保存')
    c.eq(blocked.json?.releaseCondition, fx.expected, '解除条件裁剪首尾空白后落库并返回')

    for (const [label, session] of [['owner', owner], ['viewer', viewer]]) {
      const one = await api(session, 'GET', `/items/${a.id}`)
      if (expectStatus(c, one, 200, `${label} 读取事项`)) {
        c.eq(one.json?.blocked, true, `${label} 读取 blocked=true`)
        c.eq(one.json?.releaseCondition, fx.expected, `${label} 读取到解除条件`)
      }
    }
    const list = await api(viewer, 'GET', `/items?projectId=${encodeURIComponent(fx.pid)}&pageSize=200`)
    if (expectStatus(c, list, 200, 'viewer 读取事项列表')) {
      c.eq((list.json?.items ?? []).find((i) => i.id === a.id)?.releaseCondition, fx.expected, '事项列表带出解除条件')
    }
    const impact = await api(viewer, 'GET', `/items/${a.id}/impact`)
    if (expectStatus(c, impact, 200, 'viewer 读取影响分析')) {
      c.eq(impact.json?.focus?.releaseCondition, fx.expected, '影响分析 focus 带出解除条件')
      c.eq(impact.json?.focus?.waitingOn, '外部验收组', '影响分析 focus 仍带等待对象')
    }
    expectError(c, await api(outsider, 'GET', `/items/${a.id}`), 403, 'forbidden', '非成员不能读取解除条件')
    expectError(c, await api(anon, 'GET', `/items/${a.id}`), 401, 'unauthorized', '匿名不能读取解除条件')

    const tooLong = await api(actor, 'POST', `/items/${a.id}/block`, { reason: '等待接口联调', releaseCondition: '长'.repeat(1001) })
    if (expectError(c, tooLong, 400, 'validation_error', '解除条件超过 1000 字')) {
      c.ok((tooLong.json?.error?.details ?? []).some((d) => d.path === 'releaseCondition'), '超长错误定位 path=releaseCondition')
    }
    const still = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(still.json?.blocked, true, '校验失败不改已有阻塞状态')
    c.eq(still.json?.releaseCondition, fx.expected, '校验失败不改已有解除条件')
    c.note(`事项 ${a.code}：条件「${fx.expected}」由 member 登记并裁剪保存；owner/viewer 详情、列表、影响分析均可读，外部/匿名拒绝；重复非法超长登记 400 且不破坏已有数据`)
  })

  await runCheck(G, 'BR-02', '解除必须登记依据：旧 DELETE 对有条件的阻塞 409，新 POST /unblock 校验必填/长度/权限/重复，写审计并清空快照', async (c) => {
    await ensureWorld()
    const a = fx.a
    if (!a) { c.fail('BR-01 未就绪事项 A'); return }
    const still = await api(owner, 'GET', `/items/${a.id}`)
    if (still.json?.blocked !== true || still.json?.releaseCondition !== fx.expected) { c.fail('前置事项 A 未处于带解除条件的阻塞状态'); return }

    expectError(c, await api(actor, 'DELETE', `/items/${a.id}/block`), 409, 'release_evidence_required', '有解除条件的旧 DELETE 被拒绝')
    const afterDelete = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(afterDelete.json?.blocked, true, '被拒绝的旧 DELETE 不改变 blocked')
    c.eq(afterDelete.json?.releaseCondition, fx.expected, '被拒绝的旧 DELETE 保留解除条件')
    expectError(c, await api(viewer, 'POST', `/items/${a.id}/unblock`, { evidence: '只读成员尝试解除' }), 403, 'forbidden', 'viewer 不能解除阻塞')
    expectError(c, await api(outsider, 'POST', `/items/${a.id}/unblock`, { evidence: '外部人员尝试解除' }), 403, 'forbidden', '非成员不能解除阻塞')
    expectError(c, await api(anon, 'POST', `/items/${a.id}/unblock`, { evidence: '匿名尝试解除' }), 401, 'unauthorized', '匿名不能解除阻塞')

    for (const [label, body] of [['缺失 evidence', {}], ['空白 evidence', { evidence: '   \n ' }], ['超长 evidence', { evidence: '据'.repeat(1001) }]]) {
      const bad = await api(actor, 'POST', `/items/${a.id}/unblock`, body)
      if (expectError(c, bad, 400, 'validation_error', `${label}`)) {
        c.ok((bad.json?.error?.details ?? []).some((d) => d.path === 'evidence'), `${label}定位 path=evidence`)
      }
    }
    const still2 = await api(owner, 'GET', `/items/${a.id}`)
    c.eq(still2.json?.blocked, true, '校验失败后仍保持阻塞')
    c.eq(still2.json?.releaseCondition, fx.expected, '校验失败后仍保留解除条件')

    const material = `  ${fx.evidence}  `
    const ok = await api(actor, 'POST', `/items/${a.id}/unblock`, { evidence: material })
    if (!expectStatus(c, ok, 200, 'member 填写依据并解除阻塞')) return
    c.eq(ok.json?.blocked, false, '解除后 blocked=false')
    c.eq(ok.json?.blockReason, null, '解除后 blockReason 清空')
    c.eq(ok.json?.waitingOn, null, '解除后 waitingOn 清空')
    c.eq(ok.json?.releaseCondition, null, '解除后 releaseCondition 清空')
    c.eq(ok.json?.status, 'todo', '解除阻塞不改变事项状态')
    expectError(c, await api(actor, 'POST', `/items/${a.id}/unblock`, { evidence: '再次解除' }), 409, 'conflict', '重复解除返回 409 conflict')

    const ar = await auditFor(a.id)
    if (expectStatus(c, ar, 200, '读取审计')) {
      const blockEntry = ar.rows.filter((e) => e.action === 'block').at(-1)
      const dBlock = detailOf(blockEntry)
      c.eq(dBlock?.after?.releaseCondition, fx.expected, 'block 审计 after 含解除条件')
      const unblockEntry = ar.rows.find((e) => e.action === 'update' && detailOf(e)?.message === '解除阻塞')
      c.ok(Boolean(unblockEntry), '解除阻塞产生 update 审计条目')
      if (unblockEntry) {
        const d = detailOf(unblockEntry)
        c.eq(d?.before?.blocked, true, '解除审计 before.blocked=true')
        c.eq(d?.after?.blocked, false, '解除审计 after.blocked=false')
        c.eq(d?.before?.releaseCondition, fx.expected, '解除审计 before 保留解除条件')
        c.eq(d?.after?.releaseCondition, null, '解除审计 after.releaseCondition=null')
        c.eq(d?.extra?.releaseEvidence, fx.evidence, '解除依据裁剪后写入审计 extra.releaseEvidence')
        c.eq(unblockEntry?.actor?.id, fx.users.actor.id, '解除审计 actor=执行 member')
      }
    }
    c.note(`条件阻塞只能经新接口解除：缺/空/超长依据 400、无权限 401/403、旧 DELETE 409 release_evidence_required；member 解除成功清空阻塞四字段，依据「${fx.evidence}」写 update 审计 before/after/extra，重复解除 409`)
  })

  await runCheck(G, 'BR-03', '备份恢复保留未解除的解除条件：备份原始字段、恢复后受证据门槛保护、可凭依据解除', async (c) => {
    await ensureWorld()
    const e = await newItem(c, '待恢复的条件阻塞')
    if (!e) return
    const cond = '双方复测报告均由质量负责人签字后解除'
    const evidence = '复测报告 QR-2026-08 已由质量负责人签字'
    const blocked = await api(owner, 'POST', `/items/${e.id}/block`, { reason: '等待双方复测签字', waitingOn: '质量负责人', releaseCondition: cond })
    if (!expectStatus(c, blocked, 200, '登记待恢复阻塞')) return

    const backup = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (!expectStatus(c, backup, 200, 'owner 下载完整备份')) return
    const sourceRow = (backup.json?.data?.items ?? []).find((r) => r.id === e.id)
    c.eq(sourceRow?.block_release_condition, cond, '备份原始行保留 block_release_condition')
    c.eq(sourceRow?.blocked, 1, '备份原始行 blocked=1')
    const restored = await postRaw(restorer, '/projects/restore', backup.text)
    if (!expectStatus(c, restored, 201, '原样备份恢复为新项目')) return
    const newPid = restored.json?.project?.id
    c.ok(Boolean(newPid) && newPid !== fx.pid, '恢复产生新项目 id')
    const rlist = await api(restorer, 'GET', `/items?projectId=${encodeURIComponent(newPid)}&pageSize=200`)
    if (!expectStatus(c, rlist, 200, '恢复员读取恢复后的项目事项')) return
    const re = (rlist.json?.items ?? []).find((i) => i.title === e.title)
    if (!re?.id) { c.fail('未在恢复后的项目中找到条件阻塞事项'); return }
    c.eq(re.blocked, true, '恢复后事项仍为阻塞')
    c.eq(re.blockReason, '等待双方复测签字', '恢复后阻塞原因保持')
    c.eq(re.waitingOn, '质量负责人', '恢复后等待对象保持')
    c.eq(re.releaseCondition, cond, '恢复后解除条件保持')
    expectError(c, await api(restorer, 'DELETE', `/items/${re.id}/block`), 409, 'release_evidence_required', '恢复后的条件阻塞同样拒绝无依据旧 DELETE')
    const unblock = await api(restorer, 'POST', `/items/${re.id}/unblock`, { evidence })
    if (expectStatus(c, unblock, 200, '恢复员填写依据解除恢复后事项')) {
      c.eq(unblock.json?.releaseCondition, null, '恢复后事项解除时清空解除条件')
      c.eq(unblock.json?.blocked, false, '恢复后事项成功解除')
      const after = await api(restorer, 'GET', `/items/${re.id}`)
      c.eq(after.json?.releaseCondition, null, '恢复后事项重新读取 releaseCondition=null')
    }
    c.note(`原项目事项 ${e.code} 的解除条件「${cond}」随备份原文 block_release_condition 保存；恢复为新项目 ${newPid} 后 DTO 三字段与条件一致，旧 DELETE 仍 409，新接口填写「${evidence}」后解除并清空`)
  })

  await runCheck(G, 'BR-04', '旧客户端兼容与生命周期清理：无/空白解除条件可用旧 DELETE，1000 字边界，取消时清空解除条件', async (c) => {
    await ensureWorld()
    const legacy = await newItem(c, '旧接口无解除条件')
    const blank = await newItem(c, '旧接口空白解除条件')
    const boundary = await newItem(c, '解除条件长度边界')
    const cancelling = await newItem(c, '取消清理解除条件')
    if (!legacy || !blank || !boundary || !cancelling) return

    const b1 = await api(owner, 'POST', `/items/${legacy.id}/block`, { reason: '旧客户端登记阻塞' })
    if (expectStatus(c, b1, 200, '不传 releaseCondition 登记旧式阻塞')) {
      c.eq(b1.json?.blocked, true, '旧式阻塞已登记')
      c.eq(b1.json?.releaseCondition, null, '未传 releaseCondition 时返回 null')
      const d1 = await api(owner, 'DELETE', `/items/${legacy.id}/block`)
      if (expectStatus(c, d1, 200, '无解除条件的旧式阻塞仍可旧 DELETE 解除')) {
        c.eq(d1.json?.blocked, false, '旧式阻塞解除成功')
        c.eq(d1.json?.releaseCondition, null, '解除后 releaseCondition=null')
      }
    }
    const b2 = await api(owner, 'POST', `/items/${blank.id}/block`, { reason: '旧客户端传空白条件', releaseCondition: '   ' })
    if (expectStatus(c, b2, 200, '空白解除条件登记兼容旧客户端')) {
      c.eq(b2.json?.releaseCondition, null, '空白 releaseCondition 规范化为 null')
      c.eq((await api(owner, 'DELETE', `/items/${blank.id}/block`)).status, 200, '空白条件视作无解除条件，旧 DELETE 成功')
    }

    const exact = '据'.repeat(1000)
    const b3 = await api(owner, 'POST', `/items/${boundary.id}/block`, { reason: '一千字解除条件边界', releaseCondition: exact })
    if (expectStatus(c, b3, 200, '1000 字解除条件位于允许边界')) {
      c.eq(b3.json?.releaseCondition?.length, 1000, '1000 字解除条件完整保存')
      expectError(c, await api(owner, 'DELETE', `/items/${boundary.id}/block`), 409, 'release_evidence_required', '有条件(1000 字)拒绝无依据旧 DELETE')
      const ev = await api(owner, 'POST', `/items/${boundary.id}/unblock`, { evidence: '证'.repeat(1000) })
      if (expectStatus(c, ev, 200, '1000 字依据位于允许边界')) c.eq(ev.json?.releaseCondition, null, '1000 字解除后清空条件')
    }
    const b4 = await api(owner, 'POST', `/items/${cancelling.id}/block`, { reason: '取消前阻塞', releaseCondition: '准备取消，无需再解除' })
    if (expectStatus(c, b4, 200, '取消前登记条件阻塞')) {
      const cancelled = await api(owner, 'POST', `/items/${cancelling.id}/cancel`, { reason: '需求取消，清理阻塞快照', downstreamAction: 'detach' })
      if (expectStatus(c, cancelled, 200, '取消带解除条件的阻塞事项')) {
        c.eq(cancelled.json?.blocked, false, '取消后 blocked=false')
        c.eq(cancelled.json?.releaseCondition, null, '取消后 releaseCondition 清空')
        c.eq(cancelled.json?.blockReason, null, '取消后 blockReason 清空')
        c.eq(cancelled.json?.waitingOn, null, '取消后 waitingOn 清空')
        const reread = await api(owner, 'GET', `/items/${cancelling.id}`)
        c.eq(reread.json?.releaseCondition, null, '取消后重新读取 releaseCondition=null')
      }
    }
    c.note('兼容：无/空白 releaseCondition 可沿用旧 DELETE；1000 字条件/1000 字依据均可接受并逐字保留，超出 1000 拒绝；取消阻塞事项清空 blocked/reason/waitingOn/releaseCondition（防止残留条件泄露）')
  })
}
