// 账户安全真实浏览器回归：登录设备列表 / 撤销其他设备 / 修改密码校验与所有其他会话撤销。
// 由 verify-e2e 的本地真实栈调用；使用 Dashboard 的「设置 → 登录与安全」真实界面。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'Account@12345'
const NEW_PASSWORD = 'Changed@67890'
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'

export async function runAccountUiChecks() {
  // verify-e2e 把前端站点放在 ctx.state.webBase；独立开发运行时可直接设置 ctx.webBase。
  const webBase = String(ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-ACCOUNT', '账户安全真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-ACCOUNT', '账户安全真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'account-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const registerSession = makeSession('ui-acct-register')
  const firefox = makeSession('ui-acct-firefox')
  const safari = makeSession('ui-acct-safari')
  const username = `secui_${STAMP}`
  let chrome = null
  let cdp = null
  let navSeq = 0
  let errors = []

  await runCheck(G, 'UI-ACCOUNT', '账户安全界面全流程：设备列表 / 撤销其他设备 / 改密校验与所有其他会话撤销', async (c) => {
    // ---------- API 夹具：新账号 + 另外两个带不同 UA 的独立会话 ----------
    const registered = await api(registerSession, 'POST', '/auth/register', {
      username,
      name: `账户安全验收员-${STAMP}`,
      password: PASSWORD,
      email: `${username}@e2e.local`,
    })
    if (registered.status !== 201) throw new Error(`注册验收账号失败 HTTP ${registered.status} ${registered.text.slice(0, 200)}`)
    const logoutFixture = await api(registerSession, 'POST', '/auth/logout')
    if (![200, 204].includes(logoutFixture.status)) throw new Error(`清理注册会话失败 HTTP ${logoutFixture.status}`)

    async function loginAsAgent(session, userAgent) {
      const response = await fetch(`${apiBase}/auth/login`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': userAgent },
        body: JSON.stringify({ username, password: PASSWORD }),
      })
      const rawBody = await response.text()
      if (response.status !== 200) throw new Error(`独立会话登录失败 HTTP ${response.status} ${rawBody.slice(0, 200)}`)
      const cookies = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean)
      const cookie = cookies.find((item) => item.startsWith('hesio_session='))
      if (!cookie) throw new Error('独立会话登录响应没有 hesio_session')
      session.cookie = cookie.split(';')[0]
      const listed = await api(session, 'GET', '/auth/sessions')
      const current = listed.json?.items?.find((item) => item.current)
      if (listed.status !== 200 || !current?.id) throw new Error(`读取独立会话设备 id 失败：HTTP ${listed.status} ${listed.text.slice(0, 160)}`)
      session.sessionId = current.id
      return current.id
    }

    const firefoxId = await loginAsAgent(firefox, FIREFOX_UA)
    const safariId = await loginAsAgent(safari, SAFARI_UA)
    if (firefoxId === safariId) throw new Error('两个独立登录会话返回了相同 id')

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
    const click = (selector) => js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true })()`)
    async function waitFor(expr, timeoutMs = 12000) {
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
      const file = path.join(shotsDir, `account-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    async function setInput(selector, value) {
      return js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    }
    async function nav(hash) {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=account-${STAMP}-${++navSeq}${hash}` })
      await delay(420)
    }
    async function loginByForm() {
      await cdp.send('Network.clearBrowserCookies')
      await nav('#/login')
      if (!(await waitFor(`!!document.querySelector('#username') && !!document.querySelector('#pwd')`))) {
        throw new Error(`登录页未渲染：${await text('.page')}`)
      }
      await setInput('#username', username)
      await setInput('#pwd', PASSWORD)
      await js(`document.querySelector('button.submit')?.click(); true`)
      if (!(await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000))) {
        throw new Error(`浏览器表单登录失败：hash=${await js('location.hash')} error=${await text('.form-error')}`)
      }
    }
    async function securitySnapshot() {
      return js(`(() => {
        const root=document.querySelector('#settings-security');
        const card=(li)=>({
          id: li.dataset.sessionId || '',
          current: li.classList.contains('is-current'),
          title: li.querySelector('.sec-device-title b')?.innerText?.trim() || '',
          badge: li.querySelector('.sec-badge')?.innerText?.trim() || '',
          meta: (li.querySelector('.sec-device-meta')?.innerText || '').replace(/\\s+/g, ' ').trim(),
          hasRevoke: !!li.querySelector('[data-action="revoke-session"]'),
          revokeText: li.querySelector('[data-action="revoke-session"]')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
        });
        const items=[...document.querySelectorAll('#settings-security .sec-device')].map(card);
        const panelText=(root?.innerText || '').replace(/\\s+/g, ' ').trim();
        return {
          count: items.length,
          currentCount: items.filter((i) => i.current).length,
          items,
          panelText,
          heading: document.querySelector('#security-panel-title')?.innerText?.trim() || '',
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          refreshDisabled: !!document.querySelector('[data-action="refresh-sessions"]')?.disabled,
        };
      })()`)
    }

    // ---------- 真浏览器表单登录：设置页展示 3 个真实会话 ----------
    await loginByForm()
    await nav('#/settings')
    const listReady = await waitFor(`location.hash.startsWith('#/settings')
      && !!document.querySelector('#settings-security')
      && document.querySelectorAll('#settings-security .sec-device').length === 3
      && !document.querySelector('[data-action="refresh-sessions"]')?.disabled`, 15000)
    if (!listReady) {
      throw new Error(`登录与安全设备列表未就绪：${(await text('#settings-security')).slice(0, 500)}`)
    }
    const snap = await securitySnapshot()
    const browserId = snap.items.find((item) => item.current)?.id || ''
    const listedByFirefox = await api(firefox, 'GET', '/auth/sessions')
    const apiIds = (listedByFirefox.json?.items ?? []).map((item) => item.id).sort()
    const domIds = snap.items.map((item) => item.id).sort()
    const expectedIds = [browserId, firefoxId, safariId].sort()

    c.eq(snap.heading, '登录与安全', '设置页展示「登录与安全」面板')
    c.eq(snap.count, 3, '设备列表展示当前浏览器、Firefox、Safari 三个真实登录设备')
    c.eq(snap.currentCount, 1, '设备列表中恰有一台标记为当前设备')
    c.ok(Boolean(browserId) && browserId !== firefoxId && browserId !== safariId, `浏览器表单登录的当前设备 id 独立有效：${browserId}`)
    c.eq(domIds.join(','), expectedIds.join(','), '页面设备 id 集合与三个真实会话一致')
    c.eq(apiIds.join(','), expectedIds.join(','), '独立接口读取的有效会话集合与页面展示一致')
    for (const item of snap.items) {
      if (item.id === browserId) {
        c.ok(item.current && item.badge === '当前设备' && !item.hasRevoke, '当前设备带「当前设备」徽标且不提供「退出该设备」按钮')
      } else {
        c.ok(!item.current && item.badge === '其他设备', '其他设备正确标记为「其他设备」')
        c.ok(item.hasRevoke && item.revokeText === '退出该设备', '其他设备提供可操作的「退出该设备」按钮')
      }
      c.match(item.meta, /签发于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/, '每个设备展示签发时间')
      c.ok(item.meta.includes('有效至'), '每个设备展示到期时间')
    }
    const labels = snap.items.map((item) => item.title)
    c.ok(labels.includes('Chrome 浏览器'), '当前浏览器 UA 解读为「Chrome 浏览器」')
    c.ok(labels.includes('Firefox 浏览器'), 'Firefox 独立会话 UA 解读为「Firefox 浏览器」')
    c.ok(labels.includes('Safari 浏览器'), 'Safari 独立会话 UA 解读为「Safari 浏览器」')
    c.ok(snap.panelText.includes('管理仍可登录此账号的设备') && snap.panelText.includes('不显示会话令牌'), '面板说明设备管理范围和不展示令牌')
    c.ok(snap.panelText.includes('修改密码后其他设备会立即退出'), '面板说明修改密码后的其他设备处理')
    c.ok(snap.scrollW <= snap.innerW + 1, `1440px 设置页无横向溢出：${snap.scrollW}/${snap.innerW}`)
    const pageHtml = await js('document.documentElement.innerHTML')
    c.ok(!pageHtml.includes(String(firefox.cookie).split('=').slice(1).join('=')) && !pageHtml.includes(String(safari.cookie).split('=').slice(1).join('=')), '页面 HTML 不暴露任何会话令牌')

    await js(`document.querySelector('#settings-security').scrollIntoView({ block: 'center' }); true`)
    const listShot = await shot('security-list')

    // ---------- 真实点击撤销 Firefox 设备：界面立即移除，旧会话失效 ----------
    const firefoxCard = `.sec-device[data-session-id="${firefoxId}"]`
    c.ok(await click(`${firefoxCard} [data-action="revoke-session"]`), '点击 Firefox 设备行的「退出该设备」')
    const revokedUi = await waitFor(`!document.querySelector('.sec-device[data-session-id="${firefoxId}"]')
      && document.querySelectorAll('#settings-security .sec-device').length === 2
      && [...document.querySelectorAll('.toast-message')].some((el) => el.textContent.includes('已退出该设备的登录'))`, 15000)
    c.ok(revokedUi, `撤销后设备列表移除 Firefox，并出现成功提示：${(await text('.toast-message')).slice(0, 80)}`)
    const afterRevoke = await securitySnapshot()
    c.eq(afterRevoke.count, 2, '撤销后只剩当前浏览器与 Safari 两台有效设备')
    c.eq(afterRevoke.currentCount, 1, '撤销后当前设备仍保持登录')
    c.ok(afterRevoke.items.some((i) => i.id === browserId && i.current) && afterRevoke.items.some((i) => i.id === safariId && !i.current), '撤销其他设备不误伤当前浏览器会话')
    const firefoxMe = await api(firefox, 'GET', '/auth/me')
    c.eq(firefoxMe.status, 401, '被撤销的 Firefox 旧 cookie 立即失效（401）')
    const safariListAfter = await api(safari, 'GET', '/auth/sessions')
    c.eq(safariListAfter.status, 200, 'Safari 会话仍有效并成功读取设备列表')
    c.eq((safariListAfter.json?.items ?? []).map((item) => item.id).sort().join(','), [browserId, safariId].sort().join(','), '撤销后接口有效会话集合只剩两台')
    c.ok((safariListAfter.json?.items ?? []).find((item) => item.id === safariId)?.current === true, 'Safari 视角下自身为当前会话')
    const afterRevokeShot = await shot('security-after-revoke')

    // ---------- 改密弹层：焦点、空值校验、两次不一致、服务端当前密码错误 ----------
    c.ok(await click('[data-action="open-password-dialog"]'), '点击「修改密码」打开弹层')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="change-password"]')`), '修改密码弹层已渲染')
    await waitFor(`document.activeElement?.id === 'password-current'`)
    c.eq(await js('document.activeElement?.id'), 'password-current', '弹层打开后焦点位于当前密码输入框')
    const dialogInfo = await js(`(() => {
      const d=document.querySelector('.sec-dialog');
      return {
        role: d.getAttribute('role'), ariaModal: d.getAttribute('aria-modal'),
        title: document.querySelector('#password-dialog-title')?.innerText?.trim() || '',
        types: [...d.querySelectorAll('input')].map((i)=>i.type),
        autos: [...d.querySelectorAll('input')].map((i)=>i.autocomplete),
        text: (d.innerText || '').replace(/\\s+/g, ' ').trim(),
        hasClose: !!d.querySelector('.sec-dialog-close'),
      };
    })()`)
    c.ok(dialogInfo.role === 'dialog' && dialogInfo.ariaModal === 'true', '改密弹层为 aria-modal 对话框')
    c.eq(dialogInfo.title, '修改登录密码', '弹层标题为「修改登录密码」')
    c.eq(dialogInfo.types.join(','), 'password,password,password', '三个密码输入框都是密码类型')
    c.eq(dialogInfo.autos.join(','), 'current-password,new-password,new-password', '密码输入框具有正确的 autocomplete 语义')
    c.ok(dialogInfo.hasClose && dialogInfo.text.includes('仅保留当前设备') && dialogInfo.text.includes('立即撤销'), '弹层包含关闭按钮及会话撤销边界说明')

    await click('[data-action="submit-password"]')
    c.ok(await waitFor(`(document.querySelector('#password-current-error')?.innerText || '').includes('请输入当前密码')
      && (document.querySelector('#password-new-error')?.innerText || '').includes('请输入新密码')
      && (document.querySelector('#password-confirm-error')?.innerText || '').includes('请再次输入新密码')`), '空表单提交显示三项本地校验错误')
    c.ok(await exists('[data-dialog="change-password"]'), '本地校验失败时弹层保持打开')
    c.eq(await js(`['current','new','confirm'].map((k)=>document.querySelector('#password-'+k)?.getAttribute('aria-invalid')).join(',')`), 'true,true,true', '本地校验失败后将三个输入标记为 aria-invalid')

    await setInput('#password-current', 'WrongPass!987')
    await setInput('#password-new', NEW_PASSWORD)
    await setInput('#password-confirm', 'Different!123')
    await click('[data-action="submit-password"]')
    c.ok(await waitFor(`(document.querySelector('#password-confirm-error')?.innerText || '').includes('两次输入的新密码不一致')`), '两次新密码不一致时显示确认密码错误')
    c.ok(!(await exists('#password-current-error')) && !(await exists('#password-new-error')) && (await exists('[data-dialog="change-password"]')), '确认密码不一致时仅提示该字段且不提交')

    await setInput('#password-confirm', NEW_PASSWORD)
    await click('[data-action="submit-password"]')
    c.ok(await waitFor(`(document.querySelector('#password-current-error')?.innerText || '').includes('当前密码不正确')`, 12000), `服务端拒绝错误当前密码并回填字段：${await text('#password-current-error')}`)
    c.ok((await exists('[data-dialog="change-password"]')) && !(await exists('#password-new-error')), '当前密码错误后弹层保持打开且新密码字段无虚假错误')
    c.eq((await api(safari, 'GET', '/auth/me')).status, 200, '改密失败不会撤销其他设备会话')
    const errorShot = await shot('password-error')

    // 取消后重新打开：表单和错误都清空。
    c.ok(await click('[data-action="cancel-password"]'), '点击「取消」关闭改密弹层')
    c.ok(await waitFor(`!document.querySelector('[data-dialog="change-password"]')`), '取消后弹层已关闭')
    await click('[data-action="open-password-dialog"]')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="change-password"]')`), '再次打开改密弹层')
    c.eq(await js(`[...document.querySelectorAll('[data-dialog="change-password"] input')].map((i)=>i.value).join('|')`), '||', '重新打开弹层时三个密码输入均为空')
    c.ok(!(await exists('.sec-field-error')) && !(await exists('.sec-form-error')), '重新打开弹层时旧错误提示已清除')

    // ---------- 正确改密：关闭弹层、toast 报告撤销数、仅保留当前设备 ----------
    await setInput('#password-current', PASSWORD)
    await setInput('#password-new', NEW_PASSWORD)
    await setInput('#password-confirm', NEW_PASSWORD)
    await click('[data-action="submit-password"]')
    const changed = await waitFor(`!document.querySelector('[data-dialog="change-password"]')
      && [...document.querySelectorAll('.toast-message')].some((el) => el.textContent.includes('密码已修改，已退出其他 1 台设备'))`, 15000)
    c.ok(changed, `正确改密后弹层关闭并提示退出其他设备数：${(await text('.toast-message')).slice(0, 100)}`)
    c.ok(await waitFor(`document.querySelectorAll('#settings-security .sec-device').length === 1
      && document.querySelector('#settings-security .sec-device.is-current')?.dataset.sessionId === ${JSON.stringify(browserId)}`, 12000), '改密后设备列表刷新为仅剩当前设备')
    const afterChange = await securitySnapshot()
    c.eq(afterChange.count, 1, '改密成功后只保留当前浏览器一台设备')
    c.eq(afterChange.currentCount, 1, '改密成功后当前设备仍是当前登录设备')
    c.eq(afterChange.items[0].id, browserId, '改密后保留的正是原当前浏览器会话')
    c.eq((await api(safari, 'GET', '/auth/me')).status, 401, '改密成功后 Safari 其他旧会话立即失效（401）')
    const successShot = await shot('password-success')

    // 重新加载页面验证当前会话仍有效（不只看客户端状态）。
    await nav('#/settings')
    c.ok(await waitFor(`location.hash.startsWith('#/settings') && document.querySelectorAll('#settings-security .sec-device').length === 1
      && document.querySelector('#settings-security .sec-device.is-current')?.dataset.sessionId === ${JSON.stringify(browserId)}`, 15000), '改密后刷新设置页仍保持当前设备登录')
    const oldLogin = makeSession('ui-acct-old-password')
    const oldTry = await api(oldLogin, 'POST', '/auth/login', { username, password: PASSWORD })
    c.eq(oldTry.status, 401, '改密后旧密码无法重新登录（401）')
    const newLogin = makeSession('ui-acct-new-password')
    const newTry = await api(newLogin, 'POST', '/auth/login', { username, password: NEW_PASSWORD })
    c.eq(newTry.status, 200, '改密后新密码可重新登录（200）')
    const secondLogout = await api(newLogin, 'POST', '/auth/logout')
    c.ok([200, 204].includes(secondLogout.status), '清理新密码验证会话成功')

    // ---------- 390px 窄屏：登录与安全面板和改密弹层不横向溢出 ----------
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await delay(300)
    await js(`document.querySelector('#settings-security').scrollIntoView({ block: 'start' }); true`)
    await delay(180)
    const mobile = await js(`(() => {
      const r=document.querySelector('#settings-security').getBoundingClientRect();
      return { docW: document.documentElement.scrollWidth, innerW: window.innerWidth, left: r.left, right: r.right };
    })()`)
    c.ok(mobile.docW <= mobile.innerW + 1 && mobile.left >= -1 && mobile.right <= mobile.innerW + 1, `390px 设置页及安全面板无横向溢出：${JSON.stringify(mobile)}`)
    const mobileShot = await shot('security-mobile')
    await click('[data-action="open-password-dialog"]')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="change-password"]')`), '390px 下可打开改密弹层')
    await delay(200)
    const mobileDialog = await js(`(() => {
      const d=document.querySelector('.sec-dialog'); const r=d.getBoundingClientRect(); const s=getComputedStyle(d);
      return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, height:r.height, innerW:window.innerWidth, innerH:window.innerHeight, overflowY:s.overflowY, scrollH:d.scrollHeight, clientH:d.clientHeight };
    })()`)
    c.ok(mobileDialog.left >= -1 && mobileDialog.right <= mobileDialog.innerW + 1, `390px 改密弹层处于视口宽度内：${JSON.stringify(mobileDialog)}`)
    c.ok(mobileDialog.top >= -1 && mobileDialog.height <= mobileDialog.innerH - 24 + 1 && mobileDialog.overflowY === 'auto', '390px 改密弹层高度受限且可内部滚动')
    const mobileDialogShot = await shot('password-mobile')
    await click('[data-action="cancel-password"]')
    await waitFor(`!document.querySelector('[data-dialog="change-password"]')`)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })

    await delay(250)
    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome：3 台设备（Chrome 当前 / Firefox / Safari）→ UI 撤销 Firefox → 两组本地校验 + 服务端错误当前密码 → 取消重开清空 → 成功改密撤销 Safari、保留当前浏览器，旧密码 401 新密码 200；截图 ${listShot}、${afterRevokeShot}、${errorShot}、${successShot}、${mobileShot}、${mobileDialogShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
