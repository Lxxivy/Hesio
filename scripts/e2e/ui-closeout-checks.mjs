// FR-12 归档结项处置真实浏览器验收（真实登录 + 真实 DOM 选择/填写/确认 + 真实 API/数据库回读）。
// 前置：dev 栈在运行（vite 5175 + 后端 3001），后端已含最新归档结项改动。
// 运行：node scripts/e2e/ui-closeout-checks.mjs
// 覆盖：阻断项预检、未完成不可确认、后续跟进（含 AI 协作成员）/不再推进、逐项必填说明、整体说明、
// 成功归档提示、归档结项处置记录弹窗，以及归档前后 API 快照核对；浏览器零异常。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { Cdp, ROOT, evalJs, getFreePort, launchChrome, stopChild } from './harness.mjs'

const API = (process.env.HESIO_API || 'http://127.0.0.1:3001/api').replace(/\/+$/, '')
const WEB = (process.env.HESIO_WEB || 'http://127.0.0.1:5175').replace(/\/+$/, '')
const SHOTS = path.join(ROOT, '.runtime', 'shots')
mkdirSync(SHOTS, { recursive: true })
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let fails = 0
let checks = 0
function check(name, cond, extra = '') {
  checks += 1
  if (cond) console.log('  PASS ' + name)
  else { fails += 1; console.log('  FAIL ' + name, typeof extra === 'string' ? extra : JSON.stringify(extra)) }
}
function info(label, value) { console.log('  · ' + label + ':', typeof value === 'string' ? value : JSON.stringify(value)) }

const STAMP = Date.now().toString().slice(-6)
const PASSWORD = 'demo123456'
const PNAME = `结项处置界面验证 ${STAMP}`
const PKEY = `ACU${STAMP.slice(-3)}`
const OWNER_USERNAME = `ac_ui_owner_${STAMP}`
const MEMBER_USERNAME = `ac_ui_member_${STAMP}`
const OWNER_NAME = `结项负责人-${STAMP}`
const MEMBER_NAME = `结项成员-${STAMP}`
const AGENT_NAME = `结项 AI 助手-${STAMP}`
const ITEM_A_TITLE = `归档前遗留事项A-${STAMP}`
const ITEM_B_TITLE = `归档前遗留事项B-${STAMP}`
const DELIVERABLE_NAME = `待验收交付物-${STAMP}.pdf`
const NOTE_AI = '由 AI 助手整理遗留事项清单并持续跟进，每周同步项目负责人。'
const NOTE_MEMBER = '转交成员继续完成剩余资料与验收准备，归档前保持原状态。'
const NOTE_WAIVE = '该版式已下线，确认不再推进此交付物。'
const NOTE_OVERALL = `第十五期归档：逐项交接遗留事项，保留历史记录。${STAMP}`

