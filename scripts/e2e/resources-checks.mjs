// FR-05 项目知识资料库契约检查（RS-01～RS-05）：真实 Spring Boot + MySQL。
// 覆盖：资料 CRUD、角色/项目/归档权限、引用关联（事项/资料）与去重规范化、级联删除、审计、
// 资料列表筛选、全局搜索可见性/通配符转义，以及备份恢复中的资料与引用重建。
import {
  api,
  ctx,
  expectError,
  expectKeys,
  expectStatus,
  makeSession,
  runCheck,
} from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-05 项目资料库'

/** 原样发送备份文本，避免 JS 数字规范化改变校验和。 */
async function postRaw(session, pathname, text) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' }
  if (session.cookie) headers.cookie = session.cookie
  const response = await fetch(`${ctx.apiBase}${pathname}`, {
    method: 'POST', headers, body: text, redirect: 'manual', signal: AbortSignal.timeout(25_000),
  })
  const raw = await response.text()
  let json = null
  try { json = raw ? JSON.parse(raw) : null } catch { json = null }
  return { status: response.status, headers: response.headers, text: raw, json }
}

const issueOf = (res, path) => {
  const list = Array.isArray(res.json?.error?.details) ? res.json.error.details : []
  return list.find((i) => i && i.path === path)
}

