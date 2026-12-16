// FR-12 归档只读真实浏览器验收（真实登录表单 + 真实 DOM 点击；需 dev 栈或等价 API/静态站点在运行）。
// 运行：node scripts/e2e/ui-archive-checks.mjs（可用 HESIO_API / HESIO_WEB 覆盖默认的本地 3001 / 5175）。
// 覆盖：归档前可写入口、owner 归档确认弹窗/取消/确认/审计记录、归档后事项/资料/阻塞/变更/看板/成员页只读、
// 只读胶囊与验收不可交互、解除归档确认与恢复入口、成员视角无归档管理入口与只读横幅、浏览器零异常。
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
const PNAME = `归档界面验证 ${STAMP}`
const PKEY = `ARU${STAMP.slice(-3)}`
const OWNER_USERNAME = `ar_ui_owner_${STAMP}`
const MEMBER_USERNAME = `ar_ui_member_${STAMP}`
const OWNER_NAME = `归档负责人-${STAMP}`
const MEMBER_NAME = `归档成员-${STAMP}`
const ITEM_A_TITLE = `归档界面事项A-${STAMP}`
const ITEM_B_TITLE = `归档界面事项B-${STAMP}`
const DOC_TITLE = `归档界面资料-${STAMP}`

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
    return { status: res.status, json, text, headers: res.headers }
  }
  return { req }
}

// 旧归档回归的纯 API 夹具：先读取阻断项并按结项规则逐项处置，再归档。
async function archiveViaApi(client, projectId) {
  const chk = await client.req('GET', `/projects/${projectId}/archive-check`)
  if (chk.status !== 200) return chk
  const blockers = Array.isArray(chk.json?.blockers) ? chk.json.blockers : []
  const payload = { status: 'archived' }
  if (blockers.length) {
    payload.closeout = {
      note: 'UI 归档回归夹具：结项处置后再次归档',
      resolutions: blockers.map((b) => ({ kind: b.kind, id: b.id, disposition: 'waived', note: '成员界面只读回归，不再推进' })),
    }
  }
  return client.req('PATCH', `/projects/${projectId}`, payload)
}

let chrome = null
let cdp = null
const PROFILE = path.join(ROOT, '.runtime', `chrome-archive-check-${process.pid}`)
const shots = []
const owner = makeClient()
const member = makeClient()
const ids = {}
const errors = []

