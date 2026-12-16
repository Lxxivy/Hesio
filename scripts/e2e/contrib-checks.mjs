// FR-10 贡献证据生命周期契约检查（CT-01～CT-05）：真实 HTTP + MySQL 断言。
// 覆盖：人工提交贡献证据（权限/校验/通知）、确认与幂等、异议→负责人处理（确认/退回）、
// 补充与更正（权限/字段级变化/版本与历史/退回待确认）、按项目客观事实生成（幂等跳过已引用事实）、
// 通知、审计留痕与旧种子行向后兼容。
import { api, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck, sessions } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

function decode(raw) {
  if (raw == null) return null
  if (typeof raw === 'object') return raw
  try { return JSON.parse(raw) } catch { return null }
}

const DTO_KEYS = ['id', 'projectId', 'member', 'items', 'types', 'evidence', 'status', 'note', 'createdAt', 'updatedAt',
  'title', 'summary', 'source', 'revision', 'submittedBy', 'submittedAt', 'kinds', 'history']

export async function runContribChecks() {
  const G = 'FR-10 贡献证据'
  const suffix = Date.now().toString(36).slice(-6).toLowerCase()
  const token = `ct${suffix}`
  const db = ctx.opts.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db }).map((row) => ({ ...row }))
  const fx = {
    ready: false, pid: '', projectName: `贡献证据 E2E ${suffix}`, key: `CT${suffix.toUpperCase()}`,
    ownerId: '', aId: '', bId: '', viewerId: '', outsiderId: '', agentId: '', stageId: '', item1: null, item2: null, item3: null,
    ct1: null, ct2: null, gen1: null, gen2: null, disc1: null, disc2: null, changeId: '',
  }
  const owner = makeSession('ct-owner')
  const memberA = makeSession('ct-a')
  const memberB = makeSession('ct-b')
  const viewer = makeSession('ct-viewer')
  const outsider = makeSession('ct-outsider')
  const uname = (k) => `e2e_${token}_${k}`

  const register = async (c, session, key, name) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: uname(key), name, password: 'e2ePass123', email: `${key}-${suffix}@ct.example.test`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return ''
    return res.json?.user?.id ?? ''
  }
  // 仅统计贡献流程相关通知（标题统一以「贡献」开头），排除事项/讨论等其他模块通知。
  const notifRows = (uid) => q('SELECT kind, title, detail, link_to, `read` FROM notifications WHERE user_id = ? ORDER BY created_at ASC, id ASC', [uid])
    .filter((n) => String(n.title ?? '').startsWith('贡献'))
  const notifOf = (uid, title) => notifRows(uid).find((n) => n.title === title)
  const listOf = async (session, qs = '') => {
    const res = await api(session, 'GET', `/contributions?project=${fx.pid}${qs}`)
    return res
  }

  await runCheck(G, 'CT-01', '人工提交贡献证据：权限与参数校验、默认规范类型、初始版本/历史、待确认通知与列表筛选', async (c) => {
    fx.ownerId = await register(c, owner, 'o', `贡献负责人-${suffix}`)
    fx.aId = await register(c, memberA, 'a', `交付成员甲-${suffix}`)
    fx.bId = await register(c, memberB, 'b', `协助成员乙-${suffix}`)
    fx.viewerId = await register(c, viewer, 'v', `只读观察者-${suffix}`)
    fx.outsiderId = await register(c, outsider, 'x', `项目外成员-${suffix}`)
    if (!c.ok([fx.ownerId, fx.aId, fx.bId, fx.viewerId, fx.outsiderId].every((id) => typeof id === 'string' && id.length > 0), '五个注册账号均返回 user.id')) return

    const created = await api(owner, 'POST', '/projects', { name: fx.projectName, goal: '验证 FR-10 贡献证据全生命周期', key: fx.key })
    if (!expectStatus(c, created, 201, 'POST /projects')) return
    fx.pid = created.json?.id
    if (!c.ok(typeof fx.pid === 'string' && fx.pid.length > 0, '项目 id 就绪')) return
    for (const [uid, role] of [[fx.aId, 'member'], [fx.bId, 'member'], [fx.viewerId, 'viewer']]) {
      const added = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: uid, role })
      if (!expectStatus(c, added, 201, `加入成员 ${role}`)) return
    }
    const agent = await api(owner, 'POST', `/projects/${fx.pid}/agents`, {
      name: `贡献助手-${suffix}`, roleTitle: '证据整理助手', responsibilities: '整理项目事实，不代替成员确认',
      capabilities: ['整理贡献证据'], tools: ['summarize_discussion'], accessScope: 'readonly',
    })
    if (!expectStatus(c, agent, 201, '创建 AI 协作成员夹具')) return
    fx.agentId = agent.json?.id ?? ''
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, stages, 200, 'GET stages')) return
    fx.stageId = stages.json?.items?.[0]?.id ?? ''
    if (!c.ok(typeof fx.stageId === 'string' && fx.stageId.length > 0, '阶段 id 就绪')) return

    const mkItem = (title, extra) => api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title, type: 'task', acceptance: [{ text: '验收一', done: false }], ...extra,
    })
    const i1 = await mkItem(`交付联调事项-${suffix}`, { ownerId: fx.aId, status: 'done' })
    fx.item1 = expectStatus(c, i1, 201, '创建已完成交付事项') ? i1.json : null
    // 复核事项交由查看者名下（无生成资格），避免负责人同时产生「交付」事实，确保初始仅甲具备四类客观事实。
    const i2 = await mkItem(`复核验收事项-${suffix}`, { ownerId: fx.viewerId, reviewerId: fx.aId, status: 'done' })
    fx.item2 = expectStatus(c, i2, 201, '创建已完成复核事项') ? i2.json : null
    const i3 = await mkItem(`待排期事项-${suffix}`, { ownerId: fx.ownerId, status: 'todo' })
    fx.item3 = expectStatus(c, i3, 201, '创建待排期事项') ? i3.json : null
    if (!c.ok(Boolean(fx.item1?.id && fx.item2?.id && fx.item3?.id), '三个事项夹具就绪')) return
    fx.ready = true

    const valid = { projectId: fx.pid, title: '接口联调交付', summary: '完成接口联调与回归', kinds: ['delivery', 'review'], itemIds: [fx.item1.id], evidence: [{ label: '联调记录', ref: '  commit:ct-001  ' }, { label: '无链接截图' }] }

    // 权限：非成员/只读角色不能提交。
    expectError(c, await api(outsider, 'POST', '/contributions', valid), 403, 'forbidden', '项目外成员提交贡献证据')
    expectError(c, await api(viewer, 'POST', '/contributions', valid), 403, 'forbidden', 'viewer 提交贡献证据')
    // 参数校验：字段级 issues。
    const empty = await api(memberA, 'POST', '/contributions', { projectId: fx.pid })
    if (expectError(c, empty, 400, 'validation_error', '缺标题与类型')) {
    const issues = Array.isArray(empty.json?.error?.details) ? empty.json.error.details : []
      c.ok(issues.some((i) => i.path === 'title') && issues.some((i) => i.path === 'kinds'), 'issues 同时定位 title 与 kinds')
    }
    const badKind = await api(memberA, 'POST', '/contributions', { ...valid, kinds: ['delivery', 'bogus'] })
    if (expectError(c, badKind, 400, 'validation_error', '不支持的贡献类型')) {
    const issues = Array.isArray(badKind.json?.error?.details) ? badKind.json.error.details : []
      c.ok(issues.some((i) => i.path === 'kinds' && String(i.message).includes('不支持的贡献类型：bogus')), 'issue 指明不支持的贡献类型：bogus')
    }
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, title: '短' }), 400, 'validation_error', '标题过短')
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, kinds: [] }), 400, 'validation_error', '空类型数组')
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, itemIds: ['missing-item'] }), 400, 'validation_error', '关联不存在事项')
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, evidence: [{ label: '   ', ref: 'x' }] }), 400, 'validation_error', '空白佐证名称')
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, evidence: 'not-array' }), 400, 'validation_error', '佐证不是数组')
    expectError(c, await api(owner, 'POST', '/contributions', { ...valid, memberId: fx.agentId }), 400, 'validation_error', 'AI 账号不能作为贡献主体')
    expectError(c, await api(owner, 'POST', '/contributions', { ...valid, memberId: fx.outsiderId }), 400, 'validation_error', '非项目成员不能作为贡献主体')
    expectError(c, await api(owner, 'POST', '/contributions', { ...valid, memberId: fx.viewerId }), 400, 'validation_error', '只读成员不能作为贡献主体')
    expectError(c, await api(memberA, 'POST', '/contributions', { ...valid, memberId: fx.bId }), 403, 'forbidden', '普通成员不能替他人提交')

    // 成员甲为本人提交。
    const r1 = await api(memberA, 'POST', '/contributions', valid)
    if (!expectStatus(c, r1, 201, '成员甲提交贡献证据')) return
    const d1 = r1.json
    fx.ct1 = d1
    expectKeys(c, d1, DTO_KEYS, '新贡献 DTO 字段')
    c.ok(typeof d1.id === 'string' && d1.id.length > 0, '新贡献返回 id')
    c.eq(d1.projectId, fx.pid, 'ct1.projectId')
    c.eq(d1.member?.id, fx.aId, 'ct1.member 为提交人甲')
    c.eq(d1.title, '接口联调交付', 'ct1.title')
    c.eq(d1.summary, '完成接口联调与回归', 'ct1.summary')
    c.eq(d1.source, 'manual', 'ct1.source=manual')
    c.eq(d1.revision, 1, 'ct1.revision=1')
    c.eq(d1.submittedBy?.id, fx.aId, 'ct1.submittedBy 为甲')
    c.ok(typeof d1.submittedAt === 'string' && d1.submittedAt.length > 0, 'ct1.submittedAt 为时间字符串')
    c.eq(d1.status, 'pending', 'ct1 初始 pending')
    c.eq(d1.note ?? null, null, 'ct1 初始 note 为空')
    c.eq((d1.kinds ?? []).join(','), 'delivery,review', 'ct1.kinds 规范键按类型顺序')
    c.eq((d1.types ?? []).join(','), '交付,复核', 'ct1.types 同步规范标签')
    c.eq(d1.items?.length, 1, 'ct1.items 1 条')
    c.eq(d1.items?.[0]?.itemId, fx.item1.id, 'ct1.items[0].itemId')
    c.eq(d1.items?.[0]?.title, fx.item1.title, 'ct1.items[0].title')
    c.eq(d1.evidence?.length, 2, 'ct1.evidence 2 条')
    c.eq(d1.evidence?.[0]?.label, '联调记录', 'ct1.evidence[0].label')
    c.eq(d1.evidence?.[0]?.ref, 'commit:ct-001', 'ct1.evidence[0].ref 去空白')
    c.ok(!('ref' in (d1.evidence?.[1] ?? {})) || !d1.evidence[1].ref, '空白 ref 被省略')
    c.eq(d1.history?.length, 1, 'ct1.history 初始 1 条')
    c.eq(d1.history?.[0]?.type, 'submit', 'ct1.history[0].type=submit')
    c.eq(d1.history?.[0]?.actor?.id, fx.aId, 'ct1.history[0].actor 甲')
    c.ok(/^cev/.test(String(d1.history?.[0]?.id ?? '')), '历史事件 id 形如 cev…')
    c.eq(d1.history?.[0]?.note ?? null, null, '人工提交的 submit 事件无 note')

    // 负责人为成员乙提交。
    const r2 = await api(owner, 'POST', '/contributions', { projectId: fx.pid, memberId: fx.bId, title: '评审协助记录', summary: '参与方案评审并整理纪要', kinds: ['assistance'], evidence: [{ label: '评审纪要', ref: 'doc:rev-1' }] })
    if (!expectStatus(c, r2, 201, '负责人为成员乙提交贡献证据')) return
    const d2 = r2.json
    fx.ct2 = d2
    c.eq(d2.member?.id, fx.bId, 'ct2.member 为乙')
    c.eq(d2.submittedBy?.id, fx.ownerId, 'ct2.submittedBy 为负责人')
    c.eq(d2.history?.[0]?.actor?.id, fx.ownerId, 'ct2.history[0].actor 负责人')
    c.eq(d2.source, 'manual', 'ct2.source=manual')
    c.eq(d2.status, 'pending', 'ct2 初始 pending')
    c.eq((d2.kinds ?? []).join(','), 'assistance', 'ct2.kinds')
    c.eq(d2.revision, 1, 'ct2.revision=1')

    // 通知：甲提交后负责人收到待确认；乙被负责人代提后收到待确认；甲本人无自发通知。
    const toOwner = notifOf(fx.ownerId, '贡献待确认：接口联调交付')
    c.ok(Boolean(toOwner), '负责人收到「贡献待确认：接口联调交付」')
    c.eq(toOwner?.kind, 'system', '待确认通知 kind=system')
    c.eq(toOwner?.detail, `${'交付成员甲-' + suffix} 提交了贡献证据「接口联调交付」`, '待确认通知 detail')
    c.eq(toOwner?.link_to, `/contribution?project=${fx.pid}`, '待确认通知 link_to')
    c.ok(!notifRows(fx.aId).some((n) => n.title === '贡献待确认：接口联调交付'), '提交人甲不收到自己的待确认通知')
    const toB = notifOf(fx.bId, '贡献待确认：评审协助记录')
    c.ok(Boolean(toB), '成员乙收到负责人代提的「贡献待确认：评审协助记录」')
    c.eq(toB?.detail, `${'贡献负责人-' + suffix} 为你提交了贡献证据「评审协助记录」，请确认、补充或更正。`, '代提通知 detail')
    c.ok(!notifOf(fx.ownerId, '贡献待确认：评审协助记录'), '负责人代提不通知自己')

    // 读取与筛选：viewer 可读，outsider 不可读；status/member 过滤生效。
    const viewerList = await listOf(viewer)
    if (expectStatus(c, viewerList, 200, 'viewer 读取贡献列表')) {
      c.eq(viewerList.json?.items?.length, 2, '新项目贡献列表 2 行')
      const row = viewerList.json?.items?.find((x) => x.id === d1.id)
      expectKeys(c, row, DTO_KEYS, '列表项 DTO 字段')
      c.eq(row?.title, d1.title, '列表项 title 与创建一致')
    }
    expectError(c, await api(outsider, 'GET', `/contributions?project=${fx.pid}`), 403, 'forbidden', '非项目成员读取列表')
    const pendingList = await listOf(memberA, '&status=pending')
    if (expectStatus(c, pendingList, 200, 'status=pending 列表')) c.eq(pendingList.json?.items?.length, 2, 'pending 列表 2 行')
    const byMember = await listOf(memberA, `&member=${fx.aId}`)
    if (expectStatus(c, byMember, 200, 'member=甲 列表')) {
      c.eq(byMember.json?.items?.length, 1, 'member 过滤 1 行')
      c.eq(byMember.json?.items?.[0]?.id, d1.id, 'member 过滤命中 ct1')
    }
    c.note('权益：非成员 403、viewer 提交 403、成员仅本人或负责人代提；校验覆盖 title/kinds/itemIds/evidence/memberId；创建返回 manual/v1/history[submit] 与规范 kinds。')
  })

  await runCheck(G, 'CT-02', '确认与异议：member 仅本人可确认/异议、负责人确认幂等、异议期间禁止确认、负责人处理（确认/退回补充）与版本历史', async (c) => {
    if (!c.ok(fx.ready, '夹具就绪')) return
    const ct1 = fx.ct1.id
    const ct2 = fx.ct2.id
    // 权限与校验。
    expectError(c, await api(memberB, 'POST', `/contributions/${ct1}/confirm`, {}), 403, 'forbidden', '成员乙确认甲的记录')
    expectError(c, await api(viewer, 'POST', `/contributions/${ct1}/confirm`, {}), 403, 'forbidden', 'viewer 确认贡献')
    expectError(c, await api(outsider, 'POST', `/contributions/${ct1}/confirm`, {}), 403, 'forbidden', '项目外成员确认贡献')
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/dispute`, {}), 400, 'validation_error', '异议缺理由')
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/dispute`, { note: '   ' }), 400, 'validation_error', '异议理由全空白')
    expectError(c, await api(owner, 'POST', `/contributions/${ct2}/resolve`, { outcome: 'confirmed', note: '不应成功' }), 409, 'conflict', '非 disputed 记录不可处理异议')
    expectError(c, await api(memberB, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'confirmed', note: '越权' }), 403, 'forbidden', '普通成员处理异议')
    expectError(c, await api(viewer, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'confirmed', note: '越权' }), 403, 'forbidden', 'viewer 处理异议')
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'confirmed' }), 400, 'validation_error', '处理异议缺说明')
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'maybe', note: '非法结果' }), 400, 'validation_error', '处理结果非 confirmed/pending')

    // 负责人确认 ct1。
    const confirm1 = await api(owner, 'POST', `/contributions/${ct1}/confirm`, { note: '核对无误：交付记录完整' })
    if (!expectStatus(c, confirm1, 200, '负责人确认 ct1')) return
    c.eq(confirm1.json?.status, 'confirmed', '确认后 status=confirmed')
    c.eq(confirm1.json?.note, '核对无误：交付记录完整', '确认备注保留')
    c.eq(confirm1.json?.revision, 2, '确认后 revision=2')
    c.eq((confirm1.json?.history ?? []).map((e) => e.type).join(','), 'submit,confirm', '确认后历史 submit,confirm')
    c.eq(confirm1.json?.history?.[1]?.actor?.id, fx.ownerId, 'confirm 事件 actor 为负责人')
    c.eq(confirm1.json?.history?.[1]?.note, '核对无误：交付记录完整', 'confirm 事件 note')
    // 相同状态/备注幂等：不增版本、不追历史、不写审计。
    const same = await api(owner, 'POST', `/contributions/${ct1}/confirm`, { note: '核对无误：交付记录完整' })
    if (expectStatus(c, same, 200, '重复相同确认')) {
      c.eq(same.json?.revision, 2, '幂等确认 revision 仍 2')
      c.eq(same.json?.history?.length, 2, '幂等确认 history 仍 2 条')
    }
    c.eq(Number(q("SELECT COUNT(*) AS n FROM audit_log WHERE target_type = 'contribution' AND target_id = ? AND action = 'accept'", [ct1])[0]?.n), 1, '幂等确认不重复写 accept 审计')

    // 负责人提出异议。
    const dispute1 = await api(owner, 'POST', `/contributions/${ct1}/dispute`, { note: '证据与交付范围不符' })
    if (!expectStatus(c, dispute1, 200, '负责人对 ct1 提出异议')) return
    fx.ct1 = dispute1.json
    c.eq(dispute1.json?.status, 'disputed', '异议后 status=disputed')
    c.eq(dispute1.json?.note, '证据与交付范围不符', '异议 note')
    c.eq(dispute1.json?.revision, 3, '异议后 revision=3')
    c.eq(dispute1.json?.history?.at(-1)?.type, 'dispute', '异议追加 dispute 事件')
    c.eq(dispute1.json?.history?.at(-1)?.actor?.id, fx.ownerId, 'dispute 事件 actor 为负责人')
    // 异议待处理期间，任何人都不能直接确认（包括负责人）。
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/confirm`, { note: '试图绕过异议' }), 409, 'conflict', 'disputed 记录不能直接确认')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/confirm`, {}), 409, 'conflict', '成员本人也不能绕过未处理异议')
    const afterBlocked = await listOf(owner)
    c.eq(afterBlocked.status, 200, '读取列表确认未产生副作用')
    c.eq(afterBlocked.json?.items?.find((x) => x.id === ct1)?.revision, 3, '被拒绝的确认不改变 revision')
    // 有异议期间也不能用「补充」把状态强制翻回 pending 来绕开负责人处理（包括负责人自己）。
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/supplement`, { note: '试图绕过异议', evidence: [{ label: '补充截图' }] }), 409, 'conflict', 'disputed 记录成员不能直接补充')
    expectError(c, await api(owner, 'POST', `/contributions/${ct1}/supplement`, { note: '试图绕过异议' }), 409, 'conflict', 'disputed 记录负责人也应走处理异议')
    const afterBlockedSupplement = await listOf(owner)
    c.eq(afterBlockedSupplement.json?.items?.find((x) => x.id === ct1)?.status, 'disputed', '被拒绝的补充不改变 disputed 状态')
    c.eq(afterBlockedSupplement.json?.items?.find((x) => x.id === ct1)?.revision, 3, '被拒绝的补充不改变 revision')

    // 负责人处理异议 → 确认贡献。
    const resolve1 = await api(owner, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'confirmed', note: '异议已核实，确认贡献' })
    if (!expectStatus(c, resolve1, 200, '负责人处理异议（确认贡献）')) return
    c.eq(resolve1.json?.status, 'confirmed', 'resolve confirmed 后 status=confirmed')
    c.eq(resolve1.json?.note, '异议已核实，确认贡献', 'resolve confirmed 后 note=处理说明')
    c.eq(resolve1.json?.revision, 4, 'resolve confirmed 后 revision=4')
    c.eq(resolve1.json?.history?.at(-1)?.type, 'resolve', '追加 resolve 事件')
    c.eq(resolve1.json?.history?.at(-1)?.outcome, 'confirmed', 'resolve 事件 outcome=confirmed')
    c.eq(resolve1.json?.history?.at(-1)?.note, '异议已核实，确认贡献', 'resolve 事件 note')

    // 再次异议 → 退回补充（pending）。
    const dispute2 = await api(owner, 'POST', `/contributions/${ct1}/dispute`, { note: '请补充压测佐证' })
    if (!expectStatus(c, dispute2, 200, '第二次异议')) return
    c.eq(dispute2.json?.revision, 5, '第二次异议 revision=5')
    c.eq(dispute2.json?.status, 'disputed', '第二次异议 status=disputed')
    const resolve2 = await api(owner, 'POST', `/contributions/${ct1}/resolve`, { outcome: 'pending', note: '请补充压测佐证并更新说明' })
    if (!expectStatus(c, resolve2, 200, '负责人处理异议（退回补充）')) return
    fx.ct1 = resolve2.json
    c.eq(resolve2.json?.status, 'pending', 'resolve pending 后 status=pending')
    c.eq(resolve2.json?.note ?? null, null, 'resolve pending 清空 note')
    c.eq(resolve2.json?.revision, 6, 'resolve pending 后 revision=6')
    c.eq(resolve2.json?.history?.at(-1)?.type, 'resolve', '退回追加 resolve 事件')
    c.eq(resolve2.json?.history?.at(-1)?.outcome, 'pending', 'resolve 事件 outcome=pending')
    c.eq(resolve2.json?.history?.map((e) => e.type).join(','), 'submit,confirm,dispute,resolve,dispute,resolve', 'ct1 历史类型序列')

    // 负责人确认成员乙的 ct2（先不更正，留到 CT-03 验证“已确认→更正退回待确认”）。
    const confirm2 = await api(owner, 'POST', `/contributions/${ct2}/confirm`, { note: '认可协助' })
    if (expectStatus(c, confirm2, 200, '负责人确认 ct2')) {
      c.eq(confirm2.json?.status, 'confirmed', 'ct2 确认 confirmed')
      c.eq(confirm2.json?.revision, 2, 'ct2 确认 revision=2')
      c.eq(confirm2.json?.history?.at(-1)?.type, 'confirm', 'ct2 历史 submit,confirm')
    }
    // 通知：甲每次被负责人提出异议都会收到通知（两次异议），并收到两次处理结果。
    // 两次异议通知标题相同，created_at 可能落在同一毫秒；用 detail 精确定位第一次通知，避免按标题取最早一条时随机抖动。
    const nDispute = notifRows(fx.aId).find((n) => n.title === `贡献异议：${'交付成员甲-' + suffix}` && n.detail === `${'贡献负责人-' + suffix} 对「${fx.projectName}」的贡献记录提出异议：证据与交付范围不符`)
    c.ok(Boolean(nDispute), '成员甲收到贡献异议通知')
    c.eq(nDispute?.detail, `${'贡献负责人-' + suffix} 对「${fx.projectName}」的贡献记录提出异议：证据与交付范围不符`, '异议通知 detail')
    c.eq(nDispute?.link_to, `/contribution?project=${fx.pid}`, '异议通知 link_to')
    const nDispute2 = notifRows(fx.aId).find((n) => n.title === `贡献异议：${'交付成员甲-' + suffix}` && n.detail === `${'贡献负责人-' + suffix} 对「${fx.projectName}」的贡献记录提出异议：请补充压测佐证`)
    c.ok(Boolean(nDispute2), '成员甲收到第二次异议通知')
    c.eq(nDispute2?.link_to, `/contribution?project=${fx.pid}`, '第二次异议通知 link_to')
    const nConfirmed = notifOf(fx.aId, '贡献异议已处理：接口联调交付（确认贡献）')
    c.ok(Boolean(nConfirmed), '成员甲收到异议处理（确认贡献）通知')
    c.eq(nConfirmed?.detail, `${'贡献负责人-' + suffix} 处理了「${fx.projectName}」的贡献异议：异议已核实，确认贡献；结果：确认贡献`, '确认处理通知 detail')
    const nReturned = notifOf(fx.aId, '贡献异议已处理：接口联调交付（退回补充）')
    c.ok(Boolean(nReturned), '成员甲收到异议处理（退回补充）通知')
    c.eq(nReturned?.detail, `${'贡献负责人-' + suffix} 处理了「${fx.projectName}」的贡献异议：请补充压测佐证并更新说明；结果：退回补充`, '退回处理通知 detail')
    c.note('确认/异议/处理均写版本历史与审计；相同备注幂等；disputed 期间确认 409 无副作用；resolve 退回后 status=pending/note 清空。')
  })

  await runCheck(G, 'CT-03', '补充与更正：仅负责人或本人可编辑、字段级校验与变更明细、版本递增、已确认记录更正后退回待确认、编辑通知', async (c) => {
    if (!c.ok(fx.ready, '夹具就绪')) return
    const ct1 = fx.ct1.id
    const ct2 = fx.ct2.id
    const A = `交付成员甲-${suffix}`
    const B = `协助成员乙-${suffix}`
    const ownerName = `贡献负责人-${suffix}`

    // 编辑权限：viewer / 其他成员 / 项目外均拒绝。
    expectError(c, await api(viewer, 'POST', `/contributions/${ct1}/supplement`, { note: '越权', evidence: [{ label: 'x' }] }), 403, 'forbidden', 'viewer 补充证据')
    expectError(c, await api(memberB, 'POST', `/contributions/${ct1}/supplement`, { note: '越权', evidence: [{ label: 'x' }] }), 403, 'forbidden', '成员乙补充甲的记录')
    expectError(c, await api(outsider, 'POST', `/contributions/${ct1}/correct`, { note: '越权', title: '篡改标题' }), 403, 'forbidden', '项目外成员更正记录')
    expectError(c, await api(viewer, 'POST', `/contributions/${ct1}/correct`, { note: '越权', title: '篡改标题' }), 403, 'forbidden', 'viewer 更正记录')
    expectError(c, await api(memberB, 'POST', `/contributions/${ct2}/correct`, { note: '改标题', title: '短' }), 400, 'validation_error', '更正标题过短（先校验字段）')

    // 补充校验。
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/supplement`, {}), 400, 'validation_error', '补充缺说明')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/supplement`, { note: '   ' }), 400, 'validation_error', '补充说明全空白')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/supplement`, { note: '补充附件', evidence: [{ label: '' }] }), 400, 'validation_error', '补充佐证名称为空')
    const sup = await api(memberA, 'POST', `/contributions/${ct1}/supplement`, { note: '补充压测报告与发布记录', evidence: [{ label: '压测报告', ref: 'report:loadtest-9' }, { label: '发布窗口截图' }] })
    if (!expectStatus(c, sup, 200, '成员甲补充证据')) return
    fx.ct1 = sup.json
    c.eq(sup.json?.status, 'pending', '补充后 pending')
    c.eq(sup.json?.note ?? null, null, '补充后 note 为空')
    c.eq(sup.json?.revision, 7, '补充后 revision=7')
    c.eq(sup.json?.evidence?.length, 4, '补充后 evidence 追加到 4 条')
    c.eq(sup.json?.evidence?.[2]?.ref, 'report:loadtest-9', '补充的佐证保留 ref')
    c.ok(!('ref' in (sup.json?.evidence?.[3] ?? {})) || !sup.json.evidence[3].ref, '补充的无链接佐证不写 ref')
    const supEv = sup.json?.history?.at(-1)
    c.eq(supEv?.type, 'supplement', '补充追加 supplement 事件')
    c.eq(supEv?.note, '补充压测报告与发布记录', 'supplement 事件 note')
    c.eq(supEv?.addedEvidence?.length, 2, 'supplement 事件记录 addedEvidence 2 条')
    c.eq(supEv?.addedEvidence?.[0]?.ref, 'report:loadtest-9', 'addedEvidence[0].ref')
    c.ok(!('ref' in (supEv?.addedEvidence?.[1] ?? {})) || !supEv.addedEvidence[1].ref, 'addedEvidence 的无链接项不写 ref')
    const nSup = notifOf(fx.ownerId, '贡献已补充：接口联调交付')
    c.ok(Boolean(nSup), '负责人收到贡献已补充通知')
    c.eq(nSup?.detail, `${A} 补充了贡献证据：补充压测报告与发布记录`, '补充通知 detail')
    c.ok(!notifRows(fx.aId).some((n) => n.title === '贡献已补充：接口联调交付'), '成员自助补充不通知自己')

    // 更正校验。
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '没给字段' }), 400, 'validation_error', '更正未给任何字段')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '改写标题', title: '短' }), 400, 'validation_error', '更正标题过短')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '', title: '接口联调与压测交付' }), 400, 'validation_error', '更正缺原因')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '坏类型', kinds: ['bogus'] }), 400, 'validation_error', '更正贡献类型非法')
    expectError(c, await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '坏事项', itemIds: ['missing-item'] }), 400, 'validation_error', '更正关联不存在事项')

    // 无实际变化：不改版本、不追历史。
    const noop = await api(memberA, 'POST', `/contributions/${ct1}/correct`, { note: '字段一致', title: '接口联调交付', kinds: ['delivery', 'review'] })
    if (expectStatus(c, noop, 200, '更正内容无变化')) {
      c.eq(noop.json?.revision, 7, '无变化更正 revision 仍 7')
      c.eq(noop.json?.history?.length, 7, '无变化更正 history 仍 7 条')
      c.eq(noop.json?.title, '接口联调交付', '无变化更正不改标题')
    }
    c.ok(!notifOf(fx.ownerId, '贡献已更正：接口联调交付'), '无变化更正不发通知')

    // 成员甲更正自己的 ct1：标题、类型、佐证（evidence 为整体替换）。
    const corr1 = await api(memberA, 'POST', `/contributions/${ct1}/correct`, {
      note: '修正标题、类型与佐证', title: '接口联调与压测交付', kinds: ['delivery', 'decision'],
      evidence: [{ label: '发布记录', ref: 'release:v2' }, { label: '值班确认' }],
    })
    if (!expectStatus(c, corr1, 200, '成员甲更正 ct1')) return
    fx.ct1 = corr1.json
    c.eq(corr1.json?.title, '接口联调与压测交付', '更正后 title')
    c.eq(corr1.json?.summary, '完成接口联调与回归', '未提供的 summary 保持不变')
    c.eq((corr1.json?.kinds ?? []).join(','), 'delivery,decision', '更正后 kinds')
    c.eq((corr1.json?.types ?? []).join(','), '交付,决策', '更正后 types 同步')
    c.eq(corr1.json?.evidence?.length, 2, '更正 evidence 整体替换为 2 条')
    c.eq(corr1.json?.evidence?.[0]?.ref, 'release:v2', '更正 evidence[0].ref')
    c.ok(!('ref' in (corr1.json?.evidence?.[1] ?? {})) || !corr1.json.evidence[1].ref, '更正无链接佐证不写 ref')
    c.eq(corr1.json?.items?.length, 1, '未提供的 itemIds 保持不变')
    c.eq(corr1.json?.status, 'pending', 'pending 状态更正后仍 pending')
    c.eq(corr1.json?.revision, 8, '更正后 revision=8')
    const evCorr1 = corr1.json?.history?.at(-1)
    c.eq(evCorr1?.type, 'correct', '追加 correct 事件')
    c.eq(evCorr1?.note, '修正标题、类型与佐证', 'correct 事件 note')
    c.eq((evCorr1?.changes ?? []).map((x) => x.field).join(','), 'title,kinds,evidence', '更正 changes 仅包含实际变化字段')
    c.eq(evCorr1?.changes?.[0]?.from, '接口联调交付', 'title 变更 from')
    c.eq(evCorr1?.changes?.[0]?.to, '接口联调与压测交付', 'title 变更 to')
    c.eq(JSON.stringify(evCorr1?.changes?.[1]?.from), JSON.stringify(['交付', '复核']), 'kinds 变更 from 旧标签')
    c.eq(JSON.stringify(evCorr1?.changes?.[1]?.to), JSON.stringify(['交付', '决策']), 'kinds 变更 to 新标签')
    c.eq(evCorr1?.changes?.[2]?.label, '佐证', 'evidence 变更标签')
    c.eq(JSON.stringify(evCorr1?.changes?.[2]?.from), JSON.stringify([{ label: '联调记录', ref: 'commit:ct-001' }, { label: '无链接截图' }, { label: '压测报告', ref: 'report:loadtest-9' }, { label: '发布窗口截图' }]), 'evidence 变更 from 旧佐证全量')
    c.eq(JSON.stringify(evCorr1?.changes?.[2]?.to), JSON.stringify([{ label: '发布记录', ref: 'release:v2' }, { label: '值班确认' }]), 'evidence 变更 to 新佐证')
    const nOwnCorr = notifOf(fx.ownerId, '贡献已更正：接口联调与压测交付')
    c.ok(Boolean(nOwnCorr), '成员自更正后负责人收到贡献已更正通知')
    c.eq(nOwnCorr?.detail, `${A} 更正了贡献证据：修正标题、类型与佐证（标题、贡献类型、佐证）`, '自更正通知 detail')
    c.ok(!notifRows(fx.aId).some((n) => n.title === '贡献已更正：接口联调与压测交付'), '成员自更正不通知自己')

    // 负责人更正他人记录（summary）：不改变状态、通知成员。
    const corrOwner = await api(owner, 'POST', `/contributions/${ct1}/correct`, { note: '统一摘要口径', summary: '完成联调、压测与评审复核' })
    if (!expectStatus(c, corrOwner, 200, '负责人更正 ct1 摘要')) return
    fx.ct1 = corrOwner.json
    c.eq(corrOwner.json?.summary, '完成联调、压测与评审复核', '负责人更正后 summary')
    c.eq(corrOwner.json?.revision, 9, '负责人更正后 revision=9')
    c.eq(corrOwner.json?.status, 'pending', '负责人更正 pending 记录仍 pending')
    const evCorr2 = corrOwner.json?.history?.at(-1)
    c.eq((evCorr2?.changes ?? []).map((x) => x.field).join(','), 'summary', '仅 summary 变化')
    c.eq(evCorr2?.changes?.[0]?.from, '完成接口联调与回归', 'summary 变更 from')
    c.eq(evCorr2?.changes?.[0]?.to, '完成联调、压测与评审复核', 'summary 变更 to')
    c.eq(evCorr2?.actor?.id, fx.ownerId, 'correct 事件 actor 为负责人')
    const nOwnerCorr = notifOf(fx.aId, `贡献记录已更新：接口联调与压测交付`)
    c.ok(Boolean(nOwnerCorr), '负责人更正后成员甲收到贡献记录已更新通知')
    c.eq(nOwnerCorr?.detail, `${ownerName} 更正了贡献证据：统一摘要口径（说明）`, '负责人更正通知 detail')
    c.ok(!notifOf(fx.ownerId, '贡献记录已更新：接口联调与压测交付'), '负责人更正不向自己发更新通知')

    // 成员乙更正自己已被确认的 ct2：状态退回 pending、清空确认备注，记录 4 个字段变化。
    const corr2 = await api(memberB, 'POST', `/contributions/${ct2}/correct`, {
      note: '补充评审结论', title: '方案评审协助与记录', summary: '主持评审并整理结论', kinds: ['assistance', 'decision'],
      evidence: [{ label: '评审纪要', ref: 'doc:rev-2' }],
    })
    if (!expectStatus(c, corr2, 200, '成员乙更正已确认的 ct2')) return
    fx.ct2 = corr2.json
    c.eq(corr2.json?.status, 'pending', '已确认记录更正后退回 pending')
    c.eq(corr2.json?.note ?? null, null, '已确认记录更正后清空 note')
    c.eq(corr2.json?.revision, 3, 'ct2 更正后 revision=3')
    c.eq((corr2.json?.history ?? []).map((e) => e.type).join(','), 'submit,confirm,correct', 'ct2 历史 submit,confirm,correct')
    c.eq(corr2.json?.title, '方案评审协助与记录', 'ct2 更正后标题')
    c.eq(corr2.json?.summary, '主持评审并整理结论', 'ct2 更正后摘要')
    c.eq((corr2.json?.kinds ?? []).join(','), 'assistance,decision', 'ct2 更正后 kinds')
    c.eq(corr2.json?.evidence?.length, 1, 'ct2 evidence 被替换为 1 条')
    c.eq(corr2.json?.evidence?.[0]?.ref, 'doc:rev-2', 'ct2 evidence[0].ref')
    const evCorrB = corr2.json?.history?.at(-1)
    c.eq((evCorrB?.changes ?? []).map((x) => x.field).join(','), 'title,summary,kinds,evidence', 'ct2 更正字段顺序')
    c.eq(evCorrB?.changes?.[2]?.from?.join(','), '协助', 'ct2 kinds from')
    c.eq(evCorrB?.changes?.[2]?.to?.join(','), '协助,决策', 'ct2 kinds to')
    const nCorrB = notifOf(fx.ownerId, '贡献已更正：方案评审协助与记录')
    c.ok(Boolean(nCorrB), '成员乙自更正后负责人收到通知')
    c.eq(nCorrB?.detail, `${B} 更正了贡献证据：补充评审结论（标题、说明、贡献类型、佐证）`, '成员乙更正通知 detail')

    // 成员甲最终获确认，闭环。
    const finalConfirm = await api(owner, 'POST', `/contributions/${ct1}/confirm`, { note: '复核通过' })
    if (expectStatus(c, finalConfirm, 200, '负责人最终确认 ct1')) {
      fx.ct1 = finalConfirm.json
      c.eq(finalConfirm.json?.status, 'confirmed', 'ct1 最终 confirmed')
      c.eq(finalConfirm.json?.note, '复核通过', 'ct1 最终 note')
      c.eq(finalConfirm.json?.revision, 10, 'ct1 最终 revision=10')
      c.eq(finalConfirm.json?.history?.at(-1)?.type, 'confirm', 'ct1 最终历史追加 confirm')
    }
    const ct2Pending = await listOf(owner, '&status=pending')
    if (expectStatus(c, ct2Pending, 200, 'pending 列表')) c.ok((ct2Pending.json?.items ?? []).some((x) => x.id === ct2), '更正后的 ct2 回到 pending 列表')
    const confirmedList = await listOf(owner, '&status=confirmed')
    if (expectStatus(c, confirmedList, 200, 'confirmed 列表')) c.ok((confirmedList.json?.items ?? []).some((x) => x.id === ct1) && !(confirmedList.json?.items ?? []).some((x) => x.id === ct2), 'confirmed 列表仅 ct1、不含更正退回的 ct2')
    c.note('补充追加佐证并写 addedEvidence；更正 evidence 为整体替换并记录逐字段 from/to；已确认记录被更正后退回 pending 并清空备注；字段校验先于无变化判断。')
  })

  await runCheck(G, 'CT-04', '按项目客观事实生成贡献证据：交付/复核/已批准变更/讨论发言归属、幂等跳过已引用事实、成员自助增量生成', async (c) => {
    if (!c.ok(fx.ready, '夹具就绪')) return
    const A = `交付成员甲-${suffix}`
    const ownerName = `贡献负责人-${suffix}`
    // 客观事实 3：甲在讨论中发言。
    const disc = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: '交付评审讨论' })
    if (!expectStatus(c, disc, 201, '创建讨论 1')) return
    fx.disc1 = disc.json
    if (!expectStatus(c, await api(memberA, 'POST', `/discussions/${fx.disc1.id}/messages`, { body: '接口联调与压测进展同步，联调已完成。' }), 201, '甲在讨论 1 发言')) return
    // 客观事实 4：甲发起并获得批准的变更。
    const change = await api(memberA, 'POST', '/changes', { projectId: fx.pid, title: '调整验收排期', reason: '客户排期调整，需要顺延验收时间', items: [{ itemId: fx.item3.id, dueDate: '2027-01-15' }], reviewers: [fx.ownerId] })
    if (!expectStatus(c, change, 201, '成员甲发起变更')) return
    fx.changeId = change.json?.id ?? ''
    const approved = await api(owner, 'POST', `/changes/${fx.changeId}/approve`, { note: '同意顺延' })
    if (!expectStatus(c, approved, 200, '负责人审批变更')) return
    c.eq(approved.json?.status, 'approved', '变更已批准（决策事实成立）')

    // 权限：普通成员不能替他人生成。
    expectError(c, await api(memberB, 'POST', '/contributions/generate', { projectId: fx.pid, memberId: fx.aId }), 403, 'forbidden', '成员乙替甲生成')
    expectError(c, await api(viewer, 'POST', '/contributions/generate', { projectId: fx.pid }), 403, 'forbidden', 'viewer 生成贡献证据')
    expectError(c, await api(outsider, 'POST', '/contributions/generate', { projectId: fx.pid }), 403, 'forbidden', '项目外成员生成贡献证据')
    expectError(c, await api(owner, 'POST', '/contributions/generate', { memberId: fx.aId }), 400, 'validation_error', '生成缺 projectId')

    // 负责人为全体人类 owner/member 生成：仅甲有客观事实且尚未引用。
    const gen = await api(owner, 'POST', '/contributions/generate', { projectId: fx.pid })
    if (!expectStatus(c, gen, 200, '负责人按项目事实生成')) return
    expectKeys(c, gen.json, ['items', 'skipped'], '生成响应 {items, skipped}')
    c.eq(gen.json.items?.length, 1, '首次生成仅 1 条（甲）')
    c.ok(Array.isArray(gen.json.skipped) && gen.json.skipped.length === 2, 'skipped 2 人（负责人、乙无事实）')
    c.ok(gen.json.skipped.every((s) => s.reason === 'no_facts') && gen.json.skipped.some((s) => s.memberId === fx.ownerId) && gen.json.skipped.some((s) => s.memberId === fx.bId), 'skipped: 负责人与乙 reason=no_facts')
    const g1 = gen.json.items[0]
    fx.gen1 = g1
    expectKeys(c, g1, DTO_KEYS, '生成草稿 DTO 字段')
    c.eq(g1.member?.id, fx.aId, 'gen1.member=甲')
    c.eq(g1.title, '项目事实贡献汇总', 'gen1.title')
    c.eq(g1.summary, '根据已完成事项、验收记录、已批准变更与讨论发言自动生成，请成员确认、补充或更正。', 'gen1.summary')
    c.eq(g1.source, 'generated', 'gen1.source=generated')
    c.eq(g1.revision, 1, 'gen1.revision=1')
    c.eq(g1.submittedBy?.id, fx.ownerId, 'gen1.submittedBy=负责人')
    c.eq(g1.status, 'pending', 'gen1 初始 pending')
    c.eq((g1.kinds ?? []).join(','), 'delivery,assistance,decision,review', 'gen1.kinds 全部四类规范键按固定顺序')
    c.eq((g1.types ?? []).join(','), '交付,协助,决策,复核', 'gen1.types 同步')
    c.eq((g1.items ?? []).map((i) => i.itemId).join(','), [fx.item1.id, fx.item2.id].join(','), 'gen1.items 交付/复核事项去重')
    const refs = (g1.evidence ?? []).map((e) => e.ref)
    c.eq(refs.join('|'), [`item:${fx.item1.id}`, `review:${fx.item2.id}`, `change:${fx.changeId}`, `discussion:${fx.disc1.id}`].join('|'), 'gen1 佐证按 交付→复核→决策→协助 的稳定 ref')
    c.eq(g1.evidence?.[0]?.label, `完成事项 ${fx.item1.code}「${fx.item1.title}」`, '交付事实 label')
    c.eq(g1.evidence?.[1]?.label, `验收通过事项 ${fx.item2.code}「${fx.item2.title}」`, '复核事实 label')
    c.eq(g1.evidence?.[2]?.label, `发起并获批变更 ${approved.json.code}「调整验收排期」`, '决策事实 label')
    c.eq(g1.evidence?.[3]?.label, `参与讨论「交付评审讨论」并发言 1 次`, '协助事实 label')
    c.eq(g1.history?.length, 1, 'gen1.history 1 条')
    c.eq(g1.history?.[0]?.type, 'submit', 'gen1 历史 submit')
    c.eq(g1.history?.[0]?.actor?.id, fx.ownerId, 'gen1 submit actor 负责人')
    c.eq(g1.history?.[0]?.note, '由项目事实生成：交付 1 条、协助 1 条、决策 1 条、复核 1 条', 'gen1 submit 事件说明按规范类型计数')
    const nGen = notifOf(fx.aId, `贡献证据草稿已生成：${A}`)
    c.ok(Boolean(nGen), '成员甲收到贡献证据草稿已生成通知')
    c.eq(nGen?.detail, `${ownerName} 根据项目事实为你生成了 4 条贡献佐证，请确认、补充或更正。`, '草稿生成通知 detail')
    c.eq(nGen?.link_to, `/contribution?project=${fx.pid}`, '草稿生成通知 link_to')
    c.ok(!notifOf(fx.ownerId, '贡献待确认：项目事实贡献汇总'), '负责人自己生成不通知自己')

    // 再次生成：已引用事实全部跳过（duplicate），不产生新行。
    const again = await api(owner, 'POST', '/contributions/generate', { projectId: fx.pid })
    if (expectStatus(c, again, 200, '第二次全量生成')) {
      c.eq(again.json?.items?.length, 0, '第二次生成 items 为空')
      c.eq(again.json?.skipped?.find((s) => s.memberId === fx.aId)?.reason, 'duplicate', '甲重复事实 reason=duplicate')
      c.ok(again.json?.skipped?.every((s) => s.reason === 'duplicate' || s.reason === 'no_facts'), 'skip 原因仅 duplicate/no_facts')
    }
    const countAfterDup = await listOf(owner)
    c.eq(countAfterDup.status, 200, '读取列表确认幂等')
    c.eq(countAfterDup.json?.items?.length, 3, '重复生成后项目贡献仍 3 行')

    // 新增客观事实（新讨论发言）后，成员自助生成仅包含新事实。
    const disc2 = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: '压测复盘' })
    if (!expectStatus(c, disc2, 201, '创建讨论 2')) return
    fx.disc2 = disc2.json
    if (!expectStatus(c, await api(memberA, 'POST', `/discussions/${fx.disc2.id}/messages`, { body: '压测复盘结论已记录到讨论。' }), 201, '甲在讨论 2 发言')) return
    const selfGen = await api(memberA, 'POST', '/contributions/generate', { projectId: fx.pid })
    if (!expectStatus(c, selfGen, 200, '成员甲为自己生成增量贡献证据')) return
    c.eq(selfGen.json?.items?.length, 1, '成员自助生成 1 条')
    c.eq(selfGen.json?.skipped?.length ?? 0, 0, '成员自助生成无 skip')
    const g2 = selfGen.json.items[0]
    fx.gen2 = g2
    c.eq(g2.member?.id, fx.aId, 'gen2.member=甲')
    c.eq(g2.source, 'generated', 'gen2.source=generated')
    c.eq(g2.submittedBy?.id, fx.aId, 'gen2.submittedBy=甲本人')
    c.eq(g2.status, 'pending', 'gen2 初始 pending')
    c.eq(g2.revision, 1, 'gen2.revision=1')
    c.eq((g2.kinds ?? []).join(','), 'assistance', 'gen2.kinds 仅协助')
    c.eq((g2.types ?? []).join(','), '协助', 'gen2.types 仅协助')
    c.eq((g2.items ?? []).length, 0, '协助事实不关联事项')
    c.eq((g2.evidence ?? []).map((e) => e.ref).join('|'), `discussion:${fx.disc2.id}`, 'gen2 只引用新增讨论')
    c.eq(g2.evidence?.[0]?.label, '参与讨论「压测复盘」并发言 1 次', 'gen2 协助事实 label')
    c.eq(g2.history?.[0]?.type, 'submit', 'gen2 历史 submit')
    c.eq(g2.history?.[0]?.actor?.id, fx.aId, 'gen2 submit actor 甲')
    c.eq(g2.history?.[0]?.note, '由项目事实生成：协助 1 条', 'gen2 submit 事件说明')
    const nOwnerGen = notifOf(fx.ownerId, '贡献待确认：项目事实贡献汇总')
    c.ok(Boolean(nOwnerGen), '成员自助生成后负责人收到贡献待确认通知')
    c.ok(!notifRows(fx.aId).some((n) => n.title === '贡献待确认：项目事实贡献汇总'), '成员自助生成不通知自己')
    // 第三次全量生成：甲有事实但全部已引用 → duplicate；其他人 no_facts。
    const third = await api(owner, 'POST', '/contributions/generate', { projectId: fx.pid })
    if (expectStatus(c, third, 200, '第三次全量生成')) {
      c.eq(third.json?.items?.length, 0, '第三次生成 items 为空')
      c.eq(third.json?.skipped?.length, 3, '第三次 skipped 3 人')
      c.eq(third.json?.skipped?.find((s) => s.memberId === fx.aId)?.reason, 'duplicate', '甲新事实也已引用 → duplicate')
    }
    const all = await listOf(owner)
    if (expectStatus(c, all, 200, '最终贡献列表')) c.eq(all.json?.items?.length, 4, '项目最终 4 条贡献（人工 2 + 生成 2）')
    c.note('生成不调用模型，只依据完成事项 owner、已完成事项 reviewer、approved 变更 applicant、text 发言者；证据 ref 稳定，已有 ref 跳过；member 可自助生成仅含新事实的草稿。')
  })

  await runCheck(G, 'CT-05', '持久化与留痕：meta_json 版本/历史、审计动作与明细、通知矩阵、旧种子行向后兼容', async (c) => {
    if (!c.ok(fx.ready, '夹具就绪')) return
    const ct1 = fx.ct1.id
    const ct2 = fx.ct2.id
    const gen1 = fx.gen1.id
    const gen2 = fx.gen2.id
    const A = `交付成员甲-${suffix}`
    const B = `协助成员乙-${suffix}`
    const ownerName = `贡献负责人-${suffix}`

    // ---- MySQL: meta_json 版本、历史事件、状态 ----
    const rows = q('SELECT id, member_id, member_name, status, note, types_json, items_json, evidence_json, meta_json FROM contribution_rows WHERE project_id = ?', [fx.pid])
    c.eq(rows.length, 4, 'DB contribution_rows 4 行')
    const row1 = rows.find((r) => r.id === ct1)
    const row2 = rows.find((r) => r.id === ct2)
    const rowG1 = rows.find((r) => r.id === gen1)
    const rowG2 = rows.find((r) => r.id === gen2)
    const m1 = decode(row1?.meta_json)
    const m2 = decode(row2?.meta_json)
    const mG1 = decode(rowG1?.meta_json)
    const mG2 = decode(rowG2?.meta_json)
    c.ok(Boolean(m1 && m2 && mG1 && mG2), '四行 meta_json 均可解析')
    if (!m1 || !m2 || !mG1 || !mG2) return
    c.eq(row1?.status, 'confirmed', 'DB ct1.status=confirmed')
    c.eq(row1?.note, '复核通过', 'DB ct1.note=复核通过')
    c.eq(row2?.status, 'pending', 'DB ct2.status=pending')
    c.eq(row2?.note ?? null, null, 'DB ct2.note=NULL')
    c.eq(rowG1?.status, 'pending', 'DB gen1.status=pending')
    c.eq(rowG2?.status, 'pending', 'DB gen2.status=pending')
    c.eq(m1.version, 1, 'ct1.meta.version=1')
    c.eq(m1.source, 'manual', 'ct1.meta.source=manual')
    c.eq(m1.title, '接口联调与压测交付', 'ct1.meta.title 为最终更正标题')
    c.eq(m1.summary, '完成联调、压测与评审复核', 'ct1.meta.summary 为最终摘要')
    c.eq(m1.submittedBy?.id, fx.aId, 'ct1.meta.submittedBy 甲')
    c.eq(m1.revision, 10, 'ct1.meta.revision=10')
    c.eq((m1.history ?? []).map((e) => e.type).join(','), 'submit,confirm,dispute,resolve,dispute,resolve,supplement,correct,correct,confirm', 'ct1.meta.history 10 个事件顺序')
    c.eq(new Set((m1.history ?? []).map((e) => e.id)).size, 10, 'ct1 历史事件 id 互不相同')
    c.ok((m1.history ?? []).every((e) => /^cev/.test(String(e.id)) && e.at && e.actor?.id), 'ct1 每个事件含 id/at/actor')
    c.eq(m1.history?.[3]?.outcome, 'confirmed', 'ct1 第 4 个事件 resolve.confirmed')
    c.eq(m1.history?.[4]?.note, '请补充压测佐证', 'ct1 第 5 个事件 dispute.note')
    c.eq(m1.history?.[5]?.outcome, 'pending', 'ct1 第 6 个事件 resolve.pending')
    c.eq(m1.history?.[6]?.type, 'supplement', 'ct1 第 7 个事件 supplement')
    c.eq(m1.history?.[6]?.addedEvidence?.[0]?.ref, 'report:loadtest-9', 'ct1 supplement 保存 addedEvidence')
    c.eq((m1.history?.[7]?.changes ?? []).map((x) => x.field).join(','), 'title,kinds,evidence', 'ct1 第 8 个事件 correct 字段')
    c.eq((m1.history?.[8]?.changes ?? []).map((x) => x.field).join(','), 'summary', 'ct1 第 9 个事件 correct 字段')
    c.eq(m1.history?.[9]?.note, '复核通过', 'ct1 第 10 个事件 confirm.note')
    c.eq(m2.source, 'manual', 'ct2.meta.source=manual')
    c.eq(m2.title, '方案评审协助与记录', 'ct2.meta.title 更正后')
    c.eq(m2.summary, '主持评审并整理结论', 'ct2.meta.summary 更正后')
    c.eq(m2.submittedBy?.id, fx.ownerId, 'ct2.meta.submittedBy 保持负责人')
    c.eq(m2.revision, 3, 'ct2.meta.revision=3')
    c.eq((m2.history ?? []).map((e) => e.type).join(','), 'submit,confirm,correct', 'ct2.meta.history 顺序')
    c.eq((m2.history?.[2]?.changes ?? []).map((x) => x.field).join(','), 'title,summary,kinds,evidence', 'ct2 correct 事件字段')
    c.eq(JSON.stringify(decode(row2?.types_json)), JSON.stringify(['协助', '决策']), 'DB ct2 types_json 已按更正更新')
    c.eq(JSON.parse(String(row2?.evidence_json ?? '[]')).length, 1, 'DB ct2 evidence_json 仅保留更正后的 1 条')
    c.eq(mG1.source, 'generated', 'gen1.source=generated')
    c.eq(mG1.revision, 1, 'gen1.revision=1')
    c.eq(mG1.submittedBy?.id, fx.ownerId, 'gen1.submittedBy 负责人')
    c.eq(mG1.history?.[0]?.note, '由项目事实生成：交付 1 条、协助 1 条、决策 1 条、复核 1 条', 'gen1 历史说明')
    c.eq(mG2.source, 'generated', 'gen2.source=generated')
    c.eq(mG2.submittedBy?.id, fx.aId, 'gen2.submittedBy 甲')
    c.eq(mG2.history?.[0]?.note, '由项目事实生成：协助 1 条', 'gen2 历史说明')

    // ---- MySQL: 审计日志动作、主体与明细 ----
    const audit = q("SELECT actor_id, action, target_type, target_id, detail FROM audit_log WHERE project_id = ? AND target_type = 'contribution' ORDER BY id ASC", [fx.pid])
    // 贡献审计的 detail 由 AuditService 直接存为可读文本（其它模块可能存 JSON 字符串），两种形态都兼容。
    const parsedAudit = audit.map((r) => {
      const dec = decode(r.detail)
      const msg = typeof dec === 'string' ? dec : (dec?.message ?? (typeof r.detail === 'string' ? r.detail : null))
      return { ...r, msg }
    })
    c.eq(audit.length, 15, '贡献审计 15 条')
    c.eq(audit.filter((r) => r.action === 'create').length, 4, '审计 create 4 条')
    c.eq(audit.filter((r) => r.action === 'accept').length, 4, '审计 accept 4 条')
    c.eq(audit.filter((r) => r.action === 'reject').length, 2, '审计 reject 2 条')
    c.eq(audit.filter((r) => r.action === 'update').length, 5, '审计 update 5 条')
    c.ok(audit.every((r) => r.target_type === 'contribution' && r.actor_id), '贡献审计均有 target_type=contribution 与 actor')
    const expectAudit = (action, actorId, targetId, msg) => {
      const hit = parsedAudit.find((r) => r.action === action && r.actor_id === actorId && r.target_id === targetId && r.msg === msg)
      c.ok(Boolean(hit), `审计 ${action} ${actorId === fx.ownerId ? '负责人' : actorId === fx.aId ? '甲' : actorId === fx.bId ? '乙' : actorId}: ${msg}`)
    }
    expectAudit('create', fx.aId, ct1, '提交贡献证据：接口联调交付（交付、复核）')
    expectAudit('create', fx.ownerId, ct2, '提交贡献证据：评审协助记录（协助）')
    expectAudit('create', fx.ownerId, gen1, '由项目事实生成贡献证据：项目事实贡献汇总（交付、协助、决策、复核，共 4 条佐证）')
    expectAudit('create', fx.aId, gen2, '由项目事实生成贡献证据：项目事实贡献汇总（协助，共 1 条佐证）')
    expectAudit('accept', fx.ownerId, ct1, '确认贡献：核对无误：交付记录完整')
    expectAudit('reject', fx.ownerId, ct1, '异议贡献：证据与交付范围不符')
    expectAudit('accept', fx.ownerId, ct1, '处理贡献异议（确认贡献）：异议已核实，确认贡献')
    expectAudit('reject', fx.ownerId, ct1, '异议贡献：请补充压测佐证')
    expectAudit('update', fx.ownerId, ct1, '处理贡献异议（退回补充）：请补充压测佐证并更新说明')
    expectAudit('update', fx.aId, ct1, '补充贡献证据：补充压测报告与发布记录')
    expectAudit('update', fx.aId, ct1, '更正贡献证据：修正标题、类型与佐证（标题、贡献类型、佐证）')
    expectAudit('update', fx.ownerId, ct1, '更正贡献证据：统一摘要口径（说明）')
    expectAudit('accept', fx.ownerId, ct1, '确认贡献：复核通过')
    expectAudit('accept', fx.ownerId, ct2, '确认贡献：认可协助')
    expectAudit('update', fx.bId, ct2, '更正贡献证据：补充评审结论（标题、说明、贡献类型、佐证）')

    // ---- MySQL: 通知矩阵（逐用户核对关键标题/正文/链接/类型） ----
    const nOwner = notifRows(fx.ownerId)
    const expectNotif = (rowsOf, title, detail, label) => {
      // 同一标题可能出现多次（例如两次异议通知），优先匹配正文，避免只核对第一条。
      const sameTitle = rowsOf.filter((x) => x.title === title)
      const n = sameTitle.find((x) => x.detail === detail) || sameTitle[0]
      c.ok(Boolean(n), `${label}收到「${title}」`)
      if (n) {
        c.eq(n.kind, 'system', `${label}「${title}」kind=system`)
        c.eq(n.detail, detail, `${label}「${title}」detail`)
        c.eq(n.link_to, `/contribution?project=${fx.pid}`, `${label}「${title}」link_to`)
      }
    }
    expectNotif(nOwner, '贡献待确认：接口联调交付', `${A} 提交了贡献证据「接口联调交付」`, '负责人')
    expectNotif(nOwner, '贡献已补充：接口联调交付', `${A} 补充了贡献证据：补充压测报告与发布记录`, '负责人')
    expectNotif(nOwner, '贡献已更正：接口联调与压测交付', `${A} 更正了贡献证据：修正标题、类型与佐证（标题、贡献类型、佐证）`, '负责人')
    expectNotif(nOwner, '贡献已更正：方案评审协助与记录', `${B} 更正了贡献证据：补充评审结论（标题、说明、贡献类型、佐证）`, '负责人')
    expectNotif(nOwner, '贡献待确认：项目事实贡献汇总', `${A} 提交了贡献证据「项目事实贡献汇总」`, '负责人')
    c.eq(nOwner.length, 5, '负责人恰好收到 5 条贡献相关通知')
    c.ok(!nOwner.some((n) => n.title.includes('评审协助记录')), '负责人代乙提交不向自己发待确认')
    c.ok(!nOwner.some((n) => n.title === '贡献待确认：评审协助记录'), '负责人不收到代提交通知')
    const nA = notifRows(fx.aId)
    expectNotif(nA, `贡献异议：${A}`, `${ownerName} 对「${fx.projectName}」的贡献记录提出异议：证据与交付范围不符`, '甲')
    expectNotif(nA, `贡献异议：${A}`, `${ownerName} 对「${fx.projectName}」的贡献记录提出异议：请补充压测佐证`, '甲')
    expectNotif(nA, '贡献异议已处理：接口联调交付（确认贡献）', `${ownerName} 处理了「${fx.projectName}」的贡献异议：异议已核实，确认贡献；结果：确认贡献`, '甲')
    expectNotif(nA, '贡献异议已处理：接口联调交付（退回补充）', `${ownerName} 处理了「${fx.projectName}」的贡献异议：请补充压测佐证并更新说明；结果：退回补充`, '甲')
    expectNotif(nA, `贡献证据草稿已生成：${A}`, `${ownerName} 根据项目事实为你生成了 4 条贡献佐证，请确认、补充或更正。`, '甲')
    expectNotif(nA, '贡献记录已更新：接口联调与压测交付', `${ownerName} 更正了贡献证据：统一摘要口径（说明）`, '甲')
    c.eq(nA.length, 6, '成员甲恰好收到 6 条贡献相关通知（两次异议通知 + 两次处理结果 + 草稿生成 + 记录更新，无自我通知）')
    c.ok(!nA.some((n) => String(n.title).startsWith('贡献已补充') || String(n.title).startsWith('贡献已更正')), '甲不收到自己的补充/更正通知')
    const nB = notifRows(fx.bId)
    expectNotif(nB, '贡献待确认：评审协助记录', `${ownerName} 为你提交了贡献证据「评审协助记录」，请确认、补充或更正。`, '乙')
    c.eq(nB.length, 1, '成员乙恰好收到 1 条贡献相关通知（自更正不通知自己）')
    const nViewer = notifRows(fx.viewerId)
    c.eq(nViewer.length, 0, '只读观察者不收到贡献通知')

    // ---- 旧种子行向后兼容：没有 meta_json 的历史行仍可读，派生 kinds/revision/history ----
    const chen = sessions.get('chen')
    if (c.ok(Boolean(chen), '种子负责人会话可复用')) {
      const legacyRes = await api(chen, 'GET', '/contributions?project=hesio')
      if (expectStatus(c, legacyRes, 200, '读取种子项目历史贡献行')) {
        const legacy = (legacyRes.json?.items ?? []).filter((x) => x.projectId === 'hesio')
        c.ok(legacy.length >= 7, '种子项目历史贡献行仍可读（≥7）')
        c.ok(legacy.every((x) => Array.isArray(x.kinds) && x.kinds.length > 0 && Array.isArray(x.history) && x.revision >= 1 && typeof x.source === 'string'), '历史行均派生 kinds/source/revision/history')
        c.ok(legacy.some((x) => x.source === 'legacy' && x.title == null && x.submittedBy == null && x.history.length === 0 && x.revision === 1), '未编辑的种子行保持 legacy 语义（title/submittedBy 空、history 空、revision 1）')
        const mapped = q("SELECT id, types_json FROM contribution_rows WHERE project_id = 'hesio' ORDER BY id") .map((r) => ({ id: r.id, types: decode(r.types_json) }))
        const dtoCrow1 = legacy.find((x) => x.id === 'crow_1')
        c.ok(dtoCrow1 && Array.isArray(dtoCrow1.kinds) && dtoCrow1.kinds.length > 0, '已知种子行 crow_1 派生非空规范类型')
        c.ok(mapped.length >= 7, '种子贡献行 DB 仍存在')
      }
    }
    c.note('DB 四行 meta_json 可解析且版本/历史与响应一致；审计 15 条（create4/accept4/reject2/update5）逐条核对；通知矩阵按负责人 5、甲 6、乙 1、viewer 0；种子历史行仍返回旧字段并派生 kinds/source=legacy。')
  })
}
