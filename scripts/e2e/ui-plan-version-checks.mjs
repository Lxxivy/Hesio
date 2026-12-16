// FR-09 计划版本与基线重核：真实浏览器验收（依赖编辑 / 快照版本 / 陈旧基线 / 权限隔离 / 退回修订）
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { Cdp, ROOT, evalJs, getFreePort, launchChrome, stopChild } from './harness.mjs'

const API = 'http://127.0.0.1:3001/api'
const WEB = 'http://127.0.0.1:5175'
const SHOTS = path.join(ROOT, '.runtime', 'shots')
mkdirSync(SHOTS, { recursive: true })
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let checks = 0
let fails = 0
function check(name, cond, extra = '') {
  checks += 1
  if (cond) console.log('  PASS ' + name)
  else {
    fails += 1
    console.log('  FAIL ' + name, typeof extra === 'string' ? extra : JSON.stringify(extra))
  }
}

const STAMP = Date.now().toString().slice(-6)
const PASSWORD = 'PlanVersion@12345'
const users = {}
const cookies = {}
async function register(key, username, name) {
  const res = await fetch(API + '/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, name, password: PASSWORD, email: `${username}@ui.local` }),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  const sc = res.headers.getSetCookie?.() || []
  const sid = sc.find((c) => c.startsWith('hesio_session='))
  if (res.status !== 201 || !json?.user?.id || !sid) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${text.slice(0, 200)}`)
  cookies[key] = sid.split(';')[0]
  users[key] = json.user
}
await register('owner', `pv_ui_${STAMP}`, `计划版本负责人-${STAMP}`)
await register('member', `pv_um_${STAMP}`, `计划版本成员-${STAMP}`)
let cookie = cookies.owner
async function req(method, p, body, override) {
  const res = await fetch(API + p, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...((override ?? cookie) ? { Cookie: override ?? cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* ignore */ }
  return { status: res.status, json, text }
}
function must(res, label) {
  if (![200, 201].includes(res.status)) throw new Error(`${label} → HTTP ${res.status} ${res.text.slice(0, 240)}`)
  return res.json
}

const created = { owner: users.owner.id, member: users.member.id }
let pid = ''
let stageId = ''
let A, B, C
let cr1, cr2, cr3
try {
  let r = await req('POST', '/projects', { name: `计划版本界面验收-${STAMP}`, goal: '验证 FR-09 真实浏览器交互', key: `PV${STAMP.slice(-4)}` })
  const project = must(r, '创建项目')
  pid = project.id
  created.pid = pid
  must(await req('POST', `/projects/${pid}/members`, { userId: users.member.id, role: 'member' }), '添加成员')
  stageId = must(await req('GET', `/projects/${pid}/stages`), '读取阶段').items[0].id
  const mk = async (title) => {
    const res = await req('POST', '/items', {
      projectId: pid, stageId, type: 'task', title, ownerId: users.member.id, status: 'todo',
      acceptance: [{ text: '满足计划版本界面验收条件', done: false }],
    })
    if (res.status !== 201) throw new Error(`创建事项 ${title} → ${res.status} ${res.text.slice(0, 240)}`)
    return res.json
  }
  const titleA = `计划基线-数据模型-${STAMP}`
  const titleB = `计划基线-依赖实现-${STAMP}`
  const titleC = `计划基线-联调验证-${STAMP}`
  A = await mk(titleA); B = await mk(titleB); C = await mk(titleC)
  created.ids = { A: A.id, B: B.id, C: C.id }
  created.titles = { A: titleA, B: titleB, C: titleC }
  check('API 夹具：3 个预览基线事项', A.code && B.code && C.code && A.dependsOn?.length === 0, { A: A.code, B: B.code, C: C.code })

  const chromePort = await getFreePort()
  const chromeProc = await launchChrome(chromePort, path.join(ROOT, '.runtime', `chrome-plan-${STAMP}`))
  let cdp = null
  try {
    cdp = await Cdp.connect(chromePort)
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
    const errors = []
    cdp.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'exception'))
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args ?? []).map((x) => x.value ?? x.description ?? '').join(' '))
    })
    const js = (expr) => evalJs(cdp, expr)
    let navSeq = 0
    const nav = async (hash) => { await cdp.send('Page.navigate', { url: `${WEB}/?ui=plan-version-${STAMP}-${++navSeq}${hash}` }); await delay(600) }
    async function shot(name) {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(SHOTS, `plan-version-${STAMP}-${name}.png`), Buffer.from(res.data, 'base64'))
    }
    async function waitFor(expr, timeoutMs = 14000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        try { if (await js(expr)) return true } catch { /* retry */ }
        await delay(120)
      }
      return false
    }
    async function setVal(selector, value) {
      return js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); return el.value; })()`)
    }
    const txt = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
    async function login(key, username) {
      await cdp.send('Network.clearBrowserCookies')
      await nav('#/login')
      await waitFor(`!!document.querySelector('#username')`)
      await setVal('#username', username)
      await setVal('#pwd', PASSWORD)
      await js(`document.querySelector('button.submit').click(); true`)
      return waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000)
    }
    const changesHash = (changeId = '') => `#/changes?project=${encodeURIComponent(pid)}${changeId ? `&change=${encodeURIComponent(changeId)}` : ''}`

    check('owner 表单登录进入工作台', await login('owner', `pv_ui_${STAMP}`), await js('location.hash'))
    await nav(changesHash())
    const pageReady = await waitFor(`document.querySelector('h1.page-title')?.innerText.trim() === '计划变更' && document.querySelector('.proj-select')?.value === ${JSON.stringify(pid)}`)
    const empty = pageReady && await waitFor(`!!document.querySelector('.cr-empty') && document.querySelector('.cr-empty').innerText.includes('暂无变更申请')`)
    const initial = await js(`({ createDisabled: [...document.querySelectorAll('.page-actions .btn')].find(b => b.innerText.includes('发起变更'))?.disabled, history: document.querySelectorAll('.pv-entry').length, hasCurrent: !!document.querySelector('.pv-current') })`)
    check('owner 打开「计划变更」：空态提示，无计划版本历史，可发起变更', empty && initial.createDisabled === false && initial.history === 0 && !initial.hasCurrent, initial)

    // ---------- 1) 发起变更：前端校验 + 在前端添加前置依赖 ----------
    await js(`[...document.querySelectorAll('.page-actions .btn')].find(b => b.innerText.includes('发起变更')).click(); true`)
    check('点击「发起变更」打开弹层并列出 3 个可选事项', await waitFor(`!!document.querySelector('.modal h3') && document.querySelectorAll('.modal .pick').length === 3`), await txt('.modal .mo-body'))
    await js(`[...document.querySelectorAll('.modal .mo-foot .btn--primary')].find(b => b.innerText.includes('提交审批')).click(); true`)
    const titleErr = await waitFor(`!!document.querySelector('.modal .form-error')`)
    check('空标题被前端拦截，弹层不关闭', titleErr && (await txt('.modal .form-error')).includes('请填写变更标题') && await js(`!!document.querySelector('.modal')`), await txt('.modal .form-error'))
    const changeTitle = `依赖实现增加前置并调整排期-${STAMP}`
    const changeReason = '依赖设计评审完成，需在批准前明确前置关系'
    await setVal('.modal .mo-body > input.field', changeTitle)
    await setVal('.modal .mo-body > textarea.field', changeReason)
    await js(`(() => { const pick = [...document.querySelectorAll('.modal .pick')].find(el => el.querySelector('.pick-title')?.textContent.trim() === ${JSON.stringify(titleB)}); pick?.querySelector('input[type=checkbox]').click(); return !!pick; })()`)
    const builderShown = await waitFor(`!!document.querySelector('.modal .dep-builder-row') && !!document.querySelector('.modal .create-dep-select') && !document.querySelector('.modal .create-dep-select').disabled`)
    const depLabels = await js(`({
      item: document.querySelector('.modal .dep-builder-item')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      options: [...document.querySelectorAll('.modal .create-dep-select option')].map(o => o.textContent.trim())
    })`)
    check('勾选事项后出现依赖编辑区，事项标签不重复编号', builderShown && depLabels.item === `${B.code} ${titleB}` && depLabels.options.some((x) => x === `${A.code} ${titleA}`) && depLabels.options.some((x) => x === `${C.code} ${titleC}`), depLabels)
    await setVal('.modal .create-dep-select', A.id)
    await delay(200)
    const chipText = await txt('.modal .dep-chip')
    await setVal('.modal .mo-grid input[type=date]', '2026-12-31')
    const builderAfter = await js(`({
      chip: document.querySelector('.modal .dep-chip')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      due: document.querySelector('.modal .mo-grid input[type=date]')?.value || '',
      note: document.querySelector('.modal .dep-builder-note')?.innerText || '',
      chips: document.querySelectorAll('.modal .dep-chip').length
    })`)
    check('选择前置后显示 + 事项编号/标题标签与说明，日期可填写', builderAfter.chips === 1 && builderAfter.chip.includes(`${A.code} ${titleA}`) && builderAfter.note.includes('批准时统一校验并生效') && builderAfter.due === '2026-12-31', { chipText, builderAfter })
    await shot('01-create-with-dependency')

    await js(`[...document.querySelectorAll('.modal .mo-foot .btn--primary')].find(b => b.innerText.includes('提交审批')).click(); true`)
    const createdUi = await waitFor(`!document.querySelector('.modal') && document.querySelector('.dt-title')?.innerText.trim() === ${JSON.stringify(changeTitle)} && document.querySelectorAll('.cr').length === 1`)
    const pendingState = await js(`({
      id: document.querySelector('.cr.is-active .cr-id')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      current: document.querySelector('.pv-current')?.innerText.trim() || '',
      baseline: document.querySelector('.pv-baseline')?.innerText.trim() || '',
      bar: document.querySelector('.pv-bar')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      history: document.querySelectorAll('.pv-entry').length,
      rejectDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.trim() === '拒绝')?.disabled,
      reviseDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.trim() === '退回')?.disabled,
      approveDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用'))?.disabled,
      depLine: document.querySelector('.td-deps')?.innerText.replace(/\\s+/g, ' ').trim() || ''
    })`)
    check('提交后进入待审批：当前 v0 / 申请基线 v0 / 基线一致，尚无版本记录', createdUi && pendingState.current === 'v0' && pendingState.baseline === 'v0' && pendingState.bar.includes('基线与当前计划一致') && pendingState.history === 0, pendingState)
    check('待审批详情展示新增依赖标签，owner 可退回/拒绝/批准', pendingState.depLine.includes('+ 前置') && pendingState.depLine.includes(A.code) && pendingState.reviseDisabled === false && pendingState.rejectDisabled === false && pendingState.approveDisabled === false, pendingState)
    const cr1Id = must(await req('GET', `/changes?project=${pid}`), '查询变更列表').items?.find((x) => x.title === changeTitle)?.id
    cr1 = cr1Id ? must(await req('GET', `/changes/${cr1Id}`), '查询首份变更') : null
    created.cr1 = cr1Id
    check('首份变更提交 API 语义：pending，基线 v0，after 含依赖 A→B 与意图日期', cr1?.status === 'pending' && cr1?.baselineVersion === 0 && cr1?.after?.items?.some((it) => it.itemId === B.id || it.id === B.id) && (cr1?.after?.text || '').includes('计划调整 1 个事项'), { status: cr1?.status, baseline: cr1?.baselineVersion, afterText: cr1?.after?.text, afterKeys: cr1 ? Object.keys(cr1.after || {}) : [] })
    await shot('02-pending-baseline-v0')

    // ---------- 2) 批准并应用：生成 v1 快照 ----------
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用')).click(); true`)
    const approved = await waitFor(`document.querySelector('.pv-current')?.innerText.trim() === 'v1' && document.querySelectorAll('.pv-entry').length === 1 && document.querySelector('.pv-applied')?.innerText.trim() === 'v1'`)
    const v1 = await js(`({
      current: document.querySelector('.pv-current')?.innerText.trim() || '',
      applied: document.querySelector('.pv-applied')?.innerText.trim() || '',
      entries: document.querySelectorAll('.pv-entry').length,
      tag: document.querySelector('.pv-tag')?.innerText.trim() || '',
      title: document.querySelector('.pv-entry-title')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      summary: document.querySelector('.pv-summary')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      approveDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用'))?.disabled,
      stale: !!document.querySelector('.baseline-alert')
    })`)
    check('点击批准并应用：当前计划变为 v1，已应用为 v1，出现 1 条版本历史', approved && v1.current === 'v1' && v1.applied === 'v1' && v1.entries === 1 && v1.tag === 'v1', v1)
    check('版本历史展示变更单编号/标题/应用事项/新增依赖；无陈旧告警；审批按钮禁用', v1.title.includes('CR-') && v1.title.includes(changeTitle) && v1.summary.includes('应用') && v1.summary.includes(B.code) && v1.summary.includes('新增依赖') && v1.summary.includes(A.code) && v1.approveDisabled === true && v1.stale === false, v1)
    await js(`document.querySelector('.pv-details summary')?.click(); true`)
    await delay(250)
    const snap = await js(`({
      rows: document.querySelectorAll('.pv-snap-row').length,
      bRow: [...document.querySelectorAll('.pv-snap-row')].find(r => r.innerText.includes(${JSON.stringify(B.code)}))?.innerText.replace(/\\s+/g, ' ').trim() || '',
      all: document.querySelector('.pv-snap')?.innerText.replace(/\\s+/g, ' ').trim() || ''
    })`)
    check('展开 v1 快照：3 条事项，依赖项显示 A 编号', snap.rows === 3 && snap.bRow.includes(titleB) && snap.bRow.includes(A.code), snap)
    let detailB = must(await req('GET', `/items/${B.id}`), '读取 B')
    let versions = must(await req('GET', `/projects/${pid}/plan-versions`), '读取版本')
    check('持久化：B 依赖 A、截止 2026-12-31，计划当前 v1 且快照 3 条', detailB.dependsOn?.length === 1 && detailB.dependsOn[0].id === A.id && detailB.dueDate?.startsWith('2026-12-31') && versions.currentVersion === 1 && versions.versions?.length === 1 && versions.versions[0].snapshot?.length === 3, { deps: detailB.dependsOn?.map((x) => x.id), dueDate: detailB.dueDate, current: versions.currentVersion, snap: versions.versions?.[0]?.snapshot?.length })
    await shot('03-approved-v1')

    // ---------- 3) 陈旧基线：字段差异、权限隔离、重新核对并批准 v2 ----------
    const cr2Res = await req('POST', '/changes', {
      projectId: pid, title: `待审批排期调整-${STAMP}`, reason: '验收节奏调整，需提前依赖实现截止日',
      items: [{ itemId: B.id, dueDate: '2026-12-20' }],
    })
    cr2 = must(cr2Res, '创建第二份变更')
    created.cr2 = cr2.id
    check('API 夹具：第二份变更 pending，基线冻结为 v1', cr2.baselineVersion === 1 && cr2.status === 'pending' && cr2.after?.items?.some((it) => it.id === B.id || it.itemId === B.id), { baseline: cr2.baselineVersion, status: cr2.status })
    const patched = await req('PATCH', `/items/${B.id}`, { dueDate: '2027-01-15', reason: '直接调整排期用于验证陈旧基线' })
    check('直接修改 B 截止日为 2027-01-15（不生成新版本）', patched.status === 200 && patched.json?.dueDate?.startsWith('2027-01-15'), patched.status)
    await nav(changesHash(cr2.id))
    const staleShown = await waitFor(`document.querySelector('.dt-title')?.innerText.includes(${JSON.stringify(`待审批排期调整-${STAMP}`)}) && !!document.querySelector('.baseline-alert')`)
    const stale = await js(`({
      crCount: document.querySelectorAll('.cr').length,
      current: document.querySelector('.pv-current')?.innerText.trim() || '',
      baseline: document.querySelector('.pv-baseline')?.innerText.trim() || '',
      alert: document.querySelector('.baseline-alert')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      diffs: [...document.querySelectorAll('.baseline-diff-item')].map(li => li.innerText.replace(/\\s+/g, ' ').trim()),
      rebase: !!document.querySelector('.btn-rebase'),
      approveDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用'))?.disabled,
      history: document.querySelectorAll('.pv-entry').length
    })`)
    check('owner 打开陈旧申请：显示基线告警与截止日期差异（旧基线 → 当前）', staleShown && stale.crCount === 2 && stale.current === 'v1' && stale.baseline === 'v1' && stale.diffs.length === 1 && stale.diffs[0].includes('截止日期') && stale.diffs[0].includes(B.code) && stale.diffs[0].includes(titleB) && stale.diffs[0].includes('12-31') && stale.diffs[0].includes('01-15'), stale)
    check('陈旧申请：owner 有「按当前计划重新核对」按钮，批准按钮禁用，历史仍只有 v1', stale.alert.includes('系统不会自动覆盖') && stale.rebase === true && stale.approveDisabled === true && stale.history === 1, { alert: stale.alert, rebase: stale.rebase, approveDisabled: stale.approveDisabled })
    await shot('04-stale-baseline-alert')

    check('member 表单登录进入工作台', await login('member', `pv_um_${STAMP}`), await js('location.hash'))
    await nav(changesHash(cr2.id))
    const memberStale = await waitFor(`!!document.querySelector('.baseline-alert') && document.querySelector('.dt-title')?.innerText.includes(${JSON.stringify(`待审批排期调整-${STAMP}`)})`)
    const memberView = await js(`({
      rebase: !!document.querySelector('.btn-rebase'),
      hint: document.querySelector('.baseline-hint')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      info: document.querySelector('.decided--info')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      disabled: [...document.querySelectorAll('.ft-actions .btn')].map(b => ({ text: b.innerText.trim(), disabled: b.disabled }))
    })`)
    check('普通 member 查看陈旧申请：无重核按钮，提示等待申请人或 owner 核对，审批按钮全部禁用', memberStale && memberView.rebase === false && memberView.hint.includes('等待申请人或项目 owner 重新核对后才能批准') && memberView.disabled.length === 3 && memberView.disabled.every((b) => b.disabled === true) && memberView.info.includes('当前账号不是项目 owner 或指定审批人'), memberView)
    await shot('05-stale-member-readonly')

    check('owner 再次登录进入工作台', await login('owner', `pv_ui_${STAMP}`), await js('location.hash'))
    await nav(changesHash(cr2.id))
    const ownerAgain = await waitFor(`!!document.querySelector('.baseline-alert') && document.querySelector('.btn-rebase') && !document.querySelector('.btn-rebase').disabled`)
    check('owner 重新打开陈旧申请，重核按钮可用', ownerAgain)
    await js(`document.querySelector('.btn-rebase').click(); true`)
    const rebased = await waitFor(`!document.querySelector('.baseline-alert') && document.querySelector('.pv-bar')?.innerText.includes('基线与当前计划一致') && document.querySelector('.dt-title')?.innerText.includes(${JSON.stringify(`待审批排期调整-${STAMP}`)})`)
    await delay(350)
    const afterRebase = await js(`({
      current: document.querySelector('.pv-current')?.innerText.trim() || '',
      baseline: document.querySelector('.pv-baseline')?.innerText.trim() || '',
      alert: !!document.querySelector('.baseline-alert'),
      entries: document.querySelectorAll('.pv-entry').length,
      approveDisabled: [...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用'))?.disabled
    })`)
    cr2 = must(await req('GET', `/changes/${cr2.id}`), '读取重核后的变更')
    versions = must(await req('GET', `/projects/${pid}/plan-versions`), '重核后读取版本')
    check('点击重新核对：告警消失、基线一致、仍为 v1 且未新增版本、批准恢复可用', rebased && afterRebase.alert === false && afterRebase.current === 'v1' && afterRebase.baseline === 'v1' && afterRebase.entries === 1 && afterRebase.approveDisabled === false, afterRebase)
    const afterRebaseB = cr2?.after?.items?.find((it) => it.id === B.id || it.itemId === B.id)?.after
    const beforeRebaseB = cr2?.before?.items?.find((it) => it.id === B.id)
    check('重核保留申请意图并采用新基线：after 仍为 2026-12-20，before/基线已更新到 2027-01-15', cr2?.baselineReview?.stale === false && cr2?.baselineVersion === 1 && afterRebaseB?.dueDate === '2026-12-20' && beforeRebaseB?.dueDate?.startsWith('2027-01-15') && versions.versions?.length === 1, { stale: cr2?.baselineReview?.stale, afterB: afterRebaseB, beforeB: beforeRebaseB, baselineVersion: cr2?.baselineVersion })
    await shot('06-rebased-awaiting-approval')
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用')).click(); true`)
    const v2 = await waitFor(`document.querySelector('.pv-current')?.innerText.trim() === 'v2' && document.querySelectorAll('.pv-entry').length === 2 && document.querySelector('.pv-applied')?.innerText.trim() === 'v2'`)
    const v2state = await js(`({
      current: document.querySelector('.pv-current')?.innerText.trim() || '',
      applied: document.querySelector('.pv-applied')?.innerText.trim() || '',
      entries: document.querySelectorAll('.pv-entry').length,
      tags: [...document.querySelectorAll('.pv-tag')].map(x => x.innerText.trim()),
      summaries: [...document.querySelectorAll('.pv-summary')].map(x => x.innerText.replace(/\\s+/g, ' ').trim()),
      stale: !!document.querySelector('.baseline-alert')
    })`)
    detailB = must(await req('GET', `/items/${B.id}`), '读取 v2 后 B')
    versions = must(await req('GET', `/projects/${pid}/plan-versions`), 'v2 后读取版本')
    check('批准重核后的申请：生成 v2 并展示 2 条历史，B 截止日生效为 2026-12-20', v2 && v2state.current === 'v2' && v2state.applied === 'v2' && v2state.entries === 2 && v2state.tags.includes('v2') && detailB.dueDate?.startsWith('2026-12-20') && versions.currentVersion === 2 && versions.versions?.length === 2, { v2state, dueDate: detailB.dueDate, current: versions.currentVersion })
    check('v1 历史快照保持冻结（仍为 2026-12-31、仍关联首份变更）', versions.versions?.find((x) => x.version === 1)?.snapshot?.find((it) => it.id === B.id)?.dueDate?.startsWith('2026-12-31') && versions.versions?.find((x) => x.version === 1)?.changeRequestId === cr1?.id, versions.versions?.map((x) => ({ v: x.version, cr: x.changeRequestId, bDue: x.snapshot?.find((it) => it.id === B.id)?.dueDate })))
    await shot('07-approved-v2-history')

    // ---------- 4) 退回修订：理由拦截、无版本生成、详情只读 ----------
    cr3 = must(await req('POST', '/changes', {
      projectId: pid, title: `待退回的排期调整-${STAMP}`, reason: '验证退回修订不产生计划版本',
      items: [{ itemId: C.id, dueDate: '2026-12-25' }],
    }), '创建第三份变更')
    created.cr3 = cr3.id
    await nav(changesHash(cr3.id))
    const cr3Shown = await waitFor(`document.querySelector('.dt-title')?.innerText.trim() === ${JSON.stringify(`待退回的排期调整-${STAMP}`)} && document.querySelectorAll('.pv-entry').length === 2`)
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.trim() === '退回').click(); true`)
    const noReason = await waitFor(`!!document.querySelector('.decided--error')`)
    check('退回缺少审批意见时前端拦截并内联提示', cr3Shown && noReason && (await txt('.decided--error')).includes('退回或拒绝时必须填写理由') && await js(`document.querySelector('.pv-bar')?.innerText.includes('基线与当前计划一致')`), await txt('.decided--error'))
    await setVal('.ft-opinion input.field', '请补充提前后的资源安排与验证结论')
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.trim() === '退回').click(); true`)
    const revisioned = await waitFor(`document.querySelector('.dt-line')?.innerText.includes('需修改') && [...document.querySelectorAll('.ft-actions .btn')].every(b => b.disabled)`)
    await delay(250)
    versions = must(await req('GET', `/projects/${pid}/plan-versions`), '退回后读取版本')
    const vAfterRevise = await js(`({ entries: document.querySelectorAll('.pv-entry').length, tags: [...document.querySelectorAll('.pv-tag')].map(x => x.innerText.trim()), historyHead: (document.querySelector('.version-history .bh-note')?.innerText || '').replace(/\\s+/g, ' ').trim() })`)
    check('退回修订成功：状态变为需修改、三个审批按钮禁用、计划仍为 v2 且历史 2 条', revisioned && versions.currentVersion === 2 && versions.versions?.length === 2 && vAfterRevise.entries === 2 && vAfterRevise.tags.includes('v2') && vAfterRevise.tags.includes('v1') && vAfterRevise.historyHead.includes('共 2 个已生效版本'), { revisioned, current: versions.currentVersion, count: versions.versions?.length, vAfterRevise })
    await shot('08-revised-no-version')

    // ---------- 5) 依赖增量编辑：先读取现有完整前置，再新增 / 移除，不能静默丢掉旧依赖 ----------
    const depTitleAdd = `保留旧依赖并新增前置-${STAMP}`
    const openCreateModal = async (title, reason) => {
      await js(`[...document.querySelectorAll('.page-actions .btn')].find(b => b.innerText.includes('发起变更')).click(); true`)
      await waitFor(`!!document.querySelector('.modal h3') && document.querySelectorAll('.modal .pick').length === 3`)
      await setVal('.modal .mo-body > input.field', title)
      await setVal('.modal .mo-body > textarea.field', reason)
      await js(`(() => { const pick = [...document.querySelectorAll('.modal .pick')].find(el => el.querySelector('.pick-title')?.textContent.trim() === ${JSON.stringify(titleB)}); pick?.querySelector('input[type=checkbox]').click(); return !!pick; })()`)
    }
    await openCreateModal(depTitleAdd, '验证编辑前加载现有完整前置，新增 C 后仍保留已有 A')
    const existingLoaded = await waitFor(`!!document.querySelector('.modal .dep-chip.is-original') && !document.querySelector('.modal .create-dep-select').disabled`)
    const existingView = await js(`({
      chip: document.querySelector('.modal .dep-chip.is-original')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      options: [...document.querySelectorAll('.modal .create-dep-select option')].map(o => o.textContent.trim()),
      note: document.querySelector('.modal .dep-builder-note')?.innerText || ''
    })`)
    check('勾选已有前置的 B：先加载并标记原有 A 为「已有」，选项不重复提供 A 且未改动前不出现依赖调整说明', existingLoaded && existingView.chip.includes(A.code) && existingView.chip.includes('已有') && !existingView.options.some((x) => x.includes(A.code)) && existingView.options.some((x) => x.includes(C.code)) && existingView.note === '', existingView)
    await setVal('.modal .create-dep-select', C.id)
    await delay(180)
    const afterAddDep = await js(`({
      chips: [...document.querySelectorAll('.modal .dep-chip')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
      note: document.querySelector('.modal .dep-builder-note')?.innerText || ''
    })`)
    check('保留原有 A 并追加新前置 C：显示两个前置标签及待审批说明', afterAddDep.chips.length === 2 && afterAddDep.chips.some((x) => x.includes(A.code) && x.includes('已有')) && afterAddDep.chips.some((x) => x.includes(C.code) && x.includes('+')) && afterAddDep.note.includes('批准时统一校验并生效'), afterAddDep)
    await shot('09-dependency-add-preserves-existing')
    await js(`[...document.querySelectorAll('.modal .mo-foot .btn--primary')].find(b => b.innerText.includes('提交审批')).click(); true`)
    await waitFor(`!document.querySelector('.modal') && document.querySelector('.dt-title')?.innerText.trim() === ${JSON.stringify(depTitleAdd)}`)
    const cr4Id = must(await req('GET', `/changes?project=${pid}`), '读取新增依赖申请列表').items?.find((x) => x.title === depTitleAdd)?.id
    const cr4 = cr4Id ? must(await req('GET', `/changes/${cr4Id}`), '读取新增依赖申请') : null
    const cr4AfterB = cr4?.after?.items?.find((it) => it.id === B.id || it.itemId === B.id)?.after
    check('新增依赖申请保存完整目标集合 [A, C]，没有把原有 A 当作可丢弃项', Array.isArray(cr4AfterB?.dependsOn) && cr4AfterB.dependsOn.length === 2 && cr4AfterB.dependsOn.includes(A.id) && cr4AfterB.dependsOn.includes(C.id), { dependsOn: cr4AfterB?.dependsOn })
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用')).click(); true`)
    const v3Shown = await waitFor(`document.querySelector('.pv-current')?.innerText.trim() === 'v3' && document.querySelectorAll('.pv-entry').length === 3`)
    detailB = must(await req('GET', `/items/${B.id}`), '读取 v3 后 B')
    versions = must(await req('GET', `/projects/${pid}/plan-versions`), 'v3 后读取版本')
    check('批准 v3 后 B 同时依赖 A 与 C，版本摘要记录新增 C→B', v3Shown && detailB.dependsOn?.length === 2 && detailB.dependsOn.some((d) => d.id === A.id) && detailB.dependsOn.some((d) => d.id === C.id) && versions.currentVersion === 3 && (versions.versions?.[0]?.summary?.addedDependencies || []).some((d) => d.itemId === B.id && d.dependsOnItemId === C.id), { deps: detailB.dependsOn?.map((d) => d.id), summary: versions.versions?.[0]?.summary })

    const depTitleRemove = `移除旧依赖仅保留新前置-${STAMP}`
    await openCreateModal(depTitleRemove, '验证可移除已有前置，只提交剩余完整目标集合')
    const loadedTwo = await waitFor(`document.querySelectorAll('.modal .dep-chip.is-original').length === 2 && !document.querySelector('.modal .create-dep-select').disabled`)
    await js(`(() => { const chip = [...document.querySelectorAll('.modal .dep-chip.is-original')].find(el => el.innerText.includes(${JSON.stringify(A.code)})); chip?.querySelector('.dep-chip-x')?.click(); return !!chip; })()`)
    await delay(180)
    const afterRemoveDep = await js(`({
      original: [...document.querySelectorAll('.modal .dep-chip.is-original')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
      added: [...document.querySelectorAll('.modal .dep-chip:not(.is-original)')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
      note: document.querySelector('.modal .dep-builder-note')?.innerText || ''
    })`)
    check('再次编辑 B：列出已有 A、C；移除已有 A 后仅保留 C 并显示调整说明', loadedTwo && afterRemoveDep.original.length === 1 && afterRemoveDep.original[0].includes(C.code) && afterRemoveDep.added.length === 0 && afterRemoveDep.note.includes('批准时统一校验并生效'), afterRemoveDep)
    await shot('10-dependency-remove-existing')
    await js(`[...document.querySelectorAll('.modal .mo-foot .btn--primary')].find(b => b.innerText.includes('提交审批')).click(); true`)
    await waitFor(`!document.querySelector('.modal') && document.querySelector('.dt-title')?.innerText.trim() === ${JSON.stringify(depTitleRemove)}`)
    const cr5Id = must(await req('GET', `/changes?project=${pid}`), '读取移除依赖申请列表').items?.find((x) => x.title === depTitleRemove)?.id
    const cr5 = cr5Id ? must(await req('GET', `/changes/${cr5Id}`), '读取移除依赖申请') : null
    const cr5AfterB = cr5?.after?.items?.find((it) => it.id === B.id || it.itemId === B.id)?.after
    check('移除已有依赖的申请保存空前的完整剩余集合 [C]', Array.isArray(cr5AfterB?.dependsOn) && cr5AfterB.dependsOn.length === 1 && cr5AfterB.dependsOn[0] === C.id, { dependsOn: cr5AfterB?.dependsOn })
    await js(`[...document.querySelectorAll('.ft-actions .btn')].find(b => b.innerText.includes('批准并应用')).click(); true`)
    const v4Shown = await waitFor(`document.querySelector('.pv-current')?.innerText.trim() === 'v4' && document.querySelectorAll('.pv-entry').length === 4`)
    detailB = must(await req('GET', `/items/${B.id}`), '读取 v4 后 B')
    versions = must(await req('GET', `/projects/${pid}/plan-versions`), 'v4 后读取版本')
    check('批准 v4 后 B 仅依赖 C、A 依赖已移除；历史 v1–v4 共 4 条且摘要记录移除', v4Shown && detailB.dependsOn?.length === 1 && detailB.dependsOn[0].id === C.id && versions.currentVersion === 4 && versions.versions?.length === 4 && (versions.versions?.[0]?.summary?.removedDependencies || []).some((d) => d.itemId === B.id && d.dependsOnItemId === A.id), { deps: detailB.dependsOn?.map((d) => d.id), summary: versions.versions?.[0]?.summary })
    await shot('11-approved-v4-dependencies')

    const realErrors = [...new Set(errors)].filter((e) => !/favicon|ResizeObserver|Download the Vue devtools|Failed to load resource.*favicon/i.test(e))
    check('浏览器无运行时异常/非预期控制台错误', realErrors.length === 0, realErrors.slice(0, 6))
  } finally {
    try { if (cdp) await cdp.close?.() } catch { /* ignore */ }
    try { waitStop(chromeProc) } catch { /* ignore */ }
  }
} catch (error) {
  fails += 1
  console.log('  FATAL ' + (error?.stack || error))
} finally {
  function waitStop(proc) { try { if (proc) stopChild(proc) } catch { /* ignore */ } }
  writeFileSync(path.join(ROOT, '.runtime', `ui-plan-version-ids-${STAMP}.json`), JSON.stringify({ stamp: STAMP, ...created }, null, 2))
  console.log(`\nUI_PLAN_VERSION checks=${checks} fails=${fails} STAMP=${STAMP}`)
  console.log(`TEST_IDS ${JSON.stringify({ stamp: STAMP, pid, users: created })}`)
  process.exit(fails === 0 ? 0 : 1)
}
