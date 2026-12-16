// FR-03 事项层级契约检查（HI-01～HI-03）：真实 Spring Boot + MySQL。
// 覆盖：父子 DTO / 列表 / 直系子事项与完成计数、权限、校验、环检测、移动子树与解除上级，
// 审计差异、CSV 上级列、备份 parent_id 以及恢复时的新主键重映射。
import {
  api,
  ctx,
  expectError,
  expectStatus,
  makeSession,
  runCheck,
} from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-03 事项层级与分解'
const ids = (list) => (Array.isArray(list) ? list.map((i) => i.id) : [])
const sorted = (list) => [...list].sort()

/** 原样发送备份文本，避免 JSON 重新格式化影响 checksum。 */
async function postRaw(session, pathname, text) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  if (session.cookie) headers.cookie = session.cookie
  const response = await fetch(`${ctx.apiBase}${pathname}`, {
    method: 'POST', headers, body: text, redirect: 'manual', signal: AbortSignal.timeout(25_000),
  })
  const raw = await response.text()
  let json = null
  try { json = raw ? JSON.parse(raw) : null } catch { json = null }
  return { status: response.status, text: raw, json }
}

export async function runHierarchyChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = {
    key: `HR${rnd}A`, key2: '', pid: '', pid2: '', stageId: '', stage2: '',
    u: {}, item: {}, backupText: '', backup: null, restored: null,
  }
  const db = { db: ctx.opts.dbName }
  const q = (sql, params = []) => mysqlQuery(sql, params, db)
  const n = (v) => Number(v ?? 0)

  const owner = makeSession('hierOwner')
  const member = makeSession('hierMember')
  const viewer = makeSession('hierViewer')
  const outsider = makeSession('hierOutsider')
  const restorer = makeSession('hierRestorer')

  const register = async (session, key, name, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_hr_${token}_${key}`,
      name,
      password: 'Hierarchy@12345',
      email: `hr_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  const newItem = async (c, key, title, extra = {}) => {
    const res = await api(owner, 'POST', '/items', {
      projectId: fx.pid,
      stageId: fx.stageId,
      title,
      type: 'task',
      ownerId: fx.u.owner?.id,
      acceptance: [{ text: '层级回归验收条件', done: false }],
      ...extra,
    })
    if (!expectStatus(c, res, 201, `创建事项 ${key}`)) return null
    fx.item[key] = res.json
    return res.json
  }

  const getItem = (session, key) => api(session, 'GET', `/items/${fx.item[key]?.id}`)
  const patchItem = (key, body, session = owner) => api(session, 'PATCH', `/items/${fx.item[key]?.id}`, body)
  const listItems = async (session, key = fx.key) => {
    const res = await api(session, 'GET', `/items?project=${encodeURIComponent(key)}&pageSize=100`)
    return { res, items: res.json?.items ?? [] }
  }
  const find = (items, key) => items.find((it) => it.id === fx.item[key]?.id)
  const auditRows = (item) => q(
    "SELECT action, detail FROM audit_log WHERE target_type = 'item' AND target_id = ? ORDER BY created_at ASC, id ASC",
    [item?.id],
  )

  // ───────────────────────── HI-01：创建、读模型与权限 ─────────────────────────
  await runCheck(G, 'HI-01', '父子事项创建与读模型：parent/children 直接引用、跨层不扁平化、列表/详情/成员可见、创建审计记录 parentId', async (c) => {
    for (const [session, key, name] of [
      [owner, 'owner', `层级负责人-${suffix}`],
      [member, 'member', `层级成员-${suffix}`],
      [viewer, 'viewer', `层级只读-${suffix}`],
      [outsider, 'outsider', `层级外部-${suffix}`],
    ]) {
      fx.u[key] = await register(session, key, name, c)
      if (!fx.u[key]) return
    }
    const pr = await api(owner, 'POST', '/projects', {
      name: `事项层级回归 ${suffix}`, goal: '验证 FR-03 事项分解与归属关系', key: fx.key,
    })
    if (!expectStatus(c, pr, 201, '创建层级项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[fx.u.member, 'member'], [fx.u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取项目阶段')) return
    fx.stageId = st.json?.items?.[0]?.id ?? ''
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    // A ← B ← C；A ← D；E 为另一棵根。
    if (!(await newItem(c, 'A', `A 根事项-${suffix}`, { type: 'decision', status: 'doing' }))) return
    if (!(await newItem(c, 'B', `B 子事项-${suffix}`, { parentId: fx.item.A.id, type: 'milestone' }))) return
    if (!(await newItem(c, 'C', `C 孙事项-${suffix}`, { parentId: fx.item.B.id }))) return
    if (!(await newItem(c, 'D', `D 子事项-${suffix}`, { parentId: fx.item.A.id }))) return
    if (!(await newItem(c, 'E', `E 独立根-${suffix}`))) return

    const a = fx.item.A
    const b = fx.item.B
    const cItem = fx.item.C
    // 创建响应是创建瞬间的快照（此时尚无下级）；层级读模型用重新读取的 DTO 验证。
    const freshA = (await getItem(owner, 'A')).json ?? {}
    const freshB = (await getItem(owner, 'B')).json ?? {}
    c.eq(a.parentId, null, 'A.parentId=null')
    c.eq(a.parent, null, 'A.parent=null')
    c.eq(sorted(ids(freshA.children)).join(','), sorted([b.id, fx.item.D.id]).join(','), 'A.children 仅直接子事项 B、D，不含孙事项 C')
    c.eq(freshA.children?.find((x) => x.id === b.id)?.code, b.code, 'A.children 项含 B 的编号')
    c.eq(b.parentId, a.id, 'B.parentId')
    c.eq(b.parent?.id, a.id, 'B.parent.id')
    c.eq(b.parent?.code, a.code, 'B.parent.code')
    c.eq(b.parent?.title, a.title, 'B.parent.title')
    c.eq(b.parent?.status, 'doing', 'B.parent.status 随 A')
    c.eq(b.parent?.type, 'decision', 'B.parent.type 随 A')
    c.eq(ids(freshB.children).join(','), cItem.id, 'B.children=[C]')
    c.eq(cItem.parentId, b.id, 'C.parentId=B')
    c.eq(cItem.parent?.id, b.id, 'C.parent.id=B')
    c.eq(freshA.children?.length, 2, 'A.children 为数组且恰有 2 项')
    c.eq((await getItem(owner, 'C')).json?.children?.length, 0, 'C.children 为空数组')
    c.eq(fx.item.E.parentId, null, 'E 为顶层')
    c.eq((await getItem(owner, 'E')).json?.children?.length, 0, 'E 无子事项')

    const detail = await getItem(viewer, 'A')
    if (expectStatus(c, detail, 200, '只读成员读取 A 详情')) {
      c.eq(sorted(ids(detail.json?.children)).join(','), sorted([b.id, fx.item.D.id]).join(','), '详情接口返回 A 的直接子事项')
      c.eq(detail.json?.parent, null, '详情 A.parent=null')
    }
    const detailB = await getItem(owner, 'B')
    if (expectStatus(c, detailB, 200, '读取 B 详情')) {
      c.eq(detailB.json?.parent?.id, a.id, '详情 B.parent.id')
      c.eq(ids(detailB.json?.children).join(','), cItem.id, '详情 B.children=[C]')
    }
    expectError(c, await getItem(outsider, 'A'), 403, 'forbidden', '非成员读取 A 详情')

    const { res: lres, items } = await listItems(owner)
    if (expectStatus(c, lres, 200, '列表读取层级项目')) {
      c.eq(items.length, 5, '列表返回全部 5 个事项（层级不改变事项数量）')
      c.eq(sorted(ids(find(items, 'A')?.children)).join(','), sorted([b.id, fx.item.D.id]).join(','), '列表 A.children')
      c.eq(find(items, 'B')?.parentId, a.id, '列表 B.parentId')
      c.eq(find(items, 'B')?.parent?.code, a.code, '列表 B.parent.code')
      c.eq(ids(find(items, 'B')?.children).join(','), cItem.id, '列表 B.children')
      c.eq(find(items, 'E')?.parentId, null, '列表 E.parentId=null')
      c.eq(sorted(ids(find(items, 'A')?.downstream ?? [])).length, 0, '层级关系不会伪造依赖 downstream')
    }

    const audits = auditRows(a)
    const createA = audits.find((r) => r.action === 'create')
    const createB = auditRows(b).find((r) => r.action === 'create')
    const createC = auditRows(cItem).find((r) => r.action === 'create')
    const auditA = JSON.parse(createA?.detail ?? '{}')
    const auditB = JSON.parse(createB?.detail ?? '{}')
    const auditC = JSON.parse(createC?.detail ?? '{}')
    c.eq(auditA?.after?.parentId, null, '审计 A create after.parentId=null')
    c.eq(auditB?.after?.parentId, a.id, '审计 B create after.parentId=A')
    c.eq(auditC?.after?.parentId, b.id, '审计 C create after.parentId=B')

    // 更新父事项的公共字段后，子事项 DTO 的 parent 引用应实时反映最新值。
    if (expectStatus(c, await patchItem('A', { title: `A 根事项已更名-${suffix}`, status: 'review' }), 200, '更新 A 标题/状态')) {
      const bAfter = await getItem(owner, 'B')
      c.eq(bAfter.json?.parent?.title, `A 根事项已更名-${suffix}`, 'B.parent.title 实时更新')
      c.eq(bAfter.json?.parent?.status, 'review', 'B.parent.status 实时更新')
    }
    c.note(`项目 ${fx.key}：用户 4；事项 5（A→B→C、A→D、独立 E）；创建审计 parentId 与 DTO 匹配；A 更名后 B.parent 同步`)
  })

  // ───────────────────────── HI-02：权限、校验、环与移动 ─────────────────────────
  await runCheck(G, 'HI-02', '层级约束与权限：自环/后代环 409、跨项目/不存在/空串 400、只读拒绝、成员可建子事项、移动子树/解除上级并审计', async (c) => {
    const a = fx.item.A
    const b = fx.item.B
    const cItem = fx.item.C
    const d = fx.item.D
    const e = fx.item.E
    if (!a?.id || !b?.id || !cItem?.id || !d?.id || !e?.id) { c.fail('HI-01 夹具未就绪'); return }
    const beforeAudit = n(auditRows(b).length)
    const beforeCount = n(q('SELECT COUNT(*) AS n FROM items WHERE project_id = ?', [fx.pid])[0]?.n)

    // 自环、直接后代、跨层后代环均拒绝；原值保持不变。
    expectError(c, await patchItem('B', { parentId: b.id }), 409, 'hierarchy_cycle', 'B 挂到自己')
    expectError(c, await patchItem('A', { parentId: cItem.id }), 409, 'hierarchy_cycle', 'A 挂到孙事项 C')
    expectError(c, await patchItem('A', { parentId: d.id }), 409, 'hierarchy_cycle', 'A 挂到子事项 D')
    const stillB = await getItem(owner, 'B')
    c.eq(stillB.json?.parentId, a.id, '非法环请求后 B.parentId 未变')
    const stillA = await getItem(owner, 'A')
    c.eq(stillA.json?.parentId, null, '非法环请求后 A.parentId 未变')
    c.eq(n(auditRows(b).length), beforeAudit, '非法环请求不新增 B 审计')

    // 结构完整性：不存在、跨项目、空串、超长。
    expectError(c, await patchItem('B', { parentId: 'item_not_exists_' + suffix }), 400, 'validation_error', 'PATCH 不存在的上级')
    expectError(c, await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: `非法上级新建-${suffix}`, type: 'task',
      ownerId: fx.u.owner.id, acceptance: [{ text: '不会创建', done: false }], parentId: 'item_not_exists_' + suffix,
    }), 400, 'validation_error', 'POST 不存在的上级')
    expectError(c, await patchItem('B', { parentId: '' }), 400, 'validation_error', 'PATCH parentId 空串')
    expectError(c, await patchItem('B', { parentId: 'x'.repeat(65) }), 400, 'validation_error', 'PATCH parentId 超过 64 字符')
    const badEmpty = await patchItem('B', { parentId: '' })
    c.ok(Array.isArray(badEmpty.json?.error?.details) && badEmpty.json.error.details.some((x) => x.path === 'parentId'), '空串校验错误 details.path=parentId')

    if (!fx.pid2) {
      const pr2 = await api(outsider, 'POST', '/projects', {
        name: `层级跨项目-${suffix}`, goal: '验证跨项目上级拒绝', key: `HS${rnd}B`,
      })
      if (expectStatus(c, pr2, 201, '外部用户创建第二项目')) fx.pid2 = pr2.json?.id ?? ''
      if (fx.pid2) {
        const st2 = await api(outsider, 'GET', `/projects/${fx.pid2}/stages`)
        if (expectStatus(c, st2, 200, '读取第二项目阶段')) fx.stage2 = st2.json?.items?.[0]?.id ?? ''
      }
    }
    if (fx.pid2 && fx.stage2) {
      const other = await api(outsider, 'POST', '/items', {
        projectId: fx.pid2, stageId: fx.stage2, title: `外项目事项-${suffix}`, type: 'task',
        ownerId: fx.u.outsider.id, acceptance: [{ text: '另一项目', done: false }],
      })
      if (expectStatus(c, other, 201, '创建第二项目事项')) {
        expectError(c, await patchItem('B', { parentId: other.json.id }), 400, 'validation_error', 'B 挂到其他项目事项')
        expectError(c, await api(owner, 'POST', '/items', {
          projectId: fx.pid, stageId: fx.stageId, title: `跨项目上级新建-${suffix}`, type: 'task',
          ownerId: fx.u.owner.id, acceptance: [{ text: '不会创建', done: false }], parentId: other.json.id,
        }), 400, 'validation_error', 'POST 跨项目 parentId')
        const crossMsg = (await patchItem('B', { parentId: other.json.id }))?.json?.error?.message ?? ''
        c.ok(crossMsg.includes('同一项目'), `跨项目错误信息可读：${crossMsg}`)
        const otherAfter = await api(outsider, 'GET', `/items/${other.json.id}`)
        c.eq(otherAfter.json?.children?.length, 0, '跨项目挂接未污染另一项目事项')
      }
    }
    c.eq(n(q('SELECT COUNT(*) AS n FROM items WHERE project_id = ?', [fx.pid])[0]?.n), beforeCount, '被拒绝的创建/挂接未新增事项')
    const unchangedB = await getItem(owner, 'B')
    c.eq(unchangedB.json?.parentId, a.id, '被拒绝的修改后 B.parentId 仍为 A')

    // 角色权限：只读成员不可写；普通成员可创建子事项；非成员不可读。
    expectError(c, await api(viewer, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: `只读尝试新建-${suffix}`, type: 'task',
      ownerId: fx.u.member.id, acceptance: [{ text: '只读不可写', done: false }], parentId: e.id,
    }), 403, 'forbidden', '只读成员新建子事项')
    expectError(c, await patchItem('B', { parentId: null }, viewer), 403, 'forbidden', '只读成员修改上级')
    expectError(c, await getItem(outsider, 'A'), 403, 'forbidden', '非成员读取 A')

    const memberChild = await api(member, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: `F 成员创建子事项-${suffix}`, type: 'task',
      ownerId: fx.u.member.id, acceptance: [{ text: '成员可分解事项', done: false }], parentId: e.id,
    })
    if (expectStatus(c, memberChild, 201, '普通成员为 E 创建子事项 F')) {
      fx.item.F = memberChild.json
      c.eq(memberChild.json.parentId, e.id, 'F.parentId=E')
      const eAfter = await getItem(viewer, 'E')
      c.eq(ids(eAfter.json?.children).join(','), fx.item.F.id, 'E.children 含成员新建 F')
      const fAudit = JSON.parse(auditRows(fx.item.F).find((r) => r.action === 'create')?.detail ?? '{}')
      c.eq(fAudit?.after?.parentId, e.id, '成员创建 F 审计 after.parentId=E')
    }

    // 合法移动：先把 B 子树（含 C）从 A 挪到 D 下；A 仍保留 D；C 跟随 B（parentId 不变）。
    if (expectStatus(c, await patchItem('B', { parentId: d.id }), 200, '把 B 子树移动到 D 下')) {
      const movedB = await getItem(owner, 'B')
      const movedD = await getItem(owner, 'D')
      const movedA = await getItem(owner, 'A')
      const movedC = await getItem(owner, 'C')
      c.eq(movedB.json?.parentId, d.id, '移动后 B.parentId=D')
      c.eq(movedB.json?.parent?.code, d.code, '移动后 B.parent.code=D')
      c.eq(ids(movedD.json?.children).join(','), b.id, '移动后 D.children=[B]')
      c.eq(sorted(ids(movedA.json?.children)).join(','), d.id, '移动后 A.children 仅剩 D')
      c.eq(movedC.json?.parentId, b.id, '孙事项 C 随 B 子树移动（parentId 仍为 B）')
      c.eq(ids(movedB.json?.children).join(','), cItem.id, '移动后 B.children 仍为 [C]')
      const updates = auditRows(b).filter((r) => r.action === 'update')
      const lastUpdate = JSON.parse(updates.at(-1)?.detail ?? '{}')
      c.eq(lastUpdate?.before?.parentId, a.id, '移动审计 before.parentId=A')
      c.eq(lastUpdate?.after?.parentId, d.id, '移动审计 after.parentId=D')
    }

    // 解除 B 的上级（传 null 或空串语义需明确）：仅 null 清空；成功后又可挂回 A。
    if (expectStatus(c, await patchItem('B', { parentId: null }), 200, '解除 B 的上级（parentId:null）')) {
      const clearedB = await getItem(owner, 'B')
      c.eq(clearedB.json?.parentId, null, '解除后 B.parentId=null')
      c.eq(clearedB.json?.parent, null, '解除后 B.parent=null')
      c.eq(ids(clearedB.json?.children).join(','), cItem.id, '解除后 B 仍保留子事项 C')
      const dAfter = await getItem(owner, 'D')
      c.eq(dAfter.json?.children?.length, 0, '解除后 D.children 为空')
    }
    if (expectStatus(c, await patchItem('B', { parentId: a.id }), 200, '挂回 B → A')) {
      const backB = await getItem(owner, 'B')
      c.eq(backB.json?.parentId, a.id, '挂回后 B.parentId=A')
    }
    // 未带 parentId 的普通更新不得清空已有层级。
    const titleOnly = await patchItem('C', { title: `C 孙事项更名-${suffix}` })
    if (expectStatus(c, titleOnly, 200, '只更新 C 的标题')) c.eq(titleOnly.json?.parentId, b.id, 'PATCH 未带 parentId 不影响原上级')
    c.note('环/不存在/跨项目/空串/超长均拒绝且无副作用；只读 403、成员可创建 F；B 子树 A→D→(解绑)→A 全链路 parent 引用与审计 before/after 正确')
  })

  // ───────────────────────── HI-03：导出、备份、恢复与数据库约束 ─────────────────────────
  await runCheck(G, 'HI-03', '层级可携带：CSV 上级列、备份含 parent_id、恢复后按新主键重映射且不引用旧 ID；数据/迁移约束正确', async (c) => {
    const a = fx.item.A
    const b = fx.item.B
    const cItem = fx.item.C
    const d = fx.item.D
    const f = fx.item.F
    if (!a?.id || !b?.id || !cItem?.id || !d?.id || !f?.id) { c.fail('HI-02 夹具未就绪'); return }

    // 规范化最终层级：A←B←C；A←D；E←F 且 E 为顶层。
    if (expectStatus(c, await patchItem('B', { parentId: a.id }), 200, '整理最终层级 B→A')) {
      const curB = await getItem(owner, 'B')
      c.eq(curB.json?.parentId, a.id, '最终层级 B.parentId=A')
    }

    const csv = await api(owner, 'GET', `/projects/${fx.pid}/export?format=csv`)
    if (expectStatus(c, csv, 200, 'CSV 导出层级项目')) {
      const lines = String(csv.text ?? '').trim().split(/\r?\n/)
      c.eq(lines[0]?.split(',').at(-1), '上级事项', 'CSV 末列为上级事项')
      const rowOf = (it) => lines.find((l) => l.startsWith(`${it.code},`)) ?? ''
      c.ok(rowOf(b).endsWith(`,${a.code}`), 'CSV B 行末列为 A.code')
      c.ok(rowOf(cItem).endsWith(`,${b.code}`), 'CSV C 行末列为 B.code')
      c.ok(rowOf(d).endsWith(`,${a.code}`), 'CSV D 行末列为 A.code')
      c.ok(rowOf(f).endsWith(`,${fx.item.E.code}`), 'CSV F 行末列为 E.code')
      c.ok(rowOf(a).endsWith(','), 'CSV A 顶层行末列为空')
      c.eq(lines.length, 7, 'CSV 标题行 + 6 事项行')
    }

    const exp = await api(owner, 'GET', `/projects/${fx.pid}/export?format=json`)
    if (expectStatus(c, exp, 200, 'JSON 导出层级项目')) {
      const rawB = (exp.json?.data?.items ?? []).find((it) => it.id === b.id)
      c.eq(rawB?.parent_id, a.id, 'JSON 导出 B 行含 parent_id=A')
    }

    const bk = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, bk, 200, 'owner 下载层级备份')) {
      fx.backup = bk.json
      fx.backupText = bk.text
      const rawItems = bk.json?.data?.items ?? []
      const rawB = rawItems.find((it) => it.id === b.id)
      const rawC = rawItems.find((it) => it.id === cItem.id)
      const rawA = rawItems.find((it) => it.id === a.id)
      c.eq(rawB?.parent_id, a.id, 'backup.data.items B.parent_id=A')
      c.eq(rawC?.parent_id, b.id, 'backup.data.items C.parent_id=B')
      c.eq(rawA?.parent_id, null, 'backup.data.items A.parent_id=null')
      c.eq(rawItems.length, 6, '备份含 6 个事项')
    }

    if (fx.backupText) {
      fx.u.restorer = await register(restorer, 'restorer', `层级恢复员-${suffix}`, c)
      if (fx.u.restorer) {
        const res = await postRaw(restorer, '/projects/restore', fx.backupText)
        if (expectStatus(c, res, 201, 'POST /projects/restore 层级备份')) {
          const newPr = res.json?.project
          fx.restored = newPr
          const newId = newPr?.id
          const newKey = newPr?.key
          if (c.ok(typeof newId === 'string' && newId.length > 0 && typeof newKey === 'string' && newKey.length > 0, '恢复返回新项目 id/key')) {
            c.ok(newId !== fx.pid && newKey !== fx.key, '恢复项目使用新的 id/key')
            const list = await listItems(restorer, newKey)
            if (expectStatus(c, list.res, 200, '恢复后读取事项列表')) {
              c.eq(list.items.length, 6, '恢复后事项数量 6')
              const rByTitle = (title) => list.items.find((it) => it.title === title)
              const rA = list.items.find((it) => it.code.endsWith('-0001') || it.title === a.title)
              // 恢复按原顺序重建，并且代码前缀来自新 key；用标题定位最稳。
              const rB = rByTitle(`B 子事项-${suffix}`)
              const rC = list.items.find((it) => it.title.startsWith(`C 孙事项`))
              const rD = rByTitle(`D 子事项-${suffix}`)
              const rE = rByTitle(`E 独立根-${suffix}`)
              const rF = rByTitle(`F 成员创建子事项-${suffix}`)
              if (c.ok(Boolean(rA && rB && rC && rD && rE && rF), '恢复后按标题定位到 6 个事项')) {
                const oldIds = new Set([a.id, b.id, cItem.id, d.id, fx.item.E.id, f.id])
                c.ok([rA, rB, rC, rD, rE, rF].every((it) => !oldIds.has(it.id) && it.id !== rA.id || it === rA), '恢复事项使用新主键')
                c.eq(rB.parentId, rA.id, '恢复后 B.parentId 重映射到新 A')
                c.eq(rC.parentId, rB.id, '恢复后 C.parentId 重映射到新 B')
                c.eq(rD.parentId, rA.id, '恢复后 D.parentId 重映射到新 A')
                c.eq(rF.parentId, rE.id, '恢复后 F.parentId 重映射到新 E')
                c.eq(rA.parentId, null, '恢复后 A.parentId=null')
                c.eq(rA.parent, null, '恢复后 A.parent=null')
                c.eq(rB.parent?.id, rA.id, '恢复后 B.parent.id=新 A')
                c.eq(rB.parent?.code, rA.code, '恢复后 B.parent.code=新 A.code')
                c.eq(sorted(ids(rA.children)).join(','), sorted([rB.id, rD.id]).join(','), '恢复后 A.children=[B,D]')
                c.eq(ids(rB.children).join(','), rC.id, '恢复后 B.children=[C]')
                c.eq(rC.children?.length, 0, '恢复后 C 无子事项')
                c.eq(rA.code.startsWith(`${newKey}-`), true, '恢复后编号前缀为新项目 key')
                const srcB = await getItem(owner, 'B')
                c.eq(srcB.json?.parentId, a.id, '恢复不会改动源项目 B.parentId')
                const mapped = q('SELECT COUNT(*) AS n FROM items WHERE project_id = ? AND parent_id IS NOT NULL', [newId])
                c.eq(n(mapped[0]?.n), 4, 'DB：恢复项目恰有 4 条非空 parent_id')
                c.eq(n(q('SELECT COUNT(*) AS n FROM items WHERE project_id = ? AND parent_id IN (?, ?, ?)', [newId, a.id, b.id, cItem.id])[0]?.n), 0, 'DB：恢复项目 parent_id 不引用源项目旧 ID')
              }
            }
          }
        }
      }
    }

    // 迁移约束：列与自引用 SET NULL 外键。
    const fk = q("SELECT DELETE_RULE AS rule FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'items' AND CONSTRAINT_NAME = 'fk_items_parent'")[0]
    c.eq(fk?.rule, 'SET NULL', 'items.fk_items_parent 为 ON DELETE SET NULL')
    const col = q("SELECT IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'items' AND COLUMN_NAME = 'parent_id'")[0]
    c.eq(col?.nullable, 'YES', 'items.parent_id 可空')
    c.eq(n(col?.len), 64, 'items.parent_id 长度 64')
    c.note(`CSV 6 行上级列正确；备份含 parent_id；恢复为新项目 ${fx.restored?.key ?? '—'}，4 条父子边按新主键重映射且不引用旧 ID；FK SET NULL`)
  })
}
