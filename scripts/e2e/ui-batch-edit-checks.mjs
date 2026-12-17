// 第 9 轮真实浏览器回归：事项列表多选批量编辑（复选框/全选、弹层字段、成功刷新、失败回滚与只读角色）。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'BatchUi@12345'
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

export async function runBatchEditUiChecks() {
  const webBase = String(S.webBase ?? ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-BATCH-EDIT', '第 9 轮列表批量编辑真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-BATCH-EDIT', '第 9 轮列表批量编辑真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'batch-edit-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const owner = makeSession('ui-be-owner')
  const assignee = makeSession('ui-be-assignee')
  const viewer = makeSession('ui-be-viewer')
  const fx = {
    pid: '', key: '', stage1: '', stage2: '', ownerUser: null, assigneeUser: null, viewerUser: null,
    a: null, b: null, c: null, x: null, titleA: '', titleB: '', titleC: '', titleX: '',
  }
  let chrome = null
  let cdp = null
  let navSeq = 0
  const errors = []

  await runCheck(G, 'UI-BATCH-EDIT', 'owner 列表勾选两个事项批量修改负责人/验收人/阶段/截止日期：前端校验、成功提示与刷新；已取消项禁选；服务端 409 时弹层错误且整批回滚；viewer 无批量入口；无控制台异常', async (c) => {
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `bui_${key}_${STAMP}`, name: label, password: PASSWORD, email: `bui_${key}_${STAMP}@e2e.local`,
      })
      if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json.user
    }
    fx.ownerUser = await register(owner, 'o', `批量界面负责人-${STAMP}`)
    fx.assigneeUser = await register(assignee, 'n', `批量界面新负责人-${STAMP}`)
    fx.viewerUser = await register(viewer, 'v', `批量界面访客-${STAMP}`)
    fx.key = `ba${STAMP}`
    const projectRes = await api(owner, 'POST', '/projects', {
      name: `批量编辑界面-${STAMP}`, goal: '验证事项列表多选与批量编辑的真实浏览器流程', key: fx.key,
    })
    if (projectRes.status !== 201) throw new Error(`创建项目失败 HTTP ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
    fx.pid = projectRes.json.id
    const memberRes = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.assigneeUser.id, role: 'member' })
    if (memberRes.status !== 201) throw new Error(`添加 member 失败 HTTP ${memberRes.status} ${memberRes.text.slice(0, 200)}`)
    const viewerRes = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.viewerUser.id, role: 'viewer' })
    if (viewerRes.status !== 201) throw new Error(`添加 viewer 失败 HTTP ${viewerRes.status} ${viewerRes.text.slice(0, 200)}`)
    const stageRes = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stage1 = stageRes.json?.items?.[0]?.id
    fx.stage2 = stageRes.json?.items?.[1]?.id
    fx.stage2Name = stageRes.json?.items?.[1]?.name
    if (!fx.stage1 || !fx.stage2) throw new Error('项目缺少两个可用默认阶段')
    const createItem = async (title, dueDate) => {
      const res = await api(owner, 'POST', '/items', {
        projectId: fx.pid, stageId: fx.stage1, type: 'task', title, ownerId: fx.ownerUser.id,
        reviewerId: fx.ownerUser.id, dueDate,
        acceptance: [{ text: '批量编辑界面回归验收项', done: false }],
      })
      if (res.status !== 201) throw new Error(`创建事项失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json
    }
    fx.titleA = `批量界面甲 ${STAMP}`
    fx.titleB = `批量界面乙 ${STAMP}`
    fx.titleC = `批量界面丙未选 ${STAMP}`
    fx.titleX = `批量界面已取消 ${STAMP}`
    fx.a = await createItem(fx.titleA, '2027-03-01')
    fx.b = await createItem(fx.titleB, '2027-03-02')
    fx.c = await createItem(fx.titleC, '2027-03-03')
    fx.x = await createItem(fx.titleX, '2027-03-04')
    const cancelled = await api(owner, 'POST', `/items/${fx.x.id}/cancel`, { reason: '界面回归：已取消事项不可批量编辑' })
    if (cancelled.status !== 200 || cancelled.json?.status !== 'cancelled') {
      throw new Error(`取消费材失败 HTTP ${cancelled.status} ${cancelled.text.slice(0, 200)}`)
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
    const rowSel = (id) => `.lv-row[data-item-id="${id}"]`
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
      const file = path.join(shotsDir, `batch-edit-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    async function setInput(selector, value) {
      return js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        const proto=el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    }
    const setSelect = (selector, value) => js(`(() => {
      const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
      el.value=${JSON.stringify(value)};
      if (el.value !== ${JSON.stringify(value)}) return 'no-option:'+el.value;
      el.dispatchEvent(new Event('change', { bubbles: true })); return el.value })()`)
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
    const openList = async (label) => {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=batch-edit-${STAMP}-${++navSeq}#/project/${encodeURIComponent(fx.pid)}/list` })
      const ready = await waitFor(`document.querySelector('.page.lv-page') && document.querySelector(${JSON.stringify(rowSel(fx.a.id))}) && !document.querySelector('.list-loading')`, 18000)
      if (!ready) throw new Error(`${label} 事项列表未渲染：hash=${await js('location.hash')} body=${(await text('.page')).slice(0, 300)}`)
      if (!(await text('.page')).includes('事项列表')) throw new Error(`${label} 未到达事项列表视图`)
      await waitFor(`document.querySelector('.lv-batch-bar') || !document.querySelector('.lv-check')`, 4000)
    }
    const clickRowCheck = (id) => js(`document.querySelector(${JSON.stringify(rowSel(id))} + ' .lv-check')?.click()`)
    const countText = () => text('.lv-batch-count')
    const openErrors = []

    // ---------- owner：初始状态、勾选交互 ----------
    await setSessionCookie(owner)
    await openList('owner initial')
    c.ok(await exists('.lv-batch-bar'), 'owner 打开事项列表即见批量操作条')
    c.ok((await text('.lv-batch-bar')).includes('已选择 0 / 3 项'), '初始批量条显示「已选择 0 / 3 项」（已取消事项不计入可编辑）')
    c.eq(await js(`document.querySelector('.lv-batch-open')?.disabled`), true, '未选择时「批量编辑」按钮禁用')
    c.eq(await js(`!!document.querySelector('.lv-batch-bar').innerText.includes('取消选择')`), false, '未选择时不显示「取消选择」')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.x.id))} + ' .lv-check')?.disabled`), true, '已取消事项的复选框禁用')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.x.id))} + ' .lv-check')?.title`), '已取消事项不可批量编辑', '已取消事项复选框 title 说明不可批量编辑')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.a.id))} + ' .lv-check')?.disabled`), false, '未取消事项复选框可用')
    const checkboxStyle = await js(`(() => { const el=document.querySelector(${JSON.stringify(rowSel(fx.a.id))} + ' .lv-check'); if(!el) return null; const s=getComputedStyle(el); const r=el.getBoundingClientRect(); return { appearance:s.appearance, width:r.width, height:r.height } })()`)
    c.eq(checkboxStyle?.appearance, 'auto', '复选框恢复原生外观（全局 input 重置不会导致勾选框不可见）')
    c.eq(checkboxStyle?.width, 14, '复选框可见宽度为 14px')
    c.eq(checkboxStyle?.height, 14, '复选框可见高度为 14px')
    await shot('owner-initial')

    await clickRowCheck(fx.a.id)
    c.ok(await waitFor(`document.querySelector(${JSON.stringify(rowSel(fx.a.id))})?.classList.contains('is-selected')`), '勾选甲行后该行加 is-selected 高亮类')
    c.ok((await countText()).includes('已选择 1 / 3 项'), '勾选甲后显示「已选择 1 / 3 项」')
    c.ok((await text('.lv-batch-hint')).includes('仅更新所选事项'), '有选择后提示改为仅更新所选事项、其他字段不变')
    c.eq(await js(`document.querySelector('.lv-batch-open')?.disabled`), false, '选择后「批量编辑」按钮启用')
    c.ok(await js(`!!document.querySelector('.lv-batch-bar').innerText.includes('取消选择')`), '有选择后出现「取消选择」')
    await clickRowCheck(fx.a.id)
    c.ok(await waitFor(`!document.querySelector(${JSON.stringify(rowSel(fx.a.id))})?.classList.contains('is-selected')`), '再次点击甲行复选框取消高亮')
    c.ok((await countText()).includes('已选择 0 / 3 项'), '取消甲选择后回到 0 / 3')
    await clickRowCheck(fx.a.id)
    await clickRowCheck(fx.b.id)
    c.ok(await waitFor(`(document.querySelector('.lv-batch-count')?.innerText || '').includes('已选择 2 / 3 项')`), '勾选甲、乙后显示「已选择 2 / 3 项」')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.c.id))})?.classList.contains('is-selected')`), false, '未选丙行没有选中高亮')
    const selectedShot = await shot('owner-selected')

    // ---------- 批量编辑弹层：可访问性、前端空值校验 ----------
    c.ok(await js(`(() => { const b=document.querySelector('.lv-batch-open'); b.click(); return true })()`), 'owner 点击「批量编辑」按钮')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-modal')`), '打开批量编辑弹层 .lv-batch-modal')
    c.eq(await js(`document.querySelector('.lv-batch-modal')?.getAttribute('role')`), 'dialog', '弹层 role=dialog')
    c.eq(await js(`document.querySelector('.lv-batch-modal')?.getAttribute('aria-modal')`), 'true', '弹层 aria-modal=true')
    c.eq(await text('#lv-batch-title'), '批量编辑事项', '弹层标题为「批量编辑事项」')
    c.ok((await text('.lv-batch-tip')).includes('2'), '弹层提示写明将修改 2 个事项')
    c.ok(await waitFor(`document.activeElement === document.querySelector('.lv-batch-modal')`), '弹层打开后焦点进入对话框')
    c.eq(await js(`document.querySelectorAll('.lv-batch-modal select').length`), 4, '弹层含负责人/验收人/阶段/截止日期方式 4 个下拉框')
    c.eq(await js(`document.querySelector('.lv-batch-modal select[aria-label="批量修改负责人"]')?.value`), '', '负责人默认「不修改」')
    c.eq(await js(`document.querySelector('.lv-batch-modal select[aria-label="批量修改验收人"]')?.value`), '', '验收人默认「不修改」')
    c.eq(await js(`document.querySelector('.lv-batch-modal select[aria-label="批量修改阶段"]')?.value`), '', '阶段默认「不修改」')
    c.eq(await js(`document.querySelector('.lv-batch-modal select[aria-label="批量修改截止日期方式"]')?.value`), '', '截止日期默认「不修改」')
    c.eq(await exists('.lv-batch-modal input[type="date"]'), false, '未选择「设为新截止日期」时不显示日期输入框')

    c.ok(await js(`(() => { document.querySelector('.lv-batch-submit').click(); return true })()`), '未选择字段点击「确认批量更新」')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-error')?.innerText || '').includes('请至少选择一项要修改的字段')`), '未选字段提示「请至少选择一项要修改的字段」')
    c.ok(await exists('.lv-batch-modal'), '前端校验失败时弹层保持打开')
    await setSelect('.lv-batch-modal select[aria-label="批量修改截止日期方式"]', 'set')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-modal input[type="date"]')`), '选择「设为新截止日期」后出现日期输入框')
    c.ok(await js(`(() => { document.querySelector('.lv-batch-submit').click(); return true })()`), '日期留空点击提交')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-error')?.innerText || '').includes('请选择新的截止日期')`), '未填新日期提示「请选择新的截止日期」')
    c.ok(await exists('.lv-batch-modal'), '日期校验失败时弹层保持打开')
    c.note('owner 初次打开弹层：role=dialog/aria-modal/title/焦点正确；4 个字段默认不修改；未选字段与日期留空两项前端校验均提示且弹层不关闭')

    // ---------- 填写全部字段并提交 ----------
    c.eq(await setSelect('.lv-batch-modal select[aria-label="批量修改负责人"]', fx.assigneeUser.id), fx.assigneeUser.id, '负责人选择新成员')
    c.eq(await setSelect('.lv-batch-modal select[aria-label="批量修改验收人"]', '__clear__'), '__clear__', '验收人选择清空')
    c.eq(await setSelect('.lv-batch-modal select[aria-label="批量修改阶段"]', fx.stage2), fx.stage2, '阶段选择第二个阶段')
    c.eq(await setSelect('.lv-batch-modal select[aria-label="批量修改截止日期方式"]', 'set'), 'set', '截止日期选择设为新日期')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-modal input[type="date"]')`), '日期输入框出现')
    c.eq(await setInput('.lv-batch-modal input[type="date"]', '2027-05-20'), '2027-05-20', '新截止日期填写 2027-05-20')
    const filledShot = await shot('owner-filled')
    c.ok(await js(`(() => { document.querySelector('.lv-batch-submit').click(); return true })()`), 'owner 点击「确认批量更新」提交')
    c.ok(await waitFor(`!document.querySelector('.lv-batch-modal')`, 20000), '批量更新成功后弹层关闭')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-notice')?.innerText || '').includes('已批量更新 2 个事项')`, 10000), '成功后显示「已批量更新 2 个事项」提示')
    c.ok(await waitFor(`document.querySelector('.lv-batch-count')?.innerText.includes('已选择 0 / 3 项')`, 10000), '刷新列表后选择清空为 0 / 3')
    c.ok((await text(rowSel(fx.a.id))).includes(fx.assigneeUser.name), '刷新后甲行负责人列显示新负责人')
    c.ok((await text(rowSel(fx.b.id))).includes(fx.assigneeUser.name), '刷新后乙行负责人列显示新负责人')
    c.eq(norm(await text(`${rowSel(fx.a.id)} .col-rev`)), '—', '刷新后甲行验收人列显示 —（已清空）')
    c.eq(norm(await text(`${rowSel(fx.b.id)} .col-rev`)), '—', '刷新后乙行验收人列显示 —（已清空）')
    c.ok((await text(`${rowSel(fx.a.id)} .col-stage`)).includes(fx.stage2Name), '刷新后甲行阶段列显示第二阶段名称')
    c.eq(norm(await text(`${rowSel(fx.a.id)} .col-due`)), '2027-05-20', '刷新后甲行截止日期列显示 2027-05-20')
    c.eq(norm(await text(`${rowSel(fx.b.id)} .col-due`)), '2027-05-20', '刷新后乙行截止日期列显示 2027-05-20')
    c.ok((await text(rowSel(fx.c.id))).includes(fx.ownerUser.name), '未选择的丙行负责人列仍为原负责人')
    c.eq(norm(await text(`${rowSel(fx.c.id)} .col-due`)), '2027-03-03', '未选择的丙行截止日期仍为 2027-03-03')
    c.eq(norm(await text(`${rowSel(fx.c.id)} .col-rev`)), fx.ownerUser.name, '未选择的丙行验收人仍为原验收人')
    const afterSaveShot = await shot('owner-updated')

    const aAfter = await api(owner, 'GET', `/items/${fx.a.id}`)
    const bAfter = await api(owner, 'GET', `/items/${fx.b.id}`)
    c.eq(aAfter.json?.owner?.id, fx.assigneeUser.id, 'API：甲负责人已持久化为新负责人')
    c.eq(aAfter.json?.reviewer, null, 'API：甲验收人已清空为 null')
    c.eq(aAfter.json?.stageId, fx.stage2, 'API：甲阶段已持久化')
    c.eq(aAfter.json?.dueDate, '2027-05-20', 'API：甲截止日期已持久化')
    c.eq(bAfter.json?.owner?.id, fx.assigneeUser.id, 'API：乙负责人已持久化为新负责人')
    c.eq(bAfter.json?.reviewer, null, 'API：乙验收人已清空为 null')
    c.eq(bAfter.json?.stageId, fx.stage2, 'API：乙阶段已持久化')
    c.eq(bAfter.json?.dueDate, '2027-05-20', 'API：乙截止日期已持久化')
    c.eq(aAfter.json?.description, fx.a.description, 'API：未填写修改的甲描述保持原值')
    c.eq(aAfter.json?.title, fx.titleA, 'API：未填写修改的甲标题保持原值')

    // ---------- 真实 409：批次里有已取消事项 → 弹层显示错误且整批原子回滚 ----------
    await clickRowCheck(fx.a.id)
    await clickRowCheck(fx.b.id)
    c.ok(await waitFor(`(document.querySelector('.lv-batch-count')?.innerText || '').includes('已选择 2 / 3 项')`), '成功刷新后重新勾选甲、乙')
    c.ok(await js(`(() => { document.querySelector('.lv-batch-open').click(); return true })()`), '重新打开批量编辑弹层')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-modal')`), '第二次弹层打开')
    const cancelB = await api(owner, 'POST', `/items/${fx.b.id}/cancel`, { reason: '界面回归：弹层打开期间被其他操作取消' })
    c.eq(cancelB.status, 200, '弹层打开期间通过 API 取消乙事项')
    c.eq(await setSelect('.lv-batch-modal select[aria-label="批量修改截止日期方式"]', 'set'), 'set', '第二次弹层选择设为新日期')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-modal input[type="date"]')`), '第二次日期输入框出现')
    c.eq(await setInput('.lv-batch-modal input[type="date"]', '2027-06-30'), '2027-06-30', '第二次新日期填 2027-06-30')
    c.ok(await js(`(() => { document.querySelector('.lv-batch-submit').click(); return true })()`), '提交包含已取消乙的批次')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-error')?.innerText || '').includes('已取消')`, 15000), '服务端 409 后弹层显示含「已取消」的错误信息')
    c.ok(await exists('.lv-batch-modal'), '服务端拒绝后弹层保持打开，未假装成功关闭')
    c.eq(await exists('.lv-batch-notice'), false, '失败时没有成功提示（上一轮提示已因重新加载清空）')
    c.ok(await js(`(() => { document.querySelector('.lv-batch-submit').click(); return true })()`), '错误可见时再次点击提交按钮仍可发起请求')
    c.ok(await waitFor(`!!document.querySelector('.lv-batch-error')`, 5000), '重复失败时错误保持在弹层内')
    const aAfterFailed = await api(owner, 'GET', `/items/${fx.a.id}`)
    c.eq(aAfterFailed.json?.dueDate, '2027-05-20', '整批回滚：同批先尝试更新的甲仍保持原截止日期 2027-05-20')
    c.eq(aAfterFailed.json?.owner?.id, fx.assigneeUser.id, '整批回滚：甲负责人仍为第一次成功修改后的新负责人')
    const failedShot = await shot('owner-server-error')
    c.ok(await clickButton('.lv-batch-modal', '取消'), '点击弹层「取消」关闭错误弹层')
    c.ok(await waitFor(`!document.querySelector('.lv-batch-modal')`), '取消后弹层关闭')

    // ---------- 刷新后：已取消乙复选框禁用；表头全选只选择可编辑事项 ----------
    await openList('owner after cancel')
    c.ok(await waitFor(`document.querySelector(${JSON.stringify(rowSel(fx.b.id))})?.classList.contains('is-cancelled')`), '刷新后乙行显示已取消样式 is-cancelled')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.b.id))} + ' .lv-check')?.disabled`), true, '刷新后已取消乙的复选框禁用')
    c.ok((await countText()).includes('已选择 0 / 2 项'), '刷新后批量条显示可编辑 2 项（甲、丙）')
    const headClicked = await js(`(() => { const el=document.querySelector('.lv-check--head'); if (!el || el.disabled) return false; el.click(); return true })()`)
    c.ok(headClicked, '点击表头全选复选框')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-count')?.innerText || '').includes('已选择 2 / 2 项')`), '全选只选中 2 个可编辑事项，不含已取消乙')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.x.id))} + ' .lv-check')?.checked`), false, '已取消丁（夹具）未被全选')
    c.eq(await js(`document.querySelector(${JSON.stringify(rowSel(fx.b.id))} + ' .lv-check')?.checked`), false, '已取消乙未被全选')
    c.eq(await js(`document.querySelector('.lv-check--head')?.indeterminate`), false, '可编辑项全选后表头无半选态')
    c.eq(await js(`document.querySelector('.lv-check--head')?.checked`), true, '可编辑项全选后表头复选框选中')
    c.ok(await clickButton('.lv-batch-bar', '取消选择'), '点击「取消选择」清空当前选择')
    c.ok(await waitFor(`(document.querySelector('.lv-batch-count')?.innerText || '').includes('已选择 0 / 2 项')`), '取消选择后回到 0 / 2')
    await shot('owner-after-cancel')

    // ---------- viewer：只读无批量入口、无复选框 ----------
    await setSessionCookie(viewer)
    await openList('viewer readonly')
    c.ok(await waitFor(`!!document.querySelector('.lv-row')`, 8000), 'viewer 可正常打开事项列表')
    c.eq(await exists('.lv-batch-bar'), false, 'viewer 页面不显示批量操作条')
    c.eq(await exists('.lv-batch-open'), false, 'viewer 页面没有批量编辑按钮')
    c.eq(await js(`document.querySelectorAll('.lv-check').length`), 0, 'viewer 页面没有任何选择复选框')
    c.eq(await exists('.lv-batch-modal'), false, 'viewer 页面无批量弹层')
    await shot('viewer-readonly')

    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome 1440×1080：owner 批量条初始 0/3、已取消事项复选框禁用；勾选甲/乙后弹层 role=dialog 且打开获焦，4 个字段默认不修改，空字段与空日期两项前端校验提示；提交负责人→新成员、验收人清空、阶段→第二阶段、截止日期→2027-05-20 成功关闭并提示「已批量更新 2 个事项」，行与 API 均更新，未选丙保持不变；弹层打开期间取消乙后提交显示已取消错误、弹层不关闭、甲日期仍 2027-05-20（整批回滚），刷新后乙禁选且表头全选仅选 2 项可编辑事项；viewer 无批量条/无复选框/无弹层。截图 ${selectedShot}、${filledShot}、${afterSaveShot}、${failedShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
