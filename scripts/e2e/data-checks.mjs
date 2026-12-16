// FR-12 项目数据可携带契约检查（DT-01～DT-04）：真实 HTTP + MySQL 只读断言。
// 覆盖：导出（成员权限 / JSON 结构 / CSV 注入防护与转义 / 敏感字段脱敏）、
// 完整备份（仅 owner / 校验和 / 范围）、恢复校验（格式 / 版本 / 篡改 / 空体，失败不落库）、
// 同库往返恢复（ID/编号/负责人/引用重新映射、成员映射、画布小数坐标、审计，原项目不变、重复恢复生成独立副本）。
import { api, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const csvHeader = ['编号', '标题', '类型', '状态', '阶段', '负责人', '验收完成/总数', '依赖', '截止日期', '是否阻塞', '阻塞原因', '创建时间', '更新时间', '上级事项']
const userPublicKeys = ['avatar_color', 'id', 'name', 'short_name', 'title', 'type', 'username']

/** RFC 4180 解析（支持 BOM / 引号 / 转义双引号 / 字段内换行 / CRLF）。 */
function parseCsv(input) {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1 } else quoted = false
      } else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\r') { if (text[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = '' }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

/** 原样发送文本（恢复接口必须收到备份文件的原始字节：避免 JS 数字规范化改变校验和）。 */
async function postRaw(session, pathname, text, contentType = 'application/json') {
  const headers = { accept: 'application/json', 'content-type': contentType }
  if (session.cookie) headers.cookie = session.cookie
  const response = await fetch(`${ctx.apiBase}${pathname}`, {
    method: 'POST', headers, body: text, redirect: 'manual', signal: AbortSignal.timeout(25_000),
  })
  const raw = await response.text()
  let json = null
  try { json = raw ? JSON.parse(raw) : null } catch { json = null }
  return { status: response.status, method: 'POST', path: pathname, headers: response.headers, text: raw, json }
}

