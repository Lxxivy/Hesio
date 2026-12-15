// AI 任务提取契约检查（AI-01～AI-03）：真实 HTTP + 本地 OpenAI 兼容 stub。
// 覆盖：负责人权限、自定义 API 设置（密钥不回显）、测试连接、手动分析生成待审核建议、
// 建议去重/归属解析、采纳建事项（仅负责人）、驳回、官方额度钱包与开通专业版（演示）。
import http from 'node:http'
import { api, ctx, expectStatus, makeSession, runCheck } from './harness.mjs'

function startStub() {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(raw) } catch { /* ignore */ }
      calls.push({ url: req.url, body })
      const proposals = [
        {
          title: '补充登录接口并发压测报告',
          description: '上线前对登录接口做 200 并发压测，输出 P95 延迟与错误率报告。',
          type: 'task',
          acceptance: ['覆盖登录接口 200 并发场景', '输出含 P95 延迟与错误率的压测报告'],
          suggestedOwner: 'E2E 验证员',
          dueDate: '2026-12-31',
          confidence: 88,
          rationale: '讨论中明确提到周五前补齐 200 并发压测报告',
        },
        {
          title: '确认灰度发布窗口',
          description: '与运营确认灰度发布的具体时间窗口。',
          type: 'milestone',
          acceptance: ['与运营确认窗口时间'],
          suggestedOwner: '不存在的成员',
          confidence: 64,
          rationale: '讨论中提及灰度发布安排',
        },
      ]
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({ proposals }) } }],
        usage: { prompt_tokens: 420, completion_tokens: 98 },
      }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port }))
  })
}

