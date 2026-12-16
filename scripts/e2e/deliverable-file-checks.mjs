// FR-17 / UC-04 成果附件契约检查（DF-01～DF-04）：真实 Spring Boot + MySQL + 本地文件目录。
// 覆盖：multipart 上传持久化与 SHA-256、无文件/空文件/超限拒绝、元数据与旧版不可覆盖、
// 独立鉴权下载（非成员 404、viewer 可读、归档后可读）以及下载安全响应头、旧元数据交付物兼容。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  addResult, api, archiveWithCloseout, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck,
} from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-17 成果附件'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b))

async function upload(session, itemId, options = {}) {
  const form = new FormData()
  if (!options.omitFile) {
    const bytes = options.bytes ?? Buffer.from('default')
    form.append('file', new Blob([bytes], { type: options.type || 'application/octet-stream' }), options.fileName || 'report.bin')
  }
  for (const key of ['name', 'version', 'notes', 'status']) {
    if (options[key] !== undefined && options[key] !== null) form.append(key, options[key])
  }
  const headers = { accept: 'application/json' }
  if (session.cookie) headers.cookie = session.cookie
  try {
    const response = await fetch(`${ctx.apiBase}/items/${encodeURIComponent(itemId)}/deliverables/upload`, {
      method: 'POST', headers, body: form, redirect: 'manual', signal: AbortSignal.timeout(60000),
    })
    const text = await response.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    return { status: response.status, json, text, headers: response.headers }
  } catch (error) {
    return { status: 0, json: null, text: String(error), headers: new Headers() }
  }
}

async function download(session, deliverableId) {
  const headers = {}
  if (session.cookie) headers.cookie = session.cookie
  try {
    const response = await fetch(`${ctx.apiBase}/deliverables/${encodeURIComponent(deliverableId)}/file`, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(30000),
    })
    const buffer = Buffer.from(await response.arrayBuffer())
    let json = null
    if ((response.headers.get('content-type') || '').includes('application/json')) {
      try { json = JSON.parse(buffer.toString('utf8')) } catch { json = null }
    }
    return { status: response.status, headers: response.headers, bytes: buffer, json, text: buffer.toString('utf8') }
  } catch (error) {
    return { status: 0, headers: new Headers(), bytes: Buffer.alloc(0), json: null, text: String(error) }
  }
}

