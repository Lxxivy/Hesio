import { api, ctx, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-12 归档结项处置'

/**
 * FR-12 归档前置清单与结项处置（真实 Spring Boot + MySQL）。
 * AC-01 只读预检：待归档阻断项/跟进人/权限；AC-02 非法处置全部拒绝且零副作用；
 * AC-03 混合后续跟进/不再推进成功归档，快照、审计、只读屏障；
 * AC-04 解除归档再归档追加新记录、原记录保留；零阻断项目可选说明直接归档。
 */
export async function runArchiveCloseoutChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = { key: `AC${rnd}A`, key2: `D${rnd}B`, blockers: [], blockers2: [], firstRecord: null, firstNote: '', auditBaseline: 0 }
  const q = (sql, params = []) => mysqlQuery(sql, params, { db: ctx.opts.dbName })
  const count = async (sql, params) => Number((await q(sql, params))[0]?.n ?? 0)
  const details = (res) => (Array.isArray(res.json?.error?.details) ? res.json.error.details : [])
  const issue = (res, pathPart, textPart = '') => details(res).find((i) => String(i?.path ?? '').includes(pathPart) && (!textPart || String(i?.message ?? '').includes(textPart)))
  const keyOf = (b) => `${b.kind}:${b.id ?? b.blockerId}`
  const parseDetail = (value) => {
    if (value && typeof value === 'object') return value
    try { return JSON.parse(value || '{}') } catch { return {} }
  }

  const owner = makeSession('acOwner')
  const member = makeSession('acMember')
  const viewer = makeSession('acViewer')
  const outsider = makeSession('acOutsider')
  const anon = makeSession('acAnon')
  const u = {}
  const register = async (session, role, name, c) => {
    const r = await api(session, 'POST', '/auth/register', {
      username: `e2e_ac_${token}_${role}`, name, password: 'Archive@12345', email: `ac_${role}_${token}@e2e.local`,
    })
    if (!expectStatus(c, r, 201, `注册 ${role}`)) return null
    return r.json?.user ?? null
  }
  const itemBody = (title, ownerId) => ({
    projectId: fx.pid, stageId: fx.stageId, title, type: 'task', ownerId,
    acceptance: [{ text: '归档结项验收条件：证据完整且已复核', done: false }],
  })
  const patchProject = (pid, body) => api(owner, 'PATCH', `/projects/${pid}`, body)
  const auditList = async (pid) => {
    const res = await api(owner, 'GET', `/audit?project=${pid}&pageSize=100`)
    return { res, items: Array.isArray(res.json?.items) ? res.json.items : [] }
  }
  const archiveAudit = (items, pid) => items.find((e) => e.action === 'archive' && e.targetType === 'project' && e.targetId === pid)
  const validResolutions = () => fx.blockers.map((b) => {
    if (b.kind === 'deliverable') {
      return { kind: 'deliverable', id: b.id, disposition: 'carry_over', note: '交付物转交成员继续验收并跟进整改', followUpOwnerId: u.member.id }
    }
    if (b.id === fx.b.id) return { kind: 'item', id: b.id, disposition: 'waived', note: '阻塞依赖外部接口，经确认不再推进' }
    return { kind: 'item', id: b.id, disposition: 'carry_over', note: '跨版本遗留事项由负责人继续跟进', followUpOwnerId: u.owner.id }
  })
  const validCloseout = () => ({
    note: '  跨版本交接：交付物由成员继续验收，阻塞事项停止推进。  ',
    resolutions: validResolutions(),
  })
  const expectInvalid = async (c, label, payload, pathPart, textPart = '') => {
    const res = await patchProject(fx.pid, payload)
    expectError(c, res, 400, 'validation_error', label)
    c.ok(Boolean(issue(res, pathPart, textPart)), `${label}：details 命中路径 ${pathPart}${textPart ? ` 且提示含「${textPart}」` : ''}（实际 ${JSON.stringify(details(res)).slice(0, 360)}）`)
    return res
  }

  // ───────────────────────── AC-01：只读预检与数据夹具 ─────────────────────────
  await runCheck(G, 'AC-01', '归档预检：未完成事项与待验收交付物列全、只读可查不可改、owner 权限、跟进人范围；创建项目不产生处理记录', async (c) => {
    u.owner = await register(owner, 'owner', `结项负责人-${suffix}`, c)
    u.member = await register(member, 'member', `结项成员-${suffix}`, c)
    u.viewer = await register(viewer, 'viewer', `结项只读-${suffix}`, c)
    u.outsider = await register(outsider, 'outsider', `结项外部-${suffix}`, c)
    if (!u.owner || !u.member || !u.viewer || !u.outsider) return

    const p1 = await api(owner, 'POST', '/projects', { name: `归档结项回归 ${suffix}`, goal: '验证先结项后归档、保留处置记录并可恢复协作', key: fx.key })
    if (!expectStatus(c, p1, 201, '创建主项目')) return
    fx.pid = p1.json?.id ?? ''
    const p2 = await api(owner, 'POST', '/projects', { name: `零阻断归档项 ${suffix}`, goal: '验证无需逐项处置时的归档与复档', key: fx.key2 })
    if (!expectStatus(c, p2, 201, '创建零阻断项目')) return
    fx.pid2 = p2.json?.id ?? ''
    for (const [user, role] of [[u.member, 'member'], [u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `主项目加入 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取主项目阶段')) return
    fx.stageId = st.json?.items?.[0]?.id
    if (!fx.stageId) { c.fail('主项目缺少默认阶段'); return }
    const st2 = await api(owner, 'GET', `/projects/${fx.pid2}/stages`)
    if (!expectStatus(c, st2, 200, '读取零阻断项目阶段')) return
    fx.stage2 = st2.json?.items?.[0]?.id

    const a = await api(owner, 'POST', '/items', itemBody(`待验收交付的事项-${suffix}`, u.owner.id))
    if (!expectStatus(c, a, 201, '创建未完成事项 A')) return
    fx.a = a.json
    const b = await api(owner, 'POST', '/items', itemBody(`阻塞待处置事项-${suffix}`, u.member.id))
    if (!expectStatus(c, b, 201, '创建未完成事项 B')) return
    fx.b = b.json
    const blk = await api(owner, 'POST', `/items/${fx.b.id}/block`, { reason: '等待外部供应商给出最终接口', waitingOn: '外部供应商' })
    if (!expectStatus(c, blk, 200, '阻塞事项 B')) return
    c.eq(blk.json?.blocked, true, '事项 B 处于阻塞状态')
    const dl = await api(owner, 'POST', `/items/${fx.a.id}/deliverables`, { name: `提交待验收交付物-${suffix}.pdf`, version: 'v1', status: 'submitted', notes: '供结项快照校验' })
    if (!expectStatus(c, dl, 201, '创建已提交待验收交付物')) return
    fx.dl = dl.json
    c.eq(dl.json?.status, 'submitted', '交付物状态 submitted')

    const p2d = await api(owner, 'POST', '/items', itemBody(`零阻断项目已完成事项-${suffix}`, u.owner.id))
    if (!expectStatus(c, p2d, 201, '创建零阻断项目已完成事项')) return
    fx.done = p2d.json
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${fx.done.id}`, { status: 'doing' }), 200, '启动零阻断项目事项')) return
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${fx.done.id}`, { status: 'review' }), 200, '提交零阻断项目事项验收')) return
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${fx.done.id}`, { status: 'done' }), 200, '完成零阻断项目事项')) return

    const chkRes = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, chkRes, 200, 'owner 读取归档预检')) return
    const chk = chkRes.json
    fx.blockers = Array.isArray(chk.blockers) ? chk.blockers : []
    c.eq(chk.projectId, fx.pid, 'projectId 正确')
    c.eq(chk.status, 'active', '预检 status=active')
    c.eq(chk.archived, false, '预检 archived=false')
    c.eq(chk.canArchive, true, '预检 canArchive=true')
    c.eq(chk.requiresDisposition, true, '有待结项阻断项 requiresDisposition=true')
    c.eq(chk.blockerCount, 3, '阻断项共 3 项（2 未完成事项 + 1 待验收交付物）')
    c.eq(chk.unfinishedItemCount, 2, '未完成事项 2 项')
    c.eq(chk.pendingDeliverableCount, 1, '待处理交付物 1 项')
    c.eq(chk.latestRecord, null, '从未归档 latestRecord=null')
    c.ok(typeof chk.generatedAt === 'string' && chk.generatedAt.length >= 10, '含 generatedAt 时间')
    const keys = fx.blockers.map(keyOf)
    c.includes(keys, `item:${fx.a.id}`, '阻断项含未完成事项 A（即使已有交付物）')
    c.includes(keys, `item:${fx.b.id}`, '阻断项含阻塞事项 B')
    c.includes(keys, `deliverable:${fx.dl.id}`, '阻断项含待验收交付物')
    c.ok(!keys.includes(`deliverable:${fx.done.id}`), '已完成事项本身不进入阻断项')
    const bA = fx.blockers.find((x) => x.kind === 'item' && x.id === fx.a.id)
    const bB = fx.blockers.find((x) => x.kind === 'item' && x.id === fx.b.id)
    const bD = fx.blockers.find((x) => x.kind === 'deliverable' && x.id === fx.dl.id)
    c.ok(bA?.code && bA.code !== bB?.code && bA.title === a.json?.title, '事项阻断项带编号与标题')
    c.eq(bB?.blocked, true, '阻塞事项标记 blocked=true')
    c.ok(typeof bB?.status === 'string' && bB.status !== 'done', '阻塞事项 status 非 done')
    c.ok(bD?.code === bA?.code && bD?.title === fx.dl.name && bD?.status === 'submitted' && bD?.version === 'v1', '交付物阻断项带所属事项编号/名称/版本/状态')
    c.ok(bD?.itemId === fx.a.id && bA?.ownerName === u.owner.name, '阻断项带归属及负责人姓名')
    fx.blockers = fx.blockers.map((x) => ({ ...x }))

    const memIds = (chk.followUpMembers ?? []).map((m) => m.id)
    c.ok(memIds.includes(u.owner.id) && memIds.includes(u.member.id), '后续跟进人候选含 owner 与可写成员')
    c.ok(!memIds.includes(u.viewer.id) && !memIds.includes(u.outsider.id), '只读成员与非成员不可作为跟进人')
    c.ok((chk.followUpMembers ?? []).every((m) => m.id && m.name && m.role && m.type), '候选跟进人 DTO 完整')

    const chk2 = await api(owner, 'GET', `/projects/${fx.pid2}/archive-check`)
    if (!expectStatus(c, chk2, 200, '读取零阻断项目预检')) return
    fx.chk2 = chk2.json
    c.ok(chk2.json?.blockerCount === 0 && Array.isArray(chk2.json?.blockers) && chk2.json.blockers.length === 0, '已完成事项不阻断归档')
    c.ok(chk2.json?.requiresDisposition === false && chk2.json?.canArchive === true && chk2.json?.latestRecord === null, '零阻断项目无需逐项处置且无历史记录')

    for (const [label, sess, expected, code] of [
      ['协作成员无权查看/执行归档预检', member, 403, 'forbidden'],
      ['只读成员无权查看/执行归档预检', viewer, 403, 'forbidden'],
      ['非成员无权查看/执行归档预检', outsider, 403, 'forbidden'],
      ['匿名不能读取归档预检', anon, 401, 'unauthorized'],
    ]) {
      expectError(c, await api(sess, 'GET', `/projects/${fx.pid}/archive-check`), expected, code, label)
    }
    expectError(c, await api(owner, 'GET', '/projects/not-a-project/archive-check'), 403, 'forbidden', '非成员预检不存在项目被成员守卫拒绝')

    const au = await auditList(fx.pid)
    if (expectStatus(c, au.res, 200, '读取初始审计')) {
      fx.auditBaseline = au.items.length
      c.ok(au.items.some((e) => e.action === 'create') && !au.items.some((e) => e.action === 'archive'), '初始审计已有创建记录但没有归档记录')
    }
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_records WHERE project_id IN (?, ?)', [fx.pid, fx.pid2]), 0, '预检不落任何归档记录')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_resolutions WHERE project_id IN (?, ?)', [fx.pid, fx.pid2]), 0, '预检不落任何处置记录')
  })

  // ───────────────────────── AC-02：非法处置清单原子拒绝 ─────────────────────────
  await runCheck(G, 'AC-02', '归档结项校验：缺清单/漏项/重复/未知项/非法处置/空说明/非法跟进人/超长/夹带修改等全部 400 validation_error，零落库零审计', async (c) => {
    if (!fx.pid || fx.blockers.length !== 3) { c.fail('AC-01 夹具未就绪'); return }
    const V = validResolutions()
    const [r0, r1, r2] = V
    const idxB = V.findIndex((r) => r.id === fx.b.id)
    const idxA = V.findIndex((r) => r.id === fx.a.id)
    const idxD = V.findIndex((r) => r.kind === 'deliverable')
    c.ok(r0 && r1 && r2 && idxA >= 0 && idxB >= 0 && idxD >= 0, '非法用例基线为三项均有处置的合法清单')
    const missingOne = V.filter((_, i) => i !== 0)
    const missingDesc = fx.blockers[0]
    await expectInvalid(c, '阻断项存在但完全缺 closeout', { status: 'archived' }, 'closeout.resolutions', '存在未完成事项或待处理交付物')
    await expectInvalid(c, 'closeout 为数组而非对象', { status: 'archived', closeout: [] }, 'closeout', 'expected object')
    await expectInvalid(c, 'resolutions 为空数组等同漏处置', { status: 'archived', closeout: { resolutions: [] } }, 'closeout.resolutions', '请逐项填写处置方式')
    await expectInvalid(c, 'resolutions 非数组', { status: 'archived', closeout: { resolutions: 'waived' } }, 'closeout.resolutions', 'expected array')
    await expectInvalid(c, '缺少其中一个阻断项', { status: 'archived', closeout: { resolutions: missingOne } }, 'closeout.resolutions', `缺少处置项：${missingDesc.code} · ${missingDesc.title}`)
    await expectInvalid(c, '重复处置同一阻断项', { status: 'archived', closeout: { resolutions: [...V, { ...r0 }] } }, `closeout.resolutions[${V.length}].id`, '同一阻断项只能处置一次')
    await expectInvalid(c, '未知/伪造阻断项 ID', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === 0 ? { ...r, id: 'fake-blocker-id' } : r)) } }, 'closeout.resolutions[0].id', '不是当前项目的待结项阻断项')
    await expectInvalid(c, '非法 disposition', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === 1 ? { ...r, disposition: 'deleted' } : r)) } }, 'closeout.resolutions[1].disposition', '只能是 carry_over')
    await expectInvalid(c, '非法阻断项 kind', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === 0 ? { ...r, kind: 'epic' } : r)) } }, 'closeout.resolutions[0].kind', '只能是 item 或 deliverable')
    await expectInvalid(c, '处置说明为空白', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === 1 ? { ...r, note: '   ' } : r)) } }, 'closeout.resolutions[1].note', '不能为空')
    await expectInvalid(c, '处置说明缺少字段', { status: 'archived', closeout: { resolutions: V.map((r, i) => { if (i !== 1) return r; const { note, ...rest } = r; return rest }) } }, 'closeout.resolutions[1].note', '缺少必填字段')
    await expectInvalid(c, 'carry_over 未指定跟进人', { status: 'archived', closeout: { resolutions: V.map((r, i) => { if (i !== idxA) return r; const { followUpOwnerId, ...rest } = r; return rest }) } }, `closeout.resolutions[${idxA}].followUpOwnerId`, '必须指定项目内的跟进人')
    await expectInvalid(c, 'carry_over 跟进人为只读成员', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === idxD ? { ...r, followUpOwnerId: u.viewer.id } : r)) } }, `closeout.resolutions[${idxD}].followUpOwnerId`, '跟进人必须是当前项目负责人或具有写入权限的成员')
    await expectInvalid(c, 'carry_over 跟进人为非成员', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === idxD ? { ...r, followUpOwnerId: u.outsider.id } : r)) } }, `closeout.resolutions[${idxD}].followUpOwnerId`, '跟进人必须是当前项目负责人或具有写入权限的成员')
    await expectInvalid(c, 'waived 不应指定跟进人', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === idxB ? { ...r, followUpOwnerId: u.member.id } : r)) } }, `closeout.resolutions[${idxB}].followUpOwnerId`, '不应指定跟进人')
    await expectInvalid(c, 'closeout 含未知字段', { status: 'archived', closeout: { ...validCloseout(), extraField: true } }, 'closeout.extraField', 'Unrecognized key')
    await expectInvalid(c, '处置项含未知字段', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === idxA ? { ...r, unknownProp: 1 } : r)) } }, `closeout.resolutions[${idxA}].unknownProp`, 'Unrecognized key')
    await expectInvalid(c, '逐项说明超过 500 字符', { status: 'archived', closeout: { resolutions: V.map((r, i) => (i === idxD ? { ...r, note: '长'.repeat(501) } : r)) } }, `closeout.resolutions[${idxD}].note`, '最多 500')
    await expectInvalid(c, '整体归档说明超过 1000 字符', { status: 'archived', closeout: { ...validCloseout(), note: '交'.repeat(1001) } }, 'closeout.note', '不能超过 1000')
    await expectInvalid(c, '整体说明非字符串', { status: 'archived', closeout: { ...validCloseout(), note: 123 } }, 'closeout.note', 'expected string')
    await expectInvalid(c, '归档请求夹带改名', { status: 'archived', name: '借归档改名', closeout: validCloseout() }, 'name', '归档请求不能同时修改项目字段')
    await expectInvalid(c, '非归档 PATCH 夹带 closeout', { goal: '偷带结项字段', closeout: validCloseout() }, 'closeout', '仅当 status 为 archived')

    // 只读项目下的越权请求与未认证请求也不能落任何记录；先证明合法清单本身能够通过格式校验。
    for (const [label, sess, expected, code] of [
      ['协作成员不能归档项目', member, 403, 'forbidden'],
      ['只读成员不能归档项目', viewer, 403, 'forbidden'],
      ['非成员不能归档项目', outsider, 403, 'forbidden'],
      ['匿名不能归档项目', anon, 401, 'unauthorized'],
    ]) {
      expectError(c, await api(sess, 'PATCH', `/projects/${fx.pid}`, { status: 'archived', closeout: validCloseout() }), expected, code, label)
    }

    const pg = await api(owner, 'GET', `/projects/${fx.pid}`)
    if (expectStatus(c, pg, 200, '所有非法归档被拒后项目仍可读')) {
      c.eq(pg.json?.status, 'active', '非法归档尝试后项目仍为 active')
      c.eq(pg.json?.name, `归档结项回归 ${suffix}`, '夹带改名未生效')
    }
    const chk = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (expectStatus(c, chk, 200, '非法尝试后重新预检')) {
      c.eq(chk.json?.archived, false, '重新预检仍未归档')
      c.eq(chk.json?.blockerCount, 3, '阻断项清单保持不变')
      c.eq(chk.json?.latestRecord, null, '非法归档不产生任何记录')
    }
    const au = await auditList(fx.pid)
    if (expectStatus(c, au.res, 200, '非法尝试后读取审计')) {
      c.eq(au.items.length, fx.auditBaseline, '非法归档尝试不新增审计记录')
      c.ok(!au.items.some((e) => e.action === 'archive'), '审计无 archive 动作')
    }
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_records WHERE project_id IN (?, ?)', [fx.pid, fx.pid2]), 0, '非法尝试后归档记录仍为 0')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_resolutions WHERE project_id IN (?, ?)', [fx.pid, fx.pid2]), 0, '非法尝试后处置明细仍为 0')
    c.eq((await q('SELECT status FROM projects WHERE id = ?', [fx.pid]))[0]?.status, 'active', '数据库项目状态仍为 active')
  })

  // ───────────────────────── AC-03：逐项处置后归档、快照与只读屏障 ─────────────────────────
  await runCheck(G, 'AC-03', '合法混合处置归档：AI 成员可作后续跟进人；归档记录冻结阻断项原状态与说明；审计含完整处置；项目随即只读', async (c) => {
    if (!fx.pid || fx.blockers.length !== 3) { c.fail('AC-01 夹具未就绪'); return }
    const agentName = `结项跟进助手-${suffix}`
    const ag = await api(owner, 'POST', `/projects/${fx.pid}/agents`, {
      name: agentName, roleTitle: '跟进助手', responsibilities: '承接结项后续跟进', capabilities: ['记录跟进'], tools: ['summarize_discussion'], accessScope: 'project',
    })
    if (!expectStatus(c, ag, 201, '创建项目内 AI 协作成员')) return
    fx.agent = ag.json
    const chkRes = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, chkRes, 200, '归档前重新读取预检')) return
    fx.blockers = chkRes.json?.blockers ?? []
    const plan = fx.blockers.map((b) => {
      if (b.id === fx.b.id) {
        return { kind: b.kind, id: b.id, disposition: 'waived', note: '  阻塞项经负责人确认不再推进，由团队在后续版本重新评估。  ' }
      }
      if (b.kind === 'deliverable') {
        return { kind: b.kind, id: b.id, disposition: 'carry_over', note: '  交付物待验收，转交成员继续跟进。  ', followUpOwnerId: u.member.id }
      }
      return { kind: b.kind, id: b.id, disposition: 'carry_over', note: '  未完成事项由 AI 助手协助负责人继续跟进。  ', followUpOwnerId: fx.agent.id }
    })
    const followIds = (chkRes.json?.followUpMembers ?? []).map((m) => m.id)
    c.ok(followIds.includes(fx.agent.id) && followIds.includes(u.member.id) && followIds.includes(u.owner.id), '后续跟进人候选包含项目内 AI 协作成员')
    c.ok(!followIds.includes(u.viewer.id) && !followIds.includes(u.outsider.id), '候选排除只读成员与非成员')
    c.eq(plan.length, 3, '三项阻断项均有处置')
    const note = '  跨版本交接：交付物由成员继续验收，阻塞事项停止推进，AI 协助跟进遗留事项。  '
    const before = await auditList(fx.pid)
    if (!expectStatus(c, before.res, 200, '归档前读取审计基线')) return
    const itemSnapBefore = await api(owner, 'GET', `/items/${fx.a.id}`)
    const blockedSnapBefore = await api(owner, 'GET', `/items/${fx.b.id}`)
    if (!expectStatus(c, itemSnapBefore, 200, '归档前读取事项 A')) return
    if (!expectStatus(c, blockedSnapBefore, 200, '归档前读取阻塞事项 B')) return

    const arc = await patchProject(fx.pid, { status: 'archived', closeout: { note, resolutions: plan } })
    if (!expectStatus(c, arc, 200, 'owner 提交逐项结项处置并归档')) return
    c.eq(arc.json?.status, 'archived', '归档响应 status=archived')
    const pg = await api(owner, 'GET', `/projects/${fx.pid}`)
    if (expectStatus(c, pg, 200, '归档后读取项目')) c.eq(pg.json?.status, 'archived', '项目状态已持久化 archived')

    const chk = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, chk, 200, '归档后读取归档预检与最新记录')) return
    c.eq(chk.json?.archived, true, 'archived=true')
    c.eq(chk.json?.canArchive, false, '归档后 canArchive=false')
    const rec = chk.json?.latestRecord
    if (!rec) { c.fail('归档后 latestRecord 缺失'); return }
    fx.firstRecord = rec
    fx.firstNote = note.trim()
    c.ok(typeof rec.id === 'string' && rec.id.length > 0 && rec.id !== 'undefined', '处理记录 id 生成')
    c.eq(rec.projectId, fx.pid, '最新记录 projectId 正确')
    c.eq(rec.archivedBy?.id, u.owner.id, '归档人 id 为 owner')
    c.eq(rec.archivedBy?.name, u.owner.name, '归档人姓名快照')
    c.ok(typeof rec.archivedAt === 'string' && rec.archivedAt.length >= 20 && !Number.isNaN(Date.parse(rec.archivedAt)), '归档时间 ISO 可解析')
    c.eq(rec.note, note.trim(), '整体说明去除首尾空白后保存')
    c.eq(rec.blockerCount, 3, '记录阻断项总数 3')
    c.eq(rec.carryOverCount, 2, '后续跟进 carry_over 2 项')
    c.eq(rec.waivedCount, 1, '不再推进 waived 1 项')
    c.eq(rec.resolutions?.length, 3, '记录含 3 条逐项处置')
    const rByKey = new Map((rec.resolutions ?? []).map((r) => [keyOf(r), r]))
    c.eq(rByKey.size, 3, '记录中各阻断项恰好一条处置')
    for (const b of fx.blockers) {
      const r = rByKey.get(keyOf(b))
      const p = plan.find((x) => x.id === b.id && x.kind === b.kind)
      if (!r || !p) { c.fail(`记录缺少阻断项 ${keyOf(b)}`); continue }
      c.eq(r.kind, b.kind, `${keyOf(b)} 记录 kind`)
      c.eq(r.code, b.code, `${keyOf(b)} 保留阻断项编号快照`)
      c.eq(r.title, b.title, `${keyOf(b)} 保留阻断项标题快照`)
      c.eq(r.status, b.status, `${keyOf(b)} 保留归档时原状态快照（不因处置改写）`)
      c.eq(r.disposition, p.disposition, `${keyOf(b)} disposition`)
      c.eq(r.note, p.note.trim(), `${keyOf(b)} 说明去除首尾空白保存`)
      if (p.disposition === 'carry_over') {
        const expectedTarget = p.followUpOwnerId === fx.agent.id
          ? { id: fx.agent.id, name: agentName }
          : { id: u.member.id, name: u.member.name }
        c.eq(r.followUpOwner?.id, expectedTarget.id, `${keyOf(b)} 后续跟进人 id`)
        c.eq(r.followUpOwner?.name, expectedTarget.name, `${keyOf(b)} 后续跟进人姓名快照`)
      } else {
        c.eq(r.followUpOwner, null, `${keyOf(b)} 不再推进无跟进人`)
      }
    }

    const itemAfter = await api(owner, 'GET', `/items/${fx.a.id}`)
    const blockedAfter = await api(owner, 'GET', `/items/${fx.b.id}`)
    if (expectStatus(c, itemAfter, 200, '归档后读取事项 A')) {
      c.eq(itemAfter.json?.status, itemSnapBefore.json?.status, '处置记录不改写事项 A 原状态')
      c.eq(itemAfter.json?.title, itemSnapBefore.json?.title, '事项 A 标题保持不变')
      const dA = (itemAfter.json?.deliverables ?? []).find((d) => d.id === fx.dl.id)
      c.eq(dA?.status, 'submitted', ' waived/carry_over 不改写交付物待验收状态')
    }
    if (expectStatus(c, blockedAfter, 200, '归档后读取事项 B')) {
      c.eq(blockedAfter.json?.status, blockedSnapBefore.json?.status, '处置记录不改写事项 B 原状态')
      c.eq(blockedAfter.json?.blocked, true, '对阻塞事项选择不再推进不会自动解除其阻塞标记')
    }

    const au = await auditList(fx.pid)
    if (expectStatus(c, au.res, 200, '归档后读取审计')) {
      c.eq(au.items.length, before.items.length + 1, '成功归档仅追加一条审计记录')
      const entry = archiveAudit(au.items, fx.pid)
      c.ok(Boolean(entry), '审计含 archive 动作')
      c.eq(entry?.actor?.id, u.owner.id, '归档审计操作人为 owner')
      c.eq(entry?.targetType, 'project', '归档审计 targetType=project')
      c.eq(entry?.targetId, fx.pid, '归档审计 targetId=pid')
      const d = parseDetail(entry?.detail)
      c.ok(String(d.message).includes('归档项目') && String(d.message).includes('已逐项结项处置'), '审计文案说明已逐项结项处置')
      c.eq(d.before?.status, 'active', '审计 before 状态 active')
      c.eq(d.after?.status, 'archived', '审计 after 状态 archived')
      c.eq(d.extra?.archiveRecordId, rec.id, '审计关联归档记录 id')
      c.eq(d.extra?.closeoutNote, note.trim(), '审计保存整体说明')
      c.eq(d.extra?.blockerCount, 3, '审计 blockerCount=3')
      c.eq(d.extra?.carryOverCount, 2, '审计 carryOverCount=2')
      c.eq(d.extra?.waivedCount, 1, '审计 waivedCount=1')
      c.eq(d.extra?.resolutions?.length, 3, '审计含三条逐项处置')
      const aiAudit = (d.extra?.resolutions ?? []).find((r) => r.blockerId === fx.a.id && r.kind === 'item')
      c.ok(aiAudit?.followUpOwnerId === fx.agent.id && aiAudit?.followUpOwnerName === agentName && aiAudit?.disposition === 'carry_over', '审计记录 AI 后续跟进人处置')
      const waiveAudit = (d.extra?.resolutions ?? []).find((r) => r.blockerId === fx.b.id && r.kind === 'item')
      c.ok(waiveAudit?.disposition === 'waived' && waiveAudit?.followUpOwnerId === null && waiveAudit?.followUpOwnerName === null, '审计记录 waived 无跟进人')
      c.ok((d.extra?.resolutions ?? []).every((r) => r.note && r.code && r.title && r.note === r.note.trim()), '审计处置说明去除首尾空白且快照完整')
    }
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_records WHERE project_id = ?', [fx.pid]), 1, '数据库恰有一条归档记录')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_resolutions WHERE archive_id = ?', [rec.id]), 3, '数据库恰有三条处置记录')
    expectError(c, await api(owner, 'PATCH', `/items/${fx.a.id}`, { title: '归档后改名' }), 409, 'project_archived', '归档后事项仍只读')
    expectError(c, await api(member, 'POST', `/items/${fx.a.id}/deliverables`, { name: '归档后新增交付物', version: 'v2', status: 'submitted' }), 409, 'project_archived', '归档后不能新增交付物')
    c.eq((await q('SELECT status FROM projects WHERE id = ?', [fx.pid]))[0]?.status, 'archived', '数据库项目状态 archived')
  })

  // ───────────────────────── AC-04：复档追加记录、历史不可变、零阻断项归档 ─────────────────────────
  await runCheck(G, 'AC-04', '归档记录只增不改：解除归档恢复协作并保留上一记录；再次归档追加新记录且旧记录不变；零阻断项可直接归档或仅记录整体说明', async (c) => {
    if (!fx.pid || !fx.pid2 || !fx.firstRecord) { c.fail('AC-03 归档记录未就绪'); return }
    const rec1 = fx.firstRecord
    const rest = await patchProject(fx.pid, { status: 'active' })
    if (!expectStatus(c, rest, 200, '解除归档恢复协作')) return
    c.eq(rest.json?.status, 'active', '解除归档响应 active')
    let chk = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, chk, 200, '复档前读取预检')) return
    c.ok(chk.json?.archived === false && chk.json?.canArchive === true && chk.json?.blockerCount === 3, '解除归档后可再次归档且阻断项仍在')
    c.eq(chk.json?.latestRecord?.id, rec1.id, '复档前预检仍返回上一归档记录')
    const auBeforeSecond = await auditList(fx.pid)
    if (!expectStatus(c, auBeforeSecond.res, 200, '第二次归档前读取审计')) return
    c.ok(auBeforeSecond.items.some((e) => e.action === 'update' && String(parseDetail(e.detail).message).includes('解除项目归档')), '解除归档已记入审计')

    const secondPlan = fx.blockers.map((b) => ({
      kind: b.kind, id: b.id, disposition: 'waived',
      note: `  复档复核：${b.kind === 'deliverable' ? '交付物' : '事项'}由团队按原计划收口，不再逐项跟进。  `,
    }))
    const secondNote = '  第二次归档：上一轮跟进项已由负责人复核关闭。  '
    const secondArc = await patchProject(fx.pid, { status: 'archived', closeout: { note: secondNote, resolutions: secondPlan } })
    if (!expectStatus(c, secondArc, 200, '第二次归档提交新处置')) return
    c.eq(secondArc.json?.status, 'archived', '第二次归档成功')
    chk = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, chk, 200, '第二次归档后读取最新记录')) return
    const rec2 = chk.json?.latestRecord
    if (!rec2) { c.fail('第二次归档 latestRecord 缺失'); return }
    c.ok(rec2.id !== rec1.id, '第二次归档生成新记录 id')
    c.eq(rec2.archivedBy?.id, u.owner.id, '第二次记录归档人')
    c.eq(rec2.note, secondNote.trim(), '第二次记录整体说明去除首尾空白')
    c.eq(rec2.blockerCount, 3, '第二次记录阻断项总数 3')
    c.eq(rec2.carryOverCount, 0, '第二次记录无后续跟进项')
    c.eq(rec2.waivedCount, 3, '第二次记录三项均为 waived')
    c.ok((rec2.resolutions ?? []).length === 3 && rec2.resolutions.every((r) => r.disposition === 'waived' && r.followUpOwner === null), '第二次记录各处置均为 waived 且无跟进人')
    c.ok((rec2.resolutions ?? []).every((r) => {
      const old = rec1.resolutions.find((x) => x.kind === r.kind && x.blockerId === r.blockerId)
      const p = secondPlan.find((x) => x.kind === r.kind && x.id === r.blockerId)
      return old && r.code === old.code && r.title === old.title && r.status === old.status && r.note === p?.note.trim()
    }), '第二次记录同样冻结原状态并保存新说明')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_records WHERE project_id = ?', [fx.pid]), 2, '数据库累计两条归档记录')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_resolutions WHERE project_id = ?', [fx.pid]), 6, '数据库保留两轮共六条处置明细')

    const oldRow = (await q('SELECT closeout_note, archived_by_name, archived_at FROM project_archive_records WHERE id = ?', [rec1.id]))[0]
    c.eq(oldRow?.closeout_note, rec1.note, '旧归档记录整体说明未被第二次归档改写')
    c.eq(oldRow?.archived_by_name, u.owner.name, '旧归档记录归档人保持')
    c.eq(oldRow?.archived_at, rec1.archivedAt, '旧归档记录归档时间保持')
    const oldRes = await q('SELECT blocker_kind, blocker_id, blocker_status, disposition, note, follow_up_owner_id FROM project_archive_resolutions WHERE archive_id = ?', [rec1.id])
    c.eq(oldRes.length, 3, '旧归档记录仍保留三条处置明细')
    const oldByKey = new Map(oldRes.map((r) => [`${r.blocker_kind}:${r.blocker_id}`, r]))
    c.ok(rec1.resolutions.every((r) => {
      const dbRow = oldByKey.get(`${r.kind}:${r.blockerId}`)
      return dbRow && dbRow.disposition === r.disposition && dbRow.note === r.note && dbRow.blocker_status === r.status && dbRow.follow_up_owner_id === (r.followUpOwner?.id ?? null)
    }), '旧归档记录逐项处置/说明/跟进人/状态快照全部保持不变')
    c.ok(rec1.resolutions.some((r) => r.disposition === 'carry_over' && r.note.includes('AI') && r.followUpOwner?.id === fx.agent.id), '首轮记录中 AI 后续跟进处置仍可读')
    c.ok(rec1.note === fx.firstNote && rec1.note !== rec2.note, '两次归档整体说明各自独立')

    const au = await auditList(fx.pid)
    if (expectStatus(c, au.res, 200, '第二次归档后读取审计')) {
      const arcs = au.items.filter((e) => e.action === 'archive' && e.targetType === 'project' && e.targetId === fx.pid)
      c.eq(arcs.length, 2, '审计保留两次归档事件')
      c.ok(arcs.some((e) => parseDetail(e.detail).extra?.archiveRecordId === rec1.id) && arcs.some((e) => parseDetail(e.detail).extra?.archiveRecordId === rec2.id), '两次归档审计分别关联各自记录 id')
      const secondEntry = arcs.find((e) => parseDetail(e.detail).extra?.archiveRecordId === rec2.id)
      const d2 = parseDetail(secondEntry?.detail)
      c.ok(d2.extra?.blockerCount === 3 && d2.extra?.waivedCount === 3 && d2.extra?.carryOverCount === 0 && d2.extra?.closeoutNote === secondNote.trim(), '第二次归档审计计数与说明正确')
    }

    // 零阻断项目：非法夹带处置项被拒；仅说明可选；不留说明也合法；复档再次产生新记录。
    const chk2 = await api(owner, 'GET', `/projects/${fx.pid2}/archive-check`)
    if (!expectStatus(c, chk2, 200, '零阻断项目读取预检')) return
    c.ok(chk2.json?.blockerCount === 0 && chk2.json?.unfinishedItemCount === 0 && chk2.json?.pendingDeliverableCount === 0, '零阻断：无未完成事项或待处理交付物')
    const badZero = await patchProject(fx.pid2, { status: 'archived', closeout: { resolutions: [{ kind: 'item', id: fx.a.id, disposition: 'waived', note: '不应存在的处置项' }] } })
    expectError(c, badZero, 400, 'validation_error', '零阻断项目夹带处置项被拒')
    c.ok(Boolean(issue(badZero, 'closeout.resolutions', '当前没有待结项的阻断项')), '零阻断夹带处置命中断言')
    c.eq((await q('SELECT status FROM projects WHERE id = ?', [fx.pid2]))[0]?.status, 'active', '被拒后零阻断项目仍 active')

    const noteZero = '  零阻断项归档：仅记录版本交接说明。  '
    const z1 = await patchProject(fx.pid2, { status: 'archived', closeout: { note: noteZero, resolutions: [] } })
    if (!expectStatus(c, z1, 200, '零阻断项目仅带说明归档')) return
    c.eq(z1.json?.status, 'archived', '零阻断项目归档成功')
    const zc1 = await api(owner, 'GET', `/projects/${fx.pid2}/archive-check`)
    if (!expectStatus(c, zc1, 200, '零阻断首次归档后读取记录')) return
    const zr1 = zc1.json?.latestRecord
    if (!zr1) { c.fail('零阻断归档未生成记录'); return }
    c.ok(zr1.id !== rec1.id && zr1.id !== rec2.id, '零阻断项目记录 id 独立')
    c.ok(zr1.blockerCount === 0 && zr1.carryOverCount === 0 && zr1.waivedCount === 0 && Array.isArray(zr1.resolutions) && zr1.resolutions.length === 0, '零阻断记录计数与明细为空')
    c.eq(zr1.note, noteZero.trim(), '零阻断归档保存可选整体说明（去首尾空白）')
    c.eq(zr1.archivedBy?.id, u.owner.id, '零阻断记录归档人')
    const zAu = await auditList(fx.pid2)
    if (expectStatus(c, zAu.res, 200, '零阻断首次归档读取审计')) {
      const ze = archiveAudit(zAu.items, fx.pid2)
      const zd = parseDetail(ze?.detail)
      c.ok(zd.message === '归档项目（无需结项处置）' && zd.extra?.blockerCount === 0 && zd.extra?.resolutions?.length === 0 && zd.extra?.closeoutNote === noteZero.trim(), '零阻断归档审计记录无需逐项处置及可选说明')
    }
    const zRestore = await patchProject(fx.pid2, { status: 'active' })
    if (!expectStatus(c, zRestore, 200, '零阻断项目解除归档')) return
    const z2 = await patchProject(fx.pid2, { status: 'archived' })
    if (!expectStatus(c, z2, 200, '零阻断项目无任何说明再次归档')) return
    const zc2 = await api(owner, 'GET', `/projects/${fx.pid2}/archive-check`)
    if (!expectStatus(c, zc2, 200, '零阻断再次归档后读取记录')) return
    const zr2 = zc2.json?.latestRecord
    c.ok(Boolean(zr2) && zr2.id !== zr1.id, '零阻断复档追加新记录')
    c.ok(zr2?.blockerCount === 0 && zr2?.note === null && Array.isArray(zr2?.resolutions) && zr2.resolutions.length === 0, '无可选说明时记录 note=null 且计数为 0')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_records WHERE project_id = ?', [fx.pid2]), 2, '零阻断项目两轮归档各保留一条记录')
    c.eq(await count('SELECT COUNT(*) AS n FROM project_archive_resolutions WHERE project_id = ?', [fx.pid2]), 0, '零阻断项目不产生处置明细')
    const zAu2 = await auditList(fx.pid2)
    if (expectStatus(c, zAu2.res, 200, '零阻断再次归档读取审计')) {
      c.eq(zAu2.items.filter((e) => e.action === 'archive' && e.targetId === fx.pid2).length, 2, '零阻断两次归档均有审计')
      c.ok(zAu2.items.some((e) => parseDetail(e.detail).extra?.archiveRecordId === zr2?.id), '第二次零阻断归档审计关联新记录')
    }
    expectError(c, await api(owner, 'PATCH', `/items/${fx.done.id}`, { status: 'todo' }), 409, 'project_archived', '零阻断项目归档后仍只读')
  })
}
