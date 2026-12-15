// FR-13 AI 协作成员与委派的数据约束检查（AG-01～AG-02）：只读断言，不写入数据。
// 依赖 scripts/e2e/api-checks.mjs 的 API-33 / API-34 已执行完 FR-13 全链路。
import { ctx, runCheck } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

export async function runAgentsChecks() {
  const G = 'FR-13 数据约束'
  const db = ctx.opts.dbName
  if (!db) {
    await runCheck(G, 'AG-00', '需要数据库连接以检查 FR-13 数据约束', async (c) => c.fail('未配置测试数据库（仅 --local 模式支持）'))
    return
  }
  const q = (sql, params = []) => mysqlQuery(sql, params, { db })

  await runCheck(G, 'AG-01', '表结构与约束：project_agents 复合主键 + 访问权限 CHECK；agent_delegations 状态机 CHECK 含 completed', async (c) => {
    const cols = q("SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_agents' ORDER BY ORDINAL_POSITION").map((r) => r.name)
    c.eq(cols.join(','), 'project_id,user_id,role_title,responsibilities,capabilities,tools,access_scope,created_by,created_at,updated_at', 'project_agents 列清单');

    const pk = q("SELECT COLUMN_NAME AS name FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_agents' AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION").map((r) => r.name)
    c.eq(pk.join(','), 'project_id,user_id', 'project_agents 复合主键（project_id,user_id）')

    const checks = q(
      "SELECT tc.TABLE_NAME AS tbl, cc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause"
      + ' FROM information_schema.CHECK_CONSTRAINTS cc'
      + ' JOIN information_schema.TABLE_CONSTRAINTS tc ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME'
      + ' WHERE cc.CONSTRAINT_SCHEMA = DATABASE()',
    )
    const clauseOf = (tbl, ...needles) => checks.filter((row) => row.tbl === tbl).map((row) => String(row.clause ?? '').toLowerCase()).find((clause) => needles.every((n) => clause.includes(n))) ?? ''
    const statusClause = clauseOf('agent_delegations', 'pending', 'accepted', 'completed', 'returned')
    c.ok(Boolean(statusClause), 'agent_delegations.status CHECK 含 pending/accepted/completed/returned')
    const actionClause = clauseOf('agent_delegations', 'delegated', 'accepted', 'completed', 'returned')
    c.ok(Boolean(actionClause), 'agent_delegations.action CHECK 含 delegated/accepted/completed/returned')
    // MySQL 8.0 的 CHECK_CLAUSE 带反斜杠转义（\'）；先归一化再统计，确保 action/status 各只有一条约束（旧匿名约束已被迁移清掉，不会随重启重复堆积）
    const dlgChecks = checks.filter((row) => row.tbl === 'agent_delegations').map((row) => String(row.clause ?? '').toLowerCase().replace(/\\/g, ''))
    const actionChecks = dlgChecks.filter((clause) => clause.includes('`action`') || clause.includes(' action '))
    const statusChecks = dlgChecks.filter((clause) => clause.includes('`status`') || clause.includes(' status '))
    c.eq(actionChecks.length, 1, 'agent_delegations 仅 1 条 action CHECK（无旧约束/同名约束重复）')
    c.eq(statusChecks.length, 1, 'agent_delegations 仅 1 条 status CHECK（无旧约束/同名约束重复）')
    c.ok(actionChecks.every((clause) => clause.includes("'completed'")) && statusChecks.every((clause) => clause.includes("'completed'")), '保留的 action/status CHECK 均包含 completed 终态')
    const scopeClause = clauseOf('project_agents', 'project', 'analysis', 'readonly')
    c.ok(Boolean(scopeClause), 'project_agents.access_scope CHECK 含 project/analysis/readonly')

    const badProfiles = Number(q("SELECT COUNT(*) AS n FROM project_agents pa JOIN users u ON u.id = pa.user_id WHERE u.type <> 'agent'")[0]?.n ?? -1)
    c.eq(badProfiles, 0, '数据完整性：project_agents 只挂在 type=agent 的用户上');
    const orphanProfiles = Number(q('SELECT COUNT(*) AS n FROM project_agents pa LEFT JOIN project_members pm ON pm.project_id = pa.project_id AND pm.user_id = pa.user_id WHERE pm.user_id IS NULL')[0]?.n ?? -1)
    c.eq(orphanProfiles, 0, '数据完整性：每位已配置的 AI 成员同时是该项目成员');
    const nonAgentTargets = Number(q("SELECT COUNT(*) AS n FROM agent_delegations d JOIN users u ON u.id = d.to_agent_id WHERE u.type <> 'agent'")[0]?.n ?? -1)
    c.eq(nonAgentTargets, 0, '数据完整性：委派承接方全部为 type=agent 的用户');
    const dupActive = q("SELECT item_id, COUNT(*) AS n FROM agent_delegations WHERE status IN ('pending','accepted') GROUP BY item_id HAVING n > 1")
    c.eq(dupActive.length, 0, `数据完整性：同一事项不存在多条未结束委派（当前 ${dupActive.length} 个事项违规）`)
    c.note(`project_agents(${cols.length} 列，主键 ${pk.join('+')})；CHECK：status[${statusClause.slice(0, 140)}…]、action 含 completed、access_scope 3 取值；非 agent 配置 ${badProfiles}、孤立配置 ${orphanProfiles}、非 agent 承接 ${nonAgentTargets}、并发未结束委派 ${dupActive.length}`)
  })

  await runCheck(G, 'AG-02', '闭环后置条件：每条委派都有 create 审计，且无遗留 pending/accepted 委派', async (c) => {
    const missingAudit = Number(q(
      "SELECT COUNT(*) AS n FROM agent_delegations d LEFT JOIN audit_log a ON a.target_type = 'agent_delegation' AND a.target_id = d.id AND a.action = 'create' WHERE a.id IS NULL",
    )[0]?.n ?? -1)
    const totalDlg = Number(q('SELECT COUNT(*) AS n FROM agent_delegations')[0]?.n ?? -1)
    c.eq(totalDlg, 4, '委派记录总数 = 4（API-31 完成 1 条 + API-34 退回 2 条 + 完成 1 条）')
    c.eq(missingAudit, 0, '每条委派都有对应的 create 审计（无缺失）')
    const tally = Object.fromEntries(q('SELECT status, COUNT(*) AS n FROM agent_delegations GROUP BY status').map((r) => [r.status, Number(r.n)]))
    c.eq(tally.pending ?? 0, 0, '无遗留 pending 委派')
    c.eq(tally.accepted ?? 0, 0, '无遗留 accepted 委派')
    c.ok(Number(tally.completed ?? 0) >= 2, `已完成委派 ≥ 2（API-31 与 API-34 完成路径，实际 ${tally.completed ?? 0}）`)
    c.eq(Number(tally.returned ?? 0), 2, '已退回委派 = 2（API-34 两条退回路径）')
    const unexpected = q("SELECT id FROM agent_delegations WHERE status NOT IN ('completed','returned')").map((r) => r.id)
    c.eq(unexpected.length, 0, '所有委派最终状态只可能是 completed / returned')
    c.note(`agent_delegations 共 ${totalDlg} 条：${JSON.stringify(tally)}；缺失 create 审计 ${missingAudit} 条；未结束委派 ${unexpected.length} 条`)
  })

  await runCheck(G, 'AG-03', '成员配置唯一性：同一项目内 AI 成员姓名唯一（忽略大小写与首尾空格），每个 AI 身份只配置在一个项目', async (c) => {
    const rows = q('SELECT pa.project_id AS pid, u.name AS name FROM project_agents pa JOIN users u ON u.id = pa.user_id')
    c.ok(rows.length >= 1, `已有接入后仍保留 ≥1 条已配置成员（实际 ${rows.length}）`)
    const dups = q("SELECT pa.project_id AS pid, LOWER(TRIM(u.name)) AS nm, COUNT(*) AS n FROM project_agents pa JOIN users u ON u.id = pa.user_id GROUP BY pa.project_id, LOWER(TRIM(u.name)) HAVING n > 1").map((r) => ({ pid: r.pid ?? r.project_id, nm: r.nm ?? r.name, n: Number(r.n) }))
    c.eq(dups.length, 0, `项目内重名 AI 成员 0 组（当前 ${dups.length} 组）`)
    const sharedIdentity = q('SELECT user_id AS uid, COUNT(*) AS n FROM project_agents GROUP BY user_id HAVING n > 1').map((r) => r.uid ?? r.user_id)
    c.eq(sharedIdentity.length, 0, '同一 AI 身份未跨项目复用配置（每个项目独立成员）')
    const hesioNames = rows.filter((r) => (r.pid ?? r.project_id) === 'hesio').map((r) => String(r.name))
    c.ok(new Set(hesioNames.map((n) => n.toLowerCase())).size === hesioNames.length, `hesio 项目已配置成员姓名互不相同（${hesioNames.join(' / ')}）`)
    c.note(`project_agents ${rows.length} 条，重名组 ${dups.length}，跨项目复用身份 ${sharedIdentity.length}；唯一性在服务层 create/update 校验（同名新增/撞名改名均 400 validation_error）`)
  })
}
