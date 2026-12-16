import { api, expectError, expectStatus, makeSession, runCheck, ctx } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = '个人资料：姓名与邮箱自助更新'

function issuePaths(res) {
  return (Array.isArray(res?.json?.error?.details) ? res.json.error.details : []).map((x) => x?.path)
}

export async function runProfileChecks() {
  await runCheck(G, 'PROF-01', '仅允许修改自己的姓名和邮箱：匿名拒绝、身份字段不可改、非法格式与混合请求整体拒绝且无副作用', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const s = makeSession('profValidate')
    const username = `e2e_prof_${token}`
    const oldName = `资料校验-${suffix}`
    const oldEmail = `prof_${token}@e2e.local`
    const reg = await api(s, 'POST', '/auth/register', { username, name: oldName, password: 'Profile@12345', email: oldEmail })
    if (!expectStatus(c, reg, 201, '注册资料回归账号')) return
    const userId = reg.json?.user?.id
    if (!userId) { c.fail('注册未返回 user.id'); return }
    const original = await api(s, 'GET', '/auth/me')
    if (!expectStatus(c, original, 200, '读取原始资料')) return

    expectError(c, await api(makeSession('profAnon'), 'PATCH', '/auth/me', { name: '匿名改名' }), 401, 'unauthorized', '匿名修改个人资料被拒')

    const protectedFields = { name: '越权尝试', username: 'hacked_name', type: 'agent', shortName: '黑', avatarColor: '#000000' }
    let r = await api(s, 'PATCH', '/auth/me', protectedFields)
    if (expectError(c, r, 400, 'validation_error', '提交不可修改的身份字段被拒')) {
      const paths = issuePaths(r)
      for (const field of ['username', 'type', 'shortName', 'avatarColor']) {
        c.ok(paths.includes(field), `错误明细指出不可修改字段 ${field}`)
      }
      c.ok(!(r.json?.error?.details ?? []).some((d) => d?.path === 'name'), '合法 name 字段不产生错误明细')
    }

    const invalidCases = [
      ['空姓名', { name: '   ' }, 'name'],
      ['空对象', {}, 'profile'],
      ['姓名超过 40 字符', { name: '张'.repeat(41) }, 'name'],
      ['邮箱缺少 @', { email: 'not-an-email' }, 'email'],
      ['邮箱类型错误', { email: 42 }, 'email'],
      ['邮箱超过 255 字符', { email: `${'a'.repeat(250)}@e2e.local` }, 'email'],
    ]
    for (const [label, body, expectedPath] of invalidCases) {
      r = await api(s, 'PATCH', '/auth/me', body)
      if (expectError(c, r, 400, 'validation_error', `${label}被拒`)) {
        c.ok(issuePaths(r).includes(expectedPath), `${label}的错误 path=${expectedPath}：${issuePaths(r).join(',')}`)
      }
    }

    // 合法姓名 + 非法邮箱应整体失败（不能只写入姓名）
    r = await api(s, 'PATCH', '/auth/me', { name: `不应落库-${suffix}`, email: 'broken@' })
    if (expectError(c, r, 400, 'validation_error', '合法姓名搭配非法邮箱整体被拒')) {
      c.ok(issuePaths(r).includes('email'), '混合请求指出 email 字段错误')
    }
    const after = await api(s, 'GET', '/auth/me')
    if (expectStatus(c, after, 200, '非法请求后读取资料')) {
      c.eq(after.json?.user?.name, oldName, '失败请求未部分修改姓名')
      c.eq(after.json?.user?.email, oldEmail, '失败请求未部分修改邮箱')
      c.eq(after.json?.user?.username, username, '失败请求未修改用户名')
      c.eq(after.json?.user?.type, 'human', '失败请求未修改账号类型')
      c.eq(after.json?.user?.shortName, original.json?.user?.shortName, '失败请求未修改派生简称')
    }
    c.note(`账号 ${username}：匿名 401；不可修改身份字段被拒；空/超长/非法邮箱等 ${invalidCases.length} 组校验及混合请求原子拒绝，资料保持原值`)
  })

  await runCheck(G, 'PROF-02', '更新姓名/邮箱后简称、登录凭据与审计同步，邮箱冲突/清空/无变化及会话保持符合预期', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const s = makeSession('profUpdate')
    const sibling = makeSession('profSibling')
    const newEmailLogin = makeSession('profNewEmailLogin')
    const b = makeSession('profOther')
    const username = `e2e_prof2_${token}`
    const password = 'Profile@12345'
    const oldName = `资料更新-${suffix}`
    const oldEmail = `prof2_${token}@e2e.local`
    const newName = `新姓名-${suffix}`
    const newEmail = `prof2_new_${token}@e2e.local`
    const otherEmail = `prof2_other_${token}@e2e.local`
    let r = await api(s, 'POST', '/auth/register', { username, name: oldName, password, email: oldEmail })
    if (!expectStatus(c, r, 201, '注册资料更新账号')) return
    const userId = r.json?.user?.id
    const oldColor = r.json?.user?.avatarColor
    const oldCreatedAt = r.json?.user?.createdAt
    if (!userId) { c.fail('注册未返回 user.id'); return }
    if (!expectStatus(c, await api(b, 'POST', '/auth/register', { username: `e2e_prof2b_${token}`, name: `资料冲突-${suffix}`, password, email: otherEmail }), 201, '注册另一账号用于邮箱冲突验证')) return
    if (!expectStatus(c, await api(sibling, 'POST', '/auth/login', { username, password }), 200, '更新前建立第二个登录设备')) return

    const db = ctx.opts?.dbName
    const readDb = () => (db ? mysqlQuery("SELECT username, name, short_name, email, avatar_color, password_hash, type, updated_at FROM users WHERE id = ?", [userId], { db })[0] : null)
    const beforeDb = readDb()
    const auditSql = "SELECT action, target_type, target_label, actor_id, actor_name, detail, ip FROM audit_log WHERE actor_id = ? AND target_type = 'user' AND action = 'update'"
    const auditBefore = db ? mysqlQuery(auditSql, [userId], { db }).length : 0

    // 前后空白被裁剪；更新姓名同步 short_name，并更新邮箱
    r = await api(s, 'PATCH', '/auth/me', { name: `  ${newName}  `, email: `  ${newEmail}  ` })
    if (!expectStatus(c, r, 200, '更新姓名和邮箱')) return
    const u = r.json?.user || {}
    c.eq(u.id, userId, '资料更新不改变用户 id')
    c.eq(u.name, newName, '姓名按 trim 后的值保存并返回')
    c.eq(u.email, newEmail, '邮箱按 trim 后的值保存并返回')
    c.eq(u.shortName, newName.slice(0, 1).toUpperCase(), '姓名更新同步派生 shortName（首个 UTF-16 字符大写）')
    c.eq(u.username, username, '更新资料不改用户名')
    c.eq(u.type, 'human', '更新资料不改账号类型')
    c.eq(u.avatarColor, oldColor, '更新资料保留头像颜色')
    c.eq(u.createdAt, oldCreatedAt, '更新资料保留创建时间')
    c.ok(!Object.keys(u).some((k) => /password|token|hash/i.test(k)), '返回的 user DTO 不含密码或令牌字段')
    const fresh = await api(s, 'GET', '/auth/me')
    c.eq(fresh.json?.user?.name, newName, 'GET /auth/me 反映新姓名')
    c.eq(fresh.json?.user?.email, newEmail, 'GET /auth/me 反映新邮箱')
    c.eq(fresh.json?.user?.shortName, u.shortName, 'GET /auth/me 反映新简称')

    const afterDb = readDb()
    if (afterDb) {
      c.eq(afterDb.name, newName, '数据库 users.name 已更新')
      c.eq(afterDb.short_name, u.shortName, '数据库 users.short_name 已同步')
      c.eq(afterDb.email, newEmail, '数据库 users.email 已更新')
      c.eq(afterDb.avatar_color, beforeDb?.avatar_color, '数据库头像颜色未变')
      c.eq(afterDb.password_hash, beforeDb?.password_hash, '数据库密码哈希未变（资料更新不需要也不修改密码）')
      c.ok(String(afterDb.updated_at || '') !== String(beforeDb?.updated_at || ''), '资料实际变更刷新 updated_at')
    }

    if (db) {
      const audits = mysqlQuery(auditSql, [userId], { db })
      c.eq(audits.length, auditBefore + 1, '实际变更只追加一条个人资料更新审计')
      const a = audits[audits.length - 1] || {}
      c.eq(a.action, 'update', '个人资料审计 action=update')
      c.eq(a.target_type, 'user', '个人资料审计 target_type=user')
      c.eq(a.actor_id, userId, '个人资料审计 actor 是本人')
      c.eq(a.target_label, username, '个人资料审计目标标签为用户名')
      let detail = null
      try { detail = JSON.parse(String(a.detail || '')) } catch { /* asserted below */ }
      c.ok(detail && typeof detail === 'object', '个人资料审计 detail 为 JSON 对象')
      c.eq(detail?.before?.name, oldName, '审计 before.name 记录旧姓名')
      c.eq(detail?.before?.email, oldEmail, '审计 before.email 记录旧邮箱')
      c.eq(detail?.after?.name, newName, '审计 after.name 记录新姓名')
      c.eq(detail?.after?.email, newEmail, '审计 after.email 记录新邮箱')
      c.ok(!/Profile@12345|password_hash|passwordHash|hesio_session/i.test(String(a.detail || '')), '个人资料审计不含密码、密码哈希或会话令牌')
    }

    // 资料更新不撤销任何设备会话
    const sessions = await api(s, 'GET', '/auth/sessions')
    c.eq(sessions.json?.items?.length, 2, '资料更新保留原有的两个登录会话')
    expectStatus(c, await api(sibling, 'GET', '/auth/me'), 200, '另一设备会话在资料更新后仍有效')

    // 新邮箱可登录且指向同一用户；旧邮箱失效；用户名仍可登录
    r = await api(newEmailLogin, 'POST', '/auth/login', { username: newEmail, password })
    c.ok(r.status === 200 && r.json?.user?.id === userId, '更新后可用新邮箱登录同一账号')
    const oldEmailTry = makeSession('profOldEmailLogin')
    expectError(c, await api(oldEmailTry, 'POST', '/auth/login', { username: oldEmail, password }), 401, 'invalid_credentials', '更新后旧邮箱不能再登录')
    const byUsername = makeSession('profUsernameLogin')
    r = await api(byUsername, 'POST', '/auth/login', { username, password })
    c.ok(r.status === 200 && r.json?.user?.id === userId, '用户名仍可登录且返回新资料')
    c.eq(r.json?.user?.email, newEmail, '登录响应返回更新后的邮箱')

    // 他人（含大小写变体）邮箱冲突 409，状态不变
    r = await api(s, 'PATCH', '/auth/me', { email: otherEmail.toUpperCase() })
    expectError(c, r, 409, 'email_taken', '使用其他账号的邮箱（大小写变体）被拒')
    c.eq((await api(s, 'GET', '/auth/me')).json?.user?.email, newEmail, '邮箱冲突后仍保持原邮箱')

    // 部分更新：只改邮箱保留姓名；空白邮箱清空为 null
    const newerEmail = `prof2_latest_${token}@e2e.local`
    r = await api(s, 'PATCH', '/auth/me', { email: newerEmail })
    c.ok(r.status === 200 && r.json?.user?.name === newName && r.json?.user?.email === newerEmail, 'PATCH 仅邮箱时保留姓名')
    r = await api(s, 'PATCH', '/auth/me', { email: '   ' })
    c.ok(r.status === 200 && r.json?.user?.email === null && r.json?.user?.name === newName, '空白邮箱清空为 null 且保留姓名')
    expectError(c, await api(makeSession('profClearedLogin'), 'POST', '/auth/login', { username: newerEmail, password }), 401, 'invalid_credentials', '清空邮箱后原邮箱不能登录')
    r = await api(s, 'PATCH', '/auth/me', { name: `再改名-${suffix}` })
    c.ok(r.status === 200 && r.json?.user?.email === null && r.json?.user?.name === `再改名-${suffix}`, 'PATCH 仅姓名且邮箱为空时保留 null 邮箱')
    c.eq(r.json?.user?.shortName, '再', '再次改名同步 shortName')

    // 无实际变化不刷新 updated_at、不追加审计
    const unchangedDb = readDb()
    const auditCount = db ? mysqlQuery(auditSql, [userId], { db }).length : 0
    r = await api(s, 'PATCH', '/auth/me', { name: `  ${r.json?.user?.name}  `, email: '   ' })
    if (expectStatus(c, r, 200, '提交与当前值相同的资料')) {
      c.eq(r.json?.user?.name, `再改名-${suffix}`, '无变化请求返回当前姓名')
      c.eq(r.json?.user?.email, null, '无变化请求返回当前空邮箱')
    }
    const unchangedAfter = readDb()
    if (unchangedDb) c.eq(unchangedAfter?.updated_at, unchangedDb.updated_at, '无实际变化不刷新 updated_at')
    if (db) c.eq(mysqlQuery(auditSql, [userId], { db }).length, auditCount, '无实际变化不追加审计')
    c.note(`用户 ${username}：trim、shortName、邮箱登录切换、409 冲突、清空邮箱、无变化不审计；${db ? '数据库与审计实证通过，' : ''}会话未撤销`)
  })
}
