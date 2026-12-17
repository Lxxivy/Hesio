import { api, ctx, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = '操作审计筛选与导出（第 10 轮）'
const ALL_ACTIONS = [
  'create', 'update', 'delete', 'accept', 'reject', 'approve',
  'block', 'cancel', 'reopen', 'archive', 'login', 'logout',
]
const HEADER = ['记录ID', '时间（UTC）', '操作人', '操作类型', '动作代码', '对象类型', '对象ID', '对象', '项目ID', '来源IP', '详情']

function parseCsv(raw) {
  let text = String(raw ?? '')
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell); cell = ''
    } else if (ch === '\r') {
      // ignore; the line ending is consumed by \n
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

function asUtcBoundary(ms, offsetMinutes) {
  return new Date(ms + offsetMinutes * 60_000).toISOString().replace('Z',
    `${offsetMinutes >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(offsetMinutes) % 60).padStart(2, '0')}`)
}

export async function runAuditChecks() {
  const suffix = String(Date.now()).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const key = `AU${rnd}`
  const fx = { ready: false, pid: '', ownerName: { value: '' }, item: null, doneItem: null, bulk: null, deletedResourceId: '' }
  let initPromise = null
  const owner = makeSession('auditOwner')
  const viewer = makeSession('auditViewer')
  const anon = makeSession('auditAnon')

  async function setupWorld() {
    if (fx.ready) return fx
    // The owner name intentionally combines a formula trigger with a comma and a quote so the
    // export assertions exercise both spreadsheet-formula neutralisation and RFC 4180 quoting.
    const displayName = `=SUM(1,1),"审计-${suffix}"`
    fx.ownerName.value = displayName
    const reg = await api(owner, 'POST', '/auth/register', {
      username: `e2e_aud_${suffix}`, name: displayName, password: 'AuditFilter@12345', email: `aud_${suffix}@e2e.local`,
    })
    if (reg.status !== 201) throw new Error(`注册审计 owner 失败 HTTP ${reg.status} ${reg.text.slice(0, 200)}`)
    const ownerUser = reg.json?.user ?? reg.json
    owner.user = ownerUser
    const regViewer = await api(viewer, 'POST', '/auth/register', {
      username: `e2e_auv_${suffix}`, name: `审计只读-${suffix}`, password: 'AuditFilter@12345', email: `au_v_${suffix}@e2e.local`,
    })
    if (regViewer.status !== 201) throw new Error(`注册审计 viewer 失败 HTTP ${regViewer.status}`)
    const viewerUser = regViewer.json?.user ?? regViewer.json

    const project = await api(owner, 'POST', '/projects', { name: `审计筛选导出回归-${suffix}`, goal: '验证筛选词表、时区边界与全量 CSV', key })
    if (project.status !== 201) throw new Error(`创建审计项目失败 HTTP ${project.status} ${project.text.slice(0, 300)}`)
    fx.pid = project.json.id
    if ((await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: viewerUser.id, role: 'viewer' })).status !== 201) {
      throw new Error('添加审计只读成员失败')
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    const stageId = stages.json?.items?.[0]?.id
    if (!stageId) throw new Error('审计回归项目缺少阶段')
    const newItem = async (title) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId, type: 'task', title: `${title} ${suffix}`, description: '审计筛选夹具',
        ownerId: ownerUser.id, reviewerId: ownerUser.id, dueDate: '2027-06-30',
        acceptance: [{ text: '审计回归验收项', done: false }],
      })
      if (res.status !== 201) throw new Error(`创建审计事项失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json
    }
    const cancelled = await newItem('待取消以产生 cancel 审计')
    fx.item = cancelled
    const cancelRes = await api(owner, 'POST', `/items/${cancelled.id}/cancel`, { reason: '用于验证 cancel 审计筛选' })
    if (cancelRes.status !== 200) throw new Error(`取消审计夹具失败 HTTP ${cancelRes.status}`)
    const done = await newItem('完成后重开以产生 reopen 审计')
    fx.doneItem = done
    for (const status of ['doing', 'review', 'done']) {
      const moved = await api(owner, 'PATCH', `/items/${done.id}`, { status })
      if (moved.status !== 200) throw new Error(`推进审计夹具到 ${status} 失败 HTTP ${moved.status} ${moved.text.slice(0, 200)}`)
    }
    const reopened = await api(owner, 'POST', `/items/${done.id}/reopen`, { reason: '用于验证 reopen 审计筛选' })
    if (reopened.status !== 200 || reopened.json?.status !== 'todo') throw new Error(`重开审计夹具失败 HTTP ${reopened.status}`)
    const bulk = await newItem('用于生成跨页 update 审计的活跃事项')
    fx.bulk = bulk

    const resource = await api(owner, 'POST', `/projects/${fx.pid}/resources`, { kind: 'doc', title: `待删除资料 ${suffix}` })
    if (resource.status !== 201) throw new Error(`创建删除审计夹具失败 HTTP ${resource.status}`)
    const removed = await api(owner, 'DELETE', `/resources/${resource.json.id}`)
    if (removed.status !== 200) throw new Error(`删除审计夹具失败 HTTP ${removed.status}`)
    fx.deletedResourceId = resource.json.id

    // More than one maximum-size list page (pageSize max 100), so a full export must exceed
    // a single page and is not just a relabelled `/audit` response.
    for (let i = 1; i <= 101; i++) {
      const touched = await api(owner, 'PATCH', `/items/${bulk.id}`, { description: `审计导出分页样本 ${i} / ${suffix}` })
      if (touched.status !== 200) throw new Error(`生成第 ${i} 条 update 审计失败 HTTP ${touched.status}`)
    }
    fx.ready = true
    return fx
  }
  function ensureWorld() {
    if (fx.ready) return Promise.resolve(fx)
    if (!initPromise) initPromise = setupWorld()
    return initPromise
  }

  async function downloadCsv(session, pathname) {
    const headers = { accept: 'text/csv, application/json' }
    if (session?.cookie) headers.cookie = session.cookie
    const res = await fetch(`${ctx.apiBase}${pathname}`, { headers, redirect: 'manual' })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* CSV/error non-JSON */ }
    return { status: res.status, headers: res.headers, text, json }
  }

  await runCheck(G, 'AU-01', '十二类审计动作筛选统一：/audit 与遗留项目级接口接受 delete/cancel/reopen，并真实过滤已产生的记录', async (c) => {
    const world = await ensureWorld()
    const produced = ['create', 'update', 'delete', 'cancel', 'reopen']
    for (const action of ALL_ACTIONS) {
      const res = await api(owner, 'GET', `/audit?project=${world.pid}&action=${action}&pageSize=100`)
      if (!expectStatus(c, res, 200, `/audit action=${action}`)) continue
      c.eq(res.json?.page, 1, `${action} page`)
      c.ok((res.json?.items ?? []).every((row) => row.action === action), `${action} 返回项 action 全部匹配`)
      // Only a subset of actions is produced by this fixture. The remaining actions must
      // still be accepted as filters (200, empty result) and must not leak other actions.
      if (produced.includes(action)) {
        c.ok(Array.isArray(res.json?.items) && res.json.items.length > 0, `${action} 有真实回归记录`)
      }
      if (produced.includes(action) && res.json?.total <= 100) c.eq((res.json?.items ?? []).length, res.json?.total, `${action} 全部结果在本页`)
      const legacy = await api(owner, 'GET', `/projects/${world.pid}/audit-logs?action=${action}&pageSize=100`)
      if (!expectStatus(c, legacy, 200, `项目级 audit-logs action=${action}`)) continue
      c.ok((legacy.json?.items ?? []).every((row) => row.action === action), `项目级 ${action} 返回项 action 全部匹配`)
      if (produced.includes(action)) c.ok((legacy.json?.items?.length ?? 0) > 0, `项目级 ${action} 命中真实记录`)
    }
    const invalid = await api(owner, 'GET', `/audit?project=${world.pid}&action=explode`)
    if (expectError(c, invalid, 400, 'validation_error', '非法 action 仍 400')) {
      const actionIssue = (invalid.json?.error?.details ?? []).find((d) => d?.path === 'action')
      const hint = String(actionIssue?.message ?? '')
      c.ok(hint.includes('"cancel"') && hint.includes('"delete"') && hint.includes('"reopen"'),
        'action 校验详情包含新增动作词表（details[path=action].message）')
    }
    c.note(`12 个规范动作在两个列表接口均返回 200 且只含匹配 action；实际生成了 create/update×104/delete/cancel/reopen ${produced.join('/')} 记录；非法 action 仍 400`)
  })

  await runCheck(G, 'AU-02', '审计时间筛选严格且按真实时刻比较：拒绝不存在的日期、接受带时区偏移的同一时刻并保持精确毫秒边界', async (c) => {
    const world = await ensureWorld()
    const deleted = await api(owner, 'GET', `/audit?project=${world.pid}&action=delete&pageSize=100`)
    if (!expectStatus(c, deleted, 200, '读取 delete 审计时钟')) return
    const row = deleted.json.items.find((x) => x.targetId === world.deletedResourceId && x.action === 'delete')
    c.ok(Boolean(row), '定位真实 delete 审计行')
    if (!row) return
    const encoded = (value) => encodeURIComponent(value)
    const base = `/audit?project=${world.pid}&action=delete`
    const exact = await api(owner, 'GET', `${base}&from=${encoded(row.createdAt)}&to=${encoded(row.createdAt)}`)
    c.eq(exact.status, 200, '精确毫秒边界 200')
    c.ok((exact.json?.items ?? []).some((x) => x.id === row.id), '精确 createdAt 边界包含该条')
    const east = asUtcBoundary(Date.parse(row.createdAt), 8 * 60)
    const withOffset = await api(owner, 'GET', `${base}&from=${encoded(east)}&to=${encoded(row.createdAt)}`)
    c.eq(withOffset.status, 200, '+08:00 边界 200')
    c.ok((withOffset.json?.items ?? []).some((x) => x.id === row.id), '同一时刻表示为 +08:00 仍命中（UTC 归一）')
    const after = new Date(Date.parse(row.createdAt) + 1).toISOString()
    const afterRes = await api(owner, 'GET', `${base}&from=${encoded(after)}`)
    c.eq(afterRes.status, 200, 'createdAt+1ms 下界 200')
    c.eq((afterRes.json?.items ?? []).some((x) => x.id === row.id), false, '晚 1ms 的下界排除该条')
    const before = new Date(Date.parse(row.createdAt) - 1).toISOString()
    const beforeRes = await api(owner, 'GET', `${base}&to=${encoded(before)}`)
    c.eq(beforeRes.status, 200, 'createdAt-1ms 上界 200')
    c.eq((beforeRes.json?.items ?? []).some((x) => x.id === row.id), false, '早 1ms 的上界排除该条')
    const utcDay = row.createdAt.slice(0, 10)
    const dayRes = await api(owner, 'GET', `${base}&from=${utcDay}&to=${utcDay}`)
    c.eq(dayRes.status, 200, '合法 date-only 边界 200')
    c.ok((dayRes.json?.items ?? []).length >= 1 && (dayRes.json.items ?? []).every((x) => x.action === 'delete'), 'date-only 过滤命中操作审计')
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', 'not-a-date']) {
      const res = await api(owner, 'GET', `${base}&from=${encoded(bad)}`)
      expectError(c, res, 400, 'validation_error', `非法 from=${bad} → 400`)
    }
    expectError(c, await api(owner, 'GET', `${base}&to=2025-02-29`), 400, 'validation_error', '非闰年 2025-02-29 → 400')
    c.note(`真实行 createdAt=${row.createdAt}；+08:00 同一时刻命中；±1ms 边界正确排除；2026-02-30/2026-13-01/2026-00-10/not-a-date/2025-02-29 均 400`)
  })

  await runCheck(G, 'AU-03', '全量筛选导出 GET /api/audit/export：CSV 元数据、UTF-8、跨页完整、组合过滤、公式注入防护与 RFC 4180 转义', async (c) => {
    const world = await ensureWorld()
    const listed = await api(owner, 'GET', `/audit?project=${world.pid}&action=update&pageSize=100`)
    c.ok((listed.json?.total ?? 0) > 100, 'update 列表 total > 100（超过单页上限）')
    c.eq(listed.json?.items?.length, 100, '列表单页最多返回 100 条')
    const res = await downloadCsv(owner, `/audit/export?project=${world.pid}&action=update`)
    c.eq(res.status, 200, 'owner 导出 update CSV 200')
    c.match(res.headers.get('content-type') ?? '', /^text\/csv/i, 'Content-Type text/csv')
    c.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="hesio-audit\.csv"$/i, 'Content-Disposition attachment')
    c.eq(res.headers.get('x-content-type-options'), 'nosniff', 'X-Content-Type-Options nosniff')
    const rows = parseCsv(res.text)
    c.eq(JSON.stringify(rows[0]), JSON.stringify(HEADER), 'CSV 表头字段与顺序')
    c.eq(rows.length - 1, listed.json?.total, 'CSV 行数等于筛选总数（跨页全量、非仅当前页）')
    c.ok(rows.slice(1).every((r) => r.length === HEADER.length), 'CSV 每行列数一致（引号/逗号未拆列）')
    c.ok(rows.slice(1).every((r) => r[4] === 'update' && r[3] === '更新'), 'CSV 均 action=update 且中文标签=更新')
    c.ok(rows.slice(1).every((r) => r[0] && r[1] && r[2] === `'${world.ownerName.value}`), 'CSV 每行含 ID/UTC 时间/经公式中和的合法操作人')
    const listedIds = new Set(listed.json.items.map((r) => r.id))
    c.ok(rows.slice(1).some((r) => listedIds.has(r[0])), 'CSV 包含列表第一页的审计 ID')

    const combo = `/audit/export?project=${world.pid}&action=update&actor=${encodeURIComponent(owner.user.id)}&from=${encodeURIComponent(new Date(Date.now() - 120000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 120000).toISOString())}`
    const comp = await downloadCsv(owner, combo)
    const listComp = await api(owner, 'GET', combo.replace('/audit/export', '/audit').replace('/audit?', '/audit?'))
    c.eq(comp.status, 200, '组合过滤导出 200')
    const compRows = parseCsv(comp.text)
    c.eq(compRows.length - 1, listComp.json?.total, '组合过滤导出 total 与列表一致')
    c.ok(compRows.slice(1).every((r) => r[4] === 'update' && r[2] === `'${world.ownerName.value}`), '组合过滤 CSV 仍全部符合 action/actor')

    const all = await downloadCsv(owner, '/audit/export')
    c.eq(all.status, 200, '不传 project 导出本人 owner 项目 200')
    const allRows = parseCsv(all.text)
    c.ok(allRows.slice(1).every((r) => r[8] === world.pid), '未指定 project 时默认只导出本人可审计项目')
    c.note(`update 列表 total=${listed.json?.total} 单页 items=100；CSV=${rows.length} 行（1 表头+${rows.length - 1} 数据），全列一致、中文标签与 BOM 正常；组合筛选与 /audit total 一致；带 = + 引号 + 逗号的 owner 姓名导出为 "'=SUM(1,1),\"\"审计…\"\"" 且解析回单格`)
  })

  await runCheck(G, 'AU-04', '审计导出权限与错误形状：匿名 401、项目 viewer 403、非法 action 400 validation_error，均不泄露 CSV', async (c) => {
    const world = await ensureWorld()
    const anonRes = await downloadCsv(anon, `/audit/export?project=${world.pid}`)
    c.eq(anonRes.status, 401, '匿名导出 401')
    c.eq(anonRes.json?.error?.code, 'unauthorized', '匿名错误码 unauthorized')
    const viewerRes = await downloadCsv(viewer, `/audit/export?project=${world.pid}`)
    c.eq(viewerRes.status, 403, 'viewer 导出 403')
    c.eq(viewerRes.json?.error?.code, 'forbidden', 'viewer 错误码 forbidden')
    c.eq(viewerRes.headers.get('content-disposition'), null, '403 不返回附件头')
    c.eq(viewerRes.text.includes('记录ID'), false, '403 不返回 CSV 表头')
    const invalid = await downloadCsv(owner, `/audit/export?project=${world.pid}&action=explode`)
    c.eq(invalid.status, 400, '导出非法 action 400')
    c.eq(invalid.json?.error?.code, 'validation_error', '导出非法 action 错误码')
    const viewerList = await api(viewer, 'GET', `/audit?project=${world.pid}`)
    expectError(c, viewerList, 403, 'forbidden', 'viewer 列表仍 403')
    const badDate = await downloadCsv(owner, `/audit/export?project=${world.pid}&from=2026-02-30`)
    c.eq(badDate.status, 400, '导出非法日期 400')
    c.eq(badDate.json?.error?.code, 'validation_error', '导出非法日期错误码')
    c.note('匿名导出 401、viewer 导出 403 且无附件头/无表头；export 非法 action 与 2026-02-30 均 400 validation_error；viewer 列表 403')
  })
}
