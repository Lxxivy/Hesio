// 第 12 轮第一批真实浏览器回归：问题类型筛选/详情、开始处理、验收条件维护、只读边界与工作台贡献定位。
import path from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession, runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'IssueUi@12345'
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

export async function runIssueAcceptanceUiChecks() {
  const webBase = String(S.webBase ?? ctx.state?.webBase ?? ctx.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-ISSUE-ACCEPT', '第 12 轮问题类型/开始处理/验收条件/贡献定位真实浏览器全流程', async (c) => c.fail('缺少 webBase/apiBase'))
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-ISSUE-ACCEPT', '第 12 轮问题类型/开始处理/验收条件/贡献定位真实浏览器全流程', async (c) => c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定'))
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  const scratch = path.join(ROOT, '.runtime', 'issue-acceptance-ui')
  mkdirSync(shotsDir, { recursive: true })
  rmSync(scratch, { recursive: true, force: true })
  mkdirSync(scratch, { recursive: true })

  const owner = makeSession('ui-r12-owner')
  const member = makeSession('ui-r12-member')
  const viewer = makeSession('ui-r12-viewer')
  const fx = {
    pid: '', key: '', stage1: '', ownerUser: null, memberUser: null, viewerUser: null,
    issue: null, task: null, work: null,
    issueTitle: '', taskTitle: '', acc: ['', '', ''],
    target: null, listed: [],
  }
  let chrome = null
  let cdp = null
  let navSeq = 0
  const errors = []

  await runCheck(G, 'UI-ISSUE-ACCEPT', '真实 Chrome：列表识别并筛选问题；详情「开始处理」进入进行中；验收条件新增/改文/上移/移除，保留已完成勾选并持久化；viewer 只读；工作台待确认行点击后定位并滚动到贡献记录，无效定位自动清理', async (c) => {
    const must = (res, status, label) => {
      if (res.status !== status) throw new Error(`${label} HTTP ${res.status}: ${res.text.slice(0, 260)}`)
      return res.json
    }
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `r12ui_${key}_${STAMP}`, name: `${label}-${STAMP}`, password: PASSWORD, email: `r12ui_${key}_${STAMP}@e2e.local`,
      })
      return must(res, 201, `注册 ${key}`).user
    }
    const poll = async (fn, timeoutMs = 9000, expected = true) => {
      const start = Date.now()
      let last
      while (Date.now() - start < timeoutMs) {
        try { last = await fn(); if (last === expected) return true } catch { /* retry */ }
        await delay(120)
      }
      return false
    }

    // ---------- 纯 API 夹具 ----------
    fx.ownerUser = await register(owner, 'o', '问题验收负责人')
    fx.memberUser = await register(member, 'm', '问题验收成员')
    fx.viewerUser = await register(viewer, 'v', '问题验收访客')
    fx.key = `iu${STAMP}`
    const project = must(await api(owner, 'POST', '/projects', {
      name: `UI问题与验收-${STAMP}`, goal: '真实浏览器验证问题类型、开始处理、验收条件和工作台贡献直达', key: fx.key,
    }), 201, '创建项目')
    fx.pid = project.id
    must(await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.memberUser.id, role: 'member' }), 201, '加入 member')
    must(await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: fx.viewerUser.id, role: 'viewer' }), 201, '加入 viewer')
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stage1 = must(stages, 200, '默认阶段').items?.[0]?.id
    if (!fx.stage1) throw new Error('项目没有默认阶段')

    fx.issueTitle = `接口失败问题-${STAMP}`
    fx.taskTitle = `普通任务-${STAMP}`
    fx.acc = [`已有验收项一-${STAMP}`, `已有验收项二-${STAMP}`, `待移除验收项三-${STAMP}`]
    fx.issue = must(await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stage1, type: 'issue', title: fx.issueTitle,
      description: '问题类型与验收条件整单维护的真实浏览器验证', dueDate: '2027-06-18',
      ownerId: fx.ownerUser.id, reviewerId: fx.ownerUser.id,
      acceptance: fx.acc.map((text) => ({ text, done: false })),
    }), 201, '创建问题事项')
    fx.task = must(await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stage1, type: 'task', title: fx.taskTitle,
      dueDate: '2027-06-19', ownerId: fx.ownerUser.id,
      acceptance: [{ text: '普通任务验收条件', done: false }],
    }), 201, '创建普通任务')
    fx.work = must(await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stage1, type: 'task', title: `联调交付事项-${STAMP}`,
      status: 'done', ownerId: fx.memberUser.id, reviewerId: fx.ownerUser.id,
      acceptance: [{ text: '联调成果已完成', done: true }],
    }), 201, '创建贡献关联事项')
    if (!fx.issue?.id || !fx.task?.id || !fx.work?.id) throw new Error('事项夹具缺少 id')

    // 同一成员提交 10 条待确认贡献；按服务端列表实际的最后一条做目标，确保它不在首屏。
    for (let i = 0; i < 10; i += 1) {
      const title = i === 9 ? `联调交付主记录-${STAMP}` : `联调交付辅材${i + 1}-${STAMP}`
      const res = await api(member, 'POST', '/contributions', {
        projectId: fx.pid, title, summary: `真实浏览器贡献定位夹具 ${i + 1}`,
        kinds: ['delivery'], itemIds: [fx.work.id], evidence: [{ label: '联调记录', ref: `commit:r12-ui-${i + 1}` }],
      })
      must(res, 201, `提交第 ${i + 1} 条贡献`)
    }
    const listedRes = await api(member, 'GET', `/contributions?project=${fx.pid}`)
    fx.listed = must(listedRes, 200, '读取成员贡献列表').items || []
    if (fx.listed.length < 10) throw new Error(`贡献列表仅 ${fx.listed.length} 条，应至少 10 条`)
    const targetIndex = fx.listed.length - 1
    fx.target = fx.listed[targetIndex]
    fx.targetPage = Math.floor(targetIndex / 5) + 1
    fx.targetIndex = targetIndex
    fx.totalContrib = fx.listed.length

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
    const count = (selector) => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
    const click = (selector) => js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing'; if (el.disabled) return 'disabled'; el.click(); return true })()`)
    const setInput = (selector, value) => js(`(() => {
      const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
      const proto=el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    const setAccInput = (index, value) => js(`(() => {
      const el=document.querySelectorAll('.acc-edit-row input.acc-edit-input')[${index}]; if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    const setSelect = (selector, value) => js(`(() => {
      const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('change', { bubbles: true })); return el.value })()`)
    const accValues = () => js(`[...document.querySelectorAll('.acc-edit-row input.acc-edit-input')].map(el => el.value)`)
    const accRows = () => js(`[...document.querySelectorAll('.acc-edit-row')].map(row => ({ id: row.dataset.acceptanceId || '', text: row.querySelector('input')?.value || '', state: (row.querySelector('.acc-edit-state')?.innerText || '').trim() }))`)
    const visibleAcc = () => js(`[...document.querySelectorAll('.acc-list > li')].map(li => ({ text: (li.querySelector('.acc-txt')?.innerText || '').trim(), flag: (li.querySelector('.acc-flag')?.innerText || '').trim(), done: li.classList.contains('is-done'), readonly: li.classList.contains('is-readonly'), role: li.getAttribute('role') }))`)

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
      const file = path.join(shotsDir, `issue-acceptance-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    const go = async (hashPath) => {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=r12-${STAMP}-${++navSeq}#${hashPath}` })
    }
    const setSessionCookie = async (session) => {
      const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
      if (!value) throw new Error('会话没有 hesio_session cookie')
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
    }
    const hashQuery = () => js(`Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''))`)
    const dismissToast = async () => {
      await js(`document.querySelector('.toast-close')?.click()`)
      await delay(160)
    }
    const openItem = async (label) => {
      await go(`/item/${encodeURIComponent(fx.issue.id)}`)
      const ready = await waitFor(`document.querySelector('.dh-title')?.innerText.trim() === ${JSON.stringify(fx.issueTitle)} && !!document.querySelector('.acc-list')`, 18000)
      if (!ready) throw new Error(`${label} 事项详情未加载: hash=${await js('location.hash')} body=${(await text('.page')).slice(0, 300)}`)
    }

    // ========== A. 列表中的问题类型展示与筛选 ==========
    await setSessionCookie(owner)
    await go(`/project/${encodeURIComponent(fx.pid)}/list`)
    const listReady = await waitFor(`!!document.querySelector('.lv-page') && !!document.querySelector('.lv-row[data-item-id="${fx.issue.id}"]') && !!document.querySelector('.lv-row[data-item-id="${fx.task.id}"]')`, 18000)
    c.ok(listReady, 'owner 打开事项列表，问题与普通任务行均已渲染')
    if (listReady) {
      const issueType = await js(`(() => { const el=document.querySelector('.lv-row[data-item-id="${fx.issue.id}"] .lv-type'); return el ? { text: el.innerText.trim(), cls: el.className } : null })()`)
      const taskType = await js(`(() => { const el=document.querySelector('.lv-row[data-item-id="${fx.task.id}"] .lv-type'); return el ? { text: el.innerText.trim(), cls: el.className } : null })()`)
      c.eq(issueType?.text, '问题', '问题行类型徽标显示「问题」')
      c.ok(String(issueType?.cls || '').includes('type-issue'), '问题行类型徽标含 type-issue 专用样式')
      c.eq(taskType?.text, '任务', '普通任务行类型徽标仍为「任务」')
      const filterOptions = await js(`[...document.querySelectorAll('.lv-filter-type option')].map(o => ({ value: o.value, label: o.textContent.trim() }))`)
      c.ok(filterOptions.some((o) => o.value === 'issue' && o.label === '问题'), '列表类型筛选器含「问题」选项')
      c.eq(await setSelect('.lv-filter-type', 'issue'), 'issue', 'owner 在列表选择类型=问题')
      const filtered = await waitFor(`(() => { const p=new URLSearchParams((location.hash.split('?')[1]||'')); return p.get('type')==='issue' && document.querySelectorAll('.lv-row').length === 1 && !!document.querySelector('.lv-row[data-item-id="${fx.issue.id}"]') })()`, 12000)
      c.ok(filtered, '筛选后 URL 写入 type=issue，列表仅保留问题事项')
      c.ok((await text(`.lv-row[data-item-id="${fx.issue.id}"] .lv-type`)) === '问题', '筛选后唯一行类型仍正确显示「问题」')
      await shot('list-issue-filter')
    } else {
      await shot('list-not-ready')
    }

    // ========== B. 详情问题标识 + 开始处理 ==========
    await openItem('owner todo detail')
    c.eq(norm(await text('.dh-title')), fx.issueTitle, '详情标题与问题事项一致')
    c.eq(norm(await text('.dh-code')), fx.issue.code, '详情显示事项人类可读编号')
    const detailType = await js(`(() => { const el=document.querySelector('.dh-type'); return el ? { text: el.innerText.trim(), cls: el.className } : null })()`)
    c.eq(detailType?.text, '问题', '详情头部类型显示「问题」')
    c.ok(String(detailType?.cls || '').includes('t-issue'), '详情类型使用问题专用配色 t-issue')
    c.ok((await text('.dh-line .pill')) === '待开始', '初始状态 Pill 为「待开始」')
    c.ok(await exists('.dh-actions .dh-edit-btn'), 'owner 在问题详情有编辑入口（可写）')
    c.ok(await exists('[data-action="start-item"]'), '待开始问题详情显示「开始处理」按钮')
    c.eq(norm(await text('[data-action="start-item"]')), '开始处理', '开始按钮文案为「开始处理」')
    c.ok(await exists('[data-action="manage-acceptance"]'), '可写成员可见「管理验收条件」入口')
    await shot('detail-todo')
    c.eq(await click('[data-action="start-item"]'), true, 'owner 点击「开始处理」')
    c.ok(await waitFor(`!document.querySelector('[data-action="start-item"]') && (document.querySelector('.toast--success .toast-message')?.innerText || '').includes('已开始处理')`, 9000), '开始处理成功提示出现，开始按钮消失')
    const started = await poll(async () => { const r = await api(owner, 'GET', `/items/${fx.issue.id}`); return r.json?.status }, 9000, 'doing')
    c.ok(started, 'API：事项状态已从 todo 持久化为 doing')
    const afterStart = await api(owner, 'GET', `/items/${fx.issue.id}`)
    c.eq(afterStart.json?.status, 'doing', '开始处理后状态=doing')
    c.ok(await waitFor(`[...document.querySelectorAll('.dh-line .pill')].some(el => el.innerText.trim() === '处理中')`, 9000), '界面状态更新为「处理中」')
    c.ok((await text('.panel .dh-title, .page')) !== '', '页面仍正常渲染')
    c.ok(await exists('.dl-foot') && (await text('.dl-foot')).includes('提交验收'), '进入进行中后显示「提交验收」等可写操作')
    await dismissToast()
    await shot('detail-doing')

    // ========== C. 验收条件：先真实勾选一条，再整单维护 ==========
    let listAcc = await js(`[...document.querySelectorAll('.acc-list > li')].map(li => li.querySelector('.acc-txt')?.innerText.trim())`)
    c.eq((listAcc || []).join('|'), fx.acc.join('|'), '初始三条验收条件按顺序显示')
    let before = must(await api(owner, 'GET', `/items/${fx.issue.id}`), 200, '读取初始验收条件')
    c.eq(before.acceptance?.length, 3, 'API 初始验收条件 3 条')
    const [a0, b0, c0] = before.acceptance || []
    c.ok(Boolean(a0?.id && b0?.id && c0?.id), '初始验收条件均有持久化 id')
    c.eq(before.acceptance?.every((a) => a.done === false), true, '初始验收条件均为待验证')
    await js(`document.querySelector('.acc-list > li')?.click()`)
    c.ok(await waitFor(`document.querySelector('.acc-list > li')?.classList.contains('is-done') && !document.querySelector('.acc-list > li')?.classList.contains('is-saving')`, 9000), '点击第一条后界面显示已满足并结束保存态')
    const toggled = await poll(async () => { const r = await api(owner, 'GET', `/items/${fx.issue.id}`); return r.json?.acceptance?.[0]?.done === true && r.json?.acceptance?.[0]?.id === a0.id }, 9000, true)
    c.ok(toggled, 'API：第一条验收条件 done=true 且 id 保持不变')
    await dismissToast()

    c.ok(await click('[data-action="manage-acceptance"]'), '点击「管理验收条件」打开编辑弹层')
    c.ok(await waitFor(`!!document.querySelector('.modal--acc-edit')`, 6000), '验收条件编辑弹层出现')
    const dialog = await js(`(() => { const d=document.querySelector('.modal--acc-edit'); return { role:d?.getAttribute('role'), modal:d?.getAttribute('aria-modal'), title:(document.getElementById('acc-edit-title')?.innerText || '').trim(), focus:document.activeElement === d } })()`)
    c.eq(dialog?.role, 'dialog', '验收编辑弹层 role=dialog')
    c.eq(dialog?.modal, 'true', '验收编辑弹层 aria-modal=true')
    c.ok(String(dialog?.title || '').includes(`管理验收条件 · ${fx.issue.code}`), '弹层标题显示当前事项编号')
    c.eq(norm(await text('.acc-edit-count')), '3 / 50 条', '弹层初始显示 3 / 50 条')
    const editRows = await accRows()
    c.eq(editRows.length, 3, '弹层初始含三条已有验收条件')
    c.eq(editRows.map((r) => r.text).join('|'), fx.acc.join('|'), '弹层预填三条验收条件文案')
    c.ok(editRows.every((r, i) => r.id === [a0.id, b0.id, c0.id][i]), '弹层已有行带对应 data-acceptance-id')
    c.ok(editRows.every((r) => r.state.includes('已有条件') && r.state.includes('勾选状态保留')), '已有行均标明将保留勾选状态')
    c.ok(await waitFor(`document.activeElement === document.querySelector('.modal--acc-edit')`, 2500), '弹层打开后焦点进入对话框')

    c.ok(await click('[data-action="add-acceptance-row"]'), '点击「添加条件」')
    c.ok(await waitFor(`document.querySelectorAll('.acc-edit-row').length === 4`, 4000), '新增一行后弹层显示四条')
    c.eq(await count('.acc-edit-row'), 4, '新增行数=4')
    c.eq(await js(`document.querySelectorAll('.acc-edit-row')[3]?.querySelector('.acc-edit-input')?.value`), '', '新增行初始文案为空')
    c.ok(String(await js(`document.querySelectorAll('.acc-edit-row')[3]?.querySelector('.acc-edit-input')?.getAttribute('aria-label')`)).includes('第 4 条验收条件'), '新增行带可访问标签「第 4 条验收条件」')
    c.ok(await click('[data-action="save-acceptance"]'), '空新增行时点击保存')
    c.ok(await waitFor(`(document.querySelector('.modal--acc-edit .form-error')?.innerText || '').includes('第 4 条验收条件不能为空')`, 4000), '前端校验显示「第 4 条验收条件不能为空」')
    c.ok(await exists('.modal--acc-edit'), '校验失败弹层保持打开')
    const noApiChange = await api(owner, 'GET', `/items/${fx.issue.id}`)
    c.eq(noApiChange.json?.acceptance?.length, 3, '校验失败未调用保存，API 验收条件仍为 3 条')

    const dText = `新增验收项三-${STAMP}`
    const aText = `已有验收项一（已修订）-${STAMP}`
    c.eq(await setAccInput(3, dText), dText, '填写新增行验收条件')
    c.eq(await setAccInput(0, aText), aText, '修订第一条验收条件文案')
    const ascUp = await js(`(() => { const btn=document.querySelectorAll('.acc-edit-row')[1]?.querySelector('[data-action="move-acceptance-up"]'); if(!btn || btn.disabled) return 'missing-or-disabled'; btn.click(); return 'ok' })()`)
    c.eq(ascUp, 'ok', '点击第二条的上移按钮')
    c.ok(await waitFor(`(() => { const v=[...document.querySelectorAll('.acc-edit-row input.acc-edit-input')].map(x=>x.value); return v[0] === ${JSON.stringify(fx.acc[1])} && v[1] === ${JSON.stringify(aText)} && v[2] === ${JSON.stringify(fx.acc[2])} && v[3] === ${JSON.stringify(dText)} })()`, 4000), '上移后顺序变为 原第二条、已修订第一条、原第三条、新增行')
    const rem = await js(`(() => { const btn=document.querySelectorAll('.acc-edit-row')[2]?.querySelector('[data-action="remove-acceptance-row"]'); if(!btn || btn.disabled) return 'missing-or-disabled'; btn.click(); return 'ok' })()`)
    c.eq(rem, 'ok', '点击此时第三条（原待移除条件）的移除按钮')
    c.ok(await waitFor(`document.querySelectorAll('.acc-edit-row').length === 3 && ![...document.querySelectorAll('.acc-edit-row input.acc-edit-input')].some(x => x.value === ${JSON.stringify(fx.acc[2])})`, 4000), '移除后剩三条且原第三条从草稿消失')
    c.eq((await accValues()).join('|'), [fx.acc[1], aText, dText].join('|'), '保存前草稿顺序为 第二条、已修订第一条、新增')
    c.eq(norm(await text('.acc-edit-count')), '3 / 50 条', '编辑后条数提示更新为 3 / 50 条')
    await shot('detail-acceptance-editor')
    c.ok(await click('[data-action="save-acceptance"]'), '点击「保存验收条件」提交整单')
    c.ok(await waitFor(`!document.querySelector('.modal--acc-edit') && (document.querySelector('.toast--success .toast-message')?.innerText || '').includes('验收条件已保存')`, 12000), '保存成功：弹层关闭并显示成功提示「验收条件已保存」')

    const savedRes = await api(owner, 'GET', `/items/${fx.issue.id}`)
    const saved = savedRes.json || {}
    c.eq(saved.acceptance?.length, 3, 'API：保存后验收条件为 3 条')
    c.ok(saved.acceptance?.[0]?.id === b0.id && saved.acceptance?.[0]?.text === fx.acc[1] && saved.acceptance?.[0]?.done === false, 'API：原第二条移动到首位，保留 id 与未完成状态')
    c.ok(saved.acceptance?.[1]?.id === a0.id && saved.acceptance?.[1]?.text === aText && saved.acceptance?.[1]?.done === true, 'API：已勾选第一条改文后保持在第二位且 done=true、id 不变')
    c.ok(saved.acceptance?.[2]?.id && ![a0.id, b0.id, c0.id].includes(saved.acceptance[2].id) && saved.acceptance?.[2]?.text === dText && saved.acceptance?.[2]?.done === false, 'API：新增条件创建新 id，保存后为待验证 false')
    c.eq((saved.acceptance || []).some((a) => a.id === c0.id || a.text === fx.acc[2]), false, 'API：被移除的原第三条已删除')
    c.ok(await waitFor(`(() => { const li=[...document.querySelectorAll('.acc-list > li')]; return li.length===3 && li[0].querySelector('.acc-txt').innerText.trim()===${JSON.stringify(fx.acc[1])} && li[1].querySelector('.acc-txt').innerText.trim()===${JSON.stringify(aText)} && li[2].querySelector('.acc-txt').innerText.trim()===${JSON.stringify(dText)} })()`, 8000), '保存后界面验收列表顺序与文案即时更新')
    const shown = await visibleAcc()
    c.eq(shown.map((a) => a.flag).join('|'), '待验证|已满足|待验证', '界面勾选标记分别为 待验证/已满足/待验证（已完成状态随原第一条保留）')
    c.eq(shown.map((a) => a.done).join('|'), 'false|true|false', '界面标色状态跟随后端 done 值')
    c.ok((await text('.acc-list')).includes(aText), '界面显示修订后的条件文案')
    c.ok((await js(`document.querySelector('.acc-list')?.closest('.panel')?.querySelector('.acc-head-tools .panel-note')?.innerText.trim() || ''`)) === '1 / 3 已满足', '验收进度显示「1 / 3 已满足」')
    await dismissToast()
    await shot('detail-acceptance-saved')

    await openItem('owner reload detail')
    const reloaded = await visibleAcc()
    c.eq(reloaded.map((a) => a.text).join('|'), [fx.acc[1], aText, dText].join('|'), '刷新页面后验收条件顺序与内容仍持久化')
    c.eq(reloaded.map((a) => a.done).join('|'), 'false|true|false', '刷新页面后已完成勾选状态保留')
    c.ok(await waitFor(`!!document.querySelector('[data-action="manage-acceptance"]')`, 8000), '刷新后 owner 仍可管理验收条件')
    c.ok(await waitFor(`[...document.querySelectorAll('.dh-line .pill')].some(el => el.innerText.trim() === '处理中')`, 8000), '刷新后事项状态仍为「处理中」')

    // ========== D. viewer 只读：检修入口/勾选交互隐藏 ==========
    await setSessionCookie(viewer)
    await openItem('viewer detail')
    c.eq(norm(await text('.dh-title')), fx.issueTitle, 'viewer 可打开问题详情')
    c.ok((await text('.dh-readonly')).includes('只读视图'), 'viewer 页面显示「只读视图」标识')
    c.eq(await exists('.dh-actions'), false, 'viewer 不显示头部编辑操作区')
    c.eq(await exists('[data-action="manage-acceptance"]'), false, 'viewer 不显示「管理验收条件」按钮')
    c.eq(await exists('[data-action="start-item"]'), false, 'viewer 不显示「开始处理」')
    c.eq(await exists('.dl-foot'), false, 'viewer 不显示成果/验收操作区')
    const viewerAcc = await visibleAcc()
    c.eq(viewerAcc.length, 3, 'viewer 可查看三条验收条件')
    c.eq(viewerAcc.map((a) => a.text).join('|'), [fx.acc[1], aText, dText].join('|'), 'viewer 看到的验收顺序与文案为最新')
    c.ok(viewerAcc.every((a) => a.readonly && !a.role), 'viewer 的验收行均为只读且无可交互按钮角色')
    c.ok((await text('.acc-note')).includes('只读视图') && (await text('.acc-note')).includes('不能勾选'), 'viewer 页面说明当前验收只读')
    if (viewerAcc.length) {
      await js(`document.querySelector('.acc-list > li')?.click()`)
      await delay(350)
      const afterClick = await api(viewer, 'GET', `/items/${fx.issue.id}`)
      c.eq(afterClick.json?.acceptance?.map((a) => a.done).join('|'), 'false|true|false', 'viewer 点击验收行不会改变任何 done 状态')
    } else {
      c.ok(false, 'viewer 缺少验收行，无法执行只读点击检查')
    }
    await shot('detail-viewer-readonly')

    // ========== E. 工作台待确认行直达贡献记录并聚焦/滚动 ==========
    c.ok(fx.target?.items?.[0]?.code === fx.work.code, `贡献 DTO items[0].code 应为可读事项编号 ${fx.work.code}，实际=${fx.target?.items?.[0]?.code ?? '缺省'}`)
    await setSessionCookie(member)
    await go(`/workbench?tab=confirm&project=${encodeURIComponent(fx.pid)}&page=${fx.targetPage}`)
    const targetRowSelector = `.wrow[data-contribution-id="${fx.target.id}"]`
    const wbReady = await waitFor(`!!document.querySelector(${JSON.stringify(targetRowSelector)})`, 20000)
    c.ok(wbReady, `工作台「待我确认」第 ${fx.targetPage} 页显示目标贡献行（总 ${fx.totalContrib} 条，目标索引 ${fx.targetIndex}）`)
    if (wbReady) {
      const wrow = await js(`(() => { const row=document.querySelector(${JSON.stringify(targetRowSelector)}); if(!row) return null; return { code:(row.querySelector('.wrow-code')?.innerText || '').trim(), href:row.getAttribute('href') || '', title:(row.querySelector('.wrow-title')?.innerText || '').trim() } })()`)
      const expectedCode = fx.target.items?.[0]?.code || fx.target.items?.[0]?.itemId || fx.target.id
      c.eq(wrow?.code, expectedCode, '工作台贡献行显示人类可读编号（items[0].code 优先）')
      c.eq(wrow?.title, fx.work.title, '工作台贡献行沿用关联事项标题，不把贡献标题误当事项名')
      c.ok(String(wrow?.href || '').includes(`contribution=${fx.target.id}`) && String(wrow?.href || '').includes(`project=${fx.pid}`), '工作台贡献行链接携带 project 与 contribution 参数')
      await shot('workbench-confirm-row')
      c.ok(await js(`(() => { const row=document.querySelector(${JSON.stringify(targetRowSelector)}); if(!row) return false; row.click(); return true })()`), '点击工作台待确认贡献行')
      const arrived = await waitFor(`(() => { const p=new URLSearchParams((location.hash.split('?')[1]||'')); if(!location.hash.startsWith('#/contribution?') || p.get('contribution')!==${JSON.stringify(fx.target.id)} || p.get('project')!==${JSON.stringify(fx.pid)}) return false; return [...document.querySelectorAll('.item-panel')].some(el => el.dataset.contributionId === ${JSON.stringify(fx.target.id)}) })()`, 20000)
      c.ok(arrived, '点击后进入贡献确认页，目标记录卡片已加载')
      if (arrived) {
        const focusOk = await waitFor(`(() => { const el=[...document.querySelectorAll('.item-panel')].find(x => x.dataset.contributionId === ${JSON.stringify(fx.target.id)}); if(!el || !el.classList.contains('is-focused') || el.getAttribute('aria-current') !== 'true') return false; const r=el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })()`, 8000)
        const focused = await js(`(() => { const cards=[...document.querySelectorAll('.item-panel')]; const el=cards.find(x => x.dataset.contributionId === ${JSON.stringify(fx.target.id)}); const r=el?.getBoundingClientRect(); return { cards:cards.length, focusedCount:cards.filter(x => x.classList.contains('is-focused')).length, aria:[...cards].filter(x => x.getAttribute('aria-current') === 'true').length, cls:el?.className || '', top:r?.top ?? null, bottom:r?.bottom ?? null, height:innerHeight, scrollY:window.scrollY, title:(el?.querySelector('.ce-title')?.innerText || '').trim(), hash:location.hash } })()`)
        c.ok(focusOk, `目标贡献卡片滚动到视口内并高亮（rect top=${focused?.top}, bottom=${focused?.bottom}, 视口高 ${focused?.height}）`)
        c.eq(focused?.cards, fx.totalContrib, `贡献列表展示全部 ${fx.totalContrib} 条记录`)
        c.eq(focused?.focusedCount, 1, '仅有目标一条贡献卡片带 is-focused')
        c.eq(focused?.aria, 1, '仅有目标一条贡献卡片 aria-current=true')
        c.ok(String(focused?.cls || '').includes('is-focused'), '目标卡片 class 包含 is-focused')
        c.ok(String(focused?.title || '').includes(fx.target.title), '高亮卡片标题与点击的待确认贡献一致')
        c.ok((await hashQuery()).contribution === fx.target.id && (await hashQuery()).project === fx.pid, '路由 query 保留目标 project 与 contribution')
        await shot('contribution-focused')
      }
    }

    const missing = `missing-${STAMP}`
    await go(`/contribution?project=${encodeURIComponent(fx.pid)}&contribution=${encodeURIComponent(missing)}`)
    const cleaned = await waitFor(`(() => { const q=new URLSearchParams((location.hash.split('?')[1]||'')); return document.querySelectorAll('.item-panel').length === ${fx.totalContrib} && !q.has('contribution') && q.get('project') === ${JSON.stringify(fx.pid)} && !document.querySelector('.item-panel.is-focused') && ![...document.querySelectorAll('.item-panel')].some(x => x.getAttribute('aria-current') === 'true') })()`, 20000)
    c.ok(cleaned, '无效 contribution 直达：加载完成后清理 query 参数、无任何高亮或 aria-current，仍保留 project 与全部记录')
    const inv = await js(`(() => { const q=new URLSearchParams((location.hash.split('?')[1]||'')); return { hash:location.hash, contribution:q.get('contribution'), project:q.get('project'), cards:document.querySelectorAll('.item-panel').length, focused:document.querySelectorAll('.item-panel.is-focused').length } })()`)
    c.eq(inv.contribution, null, '无效定位清理后 URL 不再含 contribution')
    c.eq(inv.project, fx.pid, '无效定位清理后仍保留 project 参数')
    c.eq(inv.focused, 0, '无效定位清理后无残留高亮')
    await shot('contribution-invalid-cleared')

    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome 1440×1080：问题类型在列表筛选与详情正确显示；owner 点击开始处理进入处理中并持久化；验收条件先真实勾选一条，随后新增/改文/上移/移除，前端空值校验提示且不改 API，保存后保留已完成勾选、新条件为待验证、移除项消失、刷新后顺序与状态持久化；viewer 无管理/开始/勾选入口且点击行不改状态；成员工作台待确认行显示事项编号并直达贡献记录，目标卡片 is-focused + aria-current 且滚动到视口内；无效 contribution 自动清理 query 且无残留高亮。截图 ${path.join(shotsDir, `issue-acceptance-${STAMP}-*.png`)}`)
  })

  try { cdp?.close?.() } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
