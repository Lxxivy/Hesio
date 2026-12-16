// FR-12 第 6 轮：含成果附件本体的 ZIP 备份包契约检查（BP-01～BP-03）。
// 覆盖：owner 专属下载、真实 ZIP 结构/清单/字节与 SHA-256、旧 JSON 备份不夹带附件本体；
// 往返恢复重新生成项目键/事项/交付物 ID 与随机存储键、附件逐字节可下载、旧 JSON 恢复保持无附件；
// 非 ZIP、缺清单、重复/未知/目录/越界条目、篡改清单或附件、缺文件、未登记附件等拒绝，并验证失败回滚无残留。
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import {
  addResult, api, ctx, expectError, expectKeys, expectStatus, makeSession, runCheck,
} from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = 'FR-12 含附件备份包'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b))

// ---------- 测试侧最小 ZIP 读写（仅用 Node 内置 zlib；读取支持 deflate/store，生成用 store） ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

function readZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('未找到 ZIP EOCD')
  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  let p = cdOffset
  const out = []
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 中央目录签名错误')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const uncompSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP 本地头签名错误：${name}`)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLen + localExtraLen
    const compressed = buf.subarray(start, start + compSize)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) data = inflateRawSync(compressed)
    else throw new Error(`不支持的 ZIP 压缩方法：${method}`)
    if (data.length !== uncompSize) throw new Error(`ZIP 解压长度不一致：${name}`)
    out.push({ name, data, method: flags & 0x7ff })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

function makeZip(entries) {
  const now = new Date(Date.UTC(2026, 0, 1))
  const dosTime = 0
  const dosDate = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate()
  const parts = []
  const central = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x0800, 8)
    cen.writeUInt16LE(0, 10)
    cen.writeUInt16LE(dosTime, 12)
    cen.writeUInt16LE(dosDate, 14)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(data.length, 20)
    cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(name.length, 28)
    cen.writeUInt16LE(0, 30)
    cen.writeUInt16LE(0, 32)
    cen.writeUInt16LE(0, 34)
    cen.writeUInt16LE(0, 36)
    cen.writeUInt32LE(0, 38)
    cen.writeUInt32LE(offset, 42)
    parts.push(local, name, data)
    central.push(cen, name)
    offset += local.length + name.length + data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...parts, centralBuf, end])
}

async function requestRaw(method, pathname, options = {}) {
  const headers = { accept: options.accept || 'application/octet-stream' }
  if (options.session?.cookie) headers.cookie = options.session.cookie
  if (options.contentType) headers['content-type'] = options.contentType
  let response
  try {
    response = await fetch(`${ctx.apiBase}${pathname}`, {
      method, headers, body: options.body, redirect: 'manual', signal: AbortSignal.timeout(options.timeout || 60000),
    })
  } catch (error) {
    return { status: 0, headers: new Headers(), bytes: Buffer.alloc(0), text: String(error), json: null }
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  const text = bytes.toString('utf8')
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: response.status, method, path: pathname, headers: response.headers, bytes, text, json }
}

const getPackage = (session) => requestRaw('GET', `/projects/${fx.pid}/backup-package`, { session, accept: 'application/zip' })
const postPackage = (session, bytes) => requestRaw('POST', '/projects/restore-package', {
  session, body: bytes, contentType: 'application/zip', accept: 'application/json', timeout: 90000,
})
const postJsonRaw = (session, text) => requestRaw('POST', '/projects/restore', {
  session, body: Buffer.from(text, 'utf8'), contentType: 'application/json', accept: 'application/json',
})

let fx = null

async function upload(session, itemId, options = {}) {
  const form = new FormData()
  form.append('file', new Blob([options.bytes], { type: options.type || 'application/octet-stream' }), options.fileName)
  for (const key of ['name', 'version', 'notes', 'status']) {
    if (options[key] !== undefined && options[key] !== null) form.append(key, options[key])
  }
  const headers = { accept: 'application/json' }
  if (session.cookie) headers.cookie = session.cookie
  let response
  try {
    response = await fetch(`${ctx.apiBase}/items/${encodeURIComponent(itemId)}/deliverables/upload`, {
      method: 'POST', headers, body: form, redirect: 'manual', signal: AbortSignal.timeout(60000),
    })
  } catch (error) {
    return { status: 0, json: null, text: String(error), headers: new Headers() }
  }
  const text = await response.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }
  return { status: response.status, json, text, headers: response.headers }
}

