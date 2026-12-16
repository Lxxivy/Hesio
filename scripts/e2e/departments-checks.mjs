// FR-13 / UC-09 部门承接与部门内指派契约检查（DP-01～DP-05）：真实 Spring Boot + MySQL。
// 覆盖：部门配置与校验/权限、owner 承接父事项并改派经理、部门子事项指派与越权拒绝审计、
// 通知与负责人变更、任职调整后的历史快照与删除保护、归档只读及数据库不变量。
import { addResult, api, ctx, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-13 部门承接与指派'
const sorted = (list) => [...list].sort()
const ids = (list) => (Array.isArray(list) ? list.map((x) => x.id) : [])
const has = (c, value, part, label) => c.ok(String(value ?? '').includes(part), label)

export async function runDepartmentsChecks() {
  const dbName = ctx.opts?.dbName
  if (!dbName) {
    addResult(G, 'DP-00', '部门承接与指派契约检查', null, '未提供测试数据库连接（--local 模式动态生成），跳过数据库级部门契约检查')
    return
  }
  const db = { db: dbName }
  const q = (sql, params = []) => mysqlQuery(sql, params, db)
  const n = (v) => Number(v ?? 0)
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-3).toUpperCase().padEnd(3, 'X')
  const fx = {
    pid: '', key: `DP${rnd}`, stageId: '', u: {}, agents: {}, dept: {}, item: {}, undertaking: null, assignment: {},
    notesBefore: {}, archiveTally: {},
  }

  const owner = makeSession('deptOwner')
  const member = makeSession('deptMember')
  const viewer = makeSession('deptViewer')
  const outsider = makeSession('deptOutsider')

  const register = async (session, key, label, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_dp_${token}_${key}`,
      name: label,
      password: 'Department@12345',
      email: `dp_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  const createAgent = async (c, key, name, roleTitle, accessScope = 'project') => {
    const res = await api(owner, 'POST', `/projects/${fx.pid}/agents`, {
      name, roleTitle, responsibilities: `部门协作回归职责-${key}`,
      capabilities: ['计划协同'], tools: ['summarize_discussion'], accessScope,
    })
    if (!expectStatus(c, res, 201, `创建 AI 成员 ${key}`)) return null
    return res.json
  }

  const getDept = async (session, id) => api(session, 'GET', `/projects/${fx.pid}/departments`).then((r) => (r.json?.items ?? []).find((d) => d.id === id))
  const listUndertakings = (session = owner) => api(session, 'GET', `/projects/${fx.pid}/department-undertakings`)
  const auditRows = (targetType, targetId) => q(
    'SELECT actor_id, actor_name, action, target_type, target_id, target_label, detail FROM audit_log WHERE project_id = ? AND target_type = ? AND target_id = ? ORDER BY created_at ASC, id ASC',
    [fx.pid, targetType, targetId],
  )

  const makeItem = async (c, key, title, extra = {}) => {
    const res = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title, type: 'task', ownerId: fx.u.owner.id,
      acceptance: [{ text: '部门承接回归验收条件', done: false }], ...extra,
    })
    if (!expectStatus(c, res, 201, `创建事项 ${key}`)) return null
    fx.item[key] = res.json
    return res.json
  }

  // ───────────────────────── DP-01：部门配置、校验与审计 ─────────────────────────
  await runCheck(G, 'DP-01', '部门配置：仅 owner 可增改删，校验经理/执行成员与重名，经理调岗不与执行成员重叠，审计留痕', async (c) => {
    for (const [session, key, label] of [
      [owner, 'owner', `部门负责人-${suffix}`], [member, 'member', `部门成员-${suffix}`],
      [viewer, 'viewer', `部门观察者-${suffix}`], [outsider, 'outsider', `部门外部人-${suffix}`],
    ]) {
      fx.u[key] = await register(session, key, label, c)
      if (!fx.u[key]) return
    }
    const project = await api(owner, 'POST', '/projects', {
      name: `部门承接回归 ${suffix}`, goal: '验证部门配置、承接与子事项指派闭环', key: fx.key,
    })
    if (!expectStatus(c, project, 201, '创建部门承接测试项目')) return
    fx.pid = project.json?.id ?? ''
    for (const [user, role] of [[fx.u.member, 'member'], [fx.u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `加入 ${role}`)) return
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, stages, 200, '读取阶段')) return
    fx.stageId = stages.json?.items?.[0]?.id ?? ''
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    fx.agents.mgrA = await createAgent(c, 'mgrA', `研发经理-${suffix}`, '研发经理')
    fx.agents.execA1 = await createAgent(c, 'execA1', `研发执行甲-${suffix}`, '执行工程师')
    fx.agents.execA2 = await createAgent(c, 'execA2', `研发执行乙-${suffix}`, '测试工程师')
    fx.agents.mgrB = await createAgent(c, 'mgrB', `质量经理-${suffix}`, '质量经理')
    fx.agents.execB = await createAgent(c, 'execB', `质量执行-${suffix}`, '质量专员')
    fx.agents.readonly = await createAgent(c, 'readonly', `只读顾问-${suffix}`, '观察顾问', 'readonly')
    if (!Object.values(fx.agents).every(Boolean)) return

    // 写权限边界：普通成员与只读成员均不能配置部门；外部人连读取也被拒绝。
    expectError(c, await api(member, 'POST', `/projects/${fx.pid}/departments`, { name: '越权部门', managerAgentId: fx.agents.mgrA.id }), 403, 'forbidden', 'member 不能新增部门')
    expectError(c, await api(viewer, 'POST', `/projects/${fx.pid}/departments`, { name: '越权部门', managerAgentId: fx.agents.mgrA.id }), 403, 'forbidden', 'viewer 不能新增部门')
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/departments`), 403, 'forbidden', '非成员不能读取部门')
    expectStatus(c, await api(viewer, 'GET', `/projects/${fx.pid}/departments`), 200, '只读成员可读取部门')

    // 缺字段、空名、非 AI 经理、只读经理、跨角色执行成员均应被参数/权限校验拒绝。
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, {}), 400, 'validation_error', '缺名称/经理')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: '   ', managerAgentId: fx.agents.mgrA.id }), 400, 'validation_error', '空白部门名')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `非AI经理部门-${suffix}`, managerAgentId: fx.u.member.id }), 400, 'invalid_department_manager', '人类成员不能任 AI 部门经理')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `只读经理部门-${suffix}`, managerAgentId: fx.agents.readonly.id }), 403, 'agent_scope_denied', 'readonly AI 不能任部门经理')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `人类执行部门-${suffix}`, managerAgentId: fx.agents.mgrA.id, memberIds: [fx.u.owner.id] }), 400, 'invalid_department_member', '人类成员不能任部门执行成员')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `不存在执行部门-${suffix}`, managerAgentId: fx.agents.mgrA.id, memberIds: ['u-not-exist'] }), 400, 'invalid_department_member', '不存在账号不能任执行成员')

    const a = await api(owner, 'POST', `/projects/${fx.pid}/departments`, {
      name: `产品研发部-${suffix}`, description: '负责核心交付与研发联调',
      managerAgentId: fx.agents.mgrA.id, memberIds: [fx.agents.execA1.id, fx.agents.mgrA.id, fx.agents.execA2.id, fx.agents.execA1.id],
    })
    if (!expectStatus(c, a, 201, 'owner 新增研发部门')) return
    fx.dept.A = a.json
    c.ok(String(fx.dept.A?.id ?? '').startsWith('dept_'), '部门 id 使用 dept_ 前缀')
    c.eq(fx.dept.A?.projectId, fx.pid, '部门 projectId')
    c.eq(fx.dept.A?.name, `产品研发部-${suffix}`, '部门名已保存')
    c.eq(fx.dept.A?.description, '负责核心交付与研发联调', '部门说明已保存')
    c.eq(fx.dept.A?.managerAgentId, fx.agents.mgrA.id, '部门经理 id')
    c.eq(fx.dept.A?.manager?.id, fx.agents.mgrA.id, 'manager.id')
    c.eq(fx.dept.A?.manager?.name, fx.agents.mgrA.name, 'manager.name')
    c.eq(fx.dept.A?.manager?.roleTitle, '研发经理', 'manager.roleTitle 取 AI 成员岗位')
    c.eq(sorted(fx.dept.A?.memberIds ?? []).join(','), sorted([fx.agents.execA1.id, fx.agents.execA2.id]).join(','), '执行成员去重且排除经理')
    c.eq(fx.dept.A?.memberCount, 2, 'memberCount=2')
    c.eq(fx.dept.A?.undertakingCount, 0, '新部门承接数=0')
    c.eq(fx.dept.A?.members?.find((m) => m.id === fx.agents.execA1.id)?.name, fx.agents.execA1.name, '成员引用含姓名')
    c.ok(typeof fx.dept.A?.createdAt === 'string' && fx.dept.A.createdAt.length > 10, '部门 createdAt 已生成')

    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `产品研发部-${suffix}`, managerAgentId: fx.agents.mgrB.id }), 409, 'department_name_exists', '项目内重名部门被拒绝')

    const b = await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `质量保障部-${suffix}`, managerAgentId: fx.agents.mgrB.id, memberIds: [fx.agents.execB.id] })
    if (!expectStatus(c, b, 201, '新增质量部门')) return
    fx.dept.B = b.json
    const cc = await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `临时筹备组-${suffix}`, managerAgentId: fx.agents.mgrB.id })
    if (!expectStatus(c, cc, 201, '新增临时部门')) return
    fx.dept.C = cc.json

    const list = await api(viewer, 'GET', `/projects/${fx.pid}/departments`)
    if (expectStatus(c, list, 200, 'viewer 读取部门列表')) {
      c.eq((list.json?.items ?? []).length, 3, '项目内 3 个部门')
      c.includes((list.json?.items ?? []).map((d) => d.id), fx.dept.A.id, '部门列表包含研发部')
    }

    // 编辑权限/重名/字段；只改说明不改变经理与执行成员。
    expectError(c, await api(member, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { description: '越权编辑' }), 403, 'forbidden', 'member 不能编辑部门')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { name: `质量保障部-${suffix}` }), 409, 'department_name_exists', '改为重名部门被拒绝')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}/departments/dept_missing_${suffix}`, { name: '不存在' }), 404, 'department_not_found', '编辑不存在部门 404')
    const upd = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { description: '负责核心交付、联调与发布' })
    if (expectStatus(c, upd, 200, 'owner 更新部门说明')) {
      c.eq(upd.json?.description, '负责核心交付、联调与发布', '部门说明已更新')
      c.eq(upd.json?.managerAgentId, fx.agents.mgrA.id, '未提交经理时保留原经理')
      c.eq(sorted(upd.json?.memberIds ?? []).join(','), sorted([fx.agents.execA1.id, fx.agents.execA2.id]).join(','), '未提交成员时保留原成员')
      fx.dept.A = upd.json
    }

    // 经理调岗：execB 原为质量部执行成员；仅提交 managerAgentId 时必须从执行成员中移除，不能双重身份。
    const rb = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.B.id}`, { managerAgentId: fx.agents.execB.id })
    if (expectStatus(c, rb, 200, '质量部经理改为原执行成员 execB')) {
      c.eq(rb.json?.managerAgentId, fx.agents.execB.id, '质量部经理已改为 execB')
      c.eq(rb.json?.manager?.name, fx.agents.execB.name, '质量部 manager 引用同步')
      c.eq((rb.json?.memberIds ?? []).includes(fx.agents.execB.id), false, '新经理不重复列为执行成员')
      c.eq(rb.json?.memberCount, 0, '质量部执行成员为空（原唯一成员已升任经理）')
      fx.dept.B = rb.json
    }
    // 改回 mgrB 为经理、execB 为执行成员，供后续跨部门拒绝用例使用。
    const rb2 = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.B.id}`, { managerAgentId: fx.agents.mgrB.id, memberIds: [fx.agents.execB.id] })
    if (expectStatus(c, rb2, 200, '恢复质量部经理与执行成员')) fx.dept.B = rb2.json
    const rb3 = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.B.id}`, { managerAgentId: fx.agents.execB.id, memberIds: [fx.agents.execB.id] })
    if (expectStatus(c, rb3, 200, '经理与执行成员同时提交同一人')) {
      c.eq(rb3.json?.memberIds?.length, 0, '同时提交的重复经理不进入执行成员')
      c.eq(rb3.json?.memberCount, 0, '经理与执行成员同时提交同一人时成员计数为 0')
      fx.dept.B = rb3.json
    }
    const rb4 = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.B.id}`, { managerAgentId: fx.agents.mgrB.id, memberIds: [fx.agents.execB.id] })
    if (expectStatus(c, rb4, 200, '质量部恢复为 mgrB+execB')) fx.dept.B = rb4.json

    // 未被引用的部门可以删除；删除后读列表不可见。
    expectError(c, await api(member, 'DELETE', `/projects/${fx.pid}/departments/${fx.dept.C.id}`), 403, 'forbidden', 'member 不能删除部门')
    const del = await api(owner, 'DELETE', `/projects/${fx.pid}/departments/${fx.dept.C.id}`)
    if (expectStatus(c, del, 200, 'owner 删除未使用部门')) {
      c.eq(del.json?.ok, true, '删除返回 ok=true')
      c.eq(del.json?.id, fx.dept.C.id, '删除返回部门 id')
    }
    expectStatus(c, await api(owner, 'GET', `/projects/${fx.pid}/departments`), 200, 'owner 读取部门列表')
    const afterDel = await getDept(viewer, fx.dept.C.id)
    c.eq(afterDel, undefined, '已删除部门不在列表')
    c.eq((await getDept(viewer, fx.dept.B.id))?.managerAgentId, fx.agents.mgrB.id, '质量部配置保持')

    // 数据库行 + 审计：create×3、update×6（A 说明 + B 4 次 + 可能），delete×1；重点核对动作与明细。
    const rows = q('SELECT id, name, manager_agent_id FROM project_departments WHERE project_id = ? ORDER BY id', [fx.pid])
    c.eq(rows.length, 2, 'DB：project_departments 剩 2 行')
    const members = q('SELECT dm.department_id AS dept, dm.agent_id AS agent FROM department_members dm JOIN project_departments d ON d.id = dm.department_id WHERE d.project_id = ? ORDER BY dm.department_id, dm.agent_id', [fx.pid])
    c.eq(members.filter((m) => m.dept === fx.dept.A.id).length, 2, 'DB：研发部 department_members 2 条')
    c.eq(members.filter((m) => m.agent === fx.agents.mgrA.id).length, 0, 'DB：研发经理不在执行成员表')
    const dAudit = q("SELECT action, target_id, detail, target_label FROM audit_log WHERE project_id = ? AND target_type = 'department' ORDER BY created_at, id", [fx.pid])
    c.eq(dAudit.filter((r) => r.action === 'create').length, 3, '审计：新增部门 3 条')
    c.ok(dAudit.filter((r) => r.action === 'update').length >= 5, `审计：更新部门记录≥5（实际 ${dAudit.filter((r) => r.action === 'update').length}）`)
    c.eq(dAudit.filter((r) => r.action === 'delete' && r.target_id === fx.dept.C.id).length, 1, '审计：删除临时部门 1 条')
    c.ok(dAudit.some((r) => r.action === 'create' && String(r.detail ?? '').includes(fx.agents.mgrA.name)), '审计明细含经理姓名')
    c.ok(dAudit.some((r) => r.action === 'delete' && String(r.target_label ?? '').includes('临时筹备组')), '删除审计标签含部门名')
    c.note(`部门 3→删除 1 后 2 个；创建/更新/删除审计 ${dAudit.length} 条；经理调岗不重叠校验通过`)
  })

  // 准备父事项、直接子事项、无关根事项与已完成事项，供承接/指派/归档用例使用。
  const prepItems = async () => {
    await runCheck(G, 'DP-A0', '准备部门承接事项夹具（父事项、开放子事项、非本父事项子项、已完成项）', async (c) => {
      if (!fx.dept.A?.id || !fx.dept.B?.id) return c.fail('DP-01 未建立部门')
      const parent = await makeItem(c, 'P1', `年度发布父事项-${suffix}`)
      if (!parent) return
      for (const key of ['C1', 'C2', 'C3', 'C4', 'C5']) {
        const extra = { parentId: parent.id, ownerId: fx.u.owner.id }
        if (key === 'C5') extra.status = 'done'
        if (!(await makeItem(c, key, `部门子事项-${key}-${suffix}`, extra))) return
      }
      if (!(await makeItem(c, 'Cdone', `已完成子事项-${suffix}`, { parentId: parent.id, status: 'done' }))) return
      if (!(await makeItem(c, 'R1', `无关根事项-${suffix}`))) return
      const r2 = await makeItem(c, 'R2', `另一父事项-${suffix}`)
      if (!r2) return
      if (!(await makeItem(c, 'Cother', `另一父事项的子项-${suffix}`, { parentId: r2.id, status: 'done' }))) return
      if (!(await makeItem(c, 'Pdone', `已完成父事项-${suffix}`, { status: 'done' }))) return
      c.note(`P1(${parent.code}) + 子事项 C1-C4 开放、C5/Cdone 已完成 + 无关事项 R1/R2/Cother/Pdone`)
    })
  }
  await prepItems()
  if (!fx.item.P1) return

  // ───────────────────────── DP-02：承接与通知 ─────────────────────────
  await runCheck(G, 'DP-02', '项目 owner 承接父事项给部门：仅 owner、校验开放/唯一、父事项负责人改为经理并通知/审计', async (c) => {
    expectError(c, await api(member, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.A.id }), 403, 'forbidden', 'member 不能登记承接')
    expectError(c, await api(viewer, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.A.id }), 403, 'forbidden', 'viewer 不能登记承接')
    expectError(c, await api(outsider, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.A.id }), 403, 'forbidden', '非成员不能登记承接')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, {}), 400, 'validation_error', '缺少部门')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.B.id, note: 'x'.repeat(501) }), 400, 'validation_error', '承接说明超 500 字')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: 'dept_missing' }), 404, 'department_not_found', '不存在的部门')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.Pdone.id}/department-undertaking`, { departmentId: fx.dept.A.id }), 409, 'item_not_open', '已完成父事项不可承接')
    expectError(c, await api(owner, 'POST', '/items/item_missing/ department-undertaking'.replace(' ', ''), { departmentId: fx.dept.A.id }), 404, 'item_not_found', '不存在的事项不可承接')
    const before = await api(owner, 'GET', `/items/${fx.item.P1.id}`)
    c.eq(before.json?.owner?.id, fx.u.owner.id, '承接前 P1 负责人为 owner')

    const note = '请研发部经理牵头年度发布，拆解到执行成员'
    const res = await api(owner, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.A.id, note })
    if (!expectStatus(c, res, 201, 'owner 承接 P1 给研发部')) return
    const u = (fx.undertaking = res.json)
    c.ok(String(u?.id ?? '').startsWith('du_'), '承接 id 使用 du_ 前缀')
    c.eq(u?.projectId, fx.pid, '承接 projectId')
    c.eq(u?.departmentId, fx.dept.A.id, '承接 departmentId')
    c.eq(u?.departmentName, fx.dept.A.name, '承接 departmentName 快照')
    c.eq(u?.itemId, fx.item.P1.id, '承接 itemId')
    c.eq(u?.itemCode, fx.item.P1.code, '承接 itemCode')
    c.eq(u?.itemTitle, fx.item.P1.title, '承接 itemTitle')
    c.eq(u?.itemStatus, 'todo', '承接 itemStatus=todo')
    c.eq(u?.itemParentId, null, '承接 itemParentId=null')
    c.eq(u?.managerAgentId, fx.agents.mgrA.id, '承接 managerAgentId')
    c.eq(u?.manager?.id, fx.agents.mgrA.id, '经理引用 id')
    c.eq(u?.manager?.name, fx.agents.mgrA.name, '经理引用姓名')
    c.eq(u?.requestedBy?.id, fx.u.owner.id, 'requestedBy=owner')
    c.eq(u?.status, 'active', '承接状态 active')
    c.eq(u?.note, note, '承接说明原样保留')
    c.eq(Array.isArray(u?.assignments) && u.assignments.length === 0, true, '新承接 assignments=[]')

    const after = await api(owner, 'GET', `/items/${fx.item.P1.id}`)
    c.eq(after.json?.owner?.id, fx.agents.mgrA.id, '承接后 P1 负责人=经理')
    c.eq(after.json?.owner?.name, fx.agents.mgrA.name, '承接后 P1 负责人姓名=经理')
    const dbOwner = q('SELECT owner_id FROM items WHERE id = ?', [fx.item.P1.id])[0]?.owner_id
    c.eq(dbOwner, fx.agents.mgrA.id, 'DB：items.owner_id 已改为经理')

    const notes = q("SELECT title, detail, link_to, kind, `read`, project_id FROM notifications WHERE user_id = ? AND project_id = ? AND kind = 'assign' ORDER BY created_at, id", [fx.agents.mgrA.id, fx.pid])
    c.eq(notes.length, 1, '经理收到 1 条承接指派通知')
    if (notes[0]) {
      c.eq(notes[0].title, `部门收到承接事项：${fx.item.P1.code} ${fx.item.P1.title}`, '承接通知标题含编号与标题')
      has(c, notes[0].detail, fx.dept.A.name, '承接通知详情含部门名')
      has(c, notes[0].detail, note, '承接通知详情含说明')
      c.eq(notes[0].link_to, `/items/${fx.item.P1.id}`, '承接通知深链指向父事项')
      c.eq(notes[0].read, '0', '承接通知未读')
    }
    const duAudit = q("SELECT actor_id, actor_name, action, target_label, detail FROM audit_log WHERE project_id = ? AND target_type = 'department_undertaking' AND target_id = ? ORDER BY created_at, id", [fx.pid, u.id])
    c.eq(duAudit.length, 1, '承接 create 审计 1 条')
    c.eq(duAudit[0]?.action, 'create', '承接审计 action=create')
    c.eq(duAudit[0]?.actor_id, fx.u.owner.id, '承接审计 actor=owner')
    has(c, duAudit[0]?.target_label, `部门承接：${fx.item.P1.code} ${fx.item.P1.title} → ${fx.dept.A.name}`, '承接审计标签含编号、事项与部门')
    has(c, duAudit[0]?.detail, fx.agents.mgrA.name, '承接审计明细含经理姓名')

    expectError(c, await api(owner, 'POST', `/items/${fx.item.P1.id}/department-undertaking`, { departmentId: fx.dept.B.id }), 409, 'undertaking_exists', '同一父事项不能重复承接')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.C1.id}/department-undertaking`, { departmentId: 'dept_x' }), 404, 'department_not_found', '子事项承接同样校验部门存在')
    c.eq(q('SELECT COUNT(*) AS n FROM department_undertakings WHERE item_id = ?', [fx.item.P1.id])[0]?.n, '1', 'DB：P1 承接仍仅 1 条')
    c.eq(q("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND project_id = ? AND kind = 'assign'", [fx.agents.mgrA.id, fx.pid])[0]?.n, '1', '重复承接失败不重复通知')

    expectStatus(c, await listUndertakings(member), 200, 'member 可读取承接列表')
    expectStatus(c, await listUndertakings(viewer), 200, 'viewer 可读取承接列表')
    const list = await listUndertakings(viewer)
    if (expectStatus(c, list, 200, 'viewer 读取承接列表')) {
      const row = (list.json?.items ?? []).find((x) => x.id === u.id)
      c.ok(Boolean(row), '承接列表包含新建承接')
      c.eq(row?.assignments?.length, 0, '承接列表内嵌 assignments 初始为空')
      c.eq(row?.manager?.name, fx.agents.mgrA.name, '列表承接经理姓名')
    }
    expectError(c, await listUndertakings(outsider), 403, 'forbidden', '非成员不能读取承接列表')
    c.note(`承接 ${u.id}；P1 负责人 owner→${fx.agents.mgrA.name}；通知：${notes[0]?.title ?? '无'}；审计 1 条`)
  })

  // ───────────────────────── DP-03：部门内指派、越权拒绝与通知 ─────────────────────────
  await runCheck(G, 'DP-03', '部门内指派子事项：仅本部门开放子项+project 授权执行成员，权限/范围拒绝写审计，负责人改派并通知执行成员', async (c) => {
    const uid = fx.undertaking?.id
    if (!uid) return c.fail('DP-02 未创建承接')
    const post = (session, body) => api(session, 'POST', `/department-undertakings/${uid}/assignments`, body)

    // 项目外/只读角色无权指派，拒绝前先写审计。
    expectError(c, await post(outsider, { childItemId: fx.item.C1.id, assigneeId: fx.agents.execA1.id }), 403, 'forbidden', '非成员不能指派')
    expectError(c, await post(viewer, { childItemId: fx.item.C1.id, assigneeId: fx.agents.execA1.id }), 403, 'forbidden', '只读 viewer 不能指派')
    const viewerReject = q("SELECT action, actor_id, target_type, target_id, detail FROM audit_log WHERE project_id = ? AND actor_id = ? AND action = 'reject' ORDER BY created_at DESC, id DESC LIMIT 1", [fx.pid, fx.u.viewer.id])
    c.eq(viewerReject[0]?.action, 'reject', 'viewer 越权指派写 reject 审计')
    c.eq(viewerReject[0]?.target_type, 'department_undertaking', '拒绝审计 target_type')
    c.eq(viewerReject[0]?.target_id, uid, '拒绝审计 target_id=承接 id')
    has(c, viewerReject[0]?.detail, '授权拒绝：', '拒绝审计 detail 带授权拒绝前缀')

    // 参数校验与目标/执行成员资格校验。
    expectError(c, await post(owner, {}), 400, 'validation_error', '缺 childItemId/assigneeId')
    expectError(c, await post(owner, { childItemId: 'item_missing_' + suffix, assigneeId: fx.agents.execA1.id }), 404, 'item_not_found', '不存在子事项')
    expectError(c, await post(owner, { childItemId: fx.item.R1.id, assigneeId: fx.agents.execA1.id }), 403, 'child_outside_undertaking', '无关根事项不属于承接父项')
    expectError(c, await post(owner, { childItemId: fx.item.Cother.id, assigneeId: fx.agents.execA1.id }), 403, 'child_outside_undertaking', '另一父项下的子事项不属于本承接')
    expectError(c, await post(owner, { childItemId: fx.item.Cdone.id, assigneeId: fx.agents.execA1.id }), 409, 'child_not_open', '已完成子事项不可指派')
    expectError(c, await post(owner, { childItemId: fx.item.C5.id, assigneeId: fx.agents.execA1.id }), 409, 'child_not_open', '已完成子事项 C5 不可指派')
    expectError(c, await post(owner, { childItemId: fx.item.C1.id, assigneeId: fx.agents.mgrB.id }), 403, 'assignee_not_in_department', '别的部门经理不能承接本部门子项')
    expectError(c, await post(owner, { childItemId: fx.item.C1.id, assigneeId: fx.agents.readonly.id }), 403, 'agent_scope_denied', '只读 AI 成员不能承接部门指派')
    const outsideDenial = q("SELECT detail FROM audit_log WHERE project_id = ? AND actor_id = ? AND action = 'reject' AND detail LIKE '%授权拒绝：子事项%' ORDER BY created_at DESC, id DESC LIMIT 1", [fx.pid, fx.u.owner.id])
    has(c, outsideDenial[0]?.detail, '不是承接父事项的直接子事项', '越界子事项拒绝详情说明原因')
    c.eq(q('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ?', [fx.pid])[0]?.n, '0', '失败指派未落库')

    // 只读权限成员即使曾在部门执行成员表中，也必须在访问范围校验返回 agent_scope_denied；恢复后正常。
    const ro = await api(owner, 'PATCH', `/projects/${fx.pid}/agents/${fx.agents.execA2.id}`, { accessScope: 'readonly' })
    if (!expectStatus(c, ro, 200, '将 execA2 临时改为 readonly')) return
    expectError(c, await post(owner, { childItemId: fx.item.C2.id, assigneeId: fx.agents.execA2.id }), 403, 'agent_scope_denied', 'readonly 执行成员被拒绝')
    const rp = await api(owner, 'PATCH', `/projects/${fx.pid}/agents/${fx.agents.execA2.id}`, { accessScope: 'project' })
    expectStatus(c, rp, 200, '恢复 execA2 为 project 权限')

    // 成员代办（项目写角色）成功指派 C1 给 execA1；父事项经理保持不动。
    const note1 = '负责接口联调与回归验证'
    const a1 = await post(member, { childItemId: fx.item.C1.id, assigneeId: fx.agents.execA1.id, note: note1 })
    if (!expectStatus(c, a1, 201, 'member 指派 C1 → execA1')) return
    const da = (fx.assignment.C1 = a1.json)
    c.ok(String(da?.id ?? '').startsWith('da_'), '指派 id 使用 da_ 前缀')
    c.eq(da?.undertakingId, uid, '指派 undertakingId')
    c.eq(da?.projectId, fx.pid, '指派 projectId')
    c.eq(da?.childItemId, fx.item.C1.id, '指派 childItemId')
    c.eq(da?.childCode, fx.item.C1.code, '指派 childCode')
    c.eq(da?.childTitle, fx.item.C1.title, '指派 childTitle')
    c.eq(da?.assigneeId, fx.agents.execA1.id, '指派 assigneeId')
    c.eq(da?.assignee?.name, fx.agents.execA1.name, '指派 assignee.name')
    c.eq(da?.assignee?.roleTitle, '执行工程师', '指派 assignee.roleTitle')
    c.eq(da?.managerAgentId, fx.agents.mgrA.id, '指派 managerAgentId')
    c.eq(da?.manager?.name, fx.agents.mgrA.name, '指派 manager 姓名')
    c.eq(da?.assignedBy?.id, fx.u.member.id, '指派 assignedBy=member')
    c.eq(da?.note, note1, '指派说明保留')
    c.ok(typeof da?.createdAt === 'string' && da.createdAt.length > 10, '指派 createdAt')

    const childGet = await api(owner, 'GET', `/items/${fx.item.C1.id}`)
    c.eq(childGet.json?.owner?.id, fx.agents.execA1.id, 'C1 负责人改为 execA1')
    c.eq(childGet.json?.owner?.name, fx.agents.execA1.name, 'C1 负责人姓名=execA1')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C1.id])[0]?.owner_id, fx.agents.execA1.id, 'DB：C1 owner_id=execA1')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.P1.id])[0]?.owner_id, fx.agents.mgrA.id, '派发子项不改父事项负责人')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C2.id])[0]?.owner_id, fx.u.owner.id, '未派发的 C2 负责人仍为 owner')

    const n1 = q("SELECT title, detail, link_to, kind, `read` FROM notifications WHERE user_id = ? AND project_id = ? AND link_to = ? AND kind = 'assign' ORDER BY created_at, id", [fx.agents.execA1.id, fx.pid, `/items/${fx.item.C1.id}`])
    c.eq(n1.length, 1, 'execA1 收到 1 条部门指派通知')
    if (n1[0]) {
      c.eq(n1[0].title, `部门指派新任务：${fx.item.C1.code} ${fx.item.C1.title}`, '指派通知标题含子项编号与标题')
      has(c, n1[0].detail, fx.dept.A.name, '指派通知详情含部门名')
      has(c, n1[0].detail, note1, '指派通知详情含指派说明')
      c.eq(n1[0].read, '0', '指派通知未读')
    }
    const aAudit = q("SELECT actor_id, action, target_label, detail FROM audit_log WHERE project_id = ? AND target_type = 'department_assignment' AND target_id = ? ORDER BY created_at, id", [fx.pid, da.id])
    c.eq(aAudit.length, 1, '指派 create 审计 1 条')
    c.eq(aAudit[0]?.actor_id, fx.u.member.id, '指派审计 actor=member')
    has(c, aAudit[0]?.target_label, `部门指派：${fx.item.C1.code} ${fx.item.C1.title} → ${fx.agents.execA1.name}`, '指派审计标签')
    has(c, aAudit[0]?.detail, fx.dept.A.name, '指派审计详情含部门')
    has(c, aAudit[0]?.detail, fx.agents.mgrA.name, '指派审计详情含经理')
    has(c, aAudit[0]?.detail, fx.agents.execA1.name, '指派审计详情含执行成员')
    has(c, aAudit[0]?.detail, note1, '指派审计详情含说明')

    // 重复指派（即使换执行成员）必须 409，负责人/通知/指派表不变。
    expectError(c, await post(owner, { childItemId: fx.item.C1.id, assigneeId: fx.agents.execA2.id }), 409, 'child_already_assigned', '已指派子项不可改派')
    c.eq(q('SELECT COUNT(*) AS n FROM department_assignments WHERE child_item_id = ?', [fx.item.C1.id])[0]?.n, '1', 'DB：C1 仅 1 条指派')
    c.eq(q('SELECT assignee_id FROM department_assignments WHERE child_item_id = ?', [fx.item.C1.id])[0]?.assignee_id, fx.agents.execA1.id, '重复指派未改变指派记录')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C1.id])[0]?.owner_id, fx.agents.execA1.id, '重复指派未改变负责人')
    c.eq(q("SELECT COUNT(*) AS n FROM notifications WHERE user_id IN (?, ?) AND project_id = ? AND link_to = ? AND kind = 'assign'", [fx.agents.execA1.id, fx.agents.execA2.id, fx.pid, `/items/${fx.item.C1.id}`])[0]?.n, '1', '重复指派未新增通知')

    // owner 代办再指派 C2 给 execA2；列表/详情内嵌两个 assignments 且按时间升序。
    const a2 = await post(owner, { childItemId: fx.item.C2.id, assigneeId: fx.agents.execA2.id, note: '补充测试与质量记录' })
    if (!expectStatus(c, a2, 201, 'owner 指派 C2 → execA2')) return
    fx.assignment.C2 = a2.json
    c.eq(fx.assignment.C2?.assignedBy?.id, fx.u.owner.id, 'owner 代办的 assignedBy=owner')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C2.id])[0]?.owner_id, fx.agents.execA2.id, 'C2 负责人=execA2')
    const list = await listUndertakings(viewer)
    if (expectStatus(c, list, 200, 'viewer 读承接列表')) {
      const row = (list.json?.items ?? []).find((x) => x.id === uid)
      c.eq(row?.assignments?.length, 2, '承接内嵌 2 条指派')
      c.eq(ids(row?.assignments ?? []).join(','), [da.id, fx.assignment.C2.id].join(','), '指派按创建顺序返回')
      c.eq(row?.assignments?.[0]?.assignee?.name, fx.agents.execA1.name, '第 1 条指派人 execA1')
      c.eq(row?.assignments?.[1]?.assignee?.name, fx.agents.execA2.name, '第 2 条指派人 execA2')
    }
    c.note(`成功指派 2 条（C1→${fx.agents.execA1.name} 由 member 代办；C2→${fx.agents.execA2.name} 由 owner 代办），拒绝审计 ${q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND action = 'reject'", [fx.pid])[0]?.n ?? '?'} 条`)
  })

  // ───────────────────────── DP-04：任职调整后的快照与删除保护 ─────────────────────────
  await runCheck(G, 'DP-04', '部门任职调整与历史快照：移除执行成员后不能再派新子项，已指派记录保留姓名与上下文；有承接不可删部门', async (c) => {
    const uid = fx.undertaking?.id
    if (!uid) return c.fail('DP-02 未创建承接')
    expectError(c, await api(owner, 'DELETE', `/projects/${fx.pid}/departments/${fx.dept.A.id}`), 409, 'department_in_use', '已有承接的部门不可删除')
    c.eq((await getDept(owner, fx.dept.A.id))?.undertakingCount, 1, '研发部 undertakingCount=1')
    c.ok(q('SELECT id FROM project_departments WHERE id = ?', [fx.dept.A.id]).length === 1, 'DB：被引用部门仍在')

    // 研发部执行成员由 [execA1, execA2] 调为 [execA1]；经理仍 mgrA。
    const upd = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { memberIds: [fx.agents.execA1.id] })
    if (!expectStatus(c, upd, 200, '调整研发部执行成员为仅 execA1')) return
    c.eq(upd.json?.memberIds?.join(','), fx.agents.execA1.id, '研发部 memberIds 只剩 execA1')
    c.eq(upd.json?.memberCount, 1, '研发部 memberCount=1')
    c.eq(upd.json?.undertakingCount, 1, '调整任职不影响承接数')
    fx.dept.A = upd.json
    const dm = q('SELECT agent_id FROM department_members WHERE department_id = ? ORDER BY agent_id', [fx.dept.A.id]).map((r) => r.agent_id)
    c.eq(dm.join(','), fx.agents.execA1.id, 'DB：department_members 仅剩 execA1')

    // 已指派的 C2→execA2 快照仍保留执行成员姓名，不因岗位调整丢失。
    const after = await listUndertakings(member)
    if (expectStatus(c, after, 200, '调整任职后读取承接列表')) {
      const row = (after.json?.items ?? []).find((x) => x.id === uid)
      c.eq(row?.assignments?.length, 2, '历史指派记录仍有 2 条')
      const hist = (row?.assignments ?? []).find((x) => x.childItemId === fx.item.C2.id)
      c.eq(hist?.assigneeId, fx.agents.execA2.id, '历史指派 assigneeId 保留 execA2')
      c.eq(hist?.assignee?.name, fx.agents.execA2.name, '历史指派 assignee.name 保留')
      c.ok(typeof hist?.note === 'string' && hist.note.length > 0, '历史指派说明快照保留')
    }
    expectError(c, await api(owner, 'POST', `/department-undertakings/${uid}/assignments`, { childItemId: fx.item.C3.id, assigneeId: fx.agents.execA2.id }), 403, 'assignee_not_in_department', '已移出部门的 execA2 不能再接新指派')
    const rmDenial = q("SELECT detail FROM audit_log WHERE project_id = ? AND actor_id = ? AND action = 'reject' ORDER BY created_at DESC, id DESC LIMIT 1", [fx.pid, fx.u.owner.id])
    has(c, rmDenial[0]?.detail, '不是部门「', '移出后的拒绝详情记录部门名')
    has(c, rmDenial[0]?.detail, fx.dept.A.name, '拒绝详情含正确部门名')

    // execA1 仍在部门，可继续承接 C3；部门经理换任不改历史承接快照中的经理字段（旧经理继续保留为承接责任人快照）。
    const a3 = await api(member, 'POST', `/department-undertakings/${uid}/assignments`, { childItemId: fx.item.C3.id, assigneeId: fx.agents.execA1.id })
    if (expectStatus(c, a3, 201, '留任的 execA1 接新子项 C3')) fx.assignment.C3 = a3.json
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C3.id])[0]?.owner_id, fx.agents.execA1.id, 'C3 负责人=execA1')

    // 若把经理改任给 execA2（原已被移除的执行成员），随后旧经理 mgrA 丧失该部门承接的指派代办权。
    const changed = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { managerAgentId: fx.agents.execA2.id })
    if (expectStatus(c, changed, 200, '研发部经理改任 execA2')) {
      c.eq(changed.json?.managerAgentId, fx.agents.execA2.id, '经理 id 更新为 execA2')
      c.eq(changed.json?.memberIds?.join(','), fx.agents.execA1.id, 'execA2 不在执行成员中')
      fx.dept.A = changed.json
    }
    const oldRow = await listUndertakings(owner)
    const histU = (oldRow.json?.items ?? []).find((x) => x.id === uid)
    c.eq(histU?.managerAgentId, fx.agents.mgrA.id, '历史承接 managerAgentId 仍快照为 mgrA')
    c.eq(histU?.manager?.name, fx.agents.mgrA.name, '历史承接 manager.name 仍为 mgrA')
    c.eq(histU?.departmentName, fx.dept.A.name, '历史承接 departmentName 保留')
    // 改任后，经理只有 execA2；owner/member 仍可代办。测试拒绝者：原经理 mgrA 不能通过 API 认证，因此用 outsider/viewer 已有覆盖。
    // 管理员调整部门成员数组为空后剩余子项不可再派（execA1 也被移除）。
    const empty = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { memberIds: [] })
    if (expectStatus(c, empty, 200, '清空研发部执行成员')) {
      c.eq(empty.json?.memberIds?.length, 0, '清空后 memberIds=[]')
      c.eq(empty.json?.managerAgentId, fx.agents.execA2.id, '清空成员不改经理')
      fx.dept.A = empty.json
    }
    const dmEmpty = q('SELECT COUNT(*) AS n FROM department_members WHERE department_id = ?', [fx.dept.A.id])[0]?.n
    c.eq(dmEmpty, '0', 'DB：department_members 0 条')
    expectError(c, await api(owner, 'POST', `/department-undertakings/${uid}/assignments`, { childItemId: fx.item.C4.id, assigneeId: fx.agents.execA1.id }), 403, 'assignee_not_in_department', '清空成员后原 execA1 不能再接 C4')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C4.id])[0]?.owner_id, fx.u.owner.id, '失败指派不改 C4 负责人')

    // 恢复研发部经理 mgrA、成员 [execA1]，保留后续归档测试中可用的稳定配置。
    const restored = await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { managerAgentId: fx.agents.mgrA.id, memberIds: [fx.agents.execA1.id] })
    expectStatus(c, restored, 200, '恢复研发部经理 mgrA 与执行成员 execA1')
    if (restored.status === 200) fx.dept.A = restored.json
    const cnt = q('SELECT COUNT(*) AS n FROM department_assignments WHERE undertaking_id = ?', [uid])[0]?.n
    c.eq(cnt, '3', 'DB：该承接仍保留 3 条历史指派（不因任职调整丢失）')
    c.note('任职调整 [A1,A2]→[A1]→[]→[A1]；历史 3 条指派与 2 条成员快照保留；有承接时删除部门被 409 拒绝')
  })

  // ───────────────────────── DP-05：归档只读与不变量 ─────────────────────────
  await runCheck(G, 'DP-05', '归档只读与数据不变量：已归档项目全部部门写操作及指派被 409 拒绝、读取与历史快照保留且业务审计不增', async (c) => {
    const uid = fx.undertaking?.id
    if (!uid) return c.fail('DP-02 未创建承接')
    fx.notesBefore.departments = q('SELECT COUNT(*) AS n FROM project_departments WHERE project_id = ?', [fx.pid])[0]?.n
    fx.notesBefore.undertakings = q('SELECT COUNT(*) AS n FROM department_undertakings WHERE project_id = ?', [fx.pid])[0]?.n
    fx.notesBefore.assignments = q('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ?', [fx.pid])[0]?.n
    fx.notesBefore.businessAudit = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type IN ('department','department_undertaking','department_assignment')", [fx.pid])[0]?.n
    fx.notesBefore.reject = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND action = 'reject'", [fx.pid])[0]?.n

    const arc = await api(owner, 'GET', `/projects/${fx.pid}/archive-check`)
    if (!expectStatus(c, arc, 200, '归档前读取归档预检')) return
    const blockers = Array.isArray(arc.json?.blockers) ? arc.json.blockers : []
    const payload = { status: 'archived' }
    if (blockers.length) {
      payload.closeout = {
        resolutions: blockers.map((b) => ({ kind: b.kind, id: b.id, disposition: 'waived', note: '部门承接回归：归档不再推进遗留工作' })),
      }
    }
    const archived = await api(owner, 'PATCH', `/projects/${fx.pid}`, payload)
    if (!expectStatus(c, archived, 200, 'owner 归档部门承接测试项目')) return
    c.eq(archived.json?.status, 'archived', '项目状态=archived')

    // 归档后全部写入口 409 project_archived；读取仍允许。
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/departments`, { name: `归档后部门-${suffix}`, managerAgentId: fx.agents.mgrA.id }), 409, 'project_archived', '归档后不能新增部门')
    expectError(c, await api(owner, 'PATCH', `/projects/${fx.pid}/departments/${fx.dept.A.id}`, { description: '归档后不应生效' }), 409, 'project_archived', '归档后不能编辑部门')
    expectError(c, await api(owner, 'DELETE', `/projects/${fx.pid}/departments/${fx.dept.B.id}`), 409, 'project_archived', '归档后不能删除部门')
    expectError(c, await api(owner, 'POST', `/items/${fx.item.R1.id}/department-undertaking`, { departmentId: fx.dept.A.id }), 409, 'project_archived', '归档后不能登记新承接')
    expectError(c, await api(owner, 'POST', `/department-undertakings/${uid}/assignments`, { childItemId: fx.item.C4.id, assigneeId: fx.agents.execA1.id }), 409, 'project_archived', '归档后 owner 不能指派子项')
    expectError(c, await api(member, 'POST', `/department-undertakings/${uid}/assignments`, { childItemId: fx.item.C4.id, assigneeId: fx.agents.execA1.id }), 409, 'project_archived', '归档后 member 不能指派子项')
    expectError(c, await api(fx.u.owner.id === fx.agents.mgrA.id ? owner : outsider, 'GET', `/projects/${fx.pid}/departments`), 403, 'forbidden', '归档项目非成员仍不可读取部门')

    const lists = await api(viewer, 'GET', `/projects/${fx.pid}/departments`)
    if (expectStatus(c, lists, 200, '归档后只读成员仍可读部门')) {
      const a = (lists.json?.items ?? []).find((x) => x.id === fx.dept.A.id)
      c.eq(a?.description, '负责核心交付、联调与发布', '归档后部门配置未被写入')
      c.eq(a?.memberIds?.join(','), fx.agents.execA1.id, '归档后成员保持 execA1')
      c.eq(a?.undertakingCount, 1, '归档后部门承接计数=1')
    }
    const ul = await listUndertakings(viewer)
    if (expectStatus(c, ul, 200, '归档后仍可读承接历史')) {
      const row = (ul.json?.items ?? []).find((x) => x.id === uid)
      c.eq(row?.assignments?.length, 3, '归档后保留 3 条指派历史')
      c.eq(row?.managerAgentId, fx.agents.mgrA.id, '归档后承接经理快照 mgrA')
    }

    const afterD = q('SELECT COUNT(*) AS n FROM project_departments WHERE project_id = ?', [fx.pid])[0]?.n
    const afterU = q('SELECT COUNT(*) AS n FROM department_undertakings WHERE project_id = ?', [fx.pid])[0]?.n
    const afterA = q('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ?', [fx.pid])[0]?.n
    c.eq(afterD, fx.notesBefore.departments, '归档写尝试后部门数不变')
    c.eq(afterU, fx.notesBefore.undertakings, '归档写尝试后承接数不变')
    c.eq(afterA, fx.notesBefore.assignments, '归档写尝试后指派数不变')
    const afterBusinessAudit = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type IN ('department','department_undertaking','department_assignment')", [fx.pid])[0]?.n
    const afterReject = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND action = 'reject'", [fx.pid])[0]?.n
    c.eq(afterBusinessAudit, fx.notesBefore.businessAudit, '归档写尝试不新增部门业务审计')
    c.eq(afterReject, fx.notesBefore.reject, '归档被拒绝不误写指派拒绝审计')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C4.id])[0]?.owner_id, fx.u.owner.id, '归档后 C4 负责人保持 owner')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.P1.id])[0]?.owner_id, fx.agents.mgrA.id, '归档后 P1 负责人保持经理')
    c.eq(q('SELECT owner_id FROM items WHERE id = ?', [fx.item.C3.id])[0]?.owner_id, fx.agents.execA1.id, '归档后 C3 负责人保持 execA1')

    // 不变量：有效指派严格执行者、承接父项由承接经理负责、每条指派都有审计、部门经理不在其成员表。
    const badOwners = q(
      "SELECT a.id FROM department_assignments a JOIN items i ON i.id = a.child_item_id WHERE a.project_id = ? AND i.owner_id <> a.assignee_id",
      [fx.pid],
    )
    c.eq(badOwners.length, 0, '不变量：每条指派子事项 owner=assignee')
    const badManagers = q(
      "SELECT u.id FROM department_undertakings u JOIN items i ON i.id = u.item_id WHERE u.project_id = ? AND i.owner_id <> u.manager_agent_id",
      [fx.pid],
    )
    c.eq(badManagers.length, 0, '不变量：每个承接父事项 owner=承接经理')
    const missingAudit = q(
      "SELECT a.id FROM department_assignments a LEFT JOIN audit_log l ON l.project_id = a.project_id AND l.target_type = 'department_assignment' AND l.target_id = a.id AND l.action = 'create' WHERE a.project_id = ? AND l.id IS NULL",
      [fx.pid],
    )
    c.eq(missingAudit.length, 0, '不变量：每条指派都有 create 审计')
    const dupMembers = q(
      'SELECT d.id FROM project_departments d JOIN department_members dm ON dm.department_id = d.id AND dm.agent_id = d.manager_agent_id WHERE d.project_id = ?',
      [fx.pid],
    )
    c.eq(dupMembers.length, 0, '不变量：经理不出现在本部门执行成员表')
    const dbCheck = q(
      'SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME IN (\'project_departments\',\'department_members\',\'department_undertakings\',\'department_assignments\') AND CONSTRAINT_TYPE = \'FOREIGN KEY\'',
    )[0]?.n
    c.ok(n(dbCheck) >= 10, `部门表外键约束完整（FK ${dbCheck} 条）`)
    c.note(`归档后 6 类写入口均 409 project_archived；不改业务数据/审计；${fx.pid} 保留 2 部门、1 承接、3 指派，不变量 5 项通过`)
  })
}
