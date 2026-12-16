// FR-07 影响视野契约检查（IM-01～IM-05）：真实 Spring Boot + MySQL。
// 覆盖：只读权限与响应契约、下游闭包/关键路径/等待传导、瓶颈热点分类与证据、
// 排期比较的全部状态（clear/ordered/conflict/undetermined/done、同日边界、逾期、未排期），
// 以及阻塞等待对象 waitingOn 的持久化、清除、审计与校验。
import {
  api,
  ctx,
  expectError,
  expectKeys,
  expectStatus,
  makeSession,
  runCheck,
} from './harness.mjs'

const G = 'FR-07 影响视野'
const ids = (list) => (Array.isArray(list) ? list.map((i) => i.id) : [])
const codes = (list) => (Array.isArray(list) ? list.map((i) => i.code) : [])

export async function runImpactChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const DAY = 86_400_000
  const now = new Date()
  const baseMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 30 * DAY
  /** 相对基准日（UTC 今天 +30 天）偏移 n 天的 YYYY-MM-DD */
  const dt = (n) => new Date(baseMs + n * DAY).toISOString().slice(0, 10)
  const dates = { F: dt(14), U1: dt(-5), D1: dt(0), D2: dt(24), D3: dt(9), D5: dt(20), D6: dt(22), D4: dt(14), past: dt(-31) }
  const fx = { key: `IM${rnd}A`, pid: '', stageId: '', u: {}, item: {}, impact: {} }

  const owner = makeSession('impactOwner')
  const member = makeSession('impactMember')
  const viewer = makeSession('impactViewer')
  const outsider = makeSession('impactOutsider')
  const anon = makeSession('impactAnon')

  const register = async (session, key, name, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_im_${token}_${key}`,
      name,
      password: 'Impact@12345',
      email: `im_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  const newItem = async (c, key, body) => {
    const res = await api(owner, 'POST', '/items', {
      projectId: fx.pid,
      stageId: fx.stageId,
      type: 'task',
      ownerId: fx.u.owner?.id,
      acceptance: [{ text: '验证影响分析结构', done: false }],
      ...body,
    })
    if (!expectStatus(c, res, 201, `创建事项 ${key}`)) return null
    fx.item[key] = res.json
    return res.json
  }

  const depend = async (c, childKey, parentKey) => {
    const res = await api(owner, 'POST', `/items/${fx.item[childKey]?.id}/dependencies`, {
      dependsOnItemId: fx.item[parentKey]?.id,
    })
    if (!expectStatus(c, res, 201, `依赖 ${childKey} → ${parentKey}`)) return false
    return true
  }

  const getImpact = async (session, key) => {
    const res = await api(session, 'GET', `/items/${fx.item[key]?.id}/impact`)
    if (res.status !== 200) return { res, data: null }
    return { res, data: res.json }
  }

  const patchItem = (key, body) => api(owner, 'PATCH', `/items/${fx.item[key]?.id}`, body)

  // ───────────────────────── IM-01：夹具、契约与只读权限 ─────────────────────────
  await runCheck(G, 'IM-01', '影响分析接口契约与访问控制（owner/member/viewer 可读，非成员/匿名拒绝）', async (c) => {
    fx.u.owner = await register(owner, 'owner', `影响负责人-${suffix}`, c)
    fx.u.member = await register(member, 'member', `影响成员-${suffix}`, c)
    fx.u.viewer = await register(viewer, 'viewer', `影响只读-${suffix}`, c)
    fx.u.outsider = await register(outsider, 'outsider', `影响外部-${suffix}`, c)
    if (!fx.u.owner || !fx.u.member || !fx.u.viewer || !fx.u.outsider) return

    const pr = await api(owner, 'POST', '/projects', {
      name: `影响视野回归 ${suffix}`, goal: '验证 FR-07 全量影响分析', key: fx.key,
    })
    if (!expectStatus(c, pr, 201, '创建影响分析项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[fx.u.member, 'member'], [fx.u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取项目阶段')) return
    fx.stageId = st.json?.items?.[0]?.id ?? ''
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    // 构造受控 DAG（编号按创建顺序递增）：
    //   U1(done) ─┐
    //   U2(doing) ─┴→ F ─→ D1(blocked) ─→ D3
    //                    │            └──→ D4 ─→ D5
    //                    │                    └→ D6
    //                    └→ D2 ─────────────→ D3 / D5
    // 其中 D3、D5 为两个受影响前置的汇合点，D1/D2/D4 为多路分支点。
    if (!(await newItem(c, 'U1', { title: `已完成前置 U1-${suffix}`, status: 'done', dueDate: dates.U1 }))) return
    if (!(await newItem(c, 'U2', { title: `等待中的前置 U2-${suffix}`, status: 'doing' }))) return
    if (!(await newItem(c, 'F', { title: `影响分析焦点 F-${suffix}`, status: 'doing', dueDate: dates.F }))) return
    if (!(await newItem(c, 'D1', { title: `阻塞下游 D1-${suffix}`, status: 'doing', dueDate: dates.D1, ownerId: fx.u.member.id }))) return
    if (!(await newItem(c, 'D2', { title: `分支下游 D2-${suffix}`, status: 'doing', dueDate: dates.D2 }))) return
    if (!(await newItem(c, 'D3', { title: `汇合下游 D3-${suffix}`, status: 'todo', dueDate: dates.D3 }))) return
    if (!(await newItem(c, 'D4', { title: `未排期分支 D4-${suffix}`, status: 'todo' }))) return
    if (!(await newItem(c, 'D5', { title: `长路径下游 D5-${suffix}`, status: 'todo', dueDate: dates.D5 }))) return
    if (!(await newItem(c, 'D6', { title: `第二名分支 D6-${suffix}`, status: 'todo', dueDate: dates.D6 }))) return

    if (!(await depend(c, 'F', 'U1')) || !(await depend(c, 'F', 'U2')) || !(await depend(c, 'D1', 'F'))) return
    if (!(await depend(c, 'D2', 'F')) || !(await depend(c, 'D3', 'D1')) || !(await depend(c, 'D3', 'D2'))) return
    if (!(await depend(c, 'D4', 'D1')) || !(await depend(c, 'D5', 'D4')) || !(await depend(c, 'D5', 'D2'))) return
    if (!(await depend(c, 'D6', 'D4'))) return

    const blocked = await api(owner, 'POST', `/items/${fx.item.D1.id}/block`, {
      reason: '等待外部接口联调结果', waitingOn: '供应商接口团队',
    })
    if (!expectStatus(c, blocked, 200, '阻塞 D1 并登记等待对象')) return
    c.eq(blocked.json?.waitingOn, '供应商接口团队', '阻塞接口返回 waitingOn')
    c.eq(blocked.json?.blocked, true, '阻塞接口返回 blocked=true')
    fx.blockedOriginal = blocked.json

    // 契约：三种项目成员都可读（读模型不暴露写操作）。
    for (const [label, session] of [['owner', owner], ['member', member], ['viewer', viewer]]) {
      const snapshot = await getImpact(session, 'F')
      if (!expectStatus(c, snapshot.res, 200, `${label} 读取影响分析`)) return
      if (label === 'owner') fx.impact.initial = snapshot.data
      expectKeys(c, snapshot.data, [
        'projectId', 'generatedAt', 'focus', 'upstream', 'downstream',
        'longestPath', 'waitingFor', 'waitingBy', 'bottlenecks', 'schedule',
      ], `${label} 影响分析顶层字段`)
      expectKeys(c, snapshot.data.focus, [
        'id', 'code', 'title', 'type', 'status', 'owner', 'stage', 'dueDate', 'blocked', 'blockReason', 'waitingOn',
      ], `${label} focus 摘要字段`)
      expectKeys(c, snapshot.data.schedule, [
        'asOf', 'status', 'summary', 'focusDueDate', 'focusOverdue',
        'pendingDownstreamCount', 'datedDownstreamCount', 'conflicts', 'unscheduled',
      ], `${label} schedule 字段`)
    }
    const data = fx.impact.initial
    c.eq(data?.projectId, fx.pid, 'projectId 与路径项目一致')
    c.match(data?.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'generatedAt 为 ISO 时间')
    c.eq(data?.focus?.id, fx.item.F.id, 'focus.id 为当前事项')
    c.eq(data?.focus?.code, fx.item.F.code, 'focus.code')
    c.eq(data?.focus?.owner?.id, fx.u.owner.id, 'focus.owner.id')
    c.eq(data?.focus?.stage?.id, fx.stageId, 'focus.stage.id')
    c.eq(data?.focus?.waitingOn, null, '未阻塞事项 waitingOn 为 null')
    for (const side of ['upstream', 'downstream']) {
      expectKeys(c, data?.[side], ['directCount', 'reachableCount', 'items'], `${side} 结构`)
    }
    expectKeys(c, data?.longestPath, ['hops', 'items'], 'longestPath 结构')
    c.match(data?.schedule?.asOf, /^\d{4}-\d{2}-\d{2}$/, 'schedule.asOf 为日期')

    // 非成员、匿名、不存在与其他项目的路径边界。
    expectError(c, await api(outsider, 'GET', `/items/${fx.item.F.id}/impact`), 403, 'forbidden', '非成员读取影响分析')
    expectError(c, await api(anon, 'GET', `/items/${fx.item.F.id}/impact`), 401, 'unauthorized', '匿名读取影响分析')
    expectError(c, await api(owner, 'GET', '/items/IM-9999/impact'), 404, 'not_found', '不存在事项影响分析')
    const otherProject = await api(outsider, 'POST', '/projects', {
      name: `外部项目 ${suffix}`, goal: '验证跨项目不可读', key: `IX${rnd}A`,
    })
    if (expectStatus(c, otherProject, 201, '外部用户创建自有项目')) {
    const st2 = await api(outsider, 'GET', `/projects/${otherProject.json?.id}/stages`)
      if (expectStatus(c, st2, 200, '外部项目阶段')) {
        const otherItem = await api(outsider, 'POST', '/items', {
          projectId: otherProject.json.id, stageId: st2.json?.items?.[0]?.id, type: 'task',
          ownerId: fx.u.outsider.id, title: '外部项目私有事项', acceptance: [{ text: '不可泄露', done: false }],
        })
        if (expectStatus(c, otherItem, 201, '外部项目事项')) {
          expectError(c, await api(owner, 'GET', `/items/${otherItem.json.id}/impact`), 403, 'forbidden', '项目 owner 读取未加入项目的影响分析')
        }
      }
    }
    c.note(`项目 ${fx.pid}，9 个事项，DAG 依赖 10 条；owner/member/viewer 均 200，非成员 403，匿名 401，不存在 404`)
  })

  // ───────────────────────── IM-02：闭包、最长路径与等待传导 ─────────────────────────
  await runCheck(G, 'IM-02', '下游闭包、最长关键路径、等待前置与等待下游传导', async (c) => {
    const { res, data } = await getImpact(member, 'F')
    if (!expectStatus(c, res, 200, 'member 读取 F 影响')) return
    fx.impact.initial = data
    const item = fx.item

    const upSorted = [item.U1, item.U2].sort((a, b) => a.code.localeCompare(b.code))
    c.eq(data.upstream.directCount, 2, 'F 直接上游 2 项')
    c.eq(data.upstream.reachableCount, 2, 'F 可达上游 2 项')
    c.eq(ids(data.upstream.items).join(','), ids(upSorted).join(','), 'upstream.items 按事项编号升序')

    const downSorted = [item.D1, item.D2, item.D3, item.D4, item.D5, item.D6].sort((a, b) => a.code.localeCompare(b.code))
    c.eq(data.downstream.directCount, 2, 'F 直接下游 2 项')
    c.eq(data.downstream.reachableCount, 6, 'F 可达下游 6 项')
    c.eq(ids(data.downstream.items).join(','), ids(downSorted).join(','), 'downstream.items 为全量可达闭包并按编号升序')
    c.ok(!ids(data.downstream.items).includes(item.F.id), '下游闭包不包含焦点自身')
    c.eq(data.downstream.items.find((i) => i.id === item.D1.id)?.waitingOn, '供应商接口团队', '下游 D1 摘要携带 waitingOn')
    c.eq(data.downstream.items.find((i) => i.id === item.D1.id)?.blocked, true, '下游 D1 摘要 blocked=true')
    c.eq(data.downstream.items.find((i) => i.id === item.D2.id)?.waitingOn, null, '未阻塞摘要 waitingOn=null')

    // 最长路径：F→D1→D4→D5 与 F→D1→D4→D6 同为 3 跳，取编号较小的 D5。
    c.eq(data.longestPath.hops, 3, 'F 最长下游路径 3 跳')
    c.eq(ids(data.longestPath.items).join(','), [item.F, item.D1, item.D4, item.D5].map((i) => i.id).join(','), '最长路径 F→D1→D4→D5（同长取小编号）')
    c.eq(codes(data.longestPath.items).join(','), [item.F, item.D1, item.D4, item.D5].map((i) => i.code).join(','), '最长路径返回按路径顺序的摘要')

    // 等待传导只统计直接相邻、尚未完成的事项。
    c.eq(ids(data.waitingFor).join(','), item.U2.id, 'F 等待前置仅未完成的 U2（已完成 U1 排除）')
    c.eq(ids(data.waitingBy).join(','), [item.D1, item.D2].sort((a, b) => a.code.localeCompare(b.code)).map((i) => i.id).join(','), 'F 等待下游仅直接未完成的 D1、D2')
    c.eq(data.waitingBy.find((i) => i.id === item.D1.id)?.waitingOn, '供应商接口团队', 'waitingBy 中 D1 带 wait 对象')

    // 从 D1 看：上游只等进行中的焦点 F；下游 D3、D4 尚未完成（间接节点不混入）。
    const d1 = await getImpact(viewer, 'D1')
    if (!expectStatus(c, d1.res, 200, 'viewer 读取 D1 影响')) return
    c.eq(ids(d1.data.waitingFor).join(','), item.F.id, 'D1 等待进行中的前置 F')
    c.eq(ids(d1.data.waitingBy).join(','), [item.D3, item.D4].sort((a, b) => a.code.localeCompare(b.code)).map((i) => i.id).join(','), 'D1 阻塞的直接下游 D3、D4')
    c.eq(d1.data.upstream.reachableCount, 3, 'D1 可达上游含 F、U1、U2')
    c.eq(d1.data.longestPath.hops, 2, 'D1 最长下游路径 2 跳')
    c.eq(codes(d1.data.longestPath.items).join(','), [item.D1, item.D4, item.D5].map((i) => i.code).join(','), 'D1→D4→D5 为最长路径')

    // 已完成事项不等待任何前置，也不阻塞任何下游；叶子节点 clear。
    const u1 = await getImpact(viewer, 'U1')
    if (expectStatus(c, u1.res, 200, '读取已完成 U1 影响')) {
      c.eq(u1.data.waitingFor.length, 0, '已完成 U1.waitingFor 为空（不等待未完成前置）')
      c.eq(u1.data.waitingBy.length, 0, '已完成 U1.waitingBy 为空（不再阻塞下游）')
      c.eq(u1.data.longestPath.hops, 4, 'U1 最长下游路径 U1→F→D1→D4→D5 共 4 跳')
      c.eq(u1.data.longestPath.items[0]?.id, item.U1.id, 'U1 路径首项为自身')
    }
    const d3 = await getImpact(viewer, 'D3')
    if (expectStatus(c, d3.res, 200, '读取叶子 D3 影响')) {
      c.eq(d3.data.waitingFor.length, 2, 'D3 有 2 项直接前置等待')
      c.eq(d3.data.waitingBy.length, 0, 'D3 无下游等待')
      c.eq(d3.data.longestPath.hops, 0, '叶子节点最长路径 0 跳')
      c.eq(d3.data.longestPath.items.length, 0, '叶子节点无下游路径，longestPath.items 为空数组')
    }
    c.note('F：直接下游 2 / 可达 6；最长路径 3 跳 F→D1→D4→D5；等待前置 U2、等待下游 D1/D2；D1 下游汇合与分支符合结构')
  })

  // ───────────────────────── IM-03：瓶颈热点与证据 ─────────────────────────
  await runCheck(G, 'IM-03', '下游瓶颈定位：阻塞、多前置汇合、多下游分支及其证据', async (c) => {
    const { res, data } = await getImpact(viewer, 'F')
    if (!expectStatus(c, res, 200, '读取 F 瓶颈')) return
    fx.impact.initial = data
    const item = fx.item
    const spots = data.bottlenecks || []
    c.eq(spots.map((s) => s.item?.id).join(','), [item.D1, item.D2, item.D3, item.D4, item.D5].map((i) => i.id).join(','), '仅下游可达范围内有热点：D1..D5 按编号，D6/上游/焦点不列入')
    const byId = new Map(spots.map((s) => [s.item.id, s]))
    for (const [key, expectedKinds, prereq, branches, reachable] of [
      ['D1', ['blocked', 'branching'], 1, 2, 4],
      ['D2', ['branching'], 1, 2, 2],
      ['D3', ['convergence'], 2, 0, 0],
      ['D4', ['branching'], 1, 2, 2],
      ['D5', ['convergence'], 2, 0, 0],
    ]) {
      const spot = byId.get(item[key].id)
      if (!spot) { c.fail(`缺少 ${key} 热点`); continue }
      c.eq((spot.kinds || []).join(','), expectedKinds.join(','), `${key} 热点类别`)
      c.eq(spot.affectedPrereqCount, prereq, `${key} 受影响前置数`)
      c.eq(spot.directDownstreamCount, branches, `${key} 直接下游数`)
      c.eq(spot.reachableDownstreamCount, reachable, `${key} 可达下游数`)
      expectKeys(c, spot, ['item', 'kinds', 'evidence', 'affectedPrereqCount', 'directDownstreamCount', 'reachableDownstreamCount'], `${key} 热点字段`)
      c.ok(Array.isArray(spot.evidence) && spot.evidence.length >= expectedKinds.length, `${key} 每个热点类别均有证据`)
    }
    const d1 = byId.get(item.D1.id)
    if (d1) {
      c.eq(d1.item.waitingOn, '供应商接口团队', 'D1 热点摘要带等待对象')
      c.ok(d1.evidence.some((line) => line.includes('等待外部接口联调结果')), 'D1 阻塞证据包含原因')
      c.ok(d1.evidence.some((line) => line.includes('供应商接口团队')), 'D1 阻塞证据包含等待对象')
      c.ok(d1.evidence.some((line) => line.includes('2 项直接下游')), 'D1 分支证据说明直接下游数量')
    }
    const d3 = byId.get(item.D3.id)
    if (d3) c.ok(d3.evidence.some((line) => line.includes('2 个直接前置') && line.includes(item.F.code)), 'D3 汇合证据引用受影响前置数及焦点编号')
    c.ok(!byId.has(item.D6.id), '无阻塞/单前置/无分支的 D6 不产生噪音热点')
    c.note('5 处下游热点：D1 阻塞+分支（证据含原因与等待对象）；D3/D5 汇合；D2/D4 分支；D6 不列为热点')
  })

  // ───────────────────────── IM-04：排期传导状态 ─────────────────────────
  await runCheck(G, 'IM-04', '排期传导：冲突、缺排期、有序、同日边界、逾期与已完成等项目状态', async (c) => {
    const item = fx.item
    const f0 = await getImpact(viewer, 'F')
    if (!expectStatus(c, f0.res, 200, '初始 F 排期')) return
    fx.impact.initial = f0.data
    const s0 = f0.data.schedule
    c.eq(s0.status, 'conflict', 'F 初始存在下游早于焦点的排期冲突')
    c.eq(s0.focusOverdue, false, 'F 计划在未来，未逾期')
    c.eq(s0.focusDueDate, dates.F, 'schedule.focusDueDate 为 YYYY-MM-DD')
    c.eq(s0.pendingDownstreamCount, 6, 'F 未完成下游 6 项')
    c.eq(s0.datedDownstreamCount, 5, 'F 有有效计划日期下游 5 项')
    c.eq(s0.conflicts.map((x) => x.item?.id).join(','), [item.D1, item.D3].sort((a, b) => a.code.localeCompare(b.code)).map((i) => i.id).join(','), '冲突仅 D1、D3（D2/D5/D6 日期较晚）')
    c.eq(ids(s0.unscheduled).join(','), item.D4.id, '未排期下游仅 D4')
    const conflictBy = new Map(s0.conflicts.map((x) => [x.item.id, x]))
    c.eq(conflictBy.get(item.D1.id)?.daysEarly, 14, 'D1 早于焦点 14 天')
    c.eq(conflictBy.get(item.D3.id)?.daysEarly, 5, 'D3 早于焦点 5 天')
    c.eq(conflictBy.get(item.D1.id)?.downstreamDueDate, dates.D1, '冲突明细含下游日期')
    c.eq(conflictBy.get(item.D1.id)?.item?.code, item.D1.code, '冲突明细含下游摘要')
    c.ok(s0.summary.includes('发现 2 项') && s0.summary.includes('另有 1 项未排期') && s0.summary.includes('尚不能确定'), '冲突摘要说明冲突数与未排期缺口，不把缺排期当作无风险')
    c.ok(s0.summary.includes(dates.F), '冲突摘要引用焦点计划日期')

    // 焦点自身没有有效排期 → undetermined，不能声称有序。
    const d4missing = await getImpact(viewer, 'D4')
    if (expectStatus(c, d4missing.res, 200, '读取 D4 缺排期焦点')) {
      const s = d4missing.data.schedule
      c.eq(s.status, 'undetermined', 'D4 无计划日期时无法判断')
      c.eq(s.focusDueDate, null, 'D4.focusDueDate=null')
      c.eq(s.pendingDownstreamCount, 2, 'D4 未完成下游 2 项')
      c.eq(s.datedDownstreamCount, 2, 'D4 下游虽登记了日期（dated=2），但焦点缺排期无法比较')
      c.eq(s.unscheduled.length, 0, 'D4 下游 D5、D6 均有日期，未排期缺口仅在焦点自身')
      c.eq(s.conflicts.length, 0, '焦点缺排期时不猜测冲突')
      c.ok(s.summary.includes('未设置有效计划日期') && s.summary.includes('2 项'), '缺焦点日期摘要说明无法比较及其范围')
    }

    // 给 D4 补排期：D5(+20)、D6(+22) 都不早于 D4(+14) → ordered，但仍不能确认工期可行性。
    if (!expectStatus(c, await patchItem('D4', { dueDate: dates.D4 }), 200, 'D4 补计划日期')) return
    const d4ordered = await getImpact(viewer, 'D4')
    if (expectStatus(c, d4ordered.res, 200, '读取 D4 已排期焦点')) {
      const s = d4ordered.data.schedule
      c.eq(s.status, 'ordered', 'D4 补排期后日期顺序正常')
      c.eq(s.datedDownstreamCount, 2, 'D4 下游均有有效日期')
      c.eq(s.conflicts.length, 0, 'D4 无日期冲突')
      c.eq(s.unscheduled.length, 0, 'D4 无未排期下游')
      c.ok(s.summary.includes('交付可行性尚不能确认') && s.summary.includes('未估算工期'), 'ordered 摘要保留产能/工期未估算免责声明')
    }
    const f1 = await getImpact(viewer, 'F')
    if (expectStatus(c, f1.res, 200, 'F 复查')) {
      c.eq(f1.data.schedule.status, 'conflict', 'F 仍有 D1/D3 两处冲突')
      c.eq(f1.data.schedule.datedDownstreamCount, 6, 'D4 补日期后 F 下游 6 项均有日期')
      c.eq(f1.data.schedule.unscheduled.length, 0, 'F 排期缺口已补齐')
      c.eq(f1.data.schedule.conflicts.length, 2, 'F 冲突数仍为 2')
    }

    // 下游未排期（焦点有效）→ undetermined，明确是下游缺口导致。
    if (!expectStatus(c, await patchItem('D6', { dueDate: null }), 200, '临时清空 D6 日期')) return
    const d4gap = await getImpact(viewer, 'D4')
    if (expectStatus(c, d4gap.res, 200, '读取 D4 下游缺排期')) {
      c.eq(d4gap.data.schedule.status, 'undetermined', 'D6 缺日期使 D4 排期无法确定')
      c.eq(ids(d4gap.data.schedule.unscheduled).join(','), item.D6.id, 'D4.unscheduled 仅 D6')
      c.eq(d4gap.data.schedule.datedDownstreamCount, 1, 'D4 有日期下游仅 D5')
      c.ok(d4gap.data.schedule.summary.includes('1 项未完成下游事项未设置有效计划日期'), '下游缺日期摘要说明原因')
    }
    if (!expectStatus(c, await patchItem('D6', { dueDate: dates.D6 }), 200, '恢复 D6 日期')) return

    // 边界：D1 计划日等于焦点计划日不算冲突（只有严格早于才冲突）。
    if (!expectStatus(c, await patchItem('D1', { dueDate: dates.F }), 200, 'D1 调到与焦点同日')) return
    const fEqual = await getImpact(viewer, 'F')
    if (expectStatus(c, fEqual.res, 200, 'F 同日边界')) {
      c.eq(fEqual.data.schedule.conflicts.length, 1, '同日不冲突，仅剩 D3 一处')
      c.eq(fEqual.data.schedule.conflicts[0]?.item?.id, item.D3.id, '同日边界后冲突仅 D3')
      c.ok(fEqual.data.schedule.summary.includes('发现 1 项'), '边界摘要同步为 1 项冲突')
    }
    if (!expectStatus(c, await patchItem('D1', { dueDate: dates.D1 }), 200, '恢复 D1 日期')) return
    const fBack = await getImpact(viewer, 'F')
    if (expectStatus(c, fBack.res, 200, 'F 恢复冲突')) {
      c.eq(fBack.data.schedule.conflicts.length, 2, '恢复 D1 后冲突回到 2 项')
    }

    // 叶子且无未完成下游 → clear。
    const d3clear = await getImpact(viewer, 'D3')
    if (expectStatus(c, d3clear.res, 200, '读取 D3')) {
      c.eq(d3clear.data.schedule.status, 'clear', 'D3 没有下游 → clear')
      c.eq(d3clear.data.schedule.pendingDownstreamCount, 0, 'D3.pendingDownstreamCount=0')
      c.eq(d3clear.data.schedule.conflicts.length, 0, 'D3 无冲突')
      c.eq(d3clear.data.schedule.focusOverdue, false, 'D3 未来日期不逾期')
      c.ok(d3clear.data.schedule.summary.includes('没有未完成的下游事项'), 'clear 摘要说明缺下游而非无风险')
    }

    // 焦点已完成（即使计划日早已过去）→ done，且不再声称阻塞下游。
    const u1done = await getImpact(viewer, 'U1')
    if (expectStatus(c, u1done.res, 200, '读取已完成 U1')) {
      const s = u1done.data.schedule
      c.eq(s.status, 'done', 'U1 已完成 → done')
      c.eq(s.conflicts.length, 0, 'done 清空冲突')
      c.eq(s.unscheduled.length, 0, 'done 清空未排期缺口')
      c.eq(s.focusOverdue, false, '已完成事项不标逾期')
      c.ok(s.summary.includes('已完成') && s.summary.includes('不再阻塞下游'), 'done 摘要明确时间影响解除')
    }

    // 逾期未完成：日期很远的过去，所有下游均有更晚日期（不早于焦点），靠 focusOverdue 单独表达风险。
    if (!expectStatus(c, await patchItem('F', { dueDate: dates.past }), 200, '设置 F 计划日期在过去')) return
    const fOver = await getImpact(viewer, 'F')
    if (expectStatus(c, fOver.res, 200, '读取逾期 F')) {
      const s = fOver.data.schedule
      c.eq(s.focusOverdue, true, 'F 未完成且计划日已过 → focusOverdue=true')
      c.eq(s.status, 'ordered', 'F 逾期但下游日期均不早于已过焦点日 → ordered（逾期另示）')
      c.eq(s.conflicts.length, 0, '逾期不伪造下游日期冲突')
      c.ok(s.summary.includes('已早于评估日') && s.summary.includes('交付可行性尚不能确认'), '逾期提示与可行性免责同时出现')
    }
    if (!expectStatus(c, await patchItem('F', { dueDate: dates.F }), 200, '恢复 F 计划日期')) return
    const fRestored = await getImpact(viewer, 'F')
    if (expectStatus(c, fRestored.res, 200, 'F 日期恢复')) {
      c.eq(fRestored.data.schedule.focusOverdue, false, '恢复未来日期后 focusOverdue=false')
      c.eq(fRestored.data.schedule.status, 'conflict', '恢复后再次识别 2 项冲突')
    }
    c.note('已验证 conflict/undetermined（焦点缺日期与下游缺日期）/ordered/clear/done、同日不冲突、逾期 ordered 且带免责；D4/D6/D1/F 已恢复')
  })

  // ───────────────────────── IM-05：等待对象持久化、审计与校验 ─────────────────────────
  await runCheck(G, 'IM-05', 'waitingOn 持久化到 items 与影响分析，解除/重阻塞清空或更新，并写入审计与校验', async (c) => {
    const item = fx.item
    const d1Id = item.D1.id
    const path = `/items/${d1Id}/impact`

    const raw0 = await api(owner, 'GET', `/items/${d1Id}`)
    if (expectStatus(c, raw0, 200, '读取 D1 详情')) {
      c.eq(raw0.json?.blocked, true, 'D1 持久化 blocked=true')
      c.eq(raw0.json?.blockReason, '等待外部接口联调结果', 'D1 持久化阻塞原因')
      c.eq(raw0.json?.waitingOn, '供应商接口团队', 'D1 详情持久化 waitingOn')
    }

    // 校验在写入前发生；对已阻塞事项提交非法 waitingOn/缺原因应 400。
    const tooLong = await api(owner, 'POST', `/items/${d1Id}/block`, { reason: '重复阻塞', waitingOn: '等'.repeat(201) })
    if (expectError(c, tooLong, 400, 'validation_error', 'waitingOn 超过 200 字')) {
      c.ok((tooLong.json?.error?.details || []).some((d) => d.path === 'waitingOn'), 'waitingOn 校验错误定位 path=waitingOn')
    }
    const noReason = await api(owner, 'POST', `/items/${d1Id}/block`, { waitingOn: '只有等待对象' })
    if (expectError(c, noReason, 400, 'validation_error', '阻塞缺少 reason')) {
      c.ok((noReason.json?.error?.details || []).some((d) => d.path === 'reason'), 'reason 校验错误定位 path=reason')
    }
    expectError(c, await api(viewer, 'POST', `/items/${d1Id}/block`, { reason: '只读不可操作' }), 403, 'forbidden', 'viewer 不能修改阻塞')

    // 解除阻塞：waitingOn、blockReason 必须清空，影响分析立即反映。
    const unblocked = await api(owner, 'DELETE', `/items/${d1Id}/block`)
    if (!expectStatus(c, unblocked, 200, '解除 D1 阻塞')) return
    c.eq(unblocked.json?.blocked, false, '解除后 blocked=false')
    c.eq(unblocked.json?.blockReason, null, '解除后 blockReason 清空')
    c.eq(unblocked.json?.waitingOn, null, '解除后 waitingOn 清空')
    const afterUnblock = await getImpact(viewer, 'D1')
    if (expectStatus(c, afterUnblock.res, 200, '解除后读取 D1 影响')) {
      c.eq(afterUnblock.data.focus.waitingOn, null, '解除后影响分析不再返回旧等待对象')
      c.eq(afterUnblock.data.focus.blocked, false, '解除后影响分析 focus.blocked=false')
    }
    const fUnblocked = await getImpact(viewer, 'F')
    if (expectStatus(c, fUnblocked.res, 200, '解除后读取 F 影响')) {
      const d1Summary = fUnblocked.data.downstream.items.find((n) => n.id === d1Id)
      c.eq(d1Summary?.waitingOn, null, '解除后下游摘要 waitingOn=null')
      c.eq(d1Summary?.blocked, false, '解除后下游摘要 blocked=false')
      const d1Spot = fUnblocked.data.bottlenecks.find((b) => b.item.id === d1Id)
      c.eq((d1Spot?.kinds || []).join(','), 'branching', '解除后 D1 只保留分支热点，不再列为 blocked')
      c.ok(!(d1Spot?.evidence || []).some((line) => line.includes('等待外部接口联调结果') || line.includes('供应商接口团队')), '解除后证据不再引用旧阻塞原因/等待对象')
      c.eq(ids(fUnblocked.data.waitingBy).includes(d1Id), true, '解除后未完成的 D1 仍作为焦点下游等待推进')
    }
    expectError(c, await api(owner, 'DELETE', `/items/${d1Id}/block`), 409, 'conflict', '重复解除返回冲突')

    // 重新阻塞，写入新的原因/等待对象 → 影响分析立即可见。
    const reblocked = await api(member, 'POST', `/items/${d1Id}/block`, {
      reason: '重新等待压测环境', waitingOn: '  性能测试组  ',
    })
    if (!expectStatus(c, reblocked, 200, '成员重新阻塞 D1')) return
    const savedWait = reblocked.json?.waitingOn
    c.ok(typeof savedWait === 'string' && savedWait.includes('性能测试组'), '重新阻塞返回新的 waitingOn')
    c.ok(!/^\s|\s$/.test(savedWait || ''), 'waitingOn 两端空白被裁剪')
    c.eq(savedWait, '性能测试组', 'waitingOn 保存裁剪后的值')
    c.eq(reblocked.json?.blockReason, '重新等待压测环境', '阻塞原因已更新')
    const persisted = await getImpact(viewer, 'D1')
    if (expectStatus(c, persisted.res, 200, '重阻塞后读取 D1 影响')) {
      c.eq(persisted.data.focus.waitingOn, '性能测试组', '重阻塞后影响分析读取最新 waitingOn')
      c.eq(persisted.data.focus.blocked, true, '重阻塞后 blocked=true')
    }
    const fReblocked = await getImpact(viewer, 'F')
    if (expectStatus(c, fReblocked.res, 200, '重阻塞后从 F 读取下游热点')) {
      const spot = fReblocked.data.bottlenecks.find((b) => b.item.id === d1Id)
      c.eq((spot?.kinds || []).join(','), 'blocked,branching', '重阻塞后 D1 重新列为 blocked+branching 热点')
      c.ok(spot?.evidence?.some((line) => line.includes('重新等待压测环境') && line.includes('性能测试组')), '重阻塞后热点证据更新为新原因与新等待对象')
    }

    // 仅填原因不填等待对象：waitingOn 必须为空（旧值不能残留）。
    if (!expectStatus(c, await api(owner, 'DELETE', `/items/${d1Id}/block`), 200, '再次解除 D1')) return
    const reasonOnly = await api(owner, 'POST', `/items/${d1Id}/block`, { reason: '仅等待审批，不指定对象' })
    if (expectStatus(c, reasonOnly, 200, '仅填原因阻塞 D1')) {
      c.eq(reasonOnly.json?.waitingOn, null, '未提供 waitingOn 时返回 null')
      c.eq(reasonOnly.json?.blocked, true, '仅填原因仍正常阻塞')
      const details = await api(owner, 'GET', `/items/${d1Id}`)
      if (expectStatus(c, details, 200, '读取仅原因阻塞详情')) {
        c.eq(details.json?.waitingOn, null, '未提供 waitingOn 时不残留上次的值')
        c.eq(details.json?.blockReason, '仅等待审批，不指定对象', '仅原因阻塞保留新原因')
      }
      const noWaitSpot = await getImpact(viewer, 'F')
      if (expectStatus(c, noWaitSpot.res, 200, '从 F 读取仅原因阻塞影响')) {
        const spot = noWaitSpot.data.bottlenecks.find((b) => b.item.id === d1Id)
        c.eq((spot?.kinds || []).join(','), 'blocked,branching', '无等待对象时仍列出 blocked+branching 热点')
        c.ok(spot?.evidence?.some((line) => line.includes('仅等待审批，不指定对象')), '无等待对象时证据仍包含阻塞原因')
      }
    }

    // 审计：保留既有 block/update 动作名，before/after 含 waitingOn，能追溯变化。
    const audit = await api(owner, 'GET', `/audit?project=${fx.pid}&pageSize=100`)
    if (expectStatus(c, audit, 200, '读取项目审计')) {
      const entries = (audit.json?.items || []).filter((e) => e.targetId === d1Id)
      const blockEntries = entries.filter((e) => e.action === 'block')
      c.ok(blockEntries.length >= 3, 'D1 阻塞审计条目已追加（至少 3 次 block）')
      const texts = entries.map((e) => String(e.detail ?? '')).join('\n')
      c.ok(texts.includes('供应商接口团队'), '首次阻塞审计记录原等待对象')
      c.ok(texts.includes('性能测试组'), '重新阻塞审计记录新等待对象')
      c.ok(texts.includes('等待外部接口联调结果') && texts.includes('仅等待审批，不指定对象'), '解除/重阻塞审计保留前后原因')
      c.ok(blockEntries.some((e) => String(e.detail).includes('"waitingOn"')), '阻塞审计 diff 含 waitingOn 字段')
      c.ok(entries.some((e) => e.actor?.id === fx.u.member.id), '成员重新阻塞操作记入审计 actor')
    }
    c.note('waitingOn 落库/裁剪/清除并直接驱动影响分析；超长与缺原因 400，viewer 403，重复解除 409；审计含前后 waitingOn')
  })
}
