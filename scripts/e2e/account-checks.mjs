import { api, expectError, expectStatus, makeSession, runCheck, ctx } from './harness.mjs'
import { mysqlQuery } from './db-mysql.mjs'

const G = '账户安全：登录设备管理与密码修改'

/**
 * 账户安全（真实 Spring Boot + MySQL）：会话列表只暴露本人的有效会话且不泄漏令牌；
 * 只能撤销自己的“其他设备”，当前会话须走退出登录；修改密码必须校验现密码与规则，
 * 成功后保留当前会话、撤销其他会话并让旧密码失效。审查日志不记录密码或哈希。
 */
export async function runAccountChecks() {
  await runCheck(G, 'ACCT-01', '登录设备列表隔离本人会话与令牌，撤销其他设备即时失效且当前会话受保护', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const s1 = makeSession('acctS1')
    const s2 = makeSession('acctS2')
    const s3 = makeSession('acctS3')
    const other = makeSession('acctOther')
    const username = `e2e_acct_${token}`
    const password = 'Account@12345'
    let r = await api(s1, 'POST', '/auth/register', { username, name: `账户安全-${suffix}`, password, email: `acct_${token}@e2e.local` })
    if (!expectStatus(c, r, 201, '注册账户安全回归账号')) return
    const userId = r.json?.user?.id
    if (!userId) { c.fail('注册未返回 user.id'); return }
    const session1Token = s1.cookie.split('=').slice(1).join('=')
    c.ok(session1Token.length > 20, '注册会话 cookie 已建立')

    if (!expectStatus(c, await api(s2, 'POST', '/auth/login', { username, password }), 200, '第二次登录（设备 2）')) return
    if (!expectStatus(c, await api(s3, 'POST', '/auth/login', { username, password }), 200, '第三次登录（设备 3）')) return
    c.ok(s2.cookie && s2.cookie !== s1.cookie, '多次登录生成独立会话 cookie')

    // 匿名不可枚举或操作会话
    expectError(c, await api(makeSession('acctAnon'), 'GET', '/auth/sessions'), 401, 'unauthorized', '匿名读取登录设备')
    expectError(c, await api(makeSession('acctAnon2'), 'DELETE', '/auth/sessions/any'), 401, 'unauthorized', '匿名撤销登录设备')

    // 登录设备：只看到自己的 3 个有效会话，恰好一个 current，无令牌/哈希泄漏
    let list = await api(s1, 'GET', '/auth/sessions')
    if (!expectStatus(c, list, 200, '设备 1 读取自己的登录设备')) return
    let items = Array.isArray(list.json?.items) ? list.json.items : []
    c.eq(items.length, 3, '设备 1 可见本人 3 个有效会话')
    c.eq(items.filter((x) => x?.current === true).length, 1, '设备列表恰好标记一个当前会话')
    const current = items.find((x) => x?.current === true)
    const rawList = JSON.stringify(list.json)
    c.ok(!rawList.includes(session1Token), '设备列表不暴露当前会话令牌')
    c.ok(!/token_hash|tokenHash|password_hash|passwordHash/i.test(rawList), '设备列表不包含令牌哈希或密码哈希字段')
    c.ok(items.every((x) => typeof x.id === 'string' && x.id && typeof x.createdAt === 'string' && typeof x.expiresAt === 'string'), '每个会话包含 id/createdAt/expiresAt')
    c.ok(items.every((x) => !Object.prototype.hasOwnProperty.call(x, 'token') && !Object.prototype.hasOwnProperty.call(x, 'tokenHash')), '会话 DTO 不含 token/tokenHash')
    c.eq(new Set(items.map((x) => x.id)).size, 3, '三个会话 id 互不相同')
    const currentId = current?.id
    if (!currentId) { c.fail('设备列表缺少当前会话 id'); return }

    // 设备 2 看到的 current 是自己而非设备 1 的会话
    let device2Id = null
    const list2 = await api(s2, 'GET', '/auth/sessions')
    if (expectStatus(c, list2, 200, '设备 2 读取登录设备')) {
      const items2 = Array.isArray(list2.json?.items) ? list2.json.items : []
      const cur2 = items2.find((x) => x?.current === true)
      c.eq(items2.length, 3, '设备 2 看到同一账号的 3 个会话')
      c.ok(cur2 && cur2.id !== currentId, '设备 2 的当前会话标记与设备 1 不同')
      device2Id = cur2?.id ?? null
    }

    // 其他用户看不到也撤不掉本用户的会话（统一 404，不泄漏存在性）
    const otherName = `e2e_acct_other_${token}`
    if (!expectStatus(c, await api(other, 'POST', '/auth/register', { username: otherName, name: `账户隔离-${suffix}`, password: 'Other@12345' }), 201, '注册另一账户用于隔离验证')) return
    const otherList = await api(other, 'GET', '/auth/sessions')
    if (expectStatus(c, otherList, 200, '另一账户读取登录设备')) {
      const oi = Array.isArray(otherList.json?.items) ? otherList.json.items : []
      c.eq(oi.length, 1, '另一账户只看到自己的 1 个会话')
      c.ok(oi.every((x) => x.id !== currentId), '另一账户列表不包含他用户会话')
    }
    const otherTargets = items.filter((x) => x.id !== currentId)
    c.eq(otherTargets.length, 2, '存在两个非当前设备可撤销')
    if (otherTargets.length !== 2) return
    c.ok(Boolean(device2Id) && device2Id !== currentId, '可由设备 2 自己的当前会话标记定位其会话 id')
    const victimId = device2Id
    expectError(c, await api(other, 'DELETE', `/auth/sessions/${victimId}`), 404, 'session_not_found', '另一账户撤销他用户设备（不泄漏存在性）')
    expectStatus(c, await api(s1, 'GET', '/auth/me'), 200, '越权撤销后设备 1 仍在线')
    const s1ListAfterOtherFail = await api(s1, 'GET', '/auth/sessions')
    c.eq(s1ListAfterOtherFail.json?.items?.length, 3, '越权撤销无副作用（会话数不变）')

    // 当前会话不能通过设备管理撤销；须保持在线
    expectError(c, await api(s1, 'DELETE', `/auth/sessions/${currentId}`), 409, 'current_session', '撤销当前会话被拒')
    expectStatus(c, await api(s1, 'GET', '/auth/me'), 200, '撤销当前会话被拒后仍在线')
    expectError(c, await api(s1, 'DELETE', '/auth/sessions/sess_not_exists'), 404, 'session_not_found', '撤销不存在的会话')

    // 撤销设备 2 → 即时 401，重复撤销 404；设备 1/3 不受影响
    if (!expectStatus(c, await api(s1, 'DELETE', `/auth/sessions/${victimId}`), 204, '设备 1 撤销设备 2')) return
    expectError(c, await api(s2, 'GET', '/auth/me'), 401, 'unauthorized', '被撤销设备 2 立即失效')
    expectError(c, await api(s1, 'DELETE', `/auth/sessions/${victimId}`), 404, 'session_not_found', '重复撤销已失效会话')
    expectStatus(c, await api(s1, 'GET', '/auth/me'), 200, '设备 1 仍在线')
    expectStatus(c, await api(s3, 'GET', '/auth/me'), 200, '未撤销的设备 3 仍在线')
    list = await api(s1, 'GET', '/auth/sessions')
    c.eq(list.json?.items?.length, 2, '撤销后设备列表剩 2 个会话')
    c.ok(!(list.json?.items ?? []).some((x) => x.id === victimId), '被撤销设备不再出现在列表')

    const db = ctx.opts?.dbName
    if (db) {
      const rows = mysqlQuery("SELECT action, target_type, target_id, detail FROM audit_log WHERE actor_id = ? AND target_type = ? AND target_id = ? AND action = 'delete'", [userId, 'session', victimId], { db })
      c.eq(rows.length, 1, '撤销设备写入且仅写入一条审计')
      c.eq(String(rows[0]?.action ?? ''), 'delete', '撤销设备审计 action=delete')
      c.eq(String(rows[0]?.detail ?? ''), '主动撤销其他登录设备的会话', '撤销设备审计说明动作范围')
    }
    c.note(`用户 ${userId}：3 个独立会话、仅本人可见/可撤销、无令牌字段、跨账号 404、当前设备 409、撤销后旧 cookie 401 且审计 1 条`)
  })

  await runCheck(G, 'ACCT-02', '修改密码校验当前密码与新密码规则，成功后保留当前会话、撤销其他设备并使旧密码失效', async (c) => {
    const suffix = String(Date.now()).slice(-6)
    const token = Date.now().toString(36).slice(-6)
    const current = makeSession('acctPwdCurrent')
    const otherA = makeSession('acctPwdOtherA')
    const otherB = makeSession('acctPwdOtherB')
    const wrongTry = makeSession('acctPwdWrongTry')
    const oldTry = makeSession('acctPwdOldTry')
    const newTry = makeSession('acctPwdNewTry')
    const username = `e2e_pwd_${token}`
    const oldPassword = 'OldPass@123'
    const newPassword = 'NewPass@456'
    const anon = makeSession('acctPwdAnon')
    let r = await api(current, 'POST', '/auth/register', { username, name: `密码安全-${suffix}`, password: oldPassword, email: `pwd_${token}@e2e.local` })
    if (!expectStatus(c, r, 201, '注册改密回归账号')) return
    const userId = r.json?.user?.id
    if (!userId) { c.fail('注册未返回 user.id'); return }
    const expectUserError = (res, status, code, label) => expectError(c, res, status, code, label)
    const pathIn = (res, field, label) => {
      const details = JSON.stringify(res.json?.error?.details ?? '')
      c.ok(details.includes(field), `${label}：错误 details 应包含 ${field}`)
    }

    // 输入校验：缺字段、类型错误、新密码过短/过长；全部不得改写密码或撤销设备
    let res = await api(current, 'POST', '/auth/password', {})
    if (expectUserError(res, 400, 'validation_error', '空对象修改密码')) {
      pathIn(res, 'currentPassword', '空对象修改密码')
      pathIn(res, 'newPassword', '空对象修改密码')
    }
    res = await api(current, 'POST', '/auth/password', { currentPassword: 123456, newPassword: 654321 })
    if (expectUserError(res, 400, 'validation_error', '非字符串密码')) pathIn(res, 'currentPassword', '非字符串密码')
    res = await api(current, 'POST', '/auth/password', { currentPassword: oldPassword, newPassword: '12345' })
    if (expectUserError(res, 400, 'validation_error', '新密码 5 位过短')) pathIn(res, 'newPassword', '过短新密码')
    res = await api(current, 'POST', '/auth/password', { currentPassword: oldPassword, newPassword: 'x'.repeat(101) })
    if (expectUserError(res, 400, 'validation_error', '新密码 101 位过长')) pathIn(res, 'newPassword', '过长新密码')
    res = await api(current, 'POST', '/auth/password', { currentPassword: oldPassword, newPassword: oldPassword })
    expectUserError(res, 400, 'password_unchanged', '新旧密码相同被拒')
    res = await api(current, 'POST', '/auth/password', { currentPassword: 'WrongPass@999', newPassword })
    expectUserError(res, 400, 'invalid_current_password', '当前密码错误被拒')
    expectUserError(await api(anon, 'GET', '/auth/sessions'), 401, 'unauthorized', '匿名无会话')
    expectUserError(await api(anon, 'POST', '/auth/password', { currentPassword: oldPassword, newPassword }), 401, 'unauthorized', '匿名修改密码')

    // 以上失败不得改动旧密码，也不得撤销已登录的其他设备
    expectStatus(c, await api(current, 'GET', '/auth/me'), 200, '失败后当前设备仍在线')
    const db = ctx.opts?.dbName
    let beforeHash = null
    if (db) beforeHash = mysqlQuery('SELECT password_hash FROM users WHERE id = ?', [userId], { db })[0]?.password_hash
    c.ok(typeof beforeHash === 'string' && beforeHash.startsWith('$2') && beforeHash !== oldPassword, '数据库仅保存 BCrypt 密码哈希')
    if (db) c.eq(Number(mysqlQuery('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [userId], { db })[0]?.n), 1, '失败请求后仅注册会话 1 个')

    // 另外两台设备登录后，成功改密
    expectStatus(c, await api(otherA, 'POST', '/auth/login', { username, password: oldPassword }), 200, '旧密码在设备 A 登录')
    expectStatus(c, await api(otherB, 'POST', '/auth/login', { username, password: oldPassword, remember: false }), 200, '旧密码在设备 B（会话 Cookie）登录')
    let sessions = await api(current, 'GET', '/auth/sessions')
    if (expectStatus(c, sessions, 200, '改密前读取会话')) c.eq(sessions.json?.items?.length, 3, '改密前本人共 3 个在线会话')
    res = await api(current, 'POST', '/auth/password', { currentPassword: oldPassword, newPassword })
    if (!expectStatus(c, res, 200, '使用正确当前密码修改密码')) return
    c.eq(res.json?.ok, true, '改密响应 ok=true')
    c.eq(res.json?.revokedOtherSessions, 2, '改密撤销其他 2 个设备会话')
    c.ok(!Object.prototype.hasOwnProperty.call(res.json ?? {}, 'password') && !res.text.includes(newPassword), '改密响应不回显密码')
    expectStatus(c, await api(current, 'GET', '/auth/me'), 200, '改密后当前会话保持有效')
    expectError(c, await api(otherA, 'GET', '/auth/me'), 401, 'unauthorized', '改密后设备 A 会话立即失效')
    expectError(c, await api(otherB, 'GET', '/auth/me'), 401, 'unauthorized', '改密后设备 B 会话立即失效')
    sessions = await api(current, 'GET', '/auth/sessions')
    if (expectStatus(c, sessions, 200, '改密后读取会话')) {
      c.eq(sessions.json?.items?.length, 1, '改密后只剩当前会话')
      c.eq(sessions.json?.items?.[0]?.current, true, '剩余会话即当前会话')
    }

    // 旧密码全部登录入口拒绝，新密码可以登录；错误尝试不建立新会话
    expectError(c, await api(oldTry, 'POST', '/auth/login', { username, password: oldPassword }), 401, 'invalid_credentials', '旧密码登录被拒')
    const loginNew = await api(newTry, 'POST', '/auth/login', { username, password: newPassword })
    expectStatus(c, loginNew, 200, '新密码登录成功')
    expectStatus(c, await api(newTry, 'GET', '/auth/me'), 200, '新密码登录后 /auth/me 成功')
    c.eq(loginNew.json?.user?.username, username, '新密码登录返回同一账号')
    expectStatus(c, await api(wrongTry, 'GET', '/auth/me'), 401, '错误密码尝试没有会话（仍匿名）')
    // 旧 cookie 仍然无效，即便新密码已可重新登录
    expectError(c, await api(otherA, 'GET', '/auth/me'), 401, 'unauthorized', '新密码登录后旧设备 cookie 依旧无效')

    if (db) {
      const row = mysqlQuery('SELECT password_hash, updated_at FROM users WHERE id = ?', [userId], { db })[0]
      c.ok(typeof row?.password_hash === 'string' && row.password_hash.startsWith('$2'), '改密后数据库密码为 BCrypt 哈希')
      c.ok(row?.password_hash !== beforeHash, '改密后数据库密码哈希已变化')
      c.ok(!String(row?.password_hash ?? '').includes(newPassword) && !String(row?.password_hash ?? '').includes(oldPassword), '数据库哈希不含明文密码')
      const audits = mysqlQuery('SELECT action, target_type, target_id, target_label, detail FROM audit_log WHERE actor_id = ? ORDER BY created_at DESC, id DESC', [userId], { db })
      const pwdAudit = audits.find((x) => x.target_type === 'user' && x.target_id === userId && x.action === 'update')
      c.ok(Boolean(pwdAudit), '修改密码写入用户审计')
      c.eq(String(pwdAudit?.action ?? ''), 'update', '改密审计 action=update')
      c.eq(String(pwdAudit?.target_label ?? ''), username, '改密审计对象为用户账号')
      c.ok(String(pwdAudit?.detail ?? '').includes('撤销其他设备会话 2 个'), '改密审计记录撤销设备数量')
      c.ok(!JSON.stringify(audits).includes(oldPassword) && !JSON.stringify(audits).includes(newPassword), '审计轨迹不包含旧/新明文密码')
      c.ok(!JSON.stringify(audits).includes(row.password_hash), '审计轨迹不包含密码哈希')
      c.eq(Number(mysqlQuery('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [userId], { db })[0]?.n), 2, '改密并新密码登录后数据库共 2 个有效会话')
    }
    c.note(`用户 ${userId}：空/错/过短/过长/相同/错现密码均被拒且旧密码与会话不变；改密 200 撤销 2 个其他会话、当前保留；旧密码 401、新密码可登录、审计无密码`)
  })
}
