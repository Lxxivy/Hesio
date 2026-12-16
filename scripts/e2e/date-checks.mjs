import { api, expectError, expectStatus, makeSession, runCheck } from './harness.mjs'

const G = '可靠性回归：业务日期必须是真实存在的日历日期'

/**
 * DATE-01（真实 Spring Boot + MySQL）。项目、事项、计划变更的日期入口不能只检查
 * YYYY-MM-DD 的形状：2 月 30 日、4 月 31 日、13 月等不存在的日期应返回 400，
 * 且不得写入任何字段；真实闰日和可清空的日期继续正常接受。
 */
export async function runDateChecks() {
  await runCheck(G, 'DATE-01', '项目/事项/变更申请的起止日期拒绝不存在的日历日且无副作用，合法闰日与 null 保持可用', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const rnd = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(-4).toUpperCase().padEnd(4, 'X')
    const prefix = `DT${rnd}`
    const owner = makeSession('dateOwner')
    const register = await api(owner, 'POST', '/auth/register', {
      username: `e2e_dt_${token}`, name: `日期校验回归-${suffix}`, password: 'Date@12345', email: `dt_${token}@e2e.local`,
    })
    if (!expectStatus(c, register, 201, '注册日期测试负责人')) return
    const ownerId = register.json?.user?.id
    if (!ownerId) { c.fail('注册未返回 user.id'); return }

    const invalid = (res, label, field, extra) => {
      if (!expectError(c, res, 400, 'validation_error', label)) return
      const details = JSON.stringify(res.json?.error?.details ?? '')
      c.ok(details.includes(field), `${label}：错误详情应定位 ${field}`)
      c.ok(details.includes('日期'), `${label}：错误详情应是日期校验提示`)
      if (extra) c.ok(details.includes(extra), `${label}：错误详情应定位 ${extra}`)
    }

    // --- 项目：创建与更新 ---
    invalid(await api(owner, 'POST', '/projects', {
      name: `非法日期项目-${suffix}`, goal: '缺不存在日期不应创建', key: `${prefix}X`, startDate: '2026-02-30', dueDate: '2026-02-29',
    }), '创建项目 2026-02-30 / 2026-02-29', 'startDate', 'dueDate')
    const projectList = await api(owner, 'GET', '/projects')
    if (expectStatus(c, projectList, 200, '列项目核对非法创建无副作用')) {
      const rows = Array.isArray(projectList.json) ? projectList.json : Array.isArray(projectList.json?.items) ? projectList.json.items : []
      const names = rows.map((p) => p?.name)
      c.ok(!names.includes(`非法日期项目-${suffix}`), '非法日期项目未创建')
    }
    const created = await api(owner, 'POST', '/projects', {
      name: `日期校验项目-${suffix}`, goal: '确认合法闰日可用、非法更新被拒绝', key: prefix, startDate: '2024-02-29', dueDate: '2028-02-29',
    })
    if (!expectStatus(c, created, 201, '创建接受合法闰日的项目')) return
    const pid = created.json?.id
    if (!pid) { c.fail('创建项目未返回 id'); return }
    c.eq(created.json?.startDate, '2024-02-29', '项目 startDate 保留闰日')
    c.eq(created.json?.dueDate, '2028-02-29', '项目 dueDate 保留闰日')
    invalid(await api(owner, 'PATCH', `/projects/${pid}`, { startDate: '2026-02-30', dueDate: '2026-04-31' }), '更新项目两个非法日期', 'startDate', 'dueDate')
    let got = await api(owner, 'GET', `/projects/${pid}`)
    if (expectStatus(c, got, 200, '读取项目核对非法更新无副作用')) {
      c.eq(got.json?.startDate, '2024-02-29', '非法更新未改写 startDate')
      c.eq(got.json?.dueDate, '2028-02-29', '非法更新未改写 dueDate')
    }
    expectStatus(c, await api(owner, 'PATCH', `/projects/${pid}`, { dueDate: '2026-12-31' }), 200, '合法日期更新项目仍可用')
    got = await api(owner, 'GET', `/projects/${pid}`)
    c.eq(got.json?.dueDate, '2026-12-31', '项目合法更新已生效')
    expectStatus(c, await api(owner, 'PATCH', `/projects/${pid}`, { dueDate: null }), 200, '项目 dueDate 可清空')
    got = await api(owner, 'GET', `/projects/${pid}`)
    c.eq(got.json?.dueDate, null, '项目 dueDate 已清空')

    // --- 事项：创建与更新 ---
    const stages = await api(owner, 'GET', `/projects/${pid}/stages`)
    if (!expectStatus(c, stages, 200, '读取项目阶段')) return
    const stageId = stages.json?.items?.[0]?.id
    if (!stageId) { c.fail('项目缺少默认阶段'); return }
    const itemBase = { projectId: pid, stageId, title: `日期校验事项-${suffix}`, type: 'task', ownerId, acceptance: [{ text: '真实日期', done: false }] }
    invalid(await api(owner, 'POST', '/items', { ...itemBase, title: `非法日期事项-${suffix}`, dueDate: '2026-02-29' }), '创建事项 2026-02-29', 'dueDate')
    invalid(await api(owner, 'POST', `/projects/${pid}/items`, { title: `非法日期嵌套事项-${suffix}`, type: 'task', ownerId, dueDate: '2026-02-30' }), '项目嵌套创建事项 2026-02-30', 'dueDate')
    const items = await api(owner, 'GET', `/items?project=${pid}&pageSize=100`)
    if (expectStatus(c, items, 200, '列事项核对非法创建无副作用')) {
      c.eq(items.json?.total, 0, '非法日期事项未创建')
    }
    const itemRes = await api(owner, 'POST', '/items', { ...itemBase, dueDate: '2024-02-29' })
    if (!expectStatus(c, itemRes, 201, '创建事项接受闰日')) return
    const itemId = itemRes.json?.id
    c.eq(itemRes.json?.dueDate, '2024-02-29', '事项创建保留闰日')
    invalid(await api(owner, 'PATCH', `/items/${itemId}`, { dueDate: '2026-04-31' }), '更新事项 2026-04-31', 'dueDate')
    invalid(await api(owner, 'PATCH', `/items/${itemId}`, { dueDate: '2026-13-01' }), '更新事项 2026-13-01', 'dueDate')
    got = await api(owner, 'GET', `/items/${itemId}`)
    if (expectStatus(c, got, 200, '读取事项核对非法更新无副作用')) c.eq(got.json?.dueDate, '2024-02-29', '非法更新未改写事项 dueDate')
    const itemValid = await api(owner, 'PATCH', `/items/${itemId}`, { dueDate: '2028-02-29' })
    if (expectStatus(c, itemValid, 200, '事项合法日期更新仍可用')) c.eq(itemValid.json?.dueDate, '2028-02-29', '事项 dueDate 合法更新生效')
    const itemNull = await api(owner, 'PATCH', `/items/${itemId}`, { dueDate: null })
    if (expectStatus(c, itemNull, 200, '事项 dueDate 可清空')) c.eq(itemNull.json?.dueDate, null, '事项 dueDate 已清空')
    expectStatus(c, await api(owner, 'PATCH', `/items/${itemId}`, { dueDate: '2028-02-29' }), 200, '为变更申请恢复有效日期')

    // --- 变更申请：dueDate 过去完全未校验，任何字符串可被批准写入事项 ---
    const changesPath = `/changes?project=${pid}&pageSize=100`
    const before = await api(owner, 'GET', changesPath)
    if (!expectStatus(c, before, 200, '读取变更列表基线')) return
    const beforeCount = Array.isArray(before.json?.items) ? before.json.items.length : 0
    const changeBody = (dueDate) => ({
      projectId: pid, title: `日期校验变更-${suffix}`, reason: '验证计划变更的日期入口不接受不存在的日历日',
      reviewers: [ownerId], items: [{ itemId, dueDate }],
    })
    invalid(await api(owner, 'POST', '/changes', changeBody('2026-02-30')), '变更申请 dueDate=2026-02-30', 'dueDate')
    invalid(await api(owner, 'POST', '/changes', changeBody('not-a-date')), '变更申请 dueDate=not-a-date', 'dueDate')
    const after = await api(owner, 'GET', changesPath)
    if (expectStatus(c, after, 200, '读取变更列表核对非法申请无副作用')) {
      c.eq(after.json?.items?.length ?? 0, beforeCount, '非法日期变更申请未创建')
      c.ok(!(after.json?.items ?? []).some((x) => x?.title === `日期校验变更-${suffix}`), '变更列表无非法日期申请')
    }
    const goodChange = await api(owner, 'POST', '/changes', changeBody('2028-02-29'))
    if (expectStatus(c, goodChange, 201, '变更申请合法闰日仍可用')) {
      c.eq(goodChange.json?.status, 'pending', '合法日期变更申请进入 pending')
      c.eq(goodChange.json?.after?.items?.[0]?.after?.dueDate, '2028-02-29', '合法变更预览保留闰日')
    }

    // --- 讨论转事项：复用另一份手写 dueDate 解析，此前同样接受任意字符串 ---
    const disc = await api(owner, 'POST', '/discussions', { projectId: pid, title: `日期校验讨论-${suffix}`, topic: '日期校验' })
    if (!expectStatus(c, disc, 201, '创建日期校验讨论')) return
    const did = disc.json?.id
    if (!did) { c.fail('创建讨论未返回 id'); return }
    const convertBase = {
      title: `非法日期转事项-${suffix}`, type: 'task', ownerId, stageId, acceptance: ['验收条件：日期必须真实存在'],
    }
    invalid(await api(owner, 'POST', `/discussions/${did}/convert`, { ...convertBase, dueDate: '2026-02-30' }), '讨论转事项 dueDate=2026-02-30', 'dueDate')
    invalid(await api(owner, 'POST', `/discussions/${did}/convert`, { ...convertBase, dueDate: '2026-02-29' }), '讨论转事项 dueDate=2026-02-29', 'dueDate')
    const discAfter = await api(owner, 'GET', `/discussions/${did}`)
    if (expectStatus(c, discAfter, 200, '读取讨论核对非法转换无副作用')) {
      c.eq(discAfter.json?.convertedItemId, null, '非法日期未将讨论转为事项')
    }
    const discGood = await api(owner, 'POST', `/discussions/${did}/convert`, { ...convertBase, title: `合法闰日转事项-${suffix}`, dueDate: '2028-02-29' })
    if (expectStatus(c, discGood, 201, '讨论转事项合法闰日仍可用')) {
      c.eq(discGood.json?.item?.dueDate, '2028-02-29', '讨论转事项保留合法闰日')
    }
    c.note(`项目 ${pid}、事项 ${itemId}、变更申请 ${goodChange.json?.id ?? '—'}、讨论 ${did}；项目/事项（直建+项目嵌套）/变更申请/讨论转事项均拒绝不存在的日期且数据未变；闰日与 null 可用`)
  })
}