export async function runDeliverableFileChecks() {
  if (!ctx.apiBase) {
    addResult(G, 'DF-00', '成果附件契约检查', null, '未提供 API 地址，跳过')
    return
  }
  const dbName = ctx.opts?.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db: dbName })
  const filesDir = ctx.opts?.filesDir || ''
  const suffix = String(Date.now()).slice(-6)
  const token = Date.now().toString(36).slice(-6)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
  const fx = { pid: '', key: `DF${rnd}`, stageId: '', item: null, legacy: null, first: null, second: null, users: {} }
  const owner = makeSession('dfOwner')
  const member = makeSession('dfMember')
  const viewer = makeSession('dfViewer')
  const outsider = makeSession('dfOutsider')
  const anon = makeSession('dfAnon')

  const register = async (session, key, label, c) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_df_${token}_${key}`, name: label, password: 'Deliverable@12345',
      email: `df_${key}_${token}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }
  const deliverableRows = () => (dbName ? Number(q('SELECT COUNT(*) AS n FROM item_deliverables WHERE item_id = ?', [fx.item.id])[0]?.n ?? -1) : -1)
  const fileRows = () => (dbName ? Number(q('SELECT COUNT(*) AS n FROM item_deliverable_files f JOIN item_deliverables d ON d.id = f.deliverable_id WHERE d.item_id = ?', [fx.item.id])[0]?.n ?? -1) : -1)
  const getItem = async (session = owner) => {
    const res = await api(session, 'GET', `/items/${fx.item.id}`)
    return res.json
  }

  await runCheck(G, 'DF-01', '成果附件上传：multipart 落盘/哈希/自动版本、无文件与空文件拒绝且不产生交付物', async (c) => {
    fx.users.owner = await register(owner, 'owner', `成果负责人-${suffix}`, c)
    fx.users.member = await register(member, 'member', `成果成员-${suffix}`, c)
    fx.users.viewer = await register(viewer, 'viewer', `成果只读-${suffix}`, c)
    fx.users.outsider = await register(outsider, 'outsider', `成果外部-${suffix}`, c)
    if (!fx.users.owner || !fx.users.member || !fx.users.viewer || !fx.users.outsider) return
    const pr = await api(owner, 'POST', '/projects', { name: `成果附件回归-${suffix}`, goal: '验证真实成果附件上传与下载', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建成果附件项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[fx.users.member, 'member'], [fx.users.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加 ${role}`)) return
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, stages, 200, '读取阶段')) return
    fx.stageId = stages.json?.items?.[0]?.id
    if (!fx.stageId) { c.fail('缺少默认阶段'); return }
    const created = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: '成果附件与版本历史', type: 'task',
      ownerId: fx.users.owner.id, reviewerId: fx.users.owner.id, description: '上传真实成果文件并独立鉴权下载',
      acceptance: [{ text: '交付文件真实可下载且版本不可覆盖' }],
    })
    if (!expectStatus(c, created, 201, '创建成果事项')) return
    fx.item = created.json
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${fx.item.id}`, { status: 'doing' }), 200, '事项进入处理中')) return

    expectError(c, await upload(anon, fx.item.id, { bytes: Buffer.from('x') }), 401, 'unauthorized', '匿名上传')
    expectError(c, await upload(outsider, fx.item.id, { bytes: Buffer.from('x') }), 403, 'forbidden', '非项目成员上传')
    expectError(c, await upload(viewer, fx.item.id, { bytes: Buffer.from('x') }), 403, 'forbidden', 'viewer 上传')
    expectError(c, await upload(owner, fx.item.id, { omitFile: true, name: '缺文件' }), 400, 'validation_error', '未选择文件')
    expectError(c, await upload(owner, fx.item.id, { bytes: Buffer.alloc(0), fileName: 'empty.txt' }), 400, 'validation_error', '空文件')
    c.eq(deliverableRows(), 0, '拒绝的上传不产生交付物')
    c.eq(fileRows(), 0, '拒绝的上传不产生附件记录')
    if (filesDir) {
      const dir = path.join(filesDir, 'deliverables')
      const stored = existsSync(dir) ? readdirSync(dir) : []
      c.eq(stored.length, 0, '拒绝的上传不落盘')
    }

    // 旧 JSON 元数据交付物仍兼容，但明确没有真实附件，下载返回 404。
    const legacy = await api(owner, 'POST', `/items/${fx.item.id}/deliverables`, { name: '旧版仅元数据交付说明', version: 'v0-meta', status: 'submitted' })
    if (!expectStatus(c, legacy, 201, '旧 JSON 追加交付物仍可用')) return
    fx.legacy = legacy.json
    c.eq(legacy.json?.hasFile, false, '旧交付物 hasFile=false')
    c.eq(legacy.json?.fileName, null, '旧交付物 fileName=null')
    expectError(c, await download(viewer, fx.legacy.id), 404, 'not_found', '旧交付物无附件可下载')

    const content = Buffer.from(`# 成果报告\n第一版：完成核心交付。\n时间：${new Date().toISOString()}\n`, 'utf8')
    fx.firstBytes = content
    const first = await upload(member, fx.item.id, {
      bytes: content, fileName: '成果报告 第一版.txt', type: 'text/plain', name: '登录修复成果包',
      notes: '第一版真实附件\n保留历史',
    })
    if (!expectStatus(c, first, 201, '成员上传真实成果文件')) return
    fx.first = first.json
    expectKeys(c, first.json, ['id', 'version', 'name', 'size', 'uploadedBy', 'uploadedAt', 'status', 'notes', 'hasFile', 'fileName', 'fileSize', 'mimeType', 'sha256'], '上传响应字段')
    c.ok(String(first.json?.id).startsWith('dlv'), '交付物 id 前缀 dlv')
    c.eq(first.json?.version, 'v2', '版本自动接续 v2')
    c.eq(first.json?.name, '登录修复成果包', '成果名称取表单字段')
    c.eq(first.json?.status, 'submitted', '上传新版本固定为待验收')
    c.eq(first.json?.hasFile, true, 'hasFile=true')
    c.eq(first.json?.fileName, '成果报告 第一版.txt', '保留原始中文文件名')
    c.eq(Number(first.json?.fileSize), content.length, '精确字节数')
    c.eq(first.json?.sha256, sha256(content), 'SHA-256 与原文一致')
    c.eq(first.json?.mimeType, 'text/plain', '保存 MIME 元数据')
    c.eq(String(first.json?.notes || '').replace(/\r\n/g, '\n'), '第一版真实附件\n保留历史', '备注原样保留（multipart 换行规范为 CRLF）')
    c.eq(first.json?.size, `${content.length} B`, '展示大小由服务端计算')
    c.eq(first.json?.uploadedBy?.id, fx.users.member.id, '上传人取当前会话')
    const itemAfter = await getItem(viewer)
    c.eq(itemAfter?.status, 'doing', '上传不改变事项状态')
    const listed = (itemAfter?.deliverables || []).find((d) => d.id === fx.first.id)
    c.ok(Boolean(listed?.hasFile) && listed?.sha256 === sha256(content), '事项 DTO 的交付物带附件字段')
    if (fileRows() >= 0) {
      const row = q('SELECT f.deliverable_id, f.original_name, f.mime_type, f.file_size, f.sha256, f.storage_key FROM item_deliverable_files f WHERE f.deliverable_id = ?', [fx.first.id])[0]
      c.ok(Boolean(row) && row.sha256 === sha256(content) && Number(row.file_size) === content.length, '数据库附件元数据一致')
      c.ok(Boolean(row) && row.original_name === '成果报告 第一版.txt' && !String(row.storage_key).includes('成果'), '数据库只存随机存储键与原始名')
      if (filesDir && row) {
        const stored = path.join(filesDir, 'deliverables', row.storage_key)
        c.ok(existsSync(stored) && sameBytes(readFileSync(stored), content), '磁盘文件字节与上传一致')
        c.ok(!stored.includes(row.original_name), '磁盘路径不含用户文件名')
      }
    }
  })

  await runCheck(G, 'DF-02', '版本历史不可覆盖、下载独立鉴权与安全响应头、非成员不泄露存在性', async (c) => {
    if (!fx.first) { c.fail('缺少 DF-01 上传夹具'); return }
    const cd = await download(viewer, fx.first.id)
    if (!expectStatus(c, cd, 200, 'viewer 下载附件')) return
    c.ok(sameBytes(cd.bytes, fx.firstBytes), 'viewer 下载字节与原始完全一致')
    c.eq((cd.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), 'application/octet-stream', '下载固定 octet-stream（可带 charset 参数）')
    c.eq(cd.headers.get('x-content-type-options'), 'nosniff', 'nosniff 响应头')
    c.ok((cd.headers.get('cache-control') || '').includes('no-store'), '下载响应 no-store')
    const disposition = cd.headers.get('content-disposition') || ''
    c.ok(/^attachment\b/i.test(disposition), 'Content-Disposition=attachment')
    c.ok(disposition.includes("filename*=UTF-8''"), 'Content-Disposition RFC 5987 文件名')
    try {
      const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      c.eq(decodeURIComponent(encoded || ''), '成果报告 第一版.txt', '下载文件名解码后保持中文原名')
    } catch { c.fail('Content-Disposition filename* 无法解码') }
    c.eq((await download(owner, fx.first.id)).status, 200, 'owner 下载 200')
    c.eq((await download(member, fx.first.id)).status, 200, 'member 下载 200')
    expectError(c, await download(outsider, fx.first.id), 404, 'not_found', '非成员下载统一 404，不泄露存在性')
    expectError(c, await download(anon, fx.first.id), 401, 'unauthorized', '匿名下载 401')
    expectError(c, await download(viewer, 'dlv_missing_file_id'), 404, 'not_found', '不存在附件 404')
    expectError(c, await download(viewer, fx.legacy.id), 404, 'not_found', '旧元数据交付物无文件 404')

    // 第二个版本：不填 name 时回退原始文件名；伪路径只取 basename；上传 HTML 也不内联。
    const secondBytes = Buffer.from('<script>globalThis.__hesio_xss=1</script>', 'utf8')
    fx.secondBytes = secondBytes
    const second = await upload(owner, fx.item.id, {
      bytes: secondBytes, fileName: '..\\..\\验收截图.html', type: 'text/html', version: 'rc-2', notes: '第二版，旧版本仍保留',
      status: 'accepted',
    })
    if (!expectStatus(c, second, 201, '上传第二个版本')) return
    fx.second = second.json
    c.ok(fx.second?.id && fx.second.id !== fx.first.id, '新版本使用新交付物 id')
    c.eq(fx.second?.version, 'rc-2', '显式版本标签 rc-2')
    c.eq(fx.second?.name, '验收截图.html', '未传 name 时使用安全化原始文件名')
    c.ok(!String(fx.second?.fileName).includes('..') && !String(fx.second?.fileName).includes('\\'), '原始文件名仅保留 basename')
    c.eq(fx.second?.status, 'submitted', 'multipart 忽略要求 accepted 的字段，仍固定 submitted')
    c.eq(fx.second?.sha256, sha256(secondBytes), '第二版哈希正确')
    const after = await getItem(owner)
    c.eq(after?.deliverables?.length, 3, '三个交付物版本并存（含旧元数据基线）')
    c.eq((after?.deliverables || []).find((d) => d.id === fx.first.id)?.sha256, sha256(fx.firstBytes), '第一版历史元数据未被覆盖')
    const firstAgain = await download(owner, fx.first.id)
    c.ok(firstAgain.status === 200 && sameBytes(firstAgain.bytes, fx.firstBytes), '追加新版后下载第一版仍为原字节')
    const secondDownload = await download(viewer, fx.second.id)
    if (expectStatus(c, secondDownload, 200, '下载 HTML 附件')) {
      c.ok(sameBytes(secondDownload.bytes, secondBytes), 'HTML 附件作为二进制原样下载')
      c.eq((secondDownload.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), 'application/octet-stream', 'HTML 附件不内联')
      c.ok((secondDownload.headers.get('content-disposition') || '').startsWith('attachment'), 'HTML 附件强制 attachment')
      c.eq(secondDownload.headers.get('x-content-type-options'), 'nosniff', 'HTML 附件仍 nosniff')
    }
    expectError(c, await upload(owner, fx.item.id, { bytes: Buffer.from('a'), name: 'x'.repeat(201) }), 400, 'validation_error', '成果名称超 200')
    expectError(c, await upload(owner, fx.item.id, { bytes: Buffer.from('a'), notes: 'n'.repeat(2001) }), 400, 'validation_error', '备注超 2000')
    expectError(c, await upload(owner, fx.item.id, { bytes: Buffer.from('a'), version: 'v'.repeat(51) }), 400, 'validation_error', '版本超 50')
    c.eq((await getItem(owner))?.deliverables?.length, 3, '校验失败不追加版本')
  })

  await runCheck(G, 'DF-03', '20 MB 上限：超限 multipart 返回 JSON 413 且无交付物/无文件；取消与归档写入屏障', async (c) => {
    if (!fx.second) { c.fail('缺少 DF-02 夹具'); return }
    const before = (await getItem(owner))?.deliverables?.length || 0
    const storedBefore = filesDir ? (existsSync(path.join(filesDir, 'deliverables')) ? readdirSync(path.join(filesDir, 'deliverables')).length : 0) : 0
    const big = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41)
    const tooLarge = await upload(owner, fx.item.id, { bytes: big, fileName: 'too-big.bin' })
    expectError(c, tooLarge, 413, 'file_too_large', '超过 20 MB 的成果文件')
    c.eq((await getItem(owner))?.deliverables?.length, before, '超限失败不增加交付物')
    if (filesDir) c.eq(existsSync(path.join(filesDir, 'deliverables')) ? readdirSync(path.join(filesDir, 'deliverables')).length : 0, storedBefore, '超限失败不遗留磁盘文件')
    if (fileRows() >= 0) c.eq(fileRows(), 2, '数据库附件行仍为 2 条（超限无新增）')

    const cancelled = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: '取消后不得上传附件', type: 'task', ownerId: fx.users.owner.id,
      acceptance: [{ text: '取消后不再受理新成果附件' }],
    })
    if (!expectStatus(c, cancelled, 201, '创建待取消事项')) return
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${cancelled.json.id}`, { status: 'doing' }), 200, '进入处理中')) return
    if (!expectStatus(c, await api(owner, 'POST', `/items/${cancelled.json.id}/cancel`, { reason: '范围调整，终止该项' }), 200, '取消事项')) return
    expectError(c, await upload(owner, cancelled.json.id, { bytes: Buffer.from('x'), fileName: 'x.txt' }), 409, 'invalid_transition', '已取消事项不可上传附件')

    const archived = await archiveWithCloseout(owner, fx.pid)
    if (!expectStatus(c, archived, 200, '归档成果项目（显式结项处置）')) return
    expectError(c, await upload(owner, fx.item.id, { bytes: Buffer.from('blocked'), fileName: 'blocked.txt' }), 409, 'project_archived', '归档项目禁止上传新成果')
    const afterArchive = await download(viewer, fx.first.id)
    c.ok(afterArchive.status === 200 && sameBytes(afterArchive.bytes, fx.firstBytes), '归档后 viewer 仍可下载既有附件')
    c.eq((await getItem(viewer))?.deliverables?.length, before, '归档后交付物列表保持不变')
  })

  await runCheck(G, 'DF-04', '附件审计与备份诚实边界：审计留哈希、项目导出/备份不夹带二进制', async (c) => {
    if (!fx.first) { c.fail('缺少 DF-01 上传夹具'); return }
    if (dbName) {
      const rows = q("SELECT actor_id, action, detail FROM audit_log WHERE project_id = ? AND target_type = 'deliverable' AND target_id = ? ORDER BY created_at ASC, id ASC", [fx.pid, fx.first.id])
      c.eq(rows.length, 1, '上传附件仅追加一条交付物 create 审计')
      c.ok(String(rows[0]?.detail || '').includes(fx.first.sha256), '审计明细记录 SHA-256')
      c.ok(!String(rows[0]?.detail || '').includes('第一版：完成核心交付'), '审计不明文记录附件正文')
    }
    const exported = await api(owner, 'GET', `/projects/${fx.pid}/export?format=json`)
    if (expectStatus(c, exported, 200, '归档后仍可导出项目 JSON')) {
      c.ok(!exported.text.includes('storage_key') && !exported.text.includes('第一版：完成核心交付'), '项目导出不包含存储键或附件二进制')
    }
    const backup = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, backup, 200, '归档后 owner 仍可获取项目备份')) {
      c.ok(!backup.text.includes('storage_key') && !backup.text.includes('第一版：完成核心交付'), '项目备份不夹带附件存储键或二进制')
      c.ok(backup.json?.data?.deliverables?.some((d) => d.id === fx.first.id), '备份仍保留交付物元数据行（不含附件本体）')
    }
    if (dbName) {
      const file = q('SELECT COUNT(*) AS n FROM item_deliverable_files WHERE deliverable_id = ?', [fx.first.id])[0]
      c.eq(Number(file?.n), 1, '附件元数据表独立于交付物正文保留')
    }
  })
}