function makeClient() {
  let cookie = ''
  async function req(method, p, body) {
    const res = await fetch(API + p, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { /* non-json */ }
    const sc = res.headers.getSetCookie?.() || []
    const sid = sc.find((c) => c.startsWith('hesio_session='))
    if (sid) cookie = sid.split(';')[0]
    return { status: res.status, json, text }
  }
  return { req }
}

let chrome = null
let cdp = null
const PROFILE = path.join(ROOT, '.runtime', `chrome-closeout-check-${process.pid}`)
const shots = []
const owner = makeClient()
const member = makeClient()
const ids = {}
const errors = []

try {
  // ---------- API 夹具：两项未完成事项（其一被阻塞） + 一份待验收交付物 ----------
  let r = await owner.req('POST', '/auth/register', { username: OWNER_USERNAME, name: OWNER_NAME, password: PASSWORD, email: `${OWNER_USERNAME}@ui.local` })
  check('注册负责人 201', r.status === 201, r.text.slice(0, 180))
  const me = r.json?.user
  r = await member.req('POST', '/auth/register', { username: MEMBER_USERNAME, name: MEMBER_NAME, password: PASSWORD, email: `${MEMBER_USERNAME}@ui.local` })
  check('注册协作成员 201', r.status === 201, r.text.slice(0, 180))
  const mem = r.json?.user
  ids.users = [me?.id, mem?.id]

  r = await owner.req('POST', '/projects', { name: PNAME, goal: '验证归档结项处置表单、持久化与记录回看体验', key: PKEY })
  check('创建项目 201', r.status === 201, r.text.slice(0, 180))
  const pid = r.json?.id
  ids.pid = pid
  r = await owner.req('POST', `/projects/${pid}/members`, { userId: mem.id, role: 'member' })
  check('添加协作成员 201', r.status === 201, r.text.slice(0, 180))
  r = await owner.req('POST', `/projects/${pid}/agents`, { name: AGENT_NAME, roleTitle: '结项交接助手', accessScope: 'project' })
  check('创建 AI 协作成员 201', r.status === 201, r.text.slice(0, 180))
  const agentId = r.json?.id
  ids.agentId = agentId
  r = await owner.req('GET', `/projects/${pid}/stages`)
  const stageId = r.json?.items?.[0]?.id
  check('读取阶段', Boolean(stageId))
  async function mkItem(title, ownerId) {
    return owner.req('POST', '/items', {
      projectId: pid, stageId, type: 'task', title, ownerId,
      acceptance: [{ text: '验收条件保持原样', done: false }],
    })
  }
  const ia = await mkItem(ITEM_A_TITLE, me.id)
  check('创建事项 A 201', ia.status === 201, ia.text.slice(0, 200))
  const ib = await mkItem(ITEM_B_TITLE, mem.id)
  check('创建事项 B 201', ib.status === 201, ib.text.slice(0, 200))
  const itemA = ia.json?.id
  const itemB = ib.json?.id
  ids.items = [itemA, itemB]
  r = await owner.req('POST', `/items/${itemA}/dependencies`, { dependsOnItemId: itemB })
  check('事项 A 依赖 B 201', r.status === 201, r.text.slice(0, 180))
  r = await owner.req('POST', `/items/${itemB}/block`, { reason: '等待成员接续核对资料', waitingOn: '协作成员' })
  check('事项 B 登记阻塞 200', r.status === 200, r.text.slice(0, 180))
  r = await owner.req('POST', `/items/${itemA}/deliverables`, { name: DELIVERABLE_NAME, version: 'v1', status: 'submitted', notes: '版式已下线' })
  check('事项 A 交付物待验收 201', r.status === 201, r.text.slice(0, 180))
  const delivId = r.json?.id
  ids.deliverableId = delivId

  const before = await owner.req('GET', `/projects/${pid}/archive-check`)
  check('预检返回三项阻断（2 事项 + 1 交付物）', before.status === 200 && before.json?.blockerCount === 3
    && before.json?.unfinishedItemCount === 2 && before.json?.pendingDeliverableCount === 1
    && before.json?.latestRecord === null, before.text.slice(0, 260))

  // ---------- 启动无头 Chrome ----------
  const port = await getFreePort()
  chrome = await launchChrome(port, PROFILE)
  cdp = await Cdp.connect(port)
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'exception'))
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args ?? []).map((x) => x.value ?? x.description ?? '').join(' '))
  })
  const js = (expr) => evalJs(cdp, expr)
  async function shot(name) {
    const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = path.join(SHOTS, name)
    writeFileSync(file, Buffer.from(res.data, 'base64'))
    shots.push(name)
  }
  async function waitFor(expr, timeoutMs = 10000, label = expr.slice(0, 90)) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      try { if (await js(expr)) return true } catch { /* retry */ }
      await delay(120)
    }
    info('wait timeout', label)
    return false
  }
  let navSeq = 0
  async function nav(hash) {
    await cdp.send('Page.navigate', { url: `${WEB}/?ui=closeout-${STAMP}-${++navSeq}${hash}` })
    await delay(650)
  }
  async function setInput(selector, value) {
    return js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`)
  }
  async function setSelect(selector, value) {
    return js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    })()`)
  }
  async function setTextarea(selector, value) {
    return js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`)
  }
  const clickText = (selector, text) => js(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim().includes(${JSON.stringify(text)}));
    if (!el) return 'missing';
    if (el.disabled) return 'disabled';
    el.click();
    return 'ok';
  })()`)
  const clickAria = (aria) => js(`(() => {
    const el = document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(aria))} + ']');
    if (!el) return 'missing';
    if (el.disabled) return 'disabled';
    el.click();
    return 'ok';
  })()`)
  const waitToastContains = (includes, timeoutMs = 9000) => waitFor(
    `[...document.querySelectorAll('.toast-message')].some((t) => t.textContent.includes(${JSON.stringify(includes)}))`, timeoutMs, `toast ${includes}`,
  )
  const DIALOG = '[role="dialog"][aria-label="确认归档项目"]'
  const sel = (part) => `${DIALOG} ${part}`
  const itemSel = (id, part) => sel(`.closeout-item[data-blocker-id="${id}"] ${part}`)
  const dialogSnap = () => js(`(() => {
    const d = document.querySelector(${JSON.stringify(DIALOG)});
    if (!d) return null;
    const text = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
    const confirm = d.querySelector('.mo-foot button:last-child');
    return {
      title: text(d.querySelector('.mo-title')),
      summary: text(d.querySelector('.co-summary')),
      progress: text(d.querySelector('.co-progress')),
      hint: text(d.querySelector('.co-hint')),
      error: text(d.querySelector('.mo-body .form-error')),
      confirmDisabled: confirm?.disabled,
      confirmText: text(confirm),
      items: [...d.querySelectorAll('.closeout-item')].map((el) => ({
        kind: el.dataset.kind, id: el.dataset.blockerId,
        head: text(el.querySelector('.co-item-head')),
        meta: text(el.querySelector('.co-item-meta')),
        disposition: el.querySelector('.co-disposition')?.value,
        note: el.querySelector('.co-note')?.value,
        followUp: el.querySelector('.co-followup')?.value || null,
      })),
      overall: d.querySelector('.co-overall-note')?.value,
    };
  })()`)

  // ---------- 负责人真实登录并进入审计页 ----------
  await nav('#/login')
  await waitFor(`location.hash.startsWith('#/login') && !!document.querySelector('#username')`, 15000, 'login page')
  await setInput('#username', OWNER_USERNAME)
  await setInput('#pwd', PASSWORD)
  await js(`document.querySelector('button.submit').click(); 'submitted'`)
  check('负责人通过登录表单进入工作台', await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000, 'owner login'), await js('location.hash'))

  await nav(`#/audit?project=${pid}`)
  check('审计页加载并显示该项目归档入口',
    await waitFor(`!!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`归档项目 ${PNAME}`))} + ']')`, 12000, 'archive action'))
  let click = await clickAria(`归档项目 ${PNAME}`)
  check('点击归档打开确认弹窗', click === 'ok' && await waitFor(`!!document.querySelector(${JSON.stringify(DIALOG)})`, 6000, 'archive dialog'))
  check('弹窗读取结项预检并列出三项阻断项', await waitFor(`document.querySelectorAll(${JSON.stringify(sel('.closeout-item'))}).length === 3`, 10000, 'closeout items'))
  let snap = await dialogSnap()
  info('打开预检', snap)
  check('弹窗标题与规则说明明确只读和逐项处置',
    snap?.title?.includes('归档项目') && snap?.summary?.includes('3 项需在归档前处置') && snap?.progress?.includes('0 / 3')
    && snap?.hint?.includes('请为每一项') && await js(`document.querySelector(${JSON.stringify(DIALOG)}).innerText.includes('不改写原事项或交付物状态') && document.querySelector(${JSON.stringify(DIALOG)}).innerText.includes('转为只读')`), snap)
  check('未选择处置时确认按钮禁用', snap?.confirmDisabled === true && snap?.confirmText === '确认归档', snap)
  check('阻断项含两项未完成事项与一项待验收交付物',
    snap?.items?.filter((x) => x.kind === 'item').length === 2 && snap?.items?.filter((x) => x.kind === 'deliverable').length === 1
    && snap.items.some((x) => x.head.includes(ITEM_A_TITLE)) && snap.items.some((x) => x.head.includes(ITEM_B_TITLE))
    && snap.items.some((x) => x.head.includes(DELIVERABLE_NAME)) && snap.items.some((x) => x.meta.includes('当前被阻塞')), snap?.items)
  await shot(`r10-01-closeout-initial-${STAMP}.png`)
  check('点击禁用确认不会归档', (await owner.req('GET', `/projects/${pid}`)).json?.status === 'active')

  // ---------- 事项 A：后续跟进 → AI 协作成员；检验必填约束与提示 ----------
  check('事项 A 选择后续跟进', await setSelect(itemSel(itemA, '.co-disposition'), 'carry_over') === 'carry_over')
  check('出现后续跟进人下拉并列出负责人/成员/AI 协作成员',
    await waitFor(`!!document.querySelector(${JSON.stringify(itemSel(itemA, '.co-followup'))})`, 4000, 'follow-up select')
    && await js(`(() => { const d = document.querySelector(${JSON.stringify(itemSel(itemA, '.co-followup'))}); return d.options.length === 4 && [...d.options].some((o) => o.textContent.includes(${JSON.stringify('（AI 协作成员）')})) && [...d.options].some((o) => o.textContent.includes(${JSON.stringify('项目负责人')})) && [...d.options].some((o) => o.textContent.includes(${JSON.stringify('项目成员')})); })()`))
  check('仅选择处置方式仍禁用确认', (await dialogSnap())?.confirmDisabled === true)
  check('指定 AI 助手为后续跟进人', await setSelect(itemSel(itemA, '.co-followup'), agentId) === agentId)
  check('仅指定跟进人但未填说明仍禁用', (await dialogSnap())?.confirmDisabled === true)
  await setTextarea(itemSel(itemA, '.co-note'), NOTE_AI)
  check('事项 A 填齐后进度 1 / 3 但整体仍不可确认',
    await waitFor(`document.querySelector(${JSON.stringify(sel('.co-progress'))})?.textContent.includes('1 / 3')`, 4000, 'progress 1')
    && (await dialogSnap())?.confirmDisabled === true)
  await setTextarea(itemSel(itemA, '.co-note'), '   ')
  check('处置说明只含空白时视为未完成，进度回到 0 / 3',
    await waitFor(`document.querySelector(${JSON.stringify(sel('.co-progress'))})?.textContent.includes('0 / 3')`, 4000, 'progress blank'))
  await setTextarea(itemSel(itemA, '.co-note'), NOTE_AI)
  check('补回说明后恢复 1 / 3', await waitFor(`document.querySelector(${JSON.stringify(sel('.co-progress'))})?.textContent.includes('1 / 3')`, 4000, 'progress 1 again'))

  // ---------- 交付物：不再推进，不出现跟进人 ----------
  check('交付物选择不再推进', await setSelect(itemSel(delivId, '.co-disposition'), 'waived') === 'waived')
  await delay(150)
  check('不再推进不显示跟进人下拉', await js(`document.querySelector(${JSON.stringify(itemSel(delivId, '.co-followup'))}) === null`))
  await setTextarea(itemSel(delivId, '.co-note'), NOTE_WAIVE)
  check('交付物处置完成后进度 2 / 3 且仍禁用确认',
    await waitFor(`document.querySelector(${JSON.stringify(sel('.co-progress'))})?.textContent.includes('2 / 3')`, 4000, 'progress 2')
    && (await dialogSnap())?.confirmDisabled === true)

  // ---------- 事项 B（被阻塞）：转交协作成员；切回不再推进应清除跟进人 ----------
  check('被阻塞事项 B 选择后续跟进', await setSelect(itemSel(itemB, '.co-disposition'), 'carry_over') === 'carry_over')
  await waitFor(`!!document.querySelector(${JSON.stringify(itemSel(itemB, '.co-followup'))})`, 4000, 'B follow-up')
  check('事项 B 指定协作成员为后续跟进人', await setSelect(itemSel(itemB, '.co-followup'), mem.id) === mem.id)
  await setTextarea(itemSel(itemB, '.co-note'), NOTE_MEMBER)
  check('三项均完成后进度 3 / 3；整体说明可选，未填写时确认按钮也已启用',
    await waitFor(`document.querySelector(${JSON.stringify(sel('.co-progress'))})?.textContent.includes('3 / 3')`, 4000, 'progress 3')
    && (await dialogSnap())?.confirmDisabled === false && await js(`document.querySelector(${JSON.stringify(sel('.co-hint'))}) === null`))
  await setTextarea(sel('.co-overall-note'), `  ${NOTE_OVERALL}  `)
  snap = await dialogSnap()
  check('已填写状态与下拉值正确', snap?.confirmDisabled === false && snap?.overall && snap.overall.trim() === NOTE_OVERALL
    && snap.items.find((x) => x.id === itemA)?.followUp === agentId && snap.items.find((x) => x.id === itemB)?.followUp === mem.id
    && snap.items.find((x) => x.id === delivId)?.disposition === 'waived', snap?.items)
  await shot(`r10-02-closeout-filled-${STAMP}.png`)

  // 确认前不改状态、不留归档记录
  const mid = await owner.req('GET', `/projects/${pid}/archive-check`)
  check('确认前项目仍 active 且无归档记录落库', (await owner.req('GET', `/projects/${pid}`)).json?.status === 'active' && mid.json?.latestRecord === null, mid.text.slice(0, 180))

  // ---------- 真实点击确认归档 ----------
  click = await clickText(`${DIALOG} .mo-foot button`, '确认归档')
  check('点击确认归档成功并提示三项处置记入审计', click === 'ok' && await waitToastContains('已归档，3 项结项处置已保存并记入审计', 10000), { click })
  check('成功归档后弹窗关闭并切到已归档列表',
    await waitFor(`!document.querySelector(${JSON.stringify(DIALOG)}) && !!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`查看结项处置 ${PNAME}`))} + ']')`, 9000, 'archived panel'))
  check('归档后不再显示该项目的归档/解除归档入口', await js(`document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`归档项目 ${PNAME}`))} + ']') === null && !!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`解除归档 ${PNAME}`))} + ']')`))
  const after = await owner.req('GET', `/projects/${pid}/archive-check`)
  const rec = after.json?.latestRecord
  const pg = await owner.req('GET', `/projects/${pid}`)
  info('归档记录', { status: pg.json?.status, id: rec?.id, counts: rec && [rec.blockerCount, rec.carryOverCount, rec.waivedCount], note: rec?.note })
  check('API：项目已 archived 且归档记录计数/说明正确', after.status === 200 && pg.json?.status === 'archived' && after.json?.archived === true && after.json?.canArchive === false
    && rec?.blockerCount === 3 && rec?.carryOverCount === 2 && rec?.waivedCount === 1 && rec?.note === NOTE_OVERALL && rec?.archivedBy?.id === me.id, after.text.slice(0, 500))
  const recBy = (kind, id) => (rec?.resolutions ?? []).find((x) => x.kind === kind && x.blockerId === id)
  const rA = recBy('item', itemA), rB = recBy('item', itemB), rD = recBy('deliverable', delivId)
  check('API：三项快照完整（AI/成员跟进人、waived 无跟进人、说明去空白）',
    rA?.disposition === 'carry_over' && rA?.followUpOwner?.id === agentId && rA?.followUpOwner?.name === AGENT_NAME && rA?.note === NOTE_AI && rA?.title === ITEM_A_TITLE && rA?.status === 'todo'
    && rB?.disposition === 'carry_over' && rB?.followUpOwner?.id === mem.id && rB?.followUpOwner?.name === MEMBER_NAME && rB?.note === NOTE_MEMBER && rB?.title === ITEM_B_TITLE && rB?.status === 'todo'
    && rD?.disposition === 'waived' && rD?.followUpOwner === null && rD?.note === NOTE_WAIVE && rD?.title === DELIVERABLE_NAME && rD?.status === 'submitted', { rA, rB, rD })
  const itemAfter = await owner.req('GET', `/items/${itemA}`)
  const itemBAfter = await owner.req('GET', `/items/${itemB}`)
  check('API：处置不改写原事项/交付物状态（A todo、B todo 且仍阻塞、交付物 submitted）',
    itemAfter.json?.status === 'todo' && itemAfter.json?.deliverables?.find((d) => d.id === delivId)?.status === 'submitted'
    && itemBAfter.json?.status === 'todo' && itemBAfter.json?.blocked === true, { a: itemAfter.json?.status, b: itemBAfter.json?.status, blocked: itemBAfter.json?.blocked })
  await shot(`r10-03-closeout-archived-${STAMP}.png`)

  // ---------- 回看归档结项处置记录 ----------
  click = await clickAria(`查看结项处置 ${PNAME}`)
  check('打开结项处置记录弹窗', click === 'ok' && await waitFor(`!!document.querySelector('.closeout-record-modal .record-item')`, 8000, 'archive record modal'))
  const recordSnap = await js(`(() => {
    const d = document.querySelector('.closeout-record-modal'); if (!d) return null;
    const text = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
    return {
      title: text(d.querySelector('.mo-title')), sub: text(d.querySelector('.record-sub')), meta: text(d.querySelector('.record-meta')),
      stats: text(d.querySelector('.record-stats')), note: text(d.querySelector('.record-note')),
      rows: [...d.querySelectorAll('.record-item')].map((el) => ({ kind: el.dataset.kind, id: el.dataset.blockerId, text: text(el) })),
      closeButtons: [...d.querySelectorAll('.mo-foot button')].map(text),
    };
  })()`)
  info('结项处置记录弹窗', { title: recordSnap?.title, stats: recordSnap?.stats, note: recordSnap?.note })
  check('记录弹窗标题/项目/归档人/时间可见', recordSnap?.title === '结项处置记录' && recordSnap?.sub === PNAME && recordSnap?.meta?.includes(OWNER_NAME) && recordSnap?.meta?.includes('执行归档'), recordSnap)
  check('记录弹窗统计阻断3/后续2/不再推进1与整体说明', recordSnap?.stats?.includes('阻断项 3') && recordSnap?.stats?.includes('后续跟进 2') && recordSnap?.stats?.includes('不再推进 1') && recordSnap?.note?.includes(NOTE_OVERALL), recordSnap)
  const rowA = recordSnap?.rows?.find((x) => x.kind === 'item' && x.id === itemA)
  const rowB = recordSnap?.rows?.find((x) => x.kind === 'item' && x.id === itemB)
  const rowD = recordSnap?.rows?.find((x) => x.kind === 'deliverable' && x.id === delivId)
  check('记录弹窗逐项展示后续跟进徽标、原状态、AI/成员跟进人与说明',
    rowA?.text.includes('后续跟进') && rowA?.text.includes('未完成事项') && rowA?.text.includes('归档时状态 todo') && rowA?.text.includes(`跟进人 ${AGENT_NAME}`) && rowA?.text.includes(NOTE_AI)
    && rowB?.text.includes('后续跟进') && rowB?.text.includes(`跟进人 ${MEMBER_NAME}`) && rowB?.text.includes('归档时状态 todo') && rowB?.text.includes(NOTE_MEMBER), { rowA, rowB })
  check('记录弹窗对不再推进交付物展示 waived 徽标与无跟进人', rowD?.text.includes('不再推进') && rowD?.text.includes('待处理交付物') && rowD?.text.includes('归档时状态 submitted') && !rowD?.text.includes('跟进人') && rowD?.text.includes(NOTE_WAIVE), rowD)
  await shot(`r10-04-closeout-record-${STAMP}.png`)
  click = await clickText('.closeout-record-modal .mo-foot button', '关闭')
  check('关闭记录弹窗返回归档列表', click === 'ok' && await waitFor(`!document.querySelector('.closeout-record-modal') && !!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`解除归档 ${PNAME}`))} + ']')`, 5000, 'record closed'))

  const realErrors = errors.filter((e) => !/favicon|ResizeObserver|Download the Vue Devtools/i.test(e))
  check('浏览器无运行时异常/控制台错误', realErrors.length === 0, realErrors.slice(0, 5))
} catch (error) {
  fails += 1
  console.log('  FATAL ' + (error?.stack || error))
} finally {
  try { if (cdp) await cdp.close?.() } catch { /* ignore */ }
  try { if (chrome?.child) await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  try { rmSync(PROFILE, { recursive: true, force: true }) } catch { /* ignore */ }
  const summary = { stamp: STAMP, projectName: PNAME, projectKey: PKEY, owner: OWNER_USERNAME, member: MEMBER_USERNAME, ...ids, shots, checks, fails }
  writeFileSync(path.join(ROOT, '.runtime', `ui-closeout-ids-${STAMP}.json`), JSON.stringify(summary, null, 2))
  console.log(`\nTEST_IDS ${JSON.stringify({ stamp: STAMP, projectName: PNAME, projectKey: PKEY, owner: OWNER_USERNAME, member: MEMBER_USERNAME, ...ids })}`)
  console.log(`UI_CLOSEOUT ${fails === 0 ? 'ALL_PASS' : 'FAILS=' + fails} checks=${checks} STAMP=${STAMP}`)
  process.exit(fails === 0 ? 0 : 1)
}
