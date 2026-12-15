// FR-10 贡献证据界面端到端回归（真实 HTTP + MySQL 测试实例 + 无头 Chrome，CDP，无第三方依赖）。
// 覆盖：空态与文案、提交证据弹层与字段校验、按事实生成草稿（重复生成不重复建）、确认、异议与处理（退回补充）、
// 成员本人视角（固定成员、补充证据追加佐证返待确认）、只读 viewer、更正字段级历史、状态筛选/查看全部、CSV 导出（BOM/14 列/RFC4180）、
// 真实界面操作触发的通知与 API 最终一致性。夹具走真实 HTTP；界面操作全部走浏览器 DOM 事件。
// 产出：.runtime/shots/contrib-01..18-*.png 截图、.runtime/downloads-contrib 下载文件；所有临时用户/项目使用唯一戳并在 e2e 测试库中隔离。

import path from 'node:path'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { Cdp, ROOT, S, addResult, ctx, evalJs, getFreePort, launchChrome, runCheck, stopChild } from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

export async function runContribUiChecks() {
  const API = String(ctx.apiBase || '').replace(/\/+$/, '')
  const WEB = String(S.webBase || '').replace(/\/+$/, '')
  const title = 'UI-CONTRIB 贡献证据界面全流程：空态/提交/事实生成/确认/异议处理/补充/更正/只读/筛选/CSV/通知'
  if (!API || !WEB) {
    addResult(G, 'UI-CONTRIB', title, null, '缺少 apiBase 或 webBase（未启动静态托管/API），跳过浏览器贡献界面检查')
    return
  }
  await runCheck(G, 'UI-CONTRIB', title, async (c) => {
    const SHOTS = path.join(ROOT, '.runtime', 'shots')
    const DL = path.join(ROOT, '.runtime', 'downloads-contrib')
    const PROFILE = path.join(ROOT, '.runtime', 'chrome-contrib-check-' + process.pid)
    mkdirSync(SHOTS, { recursive: true })
    rmSync(DL, { recursive: true, force: true })
    mkdirSync(DL, { recursive: true })
    let passed = 0
    let fails = 0
    let fatal = null
    const failures = []
    function check(name, cond, extra = '') {
      if (cond) { passed += 1; return }
      fails += 1
      const detail = typeof extra === 'string' ? extra : JSON.stringify(extra)
      failures.push(name + (detail ? '（' + String(detail).slice(0, 260) + '）' : ''))
    }
    function info() { /* 逐条明细仅在调用方调试时使用 */ }
const STAMP = Date.now().toString().slice(-6)
const PASSWORD = 'demo123456'
const PNAME = `贡献界面验证 ${STAMP}`
const PKEY = `CTU${STAMP.slice(-4)}`
const OWNER_NAME = `贡献界面负责人-${STAMP}`
const MEMBER_NAME = `交付成员甲-${STAMP}`
const VIEWER_NAME = `只读观察者-${STAMP}`
const T1 = `UI 联调交付-${STAMP}`
const T1_SUMMARY = '完成接口联调并交付联调记录'
const T1_CORR = `UI 联调交付（修订）-${STAMP}`
const T1_SUMMARY2 = '完成联调、压测与验收复核（已修订）'
const ITEM_TITLE = `联调交付验收记录-${STAMP}`
const FACT_TITLE = '项目事实贡献汇总'

function makeClient() {
  let cookie = ''
  return {
    get cookie() { return cookie },
    get sid() { return cookie.split('=')[1] || '' },
    async req(method, p, body) {
      const res = await fetch(API + p, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await res.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch { /* ignore */ }
      const sc = res.headers.getSetCookie?.() || []
      const sid = sc.find((c) => c.startsWith('hesio_session='))
      if (sid) cookie = sid.split(';')[0]
      return { status: res.status, json, text }
    },
  }
}

async function waitFile(prefix, timeoutMs = 12000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const pending = readdirSync(DL).some((f) => f.endsWith('.crdownload'))
      const f = readdirSync(DL).find((x) => x.startsWith(prefix) && !x.endsWith('.crdownload') && statSync(path.join(DL, x)).size > 0)
      if (f && !pending) return path.join(DL, f)
    } catch { /* not yet */ }
    await delay(120)
  }
  return null
}

let chrome = null
let cdp = null
const testIds = { projectId: '', users: [], itemId: '' }

try {
  // ---------- 准备数据（API 仅用于夹具，界面操作全部走浏览器） ----------
  const owner = makeClient()
  const member = makeClient()
  const viewer = makeClient()
  let r = await owner.req('POST', '/auth/register', { username: `ct_ui_o_${STAMP}`, name: OWNER_NAME, password: PASSWORD })
  check('注册临时 owner 201', r.status === 201, r.text.slice(0, 200))
  const ownerId = r.json.user.id
  r = await member.req('POST', '/auth/register', { username: `ct_ui_a_${STAMP}`, name: MEMBER_NAME, password: PASSWORD })
  check('注册临时 member 201', r.status === 201, r.text.slice(0, 200))
  const memberId = r.json.user.id
  r = await viewer.req('POST', '/auth/register', { username: `ct_ui_v_${STAMP}`, name: VIEWER_NAME, password: PASSWORD })
  check('注册临时 viewer 201', r.status === 201, r.text.slice(0, 200))
  const viewerId = r.json.user.id
  testIds.users = [ownerId, memberId, viewerId]
  r = await owner.req('POST', '/projects', { name: PNAME, goal: '验证贡献确认页面的完整界面流程：提交、生成、确认、异议、处理、补充、更正、筛选与导出', key: PKEY })
  check('创建项目 201', r.status === 201, r.text.slice(0, 240))
  const pid = r.json.id
  testIds.projectId = pid
  r = await owner.req('POST', `/projects/${pid}/members`, { userId: memberId, role: 'member' })
  check('加入 member 成功', r.status === 200 || r.status === 201, r.text.slice(0, 200))
  r = await owner.req('POST', `/projects/${pid}/members`, { userId: viewerId, role: 'viewer' })
  check('加入 viewer 成功', r.status === 200 || r.status === 201, r.text.slice(0, 200))
  const stages = (await owner.req('GET', `/projects/${pid}/stages`)).json?.items || []
  const stageId = stages[0]?.id
  r = await owner.req('POST', '/items', {
    projectId: pid, title: ITEM_TITLE, description: '用于贡献事实生成的已完成事项', type: 'task', status: 'done',
    ownerId, stageId, acceptance: [{ text: '接口联调完成并可验收', done: true }],
  })
  check('创建已完成事项 201', r.status === 201, r.text.slice(0, 300))
  const itemId = r.json?.item?.id || r.json?.id || ''
  testIds.itemId = itemId
  info('ids', { pid, ownerId, memberId, viewerId, itemId, itemCode: r.json?.item?.code || r.json?.code })
  if (!itemId) throw new Error('未能解析事项 id')

  // ---------- 打开无头 Chrome ----------
  const port = await getFreePort()
  chrome = await launchChrome(port, PROFILE)
  cdp = await Cdp.connect(port)
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
  const errors = []
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'exception'))
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
  })
  try {
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL })
  } catch {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })
  }
  const setSession = (sid) => cdp.send('Network.setCookie', { name: 'hesio_session', value: sid, url: WEB + '/', httpOnly: true, sameSite: 'Lax' })
  const js = (expr) => evalJs(cdp, expr)
  async function shot(name) {
    const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(SHOTS, name), Buffer.from(res.data, 'base64'))
  }
  async function waitFor(expr, timeoutMs = 10000, label = expr.slice(0, 80)) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      try { if (await js(expr)) return true } catch { /* retry */ }
      await delay(120)
    }
    info('wait timeout', label)
    return false
  }
  const nav = async (hashQuery) => {
    await cdp.send('Page.navigate', { url: `${WEB}/?ui=${hashQuery}#/contribution?project=${pid}` })
    await delay(500)
  }
  const toastText = () => js(`document.querySelector('.toast-message')?.textContent.replace(/\\s+/g, ' ').trim() || ''`)
  const toastClass = () => js(`document.querySelector('.toast')?.className || ''`)
  async function waitToast(tone, includes, timeoutMs = 9000) {
    return waitFor(`(() => { const t = document.querySelector('.toast--${tone} .toast-message'); return Boolean(t && t.textContent.includes(${JSON.stringify(includes)})); })()`, timeoutMs, `toast ${tone} ${includes}`)
  }
  async function dismissToast() {
    await js(`document.querySelector('.toast-close')?.click(); 'closed'`)
    await delay(120)
  }
  const loadedRows = (n) => `(() => { const h = document.querySelector('.page-title')?.textContent.trim(); const cards = document.querySelectorAll('.item-panel').length; return h === '贡献确认' && !document.querySelector('.state-panel')?.textContent.includes('正在加载') && cards === ${n}; })()`

  async function clickByText(scopeSel, text, exact = false) {
    return js(`(() => {
      const nodes = [...document.querySelectorAll(${JSON.stringify(scopeSel)})];
      const norm = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
      const el = nodes.find((n) => n.offsetParent !== null && ${exact ? `norm(n) === ${JSON.stringify(text)}` : `norm(n).includes(${JSON.stringify(text)})`});
      if (!el) return 'missing:' + nodes.map(norm).join('|');
      if (el.disabled) return 'disabled:' + norm(el);
      el.click();
      return 'ok';
    })()`)
  }
  async function clickInCard(title, btnText) {
    return js(`(() => {
      const norm = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
      const card = [...document.querySelectorAll('.item-panel')].find((el) => norm(el.querySelector('.ce-title')).replace(/^v\\d+/, '') === ${JSON.stringify(title)} || norm(el.querySelector('.ce-title')) === ${JSON.stringify(title)});
      if (!card) return 'no-card';
      const btn = [...card.querySelectorAll('.mem-acts button')].find((b) => norm(b) === ${JSON.stringify(btnText)});
      if (!btn) return 'no-btn:' + [...card.querySelectorAll('.mem-acts button')].map(norm).join('|');
      if (btn.disabled) return 'disabled';
      btn.click();
      return 'ok';
    })()`)
  }
  async function setInput(selector, value) {
    return js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return 'missing';
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`)
  }
  async function setFieldByLabel(scopeSel, labelIncludes, value) {
    return js(`(() => {
      const field = [...document.querySelectorAll(${JSON.stringify(scopeSel)} + ' .ce-field')].find((f) => (f.querySelector('.label')?.textContent || '').includes(${JSON.stringify(labelIncludes)}));
      if (!field) return 'missing-field';
      const el = field.querySelector('input:not([type=checkbox]):not([type=radio]), textarea, select');
      if (!el) return 'missing-control';
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      return el.value;
    })()`)
  }
  const snapshot = () => js(`(() => {
    const norm = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
    const cards = [...document.querySelectorAll('.item-panel')].map((card) => ({
      member: norm(card.querySelector('.ip-title')),
      memberCode: norm(card.querySelector('.ip-code')),
      status: norm(card.querySelector('.ip-head .pill')),
      statusClass: card.querySelector('.ip-head .pill')?.className || '',
      title: norm(card.querySelector('.ce-title')),
      source: norm(card.querySelector('.ce-source')),
      sourceClass: card.querySelector('.ce-source')?.className || '',
      rev: norm(card.querySelector('.ce-rev')),
      summary: norm(card.querySelector('.ce-summary')),
      items: [...card.querySelectorAll('.mem-items .chip')].map(norm),
      types: [...card.querySelectorAll('.ce-type')].map(norm),
      ev: [...card.querySelectorAll('.ce-ev li')].map(norm),
      kindLine: norm(card.querySelector('.mem-kind')),
      note: norm(card.querySelector('.mem-note')),
      buttons: [...card.querySelectorAll('.mem-acts button')].map((b) => norm(b)),
      historyBtn: norm(card.querySelector('.ce-mini')),
      history: card.querySelector('.ce-timeline') ? [...card.querySelectorAll('.ce-timeline > li')].map(norm) : null,
    }));
    return {
      cards,
      hash: location.hash,
      h1: norm(document.querySelector('.page-title')),
      sub: norm(document.querySelector('.page-sub')),
      crumb: norm(document.querySelector('.crumb-line')),
      projectSel: document.querySelector('.proj-select')?.value || '',
      projectOpt: norm(document.querySelector('.proj-select')?.selectedOptions?.[0]),
      chips: [...document.querySelectorAll('.ce-chip')].map(norm),
      stats: [...document.querySelectorAll('.sum-item .si-n')].map(norm),
      sumNote: norm(document.querySelector('.sum-note')),
      toolbarNote: norm(document.querySelector('.ce-toolbar-note')),
      roleNote: norm(document.querySelector('.list > p.note')),
      statePanel: norm(document.querySelector('.list .state-panel')),
      emptyAction: norm(document.querySelector('.list .state-panel .btn')),
      actions: [...document.querySelectorAll('.page-actions button, .page-actions select')].map((b) => ({ tag: b.tagName, text: b.tagName === 'SELECT' ? norm(b.selectedOptions?.[0]) : norm(b), disabled: Boolean(b.disabled) })),
      people: [...document.querySelectorAll('.side .pp')].map((p) => ({ name: norm(p.querySelector('.pp-name')), n: norm(p.querySelector('.pp-n')) })),
      points: [...document.querySelectorAll('.side .points li')].map(norm),
      sideActs: norm(document.querySelector('.side .side-acts')),
      modal: document.querySelector('.ce-modal') ? {
        title: norm(document.querySelector('.ce-modal .mo-head h3')),
        note: [...document.querySelectorAll('.ce-modal .mo-body > p.note')].map(norm),
        selects: [...document.querySelectorAll('.ce-modal select')].map((s) => ({ value: s.value, options: [...s.options].map((o) => norm(o)), disabled: s.disabled })),
        static: norm(document.querySelector('.ce-modal .ce-static')),
        kinds: [...document.querySelectorAll('.ce-modal .ce-kind')].map((k) => ({ text: norm(k), on: k.classList.contains('is-on') })),
        checks: [...document.querySelectorAll('.ce-modal .ce-check')].map((k) => ({ text: norm(k), on: k.classList.contains('is-on') })),
        evRows: [...document.querySelectorAll('.ce-modal .ce-ev-row')].map((row) => [...row.querySelectorAll('input')].map((i) => i.value)),
        genText: norm(document.querySelector('.ce-modal .ce-gen-result')),
        genSum: norm(document.querySelector('.ce-modal .ce-gen-sum')),
        outcomes: [...document.querySelectorAll('.ce-modal .ce-outcome-opt')].map((o) => ({ text: norm(o), on: o.classList.contains('is-on') })),
        buttons: [...document.querySelectorAll('.ce-modal .mo-foot button')].map((b) => ({ text: norm(b), disabled: b.disabled })),
        error: norm(document.querySelector('.ce-modal .form-error')),
      } : null,
      toast: { text: norm(document.querySelector('.toast-message')), cls: document.querySelector('.toast')?.className || '' },
    };
  })()`)
  const getCard = (snap, title) => (snap.cards || []).find((c) => c.title === title)

  // ============================================================ owner：空态
  await setSession(owner.sid)
  await nav('owner')
  check('owner 打开贡献确认页（真实接口，空态）', await waitFor(`(() => { const st = document.querySelector('.state-panel')?.textContent || ''; return document.querySelector('.page-title')?.textContent.trim() === '贡献确认' && !st.includes('正在加载') && st.includes('当前项目还没有贡献记录') && document.querySelectorAll('.item-panel').length === 0 && [...document.querySelectorAll('.page-actions button')].some((b) => b.textContent.trim() === '提交证据' && !b.disabled); })()`, 12000, 'owner empty page'))
  let s = await snapshot()
  info('empty snapshot', { hash: s.hash, chips: s.chips, stats: s.stats, actions: s.actions })
  check('页面标题/副标题/空态文案正确', s.h1 === '贡献确认' && s.sub.includes('记录可核验的协作证据') && s.statePanel.includes('当前项目还没有贡献记录') && s.statePanel.includes('按事实生成'), s.statePanel)
  check('owner 顶部动作：按事实生成/提交证据/刷新/导出复盘可用，全部确认禁用', s.actions.some((a) => a.text === '按事实生成' && !a.disabled) && s.actions.some((a) => a.text === '提交证据' && !a.disabled) && s.actions.some((a) => a.text === '全部确认' && a.disabled), s.actions)
  check('项目下拉选中临时项目', s.projectSel === pid && s.projectOpt === PNAME, s.projectOpt)
  check('空态筛选计数全 0、四项汇总为 0、汇总说明可读', s.chips.join('|') === '全部 0|待确认 0|已确认 0|有异议 0' && s.stats.join(',') === '0,0,0,0' && s.sumNote.includes('历史可追溯') && s.sumNote.includes('更正会记录字段前后差异'), { chips: s.chips, stats: s.stats, note: s.sumNote })
  check('空态复盘要点与按成员汇总区域存在', s.points[0].includes('当前没有待确认的贡献证据') && s.sideActs.includes('生成复盘报告'), s.points)
  await shot('contrib-01-empty.png')

  // ============================================================ owner：提交证据弹层
  info('click 提交证据', await clickByText('.page-actions button', '提交证据', true))
  check('提交证据弹层打开', await waitFor(`document.querySelector('.ce-modal .mo-head h3')?.textContent.trim() === '提交贡献证据'`, 4000, 'create modal'))
  s = await snapshot()
  info('create modal initial', { member: s.modal.selects, kinds: s.modal.kinds, checks: s.modal.checks })
  check('提交弹层：owner 可见成员下拉默认本人，选项仅负责人+成员', s.modal.selects.length === 1 && s.modal.selects[0].value === ownerId && s.modal.selects[0].options.length === 3 && s.modal.selects[0].options[0] === '请选择贡献成员' && s.modal.selects[0].options[1].includes('（负责人）') && s.modal.selects[0].options[2].includes('（成员）') && !s.modal.selects[0].disabled, s.modal.selects)
  check('提交弹层：四类贡献类型带说明可选、默认未勾选；事项可勾选；默认 1 行佐证', s.modal.kinds.length === 4 && s.modal.kinds.every((k) => !k.on) && s.modal.kinds.map((k) => k.text).join('|').includes('交付完成并交付工作成果') && s.modal.checks.length === 1 && s.modal.checks[0].text.includes(ITEM_TITLE) && s.modal.evRows.length === 1, s.modal.kinds)
  await shot('contrib-02-create-modal.png')
  info('set member', await js(`(() => { const el = document.querySelector('.ce-modal select.field'); el.value = ${JSON.stringify(memberId)}; el.dispatchEvent(new Event('change', { bubbles: true })); return el.value; })()`))
  info('set title', await setInput('.ce-modal input[placeholder^="例如：完成接口联调"]', T1))
  info('set summary', await setInput('.ce-modal textarea[placeholder^="可选：简述成果范围"]', T1_SUMMARY))
  info('kind 交付', await clickByText('.ce-modal .ce-kind', '交付', false))
  info('kind 复核', await clickByText('.ce-modal .ce-kind', '复核', false))
  info('item check', await clickByText('.ce-modal .ce-check', ITEM_TITLE, false))
  info('ev1 label', await setInput('.ce-modal .ce-ev-row input[placeholder^="佐证说明"]', '联调记录'))
  info('ev1 ref', await setInput('.ce-modal .ce-ev-row input[placeholder^="来源标识"]', `commit:ui-${STAMP}`))
  check('添加佐证行 → 2 行', await js(`(() => { document.querySelector('.ce-modal .ce-add-ev').click(); return document.querySelectorAll('.ce-modal .ce-ev-row').length; })()`) === '1' ? false : (await js(`document.querySelectorAll('.ce-modal .ce-ev-row').length`)) === 2)
  info('ev2 label', await setInput('.ce-modal .ce-ev-row:nth-of-type(2) input[placeholder^="佐证说明"]', '验收截图'))
  info('ev2 ref', await setInput('.ce-modal .ce-ev-row:nth-of-type(2) input[placeholder^="来源标识"]', 'shot:ui-01'))
  s = await snapshot()
  check('表单状态：成员=甲、类型选中交付+复核、关联事项、2 行佐证已填', s.modal.selects[0].value === memberId && s.modal.kinds.filter((k) => k.on).map((k) => k.text).join('|').includes('交付') && s.modal.kinds.filter((k) => k.on).length === 2 && s.modal.checks[0].on === true && s.modal.evRows.length === 2 && s.modal.evRows[0].join(',') === `联调记录,commit:ui-${STAMP}` && s.modal.evRows[1].join(',') === '验收截图,shot:ui-01', { sel: s.modal.selects[0].value, kinds: s.modal.kinds.filter((k) => k.on), ev: s.modal.evRows })
  info('submit create', await clickByText('.ce-modal .mo-foot button', '提交证据', true))
  check('提交证据成功 toast（待负责人确认）', await waitToast('success', `已提交贡献证据「${T1}」，等待负责人确认`), `${await toastClass()} :: ${await toastText()}`)
  check('列表出现新记录且弹层关闭', await waitFor(`(() => { const card = [...document.querySelectorAll('.item-panel')].find((c) => c.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); return Boolean(card) && !document.querySelector('.ce-modal'); })()`, 8000, 'created card'))
  await dismissToast()
  s = await snapshot()
  info('cards after create', { loading: await js(`Boolean(document.querySelector('.list .state-panel'))`), cards: s.cards.map((c) => ({ title: c.title, member: c.member, status: c.status })) })
  let c1 = getCard(s, T1)
  info('created card', c1)
  if (!c1) throw new Error('created card snapshot missing; cards=' + JSON.stringify(s.cards.map((c) => c.title)))
  check('新记录：成员甲/人工提交/待确认/v1，关联事项与两类标签、两条佐证、2 条事实记录', c1.member === MEMBER_NAME && c1.source === '人工提交' && c1.sourceClass.includes('ce-source--manual') && c1.status === '待确认' && c1.rev === 'v1' && c1.items.length === 1 && c1.items[0].includes(ITEM_TITLE) && c1.types.join('|') === '交付|复核' && c1.ev.some((e) => e.includes('联调记录')) && c1.ev.some((e) => e.includes(`commit:ui-${STAMP}`)) && c1.ev.some((e) => e.includes('验收截图')) && c1.kindLine.includes('2 条事实记录'), c1)
  check('新记录：owner 待确认操作含 确认/异议/补充/更正；计数与汇总刷新', c1.buttons.join('|') === '确认|异议|补充|更正' && s.chips.join('|') === '全部 1|待确认 1|已确认 0|有异议 0' && s.stats.slice(0, 3).join(',') === '1,0,0' && s.stats[3] === '1', { buttons: c1.buttons, chips: s.chips, stats: s.stats })
  check('右栏按成员汇总与复盘要点反映新记录', s.people.length === 1 && s.people[0].name === MEMBER_NAME && s.people[0].n === '1' && s.points[0].includes('当前有 1 条贡献证据待确认'), { people: s.people, points: s.points })
  await shot('contrib-03-created.png')
  info('expand history', await js(`(() => { const card = [...document.querySelectorAll('.item-panel')][0]; card.querySelector('.ce-mini').click(); return 'ok'; })()`))
  check('展开变更历史：1 条「提交证据」事件', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); return c?.querySelectorAll('.ce-timeline > li').length === 1 && c.querySelector('.ce-timeline').textContent.includes('提交证据'); })()`, 3000, 'history expanded'))
  s = await snapshot()
  info('history v1', getCard(s, T1).history)
  await shot('contrib-04-history-v1.png')

  // ============================================================ owner：按事实生成
  info('click 按事实生成', await clickByText('.page-actions button', '按事实生成', true))
  check('按事实生成弹层打开', await waitFor(`document.querySelector('.ce-modal .mo-head h3')?.textContent.trim() === '按项目事实生成贡献草稿'`, 4000, 'generate modal'))
  s = await snapshot()
  info('generate modal', { note: s.modal.note, selects: s.modal.selects, buttons: s.modal.buttons })
  check('生成弹层说明：客观事实、不调用 AI、可重复生成且自动跳过已引用事实', s.modal.note.some((n) => n.includes('不调用 AI 模型') && n.includes('已完成事项的负责人') && n.includes('不会重复生成')) && s.modal.selects.length === 1 && s.modal.selects[0].value === '' && s.modal.selects[0].options[0].includes('全部成员'), s.modal.note)
  await shot('contrib-05-generate-modal.png')
  info('submit generate', await clickByText('.ce-modal .mo-foot button', '生成草稿', true))
  check('生成成功 toast（1 条待确认草稿）', await waitToast('success', '已根据项目事实生成 1 条待确认草稿'), `${await toastClass()} :: ${await toastText()}`)
  check('生成结果区展示本次生成草稿', await waitFor(`(() => { const r = document.querySelector('.ce-modal .ce-gen-result'); return Boolean(r && r.textContent.includes('本次生成 1 条草稿') && r.textContent.includes(${JSON.stringify(FACT_TITLE)}) && r.textContent.includes('交付')); })()`, 4000, 'generate result'))
  s = await snapshot()
  info('generate result', { sum: s.modal.genSum, text: s.modal.genText, buttons: s.modal.buttons })
  check('生成结果弹层按钮变为 完成 / 再次生成', s.modal.buttons.map((b) => b.text).join('|') === '完成|再次生成', s.modal.buttons)
  await shot('contrib-06-generated.png')
  await dismissToast()
  info('generate again', await clickByText('.ce-modal .mo-foot button', '再次生成', true))
  check('重复生成不重复建草稿：info toast 无可生成事实', await waitToast('info', '没有新的可生成事实', 9000), `${await toastClass()} :: ${await toastText()}`)
  check('重复生成结果：本次生成 0 条', await waitFor(`document.querySelector('.ce-modal .ce-gen-sum')?.textContent.includes('本次生成 0 条草稿')`, 4000, 'generate 0'))
  const apiAfterGen = await owner.req('GET', `/contributions?project=${pid}`)
  check('API 复核：生成后仍仅 2 条记录（无重复草稿）', apiAfterGen.status === 200 && apiAfterGen.json?.items?.length === 2, apiAfterGen.text.slice(0, 200))
  await dismissToast()
  info('close generate', await clickByText('.ce-modal .mo-foot button', '完成', true))
  check('关闭生成弹层后列表显示事实草稿（事实生成/待确认/v1）', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(FACT_TITLE)}); return Boolean(c) && c.querySelector('.ce-source')?.textContent.trim() === '事实生成' && !document.querySelector('.ce-modal'); })()`, 5000, 'generated card'))
  s = await snapshot()
  const d1 = getCard(s, FACT_TITLE)
  info('generated card', d1)
  check('事实草稿：成员=负责人、来源=事实生成、待确认/v1、交付类型、含客观事实佐证', d1.member === OWNER_NAME && d1.sourceClass.includes('ce-source--generated') && d1.status === '待确认' && d1.rev === 'v1' && d1.types.includes('交付') && d1.ev.length >= 1 && d1.kindLine.includes('条事实记录'), d1)
  check('事实草稿：owner 待确认操作齐全；统计更新为 2 条待确认', d1.buttons.join('|') === '确认|异议|补充|更正' && s.chips.join('|') === '全部 2|待确认 2|已确认 0|有异议 0', { buttons: d1.buttons, chips: s.chips })
  await shot('contrib-07-two-pending.png')

  // ============================================================ owner：确认事实草稿
  info('confirm generated', await clickInCard(FACT_TITLE, '确认'))
  check('确认贡献成功 toast', await waitToast('success', `已确认 ${OWNER_NAME} 的贡献`), `${await toastClass()} :: ${await toastText()}`)
  check('事实草稿状态变为已确认 v2', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(FACT_TITLE)}); return c?.querySelector('.ip-head .pill')?.textContent.trim() === '已确认' && c.querySelector('.ce-rev')?.textContent.trim() === 'v2'; })()`, 5000, 'd1 confirmed'))
  await dismissToast()
  s = await snapshot()
  const d1c = getCard(s, FACT_TITLE)
  check('已确认记录：Pill 完成态、按钮变为 异议/补充/更正、历史 2 条', d1c.statusClass.includes('pill--done') && d1c.buttons.join('|') === '异议|补充|更正' && s.chips.join('|') === '全部 2|待确认 1|已确认 1|有异议 0' && s.stats.slice(0, 3).join(',') === '1,1,0', { cls: d1c.statusClass, buttons: d1c.buttons, chips: s.chips })
  info('d1 history after confirm', await js(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(FACT_TITLE)}); c.querySelector('.ce-mini').click(); return 'ok'; })()`))
  check('已确认历史包含 确认贡献 事件（提交,确认）', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(FACT_TITLE)}); const li = c?.querySelectorAll('.ce-timeline > li'); return li?.length === 2 && li[1].textContent.includes('确认贡献') && !li[1].textContent.includes('提出异议'); })()`, 3000, 'd1 history'))

  // ============================================================ owner：异议 → 处理（退回补充）
  info('open dispute', await clickInCard(T1, '异议'))
  check('异议弹层打开并提示成员与记录', await waitFor(`document.querySelector('.ce-modal .mo-head h3')?.textContent.trim() === '提出异议' && document.querySelector('.ce-modal .mo-body').textContent.includes(${JSON.stringify(T1)}) && document.querySelector('.ce-modal .mo-body').textContent.includes(${JSON.stringify(MEMBER_NAME)})`, 4000, 'dispute modal'))
  s = await snapshot()
  await shot('contrib-08-dispute-modal.png')
  info('dispute submit empty note', await clickByText('.ce-modal .mo-foot button', '提交异议', true))
  check('异议理由留空：前端校验错误提示、弹层保持', await waitFor(`document.querySelector('.ce-modal .form-error')?.textContent.includes('提出异议时必须填写理由')`, 3000, 'dispute error') && (await js(`Boolean(document.querySelector('.ce-modal'))`)))
  info('dispute note', await setInput('.ce-modal textarea', '交付范围与验收记录不一致'))
  info('submit dispute', await clickByText('.ce-modal .mo-foot button', '提交异议', true))
  check('异议提交成功 toast', await waitToast('success', '异议已提交，等待项目负责人处理'), `${await toastClass()} :: ${await toastText()}`)
  check('记录变为有异议 v2，弹层关闭', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); return c?.querySelector('.ip-head .pill')?.textContent.trim() === '有异议' && c.querySelector('.ce-rev')?.textContent.trim() === 'v2' && !document.querySelector('.ce-modal'); })()`, 5000, 'disputed card'))
  await dismissToast()
  s = await snapshot()
  let cDis = getCard(s, T1)
  info('disputed card', { status: cDis.status, rev: cDis.rev, note: cDis.note, buttons: cDis.buttons })
  check('异议期间：状态有异议、备注显示异议说明、owner 仅可处理异议/更正（无确认、无补充）', cDis.statusClass.includes('pill--block') && cDis.note.includes('异议说明：交付范围与验收记录不一致') && cDis.buttons.join('|') === '处理异议|更正' && s.chips.join('|') === '全部 2|待确认 0|已确认 1|有异议 1' && s.stats.slice(0, 3).join(',') === '0,1,1', { note: cDis.note, buttons: cDis.buttons })
  await shot('contrib-09-disputed.png')

  info('open resolve', await clickInCard(T1, '处理异议'))
  check('处理异议弹层打开并展示异议说明', await waitFor(`(() => { const m = document.querySelector('.ce-modal'); return m?.querySelector('.mo-head h3')?.textContent.trim() === '处理贡献异议' && m.textContent.includes('交付范围与验收记录不一致'); })()`, 4000, 'resolve modal'))
  s = await snapshot()
  check('处理弹层：两个单选默认确认贡献、处理说明', s.modal.outcomes.length === 2 && s.modal.outcomes[0].on === true && s.modal.outcomes[1].on === false && s.modal.outcomes[1].text.includes('退回补充'), s.modal.outcomes)
  info('pick pending', await clickByText('.ce-modal .ce-outcome-opt', '退回补充', false))
  info('resolve note', await setInput('.ce-modal textarea', '请补充压测佐证并更新说明'))
  s = await snapshot()
  check('处理弹层切换为「退回补充」选中', s.modal.outcomes[1].on === true && s.modal.outcomes[0].on === false, s.modal.outcomes)
  await shot('contrib-10-resolve-modal.png')
  info('submit resolve', await clickByText('.ce-modal .mo-foot button', '提交处理', true))
  check('处理异议成功 toast（退回补充）', await waitToast('success', '已退回补充，记录回到待确认'), `${await toastClass()} :: ${await toastText()}`)
  check('记录回到待确认 v3，备注清空', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); return c?.querySelector('.ip-head .pill')?.textContent.trim() === '待确认' && c.querySelector('.ce-rev')?.textContent.trim() === 'v3' && !c.querySelector('.mem-note') && !document.querySelector('.ce-modal'); })()`, 5000, 'resolved card'))
  await dismissToast()
  s = await snapshot()
  let cRes = getCard(s, T1)
  info('resolved card', { status: cRes.status, rev: cRes.rev, buttons: cRes.buttons, history: cRes.history, chips: s.chips })
  check('退回补充后 owner 可再次确认；统计为待确认 1 / 已确认 1', cRes.buttons.join('|') === '确认|异议|补充|更正' && s.chips.join('|') === '全部 2|待确认 1|已确认 1|有异议 0', { buttons: cRes.buttons, chips: s.chips })
  check('历史展开保留且含 提交证据→提出异议→处理异议·退回补充', Array.isArray(cRes.history) && cRes.history.length === 3 && cRes.history[0].includes('提交证据') && cRes.history[1].includes('提出异议') && cRes.history[1].includes('交付范围与验收记录不一致') && cRes.history[2].includes('处理异议 · 退回补充') && cRes.history[2].includes('请补充压测佐证并更新说明'), cRes.history)
  await shot('contrib-11-resolved.png')

  // ============================================================ owner：导出复盘 CSV
  info('click 导出复盘', await clickByText('.page-actions button', '导出复盘', true))
  check('导出复盘 CSV：成功 toast', await waitToast('success', '已导出当前项目的贡献证据 CSV'), `${await toastClass()} :: ${await toastText()}`)
  const csvFile = await waitFile('贡献确认-')
  check('CSV 文件已下载（贡献确认-<项目>.csv）', Boolean(csvFile), readdirSync(DL))
  if (csvFile) {
    const raw = readFileSync(csvFile)
    const textCsv = raw.toString('utf8').replace(/^\uFEFF/, '')
    const lines = textCsv.split('\r\n')
    info('csv file', { name: path.basename(csvFile), bytes: raw.length, lines: lines.length, header: lines[0] })
    check('CSV：UTF-8 BOM、14 列表头、2 条记录', raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf && lines.length === 3 && lines[0] === '"项目","成员","标题","摘要","来源","修订","事项","类型","事实记录数","状态","备注","佐证","提交人","更新时间"', lines[0])
    check('CSV：包含两条记录的名称、来源、状态、佐证与成员', textCsv.includes(T1) && textCsv.includes(FACT_TITLE) && textCsv.includes('人工提交') && textCsv.includes('事实生成') && textCsv.includes('待确认') && textCsv.includes('已确认') && textCsv.includes(`commit:ui-${STAMP}`) && textCsv.includes(MEMBER_NAME) && textCsv.includes(OWNER_NAME), textCsv.slice(0, 500))
  }
  await dismissToast()

  // ============================================================ memberA：角色可见性与补充
  await setSession(member.sid)
  await nav('member')
  check('member 打开贡献确认页（2 条记录）', await waitFor(loadedRows(2), 12000, 'member loaded'))
  s = await snapshot()
  let mT1 = getCard(s, T1)
  let mD1 = getCard(s, FACT_TITLE)
  info('member cards', { t1: { buttons: mT1.buttons, rev: mT1.rev }, d1: { buttons: mD1.buttons }, roleNote: s.roleNote })
  check('member 视角说明正确；本人记录可确认/异议/补充/更正，他人记录无操作按钮', s.roleNote.includes('成员可提交本人证据，或确认、补充、更正、异议自己的记录') && mT1.buttons.join('|') === '确认|异议|补充|更正' && mD1.buttons.length === 0, { note: s.roleNote, t1: mT1.buttons, d1: mD1.buttons })
  check('member 顶部仍可提交证据/按事实生成/导出复盘', s.actions.filter((a) => ['按事实生成', '提交证据'].includes(a.text)).every((a) => !a.disabled), s.actions)
  // member 提交弹层：成员固定为本人
  info('member open create', await clickByText('.page-actions button', '提交证据', true))
  check('member 提交弹层：成员固定本人不可选，无成员下拉', await waitFor(`document.querySelector('.ce-modal .mo-head h3')?.textContent.trim() === '提交贡献证据'`, 4000, 'member create modal'))
  s = await snapshot()
  check('member 提交弹层显示「成员（本人）」静态行', s.modal.selects.length === 0 && s.modal.static === `${MEMBER_NAME}（本人）`, { selects: s.modal.selects, static: s.modal.static })
  info('member close create', await clickByText('.ce-modal .mo-foot button', '取消', true))
  check('member 取消提交弹层关闭', await waitFor(`!document.querySelector('.ce-modal')`, 3000, 'member create closed'))
  // member 生成弹层：仅本人范围
  info('member open generate', await clickByText('.page-actions button', '按事实生成', true))
  check('member 生成弹层：仅本人范围，无范围下拉', await waitFor(`document.querySelector('.ce-modal .mo-head h3')?.textContent.trim() === '按项目事实生成贡献草稿'`, 4000, 'member gen modal'))
  s = await snapshot()
  check('member 生成弹层说明为当前成员检查新事实', s.modal.selects.length === 0 && s.modal.note.some((n) => n.includes('将为当前成员') && n.includes(MEMBER_NAME) && n.includes('增量草稿')), s.modal.note)
  info('member close generate', await clickByText('.ce-modal .mo-foot button', '取消', true))
  check('member 取消生成弹层关闭', await waitFor(`!document.querySelector('.ce-modal')`, 3000, 'member gen closed'))

  // member 补充自己的待确认记录
  info('member open supplement', await clickInCard(T1, '补充'))
  check('补充证据弹层打开并提示版本递增', await waitFor(`(() => { const m = document.querySelector('.ce-modal'); return m?.querySelector('.mo-head h3')?.textContent.trim() === '补充贡献证据' && m.querySelector('.mo-body').textContent.includes('v3'); })()`, 4000, 'supplement modal'))
  s = await snapshot()
  info('supplement modal', { note: s.modal.note, evRows: s.modal.evRows, buttons: s.modal.buttons })
  check('补充弹层：初始无新佐证行，说明原有佐证不会被覆盖', s.modal.evRows.length === 0 && s.modal.note.some((n) => n.includes('原有佐证不会被覆盖') && n.includes('回到「待确认」')), s.modal.note)
  info('supplement note', await setFieldByLabel('.ce-modal', '补充说明', '补充压测报告与联调截图'))
  check('点击添加佐证 → 1 行', await js(`(() => { document.querySelector('.ce-modal .ce-add-ev').click(); return 0; })()`) === 0 && (await waitFor(`document.querySelectorAll('.ce-modal .ce-ev-row').length === 1`, 2000, 'supp row')))
  info('supp label', await setInput('.ce-modal .ce-ev-row input[placeholder^="佐证说明"]', '压测报告'))
  info('supp ref', await setInput('.ce-modal .ce-ev-row input[placeholder^="来源标识"]', 'report:loadtest-9'))
  await shot('contrib-12-supplement-modal.png')
  info('submit supplement', await clickByText('.ce-modal .mo-foot button', '提交补充', true))
  check('补充成功 toast（重新回到待确认）', await waitToast('success', '已补充佐证，记录已重新回到待确认'), `${await toastClass()} :: ${await toastText()}`)
  check('补充后记录 v4，追加新佐证且保留原佐证', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); const ev = c?.querySelector('.ce-ev')?.textContent || ''; return c?.querySelector('.ce-rev')?.textContent.trim() === 'v4' && ev.includes('压测报告') && ev.includes('report:loadtest-9') && ev.includes('联调记录') && ev.includes('验收截图') && !document.querySelector('.ce-modal'); })()`, 5000, 'supplemented card'))
  await dismissToast()
  // 展开历史（member 首次展开该卡片）
  info('member expand history', await clickInCard(T1, '补充').then(async () => { /* noop */ }))
  await js(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); c?.querySelector('.ce-mini')?.click(); return 'ok'; })()`)
  check('补充后历史 4 条，末条为补充证据并列出新增佐证', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); const li = c?.querySelectorAll('.ce-timeline > li'); return li?.length === 4 && li[3].textContent.includes('补充证据') && li[3].textContent.includes('新增佐证') && li[3].textContent.includes('压测报告') && li[3].textContent.includes('report:loadtest-9'); })()`, 3000, 'supplement history'))
  s = await snapshot()
  mT1 = getCard(s, T1)
  info('member supplemented', { rev: mT1.rev, ev: mT1.ev, history: mT1.history, buttons: mT1.buttons })
  check('补充后 member 仍可操作本人待确认记录', mT1.buttons.join('|') === '确认|异议|补充|更正' && mT1.rev === 'v4' && mT1.kindLine.includes('3 条事实记录'), { buttons: mT1.buttons, rev: mT1.rev, kind: mT1.kindLine })
  await shot('contrib-13-member-supplemented.png')

  // ============================================================ viewer：只读
  await setSession(viewer.sid)
  await nav('viewer')
  check('viewer 打开贡献确认页（2 条记录）', await waitFor(loadedRows(2), 12000, 'viewer loaded'))
  s = await snapshot()
  info('viewer snapshot', { roleNote: s.roleNote, actions: s.actions, cards: s.cards.map((c) => ({ title: c.title, buttons: c.buttons })) })
  check('viewer：只读说明可见，卡片无任何操作按钮', s.roleNote.includes('当前为查看者，只能浏览贡献证据，无法提交、确认或提出异议') && s.cards.every((c) => c.buttons.length === 0), { note: s.roleNote, buttons: s.cards.map((c) => c.buttons) })
  check('viewer：提交证据/按事实生成/全部确认不可用', s.actions.find((a) => a.text === '提交证据')?.disabled === true && s.actions.find((a) => a.text === '按事实生成')?.disabled === true && s.actions.find((a) => a.text === '全部确认')?.disabled === true, s.actions)
  check('viewer 仍可浏览版本历史（点开 T1 历史 4 条）', await js(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); c?.querySelector('.ce-mini')?.click(); return 'ok'; })()`) === 'ok' && (await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1)}); return c?.querySelectorAll('.ce-timeline > li').length === 4; })()`, 3000, 'viewer history')))
  await shot('contrib-14-viewer.png')

  // ============================================================ owner：更正 → 确认 → 筛选
  await setSession(owner.sid)
  await nav('owner2')
  check('owner 返回贡献确认页（2 条记录）', await waitFor(loadedRows(2), 12000, 'owner2 loaded'))
  s = await snapshot()
  info('owner2 cards', s.cards.map((c) => ({ title: c.title, rev: c.rev, status: c.status, buttons: c.buttons })))
  info('open correct', await clickInCard(T1, '更正'))
  check('更正弹层打开且预填原证据', await waitFor(`(() => { const m = document.querySelector('.ce-modal'); return m?.querySelector('.mo-head h3')?.textContent.trim() === '更正贡献证据' && [...m.querySelectorAll('input.field')].some((i) => i.value === ${JSON.stringify(T1)}); })()`, 4000, 'correct modal'))
  s = await snapshot()
  info('correct modal prefill', { kinds: s.modal.kinds.filter((k) => k.on), checks: s.modal.checks.filter((k) => k.on), evRows: s.modal.evRows, note: s.modal.note })
  check('更正弹层预填：2 个选中类型、关联事项、3 行佐证、说明提示已确认退回', s.modal.kinds.filter((k) => k.on).length === 2 && s.modal.checks.filter((k) => k.on).length === 1 && s.modal.evRows.length === 3 && s.modal.evRows.some((r) => r.join(',') === '压测报告,report:loadtest-9'), s.modal.evRows)
  info('correct note', await setFieldByLabel('.ce-modal', '更正原因', '统一交付标题口径并补充复核说明'))
  info('correct title', await setFieldByLabel('.ce-modal', '证据标题', T1_CORR))
  info('correct summary', await setFieldByLabel('.ce-modal', '摘要', T1_SUMMARY2))
  await shot('contrib-15-correct-modal.png')
  info('submit correct', await clickByText('.ce-modal .mo-foot button', '保存更正', true))
  check('更正成功 toast（变更明细已写入版本历史）', await waitToast('success', '已更正贡献证据，变更明细已写入版本历史'), `${await toastClass()} :: ${await toastText()}`)
  check('更正后标题更新、版本 v5、仍待确认', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1_CORR)}); return Boolean(c) && c.querySelector('.ce-rev')?.textContent.trim() === 'v5' && c.querySelector('.ip-head .pill')?.textContent.trim() === '待确认' && !document.querySelector('.ce-modal'); })()`, 5000, 'corrected card'))
  await dismissToast()
  await js(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1_CORR)}); c?.querySelector('.ce-mini')?.click(); return 'ok'; })()`)
  check('更正后历史 5 条，末条含字段级变更（标题/说明 旧值→新值）', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1_CORR)}); const li = c?.querySelectorAll('.ce-timeline > li'); const last = li?.[4]?.textContent || ''; return li?.length === 5 && last.includes('更正证据') && last.includes('统一交付标题口径并补充复核说明') && last.includes('标题') && last.includes(${JSON.stringify(T1)}) && last.includes(${JSON.stringify(T1_CORR)}) && last.includes('说明') && last.includes(${JSON.stringify(T1_SUMMARY2)}); })()`, 3000, 'correct history'))
  s = await snapshot()
  let cCorr = getCard(s, T1_CORR)
  info('corrected card', { title: cCorr.title, rev: cCorr.rev, summary: cCorr.summary, history: cCorr.history, buttons: cCorr.buttons })
  check('更正后卡片摘要更新、操作仍齐全', cCorr.summary === T1_SUMMARY2 && cCorr.buttons.join('|') === '确认|异议|补充|更正', cCorr.buttons)
  await shot('contrib-16-corrected-history.png')

  // 负责人确认修订后的记录
  info('confirm corrected', await clickInCard(T1_CORR, '确认'))
  check('确认修订记录成功 toast', await waitToast('success', `已确认 ${MEMBER_NAME} 的贡献`), `${await toastClass()} :: ${await toastText()}`)
  check('修订记录最终已确认 v6', await waitFor(`(() => { const c = [...document.querySelectorAll('.item-panel')].find((x) => x.querySelector('.ce-title')?.textContent.trim() === ${JSON.stringify(T1_CORR)}); return c?.querySelector('.ip-head .pill')?.textContent.trim() === '已确认' && c.querySelector('.ce-rev')?.textContent.trim() === 'v6'; })()`, 5000, 'final confirmed'))
  await dismissToast()
  s = await snapshot()
  check('最终统计：全部 2 / 待确认 0 / 已确认 2 / 有异议 0', s.chips.join('|') === '全部 2|待确认 0|已确认 2|有异议 0' && s.stats.slice(0, 3).join(',') === '0,2,0', { chips: s.chips, stats: s.stats })

  // 状态筛选
  info('filter confirmed', await clickByText('.ce-chip', '已确认', false))
  check('筛选「已确认」→ 仅 2 条已确认记录', await waitFor(`document.querySelectorAll('.item-panel').length === 2 && [...document.querySelectorAll('.item-panel .ip-head .pill')].every((p) => p.textContent.trim() === '已确认') && document.querySelector('.ce-chip.is-on')?.textContent.includes('已确认') && document.querySelector('.ce-toolbar-note')?.textContent.includes('共 2 条')`, 3000, 'confirmed filter'))
  await shot('contrib-17-filter-confirmed.png')
  info('filter pending', await clickByText('.ce-chip', '待确认', false))
  check('筛选「待确认」→ 无记录空态与查看全部按钮', await waitFor(`document.querySelectorAll('.item-panel').length === 0 && document.querySelector('.list .state-panel')?.textContent.includes('当前筛选条件下没有贡献记录') && document.querySelector('.list .state-panel .btn')?.textContent.includes('查看全部')`, 3000, 'pending filter empty'))
  check('筛选空态下可点击「查看全部」恢复 2 条', await clickByText('.list .state-panel .btn', '查看全部', true) === 'ok' && (await waitFor(`document.querySelectorAll('.item-panel').length === 2 && document.querySelector('.ce-chip.is-on')?.textContent.includes('全部')`, 3000, 'restore all')))
  info('filter disputed', await clickByText('.ce-chip', '有异议', false))
  check('筛选「有异议」→ 空态', await waitFor(`document.querySelectorAll('.item-panel').length === 0 && document.querySelector('.list .state-panel')?.textContent.includes('当前筛选条件下没有贡献记录')`, 3000, 'disputed filter empty'))
  check('恢复全部筛选 2 条', await clickByText('.list .state-panel .btn', '查看全部', true) === 'ok' && (await waitFor(`document.querySelectorAll('.item-panel').length === 2 && document.querySelector('.ce-chip.is-on')?.textContent.includes('全部')`, 3000, 'restore all 2')))
  await shot('contrib-18-final-all.png')

  // API 最终一致性
  const finalApi = await owner.req('GET', `/contributions?project=${pid}`)
  const finalRows = finalApi.json?.items || []
  const finalT1 = finalRows.find((x) => x.id === finalRows.find((y) => y.title === T1_CORR)?.id)
  const finalD1 = finalRows.find((x) => x.title === FACT_TITLE)
  info('final API', { total: finalRows.length, t1: finalT1 && { status: finalT1.status, revision: finalT1.revision, title: finalT1.title, kinds: finalT1.kinds, types: finalT1.types, evidence: finalT1.evidence.length, history: finalT1.history.map((e) => e.type) }, d1: finalD1 && { status: finalD1.status, revision: finalD1.revision, source: finalD1.source } })
  check('API 最终一致性：2 条均 confirmed；T1_CORR rev6 历史 submit,dispute,resolve,supplement,correct,confirm；D1 rev2 事实生成', finalRows.length === 2 && finalT1?.status === 'confirmed' && finalT1.revision === 6 && finalT1.history.map((e) => e.type).join(',') === 'submit,dispute,resolve,supplement,correct,confirm' && finalT1.evidence.length === 3 && finalT1.summary === T1_SUMMARY2 && finalT1.types.join('|') === '交付|复核' && finalD1?.status === 'confirmed' && finalD1.source === 'generated' && finalD1.revision === 2, { finalT1, finalD1 })
  // 通知已到达成员（负责人两次操作：异议、处理）
  const memberNotes = await member.req('GET', '/notifications?unread=1')
  const noteTitles = (memberNotes.json?.items || []).map((n) => n.title)
  info('member notifications sample', noteTitles.filter((t) => t.startsWith('贡献')).slice(0, 8))
  check('成员收到贡献异议与处理结果通知（真实界面操作触发）', memberNotes.status === 200 && noteTitles.some((t) => t.startsWith('贡献异议：')) && noteTitles.some((t) => t.startsWith('贡献异议已处理：') && t.includes('退回补充')), noteTitles.slice(0, 12))

  if (errors.length) { fails += 1; failures.push('浏览器运行时报错/console.error：' + JSON.stringify(errors.slice(0, 5))) } else passed += 1
    } catch (err) {
      fatal = String(err?.stack || err)
      fails += 1
      failures.push('执行中断：' + String(err?.message || err))
    } finally {
    try { cdp?.close() } catch { /* ignore */ }
    try { if (chrome?.child) await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
      try { rmSync(PROFILE, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    c.ok(fatal === null, fatal ? '执行中断：' + fatal.split('\n').slice(0, 3).join(' ⏎ ') : '')
    c.ok(fails === 0, failures.slice(0, 8).join(' ｜ '))
    c.note('原子断言 ' + passed + ' 通过 / ' + fails + ' 失败；临时项目 ' + testIds.projectId + '（' + PNAME + '，编号 ' + PKEY + '）；界面截图 contrib-01..18 写入 .runtime/shots；CSV 下载 .runtime/downloads-contrib')
  })
}