export async function runResourcesChecks() {
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = {
    key: `RS${rnd}A`, key2: `R${rnd}B`, pid: '', pid2: '', projectName: `资料库回归 ${suffix}`,
    stageId: '', stage2: '', users: {}, res: {}, links: {}, items: {},
  }
  const db = { db: ctx.opts.dbName }
  const q = (sql, params = []) => mysqlQuery(sql, params, db)
  const n = (v) => Number(v ?? 0)
  const owner = makeSession('resOwner')
  const member = makeSession('resMember')
  const viewer = makeSession('resViewer')
  const outsider = makeSession('resOutsider')
  const restorer = makeSession('resRestorer')
  const anon = makeSession('resAnon')

  const register = async (session, key, name, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_rs_${token}_${key}`, name, password: 'Resource@12345',
      email: `rs_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  await runCheck(G, 'RS-01', '资料 CRUD：成员可建可改、只读/非成员拒绝、字段校验与裁剪、列表类型计数、删除与审计', async (c) => {
    fx.users.owner = await register(owner, 'owner', `资料负责人-${suffix}`, c)
    fx.users.member = await register(member, 'member', `编辑成员-${suffix}`, c)
    fx.users.viewer = await register(viewer, 'viewer', `只读成员-${suffix}`, c)
    fx.users.outsider = await register(outsider, 'outsider', `外部成员-${suffix}`, c)
    fx.users.restorer = await register(restorer, 'restorer', `恢复专员-${suffix}`, c)
    if (!fx.users.owner || !fx.users.member || !fx.users.viewer || !fx.users.outsider || !fx.users.restorer) return

    const pr = await api(owner, 'POST', '/projects', { name: fx.projectName, goal: '验证 FR-05 资料库', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建资料库项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[fx.users.member, 'member'], [fx.users.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加 ${role}`)) return
    }
    const st = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, st, 200, '读取项目阶段')) return
    fx.stageId = st.json?.items?.[0]?.id ?? ''
    if (!fx.stageId) { c.fail('项目缺少默认阶段'); return }

    const list0 = await api(viewer, 'GET', `/projects/${fx.pid}/resources`)
    if (!expectStatus(c, list0, 200, '初始资料列表')) return
    expectKeys(c, list0.json, ['projectId', 'role', 'archived', 'canEdit', 'resources', 'counts'], '列表响应字段')
    c.eq(list0.json?.resources?.length, 0, '新项目资料为空')
    c.eq(list0.json?.canEdit, false, 'viewer 列表 canEdit=false')
    expectKeys(c, list0.json?.counts, ['all', 'doc', 'decision', 'outcome'], '类型计数键')
    c.eq(list0.json?.counts?.all, 0, '初始 counts.all=0')
    expectError(c, await api(anon, 'GET', `/projects/${fx.pid}/resources`), 401, 'unauthorized', '匿名读取资料库')

    const badKind = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'wiki', title: '非法类型' })
    if (expectError(c, badKind, 400, 'validation_error', '非法资料类型')) c.ok(issueOf(badKind, 'kind'), 'kind 校验 issue path')
    const noTitle = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '   ' })
    if (expectError(c, noTitle, 400, 'validation_error', '空白标题')) c.ok(issueOf(noTitle, 'title'), 'title 校验 issue path')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '长'.repeat(201) }), 400, 'validation_error', '标题超 200 字')
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '摘要过长', summary: 'x'.repeat(501) }), 400, 'validation_error', '摘要超 500 字')
    expectError(c, await api(viewer, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '只读不应写入' }), 403, 'forbidden', 'viewer 创建资料')
    expectError(c, await api(outsider, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '外部不应写入' }), 403, 'forbidden', '非成员创建资料')

    const term = `Zephyr${suffix}`
    const doc = await api(member, 'POST', `/projects/${fx.pid}/resources`, {
      kind: 'doc',
      title: `  接口规范 ${suffix}  `,
      summary: '统一接口约定与字段说明',
      content: `唯一检索词 ${term}，进度达成率 100%_核验。\n第二行：错误码与重试约定。`,
      source: '产品评审纪要',
    })
    if (!expectStatus(c, doc, 201, 'member 新建文档资料')) return
    fx.res.doc = doc.json
    c.eq(doc.json?.title, `接口规范 ${suffix}`, '标题两端空白被裁剪')
    c.eq(doc.json?.kind, 'doc', 'kind=doc')
    c.eq(doc.json?.kindLabel, '文档', 'kindLabel=文档')
    c.eq(doc.json?.projectId, fx.pid, '资料归属项目')
    c.eq(doc.json?.createdBy?.id, fx.users.member.id, 'createdBy=编辑成员')
    c.eq(doc.json?.content?.includes(term), true, '正文完整保存')
    c.match(String(doc.json?.createdAt ?? ''), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'createdAt 为 ISO 时间')

    const dec = await api(owner, 'POST', `/projects/${fx.pid}/resources`, {
      kind: 'decision', title: `发布窗口决策 ${suffix}`, summary: '确定发布窗口与回滚负责人', content: '周五晚 22:00 发布，回滚窗口 30 分钟。', source: '架构决策会议纪要',
    })
    if (!expectStatus(c, dec, 201, 'owner 新建决策记录')) return
    fx.res.dec = dec.json
    c.eq(dec.json?.kindLabel, '决策记录', 'kindLabel=决策记录')
    const out = await api(member, 'POST', `/projects/${fx.pid}/resources`, {
      kind: 'outcome', title: `压测报告成果 ${suffix}`, summary: '压测结果与瓶颈定位', content: '峰值 1200 RPS，P95 210ms。', source: '性能测试报告',
    })
    if (!expectStatus(c, out, 201, 'member 新建成果资料')) return
    fx.res.out = out.json
    c.eq(out.json?.kindLabel, '成果', 'kindLabel=成果')
    const temp = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '临时资料待删除' })
    if (!expectStatus(c, temp, 201, '新建临时资料')) return
    fx.res.temp = temp.json

    const upd = await api(owner, 'PATCH', `/resources/${fx.res.doc.id}`, {
      title: `接口规范（修订） ${suffix}`, summary: '统一接口约定、幂等键与字段说明',
    })
    if (!expectStatus(c, upd, 200, 'owner 编辑资料标题与摘要')) return
    fx.res.doc = upd.json
    c.eq(upd.json?.title, `接口规范（修订） ${suffix}`, '标题已更新')
    c.eq(upd.json?.summary, '统一接口约定、幂等键与字段说明', '摘要已更新')
    c.eq(upd.json?.kind, 'doc', '未提交的 kind 保持不变')
    c.eq(upd.json?.content?.includes(term), true, '未提交的正文保持不变')
    expectError(c, await api(owner, 'PATCH', `/resources/${fx.res.doc.id}`, {}), 400, 'validation_error', '空更新体')
    expectError(c, await api(owner, 'PATCH', `/resources/${fx.res.doc.id}`, { kind: 'wiki' }), 400, 'validation_error', '更新为非法类型')
    expectError(c, await api(owner, 'PATCH', `/resources/${fx.res.doc.id}`, { title: '' }), 400, 'validation_error', '更新为空标题')
    expectError(c, await api(viewer, 'PATCH', `/resources/${fx.res.doc.id}`, { title: '只读篡改' }), 403, 'forbidden', 'viewer 编辑资料')
    expectError(c, await api(outsider, 'PATCH', `/resources/${fx.res.doc.id}`, { title: '外部篡改' }), 403, 'forbidden', '非成员编辑资料')

    const detailViewer = await api(viewer, 'GET', `/resources/${fx.res.dec.id}`)
    if (expectStatus(c, detailViewer, 200, 'viewer 读取资料详情')) {
      c.eq(detailViewer.json?.role, 'viewer', 'viewer 详情 role=viewer')
      c.eq(detailViewer.json?.canEdit, false, 'viewer 详情 canEdit=false')
      c.eq(detailViewer.json?.kindLabel, '决策记录', '详情含 kindLabel')
      c.ok(Array.isArray(detailViewer.json?.linkedItems) && Array.isArray(detailViewer.json?.relatedResources), '详情含 linkedItems/relatedResources')
    }
    const detailMember = await api(member, 'GET', `/resources/${fx.res.dec.id}`)
    if (expectStatus(c, detailMember, 200, 'member 读取非本人创建的资料详情')) c.eq(detailMember.json?.canEdit, true, 'member 详情 canEdit=true')

    const listAll = await api(viewer, 'GET', `/projects/${fx.pid}/resources`)
    if (expectStatus(c, listAll, 200, '资料列表')) {
      c.eq(listAll.json?.resources?.length, 4, '当前 4 份资料（含临时）')
      c.eq(listAll.json?.counts?.all, 4, 'counts.all=4')
      c.eq(listAll.json?.counts?.doc, 2, 'counts.doc=2')
      c.eq(listAll.json?.counts?.decision, 1, 'counts.decision=1')
      c.eq(listAll.json?.counts?.outcome, 1, 'counts.outcome=1')
      c.eq(listAll.json?.archived, false, 'archived=false')
    }
    for (const [kind, expected] of [['doc', 2], ['decision', 1], ['outcome', 1]]) {
      const filtered = await api(viewer, 'GET', `/projects/${fx.pid}/resources?kind=${kind}`)
      if (expectStatus(c, filtered, 200, `按类型 ${kind} 筛选`)) {
        c.eq(filtered.json?.resources?.length, expected, `kind=${kind} 数量 ${expected}`)
        c.ok(filtered.json?.resources?.every((r) => r.kind === kind), `kind=${kind} 结果类型一致`)
      }
    }
    const byText = await api(viewer, 'GET', `/projects/${fx.pid}/resources?q=${encodeURIComponent('幂等键')}`)
    if (expectStatus(c, byText, 200, '列表按关键词检索')) {
      c.eq(byText.json?.resources?.length, 1, '关键词命中 1 份资料')
      c.eq(byText.json?.resources?.[0]?.id, fx.res.doc.id, '命中修订后的文档')
    }
    const byKindText = await api(viewer, 'GET', `/projects/${fx.pid}/resources?kind=outcome&q=${encodeURIComponent('1200 RPS')}`)
    if (expectStatus(c, byKindText, 200, '列表类型+正文关键词组合')) {
      c.eq(byKindText.json?.resources?.length, 1, '组合筛选 1 份成果')
      c.eq(byKindText.json?.resources?.[0]?.id, fx.res.out.id, '组合筛选命中成果资料')
    }
    const badList = await api(viewer, 'GET', `/projects/${fx.pid}/resources?kind=wiki`)
    expectError(c, badList, 400, 'validation_error', '列表非法类型筛选')
    expectError(c, await api(viewer, 'GET', `/projects/${fx.pid}/resources?q=${'x'.repeat(101)}`), 400, 'validation_error', '列表关键词超 100 字')

    const del = await api(member, 'DELETE', `/resources/${fx.res.temp.id}`)
    if (expectStatus(c, del, 200, 'member 删除临时资料')) {
      c.eq(del.json?.ok, true, '删除 ok=true')
      c.eq(del.json?.id, fx.res.temp.id, '删除响应 id')
      c.eq(del.json?.removedLinks, 0, '无引用删除 removedLinks=0')
    }
    expectError(c, await api(owner, 'GET', `/resources/${fx.res.temp.id}`), 404, 'not_found', '已删除资料详情不可读')
    expectError(c, await api(viewer, 'DELETE', `/resources/${fx.res.dec.id}`), 403, 'forbidden', 'viewer 删除资料')
    expectError(c, await api(outsider, 'DELETE', `/resources/${fx.res.dec.id}`), 403, 'forbidden', '非成员删除资料')
    const afterDel = await api(viewer, 'GET', `/projects/${fx.pid}/resources`)
    if (expectStatus(c, afterDel, 200, '删除后资料列表')) c.eq(afterDel.json?.counts?.all, 3, '删除后 counts.all=3')

    const audits = q(
      "SELECT action, target_id, target_label FROM audit_log WHERE project_id = ? AND target_type = 'resource' ORDER BY created_at ASC, id ASC",
      [fx.pid],
    )
    const actionsOf = (id) => audits.filter((a) => a.target_id === id).map((a) => a.action)
    c.eq(actionsOf(fx.res.doc.id).join(','), 'create,update', '文档审计 create→update')
    c.eq(actionsOf(fx.res.temp.id).join(','), 'create,delete', '临时资料审计 create→delete')
    c.eq(audits.length, 6, '资料写入审计总数 6（创建 4 份 + 更新 1 次 + 删除 1 份；失败校验与越权不落审计）')
    c.note(`3 份资料（doc/decision/outcome）与 1 份临时资料完成 CRUD；viewer/outsider 写操作 403；空白/超长/非法类型 400；删除后计数 3`)
  })

  await runCheck(G, 'RS-02', '权限与归档：非成员隔离、跨项目引用拒绝、归档后只读且写操作 409、解除归档恢复写入', async (c) => {
    if (!fx.pid || !fx.res.doc || !fx.stageId) { c.fail('RS-01 夹具未就绪'); return }
    const { doc, dec } = fx.res
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/resources`), 403, 'forbidden', '非成员读取资料库')
    expectError(c, await api(outsider, 'GET', `/resources/${doc.id}`), 403, 'forbidden', '非成员读取资料详情')
    expectError(c, await api(anon, 'GET', `/resources/${doc.id}`), 401, 'unauthorized', '匿名读取资料详情')
    expectError(c, await api(anon, 'PATCH', `/resources/${doc.id}`, { title: 'x' }), 401, 'unauthorized', '匿名编辑资料')
    expectError(c, await api(outsider, 'DELETE', `/resources/${dec.id}`), 403, 'forbidden', '非成员删除资料')

    const pr2 = await api(outsider, 'POST', '/projects', { name: `外部资料项目 ${suffix}`, goal: '验证跨项目隔离', key: fx.key2 })
    if (!expectStatus(c, pr2, 201, '创建外部成员自己的项目')) return
    fx.pid2 = pr2.json?.id ?? ''
    const st2 = await api(outsider, 'GET', `/projects/${fx.pid2}/stages`)
    if (!expectStatus(c, st2, 200, '读取第二项目阶段')) return
    fx.stage2 = st2.json?.items?.[0]?.id ?? ''
    const stSecond = await api(outsider, 'POST', '/items', {
      projectId: fx.pid2, stageId: fx.stage2, type: 'task', title: `外部项目事项 ${suffix}`,
      ownerId: fx.users.outsider.id,
      acceptance: [{ text: '外部验收', done: false }],
    })
    if (!expectStatus(c, stSecond, 201, '创建第二项目事项')) return
    fx.items.other = stSecond.json
    const otherRes = await api(outsider, 'POST', `/projects/${fx.pid2}/resources`, { kind: 'doc', title: `外部项目资料 ${suffix}`, content: '仅第二项目可见' })
    if (!expectStatus(c, otherRes, 201, '外部项目创建自有资料')) return
    fx.res.other = otherRes.json
    expectError(c, await api(owner, 'GET', `/resources/${fx.res.other.id}`), 403, 'forbidden', '第一项目 owner 读取第二项目资料')
    expectError(c, await api(owner, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: fx.items.other.id }), 404, 'target_not_found', '引用第二项目事项')
    expectError(c, await api(owner, 'POST', `/resources/${doc.id}/links`, { targetType: 'resource', targetId: fx.res.other.id }), 404, 'target_not_found', '关联第二项目资料')
    c.eq(n(q('SELECT COUNT(*) AS n FROM resource_links WHERE project_id IN (?, ?)', [fx.pid, fx.pid2])[0]?.n), 0, '跨项目引用未落库')
    expectError(c, await api(owner, 'POST', `/resources/${fx.res.other.id}/links`, { targetType: 'item', targetId: fx.items.other.id }), 403, 'forbidden', '向外部项目资料写入引用')

    expectError(c, await api(member, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 403, 'forbidden', 'member 归档项目')
    const arch = await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' })
    if (!expectStatus(c, arch, 200, 'owner 归档项目')) return
    c.eq(arch.json?.status, 'archived', '项目状态为 archived')
    const listArch = await api(viewer, 'GET', `/projects/${fx.pid}/resources`)
    if (expectStatus(c, listArch, 200, '归档后读取资料列表')) {
      c.eq(listArch.json?.archived, true, '归档只读 archived=true')
      c.eq(listArch.json?.canEdit, false, '归档后 canEdit=false')
      c.eq(listArch.json?.resources?.length, 3, '归档后仍可读 3 份资料')
    }
    const detailArch = await api(viewer, 'GET', `/resources/${doc.id}`)
    if (expectStatus(c, detailArch, 200, '归档后读取资料详情')) {
      c.eq(detailArch.json?.archived, true, '资料详情 archived=true')
      c.eq(detailArch.json?.canEdit, false, '归档资料详情 canEdit=false')
    }
    expectError(c, await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: '归档后新建' }), 409, 'project_archived', '归档后新建资料')
    expectError(c, await api(owner, 'PATCH', `/resources/${doc.id}`, { summary: '归档后修改' }), 409, 'project_archived', '归档后修改资料')
    expectError(c, await api(owner, 'DELETE', `/resources/${doc.id}`), 409, 'project_archived', '归档后删除资料')
    expectError(c, await api(owner, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: fx.items.other.id }), 409, 'project_archived', '归档后新增引用')

    const unarch = await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'active' })
    if (!expectStatus(c, unarch, 200, '解除项目归档')) return
    c.eq(unarch.json?.status, 'active', '项目恢复 active')
    const again = await api(owner, 'PATCH', `/resources/${doc.id}`, { summary: '统一接口约定、幂等键与字段说明（恢复编辑）' })
    if (expectStatus(c, again, 200, '解除归档后恢复编辑')) {
      fx.res.doc = again.json
      c.eq(again.json?.summary?.includes('恢复编辑'), true, '编辑内容生效')
    }
    const restoredRead = await api(viewer, 'GET', `/projects/${fx.pid}/resources`)
    if (expectStatus(c, restoredRead, 200, '解除归档后列表')) {
      c.eq(restoredRead.json?.archived, false, '解除归档 archived=false')
      c.eq(restoredRead.json?.canEdit, false, 'viewer 仍不可编辑')
    }
    c.note('非成员/匿名/只读访问控制；跨项目 item/resource 引用 404 target_not_found 且未落库；归档后读取 200、全部写入 409 project_archived；解除归档恢复写入')
  })

  await runCheck(G, 'RS-03', '引用关联闭环：事项/资料双向关联、规范化去重、输入校验、事项资料页、解除引用、删除级联与审计', async (c) => {
    if (!fx.pid || !fx.stageId || !fx.res.doc || !fx.res.dec || !fx.res.out) { c.fail('前置夹具未就绪'); return }
    const { doc, dec, out } = fx.res
    const mkItem = async (title) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId: fx.stageId, type: 'task', title, ownerId: fx.users.owner.id,
        acceptance: [{ text: '资料引用可追溯', done: false }],
      })
      if (!expectStatus(c, res, 201, `创建事项 ${title}`)) return null
      return res.json
    }
    fx.items.a = await mkItem(`关联事项甲 ${suffix}`)
    fx.items.b = await mkItem(`关联事项乙 ${suffix}`)
    if (!fx.items.a || !fx.items.b) return
    const tA = fx.items.a.id
    const tB = fx.items.b.id
    const baselineAudit = n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'resource' AND action = 'update'", [fx.pid])[0]?.n)

    // 事项引用：新增、重复、上下文与审计
    const l1 = await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: tA, context: '接口规范作为实现依据' })
    if (!expectStatus(c, l1, 201, 'member 将规范引用到事项甲')) return
    fx.links.docA = l1.json
    expectKeys(c, l1.json, ['id', 'projectId', 'resourceId', 'targetType', 'targetId', 'context', 'createdBy', 'createdAt'], 'link DTO 字段')
    c.eq(l1.json?.resourceId, doc.id, 'link.resourceId=规范资料')
    c.eq(l1.json?.targetType, 'item', 'link.targetType=item')
    c.eq(l1.json?.targetId, tA, 'link.targetId=事项甲')
    c.eq(l1.json?.context, '接口规范作为实现依据', 'link.context 保存')
    c.eq(l1.json?.createdBy?.id, fx.users.member.id, 'link.createdBy=member')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: tA, context: '重复' }), 409, 'link_exists', '同一资料重复引用同一事项')
    const l2 = await api(owner, 'POST', `/resources/${dec.id}/links`, { targetType: 'item', targetId: tA, context: '发布决策依据' })
    if (!expectStatus(c, l2, 201, 'owner 将决策记录引用到事项甲')) return
    fx.links.decA = l2.json
    const l3 = await api(member, 'POST', `/resources/${out.id}/links`, { targetType: 'item', targetId: tB })
    if (!expectStatus(c, l3, 201, 'member 将成果引用到事项乙（无上下文）')) return
    fx.links.outB = l3.json
    c.ok(l3.json?.context === null || l3.json?.context === '' || l3.json?.context === undefined, '未提供上下文时保存为空')

    // 资料 ↔ 资料：无向单边与字典序规范存储
    const [lo, hi] = [doc.id, dec.id].sort()
    const l4 = await api(member, 'POST', `/resources/${dec.id}/links`, { targetType: 'resource', targetId: doc.id, context: '规范引用决策' })
    if (!expectStatus(c, l4, 201, 'member 将决策记录关联到规范资料')) return
    fx.links.docDec = l4.json
    c.eq(l4.json?.targetType, 'resource', '资料关联 targetType=resource')
    c.eq(l4.json?.resourceId, lo, '无向边规范存储：resourceId=字典序较小 ID')
    c.eq(l4.json?.targetId, hi, '无向边规范存储：targetId=字典序较大 ID')
    expectError(c, await api(owner, 'POST', `/resources/${doc.id}/links`, { targetType: 'resource', targetId: dec.id }), 409, 'link_exists', '反向重复关联资料')
    expectError(c, await api(owner, 'POST', `/resources/${dec.id}/links`, { targetType: 'resource', targetId: doc.id }), 409, 'link_exists', '同向重复关联资料')
    c.eq(n(q("SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ? AND target_type = 'resource'", [fx.pid])[0]?.n), 1, '资料↔资料仅存 1 条')

    // 校验
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'resource', targetId: doc.id }), 400, 'invalid_link', '资料不能关联自身')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'wiki', targetId: tB }), 400, 'validation_error', '非法 targetType')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: '' }), 400, 'validation_error', '空 targetId')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: tB, context: 'c'.repeat(501) }), 400, 'validation_error', 'context 超 500 字')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: 'item_not_exists' }), 404, 'target_not_found', '引用不存在的事项')
    expectError(c, await api(member, 'POST', `/resources/${doc.id}/links`, { targetType: 'resource', targetId: 'res_not_exists' }), 404, 'target_not_found', '关联不存在的资料')
    expectError(c, await api(viewer, 'POST', `/resources/${doc.id}/links`, { targetType: 'item', targetId: tB }), 403, 'forbidden', 'viewer 新增引用')
    expectError(c, await api(member, 'POST', `/resources/${dec.id}/links`, { targetType: 'item', targetId: tA }), 409, 'link_exists', '失败校验后已有引用仍唯一')

    // 归档期间可读不可解除引用
    if (expectStatus(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'archived' }), 200, '临时归档以验证解除引用保护')) {
      const archivedItems = await api(viewer, 'GET', `/items/${tA}/resources`)
      if (expectStatus(c, archivedItems, 200, '归档后读取事项资料页')) c.eq(archivedItems.json?.resources?.length, 2, '归档后事项甲仍含 2 份引用资料')
      expectError(c, await api(owner, 'DELETE', `/resource-links/${l3.json.id}`), 409, 'project_archived', '归档后取消引用')
      c.eq(n(q('SELECT COUNT(*) AS n FROM resource_links WHERE id = ?', [l3.json.id])[0]?.n), 1, '归档拒绝后引用仍存在')
      if (!expectStatus(c, await api(owner, 'PATCH', `/projects/${fx.pid}`, { status: 'active' }), 200, '恢复项目以继续解除引用')) return
    } else return

    // 事项资料页与资料详情双向视图
    const aRes = await api(viewer, 'GET', `/items/${tA}/resources`)
    if (expectStatus(c, aRes, 200, 'viewer 读取事项甲引用资料')) {
      expectKeys(c, aRes.json, ['itemId', 'itemCode', 'itemTitle', 'projectId', 'role', 'archived', 'canEdit', 'resources'], '事项资料页字段')
      c.eq(aRes.json?.itemId, tA, '事项资料页 itemId')
      c.eq(aRes.json?.canEdit, false, 'viewer 事项资料页 canEdit=false')
      c.eq(aRes.json?.resources?.length, 2, '事项甲引用 2 份资料')
      const rd = aRes.json?.resources?.find((r) => r.id === doc.id)
      const rc = aRes.json?.resources?.find((r) => r.id === dec.id)
      c.eq(rd?.linkId, l1.json.id, '规范资料携带 linkId')
      c.eq(rd?.context, '接口规范作为实现依据', '规范资料携带 context')
      c.eq(rd?.linkedBy?.id, fx.users.member.id, '规范资料 linkedBy=member')
      c.match(String(rd?.linkedAt ?? ''), /^\d{4}-\d{2}-\d{2}T/, '引用 linkedAt 为 ISO 时间')
      c.eq(rc?.linkId, l2.json.id, '决策资料携带 linkId')
      c.eq(rc?.kindLabel, '决策记录', '决策资料含 kindLabel')
    }
    const bRes = await api(owner, 'GET', `/items/${tB}/resources`)
    if (expectStatus(c, bRes, 200, '读取事项乙引用资料')) {
      c.eq(bRes.json?.resources?.length, 1, '事项乙引用 1 份成果')
      c.eq(bRes.json?.resources?.[0]?.id, out.id, '事项乙引用成果资料')
      c.eq(bRes.json?.resources?.[0]?.linkId, l3.json.id, '成果引用 linkId')
    }
    expectError(c, await api(owner, 'GET', '/items/item_missing/resources'), 404, 'not_found', '不存在事项的资料页')
    expectError(c, await api(outsider, 'GET', `/items/${tA}/resources`), 403, 'forbidden', '非成员读取事项资料页')

    const docDetail = await api(viewer, 'GET', `/resources/${doc.id}`)
    if (expectStatus(c, docDetail, 200, '读取规范资料详情')) {
      const d = docDetail.json
      c.eq(d?.itemLinkCount, 1, '规范资料 itemLinkCount=1')
      c.eq(d?.resourceLinkCount, 1, '规范资料 resourceLinkCount=1')
      c.eq(d?.linkCount, 2, '规范资料 linkCount=2')
      c.eq(d?.linkedItems?.length, 1, '规范资料 linkedItems=1')
      c.eq(d?.linkedItems?.[0]?.linkId, l1.json.id, '规范资料 linkedItems linkId')
      c.eq(d?.linkedItems?.[0]?.item?.id, tA, '规范资料 linkedItems.item.id=事项甲')
      c.eq(d?.linkedItems?.[0]?.item?.title, fx.items.a.title, '规范资料 linkedItems.item.title')
      c.eq(d?.linkedItems?.[0]?.context, '接口规范作为实现依据', '规范资料 linkedItems.context')
      c.eq(d?.relatedResources?.length, 1, '规范资料 relatedResources=1')
      c.eq(d?.relatedResources?.[0]?.linkId, l4.json.id, '规范资料 related linkId')
      c.eq(d?.relatedResources?.[0]?.resource?.id, dec.id, '规范资料 related resource=决策记录（含字典序较大端）')
      c.eq(d?.relatedResources?.[0]?.context, '规范引用决策', '规范资料 related context')
    }
    const decDetail = await api(owner, 'GET', `/resources/${dec.id}`)
    if (expectStatus(c, decDetail, 200, '读取决策资料详情')) {
      const d = decDetail.json
      c.eq(d?.itemLinkCount, 1, '决策资料 itemLinkCount=1')
      c.eq(d?.resourceLinkCount, 1, '决策资料 resourceLinkCount=1')
      c.eq(d?.linkedItems?.[0]?.item?.id, tA, '决策资料 linkedItems 含事项甲')
      c.eq(d?.relatedResources?.length, 1, '决策资料 relatedResources=1')
      c.eq(d?.relatedResources?.[0]?.resource?.id, doc.id, '决策资料 related resource=规范资料（字典序较小端）')
      c.eq(d?.relatedResources?.[0]?.linkId, l4.json.id, '决策资料 related linkId')
    }
    const auditLinks = n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'resource' AND action = 'update'", [fx.pid])[0]?.n)
    c.eq(auditLinks, baselineAudit + 4, '四条成功关联各记一条 update 审计')

    // 解除引用：越权、成功、幂等失败、视图同步
    expectError(c, await api(viewer, 'DELETE', `/resource-links/${l1.json.id}`), 403, 'forbidden', 'viewer 解除引用')
    const un1 = await api(member, 'DELETE', `/resource-links/${l1.json.id}`)
    if (expectStatus(c, un1, 200, 'member 解除规范资料对事项甲的引用')) {
      c.eq(un1.json?.ok, true, '解除引用 ok=true')
      c.eq(un1.json?.id, l1.json.id, '解除引用响应 id')
      c.eq(un1.json?.resourceId, doc.id, '解除引用响应 resourceId')
      c.eq(un1.json?.targetId, tA, '解除引用响应 targetId')
      c.eq(un1.json?.targetType, 'item', '解除引用响应 targetType')
    }
    expectError(c, await api(member, 'DELETE', `/resource-links/${l1.json.id}`), 404, 'not_found', '重复解除引用')
    expectError(c, await api(member, 'DELETE', '/resource-links/rlnk_missing'), 404, 'not_found', '解除不存在引用')
    const aAfter = await api(viewer, 'GET', `/items/${tA}/resources`)
    if (expectStatus(c, aAfter, 200, '解除后事项甲资料页')) {
      c.eq(aAfter.json?.resources?.length, 1, '事项甲剩余 1 份引用资料')
      c.eq(aAfter.json?.resources?.[0]?.id, dec.id, '事项甲剩余决策记录')
    }
    const docAfter = await api(viewer, 'GET', `/resources/${doc.id}`)
    if (expectStatus(c, docAfter, 200, '解除后规范资料详情')) {
      c.eq(docAfter.json?.itemLinkCount, 0, '规范资料 itemLinkCount=0')
      c.eq(docAfter.json?.resourceLinkCount, 1, '规范资料保留资料关联')
    }
    c.eq(n(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'resource' AND action = 'update'", [fx.pid])[0]?.n), baselineAudit + 5, '成功解除追加一条 update 审计')

    // 删除被引用资料：级联移除多态引用
    const tmp = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: `待删除并含引用的资料 ${suffix}` })
    if (!expectStatus(c, tmp, 201, '创建级联测试资料')) return
    const tmpLink = await api(owner, 'POST', `/resources/${tmp.json.id}/links`, { targetType: 'item', targetId: tB, context: '临时引用' })
    if (!expectStatus(c, tmpLink, 201, '为级联测试资料添加事项引用')) return
    const delTmp = await api(member, 'DELETE', `/resources/${tmp.json.id}`)
    if (expectStatus(c, delTmp, 200, '删除被引用资料')) {
      c.eq(delTmp.json?.removedLinks, 1, '删除响应 removedLinks=1')
      c.eq(delTmp.json?.title, `待删除并含引用的资料 ${suffix}`, '删除响应携带 title')
    }
    c.eq(n(q('SELECT COUNT(*) AS n FROM resource_links WHERE id = ?', [tmpLink.json.id])[0]?.n), 0, '被引用的多态关联已级联清理')
    expectError(c, await api(owner, 'GET', `/resources/${tmp.json.id}`), 404, 'not_found', '已删除被引用资料不可读')
    const bAfter = await api(owner, 'GET', `/items/${tB}/resources`)
    if (expectStatus(c, bAfter, 200, '删除后事项乙资料页')) c.eq(bAfter.json?.resources?.map((r) => r.id).join(','), out.id, '事项乙仅保留成果资料引用')
    const canonBad = n(q("SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ? AND target_type = 'resource' AND NOT (resource_id < target_id)", [fx.pid])[0]?.n)
    c.eq(canonBad, 0, 'DB：所有资料↔资料引用 resource_id < target_id')
    const orphan = n(q(
      "SELECT COUNT(*) AS n FROM resource_links l WHERE l.project_id = ? AND (NOT EXISTS (SELECT 1 FROM resources r WHERE r.id = l.resource_id AND r.project_id = l.project_id) OR (l.target_type = 'resource' AND NOT EXISTS (SELECT 1 FROM resources r WHERE r.id = l.target_id AND r.project_id = l.project_id)) OR (l.target_type = 'item' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.id = l.target_id AND i.project_id = l.project_id)))",
      [fx.pid],
    )[0]?.n)
    c.eq(orphan, 0, 'DB：无悬空引用')
    c.note('事项引用 3 条 + 资料双向关联 1 条；重复/反向重复 409、自关联 400 invalid_link、越权 403、归档解除 409；事项资料页与详情双向一致；解除引用与删除资料级联清理生效，审计追加 update')
  })

  await runCheck(G, 'RS-04', '全局搜索：关键词命中资料标题/正文/来源、通配符按字面转义、项目与可见性过滤、结果字段', async (c) => {
    if (!fx.pid || !fx.res.doc || !fx.res.dec || !fx.res.out) { c.fail('前置夹具未就绪'); return }
    const term = `Zephyr${suffix}`
    const scoped = await api(viewer, 'GET', `/search?q=${encodeURIComponent(term)}&project=${encodeURIComponent(fx.pid)}`)
    if (expectStatus(c, scoped, 200, 'viewer 按项目搜索资料正文关键词')) {
      const hits = scoped.json?.resources ?? []
      c.eq(hits.length, 1, '正文唯一关键词命中 1 条')
      const h = hits[0]
      c.eq(h?.id, fx.res.doc.id, '命中规范文档')
      c.eq(h?.kind, 'doc', '命中 kind=doc')
      c.eq(h?.kindLabel, '文档', '命中 kindLabel=文档')
      c.eq(h?.title, fx.res.doc.title, '命中标题为修订后标题')
      c.eq(h?.projectId, fx.pid, '命中 projectId')
      c.eq(h?.projectName, fx.projectName, '命中 projectName')
      c.match(String(h?.updatedAt ?? ''), /^\d{4}-\d{2}-\d{2}T/, '命中 updatedAt 为 ISO 时间')
      expectKeys(c, h, ['id', 'title', 'kind', 'kindLabel', 'summary', 'source', 'projectId', 'projectName', 'updatedAt'], '资料搜索结果字段')
      c.eq(scoped.json?.hiddenCount, 0, '限定有权项目搜索 hiddenCount=0')
    }
    // 若未对 LIKE 通配符转义，% 或 _ 会匹配项目下所有非空资料；此处要求仅命中含字面「100%_」的文档正文。
    for (const [qText, label] of [['100%_', '百分号+下划线组合'], ['_', '单独下划线'], ['%', '单独百分号']]) {
      const res = await api(viewer, 'GET', `/search?q=${encodeURIComponent(qText)}&project=${encodeURIComponent(fx.pid)}`)
      if (expectStatus(c, res, 200, `按字面量搜索「${label}」`)) {
        const ids = (res.json?.resources ?? []).map((r) => r.id)
        c.eq(ids.length, 1, `「${label}」仅命中含字面通配符的资料`)
        c.eq(ids[0], fx.res.doc.id, `「${label}」命中规范文档`)
      }
    }
    const summaryHit = await api(viewer, 'GET', `/search?q=${encodeURIComponent('瓶颈定位')}&project=${encodeURIComponent(fx.pid)}`)
    if (expectStatus(c, summaryHit, 200, '按摘要检索成果')) {
      c.eq(summaryHit.json?.resources?.map((r) => r.id).join(','), fx.res.out.id, '摘要命中成果资料')
      c.eq(summaryHit.json?.resources?.[0]?.kindLabel, '成果', '成果结果 kindLabel=成果')
    }
    const sourceHit = await api(viewer, 'GET', `/search?q=${encodeURIComponent('架构决策会议')}&project=${encodeURIComponent(fx.pid)}`)
    if (expectStatus(c, sourceHit, 200, '按来源检索决策记录')) {
      c.eq(sourceHit.json?.resources?.map((r) => r.id).join(','), fx.res.dec.id, '来源命中决策记录')
      c.eq(sourceHit.json?.resources?.[0]?.kindLabel, '决策记录', '决策结果 kindLabel=决策记录')
    }
    const unscoped = await api(owner, 'GET', `/search?q=${encodeURIComponent(term)}`)
    if (expectStatus(c, unscoped, 200, '不限定项目搜索')) {
      c.eq(unscoped.json?.resources?.length, 1, '不限定项目仅命中自己有权访问的 1 条')
      c.eq(unscoped.json?.resources?.[0]?.id, fx.res.doc.id, '全局搜索命中规范文档')
    }
    const hidden = await api(outsider, 'GET', `/search?q=${encodeURIComponent(term)}`)
    if (expectStatus(c, hidden, 200, '外部成员无项目范围搜索')) {
      c.ok(!(hidden.json?.resources ?? []).some((r) => r.id === fx.res.doc.id), '外部成员搜索结果不泄露无权限项目资料')
      c.ok(!(hidden.json?.resources ?? []).some((r) => r.projectId === fx.pid), '外部成员结果不含无权限项目')
    }
    expectError(c, await api(outsider, 'GET', `/search?q=${encodeURIComponent(term)}&project=${encodeURIComponent(fx.pid)}`), 403, 'forbidden', '外部成员限定无权限项目搜索')
    expectError(c, await api(owner, 'GET', '/search?q='), 400, 'validation_error', '空搜索词')
    expectError(c, await api(owner, 'GET', `/search?q=${'x'.repeat(101)}`), 400, 'validation_error', '搜索词超 100 字')
    c.note('搜索命中资料正文/摘要/来源；100%_、_、% 均按字面量仅命中含字面字符的文档（LIKE 已转义）；外部成员不可见且限定无权限项目 403')
  })

  await runCheck(G, 'RS-05', '备份与恢复：导出/备份包含资料与引用，恢复重建资源/关联/负责人映射且原项目不变、ID 全新、无悬空引用', async (c) => {
    if (!fx.pid || !fx.res.doc || !fx.res.dec || !fx.res.out || !fx.items.a || !fx.items.b || !fx.links.decA || !fx.links.outB || !fx.links.docDec) { c.fail('前置夹具未就绪'); return }
    const oldIds = [fx.res.doc.id, fx.res.dec.id, fx.res.out.id].sort()
    const oldLinkIds = [fx.links.decA.id, fx.links.outB.id, fx.links.docDec.id].sort()
    const origCounts = q('SELECT project_id, COUNT(*) AS n FROM resources WHERE project_id IN (?, ?) GROUP BY project_id', [fx.pid, fx.pid2]).reduce((acc, r) => ({ ...acc, [r.project_id]: n(r.n) }), {})
    c.eq(origCounts[fx.pid], 3, '源项目 DB resources=3')
    c.eq(n(q('SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ?', [fx.pid])[0]?.n), 3, '源项目 DB resource_links=3')

    expectError(c, await api(owner, 'GET', '/projects/project_missing/backup'), 404, 'not_found', '备份不存在项目')
    expectError(c, await api(member, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', 'member 下载备份')
    expectError(c, await api(viewer, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', 'viewer 下载备份')
    expectError(c, await api(anon, 'GET', `/projects/${fx.pid}/backup`), 401, 'unauthorized', '匿名下载备份')
    const backupRes = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (!expectStatus(c, backupRes, 200, 'owner 下载项目备份')) return
    const b = backupRes.json
    c.eq(b?.format, 'hesio.backup.v1', 'backup.format=hesio.backup.v1')
    c.ok(Array.isArray(b?.data?.resources), 'backup.data.resources 为数组')
    c.ok(Array.isArray(b?.data?.resourceLinks), 'backup.data.resourceLinks 为数组')
    const expResIds = (b?.data?.resources ?? []).map((r) => r.id).sort()
    const expLinkIds = (b?.data?.resourceLinks ?? []).map((l) => l.id).sort()
    c.eq(expResIds.join(','), oldIds.join(','), '备份含 3 份资料的原始 ID')
    c.eq(expLinkIds.join(','), oldLinkIds.join(','), '备份含 3 条有效引用（决策↔事项甲、成果↔事项乙、规范↔决策）')
    c.eq(n(b?.summary?.resources), 3, 'backup.summary.resources=3')
    c.eq(n(b?.summary?.resourceLinks), 3, 'backup.summary.resourceLinks=3')
    c.ok(!JSON.stringify(b?.data?.resources ?? []).includes('Resource@12345'), '备份资料数据不含用户明文口令')
    const backupText = backupRes.text

    const exportRes = await api(viewer, 'GET', `/projects/${fx.pid}/export?format=json`)
    if (expectStatus(c, exportRes, 200, 'viewer 导出 JSON')) {
      c.eq((exportRes.json?.data?.resources ?? []).map((r) => r.id).sort().join(','), oldIds.join(','), 'JSON 导出包含全部资料')
      c.eq((exportRes.json?.data?.resourceLinks ?? []).map((l) => l.id).sort().join(','), oldLinkIds.join(','), 'JSON 导出包含全部资料引用')
    }
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/export?format=json`), 403, 'forbidden', '非成员导出资料')

    const restore = await postRaw(restorer, '/projects/restore', backupText)
    if (!expectStatus(c, restore, 201, '恢复专员按原样备份文本恢复项目')) return
    expectKeys(c, restore.json, ['project', 'restore'], '恢复响应字段')
    const newProject = restore.json?.project ?? {}
    const info = restore.json?.restore ?? {}
    const newPid = newProject.id
    if (!c.ok(typeof newPid === 'string' && newPid && newPid !== fx.pid, '恢复得到全新项目 ID')) return
    fx.restored = newProject
    fx.restoredPid = newPid
    c.eq(newProject.key, `${fx.key}-2`, '恢复项目 key 追加 -2')
    c.eq(newProject.name, fx.projectName, '恢复项目名称保持')
    c.eq(newProject.role, 'owner', '恢复专员成为新项目 owner')
    c.eq(n(info.restored?.resources), 3, 'restore.restored.resources=3')
    c.eq(n(info.restored?.resourceLinks), 3, 'restore.restored.resourceLinks=3')
    c.eq(info.checksum, b.checksum, 'restore.checksum 与备份一致')
    c.ok(Array.isArray(info.skippedMembers) && info.skippedMembers.length === 0, '所有成员均可映射，无跳过成员')

    const newList = await api(restorer, 'GET', `/projects/${newPid}/resources`)
    if (!expectStatus(c, newList, 200, '读取恢复后的资料库')) return
    const restoredRes = newList.json?.resources ?? []
    c.eq(restoredRes.length, 3, '恢复后资料 3 份')
    c.eq(newList.json?.counts?.all, 3, '恢复后 counts.all=3')
    c.eq(newList.json?.counts?.doc, 1, '恢复后 counts.doc=1')
    c.eq(newList.json?.counts?.decision, 1, '恢复后 counts.decision=1')
    c.eq(newList.json?.counts?.outcome, 1, '恢复后 counts.outcome=1')
    const byTitle = Object.fromEntries(restoredRes.map((r) => [r.title, r]))
    const oldByTitle = [fx.res.doc, fx.res.dec, fx.res.out]
    const newIdMap = {}
    for (const oldR of oldByTitle) {
      const nr = byTitle[oldR.title]
      if (!c.ok(nr, `恢复后存在资料「${oldR.title}」`)) continue
      newIdMap[oldR.id] = nr.id
      c.ok(nr.id !== oldR.id, `恢复后资料 ID 重新生成（${oldR.title}）`)
      c.ok(!oldIds.includes(nr.id), '新资料 ID 不与源项目冲突')
      c.eq(nr.projectId, newPid, '恢复后资料归属新项目')
      c.eq(nr.kind, oldR.kind, `恢复后资料类型保持（${oldR.kind}）`)
      c.eq(nr.kindLabel, oldR.kindLabel, '恢复后资料类型标签保持')
      c.eq(nr.summary, oldR.summary ?? null, '恢复后摘要保持')
      c.eq(nr.content, oldR.content ?? null, '恢复后正文保持')
      c.eq(nr.source, oldR.source ?? null, '恢复后来源保持')
      c.eq(nr.createdBy?.id, oldR.createdBy?.id, '恢复后创建人按用户名映射到同一用户')
    }
    if (!c.eq(Object.keys(newIdMap).length, 3, '三份资料均完成新旧 ID 映射')) return

    const newItemsRes = await api(restorer, 'GET', `/items?projectId=${encodeURIComponent(newPid)}&page=1&pageSize=100`)
    if (!expectStatus(c, newItemsRes, 200, '读取恢复后事项')) return
    const newItems = newItemsRes.json?.items ?? []
    const newItemA = newItems.find((i) => i.title === fx.items.a.title)
    const newItemB = newItems.find((i) => i.title === fx.items.b.title)
    if (!c.ok(newItemA && newItemB && newItemA.id !== fx.items.a.id && newItemB.id !== fx.items.b.id, '恢复后两个事项均重新映射 ID')) return
    fx.restoredItemA = newItemA.id
    fx.restoredItemB = newItemB.id
    const newDoc = byTitle[fx.res.doc.title]
    const newDec = byTitle[fx.res.dec.title]
    const newOut = byTitle[fx.res.out.title]

    const na = await api(restorer, 'GET', `/items/${newItemA.id}/resources`)
    if (expectStatus(c, na, 200, '读取恢复后事项甲引用资料')) {
      c.eq(na.json?.resources?.length, 1, '恢复后事项甲仅保留 1 条有效引用（已解除的规范引用不复活）')
      c.eq(na.json?.resources?.[0]?.id, newDec.id, '恢复后事项甲引用新决策记录')
      c.eq(na.json?.resources?.[0]?.context, '发布决策依据', '恢复后事项引用上下文保持')
      c.eq(na.json?.resources?.[0]?.linkedBy?.id, fx.users.owner.id, '恢复后引用 linkedBy 映射到原用户')
      c.ok(na.json?.resources?.[0]?.linkId !== fx.links.decA.id, '恢复后引用 linkId 重新生成')
    }
    const nb = await api(restorer, 'GET', `/items/${newItemB.id}/resources`)
    if (expectStatus(c, nb, 200, '读取恢复后事项乙引用资料')) {
      c.eq(nb.json?.resources?.length, 1, '恢复后事项乙保留 1 条成果引用')
      c.eq(nb.json?.resources?.[0]?.id, newOut.id, '恢复后事项乙引用新成果资料')
      c.eq(nb.json?.resources?.[0]?.linkId !== fx.links.outB.id, true, '恢复后成果引用 linkId 重新生成')
    }
    const newDecDetail = await api(restorer, 'GET', `/resources/${newDec.id}`)
    if (expectStatus(c, newDecDetail, 200, '读取恢复后决策资料详情')) {
      const d = newDecDetail.json
      c.eq(d?.itemLinkCount, 1, '恢复后决策资料事项引用=1')
      c.eq(d?.linkedItems?.[0]?.item?.id, newItemA.id, '恢复后决策资料 linkedItems 指向新事项甲 ID')
      c.eq(d?.linkedItems?.[0]?.context, '发布决策依据', '恢复后决策资料事项上下文保持')
      c.eq(d?.resourceLinkCount, 1, '恢复后决策资料关联资料=1')
      c.eq(d?.relatedResources?.[0]?.resource?.id, newDoc.id, '恢复后决策资料关联指向新规范资料 ID')
      c.eq(d?.relatedResources?.[0]?.context, '规范引用决策', '恢复后资料↔资料上下文保持')
      c.ok(d?.relatedResources?.[0]?.linkId !== fx.links.docDec.id, '恢复后资料关联 linkId 重新生成')
    }
    const newDocDetail = await api(restorer, 'GET', `/resources/${newDoc.id}`)
    if (expectStatus(c, newDocDetail, 200, '读取恢复后规范资料详情')) {
      c.eq(newDocDetail.json?.itemLinkCount, 0, '恢复后规范资料无事项引用')
      c.eq(newDocDetail.json?.resourceLinkCount, 1, '恢复后规范资料保留资料关联')
      c.eq(newDocDetail.json?.relatedResources?.[0]?.resource?.id, newDec.id, '恢复后规范资料反向关联可见（规范存储）')
    }

    const nrCount = n(q('SELECT COUNT(*) AS n FROM resources WHERE project_id = ?', [newPid])[0]?.n)
    const nlCount = n(q('SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ?', [newPid])[0]?.n)
    c.eq(nrCount, 3, 'DB：新项目 resources=3')
    c.eq(nlCount, 3, 'DB：新项目 resource_links=3')
    c.eq(n(q('SELECT COUNT(*) AS n FROM resources WHERE id IN (?, ?, ?)', [newDoc.id, newDec.id, newOut.id])[0]?.n), 3, 'DB：新资源行存在')
    c.eq(n(q("SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ? AND target_type = 'resource' AND NOT (resource_id < target_id)", [newPid])[0]?.n), 0, 'DB：新项目资料关联仍按字典序规范化')
    const orphanSql = "SELECT COUNT(*) AS n FROM resource_links l WHERE l.project_id = ? AND (NOT EXISTS (SELECT 1 FROM resources r WHERE r.id = l.resource_id AND r.project_id = l.project_id) OR (l.target_type = 'resource' AND NOT EXISTS (SELECT 1 FROM resources r WHERE r.id = l.target_id AND r.project_id = l.project_id)) OR (l.target_type = 'item' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.id = l.target_id AND i.project_id = l.project_id)))"
    c.eq(n(q(orphanSql, [newPid])[0]?.n), 0, 'DB：新项目无悬空资料引用')
    const crossProject = n(q('SELECT COUNT(*) AS n FROM resource_links l JOIN resources r ON r.id = l.resource_id WHERE l.project_id = ? AND r.project_id <> ?', [newPid, newPid])[0]?.n)
    c.eq(crossProject, 0, 'DB：新项目引用不指向旧项目资料')
    c.eq(n(q("SELECT COUNT(*) AS n FROM resource_links WHERE project_id = ? AND id IN (?, ?, ?)", [fx.pid, ...oldLinkIds])[0]?.n), 3, 'DB：源项目引用保持不变')
    const srcRes = await api(owner, 'GET', `/projects/${fx.pid}/resources`)
    if (expectStatus(c, srcRes, 200, '恢复后读取源项目资料')) {
      c.eq(srcRes.json?.resources?.map((r) => r.id).sort().join(','), oldIds.join(','), '恢复后源项目资料 ID 集合不变')
    }
    c.note('owner 备份与 viewer JSON 导出均含 3 资料 + 3 引用；恢复后新项目 IDs/links 全新、字典序与负责人映射保持、事件关联与上下文完整、已解除引用不复活；源项目数据不变且无跨项目悬空引用')
  })
}