export async function runAiChecks() {
  const G = 'AI 任务提取'
  const stub = await startStub()
  const suffix = Date.now().toString(36).slice(-6).toUpperCase()
  const owner = makeSession('ai-owner')
  const member = makeSession('ai-member')
  let ownerId = ''
  let memberId = ''
  let projectId = `AI${suffix}`

  try {
    await runCheck(G, 'AI-01', '自定义 API：负责人保存设置（密钥仅掩码）→ 测试连接 → 手动分析生成待审核建议 → 采纳创建事项 / 驳回；成员越权 403；官方额度初始 20', async (c) => {
      const regOwner = await api(owner, 'POST', '/auth/register', { username: `e2e_ai_${suffix}`, name: 'E2E 验证员', password: 'e2ePass123' })
      if (!expectStatus(c, regOwner, 201, '注册负责人')) return
      ownerId = regOwner.json?.user?.id
      const regMember = await api(member, 'POST', '/auth/register', { username: `e2e_aim_${suffix}`, name: '成员乙', password: 'e2ePass123' })
      if (!expectStatus(c, regMember, 201, '注册成员')) return
      memberId = regMember.json?.user?.id

      const created = await api(owner, 'POST', '/projects', { name: `AI E2E ${suffix}`, goal: '验证 AI 提取流程', key: projectId })
      if (!expectStatus(c, created, 201, 'POST /projects')) return
      projectId = created.json?.id ?? projectId
      const add = await api(owner, 'POST', `/projects/${projectId}/members`, { userId: memberId, role: 'member' })
      if (!expectStatus(c, add, [200, 201], '添加成员')) return

      const disc = await api(owner, 'POST', '/discussions', { project: projectId, title: '上线前的压测安排', topic: '发布' })
      if (!expectStatus(c, disc, 201, 'POST /discussions')) return
      const did = disc.json?.id
      expectStatus(c, await api(owner, 'POST', `/discussions/${did}/messages`, { body: '周五前需要补齐登录接口 200 并发压测报告，由 E2E 验证员跟进。' }), 201, '发送消息 1')
      expectStatus(c, await api(owner, 'POST', `/discussions/${did}/messages`, { body: '灰度发布窗口还需要和运营确认一下。' }), 201, '发送消息 2')

      const wallet0 = await api(owner, 'GET', '/ai/wallet')
      if (expectStatus(c, wallet0, 200, 'GET /ai/wallet')) {
        c.eq(wallet0.json?.credits, 20, '新用户官方额度 20')
        c.eq((wallet0.json?.ledger ?? [])[0]?.reason, 'free_grant', '额度流水首条 free_grant')
      }

      const payload = {
        provider: 'custom', baseUrl: `http://127.0.0.1:${stub.port}/v1`, model: 'stub-e2e',
        apiKey: 'sk-e2e-secret-123456', autoEnabled: false, intervalMinutes: 30,
      }
      expectStatus(c, await api(member, 'PUT', `/projects/${projectId}/ai/settings`, payload), 403, '成员保存设置')
      const saved = await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, payload)
      if (expectStatus(c, saved, 200, '负责人保存设置')) {
        c.eq(saved.json?.provider, 'custom', 'provider=custom')
        c.eq(saved.json?.model, 'stub-e2e', 'model 回显')
        c.ok(Boolean(saved.json?.hasApiKey), 'hasApiKey=true')
        c.ok(!saved.text.includes('sk-e2e-secret-123456'), '响应不回显明文 API Key')
        c.ok(String(saved.json?.apiKeyMasked ?? '').includes('3456'), `apiKeyMasked 保留尾号（实际 ${saved.json?.apiKeyMasked}）`)
      }
      const settingsMember = await api(member, 'GET', `/projects/${projectId}/ai/settings`)
      if (expectStatus(c, settingsMember, 200, '成员读取设置（只读）')) c.ok(!settingsMember.text.includes('sk-e2e-secret-123456'), '成员读取也不回显明文 Key')

      const tested = await api(owner, 'POST', `/projects/${projectId}/ai/test`, {})
      if (expectStatus(c, tested, 200, 'POST /ai/test')) c.eq(tested.json?.ok, true, `测试连接 ok=true（${tested.json?.model} ${tested.json?.latencyMs}ms）`)

      expectStatus(c, await api(member, 'POST', `/projects/${projectId}/ai/extractions`, { discussionId: did }), 403, '成员发起分析')
      const extract = await api(owner, 'POST', `/projects/${projectId}/ai/extractions`, { discussionId: did })
      if (!expectStatus(c, extract, 200, 'POST /ai/extractions')) return
      const run = extract.json?.run ?? {}
      c.eq(run.status, 'success', 'run.status=success')
      c.eq(run.provider, 'custom', 'run.provider=custom')
      c.eq(run.trigger, 'manual', 'run.trigger=manual')
      c.eq(run.creditCost, 0, '自定义 API 不消耗官方额度')
      c.eq(run.proposalCount, 2, '生成 2 条待审核建议')
      c.ok(stub.calls.length >= 1 && /\/chat\/completions$/.test(stub.calls[0]?.url ?? ''), 'stub 收到 /chat/completions 调用')
      const proposals = extract.json?.proposals ?? []
      c.eq(proposals.length, 2, '响应 proposals 2 条')
      const p1 = proposals.find((p) => p.title === '补充登录接口并发压测报告')
      const p2 = proposals.find((p) => p.title === '确认灰度发布窗口')
      if (c.ok(Boolean(p1 && p2), '两条建议标题正确')) {
        c.eq(p1.status, 'pending', '建议状态 pending')
        c.eq(p1.suggestedOwnerId, ownerId, '按 NAME 解析 suggestedOwnerId=负责人')
        c.eq(p2.suggestedOwnerId, null, '不存在的成员不解析')
        c.eq(p1.type, 'task', '类型 task')
        c.eq(p2.type, 'milestone', '类型 milestone')
        c.ok(Array.isArray(p1.acceptance) && p1.acceptance.length === 2, '验收标准解析 2 条')
        c.eq(p1.confidence, 88, '置信度 88')
      }

      const pending = await api(owner, 'GET', `/projects/${projectId}/ai/proposals?status=pending`)
      if (expectStatus(c, pending, 200, 'GET /ai/proposals?status=pending')) {
        c.eq((pending.json?.items ?? []).length, 2, 'pending 列表 2 条')
        c.eq(pending.json?.counts?.pending, 2, 'counts.pending=2')
      }
      const runs = await api(owner, 'GET', `/projects/${projectId}/ai/runs?limit=10`)
      if (expectStatus(c, runs, 200, 'GET /ai/runs')) {
        c.ok((runs.json?.items ?? []).some((x) => x.id === run.id && x.status === 'success'), '运行记录包含本次 manual 运行')
      }

      const p1Id = p1?.id
      const p2Id = p2?.id
      expectStatus(c, await api(member, 'POST', `/ai/proposals/${p1Id}/approve`, { title: '越权', ownerId: memberId }), 403, '成员采纳建议')
      const approveBody = {
        title: '补充登录接口并发压测报告（已确认）', type: 'task', ownerId, dueDate: '2026-12-31',
        description: '上线前对登录接口做 200 并发压测并输出报告。', acceptance: ['覆盖登录接口 200 并发场景', '输出含 P95 延迟与错误率的压测报告'],
      }
      const approved = await api(owner, 'POST', `/ai/proposals/${p1Id}/approve`, approveBody)
      if (expectStatus(c, approved, 201, 'POST /ai/proposals/{id}/approve')) {
        c.eq(approved.json?.proposal?.status, 'approved', '建议状态 approved')
        c.eq(approved.json?.proposal?.createdItemId, approved.json?.item?.id, 'createdItemId 指向新事项')
        c.ok(typeof approved.json?.item?.code === 'string' && approved.json.item.code.length > 0, `创建事项 code=${approved.json?.item?.code}`)
        c.eq(approved.json?.item?.title, approveBody.title, '采纳时标题可编辑')
        c.eq(approved.json?.item?.owner?.id, ownerId, '事项负责人 ownerId')
        c.eq(approved.json?.item?.dueDate, '2026-12-31', '事项截止日期 dueDate')
      }
      const itemId = approved.json?.item?.id
      if (itemId) {
        const item = await api(owner, 'GET', `/items/${itemId}`)
        if (expectStatus(c, item, 200, 'GET /items/{newId}')) {
          c.eq(item.json?.title, approveBody.title, '事项已持久化且标题为编辑后标题')
          c.ok(Array.isArray(item.json?.tags) && item.json.tags.includes('AI 提取'), '事项带来源标签 AI 提取')
          c.ok(String(item.json?.description ?? '').includes('由 AI 从讨论'), '事项描述注明由 AI 提取')
        }
      }
      expectStatus(c, await api(owner, 'POST', `/ai/proposals/${p1Id}/approve`, { ownerId }), 409, '重复采纳同一建议')
      expectStatus(c, await api(owner, 'POST', `/ai/proposals/${p1Id}/reject`, { reason: '已采纳过' }), 409, '已采纳建议不可驳回')

      const rejected = await api(owner, 'POST', `/ai/proposals/${p2Id}/reject`, { reason: '窗口未定，暂不立项' })
      if (expectStatus(c, rejected, 200, 'POST /ai/proposals/{id}/reject')) {
        c.eq(rejected.json?.proposal?.status, 'rejected', '建议状态 rejected')
        c.ok(String(rejected.json?.proposal?.decisionNote ?? rejected.json?.proposal?.reason ?? '').includes('窗口未定') || JSON.stringify(rejected.json?.proposal ?? {}).includes('窗口未定'), '驳回原因已记录')
      }
      const counts = await api(owner, 'GET', `/projects/${projectId}/ai/proposals`)
      if (expectStatus(c, counts, 200, 'GET /ai/proposals（全部）')) {
        const map = Object.fromEntries((counts.json?.items ?? []).map((p) => [p.id, p.status]))
        c.eq(map[p1Id], 'approved', '列表回读 p1=approved')
        c.eq(map[p2Id], 'rejected', '列表回读 p2=rejected')
      }
      const wallet1 = await api(owner, 'GET', '/ai/wallet')
      if (expectStatus(c, wallet1, 200, '分析后钱包')) {
        c.eq(wallet1.json?.credits, 20, '自定义 API 分析后额度仍为 20')
        c.eq((wallet1.json?.ledger ?? []).length, 1, '仅 1 条 free_grant 流水')
      }
      const notices = await api(owner, 'GET', '/notifications?unread=1')
      if (expectStatus(c, notices, 200, 'GET /notifications?unread=1')) {
        c.ok((notices.json?.items ?? []).length >= 1, `负责人收到通知 ${(notices.json?.items ?? []).length} 条`)
      }
      c.note(`项目 ${projectId}；run=${run.id} 模型 ${run.model} 生成 ${run.proposalCount} 条 / 消息 ${run.messageCount} 条 / 耗时 ${run.latencyMs}ms；采纳后事项 code=${approved.json?.item?.code}；stub 调用 ${stub.calls.length} 次`)
    })

    await runCheck(G, 'AI-02', '官方额度：开通专业版（演示模拟支付）后额度 20 → 320，流水含订阅 +300；成员钱包相互独立（各 20）', async (c) => {
      const sub = await api(owner, 'POST', '/ai/wallet/subscribe', { plan: 'pro' })
      if (expectStatus(c, sub, 200, 'POST /ai/wallet/subscribe')) {
        c.eq(sub.json?.credits, 320, '开通后额度 320（20 + 300）')
        c.eq(sub.json?.plan, 'pro', 'plan=pro')
        const reasons = (sub.json?.ledger ?? []).map((e) => `${e.delta}:${e.reason}`)
        c.ok(reasons.includes('300:subscribe'), `流水含 +300 subscribe（实际 ${reasons.join(', ')}）`)
        c.ok(reasons.includes('20:free_grant'), '流水保留 +20 free_grant')
      }
      const memberWallet = await api(member, 'GET', '/ai/wallet')
      if (expectStatus(c, memberWallet, 200, '成员 GET /ai/wallet')) c.eq(memberWallet.json?.credits, 20, '成员额度独立为 20')
      const bad = await api(owner, 'POST', '/ai/wallet/subscribe', { plan: 'enterprise' })
      expectStatus(c, bad, 400, '非法套餐 plan=enterprise')
    })

    await runCheck(G, 'AI-03', '权限与边界：未登录访问 AI 接口 401；非项目成员 403；不存在的讨论 404；设置校验（非法 Base URL / 间隔越界 / 无 API Key）400', async (c) => {
      const anon = makeSession('ai-anon')
      expectStatus(c, await api(anon, 'GET', '/ai/wallet'), 401, '匿名 GET /ai/wallet')
      expectStatus(c, await api(anon, 'POST', `/projects/${projectId}/ai/extractions`, { discussionId: 'x' }), 401, '匿名发起分析')
      const outsider = makeSession('ai-outsider')
      const reg = await api(outsider, 'POST', '/auth/register', { username: `e2e_aio_${suffix}`, name: '局外人', password: 'e2ePass123' })
      if (expectStatus(c, reg, 201, '注册非成员')) {
        expectStatus(c, await api(outsider, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'official' }), 403, '非成员保存设置')
        expectStatus(c, await api(outsider, 'POST', `/projects/${projectId}/ai/extractions`, { discussionId: 'any' }), 403, '非成员发起分析')
        expectStatus(c, await api(outsider, 'GET', `/projects/${projectId}/ai/proposals`), 403, '非成员查看建议')
      }
      expectStatus(c, await api(owner, 'POST', `/projects/${projectId}/ai/extractions`, { discussionId: 'disc_not_exists' }), 404, '不存在的讨论')
      expectStatus(c, await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'custom', baseUrl: 'not-a-url', model: 'm', apiKey: 'sk-12345678' }), 400, '非法 Base URL')
      expectStatus(c, await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', apiKey: '' }), 400, '无可用 API Key')
      expectStatus(c, await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'custom', autoEnabled: true, intervalMinutes: 0 }), 400, '间隔越界 intervalMinutes=0')
      expectStatus(c, await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'custom', intervalMinutes: 99999 }), 400, '间隔越界 intervalMinutes=99999')
      expectStatus(c, await api(owner, 'PUT', `/projects/${projectId}/ai/settings`, { provider: 'unknown' }), 400, '未知 provider')
      const still = await api(owner, 'GET', `/projects/${projectId}/ai/settings`)
      if (expectStatus(c, still, 200, '设置回读')) {
        c.eq(still.json?.provider, 'custom', '失败的保存不改变既有设置 provider')
        c.eq(still.json?.model, 'stub-e2e', '失败的保存不改变既有设置 model')
      }
    })
  } finally {
    try { stub.server.close() } catch { /* ignore */ }
  }
}
