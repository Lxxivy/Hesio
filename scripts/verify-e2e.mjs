#!/usr/bin/env node
// Hesio 端到端验证入口（t7）：临时库 + 真实服务端 + 静态站点/代理 + headless Chrome。
// 用法：node scripts/verify-e2e.mjs --local
// 退出码：0 = 全部 PASS（或仅显式 SKIP）；1 = 存在 FAIL；2 = 参数错误。

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REPORT,
  ROOT,
  SERVER_DIR,
  WEB_DIR,
  addResult,
  ctx,
  getFreePort,
  results,
  runCheck,
  runNode,
  runPnpm,
  softNotes,
  startStaticProxy,
  stopChild,
  stripAnsi,
  tail,
  waitFor,
  withDb,
} from './e2e/harness.mjs';
import { runApiChecks } from './e2e/api-checks.mjs';
import { runFlows } from './e2e/flows.mjs';
import { runUiChecks } from './e2e/ui-checks.mjs';

const USAGE = [
  'Hesio 端到端验证脚本（t7）',
  '',
  '用法：',
  '  node scripts/verify-e2e.mjs --local [选项]',
  '  node scripts/verify-e2e.mjs --api-base <url> [--web-base <url>] [选项]',
  '',
  '选项：',
  '  --local            本地模式：构建 server/web → 临时 SQLite 库 migrate+seed → 启动真实服务端（随机端口）',
  '                     → 启动静态托管 + /api 反向代理（等价 Nginx 同源部署）→ API 契约 → 四条主流程 → headless Chrome 渲染 12 路由',
  '  --api-base <url>   远程模式：对已启动的服务端（建议是一次性 seed 实例）执行 API 契约与主流程；ctx 数据会被写入',
  '  --web-base <url>   远程模式：前端站点地址（/api 需同源可访问）；提供后执行浏览器渲染检查',
  '  --skip-build       跳过 server/web 构建，复用已有 dist（仅 --local）',
  '  --skip-ui          跳过 headless Chrome 渲染检查（API 契约 + 主流程仍执行）',
  '  --with-tests       在构建前额外运行 pnpm --dir server run test（仅 --local）',
  '  --keep-temp        保留临时 SQLite 库与 Chrome 用户目录（仅 --local）',
  '  --report <file>    报告输出路径（默认 docs/design/verification.md）',
  '  --help, -h         显示本帮助',
  '',
  '环境变量：CHROME_PATH（可选，指定 Chrome/Edge 可执行文件）；CHROME_NO_SANDBOX=1（Linux root 环境加 --no-sandbox）。',
].join('\n');

function parseArgs(argv) {
  const opts = {
    local: false,
    apiBase: '',
    webBase: '',
    skipBuild: false,
    skipUi: false,
    withTests: false,
    keepTemp: false,
    report: DEFAULT_REPORT,
    help: false,
    error: '',
  };
  const needValue = (flag, index) => {
    const value = argv[index];
    if (value === undefined || value.startsWith('--')) {
      opts.error = `${flag} 需要一个参数值`;
      return '';
    }
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--local') opts.local = true;
    else if (arg === '--api-base') { opts.apiBase = needValue(arg, i + 1); i += 1; }
    else if (arg === '--web-base') { opts.webBase = needValue(arg, i + 1); i += 1; }
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--skip-ui') opts.skipUi = true;
    else if (arg === '--with-tests') opts.withTests = true;
    else if (arg === '--keep-temp') opts.keepTemp = true;
    else if (arg === '--report') { opts.report = needValue(arg, i + 1); i += 1; }
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else opts.error = `未知参数：${arg}`;
    if (opts.error) break;
  }
  if (!opts.error && !opts.help && !opts.local && !opts.apiBase) opts.error = '需要 --local，或 --api-base <url>';
  if (opts.report) opts.report = path.resolve(process.cwd(), opts.report);
  return opts;
}

class StopRun extends Error {}

function readBaseline(dbPath) {
  return withDb(dbPath, (db) => {
    const count = (table) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all().map((row) => row.name);
    return {
      tables,
      triggers,
      counts: {
        users: count('users'),
        agents: db.prepare("SELECT COUNT(*) AS c FROM users WHERE type = 'agent'").get().c,
        projects: count('projects'),
        stages: count('stages'),
        members: count('project_members'),
        items: count('items'),
        discussions: count('discussions'),
        messages: count('messages'),
        changes: count('change_requests'),
        changeItems: count('change_request_items'),
        contributions: count('contribution_rows'),
        notifications: count('notifications'),
        audit: count('audit_log'),
        delegations: count('agent_delegations'),
        sessions: count('sessions'),
        deliverables: count('item_deliverables'),
        acceptance: count('item_acceptance'),
        dependencies: count('item_dependencies'),
      },
      itemsByProject: Object.fromEntries(['hesio', 'campus', 'ds'].map((id) => [id, db.prepare('SELECT COUNT(*) AS c FROM items WHERE project_id = ?').get(id).c])),
      draftItems: db.prepare("SELECT COUNT(*) AS c FROM items WHERE status = 'draft'").get().c,
      milestoneItems: db.prepare("SELECT COUNT(*) AS c FROM items WHERE type = 'milestone'").get().c,
      auditByProject: Object.fromEntries(['hesio', 'campus', 'ds'].map((id) => [id, db.prepare('SELECT COUNT(*) AS c FROM audit_log WHERE project_id = ?').get(id).c])),
      auditNullProject: db.prepare('SELECT COUNT(*) AS c FROM audit_log WHERE project_id IS NULL').get().c,
      agentUsername: db.prepare("SELECT username FROM users WHERE type = 'agent'").get()?.username ?? null,
    };
  });
}