async function downloadDeliverable(session, deliverableId) {
  const headers = {}
  if (session.cookie) headers.cookie = session.cookie
  const response = await fetch(`${ctx.apiBase}/deliverables/${encodeURIComponent(deliverableId)}/file`, {
    headers, redirect: 'manual', signal: AbortSignal.timeout(30000),
  })
  return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) }
}

export async function runBackupPackageChecks() {
  if (!ctx.apiBase) {
    addResult(G, 'BP-00', '含附件备份包契约检查', null, '未提供 API 地址，跳过')
    return
  }
  const dbName = ctx.opts?.dbName
  const q = (sql, params = []) => mysqlQuery(sql, params, { db: dbName })
  const filesDir = ctx.opts?.filesDir || ''
  const storedFileCount = () => {
    if (!filesDir) return -1
    const dir = path.join(filesDir, 'deliverables')
    return existsSync(dir) ? readdirSync(dir).length : 0
  }
  const suffix = Date.now().toString(36).slice(-5)
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-3).toUpperCase().padEnd(3, 'X')
  const owner = makeSession('bpOwner')
  const member = makeSession('bpMember')
  const viewer = makeSession('bpViewer')
  const outsider = makeSession('bpOutsider')
  const restorer = makeSession('bpRestorer')
  const anon = makeSession('bpAnon')
  fx = {
    pid: '', key: `BP${rnd}`, stageId: '', item: null, legacy: null, first: null, second: null,
    firstBytes: null, secondBytes: null, users: {}, packageBytes: null, entries: [], manifest: null, manifestText: '',
    oldStorageKeys: [], restorerId: '', restored: null, newId: '', oldBackupText: '',
  }

  const register = async (session, key, label, c) => {
    const username = `e2e_bp_${suffix}_${key}`
    const res = await api(session, 'POST', '/auth/register', {
      username, name: label, password: 'BackupPkg@12345', email: `bp_${key}_${suffix}@e2e.local`,
    })
    if (!expectStatus(c, res, 201, `注册 ${key}`)) return null
    return res.json?.user ?? null
  }

  await runCheck(G, 'BP-01', '含附件备份包仅 owner 可下载：真实 ZIP 仅含清单与按旧交付物 ID 命名的附件，不含随机存储键或明文本体；普通 JSON 备份保持无附件本体', async (c) => {
    for (const [session, key, label] of [[owner, 'owner', '备份包负责人'], [member, 'member', '备份包成员'], [viewer, 'viewer', '备份包只读'], [outsider, 'outsider', '备份包外部人员']]) {
      fx.users[key] = await register(session, key, label, c)
    }
    if (!fx.users.owner || !fx.users.member || !fx.users.viewer || !fx.users.outsider) return
    const pr = await api(owner, 'POST', '/projects', { name: `含附件备份回归-${suffix}`, goal: '验证含附件 ZIP 备份的完整往返', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建备份包项目')) return
    fx.pid = pr.json?.id ?? ''
    for (const [user, role] of [[fx.users.member, 'member'], [fx.users.viewer, 'viewer']]) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role }), 201, `添加 ${role}`)) return
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, stages, 200, '读取阶段')) return
    fx.stageId = stages.json?.items?.[0]?.id
    if (!fx.stageId) { c.fail('缺少默认阶段'); return }
    const created = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, title: '含附件成果事项', type: 'task', ownerId: fx.users.owner.id,
      reviewerId: fx.users.owner.id, description: '成果附件随备份包往返恢复',
      acceptance: [{ text: '附件字节与 SHA-256 恢复后保持一致' }],
    })
    if (!expectStatus(c, created, 201, '创建成果事项')) return
    fx.item = created.json
    if (!expectStatus(c, await api(owner, 'PATCH', `/items/${fx.item.id}`, { status: 'doing' }), 200, '事项进入处理中')) return

    fx.firstBytes = Buffer.from('Hesio 含附件备份包正文第一版\n保留中文、换行与标点：备份 → 恢复。\n', 'utf8')
    fx.secondBytes = Buffer.concat([Buffer.from([0x00, 0xFF, 0xFE, 0x80, 0x10, 0x0A, 0x0D, 0x7B]), Buffer.from(' binary-payload-第二版 ', 'utf8'), Buffer.from([0, 1, 2, 3])])
    const first = await upload(owner, fx.item.id, { bytes: fx.firstBytes, fileName: '季度成果 报告.txt', type: 'text/plain', name: '备份包成果甲', notes: '版本一，后备查' })
    if (!expectStatus(c, first, 201, '上传第一份真实成果附件')) return
    fx.first = first.json
    const second = await upload(member, fx.item.id, { bytes: fx.secondBytes, fileName: '验收证据.png', type: 'image/png', name: '备份包成果乙', notes: '版本二，二进制数据' })
    if (!expectStatus(c, second, 201, '上传第二份真实成果附件')) return
    fx.second = second.json
    const legacy = await api(owner, 'POST', `/items/${fx.item.id}/deliverables`, { name: '旧版仅元数据交付说明', version: 'v0-meta', status: 'submitted' })
    if (!expectStatus(c, legacy, 201, '追加旧式仅元数据交付物')) return
    fx.legacy = legacy.json
    fx.oldBackupText = (await api(owner, 'GET', `/projects/${fx.pid}/backup`)).text
    const oldRows = q('SELECT deliverable_id, storage_key FROM item_deliverable_files f JOIN item_deliverables d ON d.id = f.deliverable_id WHERE d.item_id = ? ORDER BY d.created_at ASC, d.id ASC', [fx.item.id])
    fx.oldStorageKeys = oldRows.map((r) => r.storage_key)
    c.eq(fx.oldStorageKeys.length, 2, '夹具：数据库两条附件与随机存储键')

    for (const [session, label] of [[anon, '匿名下载'], [outsider, '非成员下载'], [member, 'member 下载'], [viewer, 'viewer 下载']]) {
      const denied = await getPackage(session)
      if (!expectStatus(c, denied, session === anon ? 401 : 403, `${label}含附件备份包`)) continue
      c.eq(denied.json?.error?.code, session === anon ? 'unauthorized' : 'forbidden', `${label}错误码`)
    }
    const res = await getPackage(owner)
    if (!expectStatus(c, res, 200, 'owner 下载含附件备份包')) return
    fx.packageBytes = Buffer.from(res.bytes)
    c.eq((res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), 'application/zip', 'Content-Type=application/zip')
    const disp = res.headers.get('content-disposition') || ''
    c.eq(disp, `attachment; filename="hesio-backup-package-${fx.key}.zip"`, '备份包下载文件名')
    c.eq(Number(res.headers.get('content-length')), fx.packageBytes.length, 'Content-Length 与实际 ZIP 字节一致')
    c.ok(fx.packageBytes.length > 22 && fx.packageBytes.readUInt32LE(0) === 0x04034b50, '响应为真实 ZIP（PK 本地头）')

    const entries = readZip(fx.packageBytes)
    fx.entries = entries
    const names = entries.map((e) => e.name)
    c.eq(names.length, 3, 'ZIP 恰好 3 个条目（清单 + 2 个真实附件；旧元数据交付物无条目）')
    c.ok(names.includes('backup.json'), 'ZIP 含根清单 backup.json')
    c.ok(names.includes(`attachments/${fx.first.id}.bin`), '第一份附件按旧交付物 ID 命名')
    c.ok(names.includes(`attachments/${fx.second.id}.bin`), '第二份附件按旧交付物 ID 命名')
    const firstEntry = entries.find((e) => e.name === `attachments/${fx.first.id}.bin`)
    const secondEntry = entries.find((e) => e.name === `attachments/${fx.second.id}.bin`)
    c.ok(firstEntry && sameBytes(firstEntry.data, fx.firstBytes), '第一份附件 ZIP 内容与原始字节完全一致')
    c.ok(secondEntry && sameBytes(secondEntry.data, fx.secondBytes), '第二份二进制附件 ZIP 内容与原始字节完全一致')
    const manifestEntry = entries.find((e) => e.name === 'backup.json')
    fx.manifestText = manifestEntry?.data.toString('utf8') || ''
    try { fx.manifest = JSON.parse(fx.manifestText) } catch { fx.manifest = null }
    c.ok(fx.manifest !== null, 'backup.json 是有效 JSON')
    const m = fx.manifest
    if (m) {
      expectKeys(c, m, ['format', 'version', 'exportedAt', 'exportedBy', 'project', 'summary', 'checksum', 'data'], '备份包清单顶层字段')
      c.eq(m.format, 'hesio.backup.package.v1', 'format=hesio.backup.package.v1')
      c.eq(m.version, 1, 'version=1')
      c.eq(m.exportedBy?.id, fx.users.owner.id, 'exportedBy=owner')
      c.match(String(m.checksum || ''), /^sha256:[0-9a-f]{64}$/, '清单 checksum 形如 sha256:<64 hex>')
      c.eq(m.project?.projectKey, fx.key, '清单 project.projectKey=项目 key')
      c.eq(m.summary?.deliverableFiles, 2, 'summary.deliverableFiles=2')
      c.eq(m.summary?.deliverables, 3, 'summary.deliverables=3（含旧元数据交付物）')
      c.ok(Array.isArray(m.data?.deliverableFiles) && m.data.deliverableFiles.length === 2, 'data.deliverableFiles 元数据 2 条')
      for (const [oldDeliverable, bytes, fileName, sha] of [[fx.first, fx.firstBytes, '季度成果 报告.txt', sha256(fx.firstBytes)], [fx.second, fx.secondBytes, '验收证据.png', sha256(fx.secondBytes)]]) {
        const meta = (m.data?.deliverableFiles || []).find((f) => f.deliverable_id === oldDeliverable.id)
        if (!meta) { c.fail(`清单缺少附件元数据 ${oldDeliverable.id}`); continue }
        expectKeys(c, meta, ['deliverable_id', 'original_name', 'mime_type', 'file_size', 'sha256', 'created_at'], '附件元数据字段')
        c.eq(meta.original_name, fileName, '清单保留原始文件名')
        c.eq(Number(meta.file_size), bytes.length, '清单 file_size 与真实字节一致')
        c.eq(meta.sha256, sha, '清单 sha256 与附件原文一致')
        c.eq(sha, oldDeliverable.sha256, '上传交付物 sha256 与本地计算一致')
      }
      c.ok(Array.isArray(m.data?.auditLog), '备份包包含审计日志数组（与 owner 备份范围一致）')
      c.ok(fx.manifestText.includes('从') || fx.manifestText.includes('create'), '清单包含数据与审计内容')
    }
    c.ok(!fx.manifestText.includes('storage_key'), '清单不含 storage_key 字段')
    for (const key of fx.oldStorageKeys) c.ok(Boolean(key) && !fx.manifestText.includes(key), '清单不泄露随机存储键值')
    c.ok(!fx.manifestText.includes('Hesio 含附件备份包正文第一版'), 'JSON 清单不夹带附件明文本体')
    c.ok(!JSON.stringify(m?.data?.deliverables || []).includes('storage_key'), '交付物元数据不暴露存储键')

    const again = await getPackage(owner)
    if (expectStatus(c, again, 200, '再次下载含附件备份包')) {
      const m2 = JSON.parse(readZip(again.bytes).find((e) => e.name === 'backup.json').data.toString('utf8'))
      c.eq(m2.checksum, m?.checksum, '连续备份的数据校验和稳定')
    }
    const old = await api(owner, 'GET', `/projects/${fx.pid}/backup`)
    if (expectStatus(c, old, 200, '旧 JSON 备份仍可下载')) {
      c.eq(old.json?.data?.deliverableFiles, undefined, '旧 JSON 备份不新增 deliverableFiles（不夹带附件本体）')
      c.ok(!old.text.includes(fx.oldStorageKeys[0]), '旧 JSON 备份不泄露随机存储键')
    }
    c.note(`项目 ${fx.key}：2 个真实附件（${fx.firstBytes.length} + ${fx.secondBytes.length} 字节）+ 1 个旧元数据交付物；备份包 ${fx.packageBytes.length} 字节，ZIP 条目 [${names.join(', ')}]`)
  })

  await runCheck(G, 'BP-02', '含附件备份包经 HTTP 恢复为新项目：原/新 ID 和随机键全部重映射，两个附件逐字节可下载、旧元数据交付物仍无文件；旧 JSON 恢复路径不创建附件', async (c) => {
    if (!fx.packageBytes || !fx.manifest) { c.fail('缺少 BP-01 备份包夹具'); return }
    const restorerUser = await register(restorer, 'restorer', '备份包恢复员', c)
    fx.restorerId = restorerUser?.id || ''
    if (!fx.restorerId) return
    const res = await postPackage(restorer, fx.packageBytes)
    if (!expectStatus(c, res, 201, 'POST /projects/restore-package')) { c.note(`响应：${(res.text || '').slice(0, 300)}`); return }
    c.eq((res.headers.get('content-type') || '').includes('application/json'), true, '恢复接口返回 application/json')
    expectKeys(c, res.json, ['project', 'restore'], '恢复响应顶层字段')
    const project = res.json?.project
    const info = res.json?.restore
    fx.restored = res.json
    fx.newId = project?.id || ''
    c.ok(Boolean(fx.newId) && fx.newId !== fx.pid, '创建了全新的项目 id')
    c.ok(project?.key !== fx.key, '恢复后的项目 key 与原 key 不同')
    const restoredRoleById = Object.fromEntries((project?.members || []).map((m) => [m?.user?.id, m?.role]))
    c.eq(restoredRoleById[fx.restorerId], 'owner', '恢复操作者成为新项目 owner')
    c.eq(restoredRoleById[fx.users.owner.id], 'member', '原 owner 按用户名映射后保留为 member')
    c.eq(restoredRoleById[fx.users.viewer.id], 'viewer', '原 viewer 保持 viewer')
    c.eq(info?.backupPackage, true, 'restore.backupPackage=true')
    c.eq(info?.sourceProjectId, fx.pid, 'restore.sourceProjectId 指向原项目')
    c.eq(info?.checksum, fx.manifest.checksum, 'restore.checksum=清单 checksum')
    c.eq(info?.aiSettingsRestored, false, '不恢复 AI 设置与凭证')
    expectKeys(c, info?.restored, ['stages', 'members', 'projectAgents', 'agentDelegations', 'items', 'acceptance', 'deliverables', 'deliverableFiles', 'dependencies', 'discussions', 'messages', 'changeRequests', 'changeRequestItems', 'contributionRows', 'canvasNodes', 'resources', 'resourceLinks', 'departments', 'departmentMembers', 'departmentUndertakings', 'departmentAssignments'], 'restore.restored 计数键')
    c.eq(info?.restored?.items, 1, '恢复 1 个事项')
    c.eq(info?.restored?.deliverables, 3, '恢复 3 个交付物（2 个真实附件 + 1 个旧元数据）')
    c.eq(info?.restored?.deliverableFiles, 2, '恢复 2 个成果附件文件')
    c.eq(info?.restored?.departments, 0, '原项目无部门时恢复计数为 0')

    const detail = await api(restorer, 'GET', `/projects/${fx.newId}`)
    if (!expectStatus(c, detail, 200, '恢复员读取新项目详情')) return
    c.ok(detail.json?.name === `含附件备份回归-${suffix}` || String(detail.json?.name || '').includes('含附件备份回归-'), '新项目沿用来源名称')
    const list = await api(restorer, 'GET', `/items?project=${fx.newId}&page=1&pageSize=100`)
    if (!expectStatus(c, list, 200, '列出恢复后的事项')) return
    const items = list.json?.items || []
    c.eq(items.length, 1, '恢复后仅 1 个事项')
    const newItem = items.find((it) => it.title === '含附件成果事项')
    c.ok(Boolean(newItem) && newItem.id !== fx.item.id, '恢复事项 id 已重映射且标题不变')
    if (!newItem) return
    const itemDetail = await api(restorer, 'GET', `/items/${newItem.id}`)
    if (!expectStatus(c, itemDetail, 200, '读取恢复后事项详情')) return
    const deliverables = itemDetail.json?.deliverables || []
    c.eq(deliverables.length, 3, '恢复后事项保留 3 个交付物版本')
    const newFirst = deliverables.find((d) => d.sha256 === sha256(fx.firstBytes) && d.version === fx.first.version)
    const newSecond = deliverables.find((d) => d.sha256 === sha256(fx.secondBytes) && d.version === fx.second.version)
    const newLegacy = deliverables.find((d) => d.name === '旧版仅元数据交付说明')
    c.ok(Boolean(newFirst) && newFirst.id !== fx.first.id, '第一份附件交付物得到新 id')
    c.ok(Boolean(newSecond) && newSecond.id !== fx.second.id, '第二份附件交付物得到新 id')
    c.ok(Boolean(newLegacy) && newLegacy.hasFile === false, '旧元数据交付物仍无文件')
    if (newFirst) {
      c.eq(newFirst.hasFile, true, '恢复后第一份 hasFile=true')
      c.eq(newFirst.fileName, '季度成果 报告.txt', '恢复后保留原始中文文件名')
      c.eq(Number(newFirst.fileSize), fx.firstBytes.length, '恢复后第一份 fileSize 精确')
      c.eq(newFirst.sha256, sha256(fx.firstBytes), '恢复后第一份 sha256 与原文一致')
      c.eq(newFirst.id.startsWith('del_'), true, '恢复后交付物 id 使用 del_ 新主键')
      const dl = await downloadDeliverable(restorer, newFirst.id)
      if (expectStatus(c, dl, 200, '恢复后下载第一份附件')) {
        c.ok(sameBytes(dl.bytes, fx.firstBytes), '恢复后下载第一份附件逐字节一致')
        c.ok((dl.headers.get('content-disposition') || '').startsWith('attachment'), '恢复后的附件仍强制 attachment 下载')
      }
    }
    if (newSecond) {
      c.eq(newSecond.hasFile, true, '恢复后第二份 hasFile=true')
      c.eq(newSecond.fileName, '验收证据.png', '恢复后保留第二份原始文件名')
      c.eq(Number(newSecond.fileSize), fx.secondBytes.length, '恢复后第二份 fileSize 精确')
      c.eq(newSecond.sha256, sha256(fx.secondBytes), '恢复后第二份 sha256 与原文一致')
      const dlViewer = await downloadDeliverable(viewer, newSecond.id)
      if (expectStatus(c, dlViewer, 200, '原 viewer 按用户名映射为恢复后只读成员，可下载第二份附件')) {
        c.ok(sameBytes(dlViewer.bytes, fx.secondBytes), '原 viewer 恢复后下载第二份附件逐字节一致')
      }
      const dlOutsider = await downloadDeliverable(outsider, newSecond.id)
      c.eq(dlOutsider.status, 404, '原 outsider 不被映射为恢复后成员，附件下载不泄露存在性（404）')
    }
    if (newLegacy) {
      const dl = await downloadDeliverable(restorer, newLegacy.id)
      c.eq(dl.status, 404, '旧元数据交付物恢复后仍无附件可下载')
    }

    if (dbName) {
      const rows = q('SELECT f.deliverable_id, f.original_name, f.file_size, f.sha256, f.storage_key FROM item_deliverable_files f JOIN item_deliverables d ON d.id = f.deliverable_id JOIN items i ON i.id = d.item_id WHERE i.project_id = ? ORDER BY f.original_name ASC', [fx.newId])
      c.eq(rows.length, 2, 'DB：新项目有 2 条附件记录')
      for (const row of rows) {
        c.ok(row.storage_key && !fx.oldStorageKeys.includes(row.storage_key), `DB：${row.original_name} 随机存储键已重新生成`)
        c.ok(!String(row.storage_key).includes(row.original_name), 'DB：存储键不包含用户文件名')
        if (filesDir) {
          const stored = path.join(filesDir, 'deliverables', row.storage_key)
          c.ok(existsSync(stored), `DB：${row.original_name} 的真实文件已写入存储目录`)
          const expected = row.sha256 === sha256(fx.secondBytes) ? fx.secondBytes : fx.firstBytes
          try {
            const { readFileSync } = await import('node:fs')
            c.ok(sameBytes(readFileSync(stored), expected), `DB：${row.original_name} 存储文件与恢复后下载一致`)
          } catch (e) { c.fail(`读取恢复后存储文件失败：${e.message}`) }
        }
      }
      const oldRows = q('SELECT f.storage_key FROM item_deliverable_files f JOIN item_deliverables d ON d.id = f.deliverable_id WHERE d.item_id = ?', [fx.item.id])
      c.eq(oldRows.length, 2, 'DB：原项目附件记录不变')
      c.ok(oldRows.every((r) => fx.oldStorageKeys.includes(r.storage_key)), 'DB：原项目存储键未被覆盖')
      const audit = q("SELECT action, detail FROM audit_log WHERE project_id = ? ORDER BY created_at, id", [fx.newId])
      c.eq(audit.length, 1, 'DB：新项目仅有一条恢复 create 审计')
      c.ok(String(audit[0]?.detail || '').includes('含附件备份包'), 'DB：恢复审计注明来自含附件备份包')
      const sourceAudit = q("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type = 'project' AND action = 'create' AND detail LIKE '%含附件备份包恢复项目%'", [fx.pid])
      c.eq(Number(sourceAudit[0]?.n), 0, 'DB：原项目没有恢复来源的审计')
    }

    const again = await getPackage(owner)
    if (expectStatus(c, again, 200, '恢复后再次下载原项目备份包')) {
      const m2 = JSON.parse(readZip(again.bytes).find((e) => e.name === 'backup.json').data.toString('utf8'))
      c.eq(m2.checksum, fx.manifest.checksum, '恢复后原项目数据 checksum 不变（源项目未被改动）')
    }

    // 旧 JSON 备份仍按原路径恢复：只带交付物元数据、附件计数为 0，绝不凭空生成附件。
    const legacyRes = await postJsonRaw(restorer, fx.oldBackupText)
    if (!expectStatus(c, legacyRes, 201, '旧 JSON 备份仍可恢复（向后兼容）')) return
    const legacyInfo = legacyRes.json?.restore
    const legacyProject = legacyRes.json?.project
    c.eq(legacyInfo?.backupPackage, false, '旧 JSON 恢复 backupPackage=false')
    c.eq(legacyInfo?.restored?.deliverableFiles, 0, '旧 JSON 恢复不创建成果附件文件')
    c.eq(legacyInfo?.restored?.deliverables, 3, '旧 JSON 恢复保留全部 3 个交付物元数据')
    const legacyList = await api(restorer, 'GET', `/items?project=${legacyProject.id}&page=1&pageSize=100`)
    const legacyItem = (legacyList.json?.items || []).find((it) => it.title === '含附件成果事项')
    if (legacyItem) {
      const ld = await api(restorer, 'GET', `/items/${legacyItem.id}`)
      const dels = ld.json?.deliverables || []
      c.eq(dels.length, 3, '旧 JSON 恢复后交付物版本保留')
      c.ok(dels.every((d) => d.hasFile === false), '旧 JSON 恢复后所有交付物 hasFile=false（不伪造附件）')
    }
    c.note(`恢复新项目 ${project?.key}：事项 ${fx.item.id.slice(0, 10)}…→${newItem.id.slice(0, 10)}…，交付物 dlv→dlv 全部重映射，2 个附件逐字节校验通过；旧 JSON 路径 restored.deliverableFiles=0`)
  })

  await runCheck(G, 'BP-03', '含附件备份包拒绝样本：匿名/空体/伪 ZIP/重复缺清单/未知目录越界条目/篡改清单/缺附件/多余附件/附件哈希不符均 400；晚期失败事务回滚、无新项目、无孤儿文件', async (c) => {
    if (!fx.packageBytes || !fx.manifest || !fx.restorerId) { c.fail('缺少 BP-01/BP-02 夹具'); return }
    const beforeProjects = dbName ? Number(q('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?', [fx.restorerId])[0]?.n ?? -1) : -1
    const beforeDeliverables = dbName ? Number(q('SELECT COUNT(*) AS n FROM item_deliverables')[0]?.n ?? -1) : -1
    const beforeFiles = dbName ? Number(q('SELECT COUNT(*) AS n FROM item_deliverable_files')[0]?.n ?? -1) : -1
    const beforeStored = storedFileCount()
    const entries = fx.entries
    const manifestEntry = entries.find((e) => e.name === 'backup.json')
    const attachmentEntries = entries.filter((e) => e.name.startsWith('attachments/'))
    const patchedManifest = (fn) => {
      const copy = JSON.parse(fx.manifestText)
      fn(copy)
      return { name: 'backup.json', data: Buffer.from(JSON.stringify(copy), 'utf8') }
    }
    const checkStill = (label) => {
      if (!dbName) return
      c.eq(Number(q('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?', [fx.restorerId])[0]?.n ?? -1), beforeProjects, `${label}后恢复员项目数不变`)
      c.eq(Number(q('SELECT COUNT(*) AS n FROM item_deliverables')[0]?.n ?? -1), beforeDeliverables, `${label}后交付物总数不变`)
      c.eq(Number(q('SELECT COUNT(*) AS n FROM item_deliverable_files')[0]?.n ?? -1), beforeFiles, `${label}后附件记录总数不变`)
      if (filesDir) c.eq(storedFileCount(), beforeStored, `${label}后存储目录无孤儿文件`)
    }
    const reject = async (label, bytes, code = 'invalid_backup', status = 400) => {
      const res = await postPackage(restorer, bytes)
      const ok = expectError(c, res, status, code, label)
      return ok ? res : null
    }

    expectError(c, await postPackage(anon, fx.packageBytes), 401, 'unauthorized', '匿名恢复含附件备份包')
    await reject('空请求体', Buffer.alloc(0))
    const garbage = await reject('非 ZIP 垃圾字节（无 PK 签名）', Buffer.from('this is not a zip file', 'utf8'))
    if (garbage) c.ok(String(garbage.json?.error?.message || '').length > 0, '垃圾字节拒绝返回可读错误消息')
    await reject('把普通 JSON 备份当 ZIP 恢复', Buffer.from(fx.oldBackupText, 'utf8'))
    const onlyGarbageZip = makeZip([{ name: 'notes.txt', data: 'hello' }])
    await reject('ZIP 缺少 backup.json', onlyGarbageZip)
    await reject('ZIP 清单不是 JSON', makeZip([{ name: 'backup.json', data: '<?xml?>' }, ...attachmentEntries]))
    await reject('ZIP 清单重复 backup.json', makeZip([manifestEntry, manifestEntry, ...attachmentEntries]))
    await reject('ZIP 含未知条目', makeZip([manifestEntry, ...attachmentEntries, { name: 'evil.sh', data: 'echo bad' }]))
    await reject('ZIP 含目录条目', makeZip([manifestEntry, ...attachmentEntries, { name: 'attachments/', data: Buffer.alloc(0) }]))
    await reject('ZIP 附件路径穿越', makeZip([manifestEntry, ...attachmentEntries, { name: 'attachments/../evil.bin', data: Buffer.from('x') }]))
    await reject('ZIP 附件文件名非法字符', makeZip([manifestEntry, ...attachmentEntries, { name: 'attachments/bad name!.bin', data: Buffer.from('x') }]))
    const wrongFormat = await reject('ZIP 清单 format 不是 package 格式', makeZip([patchedManifest((m) => { m.format = 'hesio.backup.v1' }), ...attachmentEntries]))
    if (wrongFormat) c.ok(String(wrongFormat.json?.error?.message || '').includes('不支持的备份包格式'), '错误 format 消息指出备份包格式')
    await reject('ZIP 清单 version=2', makeZip([patchedManifest((m) => { m.version = 2 }), ...attachmentEntries]))
    const tampered = await reject('ZIP 清单 data 被篡改（checksum 不变）', makeZip([patchedManifest((m) => { m.data.items[0].title = '被篡改的事项' }), ...attachmentEntries]))
    if (tampered) c.ok(String(tampered.json?.error?.message || '').includes('备份包校验失败'), '清单篡改错误消息指出校验失败')
    await reject('ZIP 清单 checksum 伪造', makeZip([patchedManifest((m) => { m.checksum = `sha256:${'0'.repeat(64)}` }), ...attachmentEntries]))
    await reject('ZIP 清单缺少 deliverableFiles 数组', makeZip([patchedManifest((m) => { delete m.data.deliverableFiles }), ...attachmentEntries]))
    const missing = await reject('ZIP 缺少一个附件文件', makeZip([manifestEntry, attachmentEntries[0]]))
    if (missing) c.ok(/缺少附件文件|缺少附件元数据|附件/.test(String(missing.json?.error?.message || '')), '缺附件错误消息可读')
    const extra = await reject('ZIP 含未在清单登记的额外附件', makeZip([manifestEntry, ...attachmentEntries, { name: `attachments/${fx.legacy.id}.bin`, data: Buffer.from('unregistered') }]))
    if (extra) c.ok(String(extra.json?.error?.message || '').includes('未在清单登记'), '未登记附件错误消息明确')
    checkStill('未登记附件拒绝')

    const badAttachment = attachmentEntries.map((e) => e.name.endsWith(`${fx.second.id}.bin`) ? { ...e, data: Buffer.from(e.data) } : e)
    const target = badAttachment.find((e) => e.name.endsWith(`${fx.second.id}.bin`))
    if (target) target.data[target.data.length - 1] ^= 0xFF
    const badHash = await reject('ZIP 中第二份附件字节被改动（清单 checksum 合法）', makeZip([manifestEntry, ...badAttachment]))
    if (badHash) c.ok(String(badHash.json?.error?.message || '').includes('校验和不匹配'), '附件哈希不符错误消息明确')
    checkStill('附件哈希不符的晚期失败')

    // 20 MB 单附件上限：额外未登记附件在读包阶段先触发 413，且不产生任何业务数据。
    const tooLarge = Buffer.alloc(20 * 1024 * 1024 + 1, 0x42)
    const tooLargeRes = await postPackage(restorer, makeZip([manifestEntry, ...attachmentEntries, { name: `attachments/${fx.legacy.id}.bin`, data: tooLarge }]))
    expectError(c, tooLargeRes, 413, 'package_too_large', 'ZIP 中单个附件超过 20 MB')
    checkStill('超限附件拒绝')
    c.eq(beforeProjects, 2, '夹具：恢复员已有 2 个恢复出来的项目（含附件备份包 + 旧 JSON 各一个）')
    c.note(`拒绝样本 ${15} 项；晚期失败（缺失/未登记/哈希不符）后数据库计数 ${beforeDeliverables}/${beforeFiles}、存储目录 ${beforeStored} 个文件均保持不变`)
  })
}
