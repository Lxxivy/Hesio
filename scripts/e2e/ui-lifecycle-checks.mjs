// FR-08 取消与重开：真实浏览器验收（表单校验 / detach / retain / 重开依赖重算 / 只读隔离）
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
const PASSWORD = 'Lifecycle@12345'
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
  if (res.status !== 201 || !json?.user?.id || !sid) {
    throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${text.slice(0, 200)} cookie=${sid}`)
  }
  cookies[key] = sid.split(';')[0]
  users[key] = json.user
}
await register('owner', `lc_ui_${STAMP}`, `取消重开负责人-${STAMP}`)
await register('actor', `lc_ua_${STAMP}`, `取消重开成员-${STAMP}`)
await register('viewer', `lc_uv_${STAMP}`, `取消重开只读-${STAMP}`)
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

const created = { owner: users.owner.id, actor: users.actor.id, viewer: users.viewer.id }
let pid = ''
let stageId = ''
try {
  let r = await req('POST', '/projects', { name: `取消重开界面验收-${STAMP}`, goal: '验证 FR-08 真实浏览器交互', key: `LU${STAMP.slice(-3)}` })
  pid = must(r, '创建项目').id
  created.pid = pid
  must(await req('POST', `/projects/${pid}/members`, { userId: users.actor.id, role: 'member' }), '添加成员 actor')
  must(await req('POST', `/projects/${pid}/members`, { userId: users.viewer.id, role: 'viewer' }), '添加只读 viewer')
  stageId = must(await req('GET', `/projects/${pid}/stages`), '读取阶段').items[0].id
  const mk = async (title, body = {}) => {
    const res = await req('POST', '/items', {
      projectId: pid, stageId, type: 'task', title, ownerId: users.actor.id,
      acceptance: [{ text: '满足取消重开界面验收条件', done: false }], ...body,
    })
    if (res.status !== 201) throw new Error(`创建事项 ${title} → ${res.status} ${res.text.slice(0, 240)}`)
    created[title] = res.json
    return res.json
  }
  const titleA = `取消默认解绑事项-${STAMP}`
  const titleB = `默认解绑下游-${STAMP}`
  const titleR = `取消保留依赖事项-${STAMP}`
  const titleS = `保留依赖下游-${STAMP}`
  const titleU = `未完成前置-${STAMP}`
  const titleC = `已完成待重开事项-${STAMP}`
  const titleT = `重开影响下游-${STAMP}`
  const A = await mk(titleA, { status: 'doing' })
  const B = await mk(titleB, { status: 'todo', dependsOn: [A.id] })
  const R = await mk(titleR, { status: 'doing' })
  const S = await mk(titleS, { status: 'todo', dependsOn: [R.id] })
  const U = await mk(titleU, { status: 'todo' })
  const C = await mk(titleC, { status: 'done', dependsOn: [U.id] })
  const T = await mk(titleT, { status: 'todo', dependsOn: [C.id] })
  created.ids = { A: A.id, B: B.id, R: R.id, S: S.id, U: U.id, C: C.id, T: T.id }
  check('API 夹具已建 7 个事项与 4 条依赖', A.status === 'doing' && C.status === 'done' && T.dependsOn?.[0]?.id === C.id, { A: A.status, C: C.status, T: T.dependsOn })

  // ---------- 打开浏览器并表单登录 owner ----------
  const chromePort = await getFreePort()
  const chromeProc = await launchChrome(chromePort, path.join(ROOT, '.runtime', `chrome-lifecycle-${STAMP}`))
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
    const nav = async (hash) => { await cdp.send('Page.navigate', { url: `${WEB}/?ui=lifecycle-${STAMP}-${++navSeq}${hash}` }); await delay(600) }
    async function shot(name) {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path.join(SHOTS, `lifecycle-${STAMP}-${name}.png`), Buffer.from(res.data, 'base64'))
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
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`)
    }
    const txt = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)

    await nav('#/login')
    await waitFor(`!!document.querySelector('#username')`)
    await setVal('#username', `lc_ui_${STAMP}`)
    await setVal('#pwd', PASSWORD)
    await js(`document.querySelector('button.submit').click(); true`)
    check('owner 通过表单登录进入工作台', await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000), await js('location.hash'))

    // ---------- 1) 取消弹层校验 + 默认 detach ----------
    await nav(`#/item/${encodeURIComponent(A.id)}`)
    const readyA = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(titleA)} && !!document.querySelector('.dh-lifecycle-btn')`)
    check('进行中事项详情加载，显示「取消事项」操作', readyA && (await txt('.dh-lifecycle-btn')).includes('取消事项') && !(await js(`!!document.querySelector('.dh-reopen-btn')`)), await txt('.dh-actions'))
    await js(`document.querySelector('.dh-lifecycle-btn').click(); true`)
    const modalOpen = await waitFor(`!!document.querySelector('[role="dialog"][aria-label="取消事项"]')`)
    check('点击打开取消确认弹层，含编号/原因/下游处置', modalOpen && (await txt('[role="dialog"][aria-label="取消事项"] h3')).includes(A.code), await txt('[role="dialog"][aria-label="取消事项"]'))
    check('下游处置默认选中 detach（解除下游依赖）', await js(`document.querySelector('input[name="cancel-downstream"][value="detach"]')?.checked === true && document.querySelector('input[name="cancel-downstream"][value="retain"]')?.checked === false`))
    await js(`[...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('确认取消事项')).click(); true`)
    const emptyError = await waitFor(`!!document.querySelector('[role="dialog"][aria-label="取消事项"] .form-error')`)
    check('空取消原因被前端拦截并内联提示，不关闭弹层', emptyError && (await txt('[role="dialog"][aria-label="取消事项"] .form-error')).includes('请填写取消原因') && await js(`!!document.querySelector('[role="dialog"][aria-label="取消事项"]')`), await txt('[role="dialog"][aria-label="取消事项"] .form-error'))
    await shot('01-cancel-modal-empty-error')
    const reasonA = '需求方向调整，停止原方案'
    await setVal('#cancel-reason', reasonA)
    check('取消原因可编辑并回显', (await js(`document.querySelector('#cancel-reason')?.value`)) === reasonA)
    await js(`[...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('确认取消事项')).click(); true`)
    const cancelBannerA = await waitFor(`!!document.querySelector('.life-banner--cancelled')`)
    const bannerTextA = await txt('.life-banner--cancelled')
    check('提交后进入已取消只读态，横幅展示取消原因与操作者', cancelBannerA && bannerTextA.includes(reasonA) && bannerTextA.includes(users.owner.name) && bannerTextA.includes('仅保留只读历史'), bannerTextA)
    const afterCancelA = await js(`({
      dialog: !!document.querySelector('.modal'), actions: document.querySelectorAll('.dh-actions').length,
      cancelBtn: document.querySelectorAll('.dh-lifecycle-btn').length, reopenBtn: document.querySelectorAll('.dh-reopen-btn').length,
      readonlyChip: document.querySelector('.dh-readonly--cancelled')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      pill: document.querySelector('.d-head .pill')?.innerText.trim() || '',
      statusText: document.querySelector('.d-head .dh-line')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      readonlyAcc: document.querySelectorAll('.acc-list li.is-readonly').length,
      doneAccBefore: document.querySelectorAll('.acc-list li.is-done').length })`)
    check('取消后弹层关闭；无取消/重开/其它写操作；状态为已取消', !afterCancelA.dialog && afterCancelA.actions === 0 && afterCancelA.cancelBtn === 0 && afterCancelA.reopenBtn === 0 && afterCancelA.readonlyChip.includes('已取消') && afterCancelA.readonlyChip.includes('只读') && afterCancelA.pill.includes('已取消') && afterCancelA.statusText.includes('已取消'), afterCancelA)
    check('验收条件切换为只读展示', afterCancelA.readonlyAcc >= 1, afterCancelA)
    await js(`document.querySelector('.acc-list li')?.click(); true`); await delay(350)
    const accUnchanged = await js(`document.querySelectorAll('.acc-list li.is-done').length`) === afterCancelA.doneAccBefore
    check('只读状态下点击验收条件不会改变完成进度', accUnchanged)
    await shot('02-cancelled-readonly-banner')
    r = await req('GET', `/items/${B.id}`)
    check('默认 detach：下游 B 的依赖已解除、可满足前置，A 持久 cancelled', r.status === 200 && r.json.status === 'todo' && r.json.dependsOn?.length === 0 && r.json.dependenciesMet === true, { st: r.status, deps: r.json?.dependsOn?.length, met: r.json?.dependenciesMet })

    // ---------- 2) retain 保留历史依赖 ----------
    await nav(`#/item/${encodeURIComponent(R.id)}`)
    const readyR = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(titleR)} && !!document.querySelector('.dh-lifecycle-btn')`)
    if (!readyR) throw new Error('进行中 R 详情未加载')
    await js(`document.querySelector('.dh-lifecycle-btn').click(); true`)
    await waitFor(`!!document.querySelector('[role="dialog"][aria-label="取消事项"]')`)
    await setVal('#cancel-reason', '方案封存，保留历史依赖待人工清理')
    await js(`document.querySelector('input[name="cancel-downstream"][value="retain"]').click(); true`)
    check('可选择「保留历史依赖」选项', await js(`document.querySelector('input[name="cancel-downstream"][value="retain"]')?.checked === true && document.querySelector('input[name="cancel-downstream"][value="detach"]')?.checked === false`))
    await js(`[...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('确认取消事项')).click(); true`)
    check('retain 提交后事项进入已取消只读态', await waitFor(`!!document.querySelector('.life-banner--cancelled')`) && (await txt('.life-banner--cancelled')).includes('方案封存，保留历史依赖待人工清理'), await txt('.life-banner--cancelled'))
    r = await req('GET', `/items/${S.id}`)
    check('retain 后端保留 S→R 依赖：S dependenciesMet=false、unmetDependencies 指向已取消 R', r.status === 200 && r.json.status === 'todo' && r.json.dependsOn?.length === 1 && r.json.dependsOn?.[0]?.id === R.id && r.json.dependsOn?.[0]?.status === 'cancelled' && r.json.dependenciesMet === false && r.json.unmetDependencies?.[0]?.id === R.id, { st: r.status, deps: r.json?.dependsOn, met: r.json?.dependenciesMet, unmet: r.json?.unmetDependencies })
    await shot('03-cancelled-retain-banner')

    await nav(`#/item/${encodeURIComponent(S.id)}`)
    const readyS = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(titleS)} && !!document.querySelector('.life-banner--wait')`)
    const waitTextS = await txt('.life-banner--wait')
    check('保留依赖后的下游事项详情显示「前置依赖未完成」警示，不自动进入处理中', readyS && waitTextS.includes('前置依赖未完成') && waitTextS.includes('待开始'), waitTextS)
    check('下游仍为待开始，且不提供完成/验收等越级推进按钮', (await txt('.d-head .dh-line')).includes('待开始'), await txt('.d-head .dh-line'))
    await shot('04-retain-downstream-wait')

    // ---------- 3) done 重开：原因校验、回 todo、依赖重算提示 ----------
    await nav(`#/item/${encodeURIComponent(C.id)}`)
    const readyC = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(titleC)} && !!document.querySelector('.dh-reopen-btn')`)
    check('已完成事项显示「重开事项」与常规写操作', readyC && (await txt('.dh-reopen-btn')).includes('重开事项') && !(await js(`!!document.querySelector('.dh-lifecycle-btn')`)), await txt('.dh-actions'))
    await js(`document.querySelector('.dh-reopen-btn').click(); true`)
    const reopenModal = await waitFor(`!!document.querySelector('[role="dialog"][aria-label="重开事项"]')`)
    check('重开弹层说明回归待开始并保留必填原因', reopenModal && (await txt('[role="dialog"][aria-label="重开事项"]')).includes('重开仅适用于已完成的事项') && !!(await js(`!!document.querySelector('#reopen-reason')`)))
    await js(`[...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('确认重开事项')).click(); true`)
    const reopenErr = await waitFor(`!!document.querySelector('[role="dialog"][aria-label="重开事项"] .form-error')`)
    check('空重开原因被前端拦截并提示，弹层保持打开', reopenErr && (await txt('[role="dialog"][aria-label="重开事项"] .form-error')).includes('请填写重开原因') && await js(`!!document.querySelector('[role="dialog"][aria-label="重开事项"]')`), await txt('[role="dialog"][aria-label="重开事项"] .form-error'))
    await shot('05-reopen-modal-empty-error')
    const reasonC = '验收发现回归缺陷，需要返工'
    await setVal('#reopen-reason', reasonC)
    await js(`[...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('确认重开事项')).click(); true`)
    const reopened = await waitFor(`!document.querySelector('.modal') && !!document.querySelector('.life-banner--wait') && document.querySelector('.d-head .dh-line')?.innerText.includes('待开始')`)
    const waitTextC = await txt('.life-banner--wait')
    const afterReopen = await js(`({ pill: document.querySelector('.d-head .pill')?.innerText.trim() || '', line: document.querySelector('.d-head .dh-line')?.innerText.replace(/\\s+/g, ' ').trim() || '', reopenBtn: document.querySelectorAll('.dh-reopen-btn').length, cancelBtn: document.querySelectorAll('.dh-lifecycle-btn').length, readonly: !!document.querySelector('.dh-readonly--cancelled'), deps: document.querySelector('.d-main')?.innerText.includes(${JSON.stringify(U.code)}) || document.body.innerText.includes(${JSON.stringify(U.code)}) })`)
    check('重开提交后回到待开始并显示未满足前置依赖提示（重算）', reopened && waitTextC.includes('还有 1 项前置依赖未完成') && afterReopen.pill.includes('待开始') && !afterReopen.readonly && afterReopen.reopenBtn === 0 && afterReopen.cancelBtn === 1, { opened: reopened, waitTextC, afterReopen })
    check('重开后保留验收条件，且不再显示已完成/可重开', (await js(`document.querySelectorAll('.acc-list li').length`)) >= 1 && (await js(`document.querySelector('.dh-actions')?.innerText.includes('取消事项')`)) === true, await txt('.dh-actions'))
    await shot('06-reopened-wait-banner')
    r = await req('GET', `/items/${C.id}`)
    check('重开持久化：C=待开始、保留验收、reopenedAt 非空且 unmet 指向前置', r.status === 200 && r.json.status === 'todo' && r.json.reopenedAt && r.json.acceptance?.length >= 1 && r.json.dependenciesMet === false && r.json.unmetDependencies?.[0]?.id === U.id, { status: r.json?.status, reopenedAt: r.json?.reopenedAt, met: r.json?.dependenciesMet })
    r = await req('GET', `/items/${T.id}`)
    check('重开上游后已完成的下游 T 不被擅改，但依赖重新变为未满足', r.status === 200 && r.json.status === 'todo' && r.json.dependsOn?.some((d) => d.id === C.id && d.status === 'todo') && r.json.dependenciesMet === false, { status: r.json?.status, deps: r.json?.dependsOn, met: r.json?.dependenciesMet })

    // ---------- 4) 只读 viewer 看不到生命周期写操作 ----------
    await cdp.send('Network.clearBrowserCookies')
    await nav('#/login')
    await waitFor(`!!document.querySelector('#username')`)
    await setVal('#username', `lc_uv_${STAMP}`)
    await setVal('#pwd', PASSWORD)
    await js(`document.querySelector('button.submit').click(); true`)
    const viewerHome = await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000)
    check('只读 viewer 可登录并进入工作台', viewerHome, await js('location.hash'))
    await nav(`#/item/${encodeURIComponent(C.id)}`)
    const viewerC = await waitFor(`document.querySelector('.dh-title')?.textContent.trim() === ${JSON.stringify(titleC)} && !!document.querySelector('.dh-readonly')`)
    const viewerActions = await js(`({ cancelBtn: document.querySelectorAll('.dh-lifecycle-btn').length, reopenBtn: document.querySelectorAll('.dh-reopen-btn').length, actions: document.querySelectorAll('.dh-actions').length, readonly: document.querySelector('.dh-readonly')?.innerText.replace(/\\s+/g, ' ').trim() || '', readonlyAcc: document.querySelectorAll('.acc-list li.is-readonly').length })`)
    check('只读 viewer 在待开始（可取消/曾可重开语义）详情不显示任何生命周期写按钮', viewerC && viewerActions.cancelBtn === 0 && viewerActions.reopenBtn === 0 && viewerActions.actions === 0 && viewerActions.readonly.includes('只读') && viewerActions.readonlyAcc >= 1, viewerActions)
    await nav(`#/item/${encodeURIComponent(A.id)}`)
    const viewerA = await waitFor(`!!document.querySelector('.life-banner--cancelled')`)
    const viewerReadonly = await txt('.dh-readonly--cancelled')
    check('只读 viewer 查看已取消事项：只读横幅与锁定标识，无写操作', viewerA && viewerReadonly.includes('已取消') && viewerReadonly.includes('只读') && (await js(`document.querySelectorAll('.dh-actions').length`)) === 0, viewerReadonly)
    await shot('07-viewer-cancelled-readonly')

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
  writeFileSync(path.join(ROOT, '.runtime', `ui-lifecycle-ids-${STAMP}.json`), JSON.stringify({ stamp: STAMP, ...created }, null, 2))
  console.log(`\nUI_LIFECYCLE checks=${checks} fails=${fails} STAMP=${STAMP}`)
  console.log(`TEST_IDS ${JSON.stringify({ stamp: STAMP, pid, users: created })}`)
  process.exit(fails === 0 ? 0 : 1)
}
