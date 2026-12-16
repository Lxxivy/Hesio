// FR-13 部门承接与子事项指派：真实浏览器全流程验收（owner / member / viewer / 归档只读 / 窄屏）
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
const eq = (name, actual, expected) => check(name, actual === expected, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
const has = (name, value, part) => check(name, String(value ?? '').includes(part), `expected to include ${JSON.stringify(part)} in ${JSON.stringify(value)}`)
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

const STAMP = Date.now().toString().slice(-6)
const PASSWORD = 'Department@12345'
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
  if (res.status !== 201 || !json?.user?.id) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${text.slice(0, 200)}`)
  const sid = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith('hesio_session='))
  if (!sid) throw new Error(`注册 ${key} 成功但未收到 hesio_session`)
  cookies[key] = sid.split(';')[0]
  users[key] = json.user
}

const ownerUsername = `dp_ui_o_${STAMP}`
const memberUsername = `dp_ui_m_${STAMP}`
const viewerUsername = `dp_ui_v_${STAMP}`
await register('owner', ownerUsername, `部门负责人-${STAMP}`)
await register('member', memberUsername, `部门成员-${STAMP}`)
await register('viewer', viewerUsername, `部门访客-${STAMP}`)

async function req(method, p, body, cookie = cookies.owner) {
  const res = await fetch(API + p, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* ignore */ }
  return { status: res.status, json, text }
}
function must(res, label) {
  if (![200, 201].includes(res.status)) throw new Error(`${label} → HTTP ${res.status} ${res.text.slice(0, 300)}`)
  return res.json
}

let chrome = null
let cdp = null
let navSeq = 0
let pid = ''
const fields = {}
try {
  pid = must(await req('POST', '/projects', {
    name: `部门界面验收-${STAMP}`, goal: '验证 FR-13 部门承接与子事项指派真实浏览器流程', key: `UD${STAMP}`,
  }), '创建项目').id
  fields.pid = pid
  must(await req('POST', `/projects/${pid}/members`, { userId: users.member.id, role: 'member' }), '添加 member')
  must(await req('POST', `/projects/${pid}/members`, { userId: users.viewer.id, role: 'viewer' }), '添加 viewer')

  const mkAgent = async (key, name, roleTitle, accessScope = 'project') => {
    const res = must(await req('POST', `/projects/${pid}/agents`, {
      name: `${name}-${STAMP}`, roleTitle, responsibilities: `${roleTitle}相关职责与交付`, accessScope,
      capabilities: [roleTitle], tools: [],
    }), `创建 AI 成员 ${key}`)
    return res
  }
  const agentA = await mkAgent('A', '设计经理甲', '设计经理')
  const agentB = await mkAgent('B', '交互设计师乙', '交互设计师')
  const agentC = await mkAgent('C', '视觉设计师丙', '视觉设计师')
  const agentD = await mkAgent('D', '分析助手丁', '分析助手', 'analysis')
  const aName = `${agentA.name}`
  const bName = `${agentB.name}`
  const cName = `${agentC.name}`
  const dName = `${agentD.name}`
  check('API 夹具：3 个可承接 AI 成员 + 1 个仅分析成员已创建', [agentA.id, agentB.id, agentC.id, agentD.id].every(Boolean) && new Set([agentA.id, agentB.id, agentC.id, agentD.id]).size === 4)

  const stageId = must(await req('GET', `/projects/${pid}/stages`), '读取阶段').items[0].id
  const mkItem = async (key, title, extra = {}) => {
    const res = await req('POST', '/items', {
      projectId: pid, stageId, type: 'task', title, ownerId: users.owner.id,
      acceptance: [{ text: '交付物满足部门界面验收标准' }], ...extra,
    })
    if (res.status !== 201) throw new Error(`创建事项 ${key} 失败 ${res.status} ${res.text.slice(0, 300)}`)
    return res.json
  }
  const parent1 = await mkItem('P1', `界面承接父事项-${STAMP}`)
  const parent2 = await mkItem('P2', `待承接的备选父事项-${STAMP}`)
  const parent3 = await mkItem('P3', `已完成父事项不可承接-${STAMP}`, { status: 'done' })
  const child1 = await mkItem('C1', `创建部门交付清单-${STAMP}`, { parentId: parent1.id })
  const child2 = await mkItem('C2', `复核岗位执行记录-${STAMP}`, { parentId: parent1.id })
  const otherChild = await mkItem('C3', `其他父事项的子事项-${STAMP}`, { parentId: parent2.id })
  fields.fixture = { pid, users: { owner: users.owner.name, member: users.member.name, viewer: users.viewer.name }, agents: { a: agentA.name, b: agentB.name, c: agentC.name, d: agentD.name }, parent1: parent1.title, parent2: parent2.title, parent3: parent3.title, child1: child1.title, child2: child2.title, otherChild: otherChild.title }
  check('API 夹具：父事项 / 两个直接子事项 / 完成父事项 / 其他子事项已创建',
    parent1.parentId == null && child1.parentId === parent1.id && child2.parentId === parent1.id && parent3.status === 'done' && otherChild.parentId === parent2.id)

  const chromePort = await getFreePort()
  chrome = await launchChrome(chromePort, path.join(ROOT, '.runtime', `chrome-departments-${STAMP}`))
  cdp = await Cdp.connect(chromePort)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
  const errors = []
  cdp.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'exception'))
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args ?? []).map((x) => x.value ?? x.description ?? '').join(' '))
  })
  const js = (expr) => evalJs(cdp, expr)
  const nav = async (hash) => {
    await cdp.send('Page.navigate', { url: `${WEB}/?ui=dept-${STAMP}-${++navSeq}${hash}` })
    await delay(480)
  }
  async function waitFor(expr, timeoutMs = 12000) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      try { if (await js(expr)) return true } catch { /* retry */ }
      await delay(110)
    }
    return false
  }
  async function shot(name) {
    await delay(140)
    const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = path.join(SHOTS, `departments-${STAMP}-${name}.png`)
    writeFileSync(file, Buffer.from(res.data, 'base64'))
    return file
  }
  async function setInput(selector, value) {
    return js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`)
  }
  async function setSelectAt(index, value) {
    return js(`(() => { const el = document.querySelectorAll('.dep-modal select.field')[${index}]; if (!el) return 'missing';
      el.focus();
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('change', { bubbles: true })); el.blur(); return el.value; })()`)
  }
  const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
  const textAll = (selector) => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())`)
  const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
  const count = (selector) => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
  const click = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`)
  const modalOptions = (index) => js(`[...(document.querySelectorAll('.dep-modal select.field')[${index}]?.options || [])].map(o => ({ value: o.value, text: o.textContent.replace(/\\s+/g, ' ').trim() }))`)
  async function login(key, username) {
    await cdp.send('Network.clearBrowserCookies')
    await nav('#/login')
    if (!(await waitFor(`!!document.querySelector('#username') && !!document.querySelector('#pwd')`))) throw new Error(`登录页未渲染 (${key})`)
    await setInput('#username', username)
    await setInput('#pwd', PASSWORD)
    await js(`document.querySelector('button.submit')?.click(); true`)
    const ok = await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000)
    if (!ok) throw new Error(`${key} 登录失败：${await js('location.hash')} ${await text('.note--warn')}`)
  }
  async function openTarget() {
    await nav(`#/departments?project=${pid}`)
    return waitFor(`!!document.querySelector('.dep-body') && !!document.querySelector('.dep-page')`)
  }
  const stats = () => textAll('.dep-stat b')
  const cardNames = () => textAll('.dep-card h4')
  const pickOption = async (index, value) => {
    const got = await setSelectAt(index, value)
    await delay(80)
    return got
  }
  const checkNoHorizontalOverflow = async (label) => {
    const dims = await js(`(() => { const p=document.querySelector('.dep-page'); const de=document.documentElement; return { win: window.innerWidth, docW: de.scrollWidth, bodyW: document.body.scrollWidth, pageW: p?.scrollWidth || 0, pageClientW: p?.clientWidth || 0 }; })()`)
    check(`${label}：页面无横向溢出（文档/页面宽度不超视口）`, dims.docW <= dims.win + 1 && dims.bodyW <= dims.win + 1 && dims.pageW <= dims.pageClientW + 1, dims)
    return dims
  }

  const deptName = `产品设计部-${STAMP}`
  const desc1 = `负责需求拆解、交互与视觉交付（${STAMP}）`
  const descEdited = `负责需求拆解、交互、视觉交付与设计走查（${STAMP}）`
  const tempDept = `临时验证组-${STAMP}`
  const undertNote = `请完成本季度部门协作规范落地（${STAMP}）`
  const assignNote1 = `先梳理部门交付清单并同步负责人（${STAMP}）`
  const assignNote2 = `逐条核对岗位执行记录并回填结论（${STAMP}）`
  const revokeReason = `界面验收：交付安排调整（${STAMP}）`
  const reassignNote = `根据调整后的安排重新指派并继续交付（${STAMP}）`

  // ============================== owner：空态、校验、配置 ==============================
  await login('owner', ownerUsername)
  check('owner 登录并进入部门承接页', await openTarget(), await js('location.hash'))
  eq('空态页标题', await text('.page-title'), '部门承接与子事项指派')
  eq('空态角色标识', await text('.dep-role'), '项目负责人')
  eq('空态统计为 [部门0, 可承接成员3, 承接0, 指派0]', JSON.stringify(await stats()), JSON.stringify(['0', '3', '0', '0']))
  eq('空态部门提示标题', await text('.dep-empty__title'), '还没有部门')
  has('空态承接区提示先创建部门', await text('.dep-hint'), '请先创建至少一个部门并指定执行成员')
  check('空态 owner 可新增部门/首部门，但承接按钮禁用且无首承接按钮',
    (await exists('[data-action="add-department"]')) && (await exists('[data-action="add-first-department"]')) && (await js(`document.querySelector('[data-action="add-undertaking"]')?.disabled === true`)) && !(await exists('[data-action="add-first-undertaking"]')))
  await checkNoHorizontalOverflow('空态 1440px')
  fields.shots = [await shot('owner-empty')]

  await click('[data-action="add-first-department"]')
  check('点击「创建第一个部门」弹出新增部门弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="新增部门"]')`))
  eq('新增部门弹层标题', await text('.dep-modal__head h3'), '新增部门')
  const managerOpts = await modalOptions(0)
  eq('经理下拉仅项目协作成员的 3 个选项 + 1 个禁用占位', managerOpts.length, 4)
  check('经理下拉不含仅分析成员，含 3 位可承接 AI 成员', !managerOpts.some((o) => o.text.includes(dName)) && [aName, bName, cName].every((n) => managerOpts.some((o) => o.text.includes(n))), managerOpts)
  const initialManagerId = await js(`document.querySelectorAll('.dep-modal select.field')[0]?.value || ''`)
  check('新增部门默认选中一位可承接成员为经理（非仅分析成员）', [agentA.id, agentB.id, agentC.id].includes(initialManagerId) && managerOpts.some((o) => o.value === initialManagerId && !o.text.includes('请选择')), initialManagerId)
  eq('显式选择 A 为部门经理', await setSelectAt(0, agentA.id), agentA.id)
  await delay(150)
  eq('切换经理后执行成员复选框从零开始', await count('.dep-modal .dep-check input:checked'), 0)
  const memberChoices = await textAll('.dep-modal .dep-check__text b')
  check('执行成员可选项排除当前经理且仅含项目协作成员', memberChoices.length === 2 && memberChoices.some((x) => x.includes(bName)) && memberChoices.some((x) => x.includes(cName)) && !memberChoices.some((x) => x.includes(aName) || x.includes(dName)), memberChoices)

  await click('[data-action="submit-department"]')
  check('部门名为空时前端校验阻止提交并定位到名称字段', await waitFor(`(document.querySelector('.dep-modal .dep-field em')?.innerText || '').includes('部门名称不能为空')`))
  eq('本地校验失败时弹层保持打开', await exists('.dep-modal[aria-label="新增部门"]'), true)

  await setInput('.dep-modal input.field', deptName)
  await setInput('.dep-modal textarea.field', desc1)
  const clickDeptCheck = async (name, on) => js(`(() => { const label = [...document.querySelectorAll('.dep-modal .dep-check')].find(l => (l.querySelector('b')?.textContent || '').includes(${JSON.stringify(name)})); if (!label) return 'missing'; const input = label.querySelector('input'); if (!!input.checked === ${on}) return 'noop'; label.click(); return 'clicked'; })()`)
  eq('勾选执行成员 B', await clickDeptCheck(bName, true), 'clicked')
  eq('勾选执行成员 C', await clickDeptCheck(cName, true), 'clicked')
  await delay(120)
  eq('执行成员复选框已勾选 B、C 两位', await count('.dep-modal .dep-check input:checked'), 2)
  // 计数在「执行成员」字段标题的 small 中
  has('执行成员已选计数显示已选 2 位', await js(`[...document.querySelectorAll('.dep-modal .dep-field > span small')].map(e => e.innerText).join(' | ')`), '已选 2 位')
  fields.shots.push(await shot('owner-dept-modal'))
  await click('[data-action="submit-department"]')
  check('提交新增部门后弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="新增部门"]')`))
  check('新增部门卡片渲染且描述/经理/成员正确', await waitFor(`!!document.querySelector('.dep-card') && [...document.querySelectorAll('.dep-card h4')].some(h => h.textContent.includes(${JSON.stringify(deptName)}))`))
  const deptId = await js(`document.querySelector('.dep-card[data-department-id]')?.getAttribute('data-department-id') || ''`)
  fields.deptId = deptId
  check('部门 ID 已生成', /^dept-|^[a-z]/i.test(deptId) && deptId.length > 3, deptId)
  const firstCardText = await text('.dep-card')
  has('部门卡显示部门经理且已切换到所选经理 A', firstCardText, aName)
  has('部门卡显示经理岗位名称', firstCardText, '设计经理')
  has('部门卡显示执行成员 B', firstCardText, bName)
  has('部门卡显示执行成员 C', firstCardText, cName)
  check('部门卡不展示仅分析成员', !firstCardText.includes(dName), firstCardText)
  has('部门卡描述保留输入', firstCardText, desc1)
  eq('新增后统计 [1,3,0,0]', JSON.stringify(await stats()), JSON.stringify(['1', '3', '0', '0']))
  eq('新增后 owner 出现编辑/删除部门按钮', (await count('[data-action="edit-department"]')) + (await count('[data-action="remove-department"]')), 2)
  await checkNoHorizontalOverflow('创建首个部门后 1440px')
  fields.shots.push(await shot('owner-dept-created'))

  // 临时第二个部门：展示无成员空态并验证删除确认流程
  await click('[data-action="add-department-inline"]')
  check('点击「新增部门」再次弹出新增弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="新增部门"]')`))
  await setInput('.dep-modal input.field', tempDept)
  await click('[data-action="submit-department"]')
  check('临时部门创建成功并显示无执行成员空态', await waitFor(`[...document.querySelectorAll('.dep-card h4')].some(h => h.textContent.includes(${JSON.stringify(tempDept)})) && !!document.querySelector('.dep-card__empty')`))
  eq('两个部门时部门卡数为 2', await count('.dep-card'), 2)
  has('未配置成员的部门卡给出不可指派提示', await text('.dep-card__empty'), '尚未配置执行成员，暂时不能指派子事项')
  await js(`(() => { const card = [...document.querySelectorAll('.dep-card')].find(c => (c.querySelector('h4')?.textContent || '').includes(${JSON.stringify(tempDept)})); card?.querySelector('[data-action="remove-department"]')?.click(); return true; })()`)
  check('删除部门弹出二次确认', await waitFor(`!!document.querySelector('.dep-modal[aria-label="删除部门"]')`))
  has('删除确认文案包含部门名', await text('.dep-modal[aria-label="删除部门"] h3'), tempDept)
  await click('[data-action="confirm-remove-department"]')
  check('确认删除临时部门后弹层关闭且只剩一个部门', await waitFor(`!document.querySelector('.dep-modal[aria-label="删除部门"]') && document.querySelectorAll('.dep-card').length === 1`))
  eq('删除后卡片为原部门', await text('.dep-card h4'), deptName)

  // 编辑部门：经理从 A 改为 C → C 自动从执行成员中剔除 → 再把 A 加为成员
  await js(`(() => { const card = [...document.querySelectorAll('.dep-card')].find(c => (c.querySelector('h4')?.textContent || '').includes(${JSON.stringify(deptName)})); card?.querySelector('[data-action="edit-department"]')?.click(); return true; })()`)
  check('打开编辑部门岗位弹层并回填数据', await waitFor(`!!document.querySelector('.dep-modal[aria-label="编辑部门岗位"]')`))
  eq('编辑弹层名称已回填', await js(`document.querySelector('.dep-modal input.field')?.value || ''`), deptName)
  eq('编辑弹层经理已回填 A', await js(`document.querySelectorAll('.dep-modal select.field')[0]?.value || ''`), agentA.id)
  eq('编辑弹层初始已选执行成员为 B、C', await count('.dep-modal .dep-check input:checked'), 2)
  eq('把经理下拉切换为 C', await setSelectAt(0, agentC.id), agentC.id)
  await delay(150)
  const checkedAfterManager = await js(`[...document.querySelectorAll('.dep-modal .dep-check input:checked')].map(i => i.closest('.dep-check').querySelector('b')?.textContent.trim() || '')`)
  check('切换经理为 C 后自动剔除 C 的重复执行成员勾选，只剩 B', checkedAfterManager.length === 1 && checkedAfterManager[0].includes(bName), checkedAfterManager)
  const choicesAfterManager = await textAll('.dep-modal .dep-check__text b')
  check('切换经理后可选成员变为 A、B，不再包含 C 与仅分析 D', choicesAfterManager.length === 2 && choicesAfterManager.some((x) => x.includes(aName)) && choicesAfterManager.some((x) => x.includes(bName)) && !choicesAfterManager.some((x) => x.includes(cName) || x.includes(dName)), choicesAfterManager)
  eq('把 A 勾选为执行成员', await clickDeptCheck(aName, true), 'clicked')
  await setInput('.dep-modal textarea.field', descEdited)
  await delay(120)
  has('调岗后执行成员计数已选 2 位', await js(`[...document.querySelectorAll('.dep-modal .dep-field > span small')].map(e => e.innerText).join(' | ')`), '已选 2 位')
  await click('[data-action="submit-department"]')
  check('保存岗位后编辑弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="编辑部门岗位"]')`))
  check('编辑保存后卡片经理变为 C、说明更新、成员为 B/A', await waitFor(`(() => { const c=document.querySelector('.dep-card'); const t=c?.innerText||''; return t.includes(${JSON.stringify(cName)}) && t.includes(${JSON.stringify(descEdited)}) && t.includes(${JSON.stringify(aName)}) && t.includes(${JSON.stringify(bName)}); })()`))
  const editedCard = await text('.dep-card')
  check('调岗保存后 C 只作为经理出现，不再在成员 chips 中重复', !(await textAll('.dep-card .dep-member-chip')).some((x) => x.includes(cName)), await textAll('.dep-card .dep-member-chip'))
  has('编辑保存后部门卡仍展示经理岗位', editedCard, '视觉设计师')
  eq('编辑保存后统计仍为 [1,3,0,0]', JSON.stringify(await stats()), JSON.stringify(['1', '3', '0', '0']))

  // ============================== owner：登记承接 ==============================
  await click('[data-action="add-undertaking"]')
  check('点击「登记承接」弹出承接弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="登记部门承接"]')`))
  const parentOpts = await modalOptions(0)
  check('承接下拉含未完成待承接 P2，不含已完成 P3 与已承接前的排除项', parentOpts.some((o) => o.text.includes(parent2.title)) && !parentOpts.some((o) => o.text.includes(parent3.title)), parentOpts)
  check('承接下拉包含 P1', parentOpts.some((o) => o.text.includes(parent1.title)))
  const deptOpts = await modalOptions(1)
  eq('承接部门下拉只有 1 个已创建部门', deptOpts.length, 1)
  has('承接部门选项展示经理与成员数', deptOpts[0].text, cName)
  const defaultParent = await js(`document.querySelectorAll('.dep-modal select.field')[0]?.value || ''`)
  check('默认承接事项为首个未完成事项', parentOpts.some((o) => o.value === defaultParent), defaultParent)
  eq('选择承接父事项 P1', await pickOption(0, parent1.id), parent1.id)
  eq('选择承接部门', await pickOption(1, deptId), deptId)
  await setInput('.dep-modal textarea.field', undertNote)
  fields.shots.push(await shot('owner-undertake-modal'))
  await click('[data-action="submit-undertaking"]')
  check('提交承接后弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="登记部门承接"]')`))
  check('承接卡片渲染 P1 并显示部门、经理、说明', await waitFor(`(() => { const u=document.querySelector('.dep-undertake'); const t=u?.innerText||''; return t.includes(${JSON.stringify(parent1.title)}) && t.includes(${JSON.stringify(deptName)}) && t.includes(${JSON.stringify(cName)}) && t.includes(${JSON.stringify(undertNote)}); })()`))
  const uText = await text('.dep-undertake')
  has('承接卡显示责任经理为 C 且岗位正确', uText, `责任经理${cName}视觉设计师`)
  has('承接卡显示发起负责人为 owner', uText, `发起负责人${users.owner.name}`)
  has('承接卡显示承接说明', uText, `“${undertNote}”`)
  eq('承接后统计为 [1,3,1,0]', JSON.stringify(await stats()), JSON.stringify(['1', '3', '1', '0']))
  has('部门卡「承接中」计数更新为 1', await text('.dep-pill'), '承接中 1')
  const parentAfterUndertake = must(await req('GET', `/items/${parent1.id}`), '读取承接后 P1')
  eq('承接后 P1 负责人变为部门经理 C', parentAfterUndertake.owner?.id || parentAfterUndertake.ownerId, agentC.id)
  await checkNoHorizontalOverflow('承接后 1440px')
  fields.shots.push(await shot('owner-undertaken'))

  await click('[data-action="add-undertaking"]')
  await waitFor(`!!document.querySelector('.dep-modal[aria-label="登记部门承接"]')`)
  const parentOptsAgain = await modalOptions(0)
  check('已承接的 P1 不再出现在待承接下拉，P2 仍可选', !parentOptsAgain.some((o) => o.value === parent1.id) && parentOptsAgain.some((o) => o.value === parent2.id), parentOptsAgain)
  await click('.dep-modal .dep-modal__x')
  await waitFor(`!document.querySelector('.dep-modal[aria-label="登记部门承接"]')`)

  // ============================== owner：指派子事项 ==============================
  await click('.dep-undertake [data-action="assign-child"]')
  check('点击「指派子事项」弹出指派弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  has('指派弹层展示权限边界说明', await text('.dep-boundary'), '不可跨部门或越级指派')
  const childOpts = await modalOptions(0)
  check('直接子事项下拉只列出 P1 的两个直接子事项 C1/C2', childOpts.length === 2 && childOpts.some((o) => o.value === child1.id) && childOpts.some((o) => o.value === child2.id), childOpts)
  check('直接子事项下拉不包含父事项、其他父事项子项或已完成事项', !childOpts.some((o) => o.value === parent1.id || o.value === parent2.id || o.value === parent3.id || o.value === otherChild.id), childOpts)
  const assignMemberOpts = await modalOptions(1)
  check('可指派成员下拉仅当前部门执行成员 A/B', assignMemberOpts.length === 2 && assignMemberOpts.some((o) => o.value === agentA.id) && assignMemberOpts.some((o) => o.value === agentB.id) && !assignMemberOpts.some((o) => o.value === agentC.id || o.value === agentD.id), assignMemberOpts)
  eq('选择子事项 C1', await pickOption(0, child1.id), child1.id)
  eq('选择执行成员 A', await pickOption(1, agentA.id), agentA.id)
  await setInput('.dep-modal textarea.field', assignNote1)
  fields.shots.push(await shot('owner-assign-modal'))
  await click('[data-action="submit-assignment"]')
  check('提交指派后弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  check('指派记录行渲染 C1 → A 及说明', await waitFor(`(() => { const rows=[...document.querySelectorAll('.dep-assign-row')]; return rows.length === 1 && rows[0].innerText.includes(${JSON.stringify(child1.title)}) && rows[0].innerText.includes(${JSON.stringify(aName)}) && rows[0].innerText.includes(${JSON.stringify(assignNote1)}); })()`))
  const row1 = await text('.dep-assign-row')
  has('指派记录显示执行成员岗位 A', row1, '执行成员 · 设计经理')
  has('指派记录显示指派登记人 owner', row1, `指派登记人：${users.owner.name}`)
  eq('指派计数徽标为 1', await text('.dep-assign-count'), '1')
  eq('指派后统计子事项指派为 1', (await stats())[3], '1')
  const parentListAfterOwner = must(await req('GET', `/projects/${pid}/department-undertakings`), '读取承接列表')
  check('API：承接列表有 1 条，assignments[0] 的 childItemId=C1 且 assignee=A',
    parentListAfterOwner.items?.length === 1 && parentListAfterOwner.items[0].assignments?.length === 1 && parentListAfterOwner.items[0].assignments[0].childItemId === child1.id && parentListAfterOwner.items[0].assignments[0].assignee?.id === agentA.id, JSON.stringify(parentListAfterOwner.items?.[0]?.assignments))
  const child1AfterOwner = must(await req('GET', `/items/${child1.id}`), '读取指派后的 C1')
  eq('指派后 C1 负责人已变为 A', child1AfterOwner.owner?.id || child1AfterOwner.ownerId, agentA.id)
  fields.shots.push(await shot('owner-assigned'))

  await click('.dep-undertake [data-action="assign-child"]')
  await waitFor(`!!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`)
  const childOptsAfter = await modalOptions(0)
  check('重新打开指派弹层后已指派 C1 被排除，仅剩 C2', childOptsAfter.length === 1 && childOptsAfter[0].value === child2.id, childOptsAfter)
  await click('.dep-modal .dep-modal__x')
  await waitFor(`!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`)

  // 删除保护：有承接历史/派发的部门不可删除，错误在弹层内保留并可取消
  const clickDeptAction = (name, action) => js(`(() => { const card=[...document.querySelectorAll('.dep-card')].find(c => (c.querySelector('h4')?.textContent || '').includes(${JSON.stringify(name)})); card?.querySelector('[data-action="${action}"]')?.click(); return true; })()`)
  await clickDeptAction(deptName, 'remove-department')
  await waitFor(`!!document.querySelector('.dep-modal[aria-label="删除部门"]')`)
  await click('[data-action="confirm-remove-department"]')
  check('有承接记录的部门删除被后端 409 拒绝并在弹层内展示原因', await waitFor(`(document.querySelector('.dep-modal[aria-label="删除部门"] .note--warn')?.innerText || '').includes('已有承接记录，不能删除')`), await text('.dep-modal[aria-label="删除部门"] .dep-modal__body'))
  eq('删除冲突后部门卡片仍保留', await count('.dep-card'), 1)
  await click('.dep-modal[aria-label="删除部门"] .dep-modal__foot .btn--ghost')
  check('取消删除后确认弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="删除部门"]')`))
  await click('.dep-page .page-head .btn.btn--ghost')
  await delay(400)

  // ============================== member：只读配置、可代部门经理指派剩余子项 ==============================
  await login('member', memberUsername)
  check('member 登录并进入部门承接页', await openTarget(), await js('location.hash'))
  eq('member 角色标识', await text('.dep-role'), '项目成员')
  has('member 提示可代部门经理指派、不可改配置', await text('.note--info'), '部门配置和承接登记仅项目负责人可修改')
  check('member 不显示新增/编辑/删除部门与登记承接按钮', (await count('[data-action="add-department"]')) === 0 && (await count('[data-action="add-department-inline"]')) === 0 && (await count('[data-action="edit-department"]')) === 0 && (await count('[data-action="remove-department"]')) === 0 && (await count('[data-action="add-undertaking"]')) === 0)
  eq('member 仍可看到部门卡承接计数 1 与指派入口', `${await count('.dep-card')}/${await count('.dep-pill')}/${await count('.dep-undertake [data-action="assign-child"]')}`, '1/1/1')
  eq('member 看到 owner 已派发的 1 条记录', await count('.dep-assign-row'), 1)
  await click('.dep-undertake [data-action="assign-child"]')
  check('member 打开指派弹层成功', await waitFor(`!!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  check('member 打开指派弹层时剩余可派发子项仅 C2，成员仅 A/B', (await modalOptions(0)).length === 1 && (await modalOptions(0))[0].value === child2.id && (await modalOptions(1)).length === 2)

  // 前端本地校验：清空子事项后直接提交 → 字段错误、不关闭、不发起成功请求
  await setSelectAt(0, '')
  await delay(80)
  await click('[data-action="submit-assignment"]')
  check('指派弹层空子事项本地校验显示「请选择要指派的直接子事项」', await waitFor(`[...document.querySelectorAll('.dep-modal .dep-field em')].some(e => (e.innerText || '').includes('请选择要指派的直接子事项'))`))
  eq('本地校验失败弹层保持打开', await exists('.dep-modal[aria-label="指派子事项给部门成员"]'), true)
  eq('member 重新选择剩余子事项 C2', await pickOption(0, child2.id), child2.id)
  await setInput('.dep-modal textarea.field', assignNote2)
  const memberAssignOpts = await modalOptions(1)
  await pickOption(1, agentB.id)
  has('member 指派成员选项含 B 岗位', memberAssignOpts.find((o) => o.value === agentB.id)?.text || '', '交互设计师')
  fields.shots.push(await shot('member-assign-modal'))
  await click('[data-action="submit-assignment"]')
  check('member 提交第二项指派后弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  check('member 指派后第 2 条记录出现且统计为 2', await waitFor(`document.querySelectorAll('.dep-assign-row').length === 2 && [...document.querySelectorAll('.dep-stat b')][3]?.textContent.trim() === '2'`), await stats())
  const row2 = (await textAll('.dep-assign-row')).find((r) => r.includes(child2.title)) || ''
  has('第 2 条记录包含执行成员 B', row2, bName)
  has('第 2 条记录展示 B 的岗位', row2, '执行成员 · 交互设计师')
  has('第 2 条记录包含指派说明', row2, assignNote2)
  has('第 2 条记录指派登记人为 member', row2, `指派登记人：${users.member.name}`)
  eq('member 对两条生效指派均有撤回入口', await count('.dep-undertake [data-action="revoke-assignment"]'), 2)
  const child2After = must(await req('GET', `/items/${child2.id}`), '读取指派后的 C2')
  eq('member 代办指派后 C2 负责人变为 B', child2After.owner?.id || child2After.ownerId, agentB.id)
  await checkNoHorizontalOverflow('member 指派完成后 1440px')
  fields.shots.push(await shot('member-assigned'))

  await click('.dep-undertake [data-action="assign-child"]')
  check('member 再开指派弹层时显示无可派发对象的边界提示', await waitFor(`(document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"] .note--warn')?.innerText || '').includes('直接子事项均已指派')`), await text('.dep-modal[aria-label="指派子事项给部门成员"] .dep-modal__body'))
  eq('无可派发时弹层不显示子事项/成员下拉区', await count('.dep-modal[aria-label="指派子事项给部门成员"] .dep-field'), 0)
  eq('无可派发时确认指派按钮禁用', await js(`document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"] [data-action="submit-assignment"]')?.disabled === true`), true)
  await click('.dep-modal .dep-modal__x')
  await waitFor(`!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`)

  // ============================== viewer：只读、无任何写入口 ==============================
  await login('viewer', viewerUsername)
  check('viewer 登录并进入部门承接页', await openTarget(), await js('location.hash'))
  eq('viewer 角色标识', await text('.dep-role'), '只读访客')
  has('viewer 看到只读角色说明', await text('.dep-callout p'), '你当前只读，可查看部门、承接和指派记录')
  eq('viewer 页面不存在任何 data-action 写操作入口', await count('.dep-page [data-action]'), 0)
  eq('viewer 不显示任何部门编辑/删除/新增入口', await count('.dep-card__foot'), 0)
  check('viewer 仍可查看 1 个部门、1 条承接及 2 条指派记录', (await count('.dep-card')) === 1 && (await count('.dep-undertake')) === 1 && (await count('.dep-assign-row')) === 2)
  eq('viewer 统计仍显示真实数量 [1,3,1,2]', JSON.stringify(await stats()), JSON.stringify(['1', '3', '1', '2']))
  await checkNoHorizontalOverflow('viewer 只读 1440px')
  fields.shots.push(await shot('viewer-readonly'))

  // ============================== owner：撤回指派 → 本地校验 → 负责人恢复 → 历史与再指派 ==============================
  await login('owner', ownerUsername)
  check('owner 为撤回与再指派验收重新登录', true)
  check('owner 重新进入部门承接页', await openTarget())
  eq('两条生效指派均向 owner 展示撤回入口', await count('.dep-undertake [data-action="revoke-assignment"]'), 2)
  await click('.dep-undertake [data-action="revoke-assignment"]')
  check('点击「撤回指派」打开撤回确认弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="撤回部门指派"]')`))
  has('撤回弹层说明保留历史及负责人恢复边界', await text('.dep-modal[aria-label="撤回部门指派"] .dep-boundary'), '仅当负责人仍是这位执行成员时才恢复指派前的负责人')
  has('撤回弹层展示原负责人姓名', await text('.dep-modal[aria-label="撤回部门指派"] .dep-boundary'), users.owner.name)
  await click('[data-action="submit-revoke"]')
  check('撤回原因为空时弹层本地校验提示', await waitFor(`(document.querySelector('.dep-modal[aria-label="撤回部门指派"] .dep-field em')?.innerText || '').includes('请填写撤回原因')`))
  eq('本地校验失败后撤回弹层保持打开', await exists('.dep-modal[aria-label="撤回部门指派"]'), true)
  eq('本地校验未产生额外指派历史', await count('.dep-assign-row'), 2)
  await setInput('.dep-modal[aria-label="撤回部门指派"] textarea.field', revokeReason)
  check('输入撤回原因后本地校验提示自动消失', await waitFor(`!document.querySelector('.dep-modal[aria-label="撤回部门指派"] .dep-field em')`))
  fields.shots.push(await shot('owner-revoke-modal'))
  await click('[data-action="submit-revoke"]')
  check('填写原因提交后撤回弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="撤回部门指派"]')`))
  check('撤回后历史保留 1 条已撤回 + 1 条生效记录', await waitFor(`document.querySelectorAll('.dep-assign-row[data-assignment-status="revoked"]').length === 1 && document.querySelectorAll('.dep-assign-row[data-assignment-status="active"]').length === 1 && document.querySelectorAll('.dep-assign-row').length === 2`), await count('.dep-assign-row'))
  const revokedRowText = await text('.dep-assign-row[data-assignment-status="revoked"]')
  has('已撤回记录带「已撤回」标记', revokedRowText, '已撤回')
  has('已撤回记录展示撤回原因', revokedRowText, revokeReason)
  has('已撤回记录展示操作人 owner', revokedRowText, `操作人 ${users.owner.name}`)
  eq('撤回后生效指派计数徽标更新为 1', await text('.dep-assign-count'), '1')
  eq('撤回后统计子事项指派为 1', (await stats())[3], '1')
  const child1AfterRevoke = must(await req('GET', `/items/${child1.id}`), '读取撤回后的 C1')
  eq('撤回后 C1 负责人恢复为项目负责人', child1AfterRevoke.owner?.id || child1AfterRevoke.ownerId, users.owner.id)
  const afterRevokeList = must(await req('GET', `/projects/${pid}/department-undertakings`), '读取撤回后的承接列表')
  check('API 返回两条历史，C1 撤回记录 revokedBy=owner 且原因/原负责人快照完整',
    afterRevokeList.items?.[0]?.assignments?.length === 2 && afterRevokeList.items[0].assignments[0].status === 'revoked' && afterRevokeList.items[0].assignments[0].revokedBy?.id === users.owner.id && afterRevokeList.items[0].assignments[0].revokeReason === revokeReason && afterRevokeList.items[0].assignments[0].previousOwnerId === users.owner.id && afterRevokeList.items[0].assignments[0].assigneeId === agentA.id, JSON.stringify(afterRevokeList.items?.[0]?.assignments))
  await js(`document.querySelector('.dep-assign-row[data-assignment-status="revoked"]')?.scrollIntoView({ block: 'center' })`)
  await delay(160)
  fields.shots.push(await shot('owner-revoked'))
  await click('.dep-undertake [data-action="assign-child"]')
  check('撤回后可重新打开指派弹层', await waitFor(`!!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  const childOptsAfterRevoke = await modalOptions(0)
  check('已撤回子项 C1 回到可指派列表，仍生效的 C2 被排除', childOptsAfterRevoke.length === 1 && childOptsAfterRevoke[0].value === child1.id, childOptsAfterRevoke)
  await pickOption(0, child1.id)
  await pickOption(1, agentA.id)
  await setInput('.dep-modal textarea.field', reassignNote)
  fields.shots.push(await shot('owner-reassign-modal'))
  await click('[data-action="submit-assignment"]')
  check('重新指派提交后弹层关闭', await waitFor(`!document.querySelector('.dep-modal[aria-label="指派子事项给部门成员"]')`))
  check('重新指派后共 1 条已撤回 + 2 条生效历史', await waitFor(`document.querySelectorAll('.dep-assign-row').length === 3 && document.querySelectorAll('.dep-assign-row[data-assignment-status="revoked"]').length === 1 && document.querySelectorAll('.dep-assign-row[data-assignment-status="active"]').length === 2`), await count('.dep-assign-row'))
  eq('重新指派后生效计数徽标为 2', await text('.dep-assign-count'), '2')
  eq('重新指派后统计子事项指派为 2', (await stats())[3], '2')
  const historyRows = await textAll('.dep-assign-row')
  check('原已撤回记录保留原因与操作人，新记录带新说明', historyRows.some((r) => r.includes('已撤回') && r.includes(revokeReason)) && historyRows.some((r) => r.includes(reassignNote) && r.includes(aName)), historyRows)
  const child1AfterReassign = must(await req('GET', `/items/${child1.id}`), '读取重新指派后的 C1')
  eq('重新指派后 C1 负责人为 A', child1AfterReassign.owner?.id || child1AfterReassign.ownerId, agentA.id)
  const afterReassignList = must(await req('GET', `/projects/${pid}/department-undertakings`), '读取重新指派后的承接列表')
  check('API 历史为 3 条，新增 active 指派是独立新 id 且状态顺序正确',
    afterReassignList.items?.[0]?.assignments?.length === 3 && afterReassignList.items[0].assignments[0].status === 'revoked' && afterReassignList.items[0].assignments[1].status === 'active' && afterReassignList.items[0].assignments[2].status === 'active' && afterReassignList.items[0].assignments[1].id !== afterReassignList.items[0].assignments[2].id, JSON.stringify(afterReassignList.items?.[0]?.assignments))
  await checkNoHorizontalOverflow('owner 撤回并重新指派后 1440px')
  await js(`document.querySelector('.dep-assign-row[data-assignment-status="active"]:last-of-type')?.scrollIntoView({ block: 'center' })`)
  await delay(160)
  fields.shots.push(await shot('owner-reassigned'))

  // ============================== owner：归档后全页只读但历史仍可读 ==============================
  check('owner 归档前保持已登录', true)
  const archiveCheck = must(await req('GET', `/projects/${pid}/archive-check`), '归档预检')
  const blockers = Array.isArray(archiveCheck.blockers) ? archiveCheck.blockers : []
  const archiveRes = await req('PATCH', `/projects/${pid}`, {
    status: 'archived',
    closeout: {
      note: 'FR-13 部门界面归档只读验收完成后关闭未完成项',
      resolutions: blockers.map((b) => ({ kind: b.kind, id: b.id, disposition: 'waived', note: '部门承接 UI 验收完成，确认不再推进' })),
    },
  })
  check('API 归档（含结项处置）成功', archiveRes.status === 200 && archiveRes.json?.status === 'archived', `status=${archiveRes.status} ${archiveRes.text.slice(0, 300)}`)
  await openTarget()
  check('归档后部门承接页显示全局归档只读横幅', await waitFor(`!!document.querySelector('.dep-page .archive-banner')`))
  has('归档横幅标题为只读查阅', await text('.dep-page .archive-banner'), '项目已归档 · 只读查阅')
  eq('归档后角色仍为项目负责人', await text('.dep-role'), '项目负责人')
  has('归档后页面提示部门/承接/指派只读', await text('.dep-callout p'), '项目已归档，部门、承接与指派信息只读')
  eq('归档后所有写操作入口消失', await count('.dep-page [data-action]'), 0)
  check('归档后仍展示 1 个部门、1 条承接、3 条历史指派与真实统计', (await count('.dep-card')) === 1 && (await count('.dep-undertake')) === 1 && (await count('.dep-assign-row')) === 3 && (await count('.dep-assign-row[data-assignment-status="revoked"]')) === 1 && JSON.stringify(await stats()) === JSON.stringify(['1', '3', '1', '2']))
  check('归档后页面仍展示承接经理/成员与指派成员姓名', (await text('.dep-card')).includes(cName) && (await text('.dep-undertake')).includes(aName) && (await text('.dep-undertake')).includes(bName))
  fields.shots.push(await shot('archived-readonly'))

  // 窄屏只读态：820px 统计两列、无横向溢出
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 1000, deviceScaleFactor: 1, mobile: false })
  await delay(280)
  const narrow = await js(`(() => { const s=document.querySelector('.dep-stats'); const cs=getComputedStyle(s); return { cols: cs.gridTemplateColumns.split(' ').length, docW: document.documentElement.scrollWidth, win: window.innerWidth, pageW: document.querySelector('.dep-page').scrollWidth, pageClientW: document.querySelector('.dep-page').clientWidth } })()`)
  check('820px 窄屏统计网格折为两列且无横向溢出', narrow.cols === 2 && narrow.docW <= narrow.win + 1 && narrow.pageW <= narrow.pageClientW + 1, narrow)
  fields.shots.push(await shot('archived-820'))
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
  await delay(200)

  check('浏览器无未捕获脚本异常或 console.error', errors.length === 0, errors.slice(0, 5))
  fields.errors = errors
  fields.checks = checks
  fields.fails = fails
} catch (e) {
  fails += 1
  fields.error = String(e?.stack || e)
  console.log('  FATAL ' + fields.error)
  try { if (cdp) await shot('fatal') } catch { /* ignore */ }
} finally {
  try { if (chrome) stopChild(chrome) } catch { /* ignore */ }
  try { writeFileSync(path.join(ROOT, '.runtime', `ui-departments-${STAMP}.json`), JSON.stringify(fields, null, 2), 'utf8') } catch { /* ignore */ }
  console.log(fails === 0 ? `UI_DEPARTMENTS_ALL_PASS checks=${checks} STAMP=${STAMP}` : `UI_DEPARTMENTS_FAILS=${fails} checks=${checks} STAMP=${STAMP}`)
  process.exit(fails === 0 ? 0 : 1)
}
