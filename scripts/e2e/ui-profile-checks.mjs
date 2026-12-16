// 个人资料真实浏览器回归：设置页「编辑资料」弹层 / 校验 / 冲突 / 取消重开 / 保存生效 / 清空邮箱 / 窄屏。
// 由 verify-e2e 的本地真实栈调用；页面入口为设置页账号卡片。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'ProfileUi@12345'

export async function runProfileUiChecks() {
  const webBase = String(ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-PROFILE', '个人资料真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-PROFILE', '个人资料真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'profile-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const password = PASSWORD
  const username = `proui_${STAMP}`
  const oldName = `资料界面-${STAMP}`
  const oldEmail = `${username}@e2e.local`
  const otherEmail = `proui_other_${STAMP}@e2e.local`
  const newName = `新资料界面-${STAMP}`
  const newEmail = `proui_new_${STAMP}@e2e.local`
  const registerSession = makeSession('ui-prof-register')
  const conflictSession = makeSession('ui-prof-conflict')
  let chrome = null
  let cdp = null
  let navSeq = 0
  let errors = []

  await runCheck(G, 'UI-PROFILE', '个人资料界面全流程：编辑资料弹层 / 本地与服务端校验 / 取消重开 / 保存与刷新持久化 / 新邮箱登录 / 清空邮箱 / 窄屏', async (c) => {
    const registered = await api(registerSession, 'POST', '/auth/register', {
      username, name: oldName, password, email: oldEmail,
    })
    if (registered.status !== 201) throw new Error(`注册 UI 验收账号失败 HTTP ${registered.status} ${registered.text.slice(0, 200)}`)
    const userId = registered.json?.user?.id
    if (!userId) throw new Error('注册未返回 user.id')
    const conflict = await api(conflictSession, 'POST', '/auth/register', {
      username: `proui_b_${STAMP}`, name: `资料界面占用者-${STAMP}`, password, email: otherEmail,
    })
    if (conflict.status !== 201) throw new Error(`注册冲突账号失败 HTTP ${conflict.status} ${conflict.text.slice(0, 200)}`)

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
    async function waitFor(expr, timeoutMs = 14000) {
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
      const file = path.join(shotsDir, `profile-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    async function setInput(selector, value) {
      return js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    }
    async function nav(hash) {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=profile-${STAMP}-${++navSeq}${hash}` })
      await delay(420)
    }
    const accountText = () => text('section.panel.acc')
    const toastHas = (part) => waitFor(`[...document.querySelectorAll('.toast-message')].some((el) => el.textContent.includes(${JSON.stringify(part)}))`)

    // ---------- 表单登录：设置页账号卡片提供「编辑资料」 ----------
    await nav('#/login')
    if (!(await waitFor(`!!document.querySelector('#username') && !!document.querySelector('#pwd')`))) {
      throw new Error(`登录页未渲染：${await text('.page')}`)
    }
    await setInput('#username', username)
    await setInput('#pwd', password)
    await js(`document.querySelector('button.submit')?.click(); true`)
    if (!(await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000))) {
      throw new Error(`浏览器表单登录失败：hash=${await js('location.hash')} error=${await text('.form-error')}`)
    }
    await nav('#/settings')
    if (!(await waitFor(`location.hash.startsWith('#/settings') && !!document.querySelector('section.panel.acc [data-action="open-profile"]')`, 15000))) {
      throw new Error(`设置页账号卡片未渲染：${(await accountText()).slice(0, 300)}`)
    }
    let acc = await accountText()
    c.ok(acc.includes(`姓名${oldName}`) || acc.includes(oldName), '账号卡片展示当前姓名')
    c.ok(acc.includes(oldEmail), '账号卡片展示当前邮箱')
    c.ok(acc.includes(`@${username}`), '账号卡片展示登录用户名')
    c.eq(await text('[data-action="open-profile"]'), '编辑资料', '账号卡片提供「编辑资料」按钮')
    c.ok(await exists('section.panel.acc [data-action="open-profile"]'), '编辑资料按钮位于账号卡片操作区')

    // ---------- 打开弹层：预填、焦点、语义、说明 ----------
    c.ok(await click('[data-action="open-profile"]'), '点击「编辑资料」打开弹层')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="edit-profile"]')`), '编辑资料弹层已渲染')
    await waitFor(`document.activeElement?.id === 'profile-name'`)
    c.eq(await js('document.activeElement?.id'), 'profile-name', '弹层打开后焦点位于姓名输入框')
    const opened = await js(`(() => {
      const d=document.querySelector('[data-dialog="edit-profile"]');
      const n=document.querySelector('#profile-name'); const e=document.querySelector('#profile-email');
      return {
        title: document.querySelector('#profile-dialog-title')?.innerText?.trim() || '',
        role: d.getAttribute('role'), ariaModal: d.getAttribute('aria-modal'),
        name: n.value, email: e.value, nameType: n.type, emailType: e.type,
        nameAuto: n.autocomplete, emailAuto: e.autocomplete,
        nameMax: n.maxLength, emailMax: e.maxLength,
        text: (d.innerText || '').replace(/\\s+/g, ' ').trim(),
        hasClose: !!d.querySelector('.sec-dialog-close'),
        submitText: d.querySelector('[data-action="submit-profile"]')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      };
    })()`)
    c.eq(opened.title, '编辑个人资料', '弹层标题为「编辑个人资料」')
    c.ok(opened.role === 'dialog' && opened.ariaModal === 'true', '编辑资料弹层为 aria-modal 对话框')
    c.eq(opened.name, oldName, '弹层预填当前姓名')
    c.eq(opened.email, oldEmail, '弹层预填当前邮箱')
    c.eq(`${opened.nameType},${opened.emailType}`, 'text,email', '姓名/邮箱输入类型正确')
    c.eq(`${opened.nameAuto},${opened.emailAuto}`, 'name,email', '姓名/邮箱 autocomplete 语义正确')
    c.eq(`${opened.nameMax},${opened.emailMax}`, '40,255', '姓名 40 字符、邮箱 255 字符上限')
    c.ok(opened.hasClose && opened.text.includes('用户名与账号类型保持不变'), '弹层包含关闭按钮和可修改范围说明')
    c.ok(opened.text.includes('修改邮箱后将使用新邮箱登录，旧邮箱不再有效；留空表示清除邮箱'), '弹层说明邮箱修改与留空清除的含义')
    c.ok(opened.text.includes('更改姓名会同步用于头像的姓名首字及 @ 提及简称；已有登录设备不会被退出'), '弹层说明简称同步与会话保持边界')
    c.eq(opened.submitText, '保存资料', '保存按钮文字正确')
    const openedShot = await shot('dialog-open')

    // ---------- 本地校验：空姓名、超长姓名、非法邮箱，拦截在客户端不发请求 ----------
    await setInput('#profile-name', '   ')
    await setInput('#profile-email', 'bad-email')
    await click('[data-action="submit-profile"]')
    c.ok(await waitFor(`(document.querySelector('#profile-name-error')?.innerText || '').includes('请输入姓名')
      && (document.querySelector('#profile-email-error')?.innerText || '').includes('邮箱格式不正确')`), '空姓名和非法邮箱显示对应的本地校验错误')
    c.ok(await exists('[data-dialog="edit-profile"]'), '本地校验失败时弹层保持打开')
    c.eq(await js(`document.querySelector('#profile-name')?.getAttribute('aria-invalid') + ',' + document.querySelector('#profile-email')?.getAttribute('aria-invalid')`), 'true,true', '校验失败的两个输入框均标记 aria-invalid=true')

    await setInput('#profile-name', '张'.repeat(41))
    await setInput('#profile-email', '')
    await click('[data-action="submit-profile"]')
    c.ok(await waitFor(`(document.querySelector('#profile-name-error')?.innerText || '').includes('姓名不能超过 40 个字符')`), '超过 40 字符的姓名被本地校验拒绝')
    c.ok(!(await exists('#profile-email-error')), '邮箱清空为合法可选项，不显示邮箱错误')
    const errShot = await shot('dialog-local-validation')

    // ---------- 服务端邮箱冲突：保持弹层与输入，显示服务端消息，不写入任何资料 ----------
    await setInput('#profile-name', newName)
    await setInput('#profile-email', otherEmail)
    await click('[data-action="submit-profile"]')
    const conflictShown = await waitFor(`(document.querySelector('#profile-email-error')?.innerText || '').includes('邮箱已被注册')`, 14000)
    c.ok(conflictShown, `服务端拒绝重复邮箱并在邮箱字段显示错误：${await text('#profile-email-error')}`)
    c.ok(await exists('[data-dialog="edit-profile"]'), '服务端邮箱冲突后弹层保持打开')
    c.eq(await js(`document.querySelector('#profile-name')?.value + '|' + document.querySelector('#profile-email')?.value`), `${newName}|${otherEmail}`, '服务端拒绝后保留用户已输入的姓名与邮箱')
    const afterConflict = await api(registerSession, 'GET', '/auth/me')
    c.eq(afterConflict.json?.user?.name, oldName, '冲突请求未改动后端姓名')
    c.eq(afterConflict.json?.user?.email, oldEmail, '冲突请求未改动后端邮箱')
    const conflictShot = await shot('dialog-server-conflict')

    // ---------- 取消并重新打开：重置输入、错误和焦点 ----------
    c.ok(await click('[data-action="cancel-profile"]'), '点击「取消」关闭资料弹层')
    c.ok(await waitFor(`!document.querySelector('[data-dialog="edit-profile"]')`), '取消后资料弹层已关闭')
    c.ok(await click('[data-action="open-profile"]'), '再次点击「编辑资料」')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="edit-profile"]')`), '资料弹层可再次打开')
    await waitFor(`document.activeElement?.id === 'profile-name'`)
    c.eq(await js(`document.querySelector('#profile-name')?.value + '|' + document.querySelector('#profile-email')?.value`), `${oldName}|${oldEmail}`, '重新打开弹层时恢复为已保存的姓名与邮箱')
    c.ok(!(await exists('.sec-field-error')) && !(await exists('.sec-form-error')), '重新打开弹层时旧的本地/服务端错误均已清除')

    // ---------- 成功保存：关闭、成功提示、账号卡片与后端同步 ----------
    await setInput('#profile-name', `  ${newName}  `)
    await setInput('#profile-email', `  ${newEmail}  `)
    await click('[data-action="submit-profile"]')
    const saved = await waitFor(`!document.querySelector('[data-dialog="edit-profile"]')`, 15000) && await toastHas('个人资料已更新')
    c.ok(saved, `保存资料后弹层关闭并显示成功提示：${(await text('.toast-message')).slice(0, 120)}`)
    await waitFor(`(document.querySelector('section.panel.acc')?.innerText || '').includes(${JSON.stringify(newName)}) && (document.querySelector('section.panel.acc')?.innerText || '').includes(${JSON.stringify(newEmail)})`)
    acc = await accountText()
    c.ok(acc.includes(newName) && acc.includes(newEmail), '保存后账号卡片即时刷新为新姓名和新邮箱')
    c.ok(acc.includes(`@${username}`), '保存资料后用户名保持不变')
    const meAfter = await api(registerSession, 'GET', '/auth/me')
    c.eq(meAfter.json?.user?.name, newName, '后端返回去掉空白后的新姓名')
    c.eq(meAfter.json?.user?.email, newEmail, '后端返回去掉空白后的新邮箱')
    c.eq(meAfter.json?.user?.shortName, newName.slice(0, 1).toUpperCase(), '保存后同步新的简称')
    c.eq(meAfter.json?.user?.id, userId, '保存资料不改变用户 id')
    const savedShot = await shot('dialog-saved')

    // 刷新页面：客户端状态不是唯一依据。
    await nav('#/settings')
    c.ok(await waitFor(`location.hash.startsWith('#/settings')
      && (document.querySelector('section.panel.acc')?.innerText || '').includes(${JSON.stringify(newName)})
      && (document.querySelector('section.panel.acc')?.innerText || '').includes(${JSON.stringify(newEmail)})`, 15000), '刷新设置页后仍显示已保存的新资料')

    // 三个真实 API 会话验证新邮箱成为登录凭据，而用户名仍可用。
    const byNewEmail = makeSession('ui-prof-new-email-login')
    let loginRes = await api(byNewEmail, 'POST', '/auth/login', { username: newEmail, password })
    c.ok(loginRes.status === 200 && loginRes.json?.user?.id === userId, '保存后可用新邮箱登录同一用户')
    const byOldEmail = makeSession('ui-prof-old-email-login')
    const oldTry = await api(byOldEmail, 'POST', '/auth/login', { username: oldEmail, password })
    c.eq(oldTry.status, 401, '保存后旧邮箱不能再登录（401）')
    const byUsername = makeSession('ui-prof-username-login')
    loginRes = await api(byUsername, 'POST', '/auth/login', { username, password })
    c.ok(loginRes.status === 200 && loginRes.json?.user?.email === newEmail, '保存后用户名仍可登录并返回新邮箱')

    // ---------- 无变化提交：仍成功关闭并提示没有变化（不制造修改审计） ----------
    const auditSql = "SELECT COUNT(*) AS n FROM audit_log WHERE actor_id = ? AND target_type = 'user' AND action = 'update'"
    let { mysqlQuery } = await import('./db-mysql.mjs')
    const dbName = ctx.opts?.dbName
    const auditBefore = dbName ? Number(mysqlQuery(auditSql, [userId], { db: dbName })[0]?.n ?? 0) : null
    await click('[data-action="open-profile"]')
    await waitFor(`!!document.querySelector('[data-dialog="edit-profile"]')`)
    await click('[data-action="submit-profile"]')
    c.ok(await waitFor(`!document.querySelector('[data-dialog="edit-profile"]')`) && await toastHas('个人资料没有变化'), '未改任何资料直接保存时提示「个人资料没有变化」')
    if (dbName) c.eq(Number(mysqlQuery(auditSql, [userId], { db: dbName })[0]?.n ?? 0), auditBefore, '无变化提交不新增个人资料更新审计')
    c.eq((await api(registerSession, 'GET', '/auth/me')).json?.user?.email, newEmail, '无变化提交后邮箱仍为已保存的 newEmail')

    // ---------- 清空邮箱：留空是合法选项，账号卡片显示未填写，旧邮箱退出登录 ----------
    await click('[data-action="open-profile"]')
    await waitFor(`!!document.querySelector('[data-dialog="edit-profile"]')`)
    await setInput('#profile-email', '   ')
    await click('[data-action="submit-profile"]')
    c.ok(await waitFor(`!document.querySelector('[data-dialog="edit-profile"]')`) && await toastHas('个人资料已更新'), '留空邮箱保存成功并关闭弹层')
    await waitFor(`(document.querySelector('section.panel.acc')?.innerText || '').includes('未填写')`)
    c.ok((await accountText()).includes('未填写'), '邮箱清空后账号卡片显示「未填写」')
    c.ok((await accountText()).includes(newName), '清空邮箱不影响已保存的姓名')
    const cleared = await api(registerSession, 'GET', '/auth/me')
    c.eq(cleared.json?.user?.email, null, '清空邮箱后后端 email 为 null')
    const clearedLogin = makeSession('ui-prof-cleared-login')
    c.eq((await api(clearedLogin, 'POST', '/auth/login', { username: newEmail, password })).status, 401, '清空邮箱后原新邮箱不再能登录（401）')
    c.ok((await api(makeSession('ui-prof-username-after-clear'), 'POST', '/auth/login', { username, password })).status === 200, '清空邮箱后仍可用用户名登录')

    // ---------- 390px 窄屏：账号卡片按钮可点击，弹层在视口内且可滚动 ----------
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await delay(300)
    await js(`document.querySelector('section.panel.acc').scrollIntoView({ block: 'start' }); true`)
    await delay(180)
    const mobile = await js(`(() => {
      const a=document.querySelector('section.panel.acc').getBoundingClientRect();
      const b=document.querySelector('[data-action="open-profile"]').getBoundingClientRect();
      return { docW:document.documentElement.scrollWidth, innerW:window.innerWidth, accLeft:a.left, accRight:a.right, btnLeft:b.left, btnRight:b.right };
    })()`)
    c.ok(mobile.docW <= mobile.innerW + 1 && mobile.accLeft >= -1 && mobile.accRight <= mobile.innerW + 1, `390px 设置页账号卡片无横向溢出：${JSON.stringify(mobile)}`)
    c.ok(mobile.btnLeft >= 0 && mobile.btnRight <= mobile.innerW, '390px 账号卡片上的编辑资料按钮完整位于视口内')
    c.ok(await click('[data-action="open-profile"]'), '390px 下可打开编辑资料弹层')
    c.ok(await waitFor(`!!document.querySelector('[data-dialog="edit-profile"]')`), '390px 下资料弹层已渲染')
    await delay(250)
    const mobileDialog = await js(`(() => {
      const d=document.querySelector('[data-dialog="edit-profile"]'); const r=d.getBoundingClientRect(); const s=getComputedStyle(d);
      return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, height:r.height, innerW:window.innerWidth, innerH:window.innerHeight, overflowY:s.overflowY, scrollH:d.scrollHeight, clientH:d.clientHeight, docW:document.documentElement.scrollWidth };
    })()`)
    c.ok(mobileDialog.left >= -1 && mobileDialog.right <= mobileDialog.innerW + 1, `390px 编辑资料弹层处于视口宽度内：${JSON.stringify(mobileDialog)}`)
    c.ok(mobileDialog.top >= -1 && mobileDialog.height <= mobileDialog.innerH - 24 + 1 && mobileDialog.overflowY === 'auto', '390px 编辑资料弹层高度受限且可内部滚动')
    c.ok(mobileDialog.docW <= mobileDialog.innerW + 1, '390px 打开资料弹层后页面无横向溢出')
    const mobileShot = await shot('dialog-mobile')
    await click('[data-action="cancel-profile"]')
    await waitFor(`!document.querySelector('[data-dialog="edit-profile"]')`)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })

    await delay(250)
    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome：设置页账号卡片 → 编辑资料弹层（预填/焦点/说明）→ 本地空姓名/超长/非法邮箱拦截 → 服务端 email_taken 409 字段回显并保留输入 → 取消重开清空 → trim 保存/新邮箱登录/旧邮箱 401 → 刷新持久化 → 无变化提示 → 清空邮箱；截图 ${openedShot}、${errShot}、${conflictShot}、${savedShot}、${mobileShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
