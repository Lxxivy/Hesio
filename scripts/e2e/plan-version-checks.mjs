import { api, ctx, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = 'FR-09 计划版本与依赖变更'

/**
 * FR-09 计划版本、基线保护与依赖变更（真实 Spring Boot + MySQL）。
 * PV-01 项目计划版本是经批准变更的完整快照：初始为空、首次批准生成 v1、权限/审计正确。
 * PV-02 待审批变更在计划前进后变旧：可见差异、批准被 409 拦截且无副作用；重核基线后保留草稿意图并成功生成 v3。
 * PV-03 依赖移除、计划版本单调追加、冻结历史快照不可变；直接编辑也能使待审批申请失效（同版本号下字段差异）。
 * PV-04 依赖校验：非数组、自依赖、未知前置、成环、依赖已取消事项均拒绝且不产生版本/变更。
 * PV-05 退回修订不产生版本；非待审批不可重核；各版本列表/摘要/审计保留。
 */
export async function runPlanVersionChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = { prefix: `PV${rnd}`, ownerId: '', items: {}, v: {}, changes: {} }

  const owner = makeSession('pvOwner')
  const member = makeSession('pvMember')
  const member2 = makeSession('pvMember2')
  const viewer = makeSession('pvViewer')
  const outsider = makeSession('pvOutsider')
  const anon = makeSession('pvAnon')
  const u = {}
  const sorted = (list) => [...(list ?? [])].sort()
  const ids = (list, key = 'id') => (list ?? []).map((x) => x?.[key])

  const register = async (session, role, name, c) => {
    const r = await api(session, 'POST', '/auth/register', {
      username: `e2e_pv_${token}_${role}`, name, password: 'Plan@12345', email: `pv_${role}_${token}@e2e.local`,
    })
    if (!expectStatus(c, r, 201, `注册 ${role}`)) return null
    return r.json?.user ?? null
  }
  const itemBody = (title, ownerId) => ({
    projectId: fx.pid, stageId: fx.stageId, title, type: 'task', ownerId,
    acceptance: [{ text: '计划版本回归验收：结果可追溯、变更可复核', done: false }],
  })
  const createItem = async (c, key, title, ownerId) => {
    const r = await api(owner, 'POST', '/items', itemBody(title, ownerId ?? u.member.id))
    if (!expectStatus(c, r, 201, `创建事项 ${key}`)) return null
    fx.items[key] = r.json
    return r.json
  }
  const getItem = (key) => api(owner, 'GET', `/items/${fx.items[key].id}`)
  const versionsOf = async (c, session = owner) => {
    const r = await api(session, 'GET', `/projects/${fx.pid}/plan-versions`)
    if (!expectStatus(c, r, 200, `${session.name} 读取计划版本`)) return null
    return r.json
  }
  const auditOf = async () => {
    const r = await api(owner, 'GET', `/audit?project=${fx.pid}&pageSize=100`)
    return Array.isArray(r.json?.items) ? r.json.items : []
  }
  const changeList = async () => {
    const r = await api(owner, 'GET', `/changes?project=${fx.pid}&pageSize=100`)
    return Array.isArray(r.json?.items) ? r.json.items : []
  }
  const detailOf = (entry) => {
    if (entry?.detail && typeof entry.detail === 'object') return entry.detail
    try { return JSON.parse(entry?.detail ?? '{}') } catch { return {} }
  }
  const baselineReq = (session, title, items, reason = '端到端验证：计划版本与依赖变更回归') => api(session, 'POST', '/changes', {
    projectId: fx.pid, title, reason, items, reviewers: [u.owner.id],
  })

  await runCheck(G, 'PV-01', '计划版本初始为空；批准首份变更生成 v1 完整快照、版本元数据、依赖预览与审计，读取受项目权限约束', async (c) => {
    u.owner = await register(owner, 'owner', `计划版本 Owner-${suffix}`, c)
    u.member = await register(member, 'member', `计划版本 成员-${suffix}`, c)
    u.member2 = await register(member2, 'member2', `计划版本 成员2-${suffix}`, c)
    u.viewer = await register(viewer, 'viewer', `计划版本 只读-${suffix}`, c)
    u.outsider = await register(outsider, 'outsider', `计划版本 外部-${suffix}`, c)
    if (!u.owner || !u.member || !u.member2 || !u.viewer || !u.outsider) return
    fx.ownerId = u.owner.id

    const p = await api(owner, 'POST', '/projects', {
      name: `计划版本与依赖回归 ${suffix}`, goal: '验证批准产生快照版本、基线陈旧拦截与依赖变更闭环', key: `${fx.prefix}P`,
    })
    if (!expectStatus(c, p, 201, '创建主项目')) return
    fx.pid = p.json?.id
    for (const [user, role] of [[u.member, 'member'], [u.member2, 'member'], [u.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `邀请 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取阶段')) return
    fx.stageId = st.json?.items?.[0]?.id
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    fx.items.A = await createItem(c, 'A', `计划基线-架构-${suffix}`, u.owner.id)
    fx.items.B = await createItem(c, 'B', `计划基线-实现-${suffix}`, u.member.id)
    fx.items.C = await createItem(c, 'C', `计划基线-联调-${suffix}`, u.member2.id)
    if (!fx.items.A || !fx.items.B || !fx.items.C) return

    const initial = await versionsOf(c)
    if (!initial) return
    c.eq(initial.currentVersion, 0, '新项目 currentVersion=0')
    c.eq(initial.total, 0, '新项目 total=0')
    c.ok(Array.isArray(initial.versions) && initial.versions.length === 0, '新项目 versions=[]')
    for (const [sess, label] of [[member, '协作成员可读'], [viewer, '只读成员可读']]) {
      const gc = await api(sess, 'GET', `/projects/${fx.pid}/plan-versions`)
      expectStatus(c, gc, 200, `${label}计划版本`)
      if (gc.status === 200) c.eq(gc.json?.currentVersion, 0, `${label} currentVersion=0`)
    }
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/plan-versions`), 403, 'forbidden', '非成员不可读计划版本')
    expectError(c, await api(anon, 'GET', `/projects/${fx.pid}/plan-versions`), 401, 'unauthorized', '匿名不可读计划版本')

    const v1res = await baselineReq(member, `首版计划基线-${suffix}`, [
      { itemId: fx.items.A.id, dueDate: '2027-03-01' },
      { itemId: fx.items.B.id, dueDate: '2027-03-10', ownerId: u.member.id, dependsOnItemIds: [fx.items.A.id] },
      { itemId: fx.items.C.id, dueDate: '2027-02-01' },
    ])
    if (!expectStatus(c, v1res, 201, '成员提交首版计划变更')) return
    fx.changes.v1 = v1res.json
    const cr1 = v1res.json
    c.eq(cr1.status, 'pending', '首份变更初始 pending')
    c.eq(cr1.baselineVersion, 0, '首份变更 baselineVersion=0（无版本基线）')
    c.eq(cr1.appliedVersion, null, '未批准 appliedVersion=null')
    c.eq(cr1.currentVersion, 0, '提交时 currentVersion=0')
    c.eq(cr1.baselineReview?.legacy, false, '基线 0 不是 legacy')
    c.eq(cr1.baselineReview?.pending, true, '提交后 baselineReview.pending=true')
    c.eq(cr1.baselineReview?.stale, false, '新申请 stale=false')
    c.ok(Array.isArray(cr1.baselineReview?.differences) && cr1.baselineReview.differences.length === 0, '新申请 differences=[]')
    const p1BeforeA = cr1.before?.items?.find((it) => it.id === fx.items.A.id)
    const p1BeforeB = cr1.before?.items?.find((it) => it.id === fx.items.B.id)
    const p1AfterB = cr1.after?.items?.find((it) => it.itemId === fx.items.B.id)
    c.ok(Array.isArray(p1BeforeA?.dependsOn) && p1BeforeA.dependsOn.length === 0, 'v1 提交前 A.dependsOn=[]')
    c.ok(Array.isArray(p1BeforeB?.dependsOn) && p1BeforeB.dependsOn.length === 0, 'v1 提交前 B.dependsOn=[]')
    c.eq(JSON.stringify(p1AfterB?.after?.dependsOn), JSON.stringify([fx.items.A.id]), 'v1 after 快照含新依赖 B→A')
    c.ok(String(cr1.after?.text ?? '').includes('计划调整 3 个事项'), '变更影响文案汇总 3 个事项')
    c.eq((await versionsOf(c))?.total, 0, '待审批期间尚不产生版本')

    const v1approved = await api(owner, 'POST', `/changes/${encodeURIComponent(cr1.id)}/approve`, { note: '同意，建立首版基线' })
    if (!expectStatus(c, v1approved, 200, 'owner 批准首份计划变更')) return
    c.eq(v1approved.json?.status, 'approved', '批准后 status=approved')
    c.eq(v1approved.json?.baselineVersion, 0, '批准后保留 baselineVersion=0')
    c.eq(v1approved.json?.appliedVersion, 1, '批准后 appliedVersion=1')
    c.eq(v1approved.json?.currentVersion, 1, '批准后 currentVersion=1')
    c.eq(v1approved.json?.appliedVersion, v1approved.json?.currentVersion, 'appliedVersion 等于 currentVersion')
    c.eq(v1approved.json?.baselineReview?.pending, false, '批准后 baselineReview.pending=false')
    c.eq(v1approved.json?.baselineReview?.stale, false, '批准后 baselineReview.stale=false')
    c.ok(Array.isArray(v1approved.json?.baselineReview?.differences) && v1approved.json.baselineReview.differences.length === 0, '已决定变更不再报 stale differences')

    const v1 = await versionsOf(c)
    if (!v1) return
    fx.v[1] = v1
    c.eq(v1.currentVersion, 1, '批准后 currentVersion=1')
    c.eq(v1.total, 1, '批准后 total=1')
    c.eq(v1.versions?.length, 1, '批准后 versions 长度 1')
    const ver1 = v1.versions?.[0]
    c.eq(ver1?.version, 1, '版本号 v1')
    c.ok(typeof ver1?.id === 'string' && ver1.id.length > 0, '版本 id 非空')
    c.eq(ver1?.projectId, fx.pid, '版本 projectId 正确')
    c.eq(ver1?.changeRequestId, cr1.id, '版本关联 changeRequestId')
    c.eq(ver1?.changeCode, cr1.code, '版本 changeCode 对应变更')
    c.eq(ver1?.changeTitle, cr1.title, '版本 changeTitle 对应标题')
    c.eq(ver1?.summary?.code, cr1.code, 'summary.code 对应变更')
    c.eq(ver1?.summary?.title, cr1.title, 'summary.title 对应标题')
    c.eq(JSON.stringify(ver1?.summary?.appliedItems), JSON.stringify([fx.items.A.id, fx.items.B.id, fx.items.C.id]), 'summary.appliedItems 三事项顺序')
    c.eq(ver1?.summary?.itemCount, 3, 'summary.itemCount=3')
    c.eq(ver1?.summary?.addedDependencies?.length, 1, 'summary 新增依赖 1 条')
    c.eq(ver1?.summary?.addedDependencies?.[0]?.itemId, fx.items.B.id, 'summary 新增依赖 itemId=B')
    c.eq(ver1?.summary?.addedDependencies?.[0]?.dependsOnItemId, fx.items.A.id, 'summary 新增依赖 dependsOnItemId=A')
    c.eq(ver1?.summary?.removedDependencies?.length, 0, 'summary 移除依赖为空')
    c.eq(ver1?.createdBy?.id, u.owner.id, 'createdBy 为批准人 owner')
    c.match(ver1?.createdAt, /^\d{4}-\d{2}-\d{2}T/, 'createdAt ISO 时间')
    c.eq(ver1?.snapshot?.length, 3, 'v1 是项目完整计划快照（3 事项）')
    const snapB = ver1?.snapshot?.find((it) => it.id === fx.items.B.id)
    const snapA = ver1?.snapshot?.find((it) => it.id === fx.items.A.id)
    const snapC = ver1?.snapshot?.find((it) => it.id === fx.items.C.id)
    c.eq(JSON.stringify(snapB?.dependsOn), JSON.stringify([fx.items.A.id]), 'v1 快照 B.dependsOn=[A]')
    c.eq(snapB?.dueDate, '2027-03-10', 'v1 快照 B.dueDate 应用')
    c.eq(snapB?.ownerId, u.member.id, 'v1 快照 B.ownerId 应用')
    c.eq(snapA?.dueDate, '2027-03-01', 'v1 快照 A.dueDate 应用')
    c.eq(snapC?.dueDate, '2027-02-01', 'v1 快照 C.dueDate 应用')
    c.ok(typeof snapB?.code === 'string' && snapB.code.length > 0 && snapB.title === fx.items.B.title, '快照行带 code/title')

    const gotB = await getItem('B')
    if (expectStatus(c, gotB, 200, '读取已应用事项 B')) {
      c.eq(gotB.json?.dueDate, '2027-03-10', '事项 B.dueDate 已应用')
      c.eq(gotB.json?.dependsOn?.length, 1, '事项 B 依赖引用 1 条')
      c.eq(gotB.json?.dependsOn?.[0]?.id, fx.items.A.id, '事项 B 依赖 A')
    }
    const audit1 = await auditOf()
    const addEntry = audit1.find((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.B.id}->${fx.items.A.id}`)
    c.ok(Boolean(addEntry), '审计包含依赖新增 B→A（item_dependency update）')
    if (addEntry) c.ok(String(addEntry.detail ?? '').includes(`计划变更 ${cr1.code} 新增前置依赖`), '依赖新增审计 detail 关联变更编号')
    const approve1 = audit1.find((e) => e.action === 'approve' && e.targetType === 'change_request' && e.targetId === cr1.id)
    if (c.ok(Boolean(approve1), '审计包含批准首份变更')) c.ok(String(approve1.detail ?? '').includes('生成计划版本 V1'), '批准审计 detail 记录生成计划版本 V1')
    c.note(`项目 ${fx.pid}，版本 ${ver1?.id} v1，变更 ${cr1.code}；snapshot 3 条；审计含依赖 item_dependency 新增与 approve V1；outside 403/匿名 401`)
  })

  await runCheck(G, 'PV-02', '待审批申请基线陈旧：显示 planVersion/字段/依赖差异，批准 409 无副作用；仅申请人/owner 可重核，重核保留意图后批准生成 v3', async (c) => {
    if (!fx.pid) { c.fail('PV-01 未完成夹具，跳过 PV-02'); return }
    const cr1 = fx.changes.v1
    const p2res = await baselineReq(member, `待审批排期与联调依赖-${suffix}`, [
      { itemId: fx.items.B.id, dueDate: '2027-04-15', dependsOnItemIds: [fx.items.A.id, fx.items.C.id] },
      { itemId: fx.items.C.id, dueDate: '2027-06-01' },
    ])
    if (!expectStatus(c, p2res, 201, '成员提交 P2（等待审批）')) return
    const p2 = p2res.json
    fx.changes.p2 = p2
    c.eq(p2.baselineVersion, 1, 'P2 baselineVersion=1')
    c.eq(p2.baselineReview?.stale, false, '提交时 P2 stale=false')
    c.eq(p2.baselineReview?.pending, true, '提交时 P2 pending=true')
    c.eq(JSON.stringify(sorted(p2.after?.items?.find((it) => it.itemId === fx.items.B.id)?.after?.dependsOn)), JSON.stringify(sorted([fx.items.A.id, fx.items.C.id])), 'P2 after 新增依赖预览 B→[A,C]')
    const p2BeforeC = p2.before?.items?.find((it) => it.id === fx.items.C.id)
    c.eq(p2BeforeC?.dueDate, '2027-02-01', 'P2 before C.dueDate 为 v1 值')

    // 计划在他处前进：owner 提交并批准 P3，修改 B/C 的排期并给 C 增加依赖 A，形成 v2。
    const p3res = await api(owner, 'POST', '/changes', {
      projectId: fx.pid, title: `他处计划调整-${suffix}`, reason: '验证他人已批准的计划前进会使挂起申请变旧',
      items: [
        { itemId: fx.items.B.id, dueDate: '2027-05-01' },
        { itemId: fx.items.C.id, dueDate: '2027-05-20', dependsOnItemIds: [fx.items.A.id] },
      ],
    })
    if (!expectStatus(c, p3res, 201, 'owner 提交 P3')) return
    const p3 = p3res.json
    const p3approved = await api(owner, 'POST', `/changes/${encodeURIComponent(p3.id)}/approve`, { note: '批准新的排期' })
    if (!expectStatus(c, p3approved, 200, 'owner 批准 P3 生成 v2')) return
    c.eq(p3approved.json?.appliedVersion, 2, 'P3 appliedVersion=2')
    const v2 = await versionsOf(c)
    fx.v[2] = v2
    c.eq(v2?.currentVersion, 2, 'P3 后 currentVersion=2')
    c.eq(v2?.versions?.[0]?.snapshot?.find((it) => it.id === fx.items.C.id)?.dueDate, '2027-05-20', 'v2 快照 C.dueDate 更新')
    c.eq(JSON.stringify(v2?.versions?.[0]?.snapshot?.find((it) => it.id === fx.items.C.id)?.dependsOn), JSON.stringify([fx.items.A.id]), 'v2 快照 C.dependsOn=[A]')

    const staleRes = await api(member, 'GET', `/changes/${encodeURIComponent(p2.id)}`)
    if (!expectStatus(c, staleRes, 200, '读取 P2 基线复核')) return
    const stale = staleRes.json
    c.eq(stale.status, 'pending', '陈旧申请仍保持 pending')
    c.eq(stale.baselineVersion, 1, '陈旧 P2 baselineVersion 仍为 1')
    c.eq(stale.currentVersion, 2, '陈旧 P2 currentVersion=2')
    c.eq(stale.appliedVersion, null, '陈旧 P2 appliedVersion=null')
    c.eq(stale.baselineReview?.stale, true, '陈旧 P2 baselineReview.stale=true')
    c.eq(stale.baselineReview?.pending, true, '陈旧 P2 baselineReview.pending=true')
    const diffs = stale.baselineReview?.differences ?? []
    c.ok(diffs.some((d) => d.field === 'planVersion' && d.before === 1 && d.current === 2), '差异含 planVersion 1→2')
    const diffB = diffs.find((d) => d.field === 'dueDate' && d.itemId === fx.items.B.id)
    c.ok(Boolean(diffB) && diffB.before === '2027-03-10' && diffB.current === '2027-05-01', '差异含 B dueDate 2027-03-10→2027-05-01')
    const diffC = diffs.find((d) => d.field === 'dueDate' && d.itemId === fx.items.C.id)
    c.ok(Boolean(diffC) && diffC.before === '2027-02-01' && diffC.current === '2027-05-20', '差异含 C dueDate 2027-02-01→2027-05-20')
    const diffCD = diffs.find((d) => d.field === 'dependsOn' && d.itemId === fx.items.C.id)
    c.ok(Boolean(diffCD) && diffCD.before?.length === 0 && diffCD.current?.[0] === fx.items.A.id, '差异含 C dependsOn []→[A]')
    c.ok(typeof diffB?.code === 'string' && diffB.title === fx.items.B.title, '差异项带事项 code/title')

    const beforeDenied = await versionsOf(c)
    const rejectedApprove = await api(owner, 'POST', `/changes/${encodeURIComponent(p2.id)}/approve`, { note: '尝试在陈旧基线上批准' })
    expectError(c, rejectedApprove, 409, 'plan_baseline_changed', '陈旧基线批准被 409 拦截')
    if (rejectedApprove.status === 409) {
      const details = rejectedApprove.json?.error?.details
      c.eq(details?.baselineVersion, 1, '409 details.baselineVersion=1')
      c.eq(details?.currentVersion, 2, '409 details.currentVersion=2')
      c.ok(Array.isArray(details?.differences) && details.differences.some((d) => d.field === 'planVersion'), '409 details 返回差异列表')
    }
    const afterDenied = await versionsOf(c)
    c.eq(afterDenied?.total, beforeDenied?.total, '被拦截的批准不产生新版本')
    c.eq(afterDenied?.currentVersion, 2, '被拦截后 currentVersion 仍为 2')
    const bAfterDenied = await getItem('B')
    c.eq(bAfterDenied.json?.dueDate, '2027-05-01', '被拦截后 B 仍为 v2 排期')
    c.ok(Array.isArray(bAfterDenied.json?.dependsOn) && bAfterDenied.json.dependsOn.length === 1 && bAfterDenied.json.dependsOn[0].id === fx.items.A.id, '被拦截后 B 依赖仍仅为 A')
    const p2AfterDenied = await api(member, 'GET', `/changes/${encodeURIComponent(p2.id)}`)
    c.eq(p2AfterDenied.json?.status, 'pending', '被拦截后 P2 仍 pending')
    c.eq(p2AfterDenied.json?.appliedVersion, null, '被拦截后 P2 appliedVersion 仍 null')

    // 重核权限：非申请人的协作成员/只读/外部/匿名都不行，且不改变基线。
    expectError(c, await api(member2, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {}), 403, 'forbidden', '非申请人协作成员不可重核')
    expectError(c, await api(viewer, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {}), 403, 'forbidden', '只读成员不可重核')
    expectError(c, await api(outsider, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {}), 403, 'forbidden', '非成员不可重核')
    expectError(c, await api(anon, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {}), 401, 'unauthorized', '匿名不可重核')
    const stillStale = await api(member, 'GET', `/changes/${encodeURIComponent(p2.id)}`)
    c.eq(stillStale.json?.baselineVersion, 1, '未授权重核不改变 P2 基线')
    c.eq(stillStale.json?.baselineReview?.stale, true, '未授权重核后仍 stale')

    // owner 可以代替申请人重核：用最新计划重读 before，同时保留 P2 期望的字段/依赖。
    const reb = await api(owner, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {})
    if (!expectStatus(c, reb, 200, 'owner 重核 P2 基线')) return
    c.eq(reb.json?.status, 'pending', '重核后 P2 仍 pending')
    c.eq(reb.json?.baselineVersion, 2, '重核后 P2 baselineVersion=2')
    c.eq(reb.json?.currentVersion, 2, '重核后 P2 currentVersion=2')
    c.eq(reb.json?.appliedVersion, null, '重核后 appliedVersion 仍 null')
    c.eq(reb.json?.baselineReview?.stale, false, '重核后 stale=false')
    c.eq(reb.json?.baselineReview?.differences?.length, 0, '重核后 differences=[]')
    const rebBeforeB = reb.json?.before?.items?.find((it) => it.id === fx.items.B.id)
    const rebBeforeC = reb.json?.before?.items?.find((it) => it.id === fx.items.C.id)
    c.eq(rebBeforeB?.dueDate, '2027-05-01', '重核后 before B.dueDate 为 v2 当前值')
    c.eq(rebBeforeC?.dueDate, '2027-05-20', '重核后 before C.dueDate 为 v2 当前值')
    c.eq(JSON.stringify(rebBeforeC?.dependsOn), JSON.stringify([fx.items.A.id]), '重核后 before C.dependsOn 保留 v2 值')
    const rebAfterB = reb.json?.after?.items?.find((it) => it.itemId === fx.items.B.id)
    const rebAfterC = reb.json?.after?.items?.find((it) => it.itemId === fx.items.C.id)
    c.eq(rebAfterB?.after?.dueDate, '2027-04-15', '重核后保留 P2 的 B dueDate 意图')
    c.eq(JSON.stringify(sorted(rebAfterB?.after?.dependsOn)), JSON.stringify(sorted([fx.items.A.id, fx.items.C.id])), '重核后保留 P2 的 B 依赖意图')
    c.eq(rebAfterC?.after?.dueDate, '2027-06-01', '重核后保留 P2 的 C dueDate 意图')
    c.eq(JSON.stringify(rebAfterC?.after?.dependsOn), JSON.stringify([fx.items.A.id]), '重核后 C 保留 v2 依赖（P2 未修改）')
    const auditReb = await auditOf()
    const rebAudit = auditReb.find((e) => e.action === 'update' && e.targetType === 'change_request' && e.targetId === p2.id && String(e.detail ?? '').includes('重新核对计划变更基线'))
    c.ok(Boolean(rebAudit), '重核写入 change_request update 审计')
    if (rebAudit) c.ok(String(rebAudit.detail ?? '').includes('版本 1 → 2'), '重核审计记录基线 1→2')

    const approved = await api(owner, 'POST', `/changes/${encodeURIComponent(p2.id)}/approve`, { note: '按最新基线确认，批准' })
    if (!expectStatus(c, approved, 200, '重核后批准 P2')) return
    c.eq(approved.json?.status, 'approved', 'P2 批准 status=approved')
    c.eq(approved.json?.appliedVersion, 3, 'P2 appliedVersion=3')
    c.eq(approved.json?.currentVersion, 3, 'P2 currentVersion=3')
    c.eq(approved.json?.appliedVersion, approved.json?.currentVersion, 'P2 批准后版本一致')
    const v3 = await versionsOf(c)
    fx.v[3] = v3
    c.eq(v3?.currentVersion, 3, '批准 P2 后 currentVersion=3')
    c.eq(v3?.total, 3, '版本累计 3 条')
    c.eq(JSON.stringify(ids(v3?.versions, 'version')), JSON.stringify([3, 2, 1]), '版本列表按 version 降序')
    const ver3 = v3?.versions?.[0]
    c.eq(ver3?.changeRequestId, p2.id, 'v3 关联 P2')
    c.eq(ver3?.summary?.code, p2.code, 'v3 summary.code=P2 code')
    c.eq(ver3?.createdBy?.id, u.owner.id, 'v3 createdBy=owner 批准人')
    const snap3B = ver3?.snapshot?.find((it) => it.id === fx.items.B.id)
    const snap3C = ver3?.snapshot?.find((it) => it.id === fx.items.C.id)
    c.eq(snap3B?.dueDate, '2027-04-15', 'v3 B.dueDate 应用 P2 意图')
    c.eq(JSON.stringify(sorted(snap3B?.dependsOn)), JSON.stringify(sorted([fx.items.A.id, fx.items.C.id])), 'v3 B.dependsOn=[A,C]')
    c.eq(snap3C?.dueDate, '2027-06-01', 'v3 C.dueDate 应用 P2 意图')
    c.eq(JSON.stringify(snap3C?.dependsOn), JSON.stringify([fx.items.A.id]), 'v3 C 保留既有依赖 A')
    c.eq(ver3?.summary?.addedDependencies?.length, 1, 'v3 新增依赖 1 条')
    c.eq(ver3?.summary?.addedDependencies?.[0]?.itemId, fx.items.B.id, 'v3 新增依赖 B→C 的 itemId')
    c.eq(ver3?.summary?.addedDependencies?.[0]?.dependsOnItemId, fx.items.C.id, 'v3 新增依赖 B→C 的 dependsOnItemId')
    c.eq(ver3?.summary?.removedDependencies?.length, 0, 'v3 无移除依赖')
    c.eq(ver3?.snapshot?.length, 3, 'v3 快照完整 3 条')
    const audit3 = await auditOf()
    c.ok(audit3.some((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.B.id}->${fx.items.C.id}`), 'v3 写入依赖新增 B→C 审计')
    c.ok(audit3.some((e) => e.action === 'approve' && e.targetType === 'change_request' && e.targetId === p2.id && String(e.detail ?? '').includes('生成计划版本 V3')), '批准 P2 审计记录生成计划版本 V3')

    // 已决定后不可重核。
    expectError(c, await api(member, 'POST', `/changes/${encodeURIComponent(p2.id)}/rebase`, {}), 409, 'conflict', '已批准 P2 不可重核')
    c.note(`P2=${p2.code} 差异 ${diffs.length} 项（${diffs.map((d) => `${d.field}${d.itemId ? ':' + d.itemId : ''}`).join(',')}）；批准 409 无副作用；owner 重核后 appliedVersion=3；v3 B deps=[A,C]，新增 summary=1`)
  })

  await runCheck(G, 'PV-03', '依赖移除生成 v4 并写移除审计；直接编辑同版本号字段也可触发 stale，重核后批准生成 v5；历史快照保持冻结', async (c) => {
    if (!fx.changes.p2) { c.fail('PV-02 未完成，跳过 PV-03'); return }
    const p4res = await baselineReq(member2, `移除前置依赖与排期确认-${suffix}`, [
      { itemId: fx.items.B.id, dueDate: '2027-08-08', dependsOnItemIds: [fx.items.A.id] },
      { itemId: fx.items.C.id, dependsOnItemIds: [] },
    ])
    if (!expectStatus(c, p4res, 201, '成员2 提交 P4 移除 B→C 与 C→A')) return
    const p4 = p4res.json
    fx.changes.p4 = p4
    c.eq(p4.baselineVersion, 3, 'P4 baselineVersion=3')
    c.eq(p4.baselineReview?.stale, false, 'P4 提交时 stale=false')
    const p4AfterB = p4.after?.items?.find((it) => it.itemId === fx.items.B.id)
    const p4AfterC = p4.after?.items?.find((it) => it.itemId === fx.items.C.id)
    c.eq(JSON.stringify(p4AfterB?.after?.dependsOn), JSON.stringify([fx.items.A.id]), 'P4 after B 仅保留依赖 A')
    c.eq(JSON.stringify(p4AfterC?.after?.dependsOn), JSON.stringify([]), 'P4 after C 依赖清空')
    c.eq(p4.before?.items?.length, 2, 'P4 涉及 2 个事项')

    const p4ok = await api(owner, 'POST', `/changes/${encodeURIComponent(p4.id)}/approve`, { note: '批准移除依赖' })
    if (!expectStatus(c, p4ok, 200, '批准 P4 生成 v4')) return
    c.eq(p4ok.json?.appliedVersion, 4, 'P4 appliedVersion=4')
    c.eq(p4ok.json?.currentVersion, 4, 'P4 currentVersion=4')
    const v4 = await versionsOf(c)
    fx.v[4] = v4
    c.eq(v4?.total, 4, '批准 P4 后 total=4')
    const ver4 = v4?.versions?.[0]
    c.eq(ver4?.version, 4, '最新版本 v4')
    c.eq(ver4?.changeRequestId, p4.id, 'v4 关联 P4')
    const snap4B = ver4?.snapshot?.find((it) => it.id === fx.items.B.id)
    const snap4C = ver4?.snapshot?.find((it) => it.id === fx.items.C.id)
    c.eq(JSON.stringify(snap4B?.dependsOn), JSON.stringify([fx.items.A.id]), 'v4 B.dependsOn=[A]')
    c.eq(snap4B?.dueDate, '2027-08-08', 'v4 B.dueDate 更新')
    c.eq(JSON.stringify(snap4C?.dependsOn), JSON.stringify([]), 'v4 C.dependsOn=[]')
    c.eq(ver4?.summary?.removedDependencies?.length, 2, 'v4 summary 移除依赖 2 条')
    const removedPairs = (ver4?.summary?.removedDependencies ?? []).map((p) => `${p.itemId}->${p.dependsOnItemId}`).sort()
    c.eq(JSON.stringify(removedPairs), JSON.stringify([`${fx.items.B.id}->${fx.items.C.id}`, `${fx.items.C.id}->${fx.items.A.id}`].sort()), 'v4 summary 移除 B→C 与 C→A')
    c.eq(ver4?.summary?.addedDependencies?.length, 0, 'v4 无新增依赖')
    c.eq(ver4?.summary?.appliedItems?.length, 2, 'v4 appliedItems 2 条')
    const gotB4 = await getItem('B')
    c.eq(gotB4.json?.dependsOn?.length, 1, '事项 B 只剩 1 个依赖')
    c.eq(gotB4.json?.dependsOn?.[0]?.id, fx.items.A.id, '事项 B 依赖 A')
    const gotC4 = await getItem('C')
    c.ok(Array.isArray(gotC4.json?.dependsOn) && gotC4.json.dependsOn.length === 0, '事项 C 依赖清空')
    const audit4 = await auditOf()
    c.ok(audit4.some((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.B.id}->${fx.items.C.id}` && String(e.detail ?? '').includes(`计划变更 ${p4.code} 移除前置依赖`)), '审计含 B→C 移除前置依赖')
    c.ok(audit4.some((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.C.id}->${fx.items.A.id}` && String(e.detail ?? '').includes(`计划变更 ${p4.code} 移除前置依赖`)), '审计含 C→A 移除前置依赖')
    c.ok(audit4.some((e) => e.action === 'approve' && e.targetType === 'change_request' && e.targetId === p4.id && String(e.detail ?? '').includes('生成计划版本 V4')), '审计含批准 P4 生成 V4')

    // 同版本号下的直接编辑：没有批准变更、currentVersion 不变，但也应被发现为字段差异。
    const p5res = await baselineReq(member, `直接编辑导致基线陈旧-${suffix}`, [
      { itemId: fx.items.B.id, dueDate: '2027-09-09' },
    ])
    if (!expectStatus(c, p5res, 201, '成员提交 P5 调整 B 排期')) return
    const p5 = p5res.json
    fx.changes.p5 = p5
    c.eq(p5.baselineVersion, 4, 'P5 baselineVersion=4')
    c.eq(p5.baselineReview?.stale, false, 'P5 提交时 stale=false')
    const direct = await api(owner, 'PATCH', `/items/${fx.items.B.id}`, { dueDate: '2027-10-10', reason: '绕过变更直接调整排期（基线回归）' })
    if (!expectStatus(c, direct, 200, '直接 PATCH B 排期（不生成版本）')) return
    c.eq(direct.json?.dueDate, '2027-10-10', '直接编辑 B.dueDate 生效')
    const p5staleRes = await api(member, 'GET', `/changes/${encodeURIComponent(p5.id)}`)
    if (!expectStatus(c, p5staleRes, 200, '读取 P5 复核')) return
    const p5stale = p5staleRes.json
    c.eq(p5stale.currentVersion, 4, '直接编辑后 currentVersion 仍为 4')
    c.eq(p5stale.baselineReview?.stale, true, '同版本号直接编辑也使 P5 stale=true')
    const p5diffs = p5stale.baselineReview?.differences ?? []
    c.eq(p5diffs.length, 1, '直接编辑差异仅 1 条 dueDate')
    c.ok(p5diffs[0]?.field === 'dueDate' && p5diffs[0]?.before === '2027-08-08' && p5diffs[0]?.current === '2027-10-10', '直接编辑差异 B dueDate 2027-08-08→2027-10-10')
    c.ok(!p5diffs.some((d) => d.field === 'planVersion'), '同版本号直接编辑不伪造 planVersion 差异')
    const p5denied = await api(owner, 'POST', `/changes/${encodeURIComponent(p5.id)}/approve`, { note: '尝试批准陈旧 P5' })
    expectError(c, p5denied, 409, 'plan_baseline_changed', '同版本号字段差异也拦截批准')
    c.eq((await versionsOf(c))?.currentVersion, 4, '拦截后版本仍为 4')
    const bStill = await getItem('B')
    c.eq(bStill.json?.dueDate, '2027-10-10', '拦截后 B 保持直接编辑值')
    const p5reb = await api(member, 'POST', `/changes/${encodeURIComponent(p5.id)}/rebase`, {})
    if (!expectStatus(c, p5reb, 200, '申请人成员重核 P5')) return
    c.eq(p5reb.json?.baselineVersion, 4, '重核后 P5 baselineVersion 仍 4')
    c.eq(p5reb.json?.baselineReview?.stale, false, '重核后 P5 stale=false')
    c.eq(p5reb.json?.before?.items?.[0]?.dueDate, '2027-10-10', '重核后 before 为当前直接编辑值')
    c.eq(p5reb.json?.after?.items?.[0]?.after?.dueDate, '2027-09-09', '重核后保留 P5 期望值')
    const p5ok = await api(owner, 'POST', `/changes/${encodeURIComponent(p5.id)}/approve`, { note: '确认以批准后的计划值覆盖' })
    if (!expectStatus(c, p5ok, 200, '重核后批准 P5 生成 v5')) return
    c.eq(p5ok.json?.appliedVersion, 5, 'P5 appliedVersion=5')
    c.eq(p5ok.json?.currentVersion, 5, 'P5 currentVersion=5')
    const v5 = await versionsOf(c)
    fx.v[5] = v5
    c.eq(v5?.total, 5, '批准 P5 后 total=5')
    c.eq(JSON.stringify(ids(v5?.versions, 'version')), JSON.stringify([5, 4, 3, 2, 1]), '版本号严格降序 5..1')
    const ver5 = v5?.versions?.[0]
    c.eq(ver5?.snapshot?.find((it) => it.id === fx.items.B.id)?.dueDate, '2027-09-09', 'v5 快照 B.dueDate=2027-09-09')
    c.eq(ver5?.summary?.addedDependencies?.length, 0, 'v5 无依赖增删')
    c.eq(ver5?.summary?.removedDependencies?.length, 0, 'v5 无依赖移除')

    // 历史快照不可变：v1/v2/v3/v4 仍保留各自当初的 B/C 值。
    const history = await versionsOf(c)
    const find = (version) => history?.versions?.find((x) => x.version === version)
    const h1 = find(1)
    const h2 = find(2)
    const h3 = find(3)
    const h4 = find(4)
    c.eq(h1?.snapshot?.find((it) => it.id === fx.items.B.id)?.dueDate, '2027-03-10', '历史 v1 B.dueDate 保持 2027-03-10')
    c.eq(JSON.stringify(h1?.snapshot?.find((it) => it.id === fx.items.B.id)?.dependsOn), JSON.stringify([fx.items.A.id]), '历史 v1 B.dependsOn 保持 [A]')
    c.eq(h2?.snapshot?.find((it) => it.id === fx.items.B.id)?.dueDate, '2027-05-01', '历史 v2 B.dueDate 保持 2027-05-01')
    c.eq(h3?.snapshot?.find((it) => it.id === fx.items.B.id)?.dueDate, '2027-04-15', '历史 v3 B.dueDate 保持 2027-04-15')
    c.eq(JSON.stringify(sorted(h3?.snapshot?.find((it) => it.id === fx.items.B.id)?.dependsOn)), JSON.stringify(sorted([fx.items.A.id, fx.items.C.id])), '历史 v3 B.dependsOn 保持 [A,C]')
    c.eq(h4?.snapshot?.find((it) => it.id === fx.items.B.id)?.dueDate, '2027-08-08', '历史 v4 B.dueDate 保持 2027-08-08')
    c.eq(JSON.stringify(h4?.snapshot?.find((it) => it.id === fx.items.B.id)?.dependsOn), JSON.stringify([fx.items.A.id]), '历史 v4 B.dependsOn 保持 [A]')
    c.note('v4 移除 2 条依赖并审计；P5 期间直接编辑使 baselineReview 仅报 dueDate 差异且 409；重核后生成 v5；v1–v4 快照值未被覆盖')
  })

  await runCheck(G, 'PV-04', '依赖变更校验：dependsOnItemIds 类型/自依赖/未知前置 400；成环 409；以已取消事项为新前置 409；拒绝均不生成版本或变更记录', async (c) => {
    if (!fx.v[5]) { c.fail('PV-03 未完成，跳过 PV-04'); return }
    const versionsBefore = await versionsOf(c)
    const changesBefore = await changeList()

    const badType = await baselineReq(owner, `非法依赖类型-${suffix}`, [{ itemId: fx.items.B.id, dependsOnItemIds: fx.items.A.id }])
    expectError(c, badType, 400, 'validation_error', 'dependsOnItemIds 非数组 400')
    c.ok(Array.isArray(badType.json?.error?.details) && badType.json.error.details.some((d) => String(d.path ?? '') === 'items.0.dependsOnItemIds'), '非数组错误 details 指向 items.0.dependsOnItemIds')

    const selfDep = await baselineReq(owner, `自依赖-${suffix}`, [{ itemId: fx.items.B.id, dependsOnItemIds: [fx.items.B.id] }])
    expectError(c, selfDep, 400, 'validation_error', '自依赖 400')
    if (selfDep.status === 400) c.ok(String(selfDep.json?.error?.message ?? '').includes('自身'), '自依赖错误信息说明自身')

    const unknown = await baselineReq(owner, `未知前置-${suffix}`, [{ itemId: fx.items.B.id, dependsOnItemIds: ['itm_missing_pv'] }])
    expectError(c, unknown, 400, 'validation_error', '未知前置 400')
    if (unknown.status === 400) c.ok(String(unknown.json?.error?.message ?? '').includes('前置依赖'), '未知前置错误信息说明前置依赖')

    const cycle = await baselineReq(owner, `依赖成环-${suffix}`, [
      { itemId: fx.items.B.id, dependsOnItemIds: [fx.items.C.id] },
      { itemId: fx.items.C.id, dependsOnItemIds: [fx.items.B.id] },
    ])
    expectError(c, cycle, 409, 'dependency_cycle', '双向依赖成环 409')
    if (cycle.status === 409) c.ok(String(cycle.json?.error?.message ?? '').includes('环'), '成环错误信息说明形成环')

    // 已取消事项作为新增前置：创建 D、E，取消 D（保留任何历史依赖的意义由 lifecycle 回归覆盖），再提交 E→D。
    fx.items.D = await createItem(c, 'D', `已取消上游-${suffix}`, u.member.id)
    fx.items.E = await createItem(c, 'E', `新增依赖已取消上游-${suffix}`, u.member.id)
    if (!fx.items.D || !fx.items.E) return
    const cancelled = await api(owner, 'POST', `/items/${fx.items.D.id}/cancel`, { reason: '方案取消，不再推进', downstreamAction: 'retain' })
    if (!expectStatus(c, cancelled, 200, '取消事项 D')) return
    c.eq(cancelled.json?.status, 'cancelled', 'D 已取消')
    const cancelledDep = await baselineReq(owner, `新增前置到已取消事项-${suffix}`, [{ itemId: fx.items.E.id, dependsOnItemIds: [fx.items.D.id] }])
    expectError(c, cancelledDep, 409, 'invalid_transition', '依赖已取消事项作为新前置 409')
    if (cancelledDep.status === 409) c.ok(String(cancelledDep.json?.error?.message ?? '').includes('已取消'), '已取消前置错误信息说明已取消')

    const versionsAfter = await versionsOf(c)
    c.eq(versionsAfter?.total, versionsBefore?.total, '所有非法提交均不产生新版本')
    c.eq(versionsAfter?.currentVersion, 5, 'currentVersion 仍为 5')
    const changesAfter = await changeList()
    c.eq(changesAfter.length, changesBefore.length, '所有非法提交均不新增变更申请')
    const bNow = await getItem('B')
    c.ok(Array.isArray(bNow.json?.dependsOn) && bNow.json.dependsOn.length === 1 && bNow.json.dependsOn[0].id === fx.items.A.id, '非法依赖校验后 B 依赖仍为 [A]')
    c.note('非数组、自依赖、未知前置均 400 validation_error；B↔C 环 409 dependency_cycle；E→已取消D 409 invalid_transition；版本仍 5、变更数未增')
  })

  await runCheck(G, 'PV-05', '退回修订不生成计划版本；非待审批状态不可重核；版本列表、摘要和依赖审计可追溯', async (c) => {
    if (!fx.v[5]) { c.fail('PV-04 未完成，跳过 PV-05'); return }
    const p6res = await baselineReq(member, `退回不影响计划-${suffix}`, [{ itemId: fx.items.A.id, dueDate: '2027-11-11' }])
    if (!expectStatus(c, p6res, 201, '成员提交待退回变更 P6')) return
    const p6 = p6res.json
    fx.changes.p6 = p6
    c.eq(p6.baselineVersion, 5, 'P6 baselineVersion=5')
    const revised = await api(owner, 'POST', `/changes/${encodeURIComponent(p6.id)}/revise`, { reason: '排期依据不足，请补充说明后重新提交' })
    if (!expectStatus(c, revised, 200, 'owner 要求修改 P6')) return
    c.eq(revised.json?.status, 'revise', 'P6 status=revise')
    c.eq(revised.json?.appliedVersion, null, '退回修订不写 appliedVersion')
    c.eq(revised.json?.baselineReview?.pending, false, '退回后 baselineReview.pending=false')
    c.eq(revised.json?.baselineReview?.stale, false, '退回后不标记 stale')
    c.ok(Array.isArray(revised.json?.baselineReview?.differences) && revised.json.baselineReview.differences.length === 0, '退回后差异为空')
    const aAfterRevise = await getItem('A')
    c.ok(aAfterRevise.json?.dueDate !== '2027-11-11', '退回修订未应用 A 的新排期')
    const versions = await versionsOf(c)
    c.eq(versions?.total, 5, '退回修订后仍只有 5 个版本')
    c.eq(versions?.currentVersion, 5, '退回修订后 currentVersion 仍 5')
    expectError(c, await api(member, 'POST', `/changes/${encodeURIComponent(p6.id)}/rebase`, {}), 409, 'conflict', '退回修订后的申请不可重核基线')

    // 未变化的既有版本完整性与变更关联审计。
    const ver1 = versions?.versions?.find((v) => v.version === 1)
    const ver3 = versions?.versions?.find((v) => v.version === 3)
    const ver4 = versions?.versions?.find((v) => v.version === 4)
    const ver5 = versions?.versions?.find((v) => v.version === 5)
    c.eq(ver1?.changeRequestId, fx.changes.v1.id, 'v1 仍关联首份变更')
    c.eq(ver3?.changeRequestId, fx.changes.p2.id, 'v3 关联 P2')
    c.eq(ver4?.changeRequestId, fx.changes.p4.id, 'v4 关联 P4')
    c.eq(ver5?.changeRequestId, fx.changes.p5.id, 'v5 关联 P5')
    c.eq(ver1?.summary?.itemCount, 3, 'v1 summary.itemCount 保持 3')
    c.eq(ver3?.summary?.itemCount, 3, 'v3 summary.itemCount 保持 3')
    c.eq(ver4?.summary?.itemCount, 3, 'v4 summary.itemCount 保持 3')
    c.eq(ver5?.summary?.itemCount, 3, 'v5 summary.itemCount 保持 3（未纳入之后直接建的 D/E）')
    c.eq(ver5?.snapshot?.length, 3, 'v5 冻结快照仍为 3（之后直接新建事项不改历史）')
    const audit = await auditOf()
    const depAudit = audit.filter((e) => e.targetType === 'item_dependency')
    c.eq(depAudit.length, 5, '依赖变更审计累计 5 条：+B→A、+C→A、+B→C、−B→C、−C→A')
    c.ok(audit.some((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.B.id}->${fx.items.A.id}`), 'B→A 新增审计仍在')
    c.ok(audit.some((e) => e.action === 'update' && e.targetType === 'item_dependency' && e.targetId === `${fx.items.C.id}->${fx.items.A.id}`), 'C→A 移除审计仍在')
    c.note(`P6=${p6.code} revise 后版本仍 5；历史快照条目数 3 且关联/摘要保持；依赖审计 ${depAudit.length} 条（+B→A、+C→A、+B→C、−B→C、−C→A）`)
  })
}
