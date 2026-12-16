// FR-13 / UC-09 部门承接与部门内指派契约检查（DP-01～DP-08）：真实 Spring Boot + MySQL。
// 覆盖：部门配置与校验/权限、owner 承接父事项并改派经理、部门子事项指派与越权拒绝审计、
// 通知与负责人变更、任职调整后的历史快照与删除保护、归档只读及数据库不变量。
// DP-06/07 额外覆盖 FR-12：部门四表随项目备份导出、跨库恢复与重复恢复（新主键）、不完整记录跳过报告。
// DP-08 覆盖指派的受控撤回/再指派：负责人恢复或保留、追加式历史、撤回审计与通知、归档屏障及备份往返。
import { createHash } from 'node:crypto'
import { addResult, api, ctx, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-13 部门承接与指派'
const sorted = (list) => [...list].sort()
const ids = (list) => (Array.isArray(list) ? list.map((x) => x.id) : [])
const has = (c, value, part, label) => c.ok(String(value ?? '').includes(part), label)
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

// 与 data-checks.mjs 同款：恢复备份必须提交原始文本，由服务端自行校验 checksum。
async function postRaw(session, pathname, text) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  if (session?.cookie) headers.cookie = session.cookie
  try {
    const response = await fetch(`${ctx.apiBase}${pathname}`, { method: 'POST', headers, body: text, redirect: 'manual', signal: AbortSignal.timeout(30000) })
    const raw = await response.text()
    let json = null
    try { json = JSON.parse(raw) } catch {}
    return { status: response.status, method: 'POST', path: pathname, headers: response.headers, text: raw, json }
  } catch (error) {
    return { status: 0, method: 'POST', path: pathname, headers: new Headers(), text: '', json: null, error: String(error) }
  }
}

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
      "SELECT a.id FROM department_assignments a JOIN items i ON i.id = a.child_item_id WHERE a.project_id = ? AND a.revoked_at IS NULL AND i.owner_id <> a.assignee_id",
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

  // ───────────────────────── DP-06：部门四表随项目备份并可完整恢复 ─────────────────────────
  await runCheck(G, 'DP-06', 'FR-12 数据可携带：部门/成员/承接/指派随 owner 备份导出，恢复为新项目后配置、经理快照、历史指派与事项层级正确，原项目不变', async (c) => {
    const uid = fx.undertaking?.id
    if (!uid) return c.fail('DP-02 未创建承接')
    // 真实历史漂移场景：C1 已指派给 execA1 后，项目解除归档并把它合法改挂到另一个父项 R1。
    // 指派表是追加式历史，备份/恢复后必须保留这条历史，同时事项层级遵循当前父级 R1。
    const reopened = await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'active' })
    if (!expectStatus(c, reopened, 200, '临时解除归档以构造指派后改挂父项的历史')) return
    const reparented = await api(owner, 'PATCH', `/items/${fx.item.C1.id}`, { parentId: fx.item.R1.id })
    if (!expectStatus(c, reparented, 200, '已指派子项 C1 改挂到 R1')) return
    c.eq(reparented.json?.parentId, fx.item.R1.id, 'C1 当前父级已改为 R1，不再是承接父项 P1 的直接子项')
    c.eq(n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE child_item_id = ? AND undertaking_id = ?', [fx.item.C1.id, uid])[0]?.n), 1, 'DB：C1 改挂后其历史指派仍在，说明合法历史漂移真实存在')
    const countWhere = (sql) => n(q(sql, [fx.pid])[0]?.n)
    // 合法历史漂移的数量以源项目为准，而不是要求“所有指派子项都仍是承接父项直接子项”。
    const sourceParentMismatch = countWhere('SELECT COUNT(*) AS n FROM department_assignments a JOIN department_undertakings u ON u.id = a.undertaking_id JOIN items i ON i.id = a.child_item_id WHERE a.project_id = ? AND i.parent_id <> u.item_id')
    c.eq(sourceParentMismatch, 1, '备份前源项目恰有 1 条指派成为父级已漂移的历史（C1 改挂到 R1）')
    const sourceCounts = {
      departments: countWhere('SELECT COUNT(*) AS n FROM project_departments WHERE project_id = ?'),
      departmentMembers: countWhere('SELECT COUNT(*) AS n FROM department_members dm JOIN project_departments d ON d.id = dm.department_id WHERE d.project_id = ?'),
      departmentUndertakings: countWhere('SELECT COUNT(*) AS n FROM department_undertakings WHERE project_id = ?'),
      departmentAssignments: countWhere('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ?'),
    }
    c.ok(sourceCounts.departments >= 2 && sourceCounts.departmentMembers >= 1 && sourceCounts.departmentUndertakings === 1 && sourceCounts.departmentAssignments === 3,
      '备份前原项目部门数据齐备（部门/成员/1 承接/3 指派）')
    const sourceList = await listUndertakings(owner)
    if (!expectStatus(c, sourceList, 200, '备份前读取原项目承接历史')) return
    const sourceU = (sourceList.json?.items ?? []).find((x) => x.id === uid)
    if (!c.ok(Boolean(sourceU) && sourceU.assignments?.length === 3, '定位原承接与其 3 条历史指派')) return

    const backupRes = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (!expectStatus(c, backupRes, 200, 'owner 下载包含部门历史的完整备份')) return
    const b = backupRes.json
    fx.backupText = backupRes.text
    fx.sourceDeptCounts = sourceCounts
    fx.sourceU = sourceU
    c.eq(b?.format, 'hesio.backup.v1', '部门备份 format=hesio.backup.v1')
    c.eq(b?.version, 1, '部门备份 version=1')
    for (const key of Object.keys(sourceCounts)) {
      c.eq(b?.summary?.[key], sourceCounts[key], `backup.summary.${key} 与库内真实行数一致`)
      c.eq(b?.data?.[key]?.length, sourceCounts[key], `backup.data.${key} 行数完整`)
    }
    const backupDeptA = (b?.data?.departments ?? []).find((d) => d.id === fx.dept.A.id)
    if (c.ok(Boolean(backupDeptA), '备份含研发部门原始记录')) {
      c.eq(backupDeptA.name, fx.dept.A.name, '备份部门名称')
      c.eq(backupDeptA.description, '负责核心交付、联调与发布', '备份部门说明')
      c.eq(backupDeptA.manager_agent_id, fx.agents.mgrA.id, '备份部门经理快照 id')
    }
    const backupU = (b?.data?.departmentUndertakings ?? []).find((u) => u.id === uid)
    if (c.ok(Boolean(backupU), '备份含承接记录原件')) {
      c.eq(backupU.manager_agent_id, sourceU.managerAgentId, '备份承接经理为冻结快照 mgrA')
      c.eq(backupU.note, sourceU.note, '备份承接说明')
    }
    c.eq((b?.data?.departmentAssignments ?? []).filter((a) => a.undertaking_id === uid).length, 3, '备份含 3 条指派历史')
    c.ok((b?.data?.auditLog ?? []).some((a) => a.target_type === 'department'), '备份审计日志含部门操作')
    c.eq(b?.checksum, `sha256:${sha256(JSON.stringify(b?.data))}`, '备份校验和可由 data 的规范化 JSON 复算')

    const res = await postRaw(outsider, '/projects/restore', backupRes.text)
    if (!expectStatus(c, res, 201, 'POST /projects/restore 原样恢复含部门历史的备份')) return
    const pr = res.json?.project
    const info = res.json?.restore
    const newId = pr?.id
    const newKey = pr?.key
    if (!c.ok(Boolean(newId) && Boolean(newKey), '恢复响应含新项目 id/key')) return
    c.eq(newKey, `${fx.key}-2`, '首次恢复 key 追加 -2')
    c.eq(pr?.role, 'owner', '恢复员成为新项目 owner')
    c.eq(pr?.status, 'active', '恢复出的项目为 active')
    const roleById = Object.fromEntries((pr?.members ?? []).map((m) => [m?.user?.id, m?.role]))
    c.eq(roleById[fx.u.outsider.id], 'owner', '恢复员 outsider 在新项目为 owner')
    c.eq(roleById[fx.u.owner.id], 'member', '原 owner 按用户名映射后为 member')
    c.eq(info?.sourceProjectId, fx.pid, 'restore.sourceProjectId 指向原项目')
    c.eq(info?.checksum, b?.checksum, 'restore.checksum 与备份一致')
    c.eq(info?.aiSettingsRestored, false, 'AI 设置与凭证不随备份恢复')
    for (const key of ['skippedDepartments', 'skippedDepartmentMembers', 'skippedDepartmentUndertakings', 'skippedDepartmentAssignments']) {
      c.ok(Array.isArray(info?.[key]) && info[key].length === 0, `${key} 为空（完整备份无跳过）`)
    }
    for (const key of Object.keys(sourceCounts)) c.eq(info?.restored?.[key], sourceCounts[key], `restore.restored.${key} 与备份源一致`)
    c.eq(info?.restored?.members, (b?.summary?.members ?? 0) + 1, 'restored.members=备份成员+恢复员')
    c.eq(info?.restored?.items, b?.summary?.items, 'restored.items 与其他业务表计数保持')
    fx.restoredRoundtrip = { pid: newId, key: newKey, deptIds: [], undertakingId: '', assignmentIds: [] }

    // 部门配置与当前经理/执行成员映射。
    const deptRes = await api(outsider, 'GET', `/projects/${newId}/departments`)
    if (!expectStatus(c, deptRes, 200, '恢复员读取新项目部门列表')) return
    const restoredDepts = deptRes.json?.items ?? []
    c.eq(restoredDepts.length, sourceCounts.departments, '恢复后的部门数量一致')
    const originalDeptIds = (b?.data?.departments ?? []).map((d) => d.id)
    c.ok(restoredDepts.every((d) => !originalDeptIds.includes(d.id) && String(d.id).startsWith('dept_')), '恢复后部门全部重新生成 dept_ 主键')
    for (const od of b?.data?.departments ?? []) {
      const rd = restoredDepts.find((d) => d.name === od.name)
      if (!c.ok(Boolean(rd), `恢复部门存在：${od.name}`)) continue
      const expectedMembers = (b?.data?.departmentMembers ?? []).filter((m) => m.department_id === od.id).map((m) => m.agent_id).sort()
      c.eq(rd.description ?? '', od.description ?? '', `恢复部门说明：${od.name}`)
      c.eq(rd.managerAgentId, od.manager_agent_id, `恢复部门经理映射：${od.name}`)
      c.eq(sorted(rd.memberIds ?? []).join(','), expectedMembers.join(','), `恢复部门执行成员映射：${od.name}`)
      fx.restoredRoundtrip.deptIds.push(rd.id)
    }
    const restoredA = restoredDepts.find((d) => d.name === fx.dept.A.name)
    if (restoredA) {
      c.eq(restoredA.managerAgentId, fx.agents.mgrA.id, '恢复后研发部经理仍为 mgrA')
      c.eq(restoredA.manager?.name, fx.agents.mgrA.name, '恢复后经理姓名展开正确')
      c.eq(restoredA.manager?.roleTitle, '研发经理', '恢复后经理岗位来自恢复的 AI 成员档案')
      c.eq(sorted(restoredA.memberIds ?? []).join(','), fx.agents.execA1.id, '恢复后研发部仅保留当前执行成员 execA1')
      c.eq(restoredA.undertakingCount, 1, '恢复后研发部 undertakingCount=1')
    }

    // 事项重编号、负责人（含已移出部门的 execA2）与父子层级重映射。
    const itemRes = await api(outsider, 'GET', `/items?project=${newId}&page=1&pageSize=100`)
    if (!expectStatus(c, itemRes, 200, '恢复员读取新项目事项列表')) return
    const rItems = itemRes.json?.items ?? []
    c.eq(rItems.length, (b?.data?.items ?? []).length, '恢复后事项总数一致')
    const sourceItemsByTitle = new Map((b?.data?.items ?? []).map((it) => [it.title, it]))
    const sourceItemsById = new Map((b?.data?.items ?? []).map((it) => [it.id, it]))
    const restoredByTitle = new Map(rItems.map((it) => [it.title, it]))
    let comparedItems = 0
    for (const ri of rItems) {
      const oi = sourceItemsByTitle.get(ri.title)
      if (!oi) { c.fail(`恢复事项无法匹配原名：${ri.title}`); continue }
      comparedItems += 1
      const detailRes = await api(outsider, 'GET', `/items/${ri.id}`)
      if (!expectStatus(c, detailRes, 200, `恢复员读取事项详情：${ri.title}`)) continue
      const it = detailRes.json
      c.ok(it?.id !== oi.id && String(it?.code ?? '').startsWith(`${newKey.toUpperCase()}-`), `恢复事项 id/编号重新生成：${ri.title}`)
      c.eq(it?.owner?.id ?? null, oi.owner_id ?? null, `恢复事项负责人保持映射：${ri.title}`)
      // 原项目事项主键本身是编号（如 DPxxxx-0001），恢复后换成 item_ 随机主键；应按“父事项标题→新项目对应 id”比对。
      const parentTitle = oi.parent_id ? sourceItemsById.get(oi.parent_id)?.title : null
      const expectedParent = parentTitle ? restoredByTitle.get(parentTitle)?.id ?? null : null
      c.eq(it?.parentId ?? null, expectedParent, `恢复事项父级 id 映射：${ri.title}`)
      c.eq(it?.status, oi.status, `恢复事项状态保持：${ri.title}`)
    }
    c.eq(comparedItems, rItems.length, '全部恢复事项都完成原记录比对')
    const restoredParent = restoredByTitle.get(fx.item.P1.title)
    const restoredR1 = restoredByTitle.get(fx.item.R1.title)
    c.ok(Boolean(restoredParent?.id), '恢复后可定位承接父事项 P1')
    if (restoredParent?.id) {
      for (const key of ['C1', 'C2', 'C3']) {
        const child = restoredByTitle.get(fx.item[key].title)
        const assignment = sourceU.assignments.find((a) => a.childItemId === fx.item[key].id)
        if (c.ok(Boolean(child?.id) && Boolean(assignment), `恢复后存在 ${key} 及其原指派`)) {
          c.eq(child.parentId, key === 'C1' ? restoredR1?.id : restoredParent.id,
            key === 'C1' ? '恢复后 C1 当前父级遵循改挂后的 R1（历史漂移仍保留指派）' : `恢复后 ${key} 父级指向新 P1`)
          c.eq(child.owner?.id, assignment.assigneeId, `恢复后 ${key} 负责人为原指派执行成员 ${assignment.assignee?.name}`)
        }
      }
    }
    const c2Detail = await api(outsider, 'GET', `/items/${restoredByTitle.get(fx.item.C2.title)?.id}`)
    if (expectStatus(c, c2Detail, 200, '恢复员读取 C2 详情')) c.eq(c2Detail.json?.owner?.id, fx.agents.execA2.id, '历史指派给已移出部门的 execA2 在恢复后仍为 C2 负责人')

    // 承接的冻结快照与三条指派历史。
    const restoredListRes = await api(outsider, 'GET', `/projects/${newId}/department-undertakings`)
    if (!expectStatus(c, restoredListRes, 200, '恢复员读取新项目承接历史')) return
    const restoredUs = restoredListRes.json?.items ?? []
    c.eq(restoredUs.length, 1, '恢复后承接记录 1 条')
    const ru = restoredUs[0]
    if (!ru) return
    c.ok(ru.id !== uid && String(ru.id).startsWith('du_'), '恢复后承接 id 重新生成 du_ 主键')
    c.eq(ru.itemId, restoredParent?.id, '承接 itemId 指向恢复后的 P1')
    c.eq(ru.itemTitle, fx.item.P1.title, '承接标题保持')
    c.eq(ru.departmentId, restoredA?.id, '承接 departmentId 指向恢复后的研发部')
    c.eq(ru.departmentName, fx.dept.A.name, '承接部门名称快照保持')
    c.eq(ru.managerAgentId, sourceU.managerAgentId, '承接经理 id 保持冻结快照 mgrA')
    c.eq(ru.manager?.name, sourceU.manager?.name, '承接经理姓名快照保持')
    c.eq(ru.manager?.roleTitle, sourceU.manager?.roleTitle, '承接经理岗位快照保持')
    c.eq(ru.requestedBy?.id, sourceU.requestedBy?.id, '承接登记人 requestedBy 保持')
    c.eq(ru.status, 'active', '恢复后承接 status=active')
    c.eq(ru.note ?? null, sourceU.note ?? null, '承接说明保持')
    c.eq(ru.createdAt, sourceU.createdAt, '承接创建时间保持')
    c.eq(ru.assignments?.length, 3, '恢复后指派历史仍为 3 条')
    fx.restoredRoundtrip.undertakingId = ru.id
    const originalAssignmentIds = sourceU.assignments.map((a) => a.id)
    for (const sa of sourceU.assignments) {
      const ra = (ru.assignments ?? []).find((a) => a.childTitle === sa.childTitle)
      if (!c.ok(Boolean(ra), `恢复后可定位指派历史：${sa.childTitle}`)) continue
      const expectedChild = restoredByTitle.get(sa.childTitle)
      fx.restoredRoundtrip.assignmentIds.push(ra.id)
      c.ok(!originalAssignmentIds.includes(ra.id) && String(ra.id).startsWith('da_'), `恢复指派重新生成 da_ 主键：${sa.childTitle}`)
      c.eq(ra.undertakingId, ru.id, `恢复指派 undertakingId 指向新承接：${sa.childTitle}`)
      c.eq(ra.projectId, newId, `恢复指派 projectId 为新项目：${sa.childTitle}`)
      c.eq(ra.childItemId, expectedChild?.id, `恢复指派 childItemId 指向新子项：${sa.childTitle}`)
      c.eq(ra.childStatus, sa.childStatus, `恢复指派 childStatus 保持：${sa.childTitle}`)
      c.eq(ra.assigneeId, sa.assigneeId, `恢复指派 assigneeId 保持：${sa.childTitle}`)
      c.eq(ra.assignee?.name, sa.assignee?.name, `恢复指派执行成员姓名快照保持：${sa.childTitle}`)
      c.eq(ra.assignee?.roleTitle, sa.assignee?.roleTitle, `恢复指派执行成员岗位保持：${sa.childTitle}`)
      c.eq(ra.managerAgentId, sa.managerAgentId, `恢复指派经理快照保持：${sa.childTitle}`)
      c.eq(ra.manager?.name, sa.manager?.name, `恢复指派经理姓名保持：${sa.childTitle}`)
      c.eq(ra.assignedBy?.id, sa.assignedBy?.id, `恢复指派操作者保持：${sa.childTitle}`)
      c.eq(ra.assignedBy?.name, sa.assignedBy?.name, `恢复指派操作者姓名保持：${sa.childTitle}`)
      c.eq(ra.note ?? null, sa.note ?? null, `恢复指派说明保持：${sa.childTitle}`)
      c.eq(ra.createdAt, sa.createdAt, `恢复指派创建时间保持：${sa.childTitle}`)
    }
    const restoredDmCount = n(q('SELECT COUNT(*) AS n FROM department_members dm JOIN project_departments d ON d.id = dm.department_id WHERE d.project_id = ?', [newId])[0]?.n)
    c.eq(restoredDmCount, sourceCounts.departmentMembers, 'DB：恢复的部门成员行数一致')
    const restoredAssignRows = n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ?', [newId])[0]?.n)
    c.eq(restoredAssignRows, 3, 'DB：恢复的指派行数=3')
    const parentMismatch = n(q('SELECT COUNT(*) AS n FROM department_assignments a JOIN department_undertakings u ON u.id = a.undertaking_id JOIN items i ON i.id = a.child_item_id WHERE a.project_id = ? AND i.parent_id <> u.item_id', [newId])[0]?.n)
    c.eq(parentMismatch, sourceParentMismatch, 'DB：恢复后保留的历史漂移数量与源项目一致（不因新建指派的父子前置校验丢弃）')
    const driftRows = q(
      "SELECT i.title AS child_title, p.title AS parent_title FROM department_assignments a JOIN department_undertakings u ON u.id = a.undertaking_id JOIN items i ON i.id = a.child_item_id LEFT JOIN items p ON p.id = i.parent_id WHERE a.project_id = ? AND i.parent_id <> u.item_id",
      [newId],
    )
    c.eq(driftRows.length, 1, 'DB：恢复后唯一漂移历史是原改挂的 C1')
    c.eq(driftRows[0]?.child_title, fx.item.C1.title, 'DB：漂移历史的子项仍为 C1')
    c.eq(driftRows[0]?.parent_title, fx.item.R1.title, 'DB：漂移子项当前父级遵循改挂后的 R1')
    const ownerMismatch = n(q('SELECT COUNT(*) AS n FROM department_assignments a JOIN items i ON i.id = a.child_item_id WHERE a.project_id = ? AND i.owner_id <> a.assignee_id', [newId])[0]?.n)
    c.eq(ownerMismatch, 0, 'DB：恢复后每条指派仍满足子项 owner=assignee')
    const histAudit = n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type IN ('department','department_undertaking','department_assignment')", [newId])[0]?.n)
    c.eq(histAudit, 0, '恢复只生成一条项目恢复审计，不复制历史部门审计')
    const restoreAudit = q("SELECT id, action, target_type, actor_id FROM audit_log WHERE project_id = ?", [newId])
    c.eq(restoreAudit.length, 1, '恢复副本仅 1 条恢复审计')
    c.eq(restoreAudit[0]?.action, 'create', '恢复审计 action=create')
    c.eq(restoreAudit[0]?.actor_id, fx.u.outsider.id, '恢复审计 actor=恢复员')
    c.note(`恢复副本 ${newId}：${restoredDepts.length} 部门 / ${restoredDmCount} 成员 / 1 承接 / 3 指派，全部重生成主键；经理快照 ${ru.manager?.name}、执行成员与三类历史指派对应关系保持`)

    // 恢复后再次备份源项目，校验和不变说明备份/恢复没有反写原项目。
    const afterRes = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, afterRes, 200, '恢复后重新下载原项目备份')) c.eq(afterRes.json?.checksum, b?.checksum, '原项目备份校验和未变：源项目未被恢复流程修改')
    for (const key of Object.keys(sourceCounts)) c.eq(info?.restored?.[key], sourceCounts[key], `原项目计数保持：${key}`)
  })

  // ───────────────────────── DP-07：重复恢复独立主键、不完整部门引用跳过并报告 ─────────────────────────
  await runCheck(G, 'DP-07', '重复恢复独立副本与新主键；含不完整部门引用的备份可恢复有效记录，孤立部门/成员/承接/指派按原因跳过并报告，不污染原项目', async (c) => {
    if (!fx.backupText || !fx.restoredRoundtrip?.pid) return c.fail('DP-06 未完成原始备份与首次恢复')
    const first = fx.restoredRoundtrip
    const second = await postRaw(outsider, '/projects/restore', fx.backupText)
    if (!expectStatus(c, second, 201, '同一备份再次恢复为独立项目')) return
    const p2 = second.json?.project
    const info2 = second.json?.restore
    c.eq(p2?.key, `${fx.key}-3`, '第二次恢复 key 递增为 -3')
    c.ok(p2?.id !== first.pid && p2?.id !== fx.pid, '重复恢复生成不同新项目 id')
    c.eq(info2?.restored?.departments, fx.sourceDeptCounts?.departments, '第二副本部门数量一致')
    c.eq(info2?.restored?.departmentMembers, fx.sourceDeptCounts?.departmentMembers, '第二副本部门成员数量一致')
    c.eq(info2?.restored?.departmentUndertakings, 1, '第二副本承接数量一致')
    c.eq(info2?.restored?.departmentAssignments, 3, '第二副本指派数量一致')
    for (const key of ['skippedDepartments', 'skippedDepartmentMembers', 'skippedDepartmentUndertakings', 'skippedDepartmentAssignments']) c.eq(info2?.[key]?.length, 0, `第二副本 ${key} 为空`)
    const d2Res = await api(outsider, 'GET', `/projects/${p2?.id}/departments`)
    if (expectStatus(c, d2Res, 200, '读取第二副本部门列表')) {
      const ids2 = ids(d2Res.json?.items ?? [])
      c.eq(ids2.length, fx.sourceDeptCounts?.departments, '第二副本部门数一致')
      c.ok(ids2.every((id) => !first.deptIds.includes(id)), '重复恢复的部门主键与第一副本互不复用')
    }
    const u2Res = await api(outsider, 'GET', `/projects/${p2?.id}/department-undertakings`)
    if (expectStatus(c, u2Res, 200, '读取第二副本承接历史')) {
      const u2 = u2Res.json?.items?.[0]
      c.ok(Boolean(u2?.id) && u2.id !== first.undertakingId, '第二副本承接主键与第一副本不同')
      const ids2 = (u2?.assignments ?? []).map((a) => a.id)
      c.ok(ids2.length === 3 && ids2.every((id) => !first.assignmentIds.includes(id)), '第二副本三条指派主键与第一副本完全独立')
      c.eq((u2?.assignments ?? []).map((a) => a.childTitle).sort().join('|'), [...(fx.sourceU?.assignments ?? [])].map((a) => a.childTitle).sort().join('|'), '第二副本三条指派历史内容齐全')
    }

    // 构造一份校验和合法、但含不完整部门引用的备份：有效行应恢复，孤立行按原因跳过并形成可见报告。
    const t = JSON.parse(fx.backupText)
    const stamp = '2026-01-01T00:00:00.000Z'
    const missingUser = `u_missing_${token}`
    const missingItem = `it_missing_${token}`
    t.data.departments.push(
      { id: `dept_bad_manager_${token}`, project_id: fx.pid, name: `经理缺失部-${suffix}`, description: '不可恢复', manager_agent_id: missingUser, created_by: fx.u.owner.id, created_at: stamp, updated_at: stamp },
      { id: `dept_bad_duplicate_${token}`, project_id: fx.pid, name: fx.dept.A.name, description: '同名部门', manager_agent_id: fx.agents.mgrA.id, created_by: fx.u.owner.id, created_at: stamp, updated_at: stamp },
    )
    t.data.departmentMembers.push(
      { department_id: `dept_missing_${token}`, agent_id: fx.agents.execA1.id, created_at: stamp },
      { department_id: fx.dept.A.id, agent_id: fx.agents.execA1.id, created_at: stamp },
    )
    t.data.departmentUndertakings.push(
      { id: `du_missing_${token}`, project_id: fx.pid, item_id: missingItem, department_id: fx.dept.A.id, manager_agent_id: fx.agents.mgrA.id, requested_by: fx.u.owner.id, status: 'active', note: '不可恢复', created_at: stamp, updated_at: stamp },
    )
    // 明确选未有任何指派历史、当前为根事项的 R1；C1 已经改挂到它名下，正是 DP-06 那类合法历史漂移的父级形态。
    const outside = t.data.items.find((it) => it.id === fx.item.R1.id)
    if (!outside) return c.fail('原始备份中找不到已改挂 C1 的根事项 R1，无法验证“父级已漂移的历史指派不因新建校验被丢弃”')
    const baseAssignment = { undertaking_id: fx.undertaking?.id, project_id: fx.pid, assignee_id: fx.agents.execA1.id, manager_agent_id: fx.agents.mgrA.id, assigned_by: fx.u.owner.id, note: '不可恢复的指派', created_at: stamp }
    t.data.departmentAssignments.push(
      { id: `da_bad_child_${token}`, ...baseAssignment, child_item_id: missingItem },
      { id: `da_dup_child_${token}`, ...baseAssignment, child_item_id: fx.item.C1.id, assignee_id: fx.agents.execA2.id },
      { id: `da_bad_actor_${token}`, ...baseAssignment, child_item_id: fx.item.C4.id, assigned_by: missingUser },
      { id: `da_outside_${token}`, ...baseAssignment, child_item_id: outside.id },
    )
    for (const key of ['departments', 'departmentMembers', 'departmentUndertakings', 'departmentAssignments']) t.summary[key] = t.data[key].length
    t.checksum = `sha256:${sha256(JSON.stringify(t.data))}`

    const partial = await postRaw(outsider, '/projects/restore', JSON.stringify(t))
    if (!expectStatus(c, partial, 201, '校验和合法的部分不完整部门备份可恢复（跳过并报告）')) return
    const p3 = partial.json?.project
    const info = partial.json?.restore
    c.eq(p3?.key, `${fx.key}-4`, '部分恢复仍创建第三个独立项目 -4')
    c.ok(![fx.pid, first.pid, p2?.id].includes(p3?.id), '部分恢复项目 id 不与任何已有项目冲突')
    for (const key of Object.keys(fx.sourceDeptCounts ?? {})) {
      if (key === 'departmentAssignments') continue
      c.eq(info?.restored?.[key], fx.sourceDeptCounts[key], `部分恢复只保留有效记录：${key}`)
    }
    // 三条新增异常指派被跳过；父级当前不是承接父项的直接子项不构成历史记录无效：与 DP-06 相同，合法历史漂移也应保留。
    c.eq(info?.restored?.departmentAssignments, (fx.sourceDeptCounts?.departmentAssignments ?? 0) + 1, '恢复 3 条原历史 + 1 条父级已漂移的合法历史，共 4 条')
    const reasons = (arr) => (Array.isArray(arr) ? arr.map((x) => x.reason) : [])
    c.eq(reasons(info?.skippedDepartments).join(','), 'manager_unavailable,duplicate_name', 'skippedDepartments 报告 manager_unavailable + duplicate_name')
    c.eq((info?.skippedDepartments ?? []).map((x) => x.id).join(','), `dept_bad_manager_${token},dept_bad_duplicate_${token}`, 'skippedDepartments 带来源 id')
    c.eq(reasons(info?.skippedDepartmentMembers).join(','), 'department_unavailable,duplicate_member', 'skippedDepartmentMembers 报告 department_unavailable + duplicate_member')
    c.eq(reasons(info?.skippedDepartmentUndertakings).join(','), 'item_unavailable', 'skippedDepartmentUndertakings 报告 item_unavailable')
    c.eq(reasons(info?.skippedDepartmentAssignments).join(','), 'child_unavailable,child_already_assigned,assigned_by_unavailable', 'skippedDepartmentAssignments 明细原因完整（三个缺失/重复引用）')
    c.ok((info?.skippedDepartmentAssignments ?? []).every((x) => String(x.id ?? '').length > 0), '每条跳过指派都带来源 id')
    const p3Depts = await api(outsider, 'GET', `/projects/${p3?.id}/departments`)
    if (expectStatus(c, p3Depts, 200, '部分恢复副本可读取部门列表')) {
      c.eq((p3Depts.json?.items ?? []).length, fx.sourceDeptCounts?.departments, '无效部门未写入：数量仍只含有效记录')
      c.ok(!(p3Depts.json?.items ?? []).some((d) => d.name === `经理缺失部-${suffix}`), '经理缺失的孤立部门未落库')
    }
    const p3ItemsRes = await api(outsider, 'GET', `/items?project=${p3?.id}&page=1&pageSize=100`)
    if (!expectStatus(c, p3ItemsRes, 200, '读取部分恢复副本事项列表')) return
    const p3U = await api(outsider, 'GET', `/projects/${p3?.id}/department-undertakings`)
    if (expectStatus(c, p3U, 200, '部分恢复副本可读取承接历史')) {
      const row = p3U.json?.items?.[0]
      c.eq(p3U.json?.items?.length, 1, '无效承接未写入，仍只有 1 条有效承接')
      c.eq(row?.assignments?.length, 4, '3 条异常指派跳过；原历史与父级漂移的历史共 4 条保留')
      c.eq((row?.assignments ?? []).map((a) => a.childTitle).sort().join('|'), [...(fx.sourceU?.assignments ?? []).map((a) => a.childTitle), fx.item.R1.title].sort().join('|'), '缺失子项/重复子项/坏操作者均未新增指派；新增保留的恰为父级已漂移的 R1 历史')
      const keptOutside = (row?.assignments ?? []).find((a) => a.childTitle === fx.item.R1.title)
      c.ok(Boolean(keptOutside) && keptOutside.id !== `da_outside_${token}` && String(keptOutside.id).startsWith('da_'), '漂移历史重新生成主键，不沿用备份中的来源 id')
      const p3R1 = (p3ItemsRes.json?.items ?? []).find((it) => it.title === fx.item.R1.title)
      c.ok(Boolean(p3R1?.id) && keptOutside?.childItemId === p3R1.id, '漂移历史 childItemId 指向恢复后的 R1')
      c.eq(keptOutside?.assigneeId, fx.agents.execA1.id, '漂移历史保留当时 assigneeId 快照')
      c.eq(keptOutside?.note, '不可恢复的指派', '漂移历史保留原说明')
    }
    const p3C4 = (p3ItemsRes.json?.items ?? []).find((it) => it.title === fx.item.C4.title)
    if (c.ok(Boolean(p3C4?.id), '部分恢复副本中可定位 C4'))
      c.eq(p3C4?.owner?.id ?? p3C4?.ownerId ?? null, fx.u.owner.id, '被跳过的 C4 异常指派没有改写负责人')
    c.note(`重复恢复得到 ${p2?.id}；部分不完整备份得到 ${p3?.id}，跳过 ${reasons(info?.skippedDepartments).length} 部门 / ${reasons(info?.skippedDepartmentMembers).length} 成员 / ${reasons(info?.skippedDepartmentUndertakings).length} 承接 / ${reasons(info?.skippedDepartmentAssignments).length} 指派并报告原因；父级已漂移的历史指派照常保留`)
  })

  // ───────────────────────── DP-08：受控撤回指派、重新指派与备份往返 ─────────────────────────
  await runCheck(G, 'DP-08', '撤回部门指派：仅经理或项目写角色、保留追加历史，原负责人仍为成员时恢复，否则保留现负责人；可重新指派，归档后拒绝，备份恢复保留撤回快照', async (c) => {
    const p8Res = await api(owner, 'POST', '/projects', {
      name: `部门撤回回归 ${suffix}`, goal: '验证部门指派可以受控撤回、重新指派且不丢历史', key: `${fx.key}8`,
    })
    if (!expectStatus(c, p8Res, 201, '创建撤回回归项目')) return
    const pid8 = p8Res.json?.id ?? ''
    if (!pid8) return c.fail('新建项目缺少 id')
    for (const [user, role] of [[fx.u.member, 'member'], [fx.u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${pid8}/members`, { userId: user.id, role }), 201, `撤回回归项目加入 ${role}`)) return
    }
    const st8 = await api(owner, 'GET', `/projects/${pid8}/stages`)
    if (!expectStatus(c, st8, 200, '读取撤回回归项目阶段')) return
    const stage8 = st8.json?.items?.[0]?.id ?? ''
    if (!stage8) return c.fail('撤回回归项目缺少默认阶段')
    // 后续 helper（createAgent/makeItem/getDept/listUndertakings）关闭于 fx，让它们指向独立的新项目。
    fx.pid = pid8
    fx.stageId = stage8
    const mgr8 = await createAgent(c, 'r16mgr', `撤回回归经理-${suffix}`, '交付经理')
    const exec81 = await createAgent(c, 'r16e1', `撤回回归执行甲-${suffix}`, '交付工程师')
    const exec82 = await createAgent(c, 'r16e2', `撤回回归执行乙-${suffix}`, '测试工程师')
    if (!mgr8 || !exec81 || !exec82) return
    const deptRes = await api(owner, 'POST', `/projects/${pid8}/departments`, {
      name: `撤回研发部-${suffix}`, managerAgentId: mgr8.id, memberIds: [exec81.id, exec82.id],
    })
    if (!expectStatus(c, deptRes, 201, '为撤回回归建立部门')) return
    const dept8 = deptRes.json
    const p8 = await makeItem(c, 'R16P', `撤回回归父事项-${suffix}`)
    if (!p8) return
    const c1 = await makeItem(c, 'R16C1', `撤回回归子项-甲-${suffix}`, { parentId: p8.id, ownerId: fx.u.owner.id })
    const c2 = await makeItem(c, 'R16C2', `撤回回归子项-乙-${suffix}`, { parentId: p8.id, ownerId: fx.u.owner.id })
    if (!c1 || !c2) return
    const uRes = await api(owner, 'POST', `/items/${p8.id}/department-undertaking`, { departmentId: dept8.id })
    if (!expectStatus(c, uRes, 201, 'owner 将撤回回归父事项承接给部门')) return
    const uid8 = uRes.json?.id
    const assign = (session, childItemId, assigneeId) => api(session, 'POST', `/department-undertakings/${uid8}/assignments`, { childItemId, assigneeId })
    const revoke = (session, id, body) => api(session, 'POST', `/department-assignments/${id}/revoke`, body)
    const ownerOf = async (id) => {
      const r = await api(owner, 'GET', `/items/${id}`)
      return r.json?.owner?.id ?? r.json?.ownerId ?? null
    }
    const hist = async (session = owner) => {
      const r = await api(session, 'GET', `/projects/${pid8}/department-undertakings`)
      return r.status === 200 ? (r.json?.items ?? []).find((u) => u.id === uid8) : undefined
    }
    const audit8 = (action, targetId) => q(
      "SELECT actor_id, actor_name, action, target_type, target_id, target_label, detail FROM audit_log WHERE project_id = ? AND target_type = 'department_assignment' AND target_id = ? AND action = ? ORDER BY created_at ASC, id ASC",
      [pid8, targetId, action],
    )
    const rejectCount8 = () => n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND action = 'reject'", [pid8])[0]?.n)

    // 第一次指派：记录原负责人，并把子事项负责人改成执行成员。
    const a1Res = await assign(member, c1.id, exec81.id)
    if (!expectStatus(c, a1Res, 201, 'member 代办首次指派甲给 exec81')) return
    const a1 = a1Res.json
    c.eq(a1?.status, 'active', '新指派 status=active')
    c.eq(a1?.previousOwnerId, fx.u.owner.id, '新指派记录 previousOwnerId=原负责人 owner')
    c.eq(a1?.previousOwner?.name, fx.u.owner.name, '新指派展开 previousOwner.name')
    c.eq(a1?.revokedAt ?? null, null, '新指派 revokedAt=null')
    c.eq(a1?.revokedBy ?? null, null, '新指派 revokedBy=null')
    c.eq(a1?.revokeReason ?? null, null, '新指派 revokeReason=null')
    c.eq(await ownerOf(c1.id), exec81.id, '指派后事项 C1 负责人为 exec81')
    c.eq((await hist())?.activeAssignmentCount, 1, '承接 activeAssignmentCount=1')
    c.eq((await hist())?.assignments?.length, 1, '承接内嵌 1 条指派历史')

    // 权限/入参拒绝：外部人、只读成员无权；空原因/超长原因 400；均不改变指派与事项负责人。
    const rejectsBefore = rejectCount8()
    expectError(c, await revoke(outsider, a1.id, { reason: '外部人试图撤回' }), 403, 'forbidden', '非成员不能撤回指派')
    expectError(c, await revoke(viewer, a1.id, { reason: '只读观察者试图撤回' }), 403, 'forbidden', '只读成员不能撤回指派')
    c.eq(rejectCount8(), rejectsBefore + 2, '权限拒绝的撤回写入 reject 审计 2 条（不写业务数据）')
    expectError(c, await revoke(owner, a1.id, {}), 400, 'validation_error', '撤回缺少原因被拒绝')
    expectError(c, await revoke(owner, a1.id, { reason: '  ' }), 400, 'validation_error', '撤回原因全空白被拒绝')
    expectError(c, await revoke(owner, a1.id, { reason: 'x'.repeat(501) }), 400, 'validation_error', '撤回原因超 500 字被拒绝')
    expectError(c, await revoke(owner, `da_missing_${suffix}`, { reason: '不存在' }), 404, 'assignment_not_found', '撤回不存在指派 404')
    c.eq(q('SELECT revoked_at FROM department_assignments WHERE id = ?', [a1.id])[0]?.revoked_at ?? null, null, '被拒绝的撤回未修改指派')
    c.eq(await ownerOf(c1.id), exec81.id, '被拒绝的撤回不改变事项负责人')

    // member 代办成功撤回：负责人仍是 exec81 且原负责人 owner 仍是项目成员 → 恢复 owner；历史记录保留。
    const reason1 = '派驻调整，回归交付路线'
    const r1Res = await revoke(member, a1.id, { reason: reason1 })
    if (!expectStatus(c, r1Res, 200, 'member 代办撤回 C1 的指派')) return
    const r1 = r1Res.json
    c.eq(r1?.status, 'revoked', '撤回后 status=revoked')
    c.eq(r1?.revokedBy?.id, fx.u.member.id, 'revokedBy=member')
    c.eq(r1?.revokedBy?.name, fx.u.member.name, 'revokedBy.name=member')
    c.eq(r1?.revokeReason, reason1, 'revokeReason 记录原文')
    c.ok(typeof r1?.revokedAt === 'string' && r1.revokedAt.length > 10, 'revokedAt 已生成')
    c.eq(r1?.ownerRestored, true, '原负责人仍是项目成员且现负责人未被改派 → ownerRestored=true')
    c.eq(r1?.restoredOwnerId, fx.u.owner.id, 'restoredOwnerId=owner')
    c.eq(await ownerOf(c1.id), fx.u.owner.id, '撤回后 C1 负责人恢复为 owner')
    c.eq(n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE id = ?', [a1.id])[0]?.n), 1, '撤回不删除历史行')
    c.eq(q('SELECT revoked_by, revoke_reason FROM department_assignments WHERE id = ?', [a1.id])[0]?.revoked_by, fx.u.member.id, 'DB：revoked_by 持久化')
    c.eq(q('SELECT revoke_reason FROM department_assignments WHERE id = ?', [a1.id])[0]?.revoke_reason, reason1, 'DB：revoke_reason 持久化')
    const lapse8 = await hist(viewer)
    c.eq(lapse8?.assignments?.length, 1, '撤回后只读视图仍可读取 1 条历史')
    c.eq(lapse8?.assignments?.[0]?.status, 'revoked', '只读视图历史行 status=revoked')
    c.eq(lapse8?.activeAssignmentCount, 0, '撤回后 activeAssignmentCount=0')
    const up1 = audit8('update', a1.id)
    c.eq(up1.length, 1, '撤回追加 1 条 department_assignment update 审计')
    c.eq(up1[0]?.actor_id, fx.u.member.id, '撤回审计 actor=member')
    c.ok(String(up1[0]?.target_label ?? '').includes('撤回部门指派'), '撤回审计标签明确写「撤回部门指派」')
    c.eq(up1[0]?.detail.includes(`撤回原因=${reason1}`), true, '撤回审计 detail 含撤回原因')
    c.eq(up1[0]?.detail.includes('原执行成员=') && up1[0].detail.includes(exec81.name), true, '撤回审计保留原执行成员姓名快照')
    c.eq(audit8('create', a1.id).length, 1, '原 create 审计仍保留（追加式）')
    const n1 = q("SELECT title, detail, link_to, kind, project_id FROM notifications WHERE user_id = ? AND project_id = ? AND title LIKE '部门撤回指派%' ORDER BY created_at, id", [exec81.id, pid8])
    c.eq(n1.length, 1, '被撤回的执行成员收到 1 条撤回通知')
    c.eq(n1[0]?.kind, 'change', '撤回通知 kind=change')
    c.eq(n1[0]?.title, `部门撤回指派：${c1.code} ${c1.title}`, '撤回通知标题含子事项编号标题')
    c.ok(String(n1[0]?.detail ?? '').includes(reason1) && String(n1[0]?.detail ?? '').includes('撤回研发部'), '撤回通知详情含部门与原因')
    c.eq(n1[0]?.link_to, `/items/${c1.id}`, '撤回通知深链指向子事项')
    expectError(c, await revoke(owner, a1.id, { reason: '重复撤回' }), 409, 'assignment_already_revoked', '已撤回指派不可重复撤回')

    // 同一子事项可重新指派；新指派记录previousOwner=已恢复的 owner，数据库中同一子项可同时保留旧撤销行与新生效行。
    const a2Res = await assign(owner, c1.id, exec82.id)
    if (!expectStatus(c, a2Res, 201, '撤回后 owner 将同一子项重新指派给 exec82')) return
    const a2 = a2Res.json
    c.ok(a2?.id && a2.id !== a1.id, '重新指派生成新 id，不覆盖旧历史')
    c.eq(a2?.status, 'active', '重新指派状态 active')
    c.eq(a2?.previousOwnerId, fx.u.owner.id, '重新指派记录的 previousOwnerId 是当时已恢复的 owner')
    c.eq(a2?.revokedAt ?? null, null, '重新指派 revokedAt=null')
    c.eq(await ownerOf(c1.id), exec82.id, '重新指派后 C1 负责人为 exec82')
    const h2 = await hist()
    c.eq(h2?.assignments?.length, 2, 'C1 两条指派历史（犹撤 + 新生效）都保留')
    c.eq(h2?.assignments?.map((a) => a.id).join(','), [a1.id, a2.id].join(','), '历史按创建顺序返回')
    c.eq(h2?.assignments?.map((a) => a.status).join(','), 'revoked,active', '同一子项的旧→新状态为 revoked,active')
    c.eq(h2?.activeAssignmentCount, 1, '重新指派后 activeAssignmentCount=1')
    expectError(c, await assign(owner, c1.id, exec81.id), 409, 'child_already_assigned', '已有生效指派的子项不能重复指派')
    c.eq(n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE child_item_id = ?', [c1.id])[0]?.n), 2, 'DB：C1 仍恰好 2 行（1 revoked + 1 active）')
    c.eq(n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE child_item_id = ? AND revoked_at IS NULL', [c1.id])[0]?.n), 1, 'DB：C1 仅 1 条生效指派')

    // 期间负责人被人工改派：撤回不覆盖当前负责人，只撤销本次指派并释放子事项。
    const a3Res = await assign(owner, c2.id, exec81.id)
    if (!expectStatus(c, a3Res, 201, '指派 C2 给 exec81（记录原负责人 owner）')) return
    const a3 = a3Res.json
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${c2.id}`, { ownerId: fx.u.member.id }), 200, '人工把 C2 负责人改派给 member')) return
    const r3Res = await revoke(owner, a3.id, { reason: '人工已接管该事项' })
    if (!expectStatus(c, r3Res, 200, 'owner 撤回 C2 已失效责任链上的指派')) return
    c.eq(r3Res.json?.ownerRestored, false, '当前负责人不是指派执行成员 → ownerRestored=false')
    c.eq(r3Res.json?.restoredOwnerId ?? null, null, 'restoredOwnerId=null')
    c.eq(await ownerOf(c2.id), fx.u.member.id, '撤回保留当前负责人 member，不覆盖人工改派')
    c.eq(audit8('update', a3.id)[0]?.detail.includes('负责人恢复=否'), true, '审计如实记录未恢复负责人')
    c.eq(n(q('SELECT COUNT(*) AS n FROM department_assignments WHERE project_id = ? AND revoked_at IS NOT NULL', [pid8])[0]?.n), 2, 'DB：当前共 2 条已撤回记录（a1、a3）')
    c.eq((await hist())?.activeAssignmentCount, 1, '当前唯一生效指派为 C1→exec82')

    // 备份导出 / 跨项目恢复：撤回及责任人快照全量保留，恢复后可重新指派且不破坏生效唯一性。
    const backupRes = await api(owner, 'GET', `/projects/${pid8}/backup`)
    if (!expectStatus(c, backupRes, 200, '导出含撤回历史的完整备份')) return
    const bk = backupRes.json
    const bRows = bk?.data?.departmentAssignments ?? []
    c.eq(bRows.length, 3, '备份包含 3 条指派历史（2 revoked + 1 active）')
    const bA1 = bRows.find((a) => a.id === a1.id)
    const bA3 = bRows.find((a) => a.id === a3.id)
    if (c.ok(Boolean(bA1) && Boolean(bA3), '备份可定位被撤回的原指派记录')) {
      c.eq(bA1.revoked_at, r1.revokedAt, '备份保留 a1.revoked_at')
      c.eq(bA1.revoked_by, fx.u.member.id, '备份保留 a1.revoked_by')
      c.eq(bA1.revoke_reason, reason1, '备份保留 a1.revoke_reason')
      c.eq(bA1.previous_owner_id, fx.u.owner.id, '备份保留 a1.previous_owner_id')
      c.eq(bA1.active_child_item_id ?? null, null, '备份中已撤回行的 active_child_item_id=null')
      c.eq(bA3.previous_owner_id, fx.u.owner.id, '备份保留 a3.previous_owner_id')
      c.eq(bA3.revoke_reason, '人工已接管该事项', '备份保留 a3.revoke_reason')
    }
    const bA2 = bRows.find((a) => a.id === a2.id)
    if (bA2) c.eq(bA2.active_child_item_id, c1.id, '备份中生效指派的 active_child_item_id 指向原 C1')
    const bUsers = Array.isArray(bk?.data?.users) ? bk.data.users.map((u) => u.id) : []
    c.ok([fx.u.owner.id, fx.u.member.id, exec81.id, exec82.id, mgr8.id].every((id) => bUsers.includes(id)), '备份 referencedUsers 含原负责人/撤回人/执行成员等全部历史引用')
    const restoredRes = await postRaw(outsider, '/projects/restore', backupRes.text)
    if (!expectStatus(c, restoredRes, 201, '原样恢复含撤回/重指派历史的备份')) return
    const newId8 = restoredRes.json?.project?.id
    const info8 = restoredRes.json?.restore
    if (!c.ok(Boolean(newId8), '恢复响应含新项目 id')) return
    for (const key of ['skippedDepartments', 'skippedDepartmentMembers', 'skippedDepartmentUndertakings', 'skippedDepartmentAssignments']) {
      c.eq(info8?.[key]?.length, 0, `恢复历史：${key} 为空`)
    }
    c.eq(info8?.restored?.departmentAssignments, 3, '恢复历史指派 3 条全部保留')
    const restList = await api(outsider, 'GET', `/projects/${newId8}/department-undertakings`)
    if (!expectStatus(c, restList, 200, '恢复员读取恢复后的承接历史')) return
    const ru8 = restList.json?.items?.[0]
    if (!c.ok(Boolean(ru8), '恢复后可定位承接')) return
    c.eq(ru8.assignments?.length, 3, '恢复后承接内嵌 3 条指派历史')
    c.eq(ru8.activeAssignmentCount, 1, '恢复后 activeAssignmentCount=1')
    c.ok((ru8.assignments ?? []).every((a) => !bRows.some((b) => b.id === a.id)), '恢复后全部指派重新生成主键')
    c.ok((ru8.assignments ?? []).every((a) => !bUsers || !bRows.some((b) => b.id === a.id)), '恢复后历史行不沿用来源 id')
    const rA1 = (ru8.assignments ?? []).find((a) => a.childTitle === c1.title && a.status === 'revoked' && a.revokeReason === reason1)
    const rA2 = (ru8.assignments ?? []).find((a) => a.childTitle === c1.title && a.status === 'active')
    const rA3 = (ru8.assignments ?? []).find((a) => a.childTitle === c2.title)
    if (c.ok(Boolean(rA1) && Boolean(rA2) && Boolean(rA3), '恢复后可按子项+状态定位 3 条历史')) {
      c.eq(rA1.revokedAt, r1.revokedAt, '恢复保留 a1 撤回时间')
      c.eq(rA1.revokedBy?.id, fx.u.member.id, '恢复保留 a1 撤回人')
      c.eq(rA1.revokedBy?.name, fx.u.member.name, '恢复展开 a1 撤回人姓名')
      c.eq(rA1.revokeReason, reason1, '恢复保留 a1 撤回原因')
      c.eq(rA1.previousOwnerId, fx.u.owner.id, '恢复保留 a1 原负责人 id')
      c.eq(rA1.previousOwner?.name, fx.u.owner.name, '恢复展开 a1 原负责人姓名')
      c.eq(rA1.assignee?.name, exec81.name, '恢复保留 a1 执行成员姓名快照')
      c.eq(rA2.assigneeId, exec82.id, '恢复后 C1 生效指派仍给 exec82')
      c.eq(rA2.revokedAt ?? null, null, '恢复后 a2.revokedAt=null')
      c.eq(rA2.previousOwnerId, fx.u.owner.id, '恢复保留 a2 previousOwnerId')
      c.eq(rA3.status, 'revoked', '恢复后 a3 仍为 revoked')
      c.eq(rA3.revokeReason, '人工已接管该事项', '恢复保留 a3 撤回原因')
      c.eq(rA3.revokedBy?.id, fx.u.owner.id, '恢复保留 a3 撤回人 owner')
      c.eq(rA3.assignee?.name, exec81.name, '恢复保留 a3 执行成员快照')
    }
    const restItemsRes = await api(outsider, 'GET', `/items?project=${newId8}&page=1&pageSize=100`)
    if (!expectStatus(c, restItemsRes, 200, '恢复员读取恢复后事项')) return
    const restC1 = (restItemsRes.json?.items ?? []).find((it) => it.title === c1.title)
    const restC2 = (restItemsRes.json?.items ?? []).find((it) => it.title === c2.title)
    c.eq(restC1?.owner?.id, exec82.id, '恢复后 C1 负责人仍为生效指派 exec82')
    c.eq(restC2?.owner?.id, fx.u.member.id, '恢复后 C2 保留人工改派的当前负责人 member')
    expectError(c, await api(outsider, 'POST', `/department-undertakings/${ru8.id}/assignments`, { childItemId: restC1.id, assigneeId: exec81.id }), 409, 'child_already_assigned', '恢复后生效指派唯一性仍受保护')
    const reassignRest = await api(outsider, 'POST', `/department-undertakings/${ru8.id}/assignments`, { childItemId: restC2.id, assigneeId: exec81.id })
    if (expectStatus(c, reassignRest, 201, '恢复后仍可对已撤回的子项重新指派')) {
      c.eq(await ownerOf(restC2.id), exec81.id, '恢复副本重新指派生效：C2 负责人→exec81')
      c.eq((await api(outsider, 'GET', `/projects/${newId8}/department-undertakings`)).json?.items?.[0]?.assignments?.length, 4, '恢复副本新增 1 条 active 历史，共 4 条')
    }

    // 归档只读：作用于原 p8；备份恢复不影响原项目。撤回请求必须 409 project_archived 且无任何副作用。
    const arc8 = await api(owner, 'GET', `/projects/${pid8}/archive-check`)
    if (!expectStatus(c, arc8, 200, '撤回回归项目归档前预检')) return
    const blockers8 = Array.isArray(arc8.json?.blockers) ? arc8.json.blockers : []
    const payload8 = { status: 'archived' }
    if (blockers8.length) {
      payload8.closeout = { resolutions: blockers8.map((b) => ({ kind: b.kind, id: b.id, disposition: 'waived', note: '撤回回归：归档冻结部门指派历史' })) }
    }
    const archived8 = await api(owner, 'PATCH', `/projects/${pid8}`, payload8)
    if (!expectStatus(c, archived8, 200, '归档撤回回归项目')) return
    const beforeAudit = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'department_assignment'", [pid8])[0]?.n
    const beforeNotif = q('SELECT COUNT(*) AS n FROM notifications WHERE project_id = ?', [pid8])[0]?.n
    const beforeReject = rejectCount8()
    expectError(c, await revoke(owner, a2.id, { reason: '归档后不应允许撤回' }), 409, 'project_archived', '归档后 owner 也不能撤回生效指派')
    expectError(c, await revoke(member, a2.id, { reason: '归档后成员代办不应允许撤回' }), 409, 'project_archived', '归档后 member 不能代办撤回')
    const a2After = q('SELECT revoked_at, revoked_by, revoke_reason FROM department_assignments WHERE id = ?', [a2.id])[0]
    c.eq(a2After?.revoked_at ?? null, null, '归档后被拒撤回没有写入 revoked_at')
    c.eq(await ownerOf(c1.id), exec82.id, '归档后被拒撤回没有改变 C1 负责人 exec82')
    c.eq(n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'department_assignment'", [pid8])[0]?.n), n(beforeAudit), '归档被拒撤回不新增业务审计')
    c.eq(rejectCount8(), beforeReject, '归档被拒撤回不误写 reject 审计')
    c.eq(n(q('SELECT COUNT(*) AS n FROM notifications WHERE project_id = ?', [pid8])[0]?.n), n(beforeNotif), '归档被拒撤回不新增通知')
    expectStatus(c, await api(viewer, 'GET', `/projects/${pid8}/department-undertakings`), 200, '归档后只读成员仍可读取撤回历史')
    c.note(`p8=${pid8}：a1 撤销并恢复 owner，再指派 exec82；a3 撤销但保留人工负责人 member；备份恢复得到 ${newId8} 并再次指派成功；归档后撤回 409 且无副作用`)
  })
}
