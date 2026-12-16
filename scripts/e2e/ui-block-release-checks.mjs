// 第 8 轮真实浏览器回归：阻塞解除条件/依据闭环（登记、校验、展示、解除、旧阻塞兼容与只读角色）。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'BlockUi@12345'
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

export async function runBlockReleaseUiChecks() {
  const webBase = String(S.webBase ?? ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-BLOCK-RELEASE', 'FR-08 阻塞解除条件与依据真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-BLOCK-RELEASE', 'FR-08 阻塞解除条件与依据真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'block-release-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const owner = makeSession('ui-br-owner')
  const viewer = makeSession('ui-br-viewer')
  const fx = { pid: '', key: '', stageId: '', a: null, b: null, conditionA: '', evidenceA: '' }
  let chrome = null
  let cdp = null
  let navSeq = 0
  const errors = []

  await runCheck(G, 'UI-BLOCK-RELEASE', '阻塞登记必须填写解除条件；解除必须先填写依据并留痕；旧阻塞兼容；viewer 只读；无控制台异常', async (c) => {
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `brui_${key}_${STAMP}`, name: label, password: PASSWORD, email: `brui_${key}_${STAMP}@e2e.local`,
      })
      if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json.user
    }
    const ownerUser = await register(owner, 'o', `解除条件界面负责人-${STAMP}`)
    const viewerUser = await register(viewer, 'v', `解除条件界面访客-${STAMP}`)
    fx.key = `UB${STAMP}`
    const projectRes = await api(owner, 'POST', '/projects', {
      name: `阻塞解除条件界面-${STAMP}`, goal: '验证解除条件与依据的真实浏览器流程', key: fx.key,
    })
    if (projectRes.status !== 201) throw new Error(`创建项目失败 HTTP ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
    fx.pid = projectRes.json.id
    const memberRes = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: viewerUser.id, role: 'viewer' })
    if (memberRes.status !== 201) throw new Error(`添加 viewer 失败 HTTP ${memberRes.status} ${memberRes.text.slice(0, 200)}`)
    const stageRes = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stageId = stageRes.json?.items?.[0]?.id
    if (!fx.stageId) throw new Error('项目没有默认阶段')

    const createItem = async (title) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId: fx.stageId, type: 'task', title, ownerId: ownerUser.id,
        acceptance: [{ text: '阻塞解除条件经核实并留下依据', done: false }],
      })
      if (res.status !== 201) throw new Error(`创建事项失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json
    }
    fx.a = await createItem(`解除条件界面主事项 ${STAMP}`)
    fx.b = await createItem(`旧式阻塞兼容事项 ${STAMP}`)
    fx.conditionA = '外部接口联调报告通过，由测试负责人确认'
    fx.evidenceA = '联调报告 #42 已通过，测试负责人已确认'
    const legacyBlock = await api(owner, 'POST', `/items/${fx.b.id}/block`, { reason: '等待法务确认合同条款', waitingOn: '法务同事' })
    if (legacyBlock.status !== 200 || legacyBlock.json?.releaseCondition !== null) {
      throw new Error(`旧式阻塞夹具失败 HTTP ${legacyBlock.status} ${legacyBlock.text.slice(0, 200)}`)
    }

    // ---------- 启动真实无头 Chrome ----------
    const debugPort = await getFreePort()
    chrome = await launchChrome(debugPort, path.join(scratch, `chrome-${STAMP}`))
    cdp = await Cdp.connect(debugPort)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })
    cdp.on((message) => {
      if (message.method === 'Runtime.exceptionThrown') {
        const d = message.params?.exceptionDetails
        errors.push(String(d?.exception?.description ?? d?.text ?? 'exception'))
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        errors.push((message.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
      }
    })

    const js = (expr) => evalJs(cdp, expr)
    const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
    const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
    async function waitFor(expr, timeoutMs = 15000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        try { if (await js(expr)) return true } catch { /* retry */ }
        await delay(110)
      }
      return false
    }
    async function shot(name) {
      await delay(180)
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const file = path.join(shotsDir, `block-release-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    async function setInput(selector, value) {
      return js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        const proto=el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    }
    const clickButton = (scope, label) => js(`(() => {
      const root=document.querySelector(${JSON.stringify(scope)}); if (!root) return false;
      const b=[...root.querySelectorAll('button')].find(el => el.innerText.replace(/\\s+/g,' ').trim() === ${JSON.stringify(label)} && !el.disabled);
      if (!b) return false; b.click(); return true;
    })()`)
    const setSessionCookie = async (session) => {
      const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
      if (!value) throw new Error('会话未携带 hesio_session')
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
    }
    const openItem = async (item, label) => {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=block-release-${STAMP}-${++navSeq}#/item/${encodeURIComponent(item.id)}` })
      const ready = await waitFor(`!!document.querySelector('.page.detail') && document.body.innerText.includes(${JSON.stringify(item.title)})`, 18000)
      if (!ready) throw new Error(`${label} 事项详情未渲染：hash=${await js('location.hash')} body=${(await text('.page')).slice(0, 300)}`)
    }
    const toastContains = (fragment) => waitFor(`[...document.querySelectorAll('.toast-message')].some(t => t.textContent.includes(${JSON.stringify(fragment)}))`)

    // ---------- owner：登记阻塞，解除条件必填 ----------
    await setSessionCookie(owner)
    await openItem(fx.a, 'owner')
    c.ok(await exists('.page.detail .block-card') === false, '初始未阻塞：详情不显示阻塞卡片')
    c.ok(await clickButton('.page.detail', '登记阻塞'), 'owner 点击顶部「登记阻塞」打开弹层')
    c.ok(await waitFor(`!!document.querySelector('.modal .block-release-condition')`), '登记阻塞弹层出现解除条件输入框')
    c.ok((await text('.modal')).includes('解除条件（必填）'), '登记弹层明确标注「解除条件（必填）」')
    c.eq(await js(`document.querySelector('.modal .block-release-condition')?.getAttribute('maxlength')`), '1000', '解除条件 textarea maxlength=1000')

    c.ok(await clickButton('.modal', '登记阻塞'), '空表单点击保存进行前端校验')
    c.ok(await waitFor(`(document.querySelector('.modal .form-error')?.innerText || '').includes('请填写阻塞原因')`), '缺阻塞原因时提示「请填写阻塞原因」')
    await setInput('.modal textarea[placeholder*="等待第三方"]', '等待外部接口联调结果')
    await setInput('.modal input[placeholder*="李思远"]', '外部接口团队')
    c.ok(await clickButton('.modal', '登记阻塞'), '填写原因与等待对象但未填解除条件时点击保存')
    c.ok(await waitFor(`(document.querySelector('.modal .form-error')?.innerText || '').includes('请填写解除条件')`), '缺解除条件时提示「请填写解除条件」')
    c.ok(await exists('.modal .block-release-condition'), '校验失败后登记弹层保持打开')
    c.ok(await exists('.block-card') === false, '校验失败时未登记阻塞')
    const validationShot = await shot('validation')

    await setInput('.modal .block-release-condition', fx.conditionA)
    c.ok(await clickButton('.modal', '登记阻塞'), '填写完整阻塞表单后点击保存')
    c.ok(await waitFor(`!document.querySelector('.modal') && !!document.querySelector('.block-card')`), '登记成功后弹层关闭并显示阻塞卡片')
    c.ok(await toastContains('已登记阻塞'), '登记成功后出现「已登记阻塞」提示')
    c.ok((await text('.block-card p')).includes('等待外部接口联调结果'), '阻塞卡片展示阻塞原因')
    c.ok(norm(await text('.block-card .bc-waiting')).includes('等待 外部接口团队'), '阻塞卡片展示等待对象')
    c.ok((await text('.block-card .bc-release')).includes(`解除条件 ${fx.conditionA}`), '阻塞卡片展示解除条件')
    c.eq(norm(await text('.bc-release span')), '解除条件', '解除条件带独立标签，便于与原因/等待对象区分')
    const blockedShot = await shot('owner-blocked')
    const afterBlock = await api(owner, 'GET', `/items/${fx.a.id}`)
    c.eq(afterBlock.json?.blocked, true, '页面登记后 API 读取 blocked=true')
    c.eq(afterBlock.json?.releaseCondition, fx.conditionA, '页面登记的解除条件已持久化')

    // ---------- owner：解除阻塞，依据必填 ----------
    c.ok(await clickButton('.block-card', '解除阻塞'), 'owner 在阻塞卡片点击「解除阻塞」')
    c.ok(await waitFor(`!!document.querySelector('.modal[aria-label="解除阻塞"]')`), '打开专用的「解除阻塞」弹层')
    c.ok(await exists('.modal .block-release-condition') === false, '解除弹层不是旧登记表单')
    c.ok((await text('.modal')).includes('解除依据（必填）'), '解除弹层明确标注「解除依据（必填）」')
    c.ok((await text('.modal .unblock-hint')).includes('审计记录'), '解除弹层说明依据将永久保留在审计记录')
    c.eq(await js(`document.querySelector('.modal .unblock-evidence')?.getAttribute('maxlength')`), '1000', '解除依据 textarea maxlength=1000')
    c.eq(await js(`document.querySelector('.modal .unblock-evidence')?.value`), '', '每次打开解除弹层依据输入为空')

    c.ok(await clickButton('.modal', '确认解除'), '未填写解除依据直接点击确认解除')
    c.ok(await waitFor(`(document.querySelector('.modal .form-error')?.innerText || '').includes('请填写解除依据')`), '缺依据时提示「请填写解除依据」')
    c.ok(await exists('.modal[aria-label="解除阻塞"]'), '校验失败后解除弹层保持打开')
    c.ok(await exists('.block-card'), '校验失败后仍保持阻塞卡片')
    c.eq((await api(owner, 'GET', `/items/${fx.a.id}`)).json?.blocked, true, '前端校验失败没有发出解除请求')

    await setInput('.modal .unblock-evidence', `  ${fx.evidenceA}  `)
    c.ok(await clickButton('.modal', '确认解除'), '填写解除依据后点击「确认解除」')
    c.ok(await waitFor(`!document.querySelector('.modal[aria-label="解除阻塞"]') && !document.querySelector('.block-card')`), '解除成功后弹层与阻塞卡片消失')
    c.ok(await toastContains('阻塞已解除'), '解除成功后出现「阻塞已解除」提示')
    const afterUnblock = await api(owner, 'GET', `/items/${fx.a.id}`)
    c.eq(afterUnblock.json?.blocked, false, '页面解除后 API 读取 blocked=false')
    c.eq(afterUnblock.json?.blockReason, null, '页面解除后 blockReason=null')
    c.eq(afterUnblock.json?.waitingOn, null, '页面解除后 waitingOn=null')
    c.eq(afterUnblock.json?.releaseCondition, null, '页面解除后 releaseCondition=null')
    c.ok((await text('.page.detail')).includes('登记阻塞'), '解除后顶部按钮恢复「登记阻塞」')
    const releasedShot = await shot('owner-released')

    // ---------- 旧式阻塞兼容：缺条件有明确提示，解除同样必须填写依据 ----------
    await openItem(fx.b, 'owner legacy')
    c.ok(await waitFor(`!!document.querySelector('.block-card .bc-release--missing')`), '旧式阻塞（无解除条件）卡片渲染兼容提示')
    c.ok((await text('.bc-release--missing')).includes('登记时未填写解除条件'), '旧式阻塞卡片明确说明登记时未填写解除条件')
    c.ok((await text('.block-card')).includes('等待法务确认合同条款'), '旧式阻塞仍展示原阻塞原因')
    c.ok(norm(await text('.block-card .bc-waiting')).includes('等待 法务同事'), '旧式阻塞仍展示等待对象')
    await shot('owner-legacy')

    // ---------- viewer：可读解除条件，不可见任何写入口 ----------
    await setSessionCookie(viewer)
    await openItem(fx.b, 'viewer legacy')
    c.ok(await waitFor(`!!document.querySelector('.block-card')`), 'viewer 可看到阻塞卡片')
    c.ok(await exists('.bc-release--missing'), 'viewer 可读解除条件字段（旧式为缺失提示）')
    c.ok(await exists('.block-card button') === false, 'viewer 的阻塞卡片没有解除按钮')
    c.ok(!(await js(`[...document.querySelectorAll('button')].some(b => ['解除阻塞','登记阻塞','提交成果','申请变更'].includes(b.innerText.trim()))`)), 'viewer 页面没有阻塞登记/解除等写入按钮')
    await shot('viewer-legacy-readonly')

    // ---------- owner：旧式阻塞也可通过新弹层填写依据解除 ----------
    await setSessionCookie(owner)
    await openItem(fx.b, 'owner legacy unlock')
    c.ok(await waitFor(`!!document.querySelector('.block-card button')`), 'owner 的旧式阻塞卡片有解除入口')
    c.ok(await clickButton('.block-card', '解除阻塞'), 'owner 点击旧式阻塞的解除按钮')
    c.ok(await waitFor(`!!document.querySelector('.modal[aria-label="解除阻塞"] .unblock-evidence')`), '旧式阻塞同样打开带依据的解除弹层')
    c.ok((await text('.modal')).includes('解除依据（必填）'), '旧式阻塞解除时也要求填写依据')
    await setInput('.modal .unblock-evidence', '法务已确认合同条款，邮件编号 LAW-2026-08')
    c.ok(await clickButton('.modal', '确认解除'), '旧式阻塞填写依据后点击确认解除')
    c.ok(await waitFor(`!document.querySelector('.modal[aria-label="解除阻塞"]') && !document.querySelector('.block-card')`), '旧式阻塞解除成功后卡片消失')
    c.ok(await toastContains('阻塞已解除'), '旧式阻塞解除后出现成功提示')
    const bAfter = await api(owner, 'GET', `/items/${fx.b.id}`)
    c.eq(bAfter.json?.blocked, false, '旧式阻塞经页面解除后 blocked=false')
    c.eq(bAfter.json?.releaseCondition, null, '旧式阻塞解除后 releaseCondition=null')

    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome 1440×1080：owner 登记阻塞时解除条件必填并展示；解除弹层要求依据非空，成功后清空四字段并 toast；旧式无解除条件阻塞显示兼容提示且同样凭依据解除；viewer 只可见未完成状态与条件、无写按钮。截图 ${validationShot}、${blockedShot}、${releasedShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
