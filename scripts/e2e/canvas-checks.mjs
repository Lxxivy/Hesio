// FR-06 自由画布契约检查（CV-01～CV-04）：真实 HTTP + MySQL 只读断言。
// 覆盖：读取/写入权限与项目隔离、事项节点（业务只读）与资料卡（可编辑）创建/校验、
// 批量位置保存幂等与回滚友好校验、事项业务字段不因拖动变化、删除/归档只读、审计留痕。
import { api, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const unwrapItem = (res) => res?.json?.item ?? res?.json ?? null

export async function runCanvasChecks() {
  const G = 'FR-06 自由画布'
  const suffix = Date.now().toString(36).slice(-6).toUpperCase()
  const owner = makeSession('cv-owner')
  const member = makeSession('cv-member')
  const viewer = makeSession('cv-viewer')
  const outsider = makeSession('cv-outsider')
  const db = ctx.opts.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db }).map((row) => ({ ...row }))

  let ownerId = ''
  let memberId = ''
  let viewerId = ''
  let pid = ''
  let pid2 = ''
  let itemA = null
  let itemB = null
  let itemC = null
  let itemARawBefore = null
  let note1 = null
  let note2 = null
  let itemNode1 = null
  let note1CreatedAt = ''

  await runCheck(G, 'CV-01', '画布权限与创建：匿名 401 / 非成员 403 / viewer 只读 / 成员可写；资料卡校验与默认值、事项节点派生只读、重复放入 409、跨项目拒绝', async (c) => {
    const regOwner = await api(owner, 'POST', '/auth/register', { username: `e2e_cv_${suffix}`, name: '画布负责人甲', password: 'e2ePass123' })
    if (!expectStatus(c, regOwner, 201, '注册画布负责人')) return
    ownerId = regOwner.json?.user?.id
    const regMember = await api(member, 'POST', '/auth/register', { username: `e2e_cvm_${suffix}`, name: '画布成员乙', password: 'e2ePass123' })
    if (!expectStatus(c, regMember, 201, '注册画布成员')) return
    memberId = regMember.json?.user?.id
    const regViewer = await api(viewer, 'POST', '/auth/register', { username: `e2e_cvv_${suffix}`, name: '画布访客丙', password: 'e2ePass123' })
    if (!expectStatus(c, regViewer, 201, '注册画布访客')) return
    viewerId = regViewer.json?.user?.id
    const regOut = await api(outsider, 'POST', '/auth/register', { username: `e2e_cvo_${suffix}`, name: '画布外部人员', password: 'e2ePass123' })
    if (!expectStatus(c, regOut, 201, '注册非成员')) return

    const created = await api(owner, 'POST', '/projects', { name: `画布 E2E ${suffix}`, goal: '验证 FR-06 自由画布', key: `CV${suffix}` })
    if (!expectStatus(c, created, 201, 'POST /projects')) return
    pid = created.json?.id
    const created2 = await api(owner, 'POST', '/projects', { name: `画布隔离 ${suffix}`, goal: '另一个项目', key: `CW${suffix}` })
    if (!expectStatus(c, created2, 201, 'POST /projects（第二项目）')) return
    pid2 = created2.json?.id
    if (expectStatus(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: memberId, role: 'member' }), [200, 201], '添加成员')) { /* ok */ }
    if (expectStatus(c, await api(owner, 'POST', `/projects/${pid}/members`, { userId: viewerId, role: 'viewer' }), [200, 201], '添加访客')) { /* ok */ }

    // 创建事项必须落到项目的某个阶段：从真实阶段端点读取，避免写死种子阶段 id。
    const st1 = await api(owner, 'GET', `/projects/${pid}/stages`)
    const st2 = await api(owner, 'GET', `/projects/${pid2}/stages`)
    const stageId = st1.json?.items?.[0]?.id
    const stageId2 = st2.json?.items?.[0]?.id
    if (!c.ok(typeof stageId === 'string' && stageId.length > 0, '项目存在可用阶段 stageId')) return
    if (!c.ok(typeof stageId2 === 'string' && stageId2.length > 0, '第二项目存在可用阶段 stageId')) return

    const mk = async (title, extra = {}) => {
      const res = await api(owner, 'POST', '/items', { projectId: pid, stageId, ownerId: memberId, title, type: 'task', acceptance: [{ text: '验收一', done: false }], status: 'doing', ...extra })
      return res
    }
    const ra = await mk(`画布事项 A-${suffix}`)
    if (!expectStatus(c, ra, [200, 201], '创建事项 A')) return
    itemA = unwrapItem(ra)
    const ga0 = await api(owner, 'GET', `/items/${itemA.id}`)
    if (expectStatus(c, ga0, 200, '读取事项 A 基线')) itemA = unwrapItem(ga0)
    const rb = await mk(`画布事项 B-${suffix}`, { status: 'todo' })
    if (!expectStatus(c, rb, [200, 201], '创建事项 B')) return
    itemB = unwrapItem(rb)
    const rc = await api(owner, 'POST', '/items', { projectId: pid2, stageId: stageId2, ownerId, title: `画布他项 C-${suffix}`, type: 'task', acceptance: [{ text: '验收一', done: false }], status: 'todo' })
    if (!expectStatus(c, rc, [200, 201], '创建第二项目事项 C')) return
    itemC = unwrapItem(rc)
    if (db) itemARawBefore = q('SELECT title, status, owner_id, updated_at, due_date FROM items WHERE id = ?', [itemA.id])[0] ?? null

    // 权限矩阵
    expectError(c, await api(makeSession('cv-anon'), 'GET', `/projects/${pid}/canvas`), 401, 'unauthorized', '匿名 GET canvas')
    expectError(c, await api(outsider, 'GET', `/projects/${pid}/canvas`), 403, 'forbidden', '非成员 GET canvas')
    expectError(c, await api(outsider, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '越权卡片' }), 403, 'forbidden', '非成员 POST canvas 节点')
    const vget = await api(viewer, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, vget, 200, 'viewer GET canvas')) {
      expectKeys(c, vget.json, ['projectId', 'role', 'archived', 'nodes'], 'canvas 响应字段')
      c.eq(vget.json?.projectId, pid, 'canvas.projectId')
      c.eq(vget.json?.role, 'viewer', 'viewer 视角 role=viewer')
      c.eq(vget.json?.archived, false, '活跃项目 archived=false')
      c.ok(Array.isArray(vget.json?.nodes) && vget.json.nodes.length === 0, '初始画布为空白（nodes=[]）')
    }
    expectError(c, await api(viewer, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '访客不能写' }), 403, 'forbidden', 'viewer POST 资料卡')
    const mget = await api(member, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, mget, 200, 'member GET canvas')) c.eq(mget.json?.role, 'member', 'member 视角 role=member')

    const pathsOf = (res) => (res.json?.error?.details ?? []).map((d) => d?.path)
    const invalid = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'bogus', x: -1, y: 4001 })
    if (expectError(c, invalid, 400, 'validation_error', '非法 kind/坐标')) {
      const paths = pathsOf(invalid)
      for (const f of ['kind', 'x', 'y']) c.includes(paths, f, `details 含 ${f}`)
    }
    const noItem = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item' })
    if (expectError(c, noItem, 400, 'validation_error', '事项节点缺少 itemId')) c.includes(pathsOf(noItem), 'itemId', 'details 含 itemId')
    const alien = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemC.id })
    if (expectError(c, alien, 400, 'validation_error', '放入其他项目的事项')) c.includes(pathsOf(alien), 'itemId', '跨项目事项被 itemId 校验拒绝')
    const ghost = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: 'item-not-exist' })
    if (expectError(c, ghost, 400, 'validation_error', '放入不存在的事项')) c.includes(pathsOf(ghost), 'itemId', '不存在事项被 itemId 校验拒绝')
    const badNote = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, {
      kind: 'note', title: '   ', body: '字'.repeat(2001), linkUrl: 'javascript:alert(1)', color: 'pink',
    })
    if (expectError(c, badNote, 400, 'validation_error', '资料卡字段校验')) {
      const paths = pathsOf(badNote)
      for (const f of ['title', 'body', 'linkUrl', 'color']) c.includes(paths, f, `details 含 ${f}`)
    }
    const badTitle = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '题'.repeat(81) })
    if (expectError(c, badTitle, 400, 'validation_error', '资料卡标题超长')) c.includes(pathsOf(badTitle), 'title', '81 字标题被 title 校验拒绝')

    // 合法资料卡：成员创建，字段归一化
    const n1 = await api(member, 'POST', `/projects/${pid}/canvas/nodes`, {
      kind: 'note', title: '  发布检查清单  ', body: '第一步\r\n第二步', linkUrl: 'https://example.com/runbook', color: 'amber', x: 120, y: 80,
    })
    if (expectStatus(c, n1, 201, '成员创建资料卡')) {
      note1 = n1.json
      expectKeys(c, note1, ['id', 'projectId', 'kind', 'itemId', 'title', 'body', 'linkUrl', 'color', 'x', 'y', 'z', 'createdBy', 'createdByName', 'createdAt', 'updatedAt', 'item'], 'CanvasNode 字段')
      c.match(note1?.id, /^cnode_/, '节点 id 以 cnode_ 开头')
      c.eq(note1?.projectId, pid, 'note.projectId')
      c.eq(note1?.kind, 'note', 'note.kind')
      c.eq(note1?.itemId, null, 'note.itemId=null')
      c.eq(note1?.item, null, 'note.item=null')
      c.eq(note1?.title, '发布检查清单', '标题去首尾空白')
      c.eq(note1?.body, '第一步\n第二步', '正文 CRLF 归一化为 LF')
      c.eq(note1?.linkUrl, 'https://example.com/runbook', '链接保留')
      c.eq(note1?.color, 'amber', '颜色 amber')
      c.eq(note1?.x, 120, 'x=120')
      c.eq(note1?.y, 80, 'y=80')
      c.ok(Number.isInteger(note1?.z) && note1.z > 0, 'z 为递增正整数')
      c.eq(note1?.createdBy, memberId, 'createdBy=成员')
      c.eq(note1?.createdByName, '画布成员乙', 'createdByName=成员姓名')
      c.match(String(note1?.createdAt ?? ''), /^\d{4}-\d{2}-\d{2}T/, 'createdAt 为 ISO 时间字符串')
      note1CreatedAt = note1?.createdAt
    }
    // 默认值：负责人创建，不传 x/y/color/link/body
    const n2 = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '默认样式卡片' })
    if (expectStatus(c, n2, 201, '创建默认资料卡')) {
      note2 = n2.json
      c.eq(note2?.color, 'slate', '默认颜色 slate')
      c.eq(note2?.linkUrl, '', '默认链接空串')
      c.eq(note2?.body, '', '默认正文空串')
      c.ok(typeof note2?.x === 'number' && note2.x >= 0 && typeof note2?.y === 'number' && note2.y >= 0, '默认位置由服务端自动分配且非负')
      c.ok(note2?.x !== note1?.x || note2?.y !== note1?.y, '自动分配位置不与已有节点重叠在原位')
      c.eq(note2?.createdBy, ownerId, 'createdBy=负责人')
    }

    // 事项节点：数据驱动，仅展示位置；不接受客户端改写标题
    const ni = await api(member, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemA.id, title: '不应生效的标题', x: 400, y: 200 })
    if (expectStatus(c, ni, 201, '放入事项节点 A')) {
      itemNode1 = ni.json
      expectKeys(c, itemNode1, ['id', 'projectId', 'kind', 'itemId', 'title', 'body', 'linkUrl', 'color', 'x', 'y', 'z', 'createdBy', 'createdByName', 'createdAt', 'updatedAt', 'item'], '事项节点字段')
      c.eq(itemNode1?.kind, 'item', 'kind=item')
      c.eq(itemNode1?.itemId, itemA.id, 'itemId=A')
      c.eq(itemNode1?.title, itemA.title, '标题派生自事项（忽略客户端 title）')
      c.eq(itemNode1?.body, null, '事项节点 body=null')
      c.eq(itemNode1?.linkUrl, null, '事项节点 linkUrl=null')
      c.eq(itemNode1?.color, null, '事项节点 color=null')
      c.eq(itemNode1?.x, 400, 'x=400')
      c.eq(itemNode1?.y, 200, 'y=200')
      c.eq(itemNode1?.createdBy, memberId, '事项节点 createdBy=成员')
      if (c.ok(isObj(itemNode1?.item), '事项节点内嵌 item 摘要')) {
        expectKeys(c, itemNode1.item, ['id', 'code', 'title', 'status', 'type', 'dueDate', 'ownerId', 'ownerName', 'blocked'], 'CanvasItemSummary 字段')
        c.eq(itemNode1.item.id, itemA.id, '摘要 id')
        c.eq(itemNode1.item.code, itemA.code, '摘要 code')
        c.eq(itemNode1.item.status, 'doing', '摘要 status 实时取值')
        c.eq(itemNode1.item.type, 'task', '摘要 type')
        c.eq(itemNode1.item.ownerId, memberId, '摘要 ownerId')
        c.eq(itemNode1.item.ownerName, '画布成员乙', '摘要 ownerName')
        c.eq(itemNode1.item.blocked, false, '摘要 blocked=false')
      }
    }
    expectError(c, await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemA.id }), 409, 'canvas_node_exists', '同一事项重复放入')

    // 写入后：事项本体不被画布创建影响
    const after = await api(owner, 'GET', `/items/${itemA.id}`)
    if (expectStatus(c, after, 200, 'GET 事项 A')) {
      c.eq(JSON.stringify(unwrapItem(after)), JSON.stringify(itemA), '放入画布后事项 DTO 与创建时完全一致')
    }
    const vAfter = await api(viewer, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, vAfter, 200, 'viewer 再次读取画布')) {
      c.eq(vAfter.json?.nodes?.length, 3, '画布共 3 个节点（1 事项 + 2 资料卡）')
      const kinds = (vAfter.json?.nodes ?? []).map((n) => `${n.kind}:${n.id}`).sort()
      c.eq(kinds.join('|'), [`item:${itemNode1?.id}`, `note:${note1?.id}`, `note:${note2?.id}`].sort().join('|'), '节点 id/类型集合')
    }
  })

  await runCheck(G, 'CV-02', '拖动保存：批量坐标更新（updated/received）、重复保存幂等、校验/404/越权/跨项目拒绝；事项业务字段与 updated_at 不因拖动变化', async (c) => {
    if (!pid || !itemA || !note1 || !note2 || !itemNode1 || !pid2) return c.fail('前置数据未就绪（CV-01 失败）')
    const moved = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, {
      positions: [{ id: itemNode1.id, x: 400.5, y: 300 }, { id: note1.id, x: 10, y: 20 }],
    })
    if (expectStatus(c, moved, 200, '批量保存两个节点位置')) {
      expectKeys(c, moved.json, ['ok', 'updated', 'received'], 'layout 响应字段')
      c.eq(moved.json?.ok, true, 'layout.ok=true')
      c.eq(moved.json?.updated, 2, 'updated=2')
      c.eq(moved.json?.received, 2, 'received=2')
    }
    const again = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, {
      positions: [{ id: itemNode1.id, x: 400.5, y: 300 }, { id: note1.id, x: 10, y: 20 }],
    })
    if (expectStatus(c, again, 200, '相同坐标重复保存')) {
      c.eq(again.json?.updated, 0, '无变化时 updated=0（幂等，不重复写审计）')
      c.eq(again.json?.received, 2, '无变化时 received 仍回显提交条数 2')
    }
    const partial = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, {
      positions: [{ id: itemNode1.id, x: 420, y: 300 }, { id: note1.id, x: 10, y: 20 }],
    })
    if (expectStatus(c, partial, 200, '仅移动一个节点')) {
      c.eq(partial.json?.updated, 1, '仅变化的 1 个节点计入 updated')
      c.eq(partial.json?.received, 2, 'received=2')
    }
    const byMember = await api(member, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [{ id: note2.id, x: 30, y: 40 }] })
    if (expectStatus(c, byMember, 200, '普通成员移动资料卡')) {
      c.eq(byMember.json?.updated, 1, '成员移动 updated=1')
    }
    expectError(c, await api(viewer, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [{ id: note2.id, x: 5, y: 5 }] }), 403, 'forbidden', 'viewer 拖动保存')

    // 结构校验
    const pathsOf = (res) => (res.json?.error?.details ?? []).map((d) => d?.path)
    const missing = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, {})
    if (expectError(c, missing, 400, 'validation_error', '缺少 positions')) c.includes(pathsOf(missing), 'positions', 'details 含 positions')
    const empty = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [] })
    if (expectError(c, empty, 400, 'validation_error', 'positions 为空')) c.includes(pathsOf(empty), 'positions', 'details 含 positions')
    const huge = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: Array.from({ length: 501 }, (_, i) => ({ id: `cnode_${i}`, x: 1, y: 1 })) })
    if (expectError(c, huge, 400, 'validation_error', 'positions 超过 500 条')) c.includes(pathsOf(huge), 'positions', 'details 含 positions')
    const badEntries = await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, {
      positions: [
        { id: '', x: 1, y: 1 },
        { id: itemNode1.id, x: -1, y: 1 },
        { id: itemNode1.id, x: 'abc', y: 0 },
        { id: note1.id, x: 1, y: 4001 },
      ],
    })
    if (expectError(c, badEntries, 400, 'validation_error', '逐条校验位置条目')) {
      const paths = pathsOf(badEntries)
      for (const p of ['positions[0].id', 'positions[1].x', 'positions[2].id', 'positions[2].x', 'positions[3].y']) c.includes(paths, p, `details 含 ${p}`)
    }
    expectError(c, await api(owner, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [{ id: 'cnode_missing', x: 1, y: 1 }] }), 404, 'canvas_node_not_found', '不存在的节点 id')
    expectError(c, await api(owner, 'PATCH', `/projects/${pid2}/canvas/layout`, { positions: [{ id: note1.id, x: 1, y: 1 }] }), 404, 'canvas_node_not_found', '跨项目移动他项目节点')

    // 坐标已落库且仅坐标变化
    const get = await api(owner, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, get, 200, '读取移动后的画布')) {
      const map = Object.fromEntries((get.json?.nodes ?? []).map((n) => [n.id, n]))
      c.eq(map[itemNode1.id]?.x, 420, '事项节点 x=420 已持久化')
      c.eq(map[itemNode1.id]?.y, 300, '事项节点 y=300 已持久化')
      c.eq(map[note1.id]?.x, 10, 'note1 x=10')
      c.eq(map[note1.id]?.y, 20, 'note1 y=20')
      c.eq(map[note2.id]?.x, 30, 'note2 x=30')
      c.eq(map[note2.id]?.y, 40, 'note2 y=40')
      c.eq(map[note1.id]?.title, '发布检查清单', '移动不改资料卡标题')
      c.eq(map[note1.id]?.createdAt, note1CreatedAt, '移动不改 createdAt')
      c.eq(map[itemNode1.id]?.item?.status, 'doing', '移动不改事项状态')
      c.eq(map[itemNode1.id]?.item?.ownerId, memberId, '移动不改事项负责人')
    }
    const itemAfter = await api(owner, 'GET', `/items/${itemA.id}`)
    if (expectStatus(c, itemAfter, 200, '拖动后读取事项 A')) {
      c.eq(JSON.stringify(unwrapItem(itemAfter)), JSON.stringify(itemA), '拖动仅改展示坐标：事项 DTO 全量不变')
    }
    if (db && itemARawBefore) {
      const raw = q('SELECT title, status, owner_id, updated_at, due_date FROM items WHERE id = ?', [itemA.id])[0] ?? null
      c.eq(JSON.stringify(raw), JSON.stringify(itemARawBefore), '数据库 items 行（含 updated_at）未被画布拖动修改')
    }
  })

  await runCheck(G, 'CV-03', '资料卡编辑/删除与事项节点只读：字段校验、viewer 只读、移出事项不删除事项且可再次放入、跨项目/不存在节点 404、归档后全部写入 409 project_archived', async (c) => {
    if (!pid || !itemA || !note1 || !note2 || !itemNode1 || !pid2 || !itemB) return c.fail('前置数据未就绪（CV-01 失败）')
    const pathsOf = (res) => (res.json?.error?.details ?? []).map((d) => d?.path)
    expectError(c, await api(owner, 'PATCH', `/projects/${pid}/canvas/nodes/${itemNode1.id}`, { title: '改事项标题' }), 400, 'canvas_item_readonly', '事项节点不可在画布编辑')
    expectError(c, await api(owner, 'PATCH', `/projects/${pid}/canvas/nodes/cnode_missing`, { title: 'x' }), 404, 'canvas_node_not_found', '编辑不存在节点')
    expectError(c, await api(owner, 'PATCH', `/projects/${pid2}/canvas/nodes/${note1.id}`, { title: '跨项目改名' }), 404, 'canvas_node_not_found', '跨项目编辑节点')
    expectError(c, await api(owner, 'DELETE', `/projects/${pid2}/canvas/nodes/${note1.id}`), 404, 'canvas_node_not_found', '跨项目删除节点')
    expectError(c, await api(viewer, 'PATCH', `/projects/${pid}/canvas/nodes/${note1.id}`, { title: '访客改名' }), 403, 'forbidden', 'viewer 编辑资料卡')
    expectError(c, await api(viewer, 'DELETE', `/projects/${pid}/canvas/nodes/${note1.id}`), 403, 'forbidden', 'viewer 删除资料卡')

    const upd = await api(owner, 'PATCH', `/projects/${pid}/canvas/nodes/${note1.id}`, { title: '更新后的清单', body: '', linkUrl: '', color: 'rose' })
    if (expectStatus(c, upd, 200, '编辑资料卡内容')) {
      c.eq(upd.json?.title, '更新后的清单', '标题已更新')
      c.eq(upd.json?.body, '', '正文清空')
      c.eq(upd.json?.linkUrl, '', '链接清空')
      c.eq(upd.json?.color, 'rose', '颜色改为 rose')
      c.eq(upd.json?.x, 10, '编辑不改变 x')
      c.eq(upd.json?.y, 20, '编辑不改变 y')
      c.eq(upd.json?.createdAt, note1CreatedAt, '编辑不改变 createdAt')
      c.eq(upd.json?.kind, 'note', '仍为资料卡')
    }
    const badCases = [
      [{ foo: 'bar' }, 'content', '无可修改字段'],
      [{ title: '   ' }, 'title', '标题为空'],
      [{ title: '题'.repeat(81) }, 'title', '标题超 80 字'],
      [{ body: '字'.repeat(2001) }, 'body', '正文超 2000 字'],
      [{ linkUrl: 'ftp://example.com' }, 'linkUrl', '非 http(s) 链接'],
      [{ color: 'black' }, 'color', '不支持的颜色'],
    ]
    for (const [body, path, label] of badCases) {
      const res = await api(owner, 'PATCH', `/projects/${pid}/canvas/nodes/${note1.id}`, body)
      if (expectError(c, res, 400, 'validation_error', `编辑校验：${label}`)) c.includes(pathsOf(res), path, `details 含 ${path}`)
    }
    const byMember = await api(member, 'PATCH', `/projects/${pid}/canvas/nodes/${note2.id}`, { title: '成员编辑卡片', color: 'blue', linkUrl: 'http://example.org/doc' })
    if (expectStatus(c, byMember, 200, '成员编辑资料卡')) {
      c.eq(byMember.json?.title, '成员编辑卡片', '成员可编辑资料卡标题')
      c.eq(byMember.json?.color, 'blue', '成员可改颜色')
      c.eq(byMember.json?.linkUrl, 'http://example.org/doc', '成员可改 http 链接')
    }

    // 删除资料卡
    const delNote = await api(member, 'DELETE', `/projects/${pid}/canvas/nodes/${note2.id}`)
    if (expectStatus(c, delNote, 200, '成员删除资料卡')) {
      expectKeys(c, delNote.json, ['ok', 'id'], '删除响应字段')
      c.eq(delNote.json?.ok, true, '删除 ok=true')
      c.eq(delNote.json?.id, note2.id, '删除回显 id')
    }
    expectError(c, await api(member, 'DELETE', `/projects/${pid}/canvas/nodes/${note2.id}`), 404, 'canvas_node_not_found', '重复删除返回 404')

    // 移出事项节点：只移除画布节点，事项及其验收/数据保留；可再次放入
    const delItem = await api(owner, 'DELETE', `/projects/${pid}/canvas/nodes/${itemNode1.id}`)
    if (expectStatus(c, delItem, 200, '从画布移出事项节点')) {
      c.eq(delItem.json?.ok, true, '移出 ok=true')
      c.eq(delItem.json?.id, itemNode1.id, '移出回显节点 id')
    }
    const stillItem = await api(owner, 'GET', `/items/${itemA.id}`)
    if (expectStatus(c, stillItem, 200, '移出画布后事项仍存在')) {
      c.eq(JSON.stringify(unwrapItem(stillItem)), JSON.stringify(itemA), '移出画布不修改/不删除事项（标题/状态/负责人/验收/依赖均在）')
    }
    const canvasNow = await api(owner, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, canvasNow, 200, '移出后读取画布')) {
      const ids = (canvasNow.json?.nodes ?? []).map((n) => n.id)
      c.eq(ids.join(','), note1.id, '画布仅剩 note1（note2 已删、item 已移出）')
    }
    // 已移出的事项可再次放入；同一事项再次放入复用新节点
    const readd = await api(member, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemA.id, x: 700, y: 600 })
    let readded = null
    if (expectStatus(c, readd, 201, '移出后再次放入同一事项')) {
      readded = readd.json
      c.ok(readded?.id && readded.id !== itemNode1.id, '再次放入生成新节点 id')
      c.eq(readded?.x, 700, '再次放入可指定位置 x=700')
      c.eq(readded?.y, 600, '再次放入可指定位置 y=600')
      c.eq(readded?.itemId, itemA.id, '再次放入 itemId 仍为 A')
    }
    // 另一个事项 B 放入（归档前保留为只读数据）
    const nb = await api(owner, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemB.id })
    if (expectStatus(c, nb, 201, '放入事项 B（自动位置）')) {
      c.ok(typeof nb.json?.x === 'number' && typeof nb.json?.y === 'number', '事项 B 自动分配坐标')
      c.eq(nb.json?.item?.status, 'todo', '事项 B 摘要 status=todo')
    }
    if (!readded) return

    // 归档项目：读取仍可用，一切写入 409 project_archived
    const arch = await api(owner, 'PATCH', `/projects/${pid}`, { status: 'archived' })
    expectStatus(c, arch, 200, '负责人归档项目')
    expectError(c, await api(member, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'note', title: '归档后新增' }), 409, 'project_archived', '归档后新增资料卡')
    expectError(c, await api(member, 'POST', `/projects/${pid}/canvas/nodes`, { kind: 'item', itemId: itemB.id }), 409, 'project_archived', '归档后放入已有事项')
    expectError(c, await api(member, 'PATCH', `/projects/${pid}/canvas/layout`, { positions: [{ id: note1.id, x: 1, y: 2 }] }), 409, 'project_archived', '归档后拖动保存')
    expectError(c, await api(member, 'PATCH', `/projects/${pid}/canvas/nodes/${note1.id}`, { title: '归档后改名' }), 409, 'project_archived', '归档后编辑资料卡')
    expectError(c, await api(member, 'DELETE', `/projects/${pid}/canvas/nodes/${note1.id}`), 409, 'project_archived', '归档后删除节点')
    const archGet = await api(viewer, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, archGet, 200, '归档后 viewer 仍可读取画布')) {
      c.eq(archGet.json?.archived, true, '归档后 archived=true')
      c.eq(archGet.json?.nodes?.length, 3, '归档后节点保持 3 个（note1 + 事项A新节点 + 事项B）')
      const m = Object.fromEntries((archGet.json?.nodes ?? []).map((n) => [n.id, n]))
      c.eq(m[note1.id]?.title, '更新后的清单', '归档后资料卡内容不变')
      c.eq(m[note1.id]?.x, 10, '归档后节点坐标不变')
      c.eq(m[readded.id]?.x, 700, '归档后再次放入的事项节点位置保留')
    }
    // 归档项目拒写时已有的画布数据未被部分修改：可用 owner 读取同一视图
    const archGet2 = await api(owner, 'GET', `/projects/${pid}/canvas`)
    if (expectStatus(c, archGet2, 200, '归档后 owner 读取画布')) {
      // role 随访问者身份不同（owner vs viewer）属正常差异；比对画布数据与归档状态本身
      c.eq(JSON.stringify(archGet2.json?.nodes), JSON.stringify(archGet.json?.nodes), '归档项目写尝试未产生任何部分修改（owner 与 viewer 读到的节点快照一致）')
      c.eq(archGet2.json?.archived, true, '归档后 owner 视角 archived=true')
    }
  })

  await runCheck(G, 'CV-04', '持久化与审计留痕（MySQL 只读）：canvas_nodes 结构与约束、FK/唯一键、节点终态与审计计数、归档项目只读快照', async (c) => {
    if (!db) return c.fail('未配置测试数据库（仅 --local 模式支持）')
    if (!pid || !note1) return c.fail('前置数据未就绪（CV-01 失败）')
    const cols = q("SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'canvas_nodes' ORDER BY ORDINAL_POSITION").map((r) => r.name)
    c.eq(cols.join(','), 'id,project_id,kind,item_id,title,body,link_url,color,x,y,z_index,created_by,created_at,updated_at', 'canvas_nodes 列清单')

    const fks = q("SELECT CONSTRAINT_NAME AS name FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'canvas_nodes' ORDER BY CONSTRAINT_NAME").map((r) => r.name)
    c.eq(fks.join(','), 'fk_canvas_creator,fk_canvas_item,fk_canvas_project', 'canvas_nodes 三条外键（项目/事项/创建人）')
    const refs = q("SELECT CONSTRAINT_NAME AS name, REFERENCED_TABLE_NAME AS ref FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'canvas_nodes' AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME").map((r) => `${r.name}>${r.ref}`)
    c.eq(refs.join(','), 'fk_canvas_creator>users,fk_canvas_item>items,fk_canvas_project>projects', '外键指向 users/items/projects')

    const uniq = q("SELECT COLUMN_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'canvas_nodes' AND INDEX_NAME = 'uk_canvas_item' AND NON_UNIQUE = 0 ORDER BY SEQ_IN_INDEX").map((r) => r.name)
    c.eq(uniq.join(','), 'project_id,item_id', '唯一键 uk_canvas_item(project_id, item_id) 防止同一事项重复放入')

    const checks = q("SELECT cc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS cc JOIN information_schema.TABLE_CONSTRAINTS tc ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME WHERE cc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'canvas_nodes' AND tc.CONSTRAINT_TYPE = 'CHECK'")
    // MySQL 8 的 CHECK_CLAUSE 会带字符集 introducer（如 _utf8mb4'item'）与反引号/反斜杠转义，统一归一化后比较
    const norm = (s) => String(s ?? '').toLowerCase().replace(/\\/g, '').replace(/`/g, '').replace(/_utf8mb4(?=')/g, '')
    const refClause = norm(checks.find((r) => r.name === 'chk_canvas_ref')?.clause)
    const coordClause = norm(checks.find((r) => r.name === 'chk_canvas_coords')?.clause)
    c.ok(refClause.includes("kind = 'item'") && refClause.includes("kind = 'note'") && refClause.includes('item_id is not null') && refClause.includes('item_id is null'), 'CHECK chk_canvas_ref：item 必带 item_id / note 不带 item_id')
    c.ok(coordClause.includes('x >= 0') && coordClause.includes('y >= 0'), 'CHECK chk_canvas_coords：坐标非负')
    const kindClause = norm(checks.map((r) => r.clause).find((cl) => String(cl ?? '').toLowerCase().includes('`kind`') || String(cl ?? '').toLowerCase().includes(' kind ')))
    c.ok(kindClause.includes("'item'") && kindClause.includes("'note'") && kindClause.includes(' in ('), 'kind CHECK 仅允许 item / note')

    const rows = q('SELECT id, kind, item_id AS itemId, title, body, link_url AS linkUrl, color, x, y, created_by AS createdBy FROM canvas_nodes WHERE project_id = ? ORDER BY z_index', [pid])
    c.eq(rows.length, 3, '归档项目画布持久化 3 个节点')
    c.eq(rows.map((r) => r.kind).sort().join(','), 'item,item,note', '节点类型分布 item×2 + note×1')
    const nrow = rows.find((r) => r.id === note1.id)
    c.ok(Boolean(nrow), 'note1 仍在 canvas_nodes')
    c.eq(nrow?.title, '更新后的清单', 'note1 标题已持久化更新')
    c.eq(nrow?.body, '', 'note1 正文已清空')
    c.eq(nrow?.linkUrl, '', 'note1 链接已清空')
    c.eq(nrow?.color, 'rose', 'note1 颜色 rose 已持久化')
    c.eq(Number(nrow?.x), 10, 'note1 x 持久化为 10')
    c.eq(Number(nrow?.y), 20, 'note1 y 持久化为 20')
    c.eq(rows.filter((r) => r.itemId === itemA.id).length, 1, '事项 A 在画布中仅 1 个节点（重复放入被唯一键/409 阻止）')
    c.eq(rows.some((r) => r.id === note2?.id), false, 'note2 已从 canvas_nodes 删除')
    c.eq(rows.some((r) => r.id === itemNode1?.id), false, 'itemNode1 已从 canvas_nodes 移除')
    const itemAExists = q('SELECT COUNT(*) AS n FROM items WHERE id = ?', [itemA.id])[0]?.n ?? 0
    c.eq(Number(itemAExists), 1, '事项 A 本体仍在 items（移出画布不删除事项）')
    if (itemARawBefore) {
      const itemNow = q('SELECT title, status, owner_id, updated_at, due_date FROM items WHERE id = ?', [itemA.id])[0] ?? null
      c.eq(JSON.stringify(itemNow), JSON.stringify(itemARawBefore), '事项 A 数据库行与画布操作前完全一致（含 updated_at）')
    }

    // 审计：canvas_node 目标的 create 数 = 曾创建的节点数；update 数 = 实际发生变更的次数
    const auditCount = (action) => Number(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'canvas_node' AND action = ?", [pid, action])[0]?.n ?? -1)
    c.eq(auditCount('create'), 5, 'canvas_node 审计 create=5（note1、note2、事项A首次放入、事项A移出后再次放入、事项B放入）')
    c.eq(auditCount('update'), 8, 'canvas_node 审计 update=8（布局生效变更 2+1+1，编辑资料卡 2，删除/移出 2）')
    const creates = q("SELECT target_id AS id, target_label AS label, detail FROM audit_log WHERE project_id = ? AND target_type = 'canvas_node' AND action = 'create'", [pid])
    c.eq(creates.filter((r) => r.id === note1.id).length, 1, 'note1 有且仅有 1 条 create 审计')
    c.ok(creates.some((r) => r.id === note2?.id && String(r.label ?? '').includes('默认样式卡片')), 'note2 create 审计带资料卡标题')
    c.ok(creates.some((r) => String(r.label ?? '').includes(itemA.code) && String(r.detail ?? '').includes('不改变事项业务属性')), '事项节点 create 审计标注「仅展示位置，不改变事项业务属性」')
    const delAudits = q("SELECT target_id AS id, action, detail FROM audit_log WHERE project_id = ? AND target_type = 'canvas_node' AND target_id IN (?, ?)", [pid, note2?.id, itemNode1?.id])
    c.eq(delAudits.filter((r) => r.action === 'update' && String(r.detail ?? '').includes('删除画布资料卡')).length, 1, '删除资料卡写一条 update 审计（说明为删除画布资料卡）')
    c.eq(delAudits.filter((r) => r.action === 'update' && String(r.detail ?? '').includes('移出工作事项节点')).length, 1, '移出事项节点写一条 update 审计（说明仅移出展示）')
    const dupCreate = q("SELECT target_id AS id, COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'canvas_node' AND action = 'create' GROUP BY target_id HAVING n > 1", [pid])
    c.eq(dupCreate.length, 0, '同一节点 id 不会重复记录 create 审计（幂等保存不刷审计）')
    // 归档动作有独立审计；归档后的写入尝试不应产生任何画布审计
    const archAudit = Number(q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'project' AND action = 'archive'", [pid])[0]?.n ?? 0)
    c.eq(archAudit, 1, '项目归档写入 1 条 archive 审计')
    c.note(`canvas_nodes 终态 ${rows.length} 行；审计 create=${auditCount('create')} / update=${auditCount('update')}；外键 ${fks.join('/')}；唯一键 uk_canvas_item(project_id,item_id)`)
  })
}
