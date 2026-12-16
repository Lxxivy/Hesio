import { api, archiveWithCloseout, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = '项目日历导出（第 7 轮）'

/** RFC 5545 TEXT escaping，用于计算断言期望值。 */
function esc(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

function unfold(text) {
  return text.replace(/\r\n[ \t]/g, '')
}

function eventBlocks(text) {
  return [...text.matchAll(/BEGIN:VEVENT\r\n([\s\S]*?)END:VEVENT\r\n/g)].map((m) => m[0])
}

/**
 * CAL-01（真实 Spring Boot + MySQL）：项目日历 .ics 导出是合法的 RFC 5545 文本；
 * 只包含有合法截止日期的未取消事项，日期和状态正确，文本转义与 UTF-8 折行不破坏内容。
 */
export async function runCalendarChecks() {
  const fx = { pid: '', key: '', ownerId: '', longId: '', specialId: '', doneId: '', cancelledId: '', noDueId: '' }
  const owner = makeSession('calOwner')
  const member = makeSession('calMember')
  const viewer = makeSession('calViewer')
  const outsider = makeSession('calOutsider')
  const anon = makeSession('calAnon')

  await runCheck(G, 'CAL-01', '项目日历 .ics：RFC 5545 转义/折行、截止日次日 DTEND、未取消与有截止日过滤、全部与开放范围', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
    fx.key = `CL${rnd}`
    const users = {}
    for (const [name, session, key] of [['owner', owner, 'o'], ['member', member, 'm'], ['viewer', viewer, 'v'], ['outsider', outsider, 'x']]) {
      const res = await api(session, 'POST', '/auth/register', {
        username: `e2e_cal_${token}_${key}`, name: `日历经办-${name}-${suffix}`, password: 'Calendar@12345', email: `cal_${key}_${token}@e2e.local`,
      })
      if (!expectStatus(c, res, 201, `注册日历 ${name}`)) return
      users[name] = res.json?.user
      if (!users[name]?.id) { c.fail(`注册 ${name} 未返回 id`); return }
    }
    fx.ownerId = users.owner.id
    const projectName = `日历, 导出; 测试-${suffix}`
    const pr = await api(owner, 'POST', '/projects', { name: projectName, goal: '验证项目截止日期日历导出与权限边界', key: fx.key })
    if (!expectStatus(c, pr, 201, '创建日历导出项目')) return
    fx.pid = pr.json?.id
    if (!fx.pid) { c.fail('创建项目未返回 id'); return }
    for (const role of ['member', 'viewer']) {
      if (!expectStatus(c, await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: users[role].id, role }), 201, `添加 ${role}`)) return
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    if (!expectStatus(c, stages, 200, '读取项目阶段')) return
    const stageId = stages.json?.items?.[0]?.id
    const stageName = stages.json?.items?.[0]?.name
    if (!stageId) { c.fail('项目缺少默认阶段'); return }
    const create = async (label, payload) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId, ownerId: fx.ownerId, type: 'task', acceptance: [{ text: '验证日历导出字段齐全' }], ...payload,
      })
      if (!expectStatus(c, res, 201, `创建事项：${label}`)) return null
      return res.json
    }

    const specialTitle = '修复, 导出; 路线图 \\ 季度'
    const specialDesc = '第一行, 含分号; 反斜杠\\\n第二行：确认"引号"与普通文本'
    const special = await create('特殊字符事项', { title: specialTitle, description: specialDesc, dueDate: '2027-03-15' })
    if (!special) return
    fx.specialId = special.id
    const longTitle = `里程碑：跨团队发布准备、回归验证与发布说明——${'长标题折行验证'.repeat(4)}`
    const longDesc = `这是一段用于测试 UTF-8 折行的较长说明。${'每一字都可能跨过七十五字节边界。'.repeat(3)}`
    const longItem = await create('长标题里程碑', { title: longTitle, description: longDesc, type: 'milestone', status: 'doing', dueDate: '2027-02-01' })
    if (!longItem) return
    fx.longId = longItem.id
    const doneItem = await create('已完成事项', { title: `已完成但仍显示在全部日历-${suffix}`, status: 'done', dueDate: '2028-02-29' })
    if (!doneItem) return
    fx.doneId = doneItem.id
    const cancelledItem = await create('取消事项', { title: `已取消不应出现在日历-${suffix}`, dueDate: '2027-01-01' })
    if (!cancelledItem) return
    fx.cancelledId = cancelledItem.id
    if (!expectStatus(c, await api(owner, 'POST', `/items/${cancelledItem.id}/cancel`, { reason: '验证取消事项不进入日历导出', downstreamAction: 'detach' }), 200, '取消事项夹具')) return
    const noDue = await create('无截止日期事项', { title: `没有截止日期不应出现在日历-${suffix}` })
    if (!noDue) return
    fx.noDueId = noDue.id

    const res = await api(owner, 'GET', `/projects/${fx.pid}/calendar.ics`)
    if (!expectStatus(c, res, 200, 'owner 导出项目日历')) return
    const text = res.text
    const unfolded = unfold(text)
    c.ok(String(res.headers.get('content-type') || '').toLowerCase().startsWith('text/calendar'), 'Content-Type 为 text/calendar')
    c.ok(String(res.headers.get('content-type') || '').toLowerCase().includes('charset=utf-8'), 'Content-Type 声明 UTF-8 字符集')
    c.eq(res.headers.get('content-disposition'), `attachment; filename="hesio-calendar-${fx.key}.ics"`, 'Content-Disposition 使用项目 key 的 .ics 附件文件名')
    c.eq(res.headers.get('cache-control'), 'no-store', '日历响应禁止缓存')
    c.ok(text.startsWith('BEGIN:VCALENDAR\r\n') && text.endsWith('END:VCALENDAR\r\n'), '以 BEGIN:VCALENDAR 开头、END:VCALENDAR + CRLF 结尾')
    c.ok(!text.replace(/\r\n/g, '').includes('\n') && !text.replace(/\r\n/g, '').includes('\r'), '所有换行都是 RFC 5545 CRLF')
    for (const line of ['VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'PRODID:-//Hesio//Project Calendar//ZH-CN']) {
      c.ok(unfolded.includes(`${line}\r\n`), `日历包含 ${line}`)
    }
    c.ok(unfolded.includes(`X-WR-CALNAME:${esc(projectName)}\r\n`), '日历名称取项目名且转义逗号/分号')
    c.eq((text.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, '默认 all：只导出 3 个有截止日期且未取消的事项')
    c.eq((text.match(/END:VEVENT\r\n/g) || []).length, 3, 'VEVENT 成对闭合')
    c.ok(!unfolded.includes(cancelledItem.code) && !unfolded.includes('已取消不应出现在日历'), '已取消事项不进入日历')
    c.ok(!unfolded.includes(noDue.code) && !unfolded.includes('没有截止日期不应出现在日历'), '无截止日期事项不进入日历')

    const blocks = eventBlocks(text)
    const specialBlock = blocks.find((b) => unfold(b).includes(`X-HESIO-STATUS:todo`))
    if (!specialBlock) { c.fail('未找到 todo 日历事件'); return }
    const su = unfold(specialBlock)
    c.ok(su.includes(`UID:hesio-item-${special.id}@hesio.local\r\n`), 'UID 使用稳定的事项 id')
    c.ok(/DTSTAMP:\d{8}T\d{6}Z\r\n/.test(su), 'DTSTAMP 是 UTC 时间戳')
    c.ok(su.includes('DTSTART;VALUE=DATE:20270315\r\n') && su.includes('DTEND;VALUE=DATE:20270316\r\n'), '截止日作为全天 DTSTART，DTEND 为次日（RFC 全天事件结束日不包含）')
    c.ok(su.includes(`SUMMARY:${esc(`${special.code} · ${specialTitle}`)}\r\n`), 'SUMMARY 转义逗号、分号、反斜杠')
    c.ok(su.includes(`DESCRIPTION:${esc(`状态：待办\n类型：任务\n负责人：${users.owner.name}\n阶段：${stageName}\n\n${specialDesc}`)}\r\n`), 'DESCRIPTION 包含状态/类型/负责人/阶段并转义换行及符号')
    c.ok(su.includes('X-HESIO-STATUS:todo\r\n') && su.includes('STATUS:CONFIRMED\r\n'), '待办事件状态字段正确')

    const longBlock = blocks.find((b) => unfold(b).includes(`UID:hesio-item-${longItem.id}@hesio.local`))
    if (!longBlock) { c.fail('未找到里程碑日历事件'); return }
    const lu = unfold(longBlock)
    c.ok(lu.includes('DTSTART;VALUE=DATE:20270201\r\n') && lu.includes('DTEND;VALUE=DATE:20270202\r\n'), '里程碑按截止日全天事件导出')
    c.ok(lu.includes(`SUMMARY:${esc(`${longItem.code} · ${longTitle}`)}\r\n`), '长中文标题折行后展开与原文一致')
    c.ok(lu.includes(`DESCRIPTION:${esc(`状态：进行中\n类型：里程碑\n负责人：${users.owner.name}\n阶段：${stageName}\n\n${longDesc}`)}\r\n`), '长中文描述折行后展开与原文一致')
    c.ok(lu.includes('X-HESIO-STATUS:doing\r\n'), '进行中的里程碑状态正确')

    const doneBlock = blocks.find((b) => unfold(b).includes(`UID:hesio-item-${doneItem.id}@hesio.local`))
    c.ok(Boolean(doneBlock), '全部范围包含已完成且未取消的事项')
    if (doneBlock) {
      const du = unfold(doneBlock)
      c.ok(du.includes('X-HESIO-STATUS:done\r\n'), '已完成事件保留 done 状态标记')
      c.ok(du.includes('DTSTART;VALUE=DATE:20280229\r\n') && du.includes('DTEND;VALUE=DATE:20280301\r\n'), '闰日全天事件 DTEND 正确跨到 3 月 1 日')
    }

    const ordered = blocks.map((b) => /DTSTART;VALUE=DATE:(\d{8})/.exec(unfold(b))?.[1] || '')
    c.ok(ordered.join(',') === '20270201,20270315,20280229', `事件按截止日期升序（实际 ${ordered.join(',')}）`)
    const rawLines = text.split('\r\n').filter((line) => line.length > 0)
    c.ok(rawLines.every((line) => Buffer.byteLength(line, 'utf8') <= 75), '每个物理行（UTF-8 字节）不超过 RFC 5545 的 75 字节')
    c.ok(rawLines.some((line) => line.startsWith(' ')), '长中文/描述实际产生续行')
    c.ok(rawLines.every((line) => !line.includes('\uFFFD') && Buffer.from(line, 'utf8').toString('utf8') === line), '折行没有切碎 UTF-8 码点')

    const open = await api(owner, 'GET', `/projects/${fx.pid}/calendar.ics?scope=open`)
    if (!expectStatus(c, open, 200, 'owner 导出仅开放范围日历')) return
    c.eq((open.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 2, 'scope=open：排除已完成事项，保留 todo/doing 共 2 个')
    c.ok(!unfold(open.text).includes(doneItem.code) && unfold(open.text).includes(special.code), 'scope=open 不含已完成、保留未完成')
    const allUpper = await api(member, 'GET', `/projects/${fx.pid}/calendar.ics?scope=ALL`)
    if (expectStatus(c, allUpper, 200, 'member 使用大写 scope=ALL 导出')) {
      c.eq((allUpper.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, 'scope 大小写不敏感')
    }
    c.note(`项目 ${fx.pid}（${fx.key}）：3 个事件来自待办特殊字符、进行中长标题里程碑、已完成闰日事项；取消/无截止日各 1 个被排除；物理行 ≤75 字节且有续行；scope=open 返回 2 个`)
  })

  await runCheck(G, 'CAL-02', '项目日历访问边界：匿名/非成员拒绝，成员与只读成员可读，跨项目隔离，非法范围 400，归档只读仍可导出，空项目无事件', async (c) => {
    if (!fx.pid) { c.fail('CAL-01 未建立项目夹具'); return }
    const path = `/projects/${fx.pid}/calendar.ics`
    expectError(c, await api(anon, 'GET', path), 401, 'unauthorized', '匿名导出日历')
    expectError(c, await api(outsider, 'GET', path), 403, 'forbidden', '非项目成员导出日历')
    for (const [label, session] of [['member', member], ['viewer', viewer]]) {
      const res = await api(session, 'GET', path)
      if (!expectStatus(c, res, 200, `${label} 可读项目日历`)) continue
      c.ok(unfold(res.text).includes(`UID:hesio-item-${fx.specialId}@hesio.local`), `${label} 的日历包含项目事项`)
      c.eq((res.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, `${label} 的日历与 owner 同范围`)
    }
    const bad = await api(owner, 'GET', `${path}?scope=week`)
    if (expectError(c, bad, 400, 'validation_error', '非法日历范围')) {
      c.ok(String(bad.json?.error?.message || '').includes('不支持的日历范围'), '非法范围错误信息说明仅支持 all/open')
    }
    expectError(c, await api(owner, 'GET', '/projects/CL-NOT-EXIST/calendar.ics'), 404, 'not_found', '不存在的项目不能导出日历')
    const second = await api(owner, 'POST', '/projects', { name: `空日历项目-${Date.now()}`, goal: '空项目导出只有 VCALENDAR 外壳', key: `CE${Math.random().toString(36).slice(2, 6).toUpperCase()}${String(Date.now()).slice(-4)}` })
    if (expectStatus(c, second, 201, '创建空日历项目')) {
      const emptyRes = await api(owner, 'GET', `/projects/${second.json?.id}/calendar.ics`)
      if (expectStatus(c, emptyRes, 200, '导出空项目日历')) {
        c.ok(emptyRes.text.startsWith('BEGIN:VCALENDAR\r\n') && emptyRes.text.endsWith('END:VCALENDAR\r\n'), '空项目仍返回完整 VCALENDAR 外壳')
        c.eq((emptyRes.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 0, '空项目没有任何 VEVENT')
        c.ok(unfold(emptyRes.text).includes(`X-WR-CALNAME:${esc(second.json?.name || '')}\r\n`), '空项目日历名称仍取项目名')
      }
    }
    // 归档后所有成员仍可导出只读日历（不改任何数据）。
    const beforeArchive = await api(owner, 'GET', path)
    const archived = await archiveWithCloseout(owner, fx.pid)
    expectStatus(c, archived, 200, '归档日历夹具项目')
    const afterArchive = await api(viewer, 'GET', path)
    if (expectStatus(c, afterArchive, 200, '归档后只读成员仍可导出日历')) {
      c.eq((afterArchive.text.match(/BEGIN:VEVENT\r\n/g) || []).length, 3, '归档后仍可导出 3 个事件')
      c.ok(unfold(afterArchive.text).includes(`UID:hesio-item-${fx.doneId}@hesio.local`), '归档后日历保留已完成事项')
      c.eq(unfold(afterArchive.text).replace(/^DTSTAMP:.*\r\n/gm, '').replace(/^UID:.*\r\n/gm, '').length > 0, true, '归档后日历正文非空')
    }
    c.ok(beforeArchive.status === 200, '归档前 owner 基线导出成功')
    c.note(`匿名 401 / 外部账号 403 / member 与 viewer 200 / 非法 scope 400 / 不存在项目 404；归档后 viewer 仍可读 3 个事件；新建空项目仅 VCALENDAR 外壳`)
  })
}
