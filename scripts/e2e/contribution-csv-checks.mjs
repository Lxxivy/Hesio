// 第 11 轮 · 贡献复盘 CSV 表格公式中和回归（真实 HTTP + MySQL 测试实例 + 无头 Chrome + CDP）。
// 风险：复盘 CSV 包含大量成员自由填写列，RFC 4180 的引号包裹本身不能阻止 Excel/WPS 执行公式。
// 本用例让真实后端保存以 =、+、-、@ 开头的项目/成员/标题/摘要/事项/佐证/提交人/备注，再从贡献确认页真实导出并解析 CSV。
// 另对换行、逗号、双引号与 14 列结构做回归；不改变后端数据语义，只检查导出文本的第一字符。

import path from 'node:path'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { Cdp, ROOT, S, addResult, ctx, evalJs, getFreePort, launchChrome, runCheck, stopChild } from './harness.mjs'
import { csvCell, csvText } from '../../web/src/utils/csv.js'

const G = '前端渲染（headless Chrome）'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** 小巧的 RFC 4180 解析器：支持双引号转义、单元格内逗号与换行，用于验证浏览器实际下载的文件。 */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell); cell = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; i++
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

export async function runContributionCsvChecks() {
  const API = String(ctx.apiBase || '').replace(/\/+$/, '')
  const WEB = String(S.webBase || '').replace(/\/+$/, '')
  const title = 'UI-CONTRIB-CSV 贡献复盘导出公式中和：表单自由文本经真实浏览器下载后仍为 14 列文本'
  if (!API || !WEB) {
    addResult(G, 'UI-CONTRIB-CSV', title, null, '缺少 apiBase 或 webBase（未启动静态托管/API），跳过浏览器贡献 CSV 安全检查')
    return
  }
  await runCheck(G, 'UI-CONTRIB-CSV', title, async (c) => {
    const DL = path.join(ROOT, '.runtime', 'downloads-contrib-csv')
    const SHOTS = path.join(ROOT, '.runtime', 'shots')
    const PROFILE = path.join(ROOT, '.runtime', 'chrome-contrib-csv-' + process.pid)
    mkdirSync(SHOTS, { recursive: true })
    rmSync(DL, { recursive: true, force: true })
    mkdirSync(DL, { recursive: true })
    let passed = 0
    let fails = 0
    let fatal = null
    const failures = []
    function check(name, cond, extra = '') {
      if (cond) { passed += 1; return }
      fails += 1
      failures.push(name + (extra ? `（${String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 260)}）` : ''))
    }

    // 纯工具断言覆盖五类引导字符（含会被 trim 掉的制表/回车），并保留引号转义。
    for (const raw of ['=1+1', '+SUM(1,1)', '-2+3', '@SUM(1,1)', '\t=INDIRECT("A1")', '\r=CMD|calc', '普通文本 "含引号", 逗号']) {
      const expected = /^[=+\-@\t\r]/.test(raw) ? `"'${raw.replace(/"/g, '""')}"` : `"${raw.replace(/"/g, '""')}"`
      check(`csvCell 对 ${JSON.stringify(raw)} 正确加引号/中和`, csvCell(raw) === expected, csvCell(raw))
    }
    check('csvText 使用 CRLF 分行并逐格转义', csvText([['a', '=1+1'], ['b', '"c"']]) === '"a","\'=1+1"\r\n"b","""c"""', csvText([['a', '=1+1'], ['b', '"c"']]))

    const STAMP = Date.now().toString().slice(-6)
    const PASSWORD = 'demo123456'
    const PROJECT_NAME = `=项目${STAMP}`
    const OWNER_NAME = `@负责人${STAMP}`
    const MEMBER_NAME = `+成员${STAMP}`
    const TITLE_A = `-标题${STAMP},含"引号"`
    const SUMMARY_A = `@摘要${STAMP},含"引号"\n第二行`
    const ITEM_TITLE = `=事项${STAMP}`
    const EVIDENCE_LABEL = `-佐证${STAMP},含"引号"`
    const EVIDENCE_REF = `+case:${STAMP}`
    const TITLE_B = `NOTE-${STAMP}`
    const NOTE_B = `=2+3 待核实${STAMP}\n第二行`
    const HEADER = '"项目","成员","标题","摘要","来源","修订","事项","类型","事实记录数","状态","备注","佐证","提交人","更新时间"'
    const mask = (v) => v.replace(/\d{6}/g, '<STAMP>')

    function makeClient() {
      let cookie = ''
      return {
        get cookie() { return cookie },
        get sid() { return cookie.split('=')[1] || '' },
        async req(method, p, body) {
          const res = await fetch(API + p, {
            method,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
          })
          const text = await res.text()
          let json = null
          try { json = text ? JSON.parse(text) : null } catch { /* keep raw text */ }
          const setCookie = res.headers.getSetCookie?.() || []
          const sid = setCookie.find((cookieLine) => cookieLine.startsWith('hesio_session='))
          if (sid) cookie = sid.split(';')[0]
          return { status: res.status, json, text }
        },
      }
    }

    async function waitFile(prefix, timeoutMs = 12000) {
      const startedAt = Date.now()
      while (Date.now() - startedAt < timeoutMs) {
        try {
          const pending = readdirSync(DL).some((f) => f.endsWith('.crdownload'))
          const file = readdirSync(DL).find((f) => f.startsWith(prefix) && !f.endsWith('.crdownload') && statSync(path.join(DL, f)).size > 0)
          if (file && !pending) return path.join(DL, file)
        } catch { /* 下载尚未落盘 */ }
        await delay(120)
      }
      return null
    }

    let chrome = null
    let cdp = null
    try {
      // ---------- 真实后端夹具：所有恶意文本必须由 API 原样保存，导出层才中和 ----------
      const owner = makeClient()
      const member = makeClient()
      let r = await owner.req('POST', '/auth/register', { username: `csv_o_${STAMP}`, name: OWNER_NAME, password: PASSWORD })
      check('注册 owner 201 且姓名前缀 @ 原样保存', r.status === 201 && r.json?.user?.name === OWNER_NAME, r.text.slice(0, 240))
      const ownerId = r.json?.user?.id
      r = await member.req('POST', '/auth/register', { username: `csv_m_${STAMP}`, name: MEMBER_NAME, password: PASSWORD })
      check('注册 member 201 且姓名前缀 + 原样保存', r.status === 201 && r.json?.user?.name === MEMBER_NAME, r.text.slice(0, 240))
      const memberId = r.json?.user?.id
      r = await owner.req('POST', '/projects', { name: PROJECT_NAME, goal: '验证项目名、成员名和贡献证据的自由文本导出到 CSV 时的公式中和与引号/换行转义', key: `CCS${STAMP.slice(-4)}` })
      check('创建以 = 开头的项目 201', r.status === 201 && r.json?.name === PROJECT_NAME, r.text.slice(0, 300))
      const pid = r.json?.id
      r = await owner.req('POST', `/projects/${pid}/members`, { userId: memberId, role: 'member' })
      check('成员以 + 开头姓名加入项目', (r.status === 200 || r.status === 201), r.text.slice(0, 200))
      const stages = (await owner.req('GET', `/projects/${pid}/stages`)).json?.items || []
      r = await owner.req('POST', '/items', {
        projectId: pid, title: ITEM_TITLE, description: '用于贡献复盘 CSV 事项标题中和验证', type: 'task', status: 'done',
        ownerId, stageId: stages[0]?.id, acceptance: [{ text: '导出文本安全', done: true }],
      })
      check('创建以 = 开头标题的关联事项 201', r.status === 201, r.text.slice(0, 300))
      const itemId = r.json?.item?.id || r.json?.id || ''

      r = await owner.req('POST', '/contributions', {
        projectId: pid, memberId, title: TITLE_A, summary: SUMMARY_A, kinds: ['delivery'],
        itemIds: [itemId], evidence: [{ label: EVIDENCE_LABEL, ref: EVIDENCE_REF }],
      })
      check('负责人为成员提交记录 A 201（标题/摘要/事项/佐证可含逗号、引号、换行）', r.status === 201 && r.json?.title === TITLE_A && r.json?.summary === SUMMARY_A && r.json?.status === 'pending', r.text.slice(0, 400))
      r = await owner.req('POST', '/contributions', { projectId: pid, title: TITLE_B, summary: '验证备注列公式中和的普通记录', kinds: ['delivery'] })
      check('提交记录 B 201', r.status === 201, r.text.slice(0, 260))
      const idB = r.json?.id || ''
      r = await owner.req('POST', `/contributions/${idB}/dispute`, { note: NOTE_B })
      check('记录 B 异议成功，备注以 = 开头并保留换行', r.status === 200 && r.json?.status === 'disputed' && r.json?.note === NOTE_B, r.text.slice(0, 300))

      // ---------- 真实无头 Chrome：打开贡献确认页并从 DOM 点击“导出复盘” ----------
      const port = await getFreePort()
      chrome = await launchChrome(port, PROFILE)
      cdp = await Cdp.connect(port)
      await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable')
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
      const errors = []
      cdp.on((m) => {
        if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'exception'))
        if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
      })
      try {
        await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL })
      } catch {
        await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })
      }
      const js = (expr) => evalJs(cdp, expr)
      await cdp.send('Network.setCookie', { name: 'hesio_session', value: owner.sid, url: WEB + '/', httpOnly: true, sameSite: 'Lax' })
      const waitFor = async (expr, timeoutMs = 12000) => {
        const startedAt = Date.now()
        while (Date.now() - startedAt < timeoutMs) {
          try { if (await js(expr)) return true } catch { /* retry */ }
          await delay(120)
        }
        return false
      }
      await cdp.send('Page.navigate', { url: `${WEB}/?ui=contrib-csv-${STAMP}#/contribution?project=${encodeURIComponent(pid)}` })
      const loaded = await waitFor(`(() => document.querySelector('.page-title')?.textContent.trim() === '贡献确认' && !document.querySelector('.state-panel')?.textContent.includes('正在加载') && document.querySelectorAll('.item-panel').length === 2 && [...document.querySelectorAll('.page-actions button')].some((b) => b.textContent.trim() === '导出复盘' && !b.disabled))()`, 15000)
      check('贡献确认页渲染 2 条含特殊字符记录并启用导出按钮', loaded)
      if (loaded) {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(path.join(SHOTS, 'contrib-csv-01-loaded.png'), Buffer.from(shot.data, 'base64'))
      }
      const clickResult = await js(`(() => {
        const b = [...document.querySelectorAll('.page-actions button')].find((x) => x.textContent.trim() === '导出复盘');
        if (!b) return 'missing'; if (b.disabled) return 'disabled'; b.click(); return 'ok';
      })()`)
      check('点击“导出复盘”按钮成功', clickResult === 'ok', clickResult)
      const csvFile = await waitFile('贡献确认-')
      check('浏览器真实下载贡献复盘 CSV（文件名前缀保留，项目名首字符 = 不破坏下载）', Boolean(csvFile), readdirSync(DL))
      if (csvFile) {
        check('下载文件名为 贡献确认-<项目名>.csv', path.basename(csvFile) === `贡献确认-${PROJECT_NAME}.csv`, path.basename(csvFile))
        const raw = readFileSync(csvFile)
        check('CSV 以 UTF-8 BOM 开头', raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, [...raw.subarray(0, 3)])
        const textCsv = raw.toString('utf8').replace(/^\uFEFF/, '')
        const rawLines = textCsv.split('\r\n')
        check('CSV 仍为 UTF-8 BOM + 14 列原始表头，且物理换行由带引号单元格承载', rawLines[0] === HEADER && textCsv.includes('""引号""'), rawLines[0])
        const rows = parseCsv(textCsv)
        const header = rows[0]
        const aRow = rows.find((row) => row[2] === `'${TITLE_A}` || row[2] === TITLE_A)
        const bRow = rows.find((row) => row[2] === TITLE_B)
        check('RFC 4180 解析：1 行表头 + 2 条记录、每条 14 列', rows.length === 3 && rows.every((row) => row.length === 14), { rows: rows.length, widths: rows.map((row) => row.length) })
        check('CSV 记录 A 可定位且所有单元格均不以公式触发符开头', Boolean(aRow) && rows.flat().every((cell) => !/^[=+\-@\t\r]/.test(cell)), rows.flat().filter((cell) => /^[=+\-@\t\r]/.test(cell)))
        check('记录 A 的项目（=）/成员（+）/标题（-）/摘要（@）均前置单引号并保留逗号、双引号、换行', aRow?.[0] === `'${PROJECT_NAME}` && aRow?.[1] === `'${MEMBER_NAME}` && aRow?.[2] === `'${TITLE_A}` && aRow?.[3] === `'${SUMMARY_A}`, aRow?.slice(0, 4))
        check('记录 A 的事项标题（=）/佐证（-/引用 +）/提交人（@）中和正确，类型与列结构保持原语义', aRow?.[4] === '人工提交' && aRow?.[6] === `'${ITEM_TITLE}` && aRow?.[7] === '交付' && aRow?.[8] === '1' && aRow?.[9] === '待确认' && aRow?.[11] === `'${EVIDENCE_LABEL}（${EVIDENCE_REF}）` && aRow?.[12] === `'${OWNER_NAME}`, aRow?.slice(4))
        check('记录 B 的备注（=）前置单引号并保留单元格内换行，其他列仍完整', bRow?.[0] === `'${PROJECT_NAME}` && bRow?.[1] === `'${OWNER_NAME}` && bRow?.[2] === TITLE_B && bRow?.[10] === `'${NOTE_B}` && bRow?.length === 14, { row: bRow && bRow.map(mask) })
        check('CSV 字节质量：双引号按 RFC 4180 双倍转义、记录之间 CRLF', textCsv.includes(`""引号""`) && textCsv.split('\r\n\r\n').length === 1 && raw.toString('utf8').includes('\r\n"'), '')
      }
      // 只改导出文本：API 中原始内容不得被单引号污染。
      const apiRows = (await owner.req('GET', `/contributions?project=${pid}`)).json?.items || []
      const apiA = apiRows.find((row) => row.id && row.title === TITLE_A)
      const apiB = apiRows.find((row) => row.id && row.title === TITLE_B)
      check('导出中和不污染接口/页面数据：A 原文不变，B 备注原文不变', Boolean(apiA) && apiA.summary === SUMMARY_A && apiA.evidence?.[0]?.label === EVIDENCE_LABEL && apiB?.note === NOTE_B, { a: apiA && { title: apiA.title, summary: apiA.summary }, b: apiB && { note: apiB.note } })
      check('浏览器运行期无异常/console.error', errors.length === 0, errors.slice(0, 5))
    } catch (err) {
      fatal = String(err?.stack || err)
      fails += 1
      failures.push('执行中断：' + String(err?.message || err))
    } finally {
      try { cdp?.close() } catch { /* ignore */ }
      try { if (chrome?.child) await stopChild(chrome.child, 'headless Chrome') } catch { /* ignore */ }
      try { rmSync(PROFILE, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    c.ok(fatal === null, fatal ? '执行中断：' + fatal.split('\n').slice(0, 3).join(' ⏎ ') : '')
    c.ok(fails === 0, failures.slice(0, 10).join(' ｜ '))
    c.note('原子断言 ' + passed + ' 通过 / ' + fails + ' 失败；贡献复盘 CSV 下载位于 .runtime/downloads-contrib-csv，截图 contrib-csv-01-loaded.png')
  })
}
