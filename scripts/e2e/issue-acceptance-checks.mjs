// 第 12 轮第一批契约检查：一等「问题」类型、验收条件整单维护与 AI 问题建议。
// 只走真实 HTTP；AI 部分使用本地 OpenAI 兼容 stub，不连接外网、不消耗真实额度。
import http from 'node:http'
import {
  api, detailOf, expectError, expectStatus, makeSession, runCheck,
} from './harness.mjs'

const G = '问题类型与验收条件（第 12 轮）'

function startIssueStub() {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(raw) } catch { /* 测试断言会报告 */ }
      calls.push({ url: req.url, body })
      const proposals = [{
        title: '修复低端安卓机登录闪退',
        description: '部分低端安卓机在登录页提交凭证后应用闪退，需要定位并修复。',
        type: 'issue',
        acceptance: ['复现步骤与受影响机型已记录', '修复后登录不再闪退并有回归记录'],
        suggestedOwner: 'R12问题验证员',
        dueDate: '2027-10-15',
        confidence: 92,
        rationale: '讨论中明确描述了登录闪退现象',
      }]
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({ proposals }) } }],
        usage: { prompt_tokens: 310, completion_tokens: 96 },
      }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }))
  })
}

export async function runIssueAcceptanceChecks() {
  const suffix = String(Date.now()).slice(-6)
  const key = `RI${suffix}`
  const owner = makeSession('r12-owner')
  const member = makeSession('r12-member')
  const viewer = makeSession('r12-viewer')
  const world = {
    ownerId: '', memberId: '', viewerId: '', pid: '', stageId: '',
    issue: null, title: `登录页异常退出问题-${suffix}`,
  }

  const register = async (session, code, name) => {
    const res = await api(session, 'POST', '/auth/register', {
      username: `e2e_r12_${code}_${suffix}`, name, password: 'R12Check@12345',
    })
    if (res.status !== 201) throw new Error(`注册 ${code} 失败 HTTP ${res.status} ${res.text.slice(0, 240)}`)
    session.user = res.json?.user
    return res.json?.user?.id
  }

  async function ensureWorld() {
    if (world.pid) return world
    world.ownerId = await register(owner, 'o', 'R12负责人')
    world.memberId = await register(member, 'm', 'R12协作成员')
    world.viewerId = await register(viewer, 'v', 'R12只读访客')
    const project = await api(owner, 'POST', '/projects', {
      name: `R12问题与验收-${suffix}`, goal: '验证问题类型与验收条件整单维护', key,
    })
    if (project.status !== 201) throw new Error(`创建项目失败 HTTP ${project.status} ${project.text.slice(0, 240)}`)
    world.pid = project.json.id
    for (const [id, role] of [[world.memberId, 'member'], [world.viewerId, 'viewer']]) {
      const added = await api(owner, 'POST', `/projects/${world.pid}/members`, { userId: id, role })
      if (added.status !== 201) throw new Error(`加入 ${role} 失败 HTTP ${added.status} ${added.text.slice(0, 200)}`)
    }
    const stages = await api(owner, 'GET', `/projects/${world.pid}/stages`)
    world.stageId = stages.json?.items?.[0]?.id
    if (!world.stageId) throw new Error(`缺少默认阶段 HTTP ${stages.status}`)
    const issue = await api(owner, 'POST', '/items', {
      projectId: world.pid, stageId: world.stageId, type: 'issue', status: 'todo',
      title: world.title, description: '低端安卓机点击登录后闪退，需要排查。',
      ownerId: world.ownerId, reviewerId: world.memberId, dueDate: '2027-09-30',
      acceptance: [{ text: '复现步骤清楚' }, { text: '达到验收标准' }],
    })
    if (issue.status !== 201) throw new Error(`创建问题事项失败 HTTP ${issue.status} ${issue.text.slice(0, 240)}`)
    world.issue = issue.json?.item ?? issue.json
    return world
  }

  async function createItem(title, type = 'issue', acceptance = [{ text: '基线验收条件' }]) {
    const res = await api(owner, 'POST', '/items', {
      projectId: world.pid, stageId: world.stageId, type, status: 'todo', title,
      ownerId: world.ownerId, reviewerId: world.memberId, dueDate: '2027-10-20', acceptance,
    })
    if (res.status !== 201) throw new Error(`创建 ${type} 事项失败 HTTP ${res.status} ${res.text.slice(0, 240)}`)
    return res.json?.item ?? res.json
  }

  async function auditEntries() {
    const res = await api(owner, 'GET', `/projects/${world.pid}/audit-logs`)
    return { res, items: Array.isArray(res.json?.items) ? res.json.items : [] }
  }

  const adjustmentRows = (items, itemId) => items.filter((row) => (
    row.action === 'update' && row.targetType === 'item' && row.targetId === itemId
    && detailOf(row).message === '调整验收条件'
  ))

  await runCheck(G, 'R12-ISSUE-01', '问题类型可创建/查询/修改，无效类型被拒；讨论可转为问题事项', async (c) => {
    await ensureWorld()
    c.eq(world.issue.type, 'issue', '创建的问题事项 type=issue')
    c.eq(world.issue.code, `${key}-0001`, '编号按项目序号生成')
    c.eq(world.issue.status, 'todo', '初始状态 todo')
    const detail = await api(viewer, 'GET', `/items/${world.issue.id}`)
    if (expectStatus(c, detail, 200, '只读成员读取问题详情')) c.eq(detail.json?.type, 'issue', '详情 type=issue')

    const byIssue = await api(owner, 'GET', `/items?projectId=${encodeURIComponent(world.pid)}&type=issue`)
    if (expectStatus(c, byIssue, 200, 'GET /items?type=issue')) {
      c.ok((byIssue.json?.items ?? []).some((x) => x.id === world.issue.id), '问题类型查询命中新事项')
      c.ok((byIssue.json?.items ?? []).every((x) => x.type === 'issue'), '问题类型过滤不夹带其他类型')
    }
    const projectItems = await api(owner, 'GET', `/projects/${world.pid}/items?type=issue`)
    if (expectStatus(c, projectItems, 200, 'GET /projects/:id/items?type=issue')) {
      c.ok((projectItems.json?.items ?? []).some((x) => x.id === world.issue.id), '项目下问题筛选命中')
    }

    const invalid = await api(owner, 'POST', '/items', {
      projectId: world.pid, stageId: world.stageId, type: 'bug', title: `非法类型-${suffix}`,
    })
    if (expectError(c, invalid, 400, 'validation_error', 'POST /items 拒绝未知类型')) {
      c.ok((invalid.json?.error?.details ?? []).some((d) => d.path === 'type'), '错误定位到 type')
    }

    const task = await createItem(`可改类型任务-${suffix}`, 'task')
    const patched = await api(owner, 'PATCH', `/items/${task.id}`, { type: 'issue' })
    if (expectStatus(c, patched, 200, 'PATCH /items/:id 将任务改为问题')) {
      c.eq(patched.json?.type, 'issue', '修改响应 type=issue')
      c.eq(patched.json?.id, task.id, '修改不换 id')
    }
    expectError(c, await api(owner, 'PATCH', `/items/${task.id}`, { type: 'bug' }), 400, 'validation_error', '修改也拒绝非法类型')
    c.eq((await api(owner, 'GET', `/items/${task.id}`)).json?.type, 'issue', '非法修改未破坏原类型')

    const disc = await api(owner, 'POST', '/discussions', {
      project: world.pid, title: `问题讨论-${suffix}`, topic: '缺陷',
    })
    if (expectStatus(c, disc, 201, '创建用于转化的问题讨论')) {
      const converted = await api(owner, 'POST', `/discussions/${disc.json.id}/convert`, {
        title: `由讨论转问题-${suffix}`, type: 'issue', ownerId: world.ownerId,
        acceptance: ['问题可复现', '修复后回归通过'],
      })
      if (expectStatus(c, converted, 201, '讨论转为问题事项')) {
        c.eq(converted.json?.item?.type, 'issue', '转化结果 type=issue')
        c.eq(converted.json?.item?.acceptance?.length, 2, '转化时验收条件落库')
      }
    }
    const badDisc = await api(owner, 'POST', '/discussions', {
      project: world.pid, title: `非法类型讨论-${suffix}`, topic: '缺陷',
    })
    if (expectStatus(c, badDisc, 201, '创建用于非法类型校验的讨论')) {
      const badConvert = await api(owner, 'POST', `/discussions/${badDisc.json.id}/convert`, {
        title: '不应转化', type: 'bug', acceptance: ['x'],
      })
      if (expectError(c, badConvert, 400, 'validation_error', '讨论转化拒绝未知类型')) {
        c.ok((badConvert.json?.error?.details ?? []).some((d) => d.path === 'type'), '转化错误定位到 type')
      }
    }
    expectError(c, await api(viewer, 'POST', '/items', {
      projectId: world.pid, stageId: world.stageId, type: 'issue', title: '只读不能创建',
      ownerId: world.ownerId, acceptance: [{ text: '不应创建' }],
    }), 403, 'forbidden', '只读成员不能创建问题事项')
  })

  await runCheck(G, 'R12-ISSUE-02', '问题类型贯穿 JSON/CSV/ICS 导出与备份恢复', async (c) => {
    await ensureWorld()
    const csv = await api(owner, 'GET', `/projects/${world.pid}/export?format=csv`)
    if (expectStatus(c, csv, 200, '导出 CSV')) {
      c.ok(String(csv.headers?.get?.('content-type') ?? '').toLowerCase().includes('text/csv'), 'CSV Content-Type')
      const lines = String(csv.text ?? '').split(/\r?\n/)
      c.ok(lines[0]?.includes('类型'), 'CSV 含类型列')
      const row = lines.find((line) => line.includes(world.title))
      c.ok(Boolean(row && row.includes(',issue,')), `CSV 问题行类型为 issue（${row ? row.slice(0, 120) : '未找到行'}）`)
    }
    const json = await api(owner, 'GET', `/projects/${world.pid}/export?format=json`)
    if (expectStatus(c, json, 200, '导出 JSON')) {
      const exported = (json.json?.data?.items ?? []).find((x) => x.id === world.issue.id)
      c.eq(exported?.type, 'issue', 'JSON 导出保留 issue')
    }
    const ics = await api(owner, 'GET', `/projects/${world.pid}/calendar.ics`)
    if (expectStatus(c, ics, 200, '导出 ICS')) {
      c.ok(String(ics.headers?.get?.('content-type') ?? '').includes('text/calendar'), 'ICS Content-Type')
      c.ok(String(ics.text ?? '').includes('类型：问题'), 'ICS 将 issue 渲染为“问题”')
      c.ok(String(ics.text ?? '').includes('UID:hesio-item-'), 'ICS 使用稳定事项 UID')
    }
    const backup = await api(owner, 'GET', `/projects/${world.pid}/backup`)
    if (expectStatus(c, backup, 200, '下载结构备份')) {
      c.eq((backup.json?.data?.items ?? []).find((x) => x.id === world.issue.id)?.type, 'issue', '备份保留 issue')
      const restored = await api(owner, 'POST', '/projects/restore', backup.json)
      if (expectStatus(c, restored, [200, 201], '恢复结构备份')) {
        const newPid = restored.json?.project?.id ?? restored.json?.id
        c.ok(Boolean(newPid) && newPid !== world.pid, '恢复生成新项目')
        if (newPid) {
          const list = await api(owner, 'GET', `/projects/${newPid}/items?type=issue`)
          if (expectStatus(c, list, 200, '恢复后按问题类型筛选')) {
            const found = (list.json?.items ?? []).find((x) => x.title === world.title)
            c.eq(found?.type, 'issue', '恢复后问题类型保留')
          }
        }
      }
    }
  })

  await runCheck(G, 'R12-ACC-01', '成员整单维护验收条件：重排/改写/新增/删除保留已满足状态，逐次审计且 no-op 不写审计', async (c) => {
    await ensureWorld()
    const id = world.issue.id
    const [a1, a2] = world.issue.acceptance ?? []
    if (!a1 || !a2) return c.fail('基线缺少两条验收条件')
    const ticked = await api(owner, 'PATCH', `/items/${id}/acceptance`, { acceptanceId: a1.id, done: true })
    if (expectStatus(c, ticked, 200, '旧 PATCH 勾选第一条')) {
      c.eq(ticked.json?.acceptance?.find((x) => x.id === a1.id)?.done, true, '第一条已满足')
    }
    const before = await auditEntries()
    if (expectStatus(c, before.res, 200, '读取调整前审计')) c.eq(adjustmentRows(before.items, id).length, 0, '调整前无验收结构审计')

    const input = [
      { id: a2.id, text: '达到验收标准（修订）', done: false },
      { id: a1.id, text: '复现步骤清楚', done: false },
      { text: '补充一条新条件', done: true },
    ]
    const replaced = await api(member, 'PUT', `/items/${id}/acceptance`, { acceptance: input })
    if (!expectStatus(c, replaced, 200, '成员 PUT /items/:id/acceptance')) return
    const after = replaced.json?.acceptance ?? []
    c.eq(after.length, 3, '响应包含三条条件')
    c.eq(after[0]?.id, a2.id, '原第二条排到首位且保留 id')
    c.eq(after[1]?.id, a1.id, '原第一条排到第二位且保留 id')
    c.eq(after[0]?.text, '达到验收标准（修订）', '已有条件文本可编辑')
    c.eq(after[0]?.done, false, '已有勾选 false 保持 false')
    c.eq(after[1]?.done, true, '已有勾选 true 不受请求 done=false 影响')
    c.ok(typeof after[2]?.id === 'string' && after[2].id.startsWith('acc_') && after[2].id !== a1.id && after[2].id !== a2.id, '新条件获得独立 acc id')
    c.eq(after[2]?.text, '补充一条新条件', '新条件文本')
    c.eq(after[2]?.done, false, '新条件忽略请求 done=true，保持待验证')
    c.eq(after.map((x) => x.order).join(','), '0,1,2', '排序连续归零')
    c.eq(replaced.json?.status, 'todo', '结构维护不推进事项状态')
    const newId = after[2]?.id

    const persisted = await api(viewer, 'GET', `/items/${id}`)
    if (expectStatus(c, persisted, 200, '只读成员读取最新验收')) {
      c.eq((persisted.json?.acceptance ?? []).map((x) => `${x.id}:${x.done}`).join('|'), `${a2.id}:false|${a1.id}:true|${newId}:false`, '顺序/文本/勾选持久化')
    }

    const audited = await auditEntries()
    const rows = adjustmentRows(audited.items, id)
    c.eq(rows.length, 1, '一次结构修改恰好新增一条事项级审计')
    const entry = rows[0]
    c.eq(entry?.targetType, 'item', '验收结构审计 targetType=item（不污染验收人）')
    c.eq(entry?.action, 'update', '审计 action=update')
    const detail = detailOf(entry)
    c.eq(detail.before?.acceptance?.length, 2, '审计 before 为完整旧条件')
    c.eq(detail.after?.acceptance?.length, 3, '审计 after 为完整新条件')
    c.eq(detail.before?.acceptance?.find((x) => x.id === a1.id)?.done, true, '审计 before 保留勾选快照')
    c.eq(detail.after?.acceptance?.[0]?.id, a2.id, '审计 after 记录新顺序')
    const actorId = String(entry?.actor?.id ?? entry?.actorId ?? '')
    c.eq(actorId, world.memberId, '审计记录实际操作成员')

    const auditCount = audited.items.length
    const noop = await api(owner, 'PUT', `/items/${id}/acceptance`, {
      acceptance: after.map((x) => ({ id: x.id, text: x.text })),
    })
    if (expectStatus(c, noop, 200, '无变化 PUT 返回 200')) {
      c.eq(noop.json?.acceptance?.map((x) => x.id).join(','), after.map((x) => x.id).join(','), 'no-op 返回相同 id 顺序')
    }
    c.eq((await auditEntries()).items.length, auditCount, 'no-op 不新增审计')

    const pruned = await api(owner, 'PUT', `/items/${id}/acceptance`, {
      acceptance: [{ id: a1.id, text: '复现步骤清楚（补充）' }, { id: newId, text: '补充一条新条件（已修订）' }],
    })
    if (expectStatus(c, pruned, 200, '删除一条并编辑另一条')) {
      const rowsNow = pruned.json?.acceptance ?? []
      c.eq(rowsNow.length, 2, '省略的旧条件被删除')
      c.eq(rowsNow.map((x) => x.id).join(','), `${a1.id},${newId}`, '保留顺序按提交字段重排')
      c.eq(rowsNow[0]?.done, true, '删除/重排后已满足状态仍保留')
      c.eq(rowsNow[1]?.done, false, '新条件仍未满足')
      c.eq(rowsNow[1]?.text, '补充一条新条件（已修订）', '新条件文本可再次编辑')
      c.eq(rowsNow.map((x) => x.order).join(','), '0,1', '删除后 order 重新连续')
    }
    const auditCount2 = (await auditEntries()).items.length
    c.eq(auditCount2, auditCount + 1, '删除式修改恰好新增一条审计')
    expectError(c, await api(viewer, 'PUT', `/items/${id}/acceptance`, {
      acceptance: [{ text: '只读不能修改' }],
    }), 403, 'forbidden', 'viewer 整单替换被拒')
    c.eq((await auditEntries()).items.length, auditCount2, 'viewer 被拒不写审计')
  })

  await runCheck(G, 'R12-ACC-02', '验收条件整单 PUT 严格校验、未知 id 409 且全单回滚，不落地任何部分修改', async (c) => {
    await ensureWorld()
    const item = await createItem(`验收校验事项-${suffix}`, 'issue', [
      { text: '边界条件一' }, { text: '边界条件二' },
    ])
    const [one, two] = item.acceptance ?? []
    if (!one || !two) return c.fail('校验基线缺少验收条件')
    const before = await auditEntries()
    if (expectStatus(c, before.res, 200, '读取校验前审计')) {
      c.eq(adjustmentRows(before.items, item.id).length, 0, '校验基线无调整审计')
    }
    const baseline = JSON.stringify(item.acceptance.map((x) => ({ id: x.id, text: x.text, done: x.done, order: x.order })))
    const cases = [
      ['空数组', { acceptance: [] }, 400, 'validation_error'],
      ['缺少 acceptance', {}, 400, 'validation_error'],
      ['acceptance 为对象', { acceptance: {} }, 400, 'validation_error'],
      ['超过 50 条', { acceptance: Array.from({ length: 51 }, (_, i) => ({ text: `条件 ${i}` })) }, 400, 'validation_error'],
      ['空白 id', { acceptance: [{ id: '   ', text: 'x' }] }, 400, 'validation_error'],
      ['非字符串 id', { acceptance: [{ id: 123, text: 'x' }] }, 400, 'validation_error'],
      ['重复 id', { acceptance: [{ id: one.id, text: 'x' }, { id: one.id, text: 'y' }] }, 400, 'validation_error'],
      ['空白文本', { acceptance: [{ text: '   ' }] }, 400, 'validation_error'],
      ['文本超过 500', { acceptance: [{ text: 'x'.repeat(501) }] }, 400, 'validation_error'],
      ['非对象条目', { acceptance: ['x'] }, 400, 'validation_error'],
      ['不存在的 id', { acceptance: [{ id: 'acc_missing_r12', text: 'x' }] }, 409, 'conflict'],
      ['部分有效后未知 id', { acceptance: [{ id: one.id, text: '该修改不应生效' }, { text: '新条目不应生效' }, { id: 'acc_missing_r12', text: '触发冲突' }] }, 409, 'conflict'],
    ]
    for (const [label, body, status, code] of cases) {
      const res = await api(owner, 'PUT', `/items/${item.id}/acceptance`, body)
      if (expectError(c, res, status, code, `PUT 拒绝${label}`)) {
        c.ok(typeof res.json?.error?.message === 'string' && res.json.error.message.length > 0, `${label} 返回可读错误`)
      }
    }
    const afterRead = await api(viewer, 'GET', `/items/${item.id}`)
    if (expectStatus(c, afterRead, 200, '校验失败后读取原事项')) {
      const now = JSON.stringify((afterRead.json?.acceptance ?? []).map((x) => ({ id: x.id, text: x.text, done: x.done, order: x.order })))
      c.eq(now, baseline, '所有非法请求均未改变条件结构/文本/顺序/勾选')
      c.eq(afterRead.json?.updatedAt, item.updatedAt, '非法请求不更新事项时间戳')
    }
    const afterAudit = await auditEntries()
    c.eq(adjustmentRows(afterAudit.items, item.id).length, 0, '非法请求不产生验收调整审计')
    c.eq(afterAudit.items.length, before.items.length, '非法请求不产生任何审计')
    expectError(c, await api(viewer, 'PUT', `/items/${item.id}/acceptance`, {
      acceptance: [{ id: one.id, text: 'viewer' }],
    }), 403, 'forbidden', 'viewer 非法/合法载荷均无写权限')
  })

  await runCheck(G, 'R12-AI-01', 'AI 自定义模型可提取 type=issue 建议（提示词声明问题类型）并采纳创建问题事项', async (c) => {
    await ensureWorld()
    const stub = await startIssueStub()
    try {
      const saved = await api(owner, 'PUT', `/projects/${world.pid}/ai/settings`, {
        provider: 'custom', baseUrl: `http://127.0.0.1:${stub.port}/v1`, model: 'stub-r12-issue',
        apiKey: 'sk-e2e-r12-issue-123456', autoEnabled: false, intervalMinutes: 30,
      })
      if (!expectStatus(c, saved, 200, '保存测试用自定义 AI 设置')) return
      const disc = await api(owner, 'POST', '/discussions', {
        project: world.pid, title: `登录闪退问题讨论-${suffix}`, topic: '缺陷',
      })
      if (!expectStatus(c, disc, 201, '创建 AI 分析讨论')) return
      expectStatus(c, await api(owner, 'POST', `/discussions/${disc.json.id}/messages`, {
        body: '低端安卓机在登录页提交凭证后闪退，需要作为问题跟进并尽快复现定位。',
      }), 201, '发送问题描述消息')
      const extract = await api(owner, 'POST', `/projects/${world.pid}/ai/extractions`, {
        discussionId: disc.json.id,
      })
      if (!expectStatus(c, extract, 200, '手动触发 AI 提取')) return
      const run = extract.json?.run ?? {}
      const proposals = extract.json?.proposals ?? []
      c.eq(run.status, 'success', '运行成功')
      c.eq(run.trigger, 'manual', '运行 trigger=manual')
      c.eq(run.proposalCount, 1, '仅生成 1 条问题建议')
      c.eq(proposals.length, 1, '响应包含一条建议')
      const proposal = proposals[0] ?? {}
      c.eq(proposal.type, 'issue', 'AI 返回 type=issue 被保留（未被归为非法丢弃/降级）')
      c.eq(proposal.title, '修复低端安卓机登录闪退', '建议标题')
      c.eq(proposal.acceptance?.length, 2, '建议验收条件数量')
      c.ok(stub.calls.length >= 1 && /\/chat\/completions$/.test(stub.calls.at(-1)?.url ?? ''), 'stub 收到 chat/completions 调用')
      const outbound = JSON.stringify(stub.calls.at(-1)?.body ?? {})
      c.ok(outbound.includes('issue（问题）'), '发给模型的提示词声明 issue（问题）')
      c.ok(outbound.includes('修复低端安卓机登录闪退') || outbound.includes('登录闪退问题讨论'), '提示词包含此后台讨论上下文')

      const approved = await api(owner, 'POST', `/ai/proposals/${proposal.id}/approve`, {
        title: '修复低端安卓机登录闪退', type: 'issue', ownerId: world.ownerId,
        description: '定位并修复低端安卓登录闪退。', dueDate: '2027-10-15',
        acceptance: ['复现步骤与受影响机型已记录', '修复后登录不再闪退并有回归记录'],
      })
      if (expectStatus(c, approved, 201, '采纳 AI 问题建议')) {
        c.eq(approved.json?.proposal?.status, 'approved', '建议状态 approved')
        c.eq(approved.json?.item?.type, 'issue', '采纳生成的问题事项 type=issue')
        c.eq(approved.json?.item?.acceptance?.length, 2, '采纳生成两条验收条件')
        const read = await api(viewer, 'GET', `/items/${approved.json.item.id}`)
        c.eq(read.json?.type, 'issue', '采纳后问题事项可按详情读回')
      }
    } finally {
      await new Promise((resolve) => stub.server.close(resolve))
    }
  })
}
