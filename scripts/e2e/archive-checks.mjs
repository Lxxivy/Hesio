// FR-12 项目归档：项目级写屏障的端到端回归。
// 验证负责人归档/解除归档、成员与审计，并逐一检查项目/成员/事项/验收/交付物/依赖/
// 讨论/变更/贡献/资料/画布/AI/委派在归档期间被拒绝且数据不变；账户级钱包仍可使用。
import { api, archiveWithCloseout, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = 'FR-12 归档只读'

export async function runArchiveChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = {
    key: `AR${rnd}A`, pid: '', stageId: '', ready: false, u: {}, item: {}, agentId: '',
    delegationId: '', discId: '', changeId: '', ctId: '', docId: '', linkId: '', canvasId: '',
    notif: { owner: 0, member: 0 }, auditAfterArchive: 0, walletBefore: 0, archiveCount: 0,
  }
  const owner = makeSession('archOwner')
  const member = makeSession('archMember')
  const viewer = makeSession('archViewer')
  const outsider = makeSession('archOutsider')

  const register = async (session, key, name, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_ar_${token}_${key}`, name, password: 'Archive@12345', email: `ar_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }
  const getNotices = (session) => api(session, 'GET', `/notifications?projectId=${fx.pid}&limit=100`)
  const getAudit = () => api(owner, 'GET', `/audit?project=${fx.pid}&pageSize=100`)
  const itemBody = (title, extra = {}) => ({
    projectId: fx.pid, stageId: fx.stageId, title, type: 'task', ownerId: fx.u.owner?.id,
    acceptance: [{ text: '归档回归验收条件', done: false }], ...extra,
  })
  const blocked = async (c, label, session, method, path, body) =>
    expectError(c, await api(session, method, path, body), 409, 'project_archived', label)

  // ───────────────────────── AR-01：夹具、归档与重复归档保护 ─────────────────────────
  await runCheck(G, 'AR-01', '归档前真实夹具与 owner 归档：状态落库、列表可见、信息完整；非 owner 不可归档/解除；不能夹带修改或重复归档', async (c) => {
    fx.u.owner = await register(owner, 'owner', `归档负责人-${suffix}`, c)
    fx.u.member = await register(member, 'member', `归档成员-${suffix}`, c)
    fx.u.viewer = await register(viewer, 'viewer', `归档只读-${suffix}`, c)
    fx.u.outsider = await register(outsider, 'outsider', `归档外部-${suffix}`, c)
    if (!fx.u.owner || !fx.u.member || !fx.u.viewer || !fx.u.outsider) return

    const pr = await api(owner, 'POST', '/projects', { name: `归档冻结回归 ${suffix}`, goal: '验证归档后的项目级只读屏障与恢复', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建归档回归项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [uid, role] of [[fx.u.member.id, 'member'], [fx.u.viewer.id, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: uid, role }), 201, `加入 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取项目阶段')) return
    fx.stageId = st.json?.items?.[0]?.id ?? ''
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    // 两个事项：A 有验收与交付物，B 阻塞并依赖 A。
    const a = await api(owner, 'POST', '/items', itemBody(`归档事项 A-${suffix}`, { dueDate: '2027-02-10' }))
    if (!expectStatus(c, a, 201, '创建事项 A')) return
    fx.item.A = a.json
    const b = await api(owner, 'POST', '/items', itemBody(`归档事项 B-${suffix}`, { ownerId: fx.u.member.id }))
    if (!expectStatus(c, b, 201, '创建事项 B')) return
    fx.item.B = b.json
    fx.acceptanceId = fx.item.A?.acceptance?.[0]?.id ?? ''
    if (!c.ok(Boolean(fx.acceptanceId), '事项 A 返回验收条件 id')) return

    const blk = await api(owner, 'POST', `/items/${fx.item.B.id}/block`, { reason: '归档前等待供应商确认', waitingOn: '供应商' })
    if (!expectStatus(c, blk, 200, '归档前阻塞事项 B')) return
    c.eq(blk.json?.blocked, true, '事项 B 已阻塞')
    if (!expectStatus(c, await api(owner, 'POST', `/items/${fx.item.A.id}/deliverables`, { name: '归档前交付物', version: 'v1' }), 201, '归档前追加交付物')) return
    if (!expectStatus(c, await api(owner, 'POST', `/items/${fx.item.B.id}/dependencies`, { dependsOnItemId: fx.item.A.id }), 201, '归档前建立依赖 B→A')) return

    const ag = await api(owner, 'POST', `/projects/${fx.pid}/agents`, {
      name: `归档助手-${suffix}`, roleTitle: '归档回归助手', responsibilities: '承接归档冻结回归委派', capabilities: ['整理'], tools: ['summarize_discussion'], accessScope: 'project',
    })
    if (!expectStatus(c, ag, 201, '归档前创建 AI 协作成员')) return
    fx.agentId = ag.json?.id ?? ''
    if (!c.ok(Boolean(fx.agentId), 'AI 成员 id 就绪')) return
    const dlg = await api(owner, 'POST', `/items/${fx.item.A.id}/delegate`, { agentId: fx.agentId, note: '归档前发出的待接受委派' })
    if (!expectStatus(c, dlg, 201, '归档前创建待接受委派')) return
    fx.delegationId = dlg.json?.id ?? ''
    c.ok(Boolean(fx.delegationId), '委派 id 就绪')

    const disc = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: `归档回归讨论 ${suffix}`, topic: '归档' })
    if (!expectStatus(c, disc, 201, '归档前创建讨论')) return
    fx.discId = disc.json?.id ?? ''
    const ch = await api(member, 'POST', '/changes', { projectId: fx.pid, title: `归档前待审批变更 ${suffix}`, reason: '回归归档期间审批冻结', items: [{ itemId: fx.item.B.id, dueDate: '2027-03-01' }], reviewers: [fx.u.owner.id] })
    if (!expectStatus(c, ch, 201, '归档前发起待审批变更')) return
    fx.changeId = ch.json?.id ?? ''
    c.eq(ch.json?.status, 'pending', '变更初始 pending')
    const ct = await api(member, 'POST', '/contributions', {
      projectId: fx.pid, title: `归档前贡献 ${suffix}`, summary: '完成归档回归准备并保留证据', kinds: ['delivery'], itemIds: [fx.item.A.id], evidence: [{ label: '回归记录', ref: 'commit:arch-1' }],
    })
    if (!expectStatus(c, ct, 201, '归档前提交待确认贡献')) return
    fx.ctId = ct.json?.id ?? ''
    c.eq(ct.json?.status, 'pending', '贡献记录初始 pending')

    const doc = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: `归档前资料 ${suffix}`, summary: '归档前摘要' })
    if (!expectStatus(c, doc, 201, '归档前创建资料')) return
    fx.docId = doc.json?.id ?? ''
    const link = await api(owner, 'POST', `/resources/${fx.docId}/links`, { targetType: 'item', targetId: fx.item.B.id, context: '资料引用关系' })
    if (!expectStatus(c, link, 201, '归档前关联资料与事项')) return
    fx.linkId = link.json?.id ?? ''
    const node = await api(owner, 'POST', `/projects/${fx.pid}/canvas/nodes`, { kind: 'note', title: `归档前卡片 ${suffix}`, body: '保留原内容', color: 'blue', x: 120, y: 120 })
    if (!expectStatus(c, node, 201, '归档前创建画布卡片')) return
    fx.canvasId = node.json?.id ?? ''
    if (!c.ok(Boolean(fx.discId && fx.changeId && fx.ctId && fx.docId && fx.linkId && fx.canvasId), '各域夹具 id 就绪')) return

    const wallet = await api(owner, 'GET', '/ai/wallet')
    if (expectStatus(c, wallet, 200, '归档前读取 AI 钱包')) fx.walletBefore = Number(wallet.json?.credits ?? 0)
    c.eq(fx.walletBefore, 20, '归档前新用户官方额度 20')

    // 非 owner 不能归档项目；归档请求必须保持当前 owner 和成员。
    expectError(c, await api(member, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 403, 'forbidden', 'member 不能归档项目')
    expectError(c, await api(viewer, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 403, 'forbidden', 'viewer 不能归档项目')
    expectError(c, await api(outsider, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 403, 'forbidden', '非成员不能归档项目')
    expectError(c, await api(makeSession('archAnon'), 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 401, 'unauthorized', '匿名不能归档项目')

    // 归档前需对未完成事项/待处理交付物逐项作出结项处置；本次写屏障回归统一标记为不再推进。
    const arc = await archiveWithCloseout(owner, fx.pid)
    if (!expectStatus(c, arc, 200, 'owner 归档项目')) return
    c.eq(arc.json?.status, 'archived', '归档响应 status=archived')
    fx.ready = true

    const pg = await api(owner, 'GET', `/projects/${fx.pid}`)
    if (expectStatus(c, pg, 200, '归档后读取项目详情')) c.eq(pg.json?.status, 'archived', '项目详情保留 archived')
    const pl = await api(owner, 'GET', '/projects')
    if (expectStatus(c, pl, 200, '归档后读取项目列表')) {
      const row = (pl.json?.items ?? []).find((p) => p.id === fx.pid)
      c.ok(Boolean(row), '负责人项目列表仍包含已归档项目')
      c.eq(row?.status, 'archived', '列表项目状态 archived')
    }
    const ml = await api(member, 'GET', '/projects')
    if (expectStatus(c, ml, 200, '成员仍可列出已归档项目')) c.ok((ml.json?.items ?? []).some((p) => p.id === fx.pid && p.status === 'archived'), '成员项目列表保留归档项目供查阅')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 409, 'project_archived', '重复归档不改变状态')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'archived', name: '借归档改名' }), 409, 'project_archived', '归档请求不能夹带改名')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { name: '归档后改名' }), 409, 'project_archived', '归档后直接改名被拒')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'active', name: '夹带改名解档' }), 409, 'project_archived', '解除归档不能夹带其他修改')
    const still = await api(owner, 'GET', `/projects/${fx.pid}`)
    if (expectStatus(c, still, 200, '被拒后项目仍可读')) c.eq(still.json?.status, 'archived', '被拒请求未改变归档状态')

    for (const [label, session] of [['owner', owner], ['member', member]]) {
      const n = await getNotices(session)
      if (expectStatus(c, n, 200, `${label} 归档后读取项目通知`)) fx.notif[label] = (n.json?.items ?? []).length
    }
    const au = await getAudit()
    if (expectStatus(c, au, 200, '归档后读取审计')) {
      const entries = au.json?.items ?? []
      fx.auditAfterArchive = entries.length
      const arcEntry = entries.find((e) => e.action === 'archive' && e.targetType === 'project' && e.targetId === fx.pid)
      c.ok(Boolean(arcEntry), '审计记录 archive 动作')
      c.eq(arcEntry?.actor?.id, fx.u.owner.id, '归档审计 actor=owner')
    }
    c.note('夹具覆盖事项、验收、交付物、依赖、阻塞、AI 成员/待接受委派、讨论、待审批变更、待确认贡献、资料引用与画布卡片；归档由 owner-only PATCH status=archived 完成并记录审计。')
  })

  // ───────────────────────── AR-02：项目与事项域归档写屏障 ─────────────────────────
  await runCheck(G, 'AR-02', '归档期间项目/成员/事项/验收/交付物/依赖/阻塞全部拒绝写入；owner/member/viewer 仍可读取，原状态与审计通知不变', async (c) => {
    if (!c.ok(fx.ready, '夹具与归档就绪')) return
    const { A, B } = fx.item
    const pid = fx.pid
    // 读取不冻结：三种项目角色均可查看关键项目上下文。
    for (const [label, session] of [['owner', owner], ['member', member], ['viewer', viewer]]) {
      if (!expectStatus(c, await api(session, 'GET', `/projects/${pid}`), 200, `${label} 读取归档项目`)) return
      const detail = await api(session, 'GET', `/items/${A.id}`)
      if (expectStatus(c, detail, 200, `${label} 读取归档事项`)) {
        c.eq(detail.json?.title, A.title, `${label} 仍看到事项 A 原标题`)
        c.eq(detail.json?.acceptance?.[0]?.done, false, `${label} 看到验收仍未完成`)
      }
    }
    expectError(c, await api(outsider, 'GET', `/projects/${pid}`), 403, 'forbidden', '非成员即使归档也不可读取')
    expectError(c, await api(outsider, 'GET', `/items/${A.id}`), 403, 'forbidden', '非成员不可读取归档事项')

    for (const endpoint of [
      ['/projects/' + pid + '/stages', '阶段读取'], ['/projects/' + pid + '/members', '成员读取'],
      ['/projects/' + pid + '/resources', '资料列表读取'], ['/resources/' + fx.docId, '资料详情读取'],
      ['/discussions/' + fx.discId, '讨论读取'], ['/changes/' + fx.changeId, '变更读取'],
      ['/contributions?project=' + pid, '贡献列表读取'], ['/projects/' + pid + '/canvas', '画布读取'],
      ['/projects/' + pid + '/agents', 'AI 成员读取'], ['/projects/' + pid + '/ai/settings', 'AI 设置读取'],
      ['/projects/' + pid + '/delegations', '委派读取'], ['/items/' + B.id + '/impact', '影响分析读取'],
    ]) {
      expectStatus(c, await api(member, 'GET', endpoint[0]), 200, `归档后 ${endpoint[1]}`)
    }

    // 项目成员：邀请、改角色、移除一律冻结。
    await blocked(c, '归档后邀请新成员', owner, 'POST', `/projects/${pid}/members`, { userId: fx.u.outsider.id, role: 'member' })
    await blocked(c, '归档后修改成员角色', owner, 'PATCH', `/projects/${pid}/members/${fx.u.member.id}`, { role: 'viewer' })
    await blocked(c, '归档后移除成员', owner, 'DELETE', `/projects/${pid}/members/${fx.u.member.id}`)
    const members = await api(owner, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, members, 200, '读取归档成员表')) {
      c.ok(!members.text.includes(fx.u.outsider.id), '被拒邀请未写入外部成员')
      c.ok(members.text.includes(fx.u.member.id), '被拒移除后成员仍在项目')
    }

    // 事项：建项、编辑、验收、交付物、依赖、阻塞/解除全部冻结。
    await blocked(c, '归档后 POST /items 建项', owner, 'POST', '/items', itemBody(`归档后新增事项-${suffix}`))
    await blocked(c, '归档后项目下建项', owner, 'POST', `/projects/${pid}/items`, itemBody(`归档后项目下新增-${suffix}`))
    await blocked(c, '归档后编辑事项标题', owner, 'PATCH', `/items/${A.id}`, { title: '归档后不应生效的标题' })
    await blocked(c, '归档后新增阻塞', owner, 'POST', `/items/${A.id}/block`, { reason: '归档后不应阻塞' })
    await blocked(c, '归档后解除已有阻塞', owner, 'DELETE', `/items/${B.id}/block`)
    await blocked(c, '归档后勾选验收', owner, 'PATCH', `/items/${A.id}/acceptance`, { acceptanceId: fx.acceptanceId, done: true })
    await blocked(c, '归档后追加交付物', owner, 'POST', `/items/${A.id}/deliverables`, { name: '归档后交付物', version: 'v2' })
    await blocked(c, '归档后新增依赖（body）', owner, 'POST', `/items/${B.id}/dependencies`, { dependsOnItemId: A.id })
    await blocked(c, '归档后移除依赖（body）', owner, 'DELETE', `/items/${B.id}/dependencies`, { dependsOnItemId: A.id })
    await blocked(c, '归档后移除依赖（path）', owner, 'DELETE', `/items/${B.id}/dependencies/${A.id}`)

    const da = await api(owner, 'GET', `/items/${A.id}`)
    if (expectStatus(c, da, 200, '被拒后读取事项 A')) {
      c.eq(da.json?.title, A.title, '事项 A 标题未变')
      c.eq(da.json?.acceptance?.[0]?.done, false, '事项 A 验收仍未完成')
      c.eq(da.json?.deliverables?.length, 1, '事项 A 交付物仍只有归档前 1 项')
      c.ok(!da.text.includes('归档后交付物'), '交付物未被追加')
    }
    const db = await api(owner, 'GET', `/items/${B.id}`)
    if (expectStatus(c, db, 200, '被拒后读取事项 B')) {
      c.eq(db.json?.blocked, true, '事项 B 仍保持归档前阻塞')
      c.eq(db.json?.blockReason, '归档前等待供应商确认', '事项 B 阻塞原因未变')
      c.eq(db.json?.waitingOn, '供应商', '事项 B 等待对象未变')
      c.eq(db.json?.dependsOn?.length, 1, '事项 B 依赖仍为 1 条')
      c.eq(db.json?.downstream?.length, 0, '事项 A 未多出下游')
    }
    const list = await api(member, 'GET', `/items?project=${pid}&pageSize=100`)
    if (expectStatus(c, list, 200, '读取归档事项列表')) c.ok(!list.text.includes('归档后新增事项'), '归档后建项未落库')
    c.note('归档期间项目成员与事项写入均返回 409 project_archived；正常读取仍返回 200。')
  })

  // ───────────────────────── AR-03：协作域与账户级能力 ─────────────────────────
  await runCheck(G, 'AR-03', '归档期间变更/贡献/讨论/资料引用/画布/AI/委派全部冻结，既有数据不变；账户级钱包订阅仍可用；无新增通知或审计', async (c) => {
    if (!c.ok(fx.ready, '夹具与归档就绪')) return
    const pid = fx.pid
    // AI 成员与委派。
    await blocked(c, '归档后新增 AI 成员', owner, 'POST', `/projects/${pid}/agents`, { name: `归档后不应新增助手-${suffix}` })
    await blocked(c, '归档后编辑 AI 成员', owner, 'PATCH', `/projects/${pid}/agents/${fx.agentId}`, { name: '归档后不应改名' })
    await blocked(c, '归档后移除 AI 成员', owner, 'DELETE', `/projects/${pid}/agents/${fx.agentId}`)
    await blocked(c, '归档后发起委派', owner, 'POST', `/items/${fx.item.A.id}/delegate`, { agentId: fx.agentId, note: '归档后不应委派' })
    await blocked(c, '归档后接受待处理委派', owner, 'POST', `/agent-delegations/${fx.delegationId}/accept`)
    await blocked(c, '归档后完成待处理委派', owner, 'POST', `/agent-delegations/${fx.delegationId}/complete`, { note: '归档后不应完成' })
    await blocked(c, '归档后退回待处理委派', owner, 'POST', `/agent-delegations/${fx.delegationId}/return`, { reason: '归档后不应退回' })
    const dl = await api(owner, 'GET', `/projects/${pid}/delegations`)
    if (expectStatus(c, dl, 200, '读取归档委派')) c.ok(dl.text.includes(fx.delegationId) && dl.text.includes('pending'), '待接受委派仍保留 pending 状态')

    // 变更申请。
    await blocked(c, '归档后发起变更', owner, 'POST', '/changes', { projectId: pid, title: '归档后变更', reason: '不应创建', items: [{ itemId: fx.item.A.id, dueDate: '2027-04-01' }], reviewers: [fx.u.owner.id] })
    await blocked(c, '归档后批准变更', owner, 'POST', `/changes/${fx.changeId}/approve`, { note: '归档后不应批准' })
    await blocked(c, '归档后退回修订变更', owner, 'POST', `/changes/${fx.changeId}/revise`, { reason: '归档后不应修订' })
    await blocked(c, '归档后否决变更', owner, 'POST', `/changes/${fx.changeId}/reject`, { note: '归档后不应否决' })
    const ch = await api(owner, 'GET', `/changes/${fx.changeId}`)
    if (expectStatus(c, ch, 200, '读取待审批变更')) c.eq(ch.json?.status, 'pending', '变更保持 pending')
    const chs = await api(owner, 'GET', `/changes?project=${pid}`)
    if (expectStatus(c, chs, 200, '读取变更列表')) c.ok(!chs.text.includes('归档后变更'), '归档后新变更未创建')

    // 贡献证据。
    const ctPayload = { projectId: pid, title: `归档后提交贡献-${suffix}`, summary: '归档后不应写入的贡献内容', kinds: ['delivery'], evidence: [{ label: '归档后证据', ref: 'commit:arch-after' }] }
    await blocked(c, '归档后提交贡献', owner, 'POST', '/contributions', ctPayload)
    await blocked(c, '归档后生成贡献', owner, 'POST', '/contributions/generate', { projectId: pid })
    await blocked(c, '归档后确认贡献', owner, 'POST', `/contributions/${fx.ctId}/confirm`, { note: '归档后不应确认' })
    await blocked(c, '归档后提出贡献异议', owner, 'POST', `/contributions/${fx.ctId}/dispute`, { note: '归档后不应异议' })
    await blocked(c, '归档后补充贡献证据', owner, 'POST', `/contributions/${fx.ctId}/supplement`, { note: '归档后不应补充', evidence: [{ label: '补充', ref: 'x' }] })
    await blocked(c, '归档后更正贡献', owner, 'POST', `/contributions/${fx.ctId}/correct`, { note: '归档后不应更正', summary: '归档后不应更新的摘要' })
    await blocked(c, '归档后处理贡献异议', owner, 'POST', `/contributions/${fx.ctId}/resolve`, { outcome: 'confirmed', note: '归档后不应处理' })
    const cts = await api(owner, 'GET', `/contributions?project=${pid}`)
    if (expectStatus(c, cts, 200, '读取贡献列表')) {
      c.ok(!cts.text.includes('归档后提交贡献') && !cts.text.includes('归档后不应更新的摘要'), '归档后贡献未新增或更正')
      c.ok(cts.text.includes(fx.ctId), '原待确认贡献记录仍存在')
    }

    // 讨论。
    await blocked(c, '归档后创建讨论', owner, 'POST', '/discussions', { projectId: pid, title: '归档后讨论' })
    await blocked(c, '归档后发表讨论消息', owner, 'POST', `/discussions/${fx.discId}/messages`, { body: '归档后不应发送的消息' })
    await blocked(c, '归档后转换讨论为事项', owner, 'POST', `/discussions/${fx.discId}/convert`, { title: '归档后转换事项' })
    const disc = await api(owner, 'GET', `/discussions/${fx.discId}`)
    if (expectStatus(c, disc, 200, '读取归档讨论')) c.ok(!disc.text.includes('归档后不应发送的消息'), '归档后消息未写入讨论')

    // 资料与引用。
    await blocked(c, '归档后新增资料', owner, 'POST', `/projects/${pid}/resources`, { kind: 'doc', title: '归档后资料' })
    await blocked(c, '归档后修改资料', owner, 'PATCH', `/resources/${fx.docId}`, { summary: '归档后不应更新的摘要' })
    await blocked(c, '归档后删除资料', owner, 'DELETE', `/resources/${fx.docId}`)
    await blocked(c, '归档后新增资料引用', owner, 'POST', `/resources/${fx.docId}/links`, { targetType: 'item', targetId: fx.item.A.id, context: '归档后引用' })
    await blocked(c, '归档后解除资料引用', owner, 'DELETE', `/resource-links/${fx.linkId}`)
    const res = await api(owner, 'GET', `/resources/${fx.docId}`)
    if (expectStatus(c, res, 200, '读取归档资料')) {
      c.eq(res.json?.title, `归档前资料 ${suffix}`, '资料标题未变')
      c.ok(!res.text.includes('归档后不应更新的摘要'), '资料摘要未被改写')
    } else if (!res.status) return

    // 自由画布。
    await blocked(c, '归档后新增画布卡片', owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '归档后卡片' })
    await blocked(c, '归档后拖动保存画布', owner, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [{ id: fx.canvasId, x: 10, y: 20 }] })
    await blocked(c, '归档后编辑画布卡片', owner, 'PATCH', `/projects/${pid}/canvas/nodes/${fx.canvasId}`, { title: '归档后不应改名' })
    await blocked(c, '归档后删除画布卡片', owner, 'DELETE', `/projects/${pid}/canvas/nodes/${fx.canvasId}`)
    const cv = await api(owner, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, cv, 200, '读取归档画布')) {
      c.ok(cv.text.includes(`归档前卡片 ${suffix}`) && !cv.text.includes('归档后不应改名') && !cv.text.includes('归档后卡片'), '画布卡片内容保持不变')
    }

    // AI 项目设置与生成（均仅 owner 且须可写）。
    await blocked(c, '归档后保存 AI 设置', owner, 'PUT', `/projects/${pid}/ai/settings`, { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'archived-should-not-save', apiKey: 'sk-e2e-archive-123456', autoEnabled: false, intervalMinutes: 30 })
    await blocked(c, '归档后测试 AI 连接', owner, 'POST', `/projects/${pid}/ai/test`, {})
    await blocked(c, '归档后发起 AI 提取', owner, 'POST', `/projects/${pid}/ai/extractions`, { discussionId: fx.discId })
    const aiSet = await api(owner, 'GET', `/projects/${pid}/ai/settings`)
    if (expectStatus(c, aiSet, 200, '读取归档 AI 设置')) c.ok(!aiSet.text.includes('archived-should-not-save'), '归档后被拒的 AI 设置未保存')

    // 钱包是账户级演示订阅，不属于项目写操作：归档项目期间仍可开通。
    const sub = await api(owner, 'POST', '/ai/wallet/subscribe', { plan: 'pro' })
    if (expectStatus(c, sub, 200, '归档期间仍可开通账户级专业版')) {
      c.eq(sub.json?.plan, 'pro', '钱包 plan=pro')
      c.eq(sub.json?.credits, fx.walletBefore + 300, '钱包额度保留并增加 300')
    }
    const walletAfter = await api(owner, 'GET', '/ai/wallet')
    if (expectStatus(c, walletAfter, 200, '归档期间读取 AI 钱包')) c.eq(walletAfter.json?.credits, fx.walletBefore + 300, '专业版额度已入账')

    // 被拒绝的写请求不应产生通知或审计副作用。
    for (const [label, session] of [['owner', owner], ['member', member]]) {
      const n = await getNotices(session)
      if (expectStatus(c, n, 200, `${label} 读取尝试写入后的通知`)) c.eq((n.json?.items ?? []).length, fx.notif[label], `${label} 通知数未因归档写尝试增加`)
    }
    const au = await getAudit()
    if (expectStatus(c, au, 200, '读取尝试写入后的审计')) {
      c.eq((au.json?.items ?? []).length, fx.auditAfterArchive, '归档期间写尝试未追加审计')
      c.eq((au.json?.items ?? []).filter((e) => e.action === 'archive').length, 1, '归档审计仅 1 条')
    }
    c.note('项目域操作（含 owner）一律 409 project_archived 且不产生通知/审计；账户级钱包订阅不受项目归档影响。')
  })

  // ───────────────────────── AR-04：解除归档权限、审计与恢复写操作 ─────────────────────────
  await runCheck(G, 'AR-04', '仅 owner 可用 {"status":"active"} 解除归档并记审计；解除后项目/成员/事项/验收/阻塞/变更/贡献/讨论/资料/画布/AI/委派新操作恢复', async (c) => {
    if (!c.ok(fx.ready, '夹具与归档就绪')) return
    const pid = fx.pid
    const active = { status: 'active' }
    expectError(c, await api(member, 'PATCH', `/projects/${pid}`, active), 403, 'forbidden', 'member 不能解除归档')
    expectError(c, await api(viewer, 'PATCH', `/projects/${pid}`, active), 403, 'forbidden', 'viewer 不能解除归档')
    expectError(c, await api(outsider, 'PATCH', `/projects/${pid}`, active), 403, 'forbidden', '非成员不能解除归档')
    expectError(c, await api(makeSession('archAnon'), 'PATCH', `/projects/${pid}`, active), 401, 'unauthorized', '匿名不能解除归档')

    const un = await api(owner, 'PATCH', `/projects/${pid}`, active)
    if (!expectStatus(c, un, 200, 'owner 解除归档')) return
    c.eq(un.json?.status, 'active', '解除归档响应 status=active')

    const au = await getAudit()
    if (expectStatus(c, au, 200, '解除归档后读取审计')) {
      const entries = au.json?.items ?? []
      c.eq(entries.length, fx.auditAfterArchive + 1, '解除归档追加 1 条审计')
      c.ok(entries.some((e) => e.action === 'update' && String(e.detail ?? '').includes('解除项目归档')), '审计记录解除归档说明')
    }
    expectStatus(c, await api(member, 'GET', `/projects/${pid}`), 200, '解除后成员可读取恢复活跃的项目')

    // 项目与成员恢复写入。
    const prName = `恢复编辑 ${suffix}`
    const up = await api(owner, 'PATCH', `/projects/${pid}`, { name: prName })
    if (expectStatus(c, up, 200, '解除归档后更新项目名称')) c.eq(up.json?.name, prName, '项目名称更新成功')
    expectStatus(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.u.outsider.id, role: 'viewer' }), 201, '解除归档后邀请新成员恢复')
    expectStatus(c, await api(owner, 'PATCH', `/projects/${pid}/members/${fx.u.viewer.id}`, { role: 'member' }), 200, '解除归档后调整成员角色恢复')

    // 事项域恢复写入。
    const itemC = await api(owner, 'POST', '/items', itemBody(`解档后新增事项-${suffix}`))
    if (!expectStatus(c, itemC, 201, '解除归档后新建事项恢复')) return
    fx.item.C = itemC.json
    const pa = await api(owner, 'PATCH', `/items/${fx.item.A.id}`, { title: `解档后更新事项 A-${suffix}` })
    if (expectStatus(c, pa, 200, '解除归档后编辑事项恢复')) c.eq(pa.json?.title, `解档后更新事项 A-${suffix}`, '事项 A 标题已更新')
    const ub = await api(member, 'DELETE', `/items/${fx.item.B.id}/block`)
    if (expectStatus(c, ub, 200, '解除归档后解除阻塞恢复')) c.eq(ub.json?.blocked, false, '事项 B 已解除阻塞')
    const acc = await api(owner, 'PATCH', `/items/${fx.item.A.id}/acceptance`, { acceptanceId: fx.acceptanceId, done: true })
    if (expectStatus(c, acc, 200, '解除归档后更新验收恢复')) c.eq(acc.json?.acceptance?.[0]?.done, true, '验收条件已勾选')
    const dv = await api(owner, 'POST', `/items/${fx.item.A.id}/deliverables`, { name: '解档后交付物', version: 'v2' })
    if (expectStatus(c, dv, 201, '解除归档后追加交付物恢复')) c.ok(dv.text.includes('解档后交付物'), '新交付物已返回')
    const dep = await api(owner, 'POST', `/items/${fx.item.C.id}/dependencies`, { dependsOnItemId: fx.item.B.id })
    expectStatus(c, dep, 201, '解除归档后新增依赖恢复')

    // 协作域恢复写入。
    const msg = await api(member, 'POST', `/discussions/${fx.discId}/messages`, { body: '解除归档后恢复讨论消息' })
    expectStatus(c, msg, 201, '解除归档后讨论发言恢复')
    const ch = await api(owner, 'POST', `/changes/${fx.changeId}/approve`, { note: '解除归档后恢复审批' })
    if (expectStatus(c, ch, 200, '解除归档后审批待决变更恢复')) c.eq(ch.json?.status, 'approved', '原待决变更已批准')
    const ct = await api(owner, 'POST', `/contributions/${fx.ctId}/confirm`, { note: '解除归档后恢复确认' })
    if (expectStatus(c, ct, 200, '解除归档后确认贡献恢复')) c.eq(ct.json?.status, 'confirmed', '原待确认贡献已确认')
    const resNew = await api(owner, 'POST', `/projects/${pid}/resources`, { kind: 'doc', title: `解档后新资料 ${suffix}`, summary: '恢复写入' })
    expectStatus(c, resNew, 201, '解除归档后新增资料恢复')
    const resPatch = await api(owner, 'PATCH', `/resources/${fx.docId}`, { summary: '解除归档后更新的摘要' })
    if (expectStatus(c, resPatch, 200, '解除归档后修改资料恢复')) c.eq(resPatch.json?.summary, '解除归档后更新的摘要', '资料摘要已更新')
    const cv = await api(owner, 'PATCH', `/projects/${pid}/canvas/nodes/${fx.canvasId}`, { title: `解档后卡片更新 ${suffix}` })
    if (expectStatus(c, cv, 200, '解除归档后编辑画布卡片恢复')) c.ok(cv.text.includes(`解档后卡片更新 ${suffix}`), '画布卡片标题已更新')
    const settings = await api(owner, 'PUT', `/projects/${pid}/ai/settings`, { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'archive-recovered', apiKey: 'sk-e2e-archive-123456', autoEnabled: false, intervalMinutes: 30 })
    if (expectStatus(c, settings, 200, '解除归档后保存 AI 设置恢复')) {
      c.eq(settings.json?.model, 'archive-recovered', 'AI 模型设置已保存')
      c.ok(!settings.text.includes('sk-e2e-archive-123456'), 'AI 设置不回显明文 Key')
    }
    const agNew = await api(owner, 'POST', `/projects/${pid}/agents`, { name: `解档后新助手-${suffix}`, roleTitle: '回归助手', responsibilities: '解除归档后创建', capabilities: ['整理'], tools: ['summarize_discussion'], accessScope: 'readonly' })
    expectStatus(c, agNew, 201, '解除归档后新增 AI 成员恢复')
    c.note('解除归档仅允许 owner 的裸 status=active，其他成员 403；恢复后各域既有记录可继续流转、新写入成功，并追加解除审计。')
  })
}