try {
  // ---------- API 夹具 ----------
  let r = await owner.req('POST', '/auth/register', { username: OWNER_USERNAME, name: OWNER_NAME, password: PASSWORD, email: `${OWNER_USERNAME}@ui.local` })
  check('注册负责人 201', r.status === 201, r.text.slice(0, 180))
  const me = r.json?.user
  r = await member.req('POST', '/auth/register', { username: MEMBER_USERNAME, name: MEMBER_NAME, password: PASSWORD, email: `${MEMBER_USERNAME}@ui.local` })
  check('注册成员 201', r.status === 201, r.text.slice(0, 180))
  const mem = r.json?.user
  ids.users = [me?.id, mem?.id]

  r = await owner.req('POST', '/projects', { name: PNAME, goal: '验证归档对话框、只读提示与恢复协作的真实浏览器体验', key: PKEY })
  check('创建项目 201', r.status === 201, r.text.slice(0, 200))
  const pid = r.json?.id
  ids.pid = pid
  r = await owner.req('POST', `/projects/${pid}/members`, { userId: mem.id, role: 'member' })
  check('添加成员 201', r.status === 201, r.text.slice(0, 160))
  r = await owner.req('POST', `/projects/${pid}/agents`, { name: `归档验证助手-${STAMP}`, roleTitle: '资料助手', accessScope: 'project' })
  check('创建可承接事项的 AI 成员 201', r.status === 201, r.text.slice(0, 180))
  ids.agentId = r.json?.id
  r = await owner.req('GET', `/projects/${pid}/stages`)
  const stageId = r.json?.items?.[0]?.id
  check('读取阶段', Boolean(stageId))

  async function mkItem(title, ownerId = me.id) {
    return owner.req('POST', '/items', {
      projectId: pid, stageId, type: 'task', title, ownerId,
      acceptance: [{ text: '验收条件可验证归档只读', done: false }],
    })
  }
  let ia = await mkItem(ITEM_A_TITLE)
  check('创建事项 A 201', ia.status === 201, ia.text.slice(0, 200))
  let ib = await mkItem(ITEM_B_TITLE, mem.id)
  check('创建事项 B 201', ib.status === 201, ib.text.slice(0, 200))
  const itemA = ia.json?.id
  const itemB = ib.json?.id
  ids.items = [itemA, itemB]
  r = await owner.req('POST', `/items/${itemA}/dependencies`, { dependsOnItemId: itemB })
  check('事项 A 依赖阻塞事项 B 201', r.status === 201, r.text.slice(0, 180))
  r = await owner.req('POST', `/items/${itemB}/block`, { reason: '等待外部接口确认', waitingOn: '外部供应商' })
  check('事项 B 登记阻塞 200', r.status === 200, r.text.slice(0, 180))
  r = await owner.req('POST', `/items/${itemA}/deliverables`, { name: '归档前交付说明.md', version: 'v1' })
  check('事项 A 创建交付物 201', r.status === 201, r.text.slice(0, 180))

  r = await owner.req('POST', `/projects/${pid}/resources`, { kind: 'doc', title: DOC_TITLE, summary: '归档前资料摘要' })
  check('创建资料 201', r.status === 201, r.text.slice(0, 180))
  const docId = r.json?.id
  ids.docId = docId
  r = await owner.req('POST', `/resources/${docId}/links`, { targetType: 'item', targetId: itemA, context: '验收依据' })
  check('资料引用事项 A 201', r.status === 201, r.text.slice(0, 180))

  // ---------- 启动真实无头 Chrome ----------
  const port = await getFreePort()
  chrome = await launchChrome(port, PROFILE)
  cdp = await Cdp.connect(port)
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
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
    await cdp.send('Page.navigate', { url: `${WEB}/?ui=archive-${STAMP}-${++navSeq}${hash}` })
    await delay(550)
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
  const projectStatus = async () => (await owner.req('GET', `/projects/${pid}`)).json?.status

  // ---------- 负责人真实登录 ----------
  await nav('#/login')
  await waitFor(`location.hash.startsWith('#/login') && !!document.querySelector('#username')`, 15000, 'login page')
  await setInput('#username', OWNER_USERNAME)
  await setInput('#pwd', PASSWORD)
  await js(`document.querySelector('button.submit').click(); 'submitted'`)
  const loggedOwner = await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000, 'owner login')
  check('负责人通过登录表单进入工作台', loggedOwner, await js('location.hash'))

  // ---------- 归档前：详情页真实写入口可见 ----------
  const itemSnapJs = `(() => {
    const root = document.querySelector('.page.detail');
    if (!root) return null;
    const text = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
    return {
      title: text(root.querySelector('.dh-title')),
      banner: Boolean(root.querySelector('.archive-banner')),
      bannerText: text(root.querySelector('.archive-banner')),
      readonlyChip: text(root.querySelector('.dh-readonly')),
      headerButtons: [...root.querySelectorAll('.dh-actions button')].map(text),
      accInteractive: [...root.querySelectorAll('.acc-list li')].filter((li) => li.getAttribute('role') === 'button').length,
      accTabindex: [...root.querySelectorAll('.acc-list li')].filter((li) => li.hasAttribute('tabindex')).length,
      accNote: text(root.querySelector('.acc-note')),
      footerButtons: [...root.querySelectorAll('.dl-foot button')].map(text),
      footerVisible: Boolean(root.querySelector('.dl-foot')),
      depAdd: Boolean(root.querySelector('.dep-add')),
      depDel: Boolean(root.querySelector('.dep-del')),
      delegateBtn: Boolean(root.querySelector('.ad-delegate-btn')),
      adActions: Boolean(root.querySelector('.ad-actions')),
      adEmpty: text(root.querySelector('.ad-empty')),
      blockCard: text(root.querySelector('.block-card')),
      blockBtn: Boolean(root.querySelector('.block-card button')),
      staticButtonTexts: [...root.querySelectorAll('button')].map(text).filter((t) => !['概览', '资料', '变更记录', '贡献记录'].some((tab) => t.startsWith(tab)) && /新建|提交|登记阻塞|解除阻塞|通过验收|退回|引用资料|解除引用|申请变更|委派|标记完成|保存|删除/.test(t)),
    };
  })()`
  await nav(`#/item/${itemA}`)
  const activeA = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(ITEM_A_TITLE)} && !!document.querySelector('.dh-actions')`, 12000, 'active item A')
  check('归档前负责人打开事项详情', activeA)
  let snapA = await js(itemSnapJs)
  info('归档前事项 A', { header: snapA?.headerButtons, acc: snapA?.accInteractive, footer: snapA?.footerButtons, static: snapA?.staticButtonTexts })
  check('归档前顶部操作完整（登记阻塞/申请变更/提交成果）', snapA?.headerButtons?.length === 3 && snapA.headerButtons.some((t) => t.includes('登记阻塞')), snapA?.headerButtons)
  check('归档前验收条件可交互且无只读标记', snapA?.accInteractive === 1 && snapA?.accTabindex === 1 && !snapA?.readonlyChip && !snapA?.banner, snapA)
  check('归档前验收提示仍为操作说明', Boolean(snapA?.accNote?.includes('点击验收条件')), snapA?.accNote)
  check('归档前交付区与依赖/资料操作可见', snapA?.footerVisible && snapA?.footerButtons?.length === 1 && snapA?.depAdd && snapA?.depDel, snapA)
  check('归档前 AI 协作区可发起新委派', snapA?.delegateBtn === true, snapA)
  let clickedTab = await clickText('.d-tabs button', '资料')
  await waitFor(`!!document.querySelector('.ir-panel')`, 8000, 'files tab')
  let fileSnap = await js(`(() => { const root = document.querySelector('.page.detail'); return { add: Boolean(root.querySelector('.ir-add-btn')), unlink: Boolean(root.querySelector('.ir-unlink-btn')), rows: root.querySelectorAll('.ir-row').length, buttons: [...root.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => /提交成果|申请变更|引用资料|解除引用/.test(t)) }; })()`)
  check('归档前资料页显示提交成果/引用资料/解除引用入口', clickedTab === 'ok' && fileSnap.add && fileSnap.unlink && fileSnap.rows === 1 && fileSnap.buttons.length >= 3, fileSnap)
  clickedTab = await clickText('.d-tabs button', '变更记录')
  await waitFor(`!!document.querySelector('.ir-panel') === false && document.querySelector('.page.detail .d-tabs') !== null`, 5000, 'changes tab')
  const activeChangesBtn = await js(`!![...document.querySelectorAll('.page.detail .panel-head button')].find((b) => b.textContent.includes('申请变更'))`)
  check('归档前变更记录页保留申请变更入口', clickedTab === 'ok' && activeChangesBtn, { clickedTab, activeChangesBtn })
  await shot(`r9-01-owner-item-active-${STAMP}.png`)

  // ---------- 审计页：预览/取消/确认归档 ----------
  await nav(`#/audit?project=${pid}`)
  await waitFor(`document.querySelectorAll('.archive-action').length > 0 || !!document.querySelector('.confirm-modal')`, 12000, 'audit loaded')
  await delay(500)
  let auditSnap = await js(`(() => { const root = document.querySelector('.page'); return { title: root?.querySelector('h1.page-title')?.textContent.trim(), archiveBtn: Boolean(document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`归档项目 ${PNAME}`))} + ']')), archiveBtns: [...document.querySelectorAll('.archive-action')].map((b) => b.getAttribute('aria-label')), archivedBanner: Boolean(document.querySelector('.archive-banner')), body: document.body.innerText.slice(0, 100) }; })()`)
  info('审计页初始', auditSnap)
  check('负责人审计页出现本项目的归档按钮', auditSnap?.archiveBtn && auditSnap.title === '操作审计与项目归档', auditSnap)
  await shot(`r9-02-owner-audit-before-${STAMP}.png`)

  let click = await clickAria(`归档项目 ${PNAME}`)
  check('点击归档按钮打开确认弹窗', click === 'ok', click)
  const dialogArchiveOpen = await waitFor(`document.querySelector('[role="dialog"][aria-label="确认归档项目"]') !== null`, 6000, 'archive dialog')
  const closeoutLoaded = await waitFor(`(() => { const d = document.querySelector('[role="dialog"][aria-label="确认归档项目"]'); return !!d && (d.querySelectorAll('.closeout-item').length > 0 || !!d.querySelector('.co-summary--clear')); })()`, 9000, 'closeout check loaded')
  let dialogSnap = await js(`(() => { const d = document.querySelector('[role="dialog"][aria-label="确认归档项目"]'); return d ? { title: d.querySelector('.mo-title')?.textContent.trim(), body: d.querySelector('.mo-body')?.innerText.replace(/\\s+/g, ' ').trim(), items: [...d.querySelectorAll('.closeout-item')].map((el) => ({ kind: el.getAttribute('data-kind'), id: el.getAttribute('data-blocker-id'), badge: el.querySelector('.co-badge')?.textContent.trim(), code: el.querySelector('.co-code')?.textContent.trim() })), buttons: [...d.querySelectorAll('.mo-foot button')].map((b) => ({ text: b.textContent.trim(), disabled: b.disabled })) } : null; })()`)
  info('归档弹窗', { title: dialogSnap?.title, items: dialogSnap?.items, body: dialogSnap?.body?.slice(0, 130), buttons: dialogSnap?.buttons })
  check('确认弹窗说明只读、逐项结项处置且不改写原状态', dialogArchiveOpen && dialogSnap?.title?.includes(PNAME) && dialogSnap?.body?.includes('只读') && dialogSnap?.body?.includes('逐项选择结项处置') && dialogSnap?.body?.includes('不改写原事项或交付物状态'), dialogSnap)
  check('归档预检列出未完成事项与待处理交付物，逐项处置未完成时禁止确认', closeoutLoaded && dialogSnap?.items?.length >= 2 && dialogSnap.items.every((i) => ['item', 'deliverable'].includes(i.kind) && i.code) && dialogSnap.items.some((i) => i.kind === 'item') && dialogSnap.items.some((i) => i.kind === 'deliverable') && dialogSnap?.buttons?.find((b) => b.text === '确认归档')?.disabled === true, dialogSnap)
  await shot(`r9-03-owner-archive-dialog-${STAMP}.png`)
  check('弹窗出现时项目仍为 active（确认前不改状态）', (await projectStatus()) === 'active')
  click = await clickText('[role="dialog"][aria-label="确认归档项目"] .mo-foot button', '取消')
  check('点击取消关闭弹窗', click === 'ok' && await waitFor(`!document.querySelector('[role="dialog"][aria-label="确认归档项目"]')`, 5000, 'cancel dialog'), click)
  check('取消归档后仍为 active 且归档按钮仍在', (await projectStatus()) === 'active' && await js(`!!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`归档项目 ${PNAME}`))} + ']')`))

  click = await clickAria(`归档项目 ${PNAME}`)
  await waitFor(`document.querySelector('[role="dialog"][aria-label="确认归档项目"]') !== null`, 6000, 'archive dialog reopen')
  await waitFor(`document.querySelectorAll('[role="dialog"][aria-label="确认归档项目"] .closeout-item').length >= 2`, 9000, 'closeout items reopen')
  const filled = await js(`(() => {
    const d = document.querySelector('[role="dialog"][aria-label="确认归档项目"]');
    const items = [...d.querySelectorAll('.closeout-item')];
    for (const el of items) {
      const disp = el.querySelector('.co-disposition');
      disp.value = 'waived';
      disp.dispatchEvent(new Event('change', { bubbles: true }));
      const note = el.querySelector('.co-note');
      note.value = '关闭旧版功能回归：确认不再推进';
      note.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const overall = d.querySelector('.co-overall-note');
    if (overall) { overall.value = '旧版归档回归：逐项结项后归档'; overall.dispatchEvent(new Event('input', { bubbles: true })); }
    return items.length;
  })()`)
  const confirmReady = await waitFor(`(() => { const d = document.querySelector('[role="dialog"][aria-label="确认归档项目"]'); const b = [...(d?.querySelectorAll('.mo-foot button') || [])].find((x) => x.textContent.includes('确认归档')); return !!b && !b.disabled; })()`, 5000, 'confirm enabled after closeout')
  check('逐项填写处置说明后确认归档可用', filled >= 2 && confirmReady, { filled, confirmReady })
  await shot(`r9-03b-owner-closeout-filled-${STAMP}.png`)
  click = await clickText('[role="dialog"][aria-label="确认归档项目"] .mo-foot button', '确认归档')
  const archiveToast = await waitToastContains('项结项处置已保存并记入审计', 10000)
  check('确认归档成功并提示结项处置已保存并记入审计', click === 'ok' && archiveToast, { click, archiveToast })
  const ownerArchived = await waitFor(`!document.querySelector('[role="dialog"]') && !!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`解除归档 ${PNAME}`))} + ']')`, 9000, 'owner archived state')
  check('归档后审计页显示仅负责人的“解除归档”入口', ownerArchived)
  check('归档状态已真实落库', (await projectStatus()) === 'archived', await projectStatus())
  let auditAfter = await owner.req('GET', `/projects/${pid}/audit-logs?page=1&pageSize=50`)
  let auditItems = auditAfter.json?.items ?? []
  check('审计日志新增 archive 记录（操作人负责人）', auditItems[0]?.action === 'archive' && (auditItems[0]?.detail || '').includes('归档项目') && auditItems[0]?.actor?.id === me.id, auditItems[0])
  await shot(`r9-04-owner-audit-archived-${STAMP}.png`)

  // ---------- 归档后：负责人详情页只读、可继续浏览各标签 ----------
  await nav(`#/item/${itemA}`)
  const archivedAReady = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(ITEM_A_TITLE)} && !!document.querySelector('.archive-banner') && !!document.querySelector('.dh-readonly')`, 12000, 'archived item A')
  check('归档后事项详情出现只读横幅与只读标识', archivedAReady)
  snapA = await js(itemSnapJs)
  info('归档后事项 A', { banner: snapA?.bannerText?.slice(0, 70), header: snapA?.headerButtons, chip: snapA?.readonlyChip, acc: snapA?.accInteractive, footer: snapA?.footerVisible, static: snapA?.staticButtonTexts })
  check('归档事项 A：无任何顶部/底部/底部栏写操作按钮', snapA?.banner && snapA.headerButtons?.length === 0 && !snapA.footerVisible && snapA.footerButtons?.length === 0 && snapA.staticButtonTexts?.length === 0, snapA)
  check('归档事项 A：只读胶囊与只读解释文案可见', snapA?.readonlyChip?.includes('只读视图') && snapA?.accNote?.includes('只读视图') && snapA?.accNote?.includes('仅可查看'), snapA?.accNote)
  check('归档事项 A：验收条件不可点击/键盘聚焦', snapA?.accInteractive === 0 && snapA?.accTabindex === 0, { role: snapA?.accInteractive, tabindex: snapA?.accTabindex })
  check('归档事项 A：依赖写入口消失、AI 区显示只读说明且无委派入口', !snapA?.depAdd && !snapA?.depDel && !snapA?.delegateBtn && !snapA?.adActions && snapA?.adEmpty?.includes('只读成员不能发起委派'), snapA)
  await shot(`r9-05-owner-item-archived-${STAMP}.png`)

  clickedTab = await clickText('.d-tabs button', '资料')
  await waitFor(`!!document.querySelector('.ir-panel')`, 8000, 'archived files tab')
  fileSnap = await js(`(() => { const root = document.querySelector('.page.detail'); return { add: Boolean(root.querySelector('.ir-add-btn')), unlink: Boolean(root.querySelector('.ir-unlink-btn')), rows: root.querySelectorAll('.ir-row').length, buttons: [...root.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => /提交成果|申请变更|引用资料|解除引用|确认引用/.test(t)), hasDeliverable: root.innerText.includes('归档前交付说明.md'), hasLinkedDoc: root.innerText.includes(${JSON.stringify(DOC_TITLE)}) }; })()`)
  check('归档事项 A：资料页历史交付物与引用资料仍可查阅', clickedTab === 'ok' && fileSnap.rows === 1 && fileSnap.hasDeliverable && fileSnap.hasLinkedDoc, fileSnap)
  check('归档事项 A：资料页提交成果/引用/解除引用入口全部隐藏', !fileSnap.add && !fileSnap.unlink && fileSnap.buttons?.length === 0, fileSnap)
  await shot(`r9-06-owner-item-files-archived-${STAMP}.png`)
  clickedTab = await clickText('.d-tabs button', '变更记录')
  await waitFor(`!!document.querySelector('.ir-panel') === false`, 5000, 'archived changes tab')
  const archivedChangesBtn = await js(`[...document.querySelectorAll('.page.detail .panel-head button')].filter((b) => /申请变更/.test(b.textContent)).length`)
  check('归档事项 A：变更记录仅可查、申请变更按钮隐藏', clickedTab === 'ok' && archivedChangesBtn === 0, { clickedTab, archivedChangesBtn })

  // ---------- 归档后：阻塞事项只读 ----------
  await nav(`#/item/${itemB}`)
  const archivedBReady = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(ITEM_B_TITLE)} && !!document.querySelector('.block-card') && !!document.querySelector('.archive-banner')`, 12000, 'archived item B')
  const snapB = await js(itemSnapJs)
  info('归档后事项 B', { block: snapB?.blockCard, blockBtn: snapB?.blockBtn, header: snapB?.headerButtons, static: snapB?.staticButtonTexts })
  check('归档事项 B：阻塞原因与等待对象保持可见', archivedBReady && snapB?.blockCard?.includes('等待外部接口确认') && snapB?.blockCard?.includes('外部供应商'), snapB?.blockCard)
  check('归档事项 B：解除阻塞/写操作入口全部隐藏', !snapB?.blockBtn && snapB?.headerButtons?.length === 0 && snapB?.footerButtons?.length === 0 && snapB?.staticButtonTexts?.length === 0, snapB)
  await shot(`r9-07-owner-item-blocked-archived-${STAMP}.png`)

  // ---------- 归档后：看板、成员页只读提示与按钮隐藏 ----------
  await nav(`#/project/${pid}/board`)
  const boardArchived = await waitFor(`!!document.querySelector('.archive-banner') && !!document.querySelector('.page')`, 12000, 'archived board')
  const boardSnap = await js(`(() => ({ banner: document.querySelector('.archive-banner')?.innerText.replace(/\\s+/g, ' ').trim(), createBtns: [...document.querySelectorAll('button')].filter((b) => /新建事项/.test(b.textContent)).length, hasItem: document.body.innerText.includes(${JSON.stringify(ITEM_A_TITLE)}), cols: document.querySelectorAll('.col, .column, .board-col').length }))()`)
  info('归档看板', boardSnap)
  check('归档看板显示只读横幅且不再出现新建事项', boardArchived && boardSnap?.banner?.includes('项目已归档') && boardSnap?.banner?.includes('解除归档') && boardSnap?.createBtns === 0, boardSnap)
  await shot(`r9-08-owner-board-archived-${STAMP}.png`)

  await nav(`#/members?project=${pid}`)
  const membersArchived = await waitFor(`!!document.querySelector('.archive-banner') && !!document.querySelector('.member-list')`, 12000, 'archived members')
  const memberSnap = await js(`(() => ({ banner: !!document.querySelector('.archive-banner'), addBtn: Boolean(document.querySelector('.add-btn')), roleSegs: document.querySelectorAll('.role-seg').length, rows: document.querySelectorAll('.member-list li').length, notice: document.querySelector('.members-notice')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 100) }))()`)
  info('归档成员页', memberSnap)
  check('归档成员页保留名册与只读横幅，邀请/角色控件隐藏', membersArchived && memberSnap?.banner && !memberSnap?.addBtn && memberSnap?.roleSegs === 0 && memberSnap?.rows >= 2, memberSnap)

  // ---------- 负责人通过审计页解除归档 ----------
  await nav(`#/audit?project=${pid}`)
  await waitFor(`!!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`解除归档 ${PNAME}`))} + ']')`, 12000, 'audit archived loaded')
  click = await clickAria(`解除归档 ${PNAME}`)
  const dialogRestoreOpen = await waitFor(`document.querySelector('[role="dialog"][aria-label="确认解除归档"]') !== null`, 6000, 'restore dialog')
  let restoreDialog = await js(`(() => { const d = document.querySelector('[role="dialog"][aria-label="确认解除归档"]'); return d ? { title: d.querySelector('.mo-title')?.textContent.trim(), body: d.querySelector('.mo-body')?.innerText.replace(/\\s+/g, ' ').trim(), buttons: [...d.querySelectorAll('.mo-foot button')].map((b) => b.textContent.trim()) } : null; })()`)
  check('解除归档弹窗说明恢复协作与审计', click === 'ok' && dialogRestoreOpen && restoreDialog?.title?.includes(PNAME) && restoreDialog?.body?.includes('恢复为进行中') && restoreDialog?.body?.includes('记入项目审计'), restoreDialog)
  await shot(`r9-09-owner-restore-dialog-${STAMP}.png`)
  check('解除归档确认前仍为 archived', (await projectStatus()) === 'archived')
  click = await clickText('[role="dialog"][aria-label="确认解除归档"] .mo-foot button', '确认解除归档')
  const restoreToast = await waitToastContains('已解除归档，可继续协作', 10000)
  check('确认解除归档成功并提示“已解除归档，可继续协作”', click === 'ok' && restoreToast, { click, restoreToast })
  const restoredUi = await waitFor(`!document.querySelector('[role="dialog"]') && !!document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(`归档项目 ${PNAME}`))} + ']')`, 9000, 'restored audit state')
  check('解除归档后审计页恢复“归档”入口', restoredUi)
  check('解除归档状态已真实落库', (await projectStatus()) === 'active', await projectStatus())
  auditAfter = await owner.req('GET', `/projects/${pid}/audit-logs?page=1&pageSize=50`)
  auditItems = auditAfter.json?.items ?? []
  check('审计日志追加解除归档记录（update/解除项目归档）', auditItems[0]?.action === 'update' && (auditItems[0]?.detail || '').includes('解除项目归档'), auditItems[0])
  await shot(`r9-10-owner-audit-restored-${STAMP}.png`)

  // ---------- 解除归档后：详情页/看板可写入口恢复 ----------
  await nav(`#/item/${itemA}`)
  const restoredA = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(ITEM_A_TITLE)} && !!document.querySelector('.dh-actions') && !document.querySelector('.archive-banner') && !!document.querySelector('.acc-list li[role="button"]')`, 12000, 'restored item A')
  const restoredSnap = await js(itemSnapJs)
  info('解除归档后事项 A', { header: restoredSnap?.headerButtons, acc: restoredSnap?.accInteractive, footer: restoredSnap?.footerButtons, depAdd: restoredSnap?.depAdd, delegateBtn: restoredSnap?.delegateBtn })
  check('解除归档后事项详情恢复顶部操作、验收交互与底部流转按钮', restoredA && restoredSnap?.headerButtons?.length === 3 && restoredSnap?.accInteractive === 1 && restoredSnap?.footerVisible && restoredSnap?.footerButtons?.length === 1 && !restoredSnap?.readonlyChip && restoredSnap?.accNote?.includes('点击验收条件'), restoredSnap)
  check('解除归档后依赖/资料/AI 委派入口恢复', restoredSnap?.depAdd && restoredSnap?.depDel && restoredSnap?.delegateBtn && restoredSnap?.blockBtn === false, restoredSnap)
  await shot(`r9-11-owner-item-restored-${STAMP}.png`)
  await nav(`#/project/${pid}/board`)
  const boardRestored = await waitFor(`!!document.querySelector('.page') && !document.querySelector('.archive-banner') && !![...document.querySelectorAll('button')].find((b) => b.textContent.includes('新建事项'))`, 12000, 'restored board')
  check('解除归档后看板横幅消失并恢复新建事项入口', boardRestored)
  await shot(`r9-12-owner-board-restored-${STAMP}.png`)

  // ---------- 成员视角：真实登录，无归档管理入口，只读提示一致 ----------
  r = await archiveViaApi(owner, pid)
  check('再次归档供成员视角验证 200', r.status === 200 && r.json?.status === 'archived', r.text.slice(0, 160))
  await cdp.send('Network.clearBrowserCookies')
  await nav('#/login')
  await waitFor(`!!document.querySelector('#username')`, 15000, 'member login page')
  await setInput('#username', MEMBER_USERNAME)
  await setInput('#pwd', PASSWORD)
  await js(`document.querySelector('button.submit').click(); 'submitted'`)
  const loggedMember = await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000, 'member login')
  check('协作成员通过登录表单进入工作台', loggedMember, await js('location.hash'))

  await nav(`#/audit?project=${pid}`)
  await waitFor(`document.querySelector('h1.page-title')?.textContent.includes('操作审计与项目归档')`, 12000, 'member audit')
  await delay(600)
  const memberAudit = await js(`(() => ({ title: document.querySelector('h1.page-title')?.textContent.trim(), archiveActions: document.querySelectorAll('.archive-action').length, archivedEntry: document.body.innerText.includes(${JSON.stringify(PNAME)}), buttons: [...document.querySelectorAll('.archive-manage button, .arc-actions button')].length }))()`)
  info('成员审计页', memberAudit)
  check('协作成员在审计页看不到归档/解除归档操作按钮', memberAudit?.title?.includes('操作审计与项目归档') && memberAudit?.archiveActions === 0 && memberAudit?.buttons === 0, memberAudit)
  await shot(`r9-13-member-audit-no-actions-${STAMP}.png`)

  await nav(`#/project/${pid}/board`)
  const memberBoard = await waitFor(`!!document.querySelector('.archive-banner') && !!document.querySelector('.page')`, 12000, 'member archived board')
  const memberBoardSnap = await js(`(() => ({ banner: document.querySelector('.archive-banner')?.innerText.replace(/\\s+/g, ' ').trim(), createBtns: [...document.querySelectorAll('button')].filter((b) => /新建事项/.test(b.textContent)).length, bodyHasA: document.body.innerText.includes(${JSON.stringify(ITEM_A_TITLE)}) }))()`)
  info('成员归档看板', memberBoardSnap)
  check('协作成员看到归档横幅、历史事项仍可查阅、无新建事项入口', memberBoard && memberBoardSnap?.banner?.includes('项目已归档') && memberBoardSnap?.createBtns === 0 && memberBoardSnap?.bodyHasA, memberBoardSnap)
  await shot(`r9-14-member-board-archived-${STAMP}.png`)

  await nav(`#/item/${itemA}`)
  const memberItem = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(ITEM_A_TITLE)} && !!document.querySelector('.archive-banner') && !!document.querySelector('.dh-readonly')`, 12000, 'member archived item')
  const memberItemSnap = await js(itemSnapJs)
  info('成员归档事项 A', { header: memberItemSnap?.headerButtons, acc: memberItemSnap?.accInteractive, footer: memberItemSnap?.footerVisible, static: memberItemSnap?.staticButtonTexts })
  check('协作成员归档详情页只读：横幅/只读胶囊/无写操作/验收不可交互', memberItem && memberItemSnap?.readonlyChip?.includes('只读视图') && memberItemSnap?.headerButtons?.length === 0 && memberItemSnap?.accInteractive === 0 && !memberItemSnap?.footerVisible && memberItemSnap?.staticButtonTexts?.length === 0, memberItemSnap)
  await shot(`r9-15-member-item-archived-${STAMP}.png`)

  await nav(`#/members?project=${pid}`)
  const memberMembers = await waitFor(`!!document.querySelector('.archive-banner') && !!document.querySelector('.member-list')`, 12000, 'member members page')
  const memberMembersSnap = await js(`(() => ({ banner: Boolean(document.querySelector('.archive-banner')), addBtn: Boolean(document.querySelector('.add-btn')), roleSegs: document.querySelectorAll('.role-seg').length, rows: document.querySelectorAll('.member-list li').length, notice: document.querySelector('.members-notice')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 110) }))()`)
  check('协作成员归档成员页：名册可查、邀请/角色控件隐藏', memberMembers && memberMembersSnap?.banner && !memberMembersSnap?.addBtn && memberMembersSnap?.roleSegs === 0 && memberMembersSnap?.rows >= 2, memberMembersSnap)
  await shot(`r9-16-member-members-archived-${STAMP}.png`)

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
  writeFileSync(path.join(ROOT, '.runtime', `ui-archive-ids-${STAMP}.json`), JSON.stringify(summary, null, 2))
  console.log(`\nTEST_IDS ${JSON.stringify({ stamp: STAMP, projectName: PNAME, projectKey: PKEY, owner: OWNER_USERNAME, member: MEMBER_USERNAME, ...ids })}`)
  console.log(`UI_ARCHIVE ${fails === 0 ? 'ALL_PASS' : 'FAILS=' + fails} checks=${checks} STAMP=${STAMP}`)
  process.exit(fails === 0 ? 0 : 1)
}
