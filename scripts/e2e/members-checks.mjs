// FR-01 项目成员管理契约检查（MB-01～MB-06）：真实 HTTP + MySQL 断言。
// 覆盖：邀请候选检索（权限/匹配语义/特殊字符/分页与校验/排除非成员/排除 agent）、
// 邀请成员与角色即时生效、角色变更与负责人转让、移除与重新邀请、AI 成员与成员接口隔离、
// 审计记录与「每项目恰好一位 owner」不变量。
import { api, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const USER_KEYS = ['id', 'username', 'name', 'shortName', 'email', 'type', 'title', 'avatarColor', 'createdAt']

function parseDetail(raw) {
  if (raw == null) return null
  if (typeof raw === 'object') return raw
  try { return JSON.parse(raw) } catch { return null }
}

export async function runMembersChecks() {
  const G = 'FR-01 成员管理'
  const suffix = Date.now().toString(36).slice(-6).toLowerCase()
  const token = `mbt${suffix}`
  const db = ctx.opts.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db }).map((row) => ({ ...row }))

  const owner = makeSession('mb-owner')
  const userA = makeSession('mb-a')
  const userB = makeSession('mb-b')
  const userC = makeSession('mb-c')
  const anon = makeSession('mb-anon')

  const fx = {
    suffix, token, ready: false, pid: '', key: `MB${suffix.toUpperCase()}`,
    ownerId: '', aId: '', bId: '', cId: '', agentId: '', agentName: '',
    usernames: { owner: `e2e_${token}_o`, a: `e2e_${token}_a`, b: `e2e_${token}_b`, c: `e2e_${token}_c` },
    emailA: `a-${suffix}@mb.example.test`,
  }
  const memberItems = (res) => (Array.isArray(res?.json?.items) ? res.json.items : [])
  const roleOf = (res, uid) => memberItems(res).find((m) => m?.user?.id === uid)?.role
  const candidateIds = (res) => (Array.isArray(res?.json?.items) ? res.json.items.map((u) => u?.id) : [])
  const candPath = (qs = '') => `/projects/${fx.pid}/member-candidates${qs}`

  await runCheck(G, 'MB-01', '邀请候选检索：仅 owner 可用；姓名/用户名/邮箱不区分大小写，% 按字面匹配，分页边界与非法查询校验；排除已有成员与 AI 账号', async (c) => {
    const regOwner = await api(owner, 'POST', '/auth/register', { username: fx.usernames.owner, name: `成员负责人-${suffix}`, password: 'e2ePass123', email: `o-${suffix}@mb.example.test` })
    if (!expectStatus(c, regOwner, 201, '注册负责人')) return
    fx.ownerId = regOwner.json?.user?.id
    const regA = await api(userA, 'POST', '/auth/register', { username: fx.usernames.a, name: `候选甲-${suffix}`, password: 'e2ePass123', email: fx.emailA })
    if (!expectStatus(c, regA, 201, '注册候选甲')) return
    fx.aId = regA.json?.user?.id
    const regB = await api(userB, 'POST', '/auth/register', { username: fx.usernames.b, name: `候选乙-${suffix}`, password: 'e2ePass123', email: `b-${suffix}@mb.example.test` })
    if (!expectStatus(c, regB, 201, '注册候选乙')) return
    fx.bId = regB.json?.user?.id
    const regC = await api(userC, 'POST', '/auth/register', { username: fx.usernames.c, name: `候选丙-${suffix}`, password: 'e2ePass123', email: `c-${suffix}@mb.example.test` })
    if (!expectStatus(c, regC, 201, '注册候选丙')) return
    fx.cId = regC.json?.user?.id
    if (!c.ok([fx.ownerId, fx.aId, fx.bId, fx.cId].every((id) => typeof id === 'string' && id.length > 0), '四个注册账号均返回 user.id')) return

    const created = await api(owner, 'POST', '/projects', { name: `成员管理 E2E ${suffix}`, goal: '验证 FR-01 邀请、角色、转让、移除与成员审计', key: fx.key })
    if (!expectStatus(c, created, 201, 'POST /projects（成员管理项目）')) return
    fx.pid = created.json?.id
    if (!c.ok(typeof fx.pid === 'string' && fx.pid.length > 0, '项目 id 就绪')) return
    fx.ready = true
    // 让所有查找都命中本组夹具：后续步骤创建的成员用户名/邮箱/姓名都包含 token。
    expectKeys(c, regA.json?.user, ['id', 'username', 'name', 'shortName', 'email', 'type', 'title', 'avatarColor', 'createdAt'], '注册返回的用户 DTO 字段')

    const list0 = await api(owner, 'GET', `/projects/${fx.pid}/members`)
    if (expectStatus(c, list0, 200, '初始成员列表')) {
      c.eq(memberItems(list0).length, 1, '新建项目初始成员仅 owner 1 人')
      c.eq(memberItems(list0)[0]?.role, 'owner', '初始成员角色为 owner')
      c.eq(memberItems(list0)[0]?.user?.id, fx.ownerId, '初始成员即创建者')
      expectKeys(c, memberItems(list0)[0], ['user', 'role', 'joinedAt'], '成员 DTO 字段 {user, role, joinedAt}')
    }

    const byToken = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, byToken, 200, '按公共 token 检索候选')) {
      const items = byToken.json?.items ?? []
      c.eq(items.map((u) => u?.id).sort().join(','), [fx.aId, fx.bId, fx.cId].sort().join(','), '候选仅包含尚未加入的三个人类账号（排除 owner）')
      c.eq(items.length, 3, '不传 limit 默认最多返回 8 条（此处 3 条）')
      for (const u of items) {
        expectKeys(c, u, USER_KEYS, '候选用户 DTO 字段')
        c.eq(u.type, 'human', '候选全部为人类账号')
      }
      const a = items.find((u) => u.id === fx.aId)
      c.eq(a?.username, fx.usernames.a, '候选 DTO 保留 username')
      c.eq(a?.email?.toLowerCase(), fx.emailA, '候选 DTO 保留 email')
      c.eq(a?.shortName, '候', '候选 DTO 含 shortName')
      c.eq(a?.title, null, '候选 DTO 含 title（未填写为 null）')
    }

    // 不区分大小写：空格分隔的多关键词 AND 匹配。
    const upper = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token.toUpperCase())}`))
    if (expectStatus(c, upper, 200, '大写查询 token')) {
      c.eq(candidateIds(upper).sort().join(','), [fx.aId, fx.bId, fx.cId].sort().join(','), '用户名不区分大小写匹配')
    }
    const byName = await api(owner, 'GET', candPath(`?q=${encodeURIComponent('候选甲')}`))
    if (expectStatus(c, byName, 200, '按姓名关键字检索')) {
      c.eq(candidateIds(byName).join(','), fx.aId, '姓名关键字命中候选甲')
    }
    const byEmail = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.emailA.toUpperCase())}`))
    if (expectStatus(c, byEmail, 200, '按邮箱大写检索')) {
      c.eq(candidateIds(byEmail).join(','), fx.aId, '邮箱不区分大小写命中候选甲')
    }
    const exact = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.usernames.a)}`))
    if (expectStatus(c, exact, 200, '按完整用户名检索')) {
      c.eq(candidateIds(exact)[0], fx.aId, '用户名精确命中排在首位')
    }
    const pct = await api(owner, 'GET', candPath(`?q=${encodeURIComponent('%')}`))
    if (expectStatus(c, pct, 200, '查询 %')) {
      c.eq(candidateIds(pct).length, 0, '% 按字面量匹配而非 SQL 通配符')
    }
    const limited = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}&limit=2`))
    if (expectStatus(c, limited, 200, 'limit=2')) {
      const ids = candidateIds(limited)
      c.eq(ids.length, 2, 'limit=2 截断为 2 条')
      c.ok(ids.every((id) => [fx.aId, fx.bId, fx.cId].includes(id)), 'limit=2 返回的均为合法候选')
    }
    const wide = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}&limit=20`))
    if (expectStatus(c, wide, 200, 'limit=20')) c.eq(candidateIds(wide).length, 3, 'limit=20 返回全部 3 条候选')

    const sixty = 'a'.repeat(60)
    expectStatus(c, await api(owner, 'GET', candPath(`?q=${sixty}`)), 200, 'q 恰为 60 字符可查询')
    for (const [qs, label] of [
      ['', '缺少 q'], ['?q=', 'q 为空'], [`?q=${encodeURIComponent('   ')}`, 'q 全为空白'], [`?q=${'a'.repeat(61)}`, 'q 超过 60 字符'],
      [`?q=${encodeURIComponent(fx.token)}&limit=abc`, 'limit 非数字'], [`?q=${encodeURIComponent(fx.token)}&limit=2.5`, 'limit 为小数'],
      [`?q=${encodeURIComponent(fx.token)}&limit=0`, 'limit=0'], [`?q=${encodeURIComponent(fx.token)}&limit=21`, 'limit=21 越界'],
    ]) {
      expectError(c, await api(owner, 'GET', candPath(qs)), 400, 'validation_error', `非法候选查询（${label}）`)
    }
    // 候选不存在的字符返回 200 空列表，而不是 404/500。
    const none = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(`zz-no-such-${suffix}-zz`)}`))
    if (expectStatus(c, none, 200, '不存在的候选返回空列表')) c.eq(candidateIds(none).length, 0, '无匹配时 items 为空')

    // 权限：匿名 401、登录但非成员 403、只读与普通成员 403。
    const anonRes = await api(anon, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    expectStatus(c, anonRes, 401, '匿名不能检索候选')
    c.ok(typeof anonRes.json?.error?.code === 'string', '匿名错误响应仍为 {error:{code,message}} 结构')
    expectError(c, await api(userC, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`)), 403, 'forbidden', '未加入项目的登录用户不能检索候选')
    // 种子 AI 账号（type=agent）即使命中关键字也不出现在候选里。
    const seedAgent = q("SELECT id, username FROM users WHERE type = 'agent' ORDER BY created_at ASC, id ASC LIMIT 1")[0]
    if (seedAgent) {
      const hitAgent = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(seedAgent.username)}`))
      if (expectStatus(c, hitAgent, 200, '按 AI 账号用户名检索候选')) {
        c.ok(!candidateIds(hitAgent).includes(seedAgent.id), 'AI 账号（type=agent）不会成为邀请候选')
      }
    }
    c.note(`token=${fx.token} pid=${fx.pid} owner=${fx.ownerId}`)
  })

  await runCheck(G, 'MB-02', '邀请成员：owner 添加成员/只读返回 201 与成员列表；被邀成员即时获得写权限、只读成员不可写不可管理；重复/非法/越权邀请被拒绝并写审计', async (c) => {
    if (!fx.ready) { c.fail('夹具未就绪：MB-01 未完成注册与建项目'); return }
    const pid = fx.pid
    // 非成员、匿名的邀请被拒绝。
    expectError(c, await api(userA, 'POST', `/projects/${pid}/members`, { userId: fx.bId, role: 'member' }), 403, 'forbidden', '非成员不能邀请成员')
    expectStatus(c, await api(anon, 'POST', `/projects/${pid}/members`, { userId: fx.bId, role: 'member' }), 401, '匿名不能邀请成员')

    const addA = await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.aId, role: 'member' })
    if (expectStatus(c, addA, 201, 'owner 邀请候选甲为成员')) {
      c.eq(memberItems(addA).length, 2, '邀请成功后返回的成员列表含 2 人')
      c.eq(roleOf(addA, fx.aId), 'member', '成员甲角色为 member')
      c.eq(roleOf(addA, fx.ownerId), 'owner', '原负责人角色保持 owner')
      expectKeys(c, memberItems(addA).find((m) => m?.user?.id === fx.aId)?.user, USER_KEYS, '成员列表里的用户 DTO 字段')
      c.eq(typeof memberItems(addA).find((m) => m?.user?.id === fx.aId)?.joinedAt, 'string', '成员 DTO 含 joinedAt')
    }
    // 被邀成员甲即时生效：可见项目、可读成员、可发起写操作。
    let r = await api(userA, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '成员甲读取项目详情')) c.eq(r.json?.role, 'member', '项目详情返回其角色 member')
    r = await api(userA, 'GET', '/projects')
    if (expectStatus(c, r, 200, '成员甲读取项目列表')) {
      const entry = (r.json?.items ?? []).find((p) => p?.id === pid)
      c.eq(entry?.role, 'member', '成员甲的项目列表包含该项目且角色为 member')
    }
    r = await api(userA, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, r, 200, '成员甲读取成员列表')) c.eq(roleOf(r, fx.aId), 'member', '成员读取到的自身角色为 member')
    const discA = await api(userA, 'POST', '/discussions', { project: pid, title: `成员甲发起的讨论 ${suffix}`, topic: '协作' })
    expectStatus(c, discA, 201, '成员甲可以创建讨论（写权限即时生效）')

    const addB = await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.bId, role: 'viewer' })
    if (expectStatus(c, addB, 201, 'owner 邀请候选乙为只读成员')) {
      c.eq(memberItems(addB).length, 3, '邀请只读成员后共 3 人')
      c.eq(roleOf(addB, fx.bId), 'viewer', '候选乙角色为 viewer')
      c.eq(memberItems(addB).map((m) => m?.role).join(','), 'owner,member,viewer', '成员列表按 owner→member→viewer 排序')
    }
    r = await api(userB, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '只读成员乙读取项目详情')) c.eq(r.json?.role, 'viewer', '乙在项目详情中的角色为 viewer')
    r = await api(userB, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, r, 200, '只读成员乙读取成员列表')) c.eq(roleOf(r, fx.bId), 'viewer', '乙可读成员列表')
    // 只读成员不可写。
    expectError(c, await api(userB, 'POST', '/discussions', { project: pid, title: '只读成员越权讨论', topic: '越权' }), 403, 'forbidden', '只读成员不能创建讨论')
    // 只读成员、普通成员均不可管理成员。
    expectError(c, await api(userB, 'POST', `/projects/${pid}/members`, { userId: fx.cId, role: 'viewer' }), 403, 'forbidden', '只读成员不能邀请')
    expectError(c, await api(userB, 'PATCH', `/projects/${pid}/members/${fx.aId}`, { role: 'viewer' }), 403, 'forbidden', '只读成员不能调整角色')
    expectError(c, await api(userB, 'DELETE', `/projects/${pid}/members/${fx.aId}`), 403, 'forbidden', '只读成员不能移除成员')
    expectError(c, await api(userB, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`)), 403, 'forbidden', '只读成员不能检索邀请候选')
    expectError(c, await api(userA, 'POST', `/projects/${pid}/members`, { userId: fx.cId, role: 'member' }), 403, 'forbidden', '普通成员不能邀请')
    expectError(c, await api(userA, 'PATCH', `/projects/${pid}/members/${fx.bId}`, { role: 'member' }), 403, 'forbidden', '普通成员不能调整角色')
    expectError(c, await api(userA, 'DELETE', `/projects/${pid}/members/${fx.bId}`), 403, 'forbidden', '普通成员不能移除成员')
    expectError(c, await api(userA, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`)), 403, 'forbidden', '普通成员不能检索邀请候选')

    // 重复邀请与非法邀请。
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.aId, role: 'viewer' }), 409, 'conflict', '重复邀请已是成员的账号被拒')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.bId, role: 'member' }), 409, 'conflict', '重复邀请只读成员被拒')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: `u-no-such-${suffix}`, role: 'member' }), 404, 'not_found', '邀请不存在的用户返回 404')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.cId, role: 'owner' }), 409, 'conflict', '不能通过邀请接口新增第二位负责人')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.cId, role: 'admin' }), 400, 'validation_error', '非法角色 admin 被校验拒绝')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { role: 'member' }), 400, 'validation_error', '缺少 userId 被校验拒绝')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, {}), 400, 'validation_error', '空请求体被校验拒绝')
    // 候选检索实时排除已加入的 A/B，只剩 C。
    r = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, '邀请后候选检索')) {
      c.eq(candidateIds(r).join(','), fx.cId, '已加入的成员甲/乙从候选中排除，仅剩丙')
    }

    // 审计：成功邀请各写一条 project_member create，失败尝试不留痕。
    const rows = q("SELECT id, project_id, actor_id, actor_name, action, target_type, target_id, detail FROM audit_log WHERE project_id = ? AND target_type = 'project_member' ORDER BY id ASC", [pid]).map((row) => ({ ...row, parsed: parseDetail(row.detail) }))
    c.eq(rows.length, 2, '两次成功邀请各记录一条 project_member 审计（失败/越权不留痕）')
    const creates = rows.filter((row) => row.action === 'create')
    c.eq(creates.length, 2, '两条审计 action 均为 create')
    const auditA = creates.find((row) => row.target_id === `${pid}:${fx.aId}`)
    const auditB = creates.find((row) => row.target_id === `${pid}:${fx.bId}`)
    c.eq(auditA?.actor_id, fx.ownerId, '邀请成员甲的审计 actor 为负责人')
    c.eq(auditA?.parsed?.message, '新增项目成员', '邀请审计 message=新增项目成员')
    c.eq(auditA?.parsed?.before, null, '邀请审计 before 为 null')
    c.eq(auditA?.parsed?.after?.userId, fx.aId, '邀请审计 after.userId 为成员甲')
    c.eq(auditA?.parsed?.after?.role, 'member', '邀请审计 after.role 为 member')
    c.eq(auditB?.parsed?.after?.role, 'viewer', '只读邀请审计 after.role 为 viewer')
    c.note(`成员加入后：owner=${roleOf(addB, fx.ownerId)} A=${roleOf(addB, fx.aId)} B=${roleOf(addB, fx.bId)}`)

    // role 省略时按接口契约默认 member；邀请丙后立即移除，保持后续夹具为 owner + 甲(member) + 乙(viewer)。
    r = await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.cId })
    if (expectStatus(c, r, 201, '邀请候选丙时省略 role 默认加入为成员')) {
      c.eq(roleOf(r, fx.cId), 'member', '省略 role 默认角色为 member')
      c.eq(memberItems(r).length, 4, '加入丙后成员列表为 4 人')
    }
    r = await api(owner, 'DELETE', `/projects/${pid}/members/${fx.cId}`)
    if (expectStatus(c, r, 200, '移除按默认角色加入的候选丙')) {
      c.eq(roleOf(r, fx.cId), undefined, '移除丙后不在成员列表')
      c.eq(memberItems(r).length, 3, '丙离开后成员列表恢复为 3 人')
    }
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.cId])[0]?.n), 0, '丙的成员关系已删除')
  })

  await runCheck(G, 'MB-03', '角色变更与负责人转让：成员↔只读即时生效、角色未变/非法/非成员/负责人自降被拒；转让后新负责人获得完整管理权且唯一 owner 不变量保持', async (c) => {
    if (!fx.ready) { c.fail('夹具未就绪'); return }
    const pid = fx.pid
    const patchRole = (session, uid, body) => api(session, 'PATCH', `/projects/${pid}/members/${uid}`, body)
    // 成员甲 → 只读。
    let r = await patchRole(owner, fx.aId, { role: 'viewer' })
    if (expectStatus(c, r, 200, '负责人将成员甲改为只读')) {
      c.eq(roleOf(r, fx.aId), 'viewer', '成员甲角色变更为 viewer')
      c.eq(memberItems(r).length, 3, '角色变更不改变成员数量')
    }
    r = await api(userA, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '降为只读后成员甲仍可读')) c.eq(r.json?.role, 'viewer', '只读成员读取项目角色为 viewer')
    expectError(c, await api(userA, 'POST', '/discussions', { project: pid, title: '降为只读后的写尝试', topic: '越权' }), 403, 'forbidden', '降为只读后立即失去写权限')
    // 只读甲 → 成员。
    r = await patchRole(owner, fx.aId, { role: 'member' })
    if (expectStatus(c, r, 200, '负责人将成员甲恢复为成员')) c.eq(roleOf(r, fx.aId), 'member', '成员甲角色恢复为 member')
    expectStatus(c, await api(userA, 'POST', '/discussions', { project: pid, title: `恢复成员后讨论 ${suffix}`, topic: '协作' }), 201, '恢复成员后立即恢复写权限')

    expectError(c, await patchRole(owner, fx.aId, { role: 'member' }), 400, 'validation_error', '角色未变化被校验拒绝')
    expectError(c, await patchRole(owner, fx.aId, { role: 'admin' }), 400, 'validation_error', '非法角色被校验拒绝')
    expectError(c, await patchRole(owner, fx.aId, {}), 400, 'validation_error', '缺少 role 被校验拒绝')
    expectError(c, await patchRole(owner, `u-ghost-${suffix}`, { role: 'viewer' }), 404, 'not_found', '修改非成员角色返回 404')
    expectError(c, await patchRole(owner, fx.ownerId, { role: 'viewer' }), 409, 'conflict', '负责人不能直接把自己降级')
    expectError(c, await patchRole(owner, fx.ownerId, { role: 'member' }), 409, 'conflict', '负责人不能直接改为普通成员')
    expectError(c, await patchRole(userA, fx.bId, { role: 'member' }), 403, 'forbidden', '普通成员不能变更角色')

    // 转让负责人给成员甲。
    r = await patchRole(owner, fx.aId, { role: 'owner' })
    if (expectStatus(c, r, 200, '负责人将成员甲转让为 owner')) {
      c.eq(roleOf(r, fx.aId), 'owner', '新负责人甲的角色为 owner')
      c.eq(roleOf(r, fx.ownerId), 'member', '原负责人降为 member')
      c.eq(memberItems(r)[0]?.user?.id, fx.aId, '新负责人排在成员列表首位')
      c.eq(memberItems(r).filter((m) => m?.role === 'owner').length, 1, '成员列表中只有一位 owner')
    }
    c.eq(q('SELECT owner_id AS ownerId FROM projects WHERE id = ?', [pid])[0]?.ownerId, fx.aId, 'projects.owner_id 更新为新负责人甲')
    c.eq(Number(q("SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'owner'", [pid])[0]?.n), 1, 'project_members 中恰好一位 owner')
    r = await api(userA, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '新负责人甲读取项目详情')) c.eq(r.json?.role, 'owner', '新负责人甲在项目详情中角色为 owner')
    r = await api(owner, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '原负责人此时只读项目')) c.eq(r.json?.role, 'member', '原负责人在项目详情中角色变为 member')
    c.eq((await api(owner, 'GET', '/projects')).json?.items?.find((p) => p?.id === pid)?.role, 'member', '原负责人在项目列表中的角色变为 member')

    // 原负责人失去管理权。
    expectError(c, await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`)), 403, 'forbidden', '原负责人降级后不能再检索候选')
    expectError(c, await patchRole(owner, fx.bId, { role: 'member' }), 403, 'forbidden', '原负责人降级后不能再调整角色')
    expectError(c, await api(owner, 'DELETE', `/projects/${pid}/members/${fx.bId}`), 403, 'forbidden', '原负责人降级后不能再移除成员')

    // 新负责人获得完整管理权：调整只读成员乙为成员再改回只读。
    r = await patchRole(userA, fx.bId, { role: 'member' })
    if (expectStatus(c, r, 200, '新负责人将成员乙提升为成员')) c.eq(roleOf(r, fx.bId), 'member', '成员乙角色为 member')
    r = await patchRole(userA, fx.bId, { role: 'viewer' })
    if (expectStatus(c, r, 200, '新负责人将成员乙改回只读')) c.eq(roleOf(r, fx.bId), 'viewer', '成员乙角色恢复为 viewer')
    r = await api(userA, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, '新负责人检索邀请候选')) c.eq(candidateIds(r).join(','), fx.cId, '新负责人可检索候选（仅剩未加入的丙）')
    expectError(c, await patchRole(userA, fx.aId, { role: 'member' }), 409, 'conflict', '新负责人不能直接自降')
    expectError(c, await api(userA, 'DELETE', `/projects/${pid}/members/${fx.aId}`), 409, 'conflict', '新负责人不能被直接移除')
    c.eq(q('SELECT owner_id AS ownerId FROM projects WHERE id = ?', [pid])[0]?.ownerId, fx.aId, '被拒绝的自降尝试未改变 owner_id')

    // 转回原负责人。
    r = await patchRole(userA, fx.ownerId, { role: 'owner' })
    if (expectStatus(c, r, 200, '新负责人将 owner 转回原负责人')) {
      c.eq(roleOf(r, fx.ownerId), 'owner', '原负责人恢复 owner')
      c.eq(roleOf(r, fx.aId), 'member', '成员甲回到 member')
      c.eq(memberItems(r)[0]?.user?.id, fx.ownerId, '原负责人重新排在首位')
    }
    c.eq(q('SELECT owner_id AS ownerId FROM projects WHERE id = ?', [pid])[0]?.ownerId, fx.ownerId, 'projects.owner_id 恢复为原负责人')
    c.eq(q('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.aId])[0]?.role, 'member', '成员甲在 project_members 中为 member')
    r = await api(owner, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '恢复后的负责人读取项目')) c.eq(r.json?.role, 'owner', '恢复后的负责人角色为 owner')
    r = await api(userA, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '转让后的成员甲读取项目')) c.eq(r.json?.role, 'member', '转让回原负责人后甲角色为 member')
    expectError(c, await patchRole(userA, fx.bId, { role: 'member' }), 403, 'forbidden', '转让回原负责人后甲不再具有管理权')
    // 重新授权检查：负责人可以继续管理。
    r = await patchRole(owner, fx.bId, { role: 'member' })
    if (expectStatus(c, r, 200, '负责人恢复后再次调整成员乙为成员')) c.eq(roleOf(r, fx.bId), 'member', '成员乙角色为 member')
    r = await patchRole(owner, fx.bId, { role: 'viewer' })
    if (expectStatus(c, r, 200, '负责人恢复后把成员乙改回只读')) c.eq(roleOf(r, fx.bId), 'viewer', '成员乙角色回到 viewer')
    c.note('转让链：owner → 成员甲 → owner（两次转让后最终仍为唯一 owner）')
  })

  await runCheck(G, 'MB-04', '移除成员：非负责人/只读不可移除；移除后立即失去读写与项目列表可见性；重复移除 404；可重新邀请并恢复权限；候选恢复列出被移除成员', async (c) => {
    if (!fx.ready) { c.fail('夹具未就绪'); return }
    const pid = fx.pid
    expectError(c, await api(userA, 'DELETE', `/projects/${pid}/members/${fx.bId}`), 403, 'forbidden', '普通成员不能移除成员')
    expectError(c, await api(userB, 'DELETE', `/projects/${pid}/members/${fx.aId}`), 403, 'forbidden', '只读成员不能移除成员')
    expectError(c, await api(owner, 'DELETE', `/projects/${pid}/members/${fx.ownerId}`), 409, 'conflict', '负责人不能被直接移除')
    expectError(c, await api(anon, 'DELETE', `/projects/${pid}/members/${fx.aId}`), 401, 'unauthorized', '匿名不能移除成员')

    let r = await api(owner, 'DELETE', `/projects/${pid}/members/${fx.aId}`)
    if (expectStatus(c, r, 200, '负责人移除成员甲')) {
      c.eq(roleOf(r, fx.aId), undefined, '返回的成员列表不再包含成员甲')
      c.eq(memberItems(r).length, 2, '移除后成员列表剩 2 人')
      c.eq(roleOf(r, fx.bId), 'viewer', '只读成员乙仍在名单中')
    }
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.aId])[0]?.n), 0, 'project_members 已删除成员甲关系')
    expectError(c, await api(userA, 'GET', `/projects/${pid}`), 403, 'forbidden', '被移除成员立即不能读取项目详情')
    expectError(c, await api(userA, 'GET', `/projects/${pid}/members`), 403, 'forbidden', '被移除成员立即不能读取成员列表')
    expectError(c, await api(userA, 'POST', '/discussions', { project: pid, title: '移除后写尝试', topic: '越权' }), 403, 'forbidden', '被移除成员立即失去写权限')
    r = await api(userA, 'GET', '/projects')
    if (expectStatus(c, r, 200, '被移除成员仍可读取自己的项目列表')) {
      c.ok(!(r.json?.items ?? []).some((p) => p?.id === pid), '被移除成员的项目列表不再包含该项目')
    }
    r = await api(userA, 'GET', '/auth/me')
    expectStatus(c, r, 200, '被移除成员的登录会话仍有效（只是失去项目访问）')
    expectError(c, await api(owner, 'DELETE', `/projects/${pid}/members/${fx.aId}`), 404, 'not_found', '重复移除非成员返回 404')
    expectError(c, await api(owner, 'DELETE', `/projects/${pid}/members/u-ghost-${suffix}`), 404, 'not_found', '移除不存在的用户返回 404')

    // 被移除的成员回到候选列表（除 owner 与当前成员外的 token 命中者：甲 + 丙）。
    r = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, '移除后检索候选')) {
      c.eq(candidateIds(r).sort().join(','), [fx.aId, fx.cId].sort().join(','), '被移除的甲重新成为候选，仅在任的乙被排除')
    }
    // 重新邀请甲为只读，只读 → 成员，再移除。
    r = await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.aId, role: 'viewer' })
    if (expectStatus(c, r, 201, '重新邀请成员甲为只读')) c.eq(roleOf(r, fx.aId), 'viewer', '重新邀请后甲角色为 viewer')
    r = await api(userA, 'GET', `/projects/${pid}`)
    if (expectStatus(c, r, 200, '重新邀请后甲可读取项目')) c.eq(r.json?.role, 'viewer', '重新邀请后甲在项目详情中为 viewer')
    expectError(c, await api(userA, 'POST', '/discussions', { project: pid, title: '重新邀请为只读后的写尝试', topic: '越权' }), 403, 'forbidden', '重新邀请为只读时仍不可写')
    r = await api(owner, 'PATCH', `/projects/${pid}/members/${fx.aId}`, { role: 'member' })
    if (expectStatus(c, r, 200, '将重新加入的甲提升为成员')) c.eq(roleOf(r, fx.aId), 'member', '甲角色为 member')
    expectStatus(c, await api(userA, 'POST', '/discussions', { project: pid, title: `重新加入后讨论 ${suffix}`, topic: '协作' }), 201, '重新加入并提升为成员后恢复写权限')
    r = await api(owner, 'DELETE', `/projects/${pid}/members/${fx.aId}`)
    if (expectStatus(c, r, 200, '第二次移除成员甲')) c.eq(roleOf(r, fx.aId), undefined, '第二次移除后甲不在名单中')
    r = await api(owner, 'DELETE', `/projects/${pid}/members/${fx.bId}`)
    if (expectStatus(c, r, 200, '移除只读成员乙')) {
      c.eq(roleOf(r, fx.bId), undefined, '成员乙不在名单中')
      c.eq(memberItems(r).length, 1, '移除甲、乙后仅剩负责人 1 人')
      c.eq(roleOf(r, fx.ownerId), 'owner', '负责人仍在名单中')
    }
    expectError(c, await api(userB, 'GET', `/projects/${pid}`), 403, 'forbidden', '被移除的只读成员立即不能读取项目')
    expectError(c, await api(userB, 'POST', '/discussions', { project: pid, title: '只读移除后写尝试', topic: '越权' }), 403, 'forbidden', '被移除的只读成员不能写入')
    r = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, '移除甲、乙后检索候选')) {
      c.eq(candidateIds(r).sort().join(','), [fx.aId, fx.bId, fx.cId].sort().join(','), '被移除的甲、乙与从未加入的丙全部重新可被检索')
    }
    r = await api(owner, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, r, 200, '全部移除后读取成员列表')) {
      c.eq(memberItems(r).length, 1, '最终成员列表仅含负责人')
      c.eq(memberItems(r)[0]?.user?.id, fx.ownerId, '唯一成员为负责人')
    }
    // 账号本身不被删除：被移除的用户仍存在且可登录态读取 /auth/me。
    c.eq(Number(q('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', [fx.aId, fx.bId])[0]?.n), 2, '移除项目成员不删除用户账号')
  })

  await runCheck(G, 'MB-05', 'AI 成员隔离：新项目可建 AI 协作者且不出现在人类候选；成员接口拒绝邀请/改角色/移除 AI 账号（不产生孤立画像）；通过 AI 协作接口移除后成员关系与画像同步清理', async (c) => {
    if (!fx.ready) { c.fail('夹具未就绪'); return }
    const pid = fx.pid
    fx.agentName = `AI 助手 ${fx.token}`
    const createdAgent = await api(owner, 'POST', `/projects/${pid}/agents`, { name: fx.agentName })
    if (!expectStatus(c, createdAgent, 201, '负责人通过 AI 协作接口创建 AI 成员')) return
    fx.agentId = createdAgent.json?.id ?? createdAgent.json?.agent?.id ?? createdAgent.json?.user?.id ?? ''
    if (!fx.agentId) {
      fx.agentId = q("SELECT id FROM users WHERE name = ? AND type = 'agent' ORDER BY created_at DESC LIMIT 1", [fx.agentName])[0]?.id ?? ''
    }
    if (!c.ok(typeof fx.agentId === 'string' && fx.agentId.length > 0, '创建 AI 成员后能定位其 user.id')) return
    c.eq(q('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.role, 'member', 'AI 成员默认以 member 进入 project_members')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_agents WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.n), 1, 'AI 成员存在对应 project_agents 画像')
    c.eq(q('SELECT type FROM users WHERE id = ?', [fx.agentId])[0]?.type, 'agent', 'AI 成员账号 type=agent')

    // AI 名称包含 token，但候选检索只返回人类。
    let r = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, '存在 AI 成员时检索候选')) {
      c.eq(candidateIds(r).sort().join(','), [fx.aId, fx.bId, fx.cId].sort().join(','), '候选仅剩 3 个人类账号，不含名称命中的 AI 成员')
      c.ok(!candidateIds(r).includes(fx.agentId), 'AI 成员账号不出现在候选')
    }

    // 成员接口不能把已有 AI 账号当人类邀请。
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.agentId, role: 'member' }), 400, 'validation_error', '成员邀请接口拒绝已有 AI 账号（member）')
    expectError(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: fx.agentId, role: 'viewer' }), 400, 'validation_error', '成员邀请接口拒绝已有 AI 账号（viewer）')
    // 成员接口不能改 AI 成员角色。
    for (const role of ['viewer', 'member', 'owner']) {
      expectError(c, await api(owner, 'PATCH', `/projects/${pid}/members/${fx.agentId}`, { role }), 400, 'validation_error', `成员接口拒绝调整 AI 成员角色为 ${role}`)
    }
    c.eq(q('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.role, 'member', '被拒的角色调整未改动 AI 成员当前角色')
    c.eq(q('SELECT owner_id AS ownerId FROM projects WHERE id = ?', [pid])[0]?.ownerId, fx.ownerId, '被拒的 AI 转 owner 尝试未改动项目负责人')
    // 成员接口不能移除 AI 成员。
    expectError(c, await api(owner, 'DELETE', `/projects/${pid}/members/${fx.agentId}`), 400, 'validation_error', '成员移除接口拒绝移除 AI 账号')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_agents WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.n), 1, '被拒后 AI 画像仍存在')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.n), 1, '被拒后 AI 成员关系仍在（无孤立画像）')

    // 成员列表能读到 AI 成员，type=agent、role=member。
    r = await api(owner, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, r, 200, '读取含 AI 成员的成员列表')) {
      const aiMember = memberItems(r).find((m) => m?.user?.id === fx.agentId)
      c.eq(aiMember?.user?.type, 'agent', '成员列表中 AI 成员 user.type=agent')
      c.eq(aiMember?.role, 'member', '成员列表中 AI 成员角色为 member')
      c.eq(memberItems(r).length, 2, '此时成员列表为负责人 + AI 成员 2 人')
    }

    // 走 AI 协作接口移除：project_members 与 project_agents 同步清理，历史 users 行保留。
    r = await api(owner, 'DELETE', `/projects/${pid}/agents/${fx.agentId}`)
    if (expectStatus(c, r, 200, '通过 AI 协作接口移除 AI 成员')) c.eq(r.json?.ok, true, '移除 AI 成员响应 {ok:true}')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.n), 0, 'AI 成员移除后 project_members 同步删除')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_agents WHERE project_id = ? AND user_id = ?', [pid, fx.agentId])[0]?.n), 0, 'AI 成员移除后 project_agents 画像同步删除')
    c.eq(q('SELECT type FROM users WHERE id = ?', [fx.agentId])[0]?.type, 'agent', 'AI 成员移除后历史 users 行保留（审计可追溯）')
    r = await api(owner, 'GET', `/projects/${pid}/members`)
    if (expectStatus(c, r, 200, '移除 AI 成员后读取成员列表')) {
      c.eq(memberItems(r).length, 1, 'AI 成员移除后仅剩负责人')
      c.eq(memberItems(r)[0]?.user?.id, fx.ownerId, '剩余成员为负责人')
    }
    r = await api(owner, 'GET', candPath(`?q=${encodeURIComponent(fx.token)}`))
    if (expectStatus(c, r, 200, 'AI 成员移除后检索候选')) {
      c.eq(candidateIds(r).sort().join(','), [fx.aId, fx.bId, fx.cId].sort().join(','), '候选仍仅为 3 个人类账号')
    }
    c.note(`AI 成员 ${fx.agentName} → ${fx.agentId} 已通过 AI 协作接口创建并移除`)
  })

  await runCheck(G, 'MB-06', '成员审计与数据不变量：17 条 project_member 审计（4 次加入 / 13 次更新或移除）before/after/actor 精确；每项目恰好一位 owner 且 projects.owner_id 与成员角色一致；无孤立/残留关系', async (c) => {
    if (!fx.ready) { c.fail('夹具未就绪'); return }
    const pid = fx.pid
    const rows = q("SELECT id, project_id, actor_id, actor_name, action, target_type, target_id, created_at, detail FROM audit_log WHERE project_id = ? AND target_type = 'project_member' ORDER BY id ASC", [pid]).map((row) => ({ ...row, parsed: parseDetail(row.detail) }))
    const forTarget = (uid) => rows.filter((row) => row.target_id === `${pid}:${uid}`)
    const countOf = (uid, action, message) => forTarget(uid).filter((row) => row.action === action && row.parsed?.message === message).length

    c.eq(rows.length, 17, '成员相关审计总数为 17（4 次加入 + 13 次更新/移除）')
    c.eq(rows.filter((row) => row.action === 'create').length, 4, 'create 审计 4 条（甲 2 次、乙 1 次、丙按默认角色加入 1 次）')
    c.eq(rows.filter((row) => row.action === 'update').length, 13, 'update 审计 13 条（角色变更与移除均记 update）')
    c.eq(rows.filter((row) => row.action !== 'create' && row.action !== 'update').length, 0, '成员审计不出现其他 action')

    const aRows = forTarget(fx.aId)
    const bRows = forTarget(fx.bId)
    const cRows = forTarget(fx.cId)
    const oRows = forTarget(fx.ownerId)
    c.eq(aRows.length, 8, '甲相关审计 8 条')
    c.eq(countOf(fx.aId, 'create', '新增项目成员'), 2, '甲被加入 2 次（首次邀请 + 移除后重新邀请）')
    c.eq(countOf(fx.aId, 'update', '变更项目成员角色'), 4, '甲角色变更 4 次（member→viewer→member→owner + 重新加入后的 viewer→member）')
    c.eq(countOf(fx.aId, 'update', '移除项目成员'), 2, '甲被移除 2 次')
    c.eq(bRows.length, 6, '乙相关审计 6 条')
    c.eq(countOf(fx.bId, 'create', '新增项目成员'), 1, '乙被加入 1 次')
    c.eq(countOf(fx.bId, 'update', '变更项目成员角色'), 4, '乙角色变更 4 次（新负责人甲 2 次、负责人恢复后再 2 次）')
    c.eq(countOf(fx.bId, 'update', '移除项目成员'), 1, '乙被移除 1 次')
    c.eq(cRows.length, 2, '丙相关审计 2 条（默认角色加入后被移除）')
    c.eq(countOf(fx.cId, 'create', '新增项目成员'), 1, '丙被按默认角色加入 1 次')
    c.eq(countOf(fx.cId, 'update', '移除项目成员'), 1, '丙被移除 1 次')
    const cCreate = cRows.find((row) => row.action === 'create')
    c.eq(cCreate?.parsed?.after?.role, 'member', '丙默认角色加入的 after.role 为 member')
    const cRemoval = cRows.find((row) => row.parsed?.message === '移除项目成员')
    c.eq(cRemoval?.parsed?.before?.role, 'member', '丙被移除前角色为 member')
    c.eq(cRemoval?.parsed?.after, null, '丙被移除后 after 为 null')
    c.eq(oRows.length, 1, '原负责人相关审计 1 条（被转让给甲）')
    c.eq(countOf(fx.ownerId, 'update', '变更项目成员角色'), 1, '原负责人经历 1 次角色变更（member→owner 转回）')

    // 逐条核对关键 before/after/actor。
    const aCreates = aRows.filter((row) => row.action === 'create')
    c.eq(aCreates.map((row) => row.parsed?.after?.role).sort().join(','), 'member,viewer', '甲两次加入的 after.role 分别为 member 与 viewer')
    c.ok(aCreates.every((row) => row.parsed?.before === null && row.parsed?.after?.userId === fx.aId), '甲两次加入的 before 均为 null 且 after.userId 为甲')
    c.ok(aCreates.every((row) => row.actor_id === fx.ownerId), '甲的两次加入审计 actor 均为负责人')
    const aRemovals = aRows.filter((row) => row.action === 'update' && row.parsed?.message === '移除项目成员')
    c.ok(aRemovals.every((row) => row.parsed?.after === null && row.parsed?.before?.userId === fx.aId && row.parsed?.before?.role === 'member'), '甲两次被移除：before 为 member，after 为 null')
    c.ok(aRemovals.every((row) => row.actor_id === fx.ownerId), '甲两次移除审计 actor 均为负责人')
    const aToOwner = aRows.find((row) => row.parsed?.message === '变更项目成员角色' && row.parsed?.after?.role === 'owner')
    c.eq(aToOwner?.parsed?.before?.role, 'member', '甲被转让为 owner 前角色为 member')
    c.eq(aToOwner?.actor_id, fx.ownerId, '甲成为 owner 的审计由原负责人发起')
    const aFirstDemote = aRows.find((row) => row.parsed?.message === '变更项目成员角色' && row.parsed?.after?.role === 'viewer')
    c.eq(aFirstDemote?.parsed?.before?.role, 'member', '甲首次降为 viewer 前角色为 member')
    const aMemberAgain = aRows.find((row) => row.parsed?.message === '变更项目成员角色' && row.parsed?.before?.role === 'viewer')
    c.eq(aMemberAgain?.parsed?.after?.role, 'member', '甲从 viewer 恢复为 member')
    c.eq(aMemberAgain?.actor_id, fx.ownerId, '甲从 viewer 恢复为 member 的审计 actor 为负责人')

    const oTransfer = oRows[0]
    c.eq(oTransfer.parsed?.before?.role, 'member', '原负责人转回 owner 前角色为 member')
    c.eq(oTransfer.parsed?.after?.role, 'owner', '原负责人转回 owner 后角色为 owner')
    c.eq(oTransfer.actor_id, fx.aId, '把 owner 转回原负责人的审计 actor 为当时的负责人甲')

    const bCreate = bRows.find((row) => row.action === 'create')
    c.eq(bCreate?.parsed?.after?.role, 'viewer', '乙被邀请时 after.role 为 viewer')
    c.eq(bCreate?.actor_id, fx.ownerId, '乙被邀请的审计 actor 为负责人')
    const bNewOwnerEdit = bRows.filter((row) => row.action === 'update' && row.parsed?.message === '变更项目成员角色' && row.actor_id === fx.aId)
    c.eq(bNewOwnerEdit.length, 2, '新负责人甲对乙的两次角色调整各记一条审计')
    c.eq(bNewOwnerEdit.map((row) => `${row.parsed?.before?.role}->${row.parsed?.after?.role}`).sort().join(','), 'member->viewer,viewer->member', '新负责人对乙的角色调整 before/after 精确')
    const bRestoredOwnerEdit = bRows.filter((row) => row.action === 'update' && row.parsed?.message === '变更项目成员角色' && row.actor_id === fx.ownerId)
    c.eq(bRestoredOwnerEdit.length, 2, '负责人恢复后对乙的两次角色调整各记一条审计')
    c.eq(bRestoredOwnerEdit.map((row) => `${row.parsed?.before?.role}->${row.parsed?.after?.role}`).sort().join(','), 'member->viewer,viewer->member', '负责人恢复后对乙的角色调整 before/after 精确')
    const bRemoval = bRows.find((row) => row.parsed?.message === '移除项目成员')
    c.eq(bRemoval?.parsed?.before?.role, 'viewer', '乙被移除前角色为 viewer')
    c.eq(bRemoval?.parsed?.after, null, '乙被移除后 after 为 null')

    // 最终成员状态：仅原负责人一人；AI 成员画像已清理。
    const finalMembers = q('SELECT pm.user_id AS userId, pm.role, u.type FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ?', [pid])
    c.eq(finalMembers.length, 1, '项目最终仅 1 位成员')
    c.eq(finalMembers[0]?.userId, fx.ownerId, '最终唯一成员为原负责人')
    c.eq(finalMembers[0]?.role, 'owner', '最终唯一成员角色为 owner')
    c.eq(finalMembers[0]?.type, 'human', '最终唯一成员为人类账号')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM project_agents WHERE project_id = ?', [pid])[0]?.n), 0, '项目最终无残留 AI 成员画像')
    c.eq(q('SELECT owner_id AS ownerId FROM projects WHERE id = ?', [pid])[0]?.ownerId, fx.ownerId, '项目 owner_id 指向最终唯一负责人')
    c.eq(Number(q('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', [fx.aId, fx.bId])[0]?.n), 2, '被移除的用户甲/乙账号仍保留在 users 表')

    // 全库不变量：每个项目恰好一位 owner，且与 projects.owner_id 一致。
    const noOwner = q("SELECT p.id FROM projects p WHERE NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.role = 'owner')")
    c.eq(noOwner.length, 0, '全库不存在没有 owner 成员的项目')
    const multiOwner = q("SELECT project_id FROM project_members WHERE role = 'owner' GROUP BY project_id HAVING COUNT(*) <> 1")
    c.eq(multiOwner.length, 0, '全库每个项目恰好一位 owner 成员')
    const mismatch = q("SELECT p.id FROM projects p JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = p.owner_id WHERE pm.role <> 'owner'")
    c.eq(mismatch.length, 0, '全库 projects.owner_id 指向的成员角色均为 owner')
    const agentAsOwner = q("SELECT pm.project_id FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.role = 'owner' AND u.type <> 'human'")
    c.eq(agentAsOwner.length, 0, '全库不存在 AI 账号担任项目负责人')
    c.note(`审计分布：甲 ${aRows.length} / 乙 ${bRows.length} / 丙 ${cRows.length} / 原负责人 ${oRows.length}`)
  })
}