function renderReport(meta) {
  const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const row of results) counts[row.status] = (counts[row.status] ?? 0) + 1;
  const failures = results.filter((row) => row.status === 'FAIL');
  const exitCode = failures.length > 0 || meta.runnerError ? 1 : 0;
  const esc = (value, max = 1800) => {
    let text = String(value ?? '').replace(/\r/g, '').trim();
    if (text.length > max) text = `${text.slice(0, max)}…（已截断，完整内容见终端输出）`;
    return text.replace(/\|/g, '\\|').replace(/\n+/g, '<br>') || '—';
  };
  const groups = [...new Set(results.map((row) => row.group))];
  const lines = [];
  lines.push('# Hesio 端到端验证报告（t7）');
  lines.push('');
  lines.push('> 本文件由 `scripts/verify-e2e.mjs` 自动生成并覆盖；每次运行使用全新临时 SQLite 库（`migrate` + `seed`）与随机端口。');
  lines.push('');
  lines.push('## 结论');
  lines.push('');
  lines.push(`- 判定：**${exitCode === 0 ? '全绿（无 FAIL）' : '存在失败（见「失败明细」）'}**`);
  lines.push(`- 合计：**${results.length}** 项 —— PASS **${counts.PASS}** / FAIL **${counts.FAIL}** / SKIP **${counts.SKIP}**`);
  lines.push(`- 退出码：**${exitCode}**（0 = 无 FAIL；1 = 存在 FAIL 或运行器异常）`);
  lines.push(`- 生成时间：${meta.finishedAt}（耗时 ${(meta.durationMs / 1000).toFixed(1)} s）；运行标记：\`${meta.runTag}\``);
  lines.push(`- 运行模式：${meta.mode}`);
  lines.push('');
  lines.push('## 环境与入口');
  lines.push('');
  lines.push(`- Node：${meta.node}；pnpm：${meta.pnpm || '未知'}；平台：${meta.platform}`);
  lines.push(`- 服务端 API：${meta.apiBase || '（未启动）'}`);
  lines.push(`- 前端站点（静态托管 + /api 反代）：${meta.webBase || '（未使用）'}`);
  lines.push(`- 数据库：${meta.database}`);
  lines.push(`- 验证命令：\`node scripts/verify-e2e.mjs ${meta.commandArgs}\``);
  lines.push('');
  lines.push('## 覆盖范围与断言口径');
  lines.push('');
  lines.push('- **环境与构建**：server/web 构建（web 以 `VITE_API_MODE=live`、`VITE_API_BASE=/api` 构建真实接口模式）→ 临时库 `migrate` + `seed` 并核对种子基线 → 启动 `node server/dist/index.js` 并等待 `/api/health` → 静态托管与 `/api` 反向代理冒烟。');
  lines.push('- **API 契约（API-01～API-31）**：逐端点校验状态码与响应形状（health、登录/登出/me、项目与成员、事项列表/详情/状态机/验收/成果/阻塞/依赖/下游、讨论与转事项、通知、计划变更、贡献、搜索、审计、智能体与委派）；并校验异常路径 401/403/404/409/400、统一错误体 `{error:{code,message}}`、列表 `{total,items,page,pageSize}`、`Set-Cookie` 属性与审计表 DB 只追加触发器。');
  lines.push('- **四条主流程（FLOW-A～FLOW-D）**：全部通过真实 HTTP 会话调用 API 完成，不直接改业务表（直接 SQLite 仅用于只读基线与审计触发器负例）。');
  lines.push('  - A：chen 登录 → 看板 review 列含 HE-0166 → 详情追加交付物 v2（保留 v1）→ `PATCH status=done` 验收通过 → done 列出现/review 列移除 → 审计新增 accept(HE-0166) 与 create(deliverable v2)。');
  lines.push('  - B：chen 将讨论 ds-1 转事项 → 201 `{item,discussion}` → 新事项可按标题检索、详情可查、hesio 事项数 +1 → ds-1 回写 convertedItemId 并追加系统消息 → 重复转 409、viewer 转 403 且无副作用 → 审计含 item create 与 discussion update。');
  lines.push('  - C：chen 提交计划变更（HE-0153：stage testing→release、due 2025-11-30→2025-12-05，reviewers=[chen]）→ 非审批人 403、缺理由 400、状态仍 pending 且事项未变 → approve 200 → HE-0153 stage/due 更新 → 重复审批 409 → 审计含 change_request approve 与 item update 逐条记录 → 负责人 wang 收到通知。');
  lines.push('  - D：viewer zhao 搜索时隐藏项目内容只计入 `hiddenCount` 不返回内容（前置：ds owner zhou 创建带唯一标记的隐藏讨论作正对照；zhao 搜唯一标记 → 四个结果数组为空、hiddenCount=1；泛词搜索仅返回可见项目内容）；zhao 只读：写事项/讨论/变更 403、读隐藏项目 403、审计 403 且无副作用。');
  lines.push('- **前端渲染（headless Chrome，CDP）**：12 个 hash 路由 `/login` `/index` `/workbench` `/project/:id/board` `/project/:id/timeline` `/project/:id/graph` `/item/:id` `/discussions` `/changes` `/contribution` `/search` `/audit` 逐个整页打开（项目/事项 id 从 API 实取）；断言最终路径正确、有可读主标题 `h1`、正文已渲染、页面实际发起了预期的真实 API 调用（live 模式，无 mock 回退）；并监听 `Runtime.exceptionThrown`、`console.error`、`Log` 错误、`Network.loadingFailed`、非预期 ≥400 响应与 `window` error/unhandledrejection 事件——全部为 0 才算通过。另验证页面内真实登录（HttpOnly cookie 生效）、已登录访问 `/index` 可定位真实项目/事项入口（UI-INDEX-AUTH）与路由守卫（UI-GUARD：未登录访问 `/workbench` → `/login?redirect=/workbench`；页面内退出后 `/auth/me` → 401 且访问 `/workbench` 再次被重定向；重新登录后访问 `/contribution` 正常渲染并请求贡献数据）。');
  lines.push('- **不在本脚本范围**：真实 Nginx/systemd/HTTPS 部署与服务器连通性、公网环境、视觉像素级回归与多浏览器兼容、性能/并发压测、真实大模型接入（FR-13 仅最小实现）。');
  lines.push('');
  const statusOf = (id) => results.find((row) => row.id === id)?.status ?? '未执行';
  lines.push('## 口径裁定与偏差说明（按真实实现断言，已与队长确认）');
  lines.push('');
  lines.push('- **路由口径 `/contribution`（单数）**：以现有 router 实现为准，`/contribution` 为规范路由；任务书里的 `/contributions` 是笔误，不加别名、不改 router。12 路由清单与 UI-ROUTE-10 / UI-GUARD 均按 `/contribution` 验证（UI-GUARD 断言重新登录后访问 `/contribution` 渲染并请求 `/api/contributions?project=`）。');
  lines.push('- **未知项目不泄露存在性（API-10）**：`GET /api/projects/does-not-exist-e2e` 实测返回 403 `forbidden`（`requireProjectRole` 先按成员判定，与「非成员」返回一致），而 `docs/design/api-contract.md` §4.6 写的是 404 `not_found`。队长裁定这是有意的产品行为（防项目存在性探测），脚本断言「403 或 404 均可、错误体 code 与状态一致、message 非空、不含项目名」，实测 403 通过；契约文档该处属实现偏差（建议 t8 在契约中勘误，t7 不改他人文档）。');
  lines.push('- **种子变更的 before/after 形状（API-23）**：种子变更 CR-08/CR-09/CR-10 的 `before`/`after` 是阶段级文本快照（如 CR-09：`before.text=「11-26 → 11-28」`、`after.text=「11-28 → 11-30」`），不含 `items` 数组；`before.items`/`after.items` 的逐事项快照只在新建变更时产生。API-23 对 CR-09 只断言对象形状、text 非空、affectedItems 4 条、reviewers、pending 决策字段为空与不存在 404；`before.items`/`after.items`（含 itemId/changes/after）由 FLOW-C 对本次新建并批准的变更断言。');
  lines.push('- **`hiddenCount` 口径（API-27 / FLOW-D）**：`hiddenCount` = 不可见项目中命中关键词的事项 + 讨论（含消息）+ 变更条数之和，只给计数、不返回内容。zhou 的可见项目为 hesio(member) + ds(owner)，唯一不可见项目是 campus（其 HE-0162「内测邀请名单整理」含「内测」但不含 FLOW-D 的唯一标记词 `星河E2E-<runTag>`）；因此 zhou 搜标记词 `hiddenCount=0` 是正确行为（最初脚本期望 1 是假设错误，已按实测修正并在断言中注明依据）；zhou 搜「内测」得 `hiddenCount≥1`（API-27）。zhao（viewer，仅 hesio+campus）搜唯一标记词：四个结果数组均为空、`hiddenCount=1`（仅 ds 中由 zhou 创建的隐藏讨论）；zhao 搜「内测」：只返回 hesio/campus 可见内容（含 campus 的 HE-0162），ds 隐藏讨论只计入 `hiddenCount=1`；项目内搜索不计跨项目隐藏命中（`hiddenCount=0`）。后端 search 未发现漏算隐藏命中。');
  lines.push('- **审计列表基线（API-28 / API-29）**：API-28 运行在前序写操作（状态机负例、贡献确认/异议等）之后，此时 hesio 审计为「7 条种子 + 本次新写入」，不能写死 total=7 或最新一条 id。脚本改为：种子 7 条（aud_seed_1..7）全部存在且按 createdAt 倒序、字段/ISO8601/项目归属逐条校验、createdAt 非递增、action/actor/组合过滤自洽、分页与全量切片一致、owner-only 403、默认项目范围；触发器负例（API-29）改为动态读取 aud_seed_1 的原值（label/action/target_id/detail）和改前条数，并额外验证「本次运行新写入的最新审计行」同样不可 UPDATE，改删被拒后条数与行值完全不变。种子 7 条审计的基线由 ENV-03 在建库后、任何写操作之前直接查临时库核对（audit_log=7、hesio=7、project_id 为空 0 条）。');
  lines.push('- **事项编号前缀（FLOW-B）**：种子事项编号沿用 mock 的 `HE-####`，事项编号规则应与之一致（`HE-<4 位序号>`）。首轮验证发现讨论转事项生成的新编号为 `HES-0001`（项目 key 误为 HES），是真实缺陷（见下节 F4，修复任务 t10）；脚本保留严格断言 `/^HE-\\d{4}$/` 并校验不与 21 个种子事项编号冲突。');
  lines.push('- **验证数据隔离**：每次运行使用独立临时目录下的全新 SQLite 库（migrate + seed）、随机空闲端口启动真实 `server/dist/index.js`、临时端口静态托管 `web/dist` 并反代 `/api`，运行后清理；不触碰 `server/data/` 或任何已有数据库。');
  lines.push('');
  lines.push('## 缺陷 → 修复任务 → 复验结果');
  lines.push('');
  lines.push('t7 遵循「只记录、不改他人代码」：验证中发现的缺陷均写入本轮报告并通知对应 owner / 队长，由队长分派独立修复任务，修复后由 t7 复跑复验。');
  lines.push('');
  lines.push('| 缺陷 | 位置 | 现象与复现 | 修复任务 | 修复内容 | 复验结果（本次运行） |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  lines.push('| F1 审计页把项目列表 `{items}` 误当数组 | `web/src/views/AuditView.vue:100` | 登录后打开 `#/audit`：`projects.value = (await listProjects()) \\|\\| []` 把 `{items:[…]}` 直接当数组，computed 中 `projects.value.filter(...)` 抛 `TypeError: projects.value.filter is not a function`，页面无主标题且监听 console.error≥1。复现：t9 修复前运行 `node scripts/verify-e2e.mjs --local --skip-build` → UI-ROUTE-12 FAIL（h1=[]、console.error 含 filter is not a function）。 | **t9**（repair，owner views-detail，completed） | 改为 `projects.value = (await listProjects())?.items \\|\\| []` | **UI-ROUTE-12：' + statusOf('UI-ROUTE-12') + '**（修复后 `#/audit` 渲染 h1「操作审计与项目归档」，`GET /api/audit?page=1&pageSize=20` 200，0 运行时错误；明细见 UI-ROUTE-12 行） |');
  lines.push('| F2 贡献页两处把列表响应 `{items}` 误当数组 | `web/src/views/ContributionView.vue:122`、`:149` | 登录后打开 `#/contribution?project=hesio`：`:122` `projects.value = list \\|\\| []` 使 `projects.value.some(...)` 抛 `TypeError: …some is not a function`（路由初始 `project=hesio` 已带，仍因项目列表非数组在模板/computed 崩溃）；修复第一处后同一页 `loadRows()` 的 `rows.value = list \\|\\| []` 仍会把 `listContributions()` 的 `{items}` 当数组导致 `rows.some is not a function`（t9 复验时发现并一并修复）。复现：t9 修复前 `node scripts/verify-e2e.mjs --local --skip-build` → UI-ROUTE-10 FAIL、UI-GUARD 的重新登录后 `/contribution` 步骤 FAIL（h1=[]、console.error 含 some is not a function）。 | **t9**（repair，owner views-detail，completed） | `projects.value = list?.items \\|\\| []`；`rows.value = list?.items \\|\\| []`（贡献行数据源同样返回 `{items}`） | **UI-ROUTE-10：' + statusOf('UI-ROUTE-10') + '；UI-GUARD：' + statusOf('UI-GUARD') + '**（修复后 `#/contribution?project=hesio` 渲染 h1「贡献确认」、请求 `/api/contributions?project=…` 200、0 运行时错误；明细见对应行） |');
  lines.push('| F3 原型索引页把项目列表 `{items}` 误当数组 | `web/src/views/ProtoIndexView.vue:45-46` | 已登录访问 `#/index`：`const projects = (await listProjects()) \\|\\| []; const first = projects.find(...)` 抛 `TypeError: projects.find is not a function`，被 catch 成「项目定位失败」提示，无法生成真实项目/事项入口。复现：t9 修复前 `node scripts/verify-e2e.mjs --local --skip-build` → UI-INDEX-AUTH FAIL（页面含「项目定位失败」、无 `/project/<id>/board` 入口、console.error≥1）。 | **t9**（repair，owner views-detail，completed） | 改为 `const projects = (await listProjects())?.items \\|\\| []` | **UI-INDEX-AUTH：' + statusOf('UI-INDEX-AUTH') + '**（修复后已登录 `/index` 无「项目定位失败」，页面链接含 `#/project/hesio/board` 等真实入口，`GET /api/projects` 200 并继续请求 `/api/projects/hesio/items?pageSize=1` 200，0 运行时错误；明细见 UI-INDEX-AUTH 行） |');
  lines.push('| F4 讨论转事项生成的新事项编号前缀错误（`HES-0001`） | `server/src/db/seed.ts` 的 `PROJECT_KEYS.hesio`（原 “HES”）→ 事项编号生成 | 讨论 `ds-1` 转事项返回的新事项编号为 `HES-0001`，与项目既有事项编号 `HE-####`（21 条种子）及 UI/契约中的 `HE-xxxx` 不一致。复现：t10 修复前 `node scripts/verify-e2e.mjs --local` → FLOW-B FAIL「新事项编号格式 HE-xxxx：HES-0001 不匹配 /^HE-\\d{4}$/」（其余转事项链路均正常）。 | **t10**（repair，owner backend-domain，completed） | `PROJECT_KEYS.hesio` 由 “HES” 改为 “HE”，并同步相关服务端测试断言 | **FLOW-B：' + statusOf('FLOW-B') + '**（明细见 FLOW-B 行：新事项编号、可按标题检索、讨论回写、审计、重复转 409 等全部断言） |');
  lines.push('');
  lines.push('> 说明：API-10 的「未知项目 403 vs 契约 404」不是待修缺陷，而是队长裁定接受的有意行为（不泄露项目存在性），已在上一节记录；其为 `docs/design/api-contract.md` §4.6 的实现偏差，建议文档勘误。');
  lines.push('');
  lines.push('### 已知限制');
  lines.push('');
  lines.push('- **campus 演示项目不与 hesio 共用 `HE` 前缀**：依据 `server/src/db/seed.ts`（`PROJECT_KEYS`）与数据库 `projects.project_key UNIQUE` 约束，`campus` 无法与 `hesio` 同用 `HE`；其唯一 seed 事项保留历史编号 `HE-0162`，在 campus 下新建事项编号为 `CAMP-####`（本轮 FLOW-B 的编号一致性断言只针对主项目 hesio 的新事项 `HE-<4 位序号>`）。这是演示数据的历史遗留，不影响主项目 Hesio 的编号一致性。');
  lines.push('- **其余范围外事项**：真实 Nginx/systemd/HTTPS 部署与远程服务器连通性、FR-13 接入外部大模型、多浏览器/移动端视觉回归、并发性能压测均不在 t7 范围内（见上节「不在本脚本范围」）。');
  lines.push('');
  lines.push('## 结果明细（PASS/FAIL 表）');
  lines.push('');
  lines.push('| 编号 | 分组 | 检查项 | 结果 | 证据 / 说明 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const row of results) {
    lines.push(`| ${esc(row.id, 80)} | ${esc(row.group, 80)} | ${esc(row.title, 300)} | ${row.status} | ${esc(row.detail)} |`);
  }
  lines.push('');
  lines.push('按分组统计：' + groups.map((group) => {
    const rows = results.filter((row) => row.group === group);
    const p = rows.filter((row) => row.status === 'PASS').length;
    const f = rows.filter((row) => row.status === 'FAIL').length;
    const s = rows.filter((row) => row.status === 'SKIP').length;
    return `${group}：PASS ${p} / FAIL ${f} / SKIP ${s}`;
  }).join('；'));
  lines.push('');
  lines.push('## 失败明细（期望 / 实际 / 复现）');
  lines.push('');
  if (failures.length === 0 && !meta.runnerError) {
    lines.push('无失败项。');
  } else {
    if (meta.runnerError) {
      lines.push('### 运行器异常');
      lines.push('');
      lines.push('```text');
      lines.push(String(meta.runnerError));
      lines.push('```');
      lines.push('');
    }
    for (const row of failures) {
      lines.push(`### ${row.id} ${row.title}`);
      lines.push('');
      lines.push(`- 分组：${row.group}`);
      lines.push(`- 期望：该检查项内全部断言成立（见证据中的「期望 …，实际 …」）。`);
      lines.push('- 实际 / 证据：');
      lines.push('');
      for (const part of String(row.detail).split(/\n+/)) lines.push(`  - ${part}`);
      lines.push('');
      lines.push('- 复现：重新运行 `node scripts/verify-e2e.mjs ' + meta.commandArgs + '`；或在本地模式下加 `--keep-temp` 保留临时库与 Chrome 用户目录后，按编号定位脚本中的断言（`scripts/e2e/` 下按编号 grep 即可）。');
      lines.push('');
    }
  }
  lines.push('## 运行观察与备注');
  lines.push('');
  const notes = softNotes.filter((line) => line && !line.startsWith('已停止子进程'));
  if (notes.length === 0) lines.push('- 无额外观察。');
  else for (const line of notes) lines.push(`- ${line}`);
  lines.push('');
  lines.push('## 复现命令');
  lines.push('');
  lines.push('```powershell');
  lines.push('# 完整端到端（构建 + 临时库 migrate/seed + 真实服务端 + API 契约 + 四条主流程 + headless Chrome 12 路由）');
  lines.push('node scripts/verify-e2e.mjs --local');
  lines.push('');
  lines.push('# 回归测试与前端构建');
  lines.push('pnpm --dir server run test');
  lines.push('pnpm --dir web run build');
  lines.push('```');
  lines.push('');
  lines.push('脚本结构：`scripts/verify-e2e.mjs`（入口/环境/报告）、`scripts/e2e/harness.mjs`（断言登记、HTTP 会话、静态代理、CDP 驱动）、`scripts/e2e/api-checks.mjs`（API-01～API-31）、`scripts/e2e/flows.mjs`（FLOW-A～FLOW-D）、`scripts/e2e/ui-checks.mjs`（UI-ROUTE-01～12 / UI-LOGIN / UI-GUARD）。');
  lines.push('');
  return { markdown: lines.join('\n'), exitCode, counts, failures: failures.length };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (opts.error) {
    console.error(opts.error);
    console.error('');
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (opts.local && (opts.apiBase || opts.webBase)) {
    console.warn('[warn] --local 已指定，忽略 --api-base/--web-base（本地模式自起服务端与静态代理）');
    opts.apiBase = '';
    opts.webBase = '';
  }
  const started = new Date();
  opts.startedAt = started;
  opts.runTag = `${started.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
  ctx.opts = opts;

  const meta = {
    runTag: opts.runTag,
    startedAt: started.toISOString(),
    finishedAt: '',
    durationMs: 0,
    mode: opts.local ? '本地模式（--local：临时库 + 自起服务端 + 静态托管/反代 + headless Chrome）' : '远程模式（--api-base/--web-base：外部已启动服务）',
    node: process.version,
    pnpm: '',
    platform: `${process.platform} ${os.release()}`,
    apiBase: '',
    webBase: '',
    database: '',
    commandArgs: process.argv.slice(2).join(' '),
    runnerError: '',
  };

  let serverProc = null;
  let serverLog = '';
  let proxy = null;
  let tempDir = null;
  let uiReady = false;

  try {
    try {
      const pnpmVersion = runPnpm(['--version'], { timeoutMs: 20_000 });
      meta.pnpm = stripAnsi(pnpmVersion.stdout).trim().split(/\r?\n/).pop() ?? '';
    } catch {
      meta.pnpm = '';
    }

    if (opts.local) {
      tempDir = mkdtempSync(path.join(os.tmpdir(), 'hesio-e2e-'));
      opts.tempDir = tempDir;
      const dbPath = path.join(tempDir, 'hesio-e2e.sqlite');
      opts.dbPath = dbPath;
      meta.database = opts.keepTemp ? `${dbPath}（--keep-temp 保留）` : `${dbPath}（临时库：每次运行新建，结束后清理）`;

      if (opts.withTests) {
        const tests = runPnpm(['--dir', 'server', 'run', 'test'], { timeoutMs: 300_000 });
        const passed = tests.status === 0;
        const summary = stripAnsi(`${tests.stdout}\n${tests.stderr}`).split(/\r?\n/).filter((line) => /Test Files|Tests\s+\d|passed|failed/i.test(line)).slice(-4).join(' | ');
        addResult('环境与构建', 'ENV-00', '服务端单测 pnpm --dir server run test（--with-tests）', passed, passed ? `exit 0（${tests.ms} ms）；${summary.slice(0, 300)}` : `exit ${tests.status}（${tests.ms} ms）\n${tail(`${tests.stdout}\n${tests.stderr}`, 900)}`);
      }

      let serverBuildOk = false;
      let webBuildOk = false;
      if (opts.skipBuild) {
        serverBuildOk = existsSync(path.join(SERVER_DIR, 'dist', 'index.js')) && existsSync(path.join(SERVER_DIR, 'dist', 'db', 'migrate.js')) && existsSync(path.join(SERVER_DIR, 'dist', 'db', 'seed.js'));
        webBuildOk = existsSync(path.join(WEB_DIR, 'dist', 'index.html'));
        addResult('环境与构建', 'ENV-01', '服务端构建 pnpm --dir server run build', serverBuildOk ? null : false, serverBuildOk ? '--skip-build：复用既有 server/dist（index.js、db/migrate.js、db/seed.js 存在）' : '--skip-build 但缺少 server/dist 产物（index.js / db/migrate.js / db/seed.js）');
        addResult('环境与构建', 'ENV-02', '前端构建 pnpm --dir web run build（VITE_API_MODE=live、VITE_API_BASE=/api）', webBuildOk ? null : false, webBuildOk ? '--skip-build：复用既有 web/dist（index.html 存在）' : '--skip-build 但缺少 web/dist/index.html');
      } else {
        const sb = runPnpm(['--dir', 'server', 'run', 'build'], { timeoutMs: 240_000 });
        serverBuildOk = sb.status === 0 && existsSync(path.join(SERVER_DIR, 'dist', 'index.js')) && existsSync(path.join(SERVER_DIR, 'dist', 'db', 'migrate.js')) && existsSync(path.join(SERVER_DIR, 'dist', 'db', 'seed.js'));
        addResult('环境与构建', 'ENV-01', '服务端构建 pnpm --dir server run build', serverBuildOk, serverBuildOk ? `exit 0（${sb.ms} ms）；产物 server/dist/index.js、dist/db/migrate.js、dist/db/seed.js 就绪（含迁移 SQL 拷贝）` : `exit ${sb.status}（${sb.ms} ms）\n${tail(`${sb.stdout}\n${sb.stderr}`, 900)}`);
        const wb = runPnpm(['--dir', 'web', 'run', 'build'], { timeoutMs: 240_000, env: { VITE_API_MODE: 'live', VITE_API_BASE: '/api' } });
        webBuildOk = wb.status === 0 && existsSync(path.join(WEB_DIR, 'dist', 'index.html'));
        addResult('环境与构建', 'ENV-02', '前端构建 pnpm --dir web run build（VITE_API_MODE=live、VITE_API_BASE=/api）', webBuildOk, webBuildOk ? `exit 0（${wb.ms} ms）；产物 web/dist/index.html 就绪（构建环境 VITE_API_MODE=live、VITE_API_BASE=/api）` : `exit ${wb.status}（${wb.ms} ms）\n${tail(`${wb.stdout}\n${wb.stderr}`, 900)}`);
      }
      if (!serverBuildOk) throw new StopRun('服务端构建失败或缺少 dist 产物，无法启动本地服务端，后续检查中止');

      // --- ENV-03：临时库 migrate + seed ---
      const mig = runNode(path.join(SERVER_DIR, 'dist', 'db', 'migrate.js'), [], { DATABASE_PATH: dbPath, NODE_ENV: 'test' });
      const seeded = mig.status === 0 ? runNode(path.join(SERVER_DIR, 'dist', 'db', 'seed.js'), [], { DATABASE_PATH: dbPath, NODE_ENV: 'test' }) : null;
      await runCheck('环境与构建', 'ENV-03', '临时 SQLite 库 migrate + seed（种子基线：7 用户 / 3 项目 / 24 事项 / 4 讨论 / 3 变更 / 7 审计等）', async (c) => {
        if (!c.eq(mig.status, 0, `migrate 退出码（stderr：${tail(mig.stderr, 300) || '无'}）`)) return;
        c.ok(existsSync(dbPath), '迁移后临时库文件存在');
        if (!c.eq(seeded?.status, 0, `seed 退出码（stderr：${tail(seeded?.stderr ?? '', 300) || '无'}）`)) return;
        const out = stripAnsi(`${seeded.stdout}\n${seeded.stderr}`).trim();
        c.match(out, /seed complete: users=7, projects=3, items=24, discussions=4, changeRequests=3/, 'seed 输出摘要');
        const b = readBaseline(dbPath);
        const k = b.counts;
        c.eq(k.users, 7, 'users');
        c.eq(k.agents, 1, 'type=agent 用户数');
        c.eq(b.agentUsername, 'agent', 'agent 用户名');
        c.eq(k.projects, 3, 'projects');
        c.eq(k.members, 14, 'project_members');
        c.eq(k.items, 24, 'items');
        c.eq(b.itemsByProject.hesio, 23, 'hesio 事项数');
        c.eq(b.itemsByProject.campus, 1, 'campus 事项数');
        c.eq(b.itemsByProject.ds, 0, 'ds 事项数');
        c.eq(b.milestoneItems, 3, '里程碑事项数');
        c.eq(b.draftItems, 0, 'draft 事项数（seed 无 draft，看板不展示规则由 API/UI 断言覆盖）');
        c.eq(k.discussions, 4, 'discussions');
        c.eq(k.messages, 10, 'messages');
        c.eq(k.changes, 3, 'change_requests');
        c.eq(k.contributions, 7, 'contribution_rows');
        c.eq(k.notifications, 5, 'notifications');
        c.eq(k.audit, 7, 'audit_log');
        c.eq(b.auditByProject.hesio, 7, 'hesio 审计数');
        c.eq(k.delegations, 0, 'agent_delegations');
        c.eq(k.sessions, 0, 'sessions');
        c.ok(b.tables.includes('schema_migrations'), 'schema_migrations 表存在');
        c.includes(b.triggers, 'trg_audit_log_no_update', '审计只追加触发器（禁改）');
        c.includes(b.triggers, 'trg_audit_log_no_delete', '审计只追加触发器（禁删）');
        c.note(`migrate exit 0，seed exit 0；users=${k.users}（其中 agent ${k.agents}：${b.agentUsername}）、projects=${k.projects}、stages=${k.stages}、project_members=${k.members}、items=${k.items}（hesio ${b.itemsByProject.hesio} / campus ${b.itemsByProject.campus} / ds ${b.itemsByProject.ds}；里程碑 ${b.milestoneItems}、draft ${b.draftItems}）、discussions=${k.discussions}、messages=${k.messages}、change_requests=${k.changes}、change_request_items=${k.changeItems}、contribution_rows=${k.contributions}、notifications=${k.notifications}、audit_log=${k.audit}（hesio ${b.auditByProject.hesio}、无项目 ${b.auditNullProject}）、agent_delegations=${k.delegations}、sessions=${k.sessions}、item_acceptance=${k.acceptance}、item_deliverables=${k.deliverables}、item_dependencies=${k.dependencies}；触发器：${b.triggers.filter((name) => name.startsWith('trg_audit')).join('、')}`);
      });
      if (!existsSync(dbPath) || mig.status !== 0 || seeded?.status !== 0) throw new StopRun('临时库 migrate/seed 失败，无法启动本地服务端，后续检查中止');

      // --- ENV-04：启动真实服务端（随机端口） ---
      const serverPort = await getFreePort();
      const apiOrigin = `http://127.0.0.1:${serverPort}`;
      // ctx.apiBase 供 api() 直接拼接 /auth/login 等路径，必须包含 /api 前缀；静态代理的 upstream 使用不带 /api 的 origin
      ctx.apiBase = `${apiOrigin}/api`;
      meta.apiBase = ctx.apiBase;
      const serverStartedAt = Date.now();
      serverProc = spawn(process.execPath, [path.join(SERVER_DIR, 'dist', 'index.js')], {
        cwd: SERVER_DIR,
        env: { ...process.env, DATABASE_PATH: dbPath, HOST: '127.0.0.1', PORT: String(serverPort), NODE_ENV: 'test', COOKIE_SECURE: 'false', TRUST_PROXY: 'false' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      serverProc.stdout.on('data', (chunk) => { serverLog += String(chunk); if (serverLog.length > 40_000) serverLog = serverLog.slice(-20_000); });
      serverProc.stderr.on('data', (chunk) => { serverLog += String(chunk); if (serverLog.length > 40_000) serverLog = serverLog.slice(-20_000); });
      serverProc.on('error', (error) => { serverLog += `\n[spawn error] ${error?.message ?? error}`; });
      const healthOk = await runCheck('环境与构建', 'ENV-04', `启动真实服务端 node server/dist/index.js（127.0.0.1:${serverPort}，随机端口，临时库）`, async (c) => {
        const res = await waitFor(async () => {
          if (serverProc.exitCode !== null) throw new Error(`服务端提前退出（code=${serverProc.exitCode}）：${tail(serverLog, 500)}`);
          try {
            const r = await fetch(`${ctx.apiBase}/health`, { signal: AbortSignal.timeout(1500) });
            return r.status === 200 ? r : null;
          } catch {
            return null;
          }
        }, { timeoutMs: 25_000, intervalMs: 200, label: 'GET /api/health 就绪' });
        const body = await res.json().catch(() => null);
        c.eq(res.status, 200, 'GET /api/health 状态码');
        c.eq(body?.ok, true, 'health.ok');
        c.ok(typeof body?.version === 'string' && body.version.length > 0, 'health.version 非空字符串');
        c.note(`GET /api/health → 200 ok=${body?.ok} version=${body?.version}（就绪耗时 ${Date.now() - serverStartedAt} ms，pid=${serverProc.pid}）；DB 文件 ${dbPath}；环境 DATABASE_PATH=临时库、HOST=127.0.0.1、PORT=${serverPort}、NODE_ENV=test、COOKIE_SECURE=false`);
      });
      if (!healthOk) throw new StopRun('本地服务端未能就绪，后续检查中止');

      // --- ENV-05：静态托管 + /api 反向代理 ---
      if (!opts.skipUi && webBuildOk) {
        proxy = await startStaticProxy(path.join(WEB_DIR, 'dist'), apiOrigin);
        ctx.state.webBase = proxy.url;
        meta.webBase = proxy.url;
        await runCheck('环境与构建', 'ENV-05', '静态托管 dist + /api 反向代理（等价 Nginx 同源部署）冒烟', async (c) => {
          const page = await fetch(`${proxy.url}/`);
          const html = await page.text();
          c.eq(page.status, 200, 'GET / 状态码');
          c.match(String(page.headers.get('content-type') ?? ''), /text\/html/i, 'GET / Content-Type');
          c.ok(html.includes('id="app"'), 'index.html 含 Vue 挂载点 #app');
          const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1] ?? html.match(/src="([^"]+\.js)"/)?.[1] ?? '';
          if (c.ok(Boolean(asset), 'index.html 引用入口脚本')) {
            const js = await fetch(`${proxy.url}${asset.startsWith('/') ? '' : '/'}${asset}`);
            c.eq(js.status, 200, `入口脚本 ${asset} 状态码`);
            c.match(String(js.headers.get('content-type') ?? ''), /javascript/i, '入口脚本 Content-Type');
          }
          const h = await fetch(`${proxy.url}/api/health`);
          const hj = await h.json().catch(() => null);
          c.eq(h.status, 200, '代理 GET /api/health 状态码');
          c.eq(hj?.ok, true, '代理 /api/health ok');
          c.note(`静态入口 ${proxy.url}/ → 200 text/html（含 #app）；入口脚本 ${asset} → 200；代理 ${proxy.url}/api/health → 200 ok=${hj?.ok}`);
        });
      } else if (!opts.skipUi && !webBuildOk) {
        addResult('前端渲染（headless Chrome）', 'UI-ENV', '前端构建产物可用', false, 'web build 失败或缺少 web/dist/index.html，无法启动静态托管与 headless Chrome 渲染检查');
      }
      uiReady = !opts.skipUi && webBuildOk;
    } else {
      const rawApiBase = opts.apiBase.replace(/\/+$/, '');
      // 接受 http://host:port 或 http://host:port/api 两种写法，内部统一为以 /api 结尾
      ctx.apiBase = /\/api$/.test(rawApiBase) ? rawApiBase : `${rawApiBase}/api`;
      meta.apiBase = ctx.apiBase;
      meta.database = '外部服务（未创建临时库；远程模式会写入 ctx 数据，请仅指向一次性 seed 实例）';
      if (opts.webBase) {
        ctx.state.webBase = opts.webBase.replace(/\/+$/, '');
        meta.webBase = ctx.state.webBase;
        uiReady = !opts.skipUi;
      }
    }

    // --- API 契约 ---
    await runApiChecks();
    // --- 四条主流程 ---
    await runFlows();
    // --- 前端渲染 ---
    if (opts.skipUi) {
      addResult('前端渲染（headless Chrome）', 'UI-00', '前端 12 路由渲染检查', null, '--skip-ui：按要求跳过 headless Chrome 渲染检查（API 契约与主流程已执行）');
    } else if (uiReady) {
      await runUiChecks();
    } else {
      addResult('前端渲染（headless Chrome）', 'UI-00', '前端 12 路由渲染检查', null, '未提供 --web-base（远程模式）或前端产物不可用，跳过浏览器渲染检查');
    }
  } catch (error) {
    if (error instanceof StopRun) {
      addResult('环境与构建', 'ENV-STOP', '后续检查因前置环境失败而中止', false, error.message);
    } else {
      meta.runnerError = String(error?.stack ?? error?.message ?? error);
      addResult('环境与构建', 'E2E-RUNNER', '验证脚本未预期异常', false, meta.runnerError);
    }
  } finally {
    try {
      if (proxy) await proxy.close();
    } catch {
      /* ignore */
    }
    if (serverProc) {
      try {
        await stopChild(serverProc, 'Hesio API server');
      } catch {
        /* ignore */
      }
    }
    if (serverLog && serverProc && serverProc.exitCode && serverProc.exitCode !== 0) {
      softNotes.push(`服务端进程退出码 ${serverProc.exitCode}；日志尾部：${tail(serverLog, 400).replace(/\r?\n/g, ' ⏎ ')}`);
    }
    if (tempDir) {
      if (opts.keepTemp) {
        softNotes.push(`--keep-temp：已保留临时目录 ${tempDir}（含 hesio-e2e.sqlite 与 chrome-profile）`);
        console.log(`[info] 临时目录已保留：${tempDir}`);
      } else {
        let removed = false;
        for (let attempt = 0; attempt < 4 && !removed; attempt += 1) {
          try {
            rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
            removed = true;
          } catch (cleanupError) {
            softNotes.push(`清理临时目录尝试 ${attempt + 1} 失败：${String(cleanupError?.message ?? cleanupError)}`);
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }
        if (removed) softNotes.push('临时 SQLite 库、seed 数据与 Chrome 用户目录已清理（每次运行独立临时目录）');
      }
    }
  }

  // --- 报告 ---
  const finished = new Date();
  meta.finishedAt = finished.toISOString();
  meta.durationMs = finished.getTime() - started.getTime();
  let rendered;
  try {
    rendered = renderReport(meta);
    writeFileSync(opts.report, rendered.markdown, 'utf8');
  } catch (reportError) {
    console.error(`[error] 写入验证报告失败：${reportError?.stack ?? reportError}`);
    process.exitCode = 1;
    return;
  }
  console.log('\n================ Hesio E2E 汇总 ================');
  console.log(`合计 ${results.length} 项：PASS ${rendered.counts.PASS} / FAIL ${rendered.counts.FAIL} / SKIP ${rendered.counts.SKIP}`);
  for (const row of results) {
    if (row.status === 'FAIL') console.log(`  FAIL ${row.id} ${row.title}`);
  }
  console.log(`报告：${opts.report}`);
  console.log(`退出码：${rendered.exitCode}`);
  console.log('================================================');
  process.exitCode = rendered.exitCode;
}

await main();