export async function runDataChecks() {
  const G = 'FR-12 数据可携带'
  const suffix = Date.now().toString(36).slice(-6).toUpperCase()
  const db = ctx.opts.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db }).map((row) => ({ ...row }))

  const owner = makeSession('dt-owner')
  const member = makeSession('dt-member')
  const viewer = makeSession('dt-viewer')
  const outsider = makeSession('dt-outsider')
  const restorer = makeSession('dt-restorer')
  const anon = makeSession('dt-anon')

  const fx = {
    ready: false, ownerId: '', memberId: '', viewerId: '', outsiderId: '', restorerId: '', restorerUsername: '',
    pid: '', key: '', stageId: '', projectName: `数据 E2E ${suffix}`,
    itemA: null, itemB: null, itemC: null, note: null, discId: '', agentId: '', delegationId: '',
    backup: null, backupText: '',
  }
  let restoreInfo = null
  let restored = null

  await runCheck(G, 'DT-01', '导出：成员可导出 JSON/CSV、非成员/匿名拒绝；owner 导出含审计、member/viewer 不含；CSV 转义与公式注入防护；用户快照脱敏', async (c) => {
    // ---------- 夹具：独立用户 + 独立项目，不触碰种子数据 ----------
    const regOwner = await api(owner, 'POST', '/auth/register', { username: `e2e_dt_${suffix}`, name: '数据负责人甲', password: 'e2ePass123' })
    if (!expectStatus(c, regOwner, 201, '注册数据负责人')) return
    fx.ownerId = regOwner.json?.user?.id
    const regMember = await api(member, 'POST', '/auth/register', { username: `e2e_dtm_${suffix}`, name: '数据成员乙', password: 'e2ePass123' })
    if (!expectStatus(c, regMember, 201, '注册数据成员')) return
    fx.memberId = regMember.json?.user?.id
    const regViewer = await api(viewer, 'POST', '/auth/register', { username: `e2e_dtv_${suffix}`, name: '数据访客丙', password: 'e2ePass123' })
    if (!expectStatus(c, regViewer, 201, '注册数据访客')) return
    fx.viewerId = regViewer.json?.user?.id
    const regOut = await api(outsider, 'POST', '/auth/register', { username: `e2e_dto_${suffix}`, name: '数据外部人员', password: 'e2ePass123' })
    if (!expectStatus(c, regOut, 201, '注册数据外部人员')) return
    fx.outsiderId = regOut.json?.user?.id
    fx.restorerUsername = `e2e_dtr_${suffix}`
    const regRestorer = await api(restorer, 'POST', '/auth/register', { username: fx.restorerUsername, name: '数据恢复员丁', password: 'e2ePass123' })
    if (!expectStatus(c, regRestorer, 201, '注册数据恢复员')) return
    fx.restorerId = regRestorer.json?.user?.id

    const created = await api(owner, 'POST', '/projects', { name: fx.projectName, goal: '验证 FR-12 导出/备份/恢复', key: `DT${suffix}` })
    if (!expectStatus(c, created, 201, 'POST /projects（数据项目）')) return
    fx.pid = created.json?.id
    fx.key = created.json?.key
    if (!c.ok(typeof fx.pid === 'string' && fx.pid.length > 0 && typeof fx.key === 'string' && fx.key.length > 0, '项目 id/key 就绪')) return
    if (expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.memberId, role: 'member' }), [200, 201], '添加成员乙')) { /* ok */ }
    if (expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.viewerId, role: 'viewer' }), [200, 201], '添加访客丙')) { /* ok */ }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stageId = stages.json?.items?.[0]?.id
    if (!c.ok(typeof fx.stageId === 'string' && fx.stageId.length > 0, '项目存在可用阶段 stageId')) return

    const mk = (title, extra = {}) => api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title, type: 'task', status: 'todo', acceptance: [{ text: '验收条件', done: false }], ...extra,
    })
    const ra = await mk(`数据事项A-${suffix}`, {
      status: 'doing', ownerId: fx.memberId, reviewerId: fx.ownerId,
      description: '含逗号, 与 "引号" 的描述', dueDate: '2026-12-30', tags: ['数据', '便携'],
      acceptance: [{ text: '验收一', done: true }, { text: '验收二', done: false }],
    })
    if (!expectStatus(c, ra, [200, 201], '创建事项 A')) return
    fx.itemA = ra.json
    const rb = await mk(`数据事项B, "引号"-${suffix}`, { type: 'milestone', ownerId: fx.ownerId })
    if (!expectStatus(c, rb, [200, 201], '创建事项 B（含逗号/引号标题）')) return
    fx.itemB = rb.json
    const rc = await mk(`=公式标题-${suffix}`, { status: 'draft', ownerId: fx.memberId })
    if (!expectStatus(c, rc, [200, 201], '创建事项 C（= 开头标题）')) return
    fx.itemC = rc.json

    expectStatus(c, await api(owner, 'POST', `/items/${fx.itemB.id}/dependencies`, { dependsOn: fx.itemA.id }), 201, 'B 依赖 A')
    const note = await api(member, 'POST', `/projects/${fx.pid}/canvas/nodes`, {
      kind: 'note', title: '数据资料卡', body: '备份应保留我', linkUrl: 'https://example.com/data', color: 'amber', x: 120.5, y: 80.25,
    })
    if (expectStatus(c, note, 201, '创建小数坐标资料卡')) fx.note = note.json
    const disc = await api(owner, 'POST', '/discussions', { projectId: fx.pid, title: `数据讨论-${suffix}`, topic: '数据便携' })
    if (expectStatus(c, disc, 201, '创建讨论')) fx.discId = disc.json?.id ?? disc.json?.discussion?.id ?? ''
    if (c.ok(typeof fx.discId === 'string' && fx.discId.length > 0, '讨论 id 就绪')) {
      expectStatus(c, await api(owner, 'POST', `/discussions/${fx.discId}/messages`, { body: '第一条讨论消息' }), 201, '讨论消息 1')
      expectStatus(c, await api(owner, 'POST', `/discussions/${fx.discId}/messages`, { body: '第二条讨论消息' }), 201, '讨论消息 2')
    }
    const agent = await api(owner, 'POST', `/projects/${fx.pid}/agents`, {
      name: `数据助手-${suffix}`, roleTitle: '数据整理员', responsibilities: '整理验收材料', capabilities: ['资料归档'], tools: ['summarize_discussion'], accessScope: 'project',
    })
    if (expectStatus(c, agent, 201, '新增项目 AI 成员')) fx.agentId = agent.json?.id ?? ''
    if (c.ok(typeof fx.agentId === 'string' && fx.agentId.length > 0, 'AI 成员 id 就绪')) {
      const dlg = await api(owner, 'POST', `/items/${fx.itemA.id}/delegate`, { agentId: fx.agentId, note: '请整理验收材料' })
      if (expectStatus(c, dlg, [200, 201], '事项 A 委派给 AI 成员')) fx.delegationId = dlg.json?.id ?? ''
    }

    // ---------- 导出权限矩阵 ----------
    expectError(c, await api(anon, 'GET', `/projects/${fx.pid}/export`), 401, 'unauthorized', '匿名导出 JSON')
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/export?format=csv`), 403, 'forbidden', '非成员导出 CSV')
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', '非成员下载备份')

    const vExp = await api(viewer, 'GET', `/projects/${fx.pid}/export?format=json`)
    const vOk = expectStatus(c, vExp, 200, 'viewer 导出 JSON')
    let mExp = null
    if (vOk) {
      expectKeys(c, vExp.json, ['format', 'exportedAt', 'exportedBy', 'scope', 'project', 'summary', 'data'], 'export 顶层字段')
      c.eq(vExp.json?.format, 'hesio.export.v1', 'viewer 导出 format=hesio.export.v1')
      c.eq(vExp.json?.scope, 'read', 'viewer 导出 scope=read')
      c.eq(vExp.json?.exportedBy?.id, fx.viewerId, 'viewer 导出 exportedBy=访客丙')
      c.eq(vExp.json?.exportedBy?.name, '数据访客丙', 'exportedBy.name')
      c.eq(vExp.json?.data?.auditLog, undefined, '非 owner 导出不含 auditLog')
      const exp = vExp.json?.summary ?? {}
      c.eq(exp.items, 3, '导出 summary.items=3')
      c.eq(exp.stages, stages.json?.items?.length, '导出 summary.stages=项目阶段数')
      c.eq(exp.members, 4, '导出 summary.members=4（owner+member+viewer+AI 成员）')
      c.eq(exp.projectAgents, 1, '导出 summary.projectAgents=1')
      c.eq(exp.agentDelegations, 1, '导出 summary.agentDelegations=1')
      c.eq(exp.acceptance, 4, '导出 summary.acceptance=4')
      c.eq(exp.dependencies, 1, '导出 summary.dependencies=1')
      c.eq(exp.discussions, 1, '导出 summary.discussions=1')
      c.eq(exp.messages, 2, '导出 summary.messages=2')
      c.eq(exp.canvasNodes, 1, '导出 summary.canvasNodes=1')
      c.eq(exp.auditLog, undefined, 'viewer summary 不含 auditLog 计数')
      c.match(String(vExp.headers.get('content-disposition') ?? ''), new RegExp(`attachment; filename="hesio-export-${fx.key}\\.json"`), '导出 JSON 附件文件名')
      c.ok(String(vExp.headers.get('content-type') ?? '').startsWith('application/json'), '导出 JSON Content-Type=application/json')
      const users = vExp.json?.data?.users ?? []
      c.ok(Array.isArray(users) && users.length >= 4, `导出 users 快照含被引用用户（${users.length} 人）`)
      c.ok(users.every((u) => isObj(u) && Object.keys(u).every((k) => userPublicKeys.includes(k))), 'users 快照仅公开字段（无 password/email/session）')
      c.includes(users.map((u) => u.id), fx.agentId, 'users 快照包含 AI 成员公开信息')
      c.eq(vExp.json?.data?.items?.find((it) => it.id === fx.itemC?.id)?.title, `=公式标题-${suffix}`, 'JSON 导出保留原始标题（不加防注入前缀）')
    }
    mExp = await api(member, 'GET', `/projects/${fx.pid}/export`)
    if (expectStatus(c, mExp, 200, 'member 导出 JSON（无 format 默认 json）')) {
      c.eq(mExp.json?.format, 'hesio.export.v1', 'member 默认 format=json')
      c.eq(mExp.json?.scope, 'read', 'member 导出 scope=read（不含审计）')
      c.eq(mExp.json?.data?.auditLog, undefined, 'member 导出不含 auditLog')
      c.eq(mExp.json?.exportedBy?.id, fx.memberId, 'member 导出 exportedBy=成员乙')
    }
    const oExp = await api(owner, 'GET', `/projects/${fx.pid}/export?format=` )
    let ownerExp = null
    if (expectStatus(c, oExp, 200, 'owner 空白 format 默认导出 JSON')) {
      ownerExp = oExp.json
      fx.ownerExport = ownerExp
      c.eq(ownerExp?.scope, 'owner', 'owner 导出 scope=owner')
      c.eq(ownerExp?.exportedBy?.id, fx.ownerId, 'owner 导出 exportedBy=负责人甲')
      c.ok(Array.isArray(ownerExp?.data?.auditLog) && ownerExp.data.auditLog.length >= 4, `owner 导出含审计日志（${ownerExp?.data?.auditLog?.length ?? 0} 条）`)
      c.eq(ownerExp?.project?.id, fx.pid, '导出 project.id')
      c.eq(ownerExp?.project?.projectKey, fx.key, '导出 project.projectKey')
      c.eq(ownerExp?.summary?.auditLog, ownerExp?.data?.auditLog?.length, 'owner summary.auditLog 与明细条数一致')
    }
    expectError(c, await api(owner, 'GET', `/projects/${fx.pid}/export?format=xml`), 400, 'validation_error', '不支持的导出格式 xml')
    expectError(c, await api(owner, 'GET', `/projects/${fx.pid}/export?format=pdf`), 400, 'validation_error', '不支持的导出格式 pdf')

    // ---------- CSV：BOM / 表头 / 行数 / 转义与公式注入 ----------
    const csvRes = await api(owner, 'GET', `/projects/${fx.pid}/export?format=Csv`)
    if (expectStatus(c, csvRes, 200, 'owner 导出 CSV（format 大小写不敏感）')) {
      c.ok(String(csvRes.headers.get('content-type') ?? '').startsWith('text/csv'), 'CSV Content-Type=text/csv')
      c.match(String(csvRes.headers.get('content-disposition') ?? ''), new RegExp(`attachment; filename="hesio-items-${fx.key}\\.csv"`), 'CSV 附件文件名')
      // fetch 的 res.text() 会按规范剥掉 UTF-8 BOM，这里用原始字节确认 BOM 确实写入
      const rawCsv = await fetch(`${ctx.apiBase}/projects/${fx.pid}/export?format=csv`, { headers: { cookie: owner.cookie ?? '' } })
      const rawBytes = new Uint8Array(await rawCsv.arrayBuffer())
      c.ok(rawCsv.status === 200 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf, 'CSV 原始响应以 UTF-8 BOM（EF BB BF）开头')
      const rows = parseCsv(csvRes.text)
      c.eq(rows.length, 4, 'CSV 共 4 行（表头 + 3 条事项）')
        c.eq((rows[0] ?? []).join('|'), csvHeader.join('|'), 'CSV 表头 14 列（含 FR-03 上级事项）')
        c.ok(rows.every((r) => r.length === 14), 'CSV 每行列数均为 14')
      const byCode = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]))
      const rowA = byCode[fx.itemA?.code]
      const rowB = byCode[fx.itemB?.code]
      const rowC = byCode[fx.itemC?.code]
      if (c.ok(Boolean(rowA) && Boolean(rowB) && Boolean(rowC), `CSV 行按事项编号定位（${rows.slice(1).map((r) => r[0]).join(',')}）`)) {
        c.eq(rowA[1], `数据事项A-${suffix}`, 'CSV 行 A 标题')
        c.eq(rowA[2], 'task', 'CSV 行 A 类型')
        c.eq(rowA[3], 'doing', 'CSV 行 A 状态')
        c.eq(rowA[5], `数据助手-${suffix}`, 'CSV 行 A 负责人为委派后的 AI 成员')
        c.eq(rowA[6], '1/2', 'CSV 行 A 验收完成/总数=1/2')
        c.eq(rowA[8], '2026-12-30', 'CSV 行 A 截止日期')
        c.eq(rowA[9], '否', 'CSV 行 A 是否阻塞=否')
        c.eq(rowB[1], `数据事项B, "引号"-${suffix}`, 'CSV 行 B 标题含逗号/引号已转义并可还原')
        c.eq(rowB[2], 'milestone', 'CSV 行 B 类型=milestone')
        c.eq(rowB[3], 'todo', 'CSV 行 B 状态=todo')
        c.eq(rowB[5], '数据负责人甲', 'CSV 行 B 负责人')
        c.eq(rowB[6], '0/1', 'CSV 行 B 验收=0/1')
        c.eq(rowB[7], fx.itemA?.code, 'CSV 行 B 依赖列=A 的编号')
        c.eq(rowC[1], `'=公式标题-${suffix}`, 'CSV 行 C 以 = 开头被加单引号前缀（防公式注入）')
        c.eq(rowC[3], 'draft', 'CSV 行 C 状态=draft')
        c.eq(rowC[5], '数据成员乙', 'CSV 行 C 负责人=成员乙')
        c.ok(csvRes.text.includes(`"数据事项B, ""引号""-${suffix}"`), 'CSV 原始文本按 RFC4180 双写引号并加引号包裹')
        c.ok(csvRes.text.includes('\r\n'), 'CSV 使用 CRLF 换行')
      }
    }
    const vCsv = await api(viewer, 'GET', `/projects/${fx.pid}/export?format=csv`)
    if (expectStatus(c, vCsv, 200, 'viewer 可导出 CSV')) c.eq(parseCsv(vCsv.text).length, 4, 'viewer CSV 同样 3 条事项')

    fx.ready = Boolean(fx.pid && fx.itemA?.id && fx.itemB?.id && fx.itemC?.id && fx.agentId)
        c.note(`项目 ${fx.key}（${fx.pid}）：用户 owner/member/viewer/outsider/restorer 各 1；事项 3（A doing+2 验收+委派 AI、B milestone 依赖 A 含逗号引号标题、C draft 以=开头）、资料卡 1（小数坐标 120.5/80.25）、讨论 1+消息 2、AI 成员 1、委派 1；导出权限 owner(含审计)/member/viewer(不含审计)；CSV 4 行×14 列解析通过，公式注入加 ' 前缀，引号转义正确`)
  })

  await runCheck(G, 'DT-02', '备份：仅 owner 可下载；hesio.backup.v1 + version 1 + sha256 校验和；附件头；范围含审计与全部协作数据且不含凭证；连续备份校验和稳定', async (c) => {
    if (!fx.ready) {
      c.fail('前置夹具未就绪，跳过备份检查')
      return
    }
    expectError(c, await api(anon, 'GET', `/projects/${fx.pid}/backup`), 401, 'unauthorized', '匿名下载备份')
    expectError(c, await api(outsider, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', '非成员下载备份')
    expectError(c, await api(member, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', 'member 下载备份（仅 owner）')
    expectError(c, await api(viewer, 'GET', `/projects/${fx.pid}/backup`), 403, 'forbidden', 'viewer 下载备份（仅 owner）')

    const res = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (!expectStatus(c, res, 200, 'owner 下载完整备份')) return
    fx.backup = res.json
    fx.backupText = res.text
    const b = res.json
    expectKeys(c, b, ['format', 'version', 'exportedAt', 'exportedBy', 'project', 'summary', 'checksum', 'data'], 'backup 顶层字段')
    c.eq(b?.format, 'hesio.backup.v1', 'backup.format=hesio.backup.v1')
    c.eq(b?.version, 1, 'backup.version=1')
    c.eq(b?.exportedBy?.id, fx.ownerId, 'backup.exportedBy=负责人甲')
    c.match(String(b?.exportedAt ?? ''), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'backup.exportedAt 为 ISO 时间')
    c.match(String(b?.checksum ?? ''), /^sha256:[0-9a-f]{64}$/, 'backup.checksum 形如 sha256:<64 hex>')
    c.match(String(res.headers.get('content-disposition') ?? ''), new RegExp(`attachment; filename="hesio-backup-${fx.key}\\.json"`), '备份附件文件名')
    c.ok(String(res.headers.get('content-type') ?? '').startsWith('application/json'), '备份 Content-Type=application/json')
    c.eq(b?.project?.id, fx.pid, '备份 project.id')
    c.eq(b?.project?.projectKey, fx.key, '备份 project.projectKey')
    c.eq(b?.project?.name, fx.projectName, '备份 project.name')
    c.eq(b?.project?.status, 'active', '备份 project.status=active')
    c.ok(Boolean(b?.project?.createdAt), '备份 project.createdAt 非空')

    const s = b?.summary ?? {}
    const expectCounts = { items: 3, members: 4, projectAgents: 1, agentDelegations: 1, acceptance: 4, dependencies: 1, discussions: 1, messages: 2, canvasNodes: 1, deliverables: 0, changeRequests: 0, contributionRows: 0 }
    for (const [k, n] of Object.entries(expectCounts)) c.eq(s[k], n, `backup.summary.${k}=${n}`)
    c.ok(Array.isArray(b?.data?.auditLog) && b.data.auditLog.length === s.auditLog && s.auditLog >= 4, `backup.summary.auditLog 与 data.auditLog 一致（${s.auditLog} 条）`)
    c.eq(b?.data?.canvasNodes?.[0]?.x, 120.5, '备份保留资料卡小数坐标 x=120.5')
    c.eq(b?.data?.canvasNodes?.[0]?.y, 80.25, '备份保留资料卡小数坐标 y=80.25')
    c.eq(b?.data?.canvasNodes?.[0]?.title, '数据资料卡', '备份含资料卡内容')
    c.eq(b?.data?.projectAgents?.[0]?.role_title, '数据整理员', '备份含 AI 成员配置')
    c.eq(b?.data?.agentDelegations?.[0]?.status, 'pending', '备份含进行中的委派状态')
    c.eq(b?.data?.messages?.map((m) => m.body).sort().join('|'), '第一条讨论消息|第二条讨论消息', '备份含两条讨论消息')
    const users = b?.data?.users ?? []
    c.ok(Array.isArray(users) && users.length >= 4 && users.every((u) => isObj(u) && Object.keys(u).every((k) => userPublicKeys.includes(k))), '备份 users 仅公开字段（不含密码/邮箱/会话）')
    c.ok(!/"password(_hash)?"\s*:/.test(fx.backupText), '备份原文不含 password 字段')
    if (fx.ownerExport) {
      c.eq(fx.ownerExport?.data?.auditLog?.length, b?.data?.auditLog?.length, 'owner 导出与备份的审计条数一致')
      c.eq(fx.ownerExport?.data?.items?.length, b?.data?.items?.length, 'owner 导出与备份的事项条数一致')
    }

    const again = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, again, 200, 'owner 连续第二次下载备份')) {
      c.eq(again.json?.checksum, b?.checksum, '连续备份 checksum 一致（确定性规范化）')
      c.eq(again.json?.data?.canvasNodes?.[0]?.x, 120.5, '第二次备份小数坐标仍为 120.5')
    }
    c.note(`备份 ${fx.key}：${s.items} 事项 / ${s.acceptance} 验收 / ${s.dependencies} 依赖 / ${s.discussions} 讨论 / ${s.messages} 消息 / ${s.canvasNodes} 画布节点 / ${s.projectAgents} AI 成员 / ${s.agentDelegations} 委派 / ${s.auditLog} 审计；checksum=${String(b?.checksum).slice(0, 23)}…；member/viewer/非成员/匿名均不可下载备份`)
  })

  await runCheck(G, 'DT-03', '恢复参数校验：匿名 401；空体/非 JSON/缺 data/错误 format/不支持的 version/篡改数据/伪造校验和均 400 invalid_backup 且不产生项目', async (c) => {
    if (!fx.backupText) {
      c.fail('前置备份未就绪，跳过恢复校验检查')
      return
    }
    expectError(c, await postRaw(anon, '/projects/restore', fx.backupText), 401, 'unauthorized', '匿名恢复备份')
    const garbage = await postRaw(restorer, '/projects/restore', 'not-json{{{')
    if (expectError(c, garbage, 400, 'invalid_backup', '非 JSON 备份体')) c.ok(String(garbage.json?.error?.message ?? '').includes('不是有效的 JSON'), '非 JSON 错误消息可读')
    const empty = await postRaw(restorer, '/projects/restore', '   ')
    if (expectError(c, empty, 400, 'invalid_backup', '空白备份体')) c.ok(String(empty.json?.error?.message ?? '').includes('备份文件为空'), '空白体错误消息可读')
    const emptyObj = await api(restorer, 'POST', '/projects/restore', {})
    if (expectError(c, emptyObj, 400, 'invalid_backup', '空对象 {}')) c.ok(String(emptyObj.json?.error?.message ?? '').includes('不支持的备份格式'), '缺 format 错误消息')
    if (fx.ownerExport) {
      const asExport = await api(restorer, 'POST', '/projects/restore', fx.ownerExport)
      if (expectError(c, asExport, 400, 'invalid_backup', '把 hesio.export.v1 导出文件当备份恢复')) c.ok(String(asExport.json?.error?.message ?? '').includes('不支持的备份格式'), '导出文件不能直接恢复')
    }
    const parsed = JSON.parse(fx.backupText)
    const wrongVersion = await postRaw(restorer, '/projects/restore', JSON.stringify({ ...parsed, version: 2 }))
    if (expectError(c, wrongVersion, 400, 'invalid_backup', 'version=2')) c.ok(String(wrongVersion.json?.error?.message ?? '').includes('不支持的备份版本'), '错误版本消息')
    const noData = { ...parsed }
    delete noData.data
    const missingData = await postRaw(restorer, '/projects/restore', JSON.stringify(noData))
    if (expectError(c, missingData, 400, 'invalid_backup', '缺少 data')) c.ok(String(missingData.json?.error?.message ?? '').includes('缺少 data'), '缺 data 消息')

    const tampered = JSON.parse(fx.backupText)
    const victim = tampered.data.items.find((it) => it.id === fx.itemA?.id)
    victim.title = '被篡改的标题'
    const tamperRes = await postRaw(restorer, '/projects/restore', JSON.stringify(tampered))
    if (expectError(c, tamperRes, 400, 'invalid_backup', '篡改 data.items[].title 后恢复')) c.ok(String(tamperRes.json?.error?.message ?? '').includes('备份校验失败'), '篡改后校验失败消息')
    const fakeChecksum = await postRaw(restorer, '/projects/restore', JSON.stringify({ ...parsed, checksum: `sha256:${'0'.repeat(64)}` }))
    if (expectError(c, fakeChecksum, 400, 'invalid_backup', '伪造 checksum')) c.ok(String(fakeChecksum.json?.error?.message ?? '').includes('备份校验失败'), '伪造校验和失败消息')
    const noChecksum = await postRaw(restorer, '/projects/restore', JSON.stringify({ ...parsed, checksum: '' }))
    expectError(c, noChecksum, 400, 'invalid_backup', '缺少 checksum')

    const mine = await api(restorer, 'GET', '/projects')
    if (expectStatus(c, mine, 200, '失败恢复后读取恢复员项目列表')) c.eq((mine.json?.items ?? mine.json?.projects ?? []).length, 0, '恢复员名下仍为 0 个项目（失败不落库）')
    if (db) {
      const cnt = Number(q('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?', [fx.restorerId])[0]?.n ?? -1)
      c.eq(cnt, 0, 'DB：projects.owner_id=恢复员 行数 = 0')
      const src = q('SELECT key_col AS k, name, title FROM (SELECT project_key AS key_col, name, NULL AS title FROM projects WHERE id = ?) t', [fx.pid]).length
      c.eq(src, 1, 'DB：源项目仍然存在且未被恢复校验改动')
    }
    c.note('拒绝样本：匿名(401 unauthorized)、not-json、空白体、{}、export 文件、version=2、缺 data、篡改 title、伪造/空 checksum → 全部 400 invalid_backup；失败后恢复员项目数仍为 0')
  })

  await runCheck(G, 'DT-04', '同库往返恢复：成员按用户名映射（恢复者成为 owner，原 owner 降为 member）、ID/编号/负责人/依赖/委派/画布/讨论重建、小数坐标与校验和保持、审计落一条、原项目不变、重复恢复生成新副本、隔离不变', async (c) => {
    if (!fx.backup || !fx.backupText || !fx.restorerId) {
      c.fail('前置备份/恢复员未就绪，跳过往返恢复检查')
      return
    }
    const b = fx.backup
    const res = await postRaw(restorer, '/projects/restore', fx.backupText)
    if (!expectStatus(c, res, 201, 'POST /projects/restore（原样备份文本）')) return
    expectKeys(c, res.json, ['project', 'restore'], 'restore 响应字段')
    const pr = res.json?.project
    const info = res.json?.restore
    restoreInfo = info
    restored = pr
    const newId = pr?.id
    const newKey = pr?.key
    if (!c.ok(typeof newId === 'string' && newId.length > 0 && typeof newKey === 'string' && newKey.length > 0, '恢复响应含新项目 id/key')) return
    c.ok(newId !== fx.pid, `新项目 id 与原项目不同（${fx.pid} → ${newId}）`)
    c.ok(newKey !== fx.key, `新项目 key 与原项目不同（${fx.key} → ${newKey}）`)
    c.eq(newKey, `${fx.key}-2`, '首次恢复 key 追加 -2 后缀')
    c.eq(newId, newKey, '新项目 id = 新 key')
    c.eq(pr?.name, fx.projectName, '恢复后项目名称保持')
    c.eq(pr?.goal, '验证 FR-12 导出/备份/恢复', '恢复后项目目标保持')
    c.eq(pr?.status, 'active', '恢复后项目状态为 active')
    c.eq(pr?.role, 'owner', '恢复响应以恢复员视角 role=owner')

    // ---------- 成员映射 ----------
    const roleById = Object.fromEntries((pr?.members ?? []).map((m) => [m?.user?.id, m?.role]))
    c.eq(roleById[fx.restorerId], 'owner', '恢复员成为新项目 owner')
    c.eq(roleById[fx.ownerId], 'member', '原 owner 按用户名映射后保留为 member')
    c.eq(roleById[fx.memberId], 'member', '原 member 保持 member')
    c.eq(roleById[fx.viewerId], 'viewer', '原 viewer 保持 viewer')
    c.eq(roleById[fx.agentId], 'member', '原 AI 成员映射为同一账号并保留成员身份')
    c.eq((pr?.members ?? []).length, 5, '新项目成员 5 人（4 名原成员 + 恢复员）')
    c.ok(Object.values(roleById).filter((r) => r === 'owner').length === 1, '新项目恰有 1 名 owner')

    // ---------- restore 元信息与计数 ----------
    c.eq(info?.sourceProjectId, fx.pid, 'restore.sourceProjectId=原项目 id')
    c.eq(info?.sourceProjectKey, fx.key, 'restore.sourceProjectKey=原 key')
    c.eq(info?.sourceProjectName, fx.projectName, 'restore.sourceProjectName=原名称')
    c.eq(info?.checksum, b?.checksum, 'restore.checksum=备份校验和')
    c.eq(info?.aiSettingsRestored, false, 'restore.aiSettingsRestored=false（凭证不随备份迁移）')
    c.ok(Array.isArray(info?.skippedMembers) && info.skippedMembers.length === 0, 'skippedMembers 为空（所有用户均在本库存在）')
    c.ok(Array.isArray(info?.skippedAgents) && info.skippedAgents.length === 0, 'skippedAgents 为空')
    const rc = info?.restored ?? {}
    const expectedKeys = ['stages', 'members', 'projectAgents', 'agentDelegations', 'items', 'acceptance', 'deliverables', 'dependencies', 'discussions', 'messages', 'changeRequests', 'changeRequestItems', 'contributionRows', 'canvasNodes']
    expectKeys(c, rc, expectedKeys, 'restore.restored 计数键')
    for (const k of expectedKeys) {
      const expected = k === 'members' ? (b.summary?.[k] ?? 0) + 1 : (b.summary?.[k] ?? 0)
      c.eq(rc[k], expected, `restored.${k}=${expected}（${k === 'members' ? '备份成员 + 恢复员' : '与备份一致'}）`)
    }
    c.eq([rc.items, rc.acceptance, rc.dependencies, rc.canvasNodes, rc.discussions, rc.messages, rc.projectAgents, rc.agentDelegations].join(','), '3,4,1,1,1,2,1,1', '恢复核心计数 3/4/1/1/1/2/1/1')

    // ---------- 恢复后 API 可读（成员映射生效） ----------
    const asRestorer = await api(restorer, 'GET', `/projects/${newId}`)
    if (expectStatus(c, asRestorer, 200, '恢复员 GET 新项目')) c.eq(asRestorer.json?.key, newKey, 'GET 新项目 key 一致')
    expectStatus(c, await api(owner, 'GET', `/projects/${newId}`), 200, '原 owner 作为新项目 member 可读副本')
    expectStatus(c, await api(viewer, 'GET', `/projects/${newId}`), 200, '原 viewer 在新项目仍可读')
    expectError(c, await api(outsider, 'GET', `/projects/${newId}`), 403, 'forbidden', '原外部人员仍不可读新项目')
    expectError(c, await api(restorer, 'GET', `/projects/${fx.pid}`), 403, 'forbidden', '恢复员不是原项目成员，不可读原项目')

    const listRes = await api(restorer, 'GET', `/items?project=${newId}&page=1&pageSize=100`)
    let rItems = []
    if (expectStatus(c, listRes, 200, '恢复员读取新项目事项列表')) {
      rItems = listRes.json?.items ?? []
      c.eq(rItems.length, 3, '新项目事项 3 条')
      const titles = rItems.map((it) => it.title).sort()
      c.eq(titles.join('|'), [`=公式标题-${suffix}`, `数据事项A-${suffix}`, `数据事项B, "引号"-${suffix}`].sort().join('|'), '恢复后三条事项标题完整（含 = 开头与逗号引号）')
      const origIds = [fx.itemA?.id, fx.itemB?.id, fx.itemC?.id]
      c.ok(rItems.every((it) => !origIds.includes(it.id)), '恢复后事项 id 全部重新生成，不复用原 id')
      const prefix = `${newKey.toUpperCase()}-`
      c.eq(rItems.map((it) => it.code).sort().join(','), [`${prefix}0001`, `${prefix}0002`, `${prefix}0003`].join(','), `恢复后编号按新项目 key 重排（${prefix}0001..0003）`)
    }
    const rA = rItems.find((it) => it.title === `数据事项A-${suffix}`)
    const rB = rItems.find((it) => it.title === `数据事项B, "引号"-${suffix}`)
    const rC = rItems.find((it) => it.title === `=公式标题-${suffix}`)
    if (c.ok(Boolean(rA?.id) && Boolean(rB?.id) && Boolean(rC?.id), '按标题定位三条恢复事项')) {
      const aRes = await api(restorer, 'GET', `/items/${rA.id}`)
      if (expectStatus(c, aRes, 200, 'GET 恢复事项 A')) {
        const a = aRes.json
        c.eq(a?.status, 'doing', '恢复 A status=doing')
        c.eq(a?.type, 'task', '恢复 A type=task')
        c.eq(a?.owner?.id, fx.agentId, '恢复 A 负责人=映射后的 AI 成员账号（委派中）')
        c.eq(a?.reviewer?.id ?? a?.reviewerId, fx.ownerId, '恢复 A 评审人=原负责人账号')
        c.eq(a?.description, '含逗号, 与 "引号" 的描述', '恢复 A 描述（含逗号引号）')
        c.eq(a?.dueDate, '2026-12-30', '恢复 A 截止日期')
        c.eq((a?.tags ?? []).join(','), '数据,便携', '恢复 A 标签')
        c.eq((a?.acceptance ?? []).map((x) => `${x.text}:${x.done}`).join('|'), '验收一:true|验收二:false', '恢复 A 两条验收条件及完成状态')
      }
      const bRes = await api(restorer, 'GET', `/items/${rB.id}`)
      if (expectStatus(c, bRes, 200, 'GET 恢复事项 B')) {
        const it = bRes.json
        c.eq(it?.type, 'milestone', '恢复 B type=milestone')
        c.eq(it?.status, 'todo', '恢复 B status=todo')
        c.eq(it?.owner?.id, fx.ownerId, '恢复 B 负责人=原 owner 账号')
        c.ok((it?.dependsOn ?? []).some((d) => d?.id === rA.id || d?.code === rA.code), '恢复 B 的依赖指向恢复后的 A（新 id/编号）')
        c.eq((it?.acceptance ?? []).length, 1, '恢复 B 默认验收 1 条')
        c.ok(!(it?.dependsOn ?? []).some((d) => d?.id === fx.itemA?.id), '恢复 B 不再引用原 A 的旧 id')
      }
      const cRes = await api(restorer, 'GET', `/items/${rC.id}`)
      if (expectStatus(c, cRes, 200, 'GET 恢复事项 C')) {
        c.eq(cRes.json?.title, `=公式标题-${suffix}`, '恢复 C 标题原样（无防注入前缀）')
        c.eq(cRes.json?.status, 'draft', '恢复 C status=draft')
        c.eq(cRes.json?.owner?.id, fx.memberId, '恢复 C 负责人=成员乙')
      }
    }

    const cv = await api(restorer, 'GET', `/projects/${newId}/canvas`)
    if (expectStatus(c, cv, 200, 'GET 新项目画布')) {
      const nodes = cv.json?.nodes ?? []
      c.eq(nodes.length, 1, '新项目画布节点 1 个')
      const n = nodes[0] ?? {}
      c.eq(n.kind, 'note', '恢复资料卡 kind=note')
      c.eq(n.title, '数据资料卡', '恢复资料卡标题')
      c.eq(n.body, '备份应保留我', '恢复资料卡正文')
      c.eq(n.linkUrl, 'https://example.com/data', '恢复资料卡链接')
      c.eq(n.color, 'amber', '恢复资料卡颜色 amber')
      c.eq(n.x, 120.5, '恢复资料卡小数坐标 x=120.5（原样）')
      c.eq(n.y, 80.25, '恢复资料卡小数坐标 y=80.25（原样）')
      c.eq(n.createdBy, fx.memberId, '恢复资料卡 createdBy=成员乙账号')
      c.ok(n.id !== fx.note?.id, '恢复资料卡节点 id 重新生成')
    }
    const dl = await api(restorer, 'GET', `/discussions?project=${newId}`)
    if (expectStatus(c, dl, 200, 'GET 新项目讨论列表')) {
      const found = (dl.json?.items ?? []).find((d) => d?.title === `数据讨论-${suffix}`)
      c.ok(Boolean(found), '恢复讨论标题可查（数据讨论-…）')
    }

    // ---------- DB 只读断言：引用重建与隔离 ----------
    if (db) {
      const row = q('SELECT id, project_key, name, owner_id, status FROM projects WHERE id = ?', [newId])[0]
      c.eq(row?.project_key, newKey, 'DB：projects.project_key=新 key')
      c.eq(row?.owner_id, fx.restorerId, 'DB：projects.owner_id=恢复员')
      const dbItems = q('SELECT id, code, title, status, owner_id, reviewer_id, project_id FROM items WHERE project_id = ? ORDER BY code ASC', [newId])
      c.eq(dbItems.length, 3, 'DB：新项目 items 3 条')
      c.ok(dbItems.every((it) => it.project_id === newId && !fx.pid.includes(it.project_id)), 'DB：新事项全部归属新项目')
      c.ok(dbItems.every((it) => String(it.code).startsWith(`${newKey.toUpperCase()}-`)), 'DB：新事项 code 使用新 key 前缀')
      c.eq(dbItems.find((it) => it.title === `=公式标题-${suffix}`)?.title, `=公式标题-${suffix}`, 'DB：公式标题原样存储')
      if (rA?.id && rB?.id && rC?.id) {
        c.eq(dbItems.find((it) => it.id === rA.id)?.owner_id, fx.agentId, 'DB：恢复 A owner_id=AI 成员原账号')
        c.eq(dbItems.find((it) => it.id === rB.id)?.owner_id, fx.ownerId, 'DB：恢复 B owner_id=原 owner 账号')
        c.eq(dbItems.find((it) => it.id === rC.id)?.owner_id, fx.memberId, 'DB：恢复 C owner_id=成员乙账号')
        const deps = q('SELECT d.item_id, d.depends_on_item_id FROM item_dependencies d JOIN items i ON i.id = d.item_id WHERE i.project_id = ?', [newId])
        c.eq(deps.length, 1, 'DB：新项目依赖边 1 条')
        c.eq(deps[0]?.item_id, rB.id, 'DB：依赖边 item_id=恢复 B 的新 id')
        c.eq(deps[0]?.depends_on_item_id, rA.id, 'DB：依赖边 depends_on_item_id=恢复 A 的新 id')
        const accA = q('SELECT text, done FROM item_acceptance WHERE item_id = ? ORDER BY sort_order ASC, id ASC', [rA.id]).map((r) => `${r.text}:${Number(r.done) ? 'true' : 'false'}`).join('|')
        c.eq(accA, '验收一:true|验收二:false', 'DB：恢复 A 验收 2 条并保留完成标记')
        c.eq(Number(q('SELECT COUNT(*) AS n FROM item_acceptance a JOIN items i ON i.id = a.item_id WHERE i.project_id = ?', [newId])[0]?.n ?? -1), 4, 'DB：新项目验收行总数 4')
        const dlg = q('SELECT from_user_id, to_agent_id, item_id, status, action, note FROM agent_delegations WHERE project_id = ?', [newId])
        c.eq(dlg.length, 1, 'DB：新项目委派 1 条')
        c.eq(`${dlg[0]?.from_user_id}|${dlg[0]?.to_agent_id}|${dlg[0]?.item_id}|${dlg[0]?.status}|${dlg[0]?.action}`, `${fx.ownerId}|${fx.agentId}|${rA.id}|pending|delegated`, 'DB：委派 from/to/item 全部映射到目标库记录，状态 pending/delegated 保留')
        c.eq(dlg[0]?.note, '请整理验收材料', 'DB：委派备注保留')
      }
      const cvRows = q("SELECT x, y, kind, title, created_by, project_id FROM canvas_nodes WHERE project_id = ? AND kind = 'note'", [newId])
      c.eq(cvRows.length, 1, 'DB：新项目资料卡 1 张')
      c.eq(`${Number(cvRows[0]?.x)}|${Number(cvRows[0]?.y)}|${cvRows[0]?.created_by}`, `120.5|80.25|${fx.memberId}`, 'DB：小数坐标 120.5/80.25 与创建人映射正确')
      const discs = q('SELECT id, title, author_id FROM discussions WHERE project_id = ?', [newId])
      c.eq(discs.length, 1, 'DB：新项目讨论 1 个')
      c.eq(discs[0]?.title, `数据讨论-${suffix}`, 'DB：讨论标题保留')
      c.eq(discs[0]?.author_id, fx.ownerId, 'DB：讨论作者映射为原 owner 账号')
      const msgs = q('SELECT body, author_id FROM messages WHERE discussion_id = ? ORDER BY seq ASC, created_at ASC', [discs[0]?.id]).map((m) => m.body)
      c.eq(msgs.join('|'), '第一条讨论消息|第二条讨论消息', 'DB：新讨论两条消息按序保留')
      const pa = q('SELECT role_title, responsibilities, access_scope, created_by FROM project_agents WHERE project_id = ? AND user_id = ?', [newId, fx.agentId])
      c.eq(pa.length, 1, 'DB：新项目 AI 成员配置 1 条（映射到同一 agent 账号）')
      c.eq(`${pa[0]?.role_title}|${pa[0]?.access_scope}|${pa[0]?.created_by}`, `数据整理员|project|${fx.ownerId}`, 'DB：AI 成员配置与 created_by 映射正确')
      const restAudit = q("SELECT action, target_type, target_id, actor_id FROM audit_log WHERE project_id = ? AND target_type = 'project' AND target_id = ? AND action = 'create'", [newId, newId])
      c.eq(restAudit.length, 1, 'DB：新项目仅有一条 restore 产生的 create 审计（历史审计不复制）')
      c.eq(restAudit[0]?.actor_id, fx.restorerId, 'DB：恢复审计 actor=恢复员')
      const newMemberRoles = Object.fromEntries(q('SELECT user_id, role FROM project_members WHERE project_id = ?', [newId]).map((r) => [r.user_id, r.role]))
      c.eq(`${newMemberRoles[fx.restorerId]}|${newMemberRoles[fx.ownerId]}|${newMemberRoles[fx.memberId]}|${newMemberRoles[fx.viewerId]}|${newMemberRoles[fx.agentId]}`, 'owner|member|member|viewer|member', 'DB：新项目成员角色映射完整')
    }

    // ---------- 原项目不变 ----------
    const origAfter = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, origAfter, 200, '恢复后再次下载原项目备份')) {
      c.eq(origAfter.json?.checksum, fx.backup?.checksum, '恢复后原项目备份 checksum 与恢复前一致（原项目未被改动）')
      c.eq(origAfter.json?.data?.items?.length, 3, '原项目仍为 3 条事项')
    }
    const origList = await api(owner, 'GET', `/items?project=${fx.pid}&page=1&pageSize=100`)
    if (expectStatus(c, origList, 200, '恢复后读取原项目事项')) {
      c.eq((origList.json?.items ?? []).map((it) => it.id).sort().join(','), [fx.itemA?.id, fx.itemB?.id, fx.itemC?.id].sort().join(','), '原项目事项 id 集合不变')
    }
    if (db) {
      c.eq(Number(q('SELECT COUNT(*) AS n FROM items WHERE project_id = ?', [fx.pid])[0]?.n ?? -1), 3, 'DB：原项目仍为 3 条事项')
      c.eq(Number(q('SELECT COUNT(*) AS n FROM item_dependencies d JOIN items i ON i.id = d.item_id WHERE i.project_id = ?', [fx.pid])[0]?.n ?? -1), 1, 'DB：原项目仍为 1 条依赖边')
      c.eq(q('SELECT project_key FROM projects WHERE id = ?', [fx.pid])[0]?.project_key, fx.key, 'DB：原项目 key 未改变')
    }

    // ---------- 重复恢复：独立副本，不覆盖 ----------
    const second = await postRaw(restorer, '/projects/restore', fx.backupText)
    if (expectStatus(c, second, 201, '同一备份第二次恢复')) {
      const p2 = second.json?.project
      c.ok(p2?.id && p2.id !== newId && p2.id !== fx.pid, `第二次恢复得到新项目 id（${p2?.id}）`)
      c.eq(p2?.key, `${fx.key}-3`, '第二次恢复 key 追加 -3 后缀')
      c.eq(second.json?.restore?.restored?.items, 3, '第二份副本同样恢复 3 条事项')
      c.eq(p2?.members?.length, 5, '第二份副本成员 5 人')
      const mine = await api(restorer, 'GET', '/projects')
      if (expectStatus(c, mine, 200, '恢复员项目列表')) {
        const list = mine.json?.items ?? mine.json?.projects ?? []
        c.eq(list.length, 2, '恢复员名下恰有 2 个恢复项目')
        c.ok(list.every((p) => p.role === 'owner'), '恢复员对两个恢复项目均为 owner')
      }
      const firstStill = await api(restorer, 'GET', `/projects/${newId}`)
      if (expectStatus(c, firstStill, 200, '第一次副本仍可访问')) c.eq(firstStill.json?.key, newKey, '第一次副本未被覆盖')
    }
    c.note(`恢复：${fx.key}/${fx.pid} → ${newKey}/${newId}；成员 owner=恢复员、原 owner/member→member、viewer→viewer、AI 成员=同一账号；计数 ${JSON.stringify(rc)}；原项目 checksum 不变；二次恢复 → ${fx.key}-3 独立副本；历史审计不复制、仅新增 1 条恢复审计`)
  })
}
