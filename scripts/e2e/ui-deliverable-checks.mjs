// FR-17 成果附件真实浏览器全流程：owner 上传/校验/下载/版本历史，member 追加版本，
// viewer 只读仍可下载，归档后隐藏上传但保留 download 入口。由 verify-e2e 的本地真实栈调用。
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import {
  Cdp, ROOT, S, api, archiveWithCloseout, ctx, evalJs, findChrome, getFreePort, launchChrome, makeSession,
  runCheck, stopChild,
} from './harness.mjs'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const STAMP = String(Date.now()).slice(-6)
const PASSWORD = 'Deliverable@12345'
const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

function parseJsonSafe(text) {
  try { return text ? JSON.parse(text) : null } catch { return null }
}

async function waitDownloaded(dir, expectedName, timeoutMs = 12000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const names = existsSync(dir) ? readdirSync(dir) : []
    if (names.some((name) => name.endsWith('.crdownload'))) {
      await delay(120)
      continue
    }
    const exact = names.find((name) => name === expectedName)
    if (exact) return exact
    await delay(120)
  }
  return null
}

export async function runDeliverableUiChecks() {
  const webBase = String(S.webBase ?? '').replace(/\/+$/, '')
  const apiBase = String(ctx.apiBase ?? '').replace(/\/+$/, '')
  if (!webBase || !apiBase) {
    runCheck(G, 'UI-DELIVERABLE', 'FR-17 成果附件浏览器全流程', async (c) => {
      c.fail('缺少 webBase/apiBase')
    })
    return
  }
  const chromePath = findChrome()
  if (!chromePath) {
    runCheck(G, 'UI-DELIVERABLE', 'FR-17 成果附件浏览器全流程', async (c) => {
      c.fail('未找到 Chrome/Edge，可通过 CHROME_PATH 指定')
    })
    return
  }

  const shotsDir = path.join(ROOT, '.runtime', 'shots')
  // 上传夹具、下载回归与 Chrome 配置只放在 gitignore 的 .runtime 下，不能污染仓库根目录。
  const scratch = path.join(ROOT, '.runtime', 'deliverable-ui')
  const uploadDir = path.join(scratch, 'uploads')
  const downloadDir = path.join(scratch, 'downloads')
  mkdirSync(shotsDir, { recursive: true })
  mkdirSync(uploadDir, { recursive: true })
  rmSync(downloadDir, { recursive: true, force: true })
  mkdirSync(downloadDir, { recursive: true })

  const owner = makeSession('ui-df-owner')
  const member = makeSession('ui-df-member')
  const viewer = makeSession('ui-df-viewer')
  const fx = {}
  let chrome = null
  let cdp = null
  let navSeq = 0
  let errors = []

  await runCheck(G, 'UI-DELIVERABLE', 'FR-17 成果附件浏览器全流程：上传校验/版本历史/下载/角色只读/归档', async (c) => {
    // ---------- API 夹具 ----------
    const register = async (session, key, label) => {
      const res = await api(session, 'POST', '/auth/register', {
        username: `dfui_${key}_${STAMP}`, name: label, password: PASSWORD, email: `dfui_${key}_${STAMP}@e2e.local`,
      })
      if (res.status !== 201) throw new Error(`注册 ${key} 失败 HTTP ${res.status} ${res.text.slice(0, 200)}`)
      return res.json.user
    }
    const ownerUser = await register(owner, 'o', `附件负责人-${STAMP}`)
    const memberUser = await register(member, 'm', `附件成员-${STAMP}`)
    const viewerUser = await register(viewer, 'v', `附件访客-${STAMP}`)
    fx.ownerName = ownerUser.name
    fx.memberName = memberUser.name
    const projectRes = await api(owner, 'POST', '/projects', {
      name: `成果附件界面-${STAMP}`, goal: '验证真实成果文件上传、版本下载与只读边界', key: `UF${STAMP}`,
    })
    if (projectRes.status !== 201) throw new Error(`创建项目失败 ${projectRes.status} ${projectRes.text.slice(0, 200)}`)
    fx.pid = projectRes.json.id
    fx.key = `UF${STAMP}`
    for (const [user, role] of [[memberUser, 'member'], [viewerUser, 'viewer']]) {
      const r = await api(owner, 'POST', `/projects/${fx.pid}/members`, { userId: user.id, role })
      if (r.status !== 201) throw new Error(`添加 ${role} 失败 ${r.status} ${r.text.slice(0, 200)}`)
    }
    const stages = await api(owner, 'GET', `/projects/${fx.pid}/stages`)
    fx.stageId = stages.json?.items?.[0]?.id
    if (!fx.stageId) throw new Error('项目没有默认阶段')
    fx.title = `成果文件上传验收-${STAMP}`
    const itemRes = await api(owner, 'POST', '/items', {
      projectId: fx.pid, stageId: fx.stageId, type: 'task', title: fx.title, ownerId: ownerUser.id,
      description: '验证接口与界面验收所需的真实交付文件', acceptance: [{ text: '成果附件完整且可下载' }],
    })
    if (itemRes.status !== 201) throw new Error(`创建事项失败 ${itemRes.status} ${itemRes.text.slice(0, 200)}`)
    fx.item = itemRes.json
    const doing = await api(owner, 'PATCH', `/items/${fx.item.id}`, { status: 'doing' })
    if (doing.status !== 200) throw new Error(`推进 doing 失败 ${doing.status} ${doing.text.slice(0, 200)}`)
    const legacy = await api(owner, 'POST', `/items/${fx.item.id}/deliverables`, {
      name: '旧版仅元数据交付说明.md', version: 'v0-meta', status: 'submitted',
    })
    if (legacy.status !== 201) throw new Error(`旧 JSON 交付物失败 ${legacy.status} ${legacy.text.slice(0, 200)}`)
    fx.legacyId = legacy.json.id

    // ---------- 启动真实无头 Chrome ----------
    const debugPort = await getFreePort()
    chrome = await launchChrome(debugPort, path.join(scratch, `chrome-${STAMP}`))
    cdp = await Cdp.connect(debugPort)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('DOM.enable')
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
    try {
      await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    } catch {
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true })
    }
    const js = (expr) => evalJs(cdp, expr)
    const text = (selector) => js(`document.querySelector(${JSON.stringify(selector)})?.innerText?.replace(/\\s+/g, ' ').trim() || ''`)
    const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`)
    const count = (selector) => js(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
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
      await delay(160)
      const png = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const file = path.join(shotsDir, `deliverable-${STAMP}-${name}.png`)
      writeFileSync(file, Buffer.from(png.data, 'base64'))
      return file
    }
    async function setInput(selector, value) {
      return js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (!el) return 'missing';
        const proto=el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`)
    }
    async function selectFile(filePath) {
      const evaluated = await cdp.send('Runtime.evaluate', { expression: "document.querySelector('#deliver-file-input')", returnByValue: false })
      const objectId = evaluated.result?.objectId
      if (!objectId) return false
      await cdp.send('DOM.setFileInputFiles', { files: [filePath], objectId })
      return true
    }
    const nav = async (hash) => {
      await cdp.send('Page.navigate', { url: `${webBase}/?ui=deliverable-${STAMP}-${++navSeq}${hash}` })
      await delay(450)
    }
    async function loginByForm(username) {
      await cdp.send('Network.clearBrowserCookies')
      await nav('#/login')
      if (!(await waitFor(`!!document.querySelector('#username') && !!document.querySelector('#pwd')`))) throw new Error('登录页未渲染')
      await setInput('#username', username)
      await setInput('#pwd', PASSWORD)
      await js(`document.querySelector('button.submit')?.click(); true`)
      if (!(await waitFor(`location.hash.startsWith('#/workbench') && !!document.querySelector('h1.page-title')`, 15000))) {
        throw new Error(`登录失败：${await js('location.hash')}`)
      }
    }
    const setSessionCookie = async (session) => {
      const value = String(session.cookie || '').replace(/^hesio_session=/, '').split(';')[0]
      if (!value) throw new Error('会话未携带 hesio_session')
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.setCookie', { name: 'hesio_session', value, url: webBase + '/', httpOnly: true, sameSite: 'Lax' })
    }
    const openItem = async () => {
      await nav(`#/item/${fx.item.id}`)
      return waitFor(`!!document.querySelector('.page.detail') && document.body.innerText.includes(${JSON.stringify(fx.title)})`)
    }
    const clickSubmitButton = () => js(`(() => { const b=[...document.querySelectorAll('.page.detail button')].find(el => el.innerText.trim() === '提交成果' && !el.disabled); if (!b) return false; b.click(); return true })()`)

    // ---------- owner：打开详情、旧元数据兼容、打开弹层 ----------
    await loginByForm(`dfui_o_${STAMP}`)
    if (!(await openItem())) throw new Error(`事项详情未渲染：${await text('h1')}`)
    const legacyRowSel = `.dl-row[data-deliverable-id="${fx.legacyId}"]`
    c.ok(await exists(legacyRowSel), '详情交付成果区展示旧元数据交付物')
    c.ok((await text(legacyRowSel)).includes('旧版仅元数据交付说明.md') && (await text(legacyRowSel)).includes('仅元数据记录，无附件文件'), '旧交付物明确标注仅元数据无附件')
    c.ok((await count(`${legacyRowSel} [data-action="download-deliverable"]`)) === 0, '旧元数据交付物不冒充可下载附件')
    c.ok(await clickSubmitButton(), 'owner 可点击「提交成果」打开弹层')
    c.ok(await waitFor(`!!document.querySelector('.modal')`), '提交交付成果弹层已打开')
    c.eq(await text('.modal .mo-head h3'), '提交交付成果', '弹层标题')
    c.eq(await js(`document.querySelector('.modal input[type="file"]')?.id || ''`), 'deliver-file-input', '弹层含真实 file 选择控件')
    c.ok((await text('.modal')).includes('不超过 20 MB') && (await text('.modal')).includes('项目 JSON 导出与普通备份只保留附件登记信息；含附件备份包（ZIP）可携带文件本体'), '弹层明示 20 MB 限制与 JSON 备份/含附件 ZIP 备份的边界')
    c.eq(await js(`document.querySelector('.modal [data-field="deliver-version"]')?.value || ''`), 'v2', '旧交付物计数后自动版本为 v2')
    c.ok((await js(`document.querySelector('.modal [data-field="deliver-version"]')?.disabled`)) === true, '版本字段由服务端决定并禁用编辑')
    c.eq(await count('.modal .mo-body input.field:not([data-field="deliver-version"]):not([type="file"])'), 1, '弹层只保留成果名称一个普通输入，不保留手填大小字段')
    c.eq(await count('.modal .mo-body input[type="number"]'), 0, '弹层无数字大小输入')

    await click('.modal .mo-foot .btn--primary')
    c.ok(await waitFor(`(document.querySelector('.modal .form-error')?.innerText || '').includes('请填写成果名称')`), '未填写成果名称时前端校验提示')
    c.ok(await exists('.modal'), '本地校验失败弹层保持打开')
    await click('.modal .mo-foot .btn--primary')
    await delay(400)

    // ---------- owner：选择真实文件（CDP 文件选择），上传，列表刷新 ----------
    const firstBytes = Buffer.from(`Hesio 第一版成果报告 ${STAMP}\r\n真实文件字节与中文内容\r\n`, 'utf8')
    const firstName = `成果报告-${STAMP}.txt`
    const firstPath = path.join(uploadDir, firstName)
    writeFileSync(firstPath, firstBytes)
    fx.firstName = firstName
    fx.firstSize = firstBytes.length
    fx.firstBytes = firstBytes
    c.ok(await selectFile(firstPath), '通过 CDP 向真实 file input 选择文件')
    c.ok(await waitFor(`document.querySelector('.deliver-file-hint')?.innerText.includes(${JSON.stringify(firstName)})`), '选中后展示真实文件名和大小提示')
    c.eq(await js(`document.querySelector('.modal [data-field="deliver-name"]')?.value || ''`),
      firstName, '成果名称空时自动以真实文件名预填')
    c.ok((await text('.modal .deliver-file-hint')).includes(`${firstBytes.length} B`), '文件选择提示显示精确字节数')
    await setInput('.modal [data-field="deliver-name"]', `登录修复成果包-${STAMP}`)
    await setInput('.modal [data-field="deliver-notes"]', '第一版真实附件，旧版本不可覆盖')
    await click('.modal .mo-foot .btn--primary')
    c.ok(await waitFor(`!document.querySelector('.modal') && location.hash.includes('${fx.item.id}') && [...document.querySelectorAll('.file-row')].some(r => (r.querySelector('.file-attach-name')?.innerText || '').includes(${JSON.stringify(firstName)}))`, 15000), `上传成功后关闭弹层并展示真实附件：${await text('.page.detail .page-title')}`)
    const filesShot = await shot('files-uploaded')
    c.eq(await count('.file-row'), 2, '资料页保留旧元数据行并新增上传版本')
    const uploadedRow = await js(`(() => { const row=[...document.querySelectorAll('.file-row')].find(r => (r.querySelector('.file-attach-name')?.innerText || '').includes(${JSON.stringify(firstName)})); if (!row) return null; return { id: row.dataset.deliverableId, text: (row.innerText || '').replace(/\\s+/g, ' ').trim(), version: row.querySelector('.file-kind')?.innerText?.trim(), downloadLabel: row.querySelector('[data-action="download-deliverable"]')?.innerText?.trim() } })()`)
    c.ok(Boolean(uploadedRow?.id?.startsWith('dlv')), '新版本行有真实交付物 id')
    fx.firstId = uploadedRow?.id || ''
    c.ok(uploadedRow?.version === 'v2' && uploadedRow?.downloadLabel === '下载附件', '资料页新版本显示 v2 与「下载附件」入口')
    c.ok((uploadedRow?.text || '').includes(`登录修复成果包-${STAMP}`) && (uploadedRow?.text || '').includes(firstName) && (uploadedRow?.text || '').includes(`${firstBytes.length} B`), '资料页显示成果名、原始文件名与精确大小')
    c.ok((uploadedRow?.text || '').includes(fx.ownerName) && (uploadedRow?.text || '').includes('待验收'), '资料页显示上传人与待验收状态')
    c.ok((await text(legacyRowSel)).includes('仅元数据记录，无附件文件'), '上传新版不改写旧元数据交付物')
    c.ok((await js('document.documentElement.scrollWidth')) <= 1441, '资料页 1440px 无横向溢出')
    c.ok(await exists('.file-row .file-attach-name'), '真实附件信息在资料页立即可见')

    // ---------- owner：通过界面按钮下载并校验字节 ----------
    c.ok(await click(`.file-row[data-deliverable-id="${fx.firstId}"] [data-action="download-deliverable"]`), '点击已上传版本的「下载附件」')
    const firstDownloaded = await waitDownloaded(downloadDir, firstName)
    c.eq(firstDownloaded, firstName, '浏览器以服务端 Content-Disposition 的原始中文文件名下载')
    if (firstDownloaded) {
      const saved = readFileSync(path.join(downloadDir, firstDownloaded))
      c.ok(saved.equals(firstBytes), '真实浏览器下载文件字节与上传文件一致')
    }
    c.ok(await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => t.textContent.includes('已开始下载') && t.textContent.includes(${JSON.stringify(firstName)}))`), '点击下载后出现成功反馈')

    // ---------- member：同名新文件追加版本 v3，旧版仍为原字节 ----------
    await setSessionCookie(member)
    if (!(await openItem())) throw new Error('member 打开事项详情失败')
    c.ok(await exists('.dl-row [data-action="download-deliverable"]'), 'member 在概览页可见下载附件入口')
    c.ok(await clickSubmitButton(), 'member 可打开提交成果弹层')
    c.ok(await waitFor(`!!document.querySelector('.modal')`), 'member 上传弹层打开')
    c.eq(await js(`document.querySelector('.modal [data-field="deliver-version"]')?.value || ''`), 'v3', '已有两个交付物后自动版本 v3')
    const secondBytes = Buffer.from(`Hesio 第二版成果补充 ${STAMP}\n新版本不覆盖旧版本\n`, 'utf8')
    const secondPath = path.join(uploadDir, `成果报告-${STAMP}-修订.txt`)
    writeFileSync(secondPath, secondBytes)
    c.ok(await selectFile(secondPath), 'member 选择第二份真实文件')
    c.ok(await waitFor(`document.querySelector('.deliver-file-hint')?.innerText.includes('修订.txt')`), 'member 弹层显示第二份文件')
    await setInput('.modal [data-field="deliver-name"]', '修订版成果包')
    await click('.modal .mo-foot .btn--primary')
    c.ok(await waitFor(`!document.querySelector('.modal') && [...document.querySelectorAll('.file-row')].some(r => (r.querySelector('.file-attach-name')?.innerText || '').includes('修订.txt'))`, 15000), 'member 追加版本成功并刷新列表')
    c.eq(await count('.file-row'), 3, '资料页并存 3 个版本（旧元数据 + v2 + v3）')
    const memberRows = await js(`[...document.querySelectorAll('.file-row')].map(r => ({ id:r.dataset.deliverableId, text:(r.innerText||'').replace(/\\s+/g,' ').trim(), ver:r.querySelector('.file-kind')?.innerText?.trim() }))`)
    c.ok(memberRows.find((r) => r.id === fx.firstId)?.ver === 'v2' && memberRows.some((r) => r.ver === 'v3' && r.text.includes('修订版成果包') && r.text.includes(fx.memberName)), 'member 新版 v3 与 owner v2 历史并存')
    const memberShot = await shot('member-v3')

    // ---------- 第 6 轮：设置页含附件 ZIP 备份包的只读边界、真实下载与界面恢复 ----------
    await nav(`#/settings?project=${fx.pid}`)
    c.ok(await waitFor(`!!document.querySelector('#data-project') && document.querySelector('#data-project').value === ${JSON.stringify(fx.pid)}`), 'member 打开设置页并加载已选项目的数据导出面板')
    c.ok(await exists('.data-backup-package'), '设置页出现「下载含附件备份包（ZIP）」按钮')
    c.eq(await text('.data-backup-package'), '下载含附件备份包（ZIP）', '含附件备份包按钮文案明确 ZIP 格式')
    c.eq(await js(`document.querySelector('.data-backup-package')?.disabled`), true, 'member 的含附件备份包按钮禁用')
    c.eq(await js(`document.querySelector('.data-backup-package')?.getAttribute('title') || ''`), '仅项目负责人可下载含附件备份包', 'member 按钮 title 提示仅项目负责人可下载')
    c.ok((await text('.data-hint')).includes('含附件备份包仅负责人可下载'), 'member 数据范围提示仅负责人可下载含附件备份包')
    c.ok(await exists('.data-restore-package-btn') && await exists('.data-restore-package-input'), 'member 仍可看到从含附件备份包恢复的入口及隐藏 ZIP 文件控件')
    c.ok((await js(`document.querySelector('.data-restore-package-input')?.getAttribute('accept') || ''`)).includes('.zip'), '恢复包文件控件仅接收 ZIP')

    await setSessionCookie(owner)
    await nav(`#/settings?project=${fx.pid}`)
    c.ok(await waitFor(`!!document.querySelector('#data-project') && document.querySelector('#data-project').value === ${JSON.stringify(fx.pid)} && document.querySelector('.data-backup-package') && !document.querySelector('.data-backup-package').disabled`), 'owner 打开设置页且含附件备份包按钮可用')
    c.eq(await text('.data-backup-package'), '下载含附件备份包（ZIP）', 'owner 的含附件备份包按钮文案')
    c.ok((await text('.data-hint')).includes('包含成果附件本体的 ZIP 备份包'), 'owner 数据范围提示包含成果附件本体的 ZIP 备份包')
    c.eq(await text('.data-format-note'), 'JSON / CSV / ZIP · 备份 SHA-256 校验', '数据面板顶部注明 JSON / CSV / ZIP 与 SHA-256 校验')
    const dataPanelText = norm(await text('.data-panel'))
    c.ok(dataPanelText.includes('仅项目负责人可下载，包含 JSON 备份、部门承接/指派历史以及成果附件原始文件本体，并用 SHA-256 校验清单与每个附件'), '设置页说明 ZIP 包含部门历史、附件原始文件本体与 SHA-256 校验')
    c.ok(dataPanelText.includes('包文件上限 96 MB，单个附件上限 20 MB，全部附件合计上限 64 MB') && dataPanelText.includes('缺失、损坏或超出限额的附件不会被静默跳过'), '设置页诚实披露 ZIP 大小上限与缺失/损坏/超限不静默跳过')
    c.ok(dataPanelText.includes('hesio.backup.package.v1') && dataPanelText.includes('hesio.backup.v1（上限 8 MB）'), '设置页区分两种备份格式与恢复上限')
    c.ok(dataPanelText.includes('它不包含成果附件的二进制文件，只保留附件登记信息；要从备份带走可下载的成果附件，请使用含附件备份包。'), '设置页明确旧 JSON 备份不包含附件本体、附件请用 ZIP 包')
    const packageShot = await shot('backup-package-options')

    c.ok(await click('.data-backup-package'), 'owner 点击「下载含附件备份包（ZIP）」')
    const packageName = `hesio-backup-package-${fx.key}.zip`
    const downloadedPackage = await waitDownloaded(downloadDir, packageName)
    c.eq(downloadedPackage, packageName, '真实浏览器按服务端 Content-Disposition 保存含附件 ZIP 备份包')
    c.ok(await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => t.textContent.includes('含附件备份包（ZIP）已生成并下载'))`), 'ZIP 备份包下载后出现成功 toast')
    const zipBytes = downloadedPackage ? readFileSync(path.join(downloadDir, downloadedPackage)) : Buffer.alloc(0)
    c.ok(zipBytes.length > 22 && zipBytes[0] === 0x50 && zipBytes[1] === 0x4B, `下载的备份包是真实非空 ZIP（${zipBytes.length} 字节）`)
    const restorePackagePath = path.join(scratch, 'package-from-browser.zip')
    writeFileSync(restorePackagePath, zipBytes)
    c.ok(await waitFor(`!document.querySelector('.data-backup-package').disabled`), '含附件备份包下载完成后按钮恢复可用')

    const packageInput = await cdp.send('Runtime.evaluate', { expression: "document.querySelector('.data-restore-package-input')", returnByValue: false })
    const packageInputId = packageInput.result?.objectId
    c.ok(Boolean(packageInputId), '可通过真实隐藏 ZIP file input 选择备份包')
    if (packageInputId) {
      await cdp.send('DOM.setFileInputFiles', { files: [restorePackagePath], objectId: packageInputId })
      const restoreToastSeen = await waitFor(`[...document.querySelectorAll('.toast-message')].some(t => t.textContent.includes('已从含附件备份包恢复为新项目'))`, 30000)
      c.ok(restoreToastSeen, `设置页提示已从含附件备份包恢复为新项目：${await js(`[...document.querySelectorAll('.toast-message')].map(t => t.textContent).join(' | ')`)}`)
      const restoreToast = await js(`[...document.querySelectorAll('.toast-message')].map(t => t.textContent).join(' | ')`)
      c.ok(restoreToast.includes('1 个事项') && restoreToast.includes('2 个成果附件'), `恢复成功提示报告恢复的事项数量与真实成果附件数量：${restoreToast}`)
      c.ok(await waitFor(`location.hash.startsWith('#/project/') && location.hash.endsWith('/board')`, 20000), '界面恢复成功后自动跳转到新项目看板')
      const restoredHash = await js('location.hash')
      const hashMatch = /^#\/project\/([^/?]+)\/board/.exec(restoredHash)
      const newId = hashMatch ? decodeURIComponent(hashMatch[1]) : ''
      c.ok(Boolean(newId) && newId !== fx.pid, `界面恢复创建了另一个项目并跳转（${fx.pid} → ${newId}）`)
      if (newId) {
        const restoredProject = await api(owner, 'GET', `/projects/${newId}`)
        c.eq(restoredProject.status, 200, '原 owner 以映射后的成员身份读取界面恢复出的新项目')
        c.ok(restoredProject.json?.key && restoredProject.json.key !== fx.key, `界面恢复后的项目 key 已重新生成（${restoredProject.json?.key}）`)
        const restoredList = await api(owner, 'GET', `/items?project=${newId}&page=1&pageSize=100`)
        const restoredItem = (restoredList.json?.items || []).find((it) => it.title === fx.title)
        c.ok(Boolean(restoredItem) && restoredItem.id !== fx.item.id, '界面恢复保留事项标题并重映射事项 id')
        if (restoredItem) {
          const restoredDetail = await api(owner, 'GET', `/items/${restoredItem.id}`)
          const restoredDeliverables = restoredDetail.json?.deliverables || []
          c.eq(restoredDeliverables.length, 3, '界面恢复后保留旧元数据 + 两份真实附件共 3 个交付物版本')
          c.eq(restoredDeliverables.filter((d) => d.hasFile === true).length, 2, '界面恢复后两份交付物有真实附件')
          c.eq(restoredDeliverables.filter((d) => d.hasFile === false).length, 1, '界面恢复后旧元数据交付物仍无附件')
          await nav(`#/item/${restoredItem.id}`)
          c.ok(await waitFor(`!!document.querySelector('.page.detail') && document.body.innerText.includes(${JSON.stringify(fx.title)})`), '界面恢复后的详情页展示恢复后的事项')
          const restoredFilesTabClicked = await js(`(() => { const b=[...document.querySelectorAll('.d-tabs .tab')].find(el => (el.innerText || '').trim().startsWith('资料')); if (!b) return false; b.click(); return true })()`)
          c.ok(restoredFilesTabClicked, '界面恢复后的详情可切换到「资料」页')
          c.ok(await waitFor(`document.querySelector('.d-tabs .tab.is-active')?.innerText.includes('资料') && document.querySelectorAll('.file-row').length === 3`), '界面恢复后的资料页展示 3 个交付物版本')
          const restoredRowIds = await js(`[...document.querySelectorAll('.file-row')].map(r => r.dataset.deliverableId)`)
          c.ok(restoredRowIds.length === 3 && restoredRowIds.every((id) => id !== fx.firstId), '恢复后的交付物行 id 全部重映射，没有沿用原备份 ID')
          const restoredShot = await shot('package-restored-item')
          // 用独立空目录接住恢复后附件下载，避免清理 Chrome 已用过的同一目录导致保存延迟。
          const restoredDownloadDir = path.join(scratch, `restored-downloads-${STAMP}`)
          rmSync(restoredDownloadDir, { recursive: true, force: true })
          mkdirSync(restoredDownloadDir, { recursive: true })
          await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: restoredDownloadDir })
          const clickedRestoredDownload = await js(`(() => { const row=[...document.querySelectorAll('.file-row')].find(r => (r.querySelector('.file-attach-name')?.innerText || '').includes(${JSON.stringify(firstName)})); const b=row?.querySelector('[data-action="download-deliverable"]'); if (!b) return false; b.click(); return true })()`)
          c.ok(clickedRestoredDownload, '恢复后的真实附件行提供可下载入口')
          const restoredDownloaded = await waitDownloaded(restoredDownloadDir, firstName, 25000)
          c.eq(restoredDownloaded, firstName, '界面恢复后的附件仍按原始文件名下载')
          const restoredBytesMatch = Boolean(restoredDownloaded) && readFileSync(path.join(restoredDownloadDir, restoredDownloaded)).equals(firstBytes)
          if (restoredDownloaded) c.ok(restoredBytesMatch, '界面恢复后的附件下载字节与原始上传完全一致')
          c.ok((await text('.file-row')).includes('旧版仅元数据交付说明') || (await text('.page.detail')).includes('旧版仅元数据交付说明'), '界面恢复后的详情保留旧元数据交付物记录')
          c.ok(errors.length === 0, `含附件备份包界面流程未触发浏览器异常：${errors.slice(0, 3).join(' | ')}`)
          c.note(`真实 Chrome：member 备份按钮禁用；owner 在设置页下载 ${packageName}（${zipBytes.length} 字节）→ 同一 owner 通过隐藏 ZIP input 恢复为新项目 ${restoredProject.json?.key} → 自动跳转新项目看板并打开新 ID 事项详情 → 3 个交付物保留、2 个真实附件记录；恢复后附件下载=${restoredDownloaded ? '成功' : '超时未完成'}、字节一致=${restoredBytesMatch}；截图 ${packageShot}、${restoredShot}`)
        }
      }
    }

    // ---------- viewer：只读（无上传入口）但仍可下载真实附件 ----------
    rmSync(downloadDir, { recursive: true, force: true })
    mkdirSync(downloadDir, { recursive: true })
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    await setSessionCookie(viewer)
    if (!(await openItem())) throw new Error('viewer 打开事项详情失败')
    c.eq(await js(`[...document.querySelectorAll('.page.detail button')].filter(b => b.innerText.trim() === '提交成果').length`), 0, 'viewer 只读不显示提交成果入口')
    c.ok(await exists('.dl-row [data-action="download-deliverable"]'), 'viewer 仍可看到真实附件下载按钮')
    c.ok(await click(`.dl-row[data-deliverable-id="${fx.firstId}"] [data-action="download-deliverable"]`), 'viewer 点击下载真实附件')
    const viewerDownloaded = await waitDownloaded(downloadDir, firstName)
    c.eq(viewerDownloaded, firstName, 'viewer 以正确下载文件名获取附件')
    if (viewerDownloaded) c.ok(readFileSync(path.join(downloadDir, viewerDownloaded)).equals(firstBytes), 'viewer 下载字节一致')
    const viewerShot = await shot('viewer-readonly')

    // ---------- owner：归档后所有上传入口消失，但真实附件仍可下载 ----------
    const archived = await archiveWithCloseout(owner, fx.pid)
    c.eq(archived.status, 200, 'API 归档项目成功')
    await setSessionCookie(owner)
    if (!(await openItem())) throw new Error('归档后 owner 打开事项详情失败')
    c.ok((await text('.page.detail')).includes('项目已归档') || await exists('.archive-banner'), '归档项目详情显示只读提示')
    c.eq(await js(`[...document.querySelectorAll('.page.detail button')].filter(b => b.innerText.trim() === '提交成果').length`), 0, '归档后 owner 也不显示提交成果入口')
    c.ok(await exists('.dl-row [data-action="download-deliverable"]'), '归档后已存在附件的下载入口保留')
    c.eq(await count('.dl-row'), 3, '归档后仍展示三个交付物历史行')
    const archivedShot = await shot('archived-downloadonly')

    // ---------- 窄屏：真实附件行不撑破页面 ----------
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 820, height: 1000, deviceScaleFactor: 1, mobile: false })
    await delay(260)
    const narrow = await js(`({ docW: document.documentElement.scrollWidth, inner: window.innerWidth })`)
    c.ok(narrow.docW <= narrow.inner + 1, `归档详情 820px 无横向溢出：${JSON.stringify(narrow)}`)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false })

    c.ok(errors.length === 0, `浏览器未捕获异常或 console.error：${errors.slice(0, 4).join(' | ')}`)
    c.note(`真实 Chrome：owner 上传 v2（${firstBytes.length} B）→ 下载字节一致；member 追加 v3；viewer 只读下载字节一致；归档后仅保留 3 个历史版本与下载；截图 ${filesShot}、${memberShot}、${viewerShot}、${archivedShot}`)
  })

  try {
    if (cdp) cdp.close?.()
  } catch { /* ignore */ }
  if (chrome?.child) {
    try { await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
  }
}
