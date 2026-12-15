// API 契约检查（API-01～API-34）：逐端点断言状态码/响应形状/权限/负例。
// 全部通过真实 HTTP 调用；直接访问 SQLite 仅用于审计触发器负例与 agent_delegation 落库断言。

import {
  Check,
  S,
  api,
  brief,
  checkCookie,
  ctx,
  doLogin,
  expectError,
  expectKeys,
  expectPaginated,
  expectStatus,
  idsOf,
  jsonDetail,
  makeSession,
  readAudit,
  runCheck,
  sessions,
  withDb,
} from './harness.mjs';
import { existsSync } from 'node:fs';
import { E2E_DB, mysqlExec, mysqlQuery, sqlLit } from './db-mysql.mjs';

export async function runApiChecks() {
  const opts = ctx.opts;
  const G = 'API 契约';
  const anon = makeSession('anon');

  await runCheck(G, 'API-01', '健康检查 GET /api/health', async (c) => {
    const res = await api(anon, 'GET', '/health');
    if (!expectStatus(c, res, 200, 'GET /api/health')) return;
    c.eq(res.json?.ok, true, 'health.ok');
    c.ok(typeof res.json?.version === 'string' && res.json.version.length > 0, 'health.version 非空字符串');
    c.match(String(res.headers.get('content-type') ?? ''), /application\/json/i, 'health Content-Type');
    c.note(`${brief(res.json)}`);
  });

  await runCheck(G, 'API-02', '登录失败（错误密码）→ 401 + 统一错误体 + 不下发会话', async (c) => {
    const neg = makeSession('neg-wrong-password');
    const res = await api(neg, 'POST', '/auth/login', { username: 'chen', password: 'wrong-password-e2e' });
    expectError(c, res, 401, 'invalid_credentials', '错误密码登录');
    c.eq(neg.cookie, '', '失败登录不应保存会话 Cookie');
    c.eq(res.setCookies.filter((item) => item.startsWith('hesio_session=') && !/hesio_session=;/.test(item)).length, 0, '失败登录不应签发 hesio_session');
    c.note(`HTTP ${res.status}，error.code=${res.json?.error?.code ?? '?'}`);
  });

  await runCheck(G, 'API-03', '智能体账号不可登录（agent/demo1234）→ 401/403', async (c) => {
    const neg = makeSession('neg-agent');
    const res = await api(neg, 'POST', '/auth/login', { username: 'agent', password: 'demo1234' });
    expectError(c, res, [401, 403], null, '智能体账号登录');
    c.eq(neg.cookie, '', '智能体登录不应保存会话 Cookie');
    c.ok(!res.setCookies.some((item) => item.startsWith('hesio_session=') && !/hesio_session=;/.test(item)), '智能体登录不应签发 hesio_session');
    c.note(`HTTP ${res.status}，error.code=${res.json?.error?.code ?? '?'}（登录查询仅限 type=human）`);
  });

  await runCheck(G, 'API-04', 'owner 登录成功（chen/demo1234）→ 200 + user + Session Cookie', async (c) => {
    const chen = makeSession('chen');
    const res = await doLogin(c, chen, 'chen', 'demo1234', 'u-chen', 'chen 登录');
    if (res.status !== 200) return;
    c.eq(chen.user?.username, 'chen', 'user.username');
    c.eq(chen.user?.name, '陈晓豪', 'user.name');
    c.eq(chen.user?.type, 'human', 'user.type');
    c.ok(!/password_hash|passwordHash|"password"\s*:/.test(res.text), '登录响应不得泄露口令哈希');
    checkCookie(c, res, 'chen 登录');
    c.note(`HTTP 200，user.id=u-chen；Set-Cookie hesio_session（HttpOnly; SameSite=Lax; Path=/; Max-Age=604800）`);
  });

  await runCheck(G, 'API-05', '会话查询 GET /api/auth/me（已登录 200 / 未登录 401）', async (c) => {
    const me = await api(sessions.get('chen'), 'GET', '/auth/me');
    if (expectStatus(c, me, 200, 'chen GET /auth/me')) {
      c.eq(me.json?.user?.id, 'u-chen', 'me.user.id');
      c.eq(me.json?.user?.username, 'chen', 'me.user.username');
      c.ok(!/password_hash|passwordHash/.test(me.text), 'me 响应不得包含口令哈希');
    }
    expectError(c, await api(anon, 'GET', '/auth/me'), 401, 'unauthorized', '匿名 GET /auth/me');
    c.note('chen → 200 u-chen；匿名 → 401 unauthorized');
  });

  await runCheck(G, 'API-06', '未登录访问受保护端点（11 个）→ 401 + 统一错误体', async (c) => {
    const paths = [
      '/projects',
      '/items',
      '/items/HE-0142',
      '/discussions?project=hesio',
      '/notifications',
      '/changes?project=hesio',
      '/contributions?project=hesio',
      '/search?q=%E6%B5%8B%E8%AF%95',
      '/audit',
      '/agents',
      '/projects/hesio/delegations',
    ];
    let passed = 0;
    for (const pathname of paths) {
      const res = await api(anon, 'GET', pathname);
      if (expectError(c, res, 401, 'unauthorized', `匿名 GET ${pathname}`)) passed += 1;
    }
    c.eq(passed, paths.length, '未登录 401 通过的端点数');
    c.note(`匿名 GET ${passed}/${paths.length} 个受保护端点均返回 401 unauthorized`);
  });

  await runCheck(G, 'API-07', '登出 POST /api/auth/logout → 204 + 会话失效 + 清除 Cookie', async (c) => {
    const tmp = makeSession('tmp-li-logout');
    await doLogin(c, tmp, 'li', 'demo1234', 'u-li', 'li 登录（登出用例）');
    if (!tmp.cookie) return;
    const out = await api(tmp, 'POST', '/auth/logout');
    expectStatus(c, out, 204, 'POST /auth/logout');
    c.eq(out.text, '', '204 响应体应为空');
    c.eq(tmp.cookie, '', '登出后本地会话 Cookie 应清空');
    c.ok(out.setCookies.some((item) => /hesio_session=;/.test(item) || /Max-Age=0/i.test(item)), '登出应通过 Set-Cookie 清除 hesio_session');
    expectError(c, await api(tmp, 'GET', '/auth/me'), 401, 'unauthorized', '登出后 GET /auth/me');
    c.note('li 登录 → 登出 204（空响应体、清 Cookie）→ /auth/me 401');
  });

  await runCheck(G, 'API-08', '其余测试账号登录（li/wang/zhou/zhao）', async (c) => {
    const expected = [
      ['li', 'u-li', '李思远'],
      ['wang', 'u-wang', '王梓涵'],
      ['zhou', 'u-zhou', '周迟'],
      ['zhao', 'u-zhao', '赵启明'],
    ];
    const okIds = [];
    for (const [username, id, name] of expected) {
      const session = makeSession(username);
      const res = await doLogin(c, session, username, 'demo1234', id, `${username} 登录`);
      if (res.status === 200) {
        c.eq(session.user?.name, name, `${username} user.name`);
        checkCookie(c, res, `${username} 登录`);
        okIds.push(`${username}=${id}`);
      }
    }
    c.eq(okIds.length, 4, '成功登录的账号数');
    c.note(okIds.join('，'));
  });

  await runCheck(G, 'API-09', '项目列表 GET /api/projects（仅本人项目 + role/memberCount/itemCount）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/projects');
    if (!expectStatus(c, res, 200, 'chen GET /projects')) return;
    const items = res.json?.items;
    if (!c.ok(Array.isArray(items), 'projects.items 非数组')) return;
    c.eq(items.length, 3, 'chen 可见项目数');
    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    c.eq(idsOf(items).sort().join(','), 'campus,ds,hesio', 'chen 可见项目集合');
    for (const [id, role, members, itemCount] of [
      ['hesio', 'owner', 7, 23],
      ['campus', 'owner', 3, 1],
      ['ds', 'member', 4, 0],
    ]) {
      const project = byId[id];
      if (!c.ok(isObjLike(project), `chen 项目 ${id} 缺失`)) continue;
      c.eq(project.role, role, `${id}.role`);
      c.eq(project.memberCount, members, `${id}.memberCount`);
      c.eq(project.itemCount, itemCount, `${id}.itemCount`);
      c.ok(typeof project.key === 'string' && project.key.length > 0, `${id}.key 非空`);
      c.ok(typeof project.name === 'string' && project.name.length > 0, `${id}.name 非空`);
      c.ok(project.currentStage === null || isObjLike(project.currentStage), `${id}.currentStage 为对象或 null`);
    }
    c.eq(byId.hesio?.currentStage?.id, 'hesio:development', 'hesio.currentStage.id');
    c.ok(!Array.isArray(byId.hesio?.stages), '列表项不应内嵌 stages 数组（详情才有）');
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/projects');
    if (expectStatus(c, zhaoRes, 200, 'zhao GET /projects')) {
      const zhaoItems = zhaoRes.json?.items ?? [];
      c.eq(idsOf(zhaoItems).sort().join(','), 'campus,hesio', 'zhao 可见项目集合（无 ds）');
      c.ok(zhaoItems.every((item) => item.role === 'viewer'), 'zhao 在所有可见项目中 role 均为 viewer');
      c.ok(!idsOf(zhaoItems).includes('ds'), 'zhao 不应看到 ds');
    }
    const zhouRes = await api(sessions.get('zhou'), 'GET', '/projects');
    if (expectStatus(c, zhouRes, 200, 'zhou GET /projects')) {
      const zhouItems = zhouRes.json?.items ?? [];
      c.eq(idsOf(zhouItems).sort().join(','), 'ds,hesio', 'zhou 可见项目集合（无 campus）');
      const map = Object.fromEntries(zhouItems.map((item) => [item.id, item.role]));
      c.eq(map.hesio, 'member', 'zhou 在 hesio 的 role');
      c.eq(map.ds, 'owner', 'zhou 在 ds 的 role');
    }
    c.note('chen → hesio(owner,7人/23项)、campus(owner,3/1)、ds(member,4/0)；zhao → hesio+campus 均 viewer；zhou → hesio(member)+ds(owner)');
  });

await runCheck(G, 'API-10', '项目详情/阶段/成员 GET /api/projects/:id（含未知项目：403/404 不区分，不泄露存在性）', async (c) => {
    const chen = sessions.get('chen');
    const res = await api(chen, 'GET', '/projects/hesio');
    if (!expectStatus(c, res, 200, 'GET /projects/hesio')) return;
    const p = res.json;
    expectKeys(c, p, ['id', 'name', 'role', 'currentStage', 'stages', 'members', 'memberCount', 'itemCount'], 'ProjectDetail');
    c.eq(p.id, 'hesio', 'detail.id');
    c.eq(p.role, 'owner', 'detail.role');
    c.eq(p.memberCount, 7, 'detail.memberCount');
    c.eq(p.itemCount, 23, 'detail.itemCount');
    c.eq(p.currentStage?.id, 'hesio:development', 'detail.currentStage.id');
    const stageIds = idsOf(p.stages);
    c.eq(stageIds.join(','), 'hesio:requirements,hesio:design,hesio:development,hesio:testing,hesio:release', 'detail.stages 顺序与集合');
    c.ok(Array.isArray(p.members) && p.members.length === 7, `detail.members 应为 7 人（实际 ${p.members?.length}）`);
    const roleCounts = {};
    for (const member of p.members ?? []) roleCounts[member.role] = (roleCounts[member.role] ?? 0) + 1;
    c.eq(roleCounts.owner, 1, 'owner 成员数');
    c.eq(roleCounts.member, 5, 'member 成员数');
    c.eq(roleCounts.viewer, 1, 'viewer 成员数');
    c.eq((p.members ?? []).find((member) => member.user?.id === 'u-zhao')?.role, 'viewer', 'u-zhao 成员角色');
    const agentMember = (p.members ?? []).find((member) => member.user?.id === 'u-agent');
    c.eq(agentMember?.role, 'member', 'u-agent 成员角色');
    c.eq(agentMember?.user?.type, 'agent', 'u-agent 用户类型');
    c.ok((p.members ?? []).every((member) => typeof member.joinedAt === 'string' && typeof member.user?.name === 'string'), '每个成员含 user 对象与 joinedAt');
    const stages = await api(chen, 'GET', '/projects/hesio/stages');
    if (expectStatus(c, stages, 200, 'GET /projects/hesio/stages')) c.eq(idsOf(stages.json?.items).join(','), stageIds.join(','), 'stages 端点');
    const members = await api(chen, 'GET', '/projects/hesio/members');
    if (expectStatus(c, members, 200, 'GET /projects/hesio/members')) c.eq(members.json?.items?.length, 7, 'members 端点人数');
    // 未知项目：实现有意不区分「项目不存在」与「非成员」，统一返回 403 forbidden，避免泄露项目存在性（队长裁定接受该行为；契约 §4.6 的 404 以实际实现为准）。
    const unknown = await api(chen, 'GET', '/projects/does-not-exist-e2e');
    if (c.ok([403, 404].includes(unknown.status), `GET /projects/does-not-exist-e2e：期望 403（不泄露存在性）或 404，实际 ${unknown.status}`)) {
      c.eq(unknown.json?.error?.code, unknown.status === 403 ? 'forbidden' : 'not_found', '未知项目错误体 code 与状态码一致');
      c.ok(typeof unknown.json?.error?.message === 'string' && unknown.json.error.message.length > 0, '未知项目错误体 message 非空');
      c.ok(!JSON.stringify(unknown.json).includes('Hesio'), '未知项目错误体不含项目名（不泄露存在性）');
    }
    c.note(`stages=[${stageIds.join(', ')}]；members 7 = owner 1 + member 5 + viewer 1（u-zhao=viewer、u-agent=member/type=agent）；未知项目 → ${unknown.status} ${unknown.json?.error?.code}（有意不区分不存在/非成员，防项目存在性探测；契约 §4.6 的 404 偏差按真实行为接受）`);
  });

  await runCheck(G, 'API-11', '项目权限隔离：非成员 403、viewer 可读', async (c) => {
    expectError(c, await api(sessions.get('zhou'), 'GET', '/projects/campus'), 403, 'forbidden', 'zhou（非 campus 成员）GET /projects/campus');
    expectError(c, await api(sessions.get('zhao'), 'GET', '/projects/ds'), 403, 'forbidden', 'zhao（非 ds 成员）GET /projects/ds');
    const zhaoHesio = await api(sessions.get('zhao'), 'GET', '/projects/hesio');
    if (expectStatus(c, zhaoHesio, 200, 'zhao（viewer）GET /projects/hesio')) c.eq(zhaoHesio.json?.role, 'viewer', 'zhao 读取 hesio 的 role');
    const zhouHesio = await api(sessions.get('zhou'), 'GET', '/projects/hesio');
    if (expectStatus(c, zhouHesio, 200, 'zhou（member）GET /projects/hesio')) c.eq(zhouHesio.json?.role, 'member', 'zhou 读取 hesio 的 role');
    c.note('zhou→/projects/campus 403；zhao→/projects/ds 403；zhao→/projects/hesio 200 viewer；zhou→/projects/hesio 200 member');
  });

  await runCheck(G, 'API-12', '事项列表 GET /api/items?project=hesio（形状、种子计数、DTO 字段）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/items?project=hesio&page=1&pageSize=100');
    if (!expectPaginated(c, res, 'GET /items?project=hesio&pageSize=100')) return;
    const body = res.json;
    c.eq(body.total, 23, 'hesio 事项 total');
    c.eq(body.items.length, 23, 'items.length');
    c.eq(body.page, 1, 'page');
    c.eq(body.pageSize, 100, 'pageSize');
    c.ok(body.items.every((item) => item.projectId === 'hesio'), '所有事项 projectId 均为 hesio');
    c.ok(!body.items.some((item) => item.code === 'HE-0162'), 'hesio 列表不应包含 campus 的 HE-0162');
    const counts = { doing: 0, review: 0, todo: 0, done: 0 };
    for (const item of body.items) counts[item.status] = (counts[item.status] ?? 0) + 1;
    c.eq(counts.doing, 5, 'doing 数量');
    c.eq(counts.review, 3, 'review 数量');
    c.eq(counts.todo, 9, 'todo 数量');
    c.eq(counts.done, 6, 'done 数量');
    c.eq(body.items.filter((item) => item.type === 'milestone').length, 3, '里程碑数量');
    const target = body.items.find((item) => item.id === 'HE-0142');
    if (c.ok(Boolean(target), '列表缺少 HE-0142')) {
      expectKeys(
        c,
        target,
        ['id', 'code', 'title', 'type', 'status', 'projectId', 'stageId', 'stage', 'owner', 'acceptance', 'deliverables', 'dependsOn', 'downstream', 'blocked', 'blockReason', 'tags', 'createdAt', 'updatedAt'],
        'HE-0142 DTO',
      );
      c.eq(target.code, 'HE-0142', 'HE-0142.code');
      c.eq(target.title, '登录态失效时前端未跳转', 'HE-0142.title');
      c.eq(target.status, 'doing', 'HE-0142.status');
      c.eq(target.owner?.id, 'u-li', 'HE-0142.owner.id');
      c.eq(target.stageId, 'hesio:development', 'HE-0142.stageId');
      c.eq(target.stage?.id, 'hesio:development', 'HE-0142.stage.id');
      c.eq(target.blocked, true, 'HE-0142.blocked');
      c.ok(typeof target.blockReason === 'string' && target.blockReason.length > 0, 'HE-0142.blockReason 非空');
      c.eq(target.acceptance?.length, 3, 'HE-0142.acceptance 条数');
      c.eq(target.acceptance?.filter((entry) => entry.done === true).length, 2, 'HE-0142 已完成验收条数');
      c.eq(target.deliverables?.length, 1, 'HE-0142.deliverables 条数');
      c.eq(target.deliverables?.[0]?.version, 'v2', 'HE-0142 交付物版本');
      c.eq(target.deliverables?.[0]?.name, '登录态修复补丁.zip', 'HE-0142 交付物名称');
      c.includes(idsOf(target.dependsOn), 'HE-0140', 'HE-0142.dependsOn 含 HE-0140');
      c.includes(idsOf(target.dependsOn), 'HE-0135', 'HE-0142.dependsOn 含 HE-0135');
      c.includes(idsOf(target.downstream), 'HE-0153', 'HE-0142.downstream 含 HE-0153');
    }
    c.note(`total=23（doing 5 / review 3 / todo 9 / done 6，其中 milestone 3）；HE-0142：doing、owner u-li、blocked=true、验收 3 条(2 完成)、交付物 v2 登录态修复补丁.zip、依赖 HE-0140/HE-0135、下游 HE-0153`);
  });

  await runCheck(G, 'API-13', '事项分页（pageSize=5）与非法分页参数 400', async (c) => {
    const chen = sessions.get('chen');
    const p1 = await api(chen, 'GET', '/items?project=hesio&page=1&pageSize=5');
    if (expectPaginated(c, p1, 'GET /items page=1 pageSize=5')) {
      c.eq(p1.json.total, 23, '第 1 页 total');
      c.eq(p1.json.items.length, 5, '第 1 页条数');
      c.eq(p1.json.page, 1, '第 1 页 page');
      c.eq(p1.json.pageSize, 5, '第 1 页 pageSize');
    }
    const p2 = await api(chen, 'GET', '/items?project=hesio&page=2&pageSize=5');
    if (expectPaginated(c, p2, 'GET /items page=2 pageSize=5')) {
      c.eq(p2.json.items.length, 5, '第 2 页条数');
      c.eq(p2.json.page, 2, '第 2 页 page');
      const overlap = idsOf(p1.json?.items).filter((id) => idsOf(p2.json.items).includes(id));
      c.eq(overlap.length, 0, '第 1/2 页不应重复');
    }
    const p5 = await api(chen, 'GET', '/items?project=hesio&page=5&pageSize=5');
    if (expectPaginated(c, p5, 'GET /items page=5 pageSize=5')) {
      c.eq(p5.json.total, 23, '第 5 页 total');
      c.eq(p5.json.items.length, 3, '最后一页条数（23 = 4×5 + 3）');
    }
    expectError(c, await api(chen, 'GET', '/items?project=hesio&page=0'), 400, 'validation_error', 'page=0');
    expectError(c, await api(chen, 'GET', '/items?project=hesio&pageSize=201'), 400, 'validation_error', 'pageSize=201');
    c.note('page1=5 条、page2=5 条且无重复、page5=3 条；page=0 与 pageSize=201 → 400 validation_error');
  });

  await runCheck(G, 'API-14', '事项筛选：status/type/owner/blocked/q 及组合', async (c) => {
    const chen = sessions.get('chen');
    const statusRes = await api(chen, 'GET', '/items?project=hesio&status=doing&pageSize=100');
    if (expectPaginated(c, statusRes, 'status=doing')) {
      c.eq(statusRes.json.total, 5, 'status=doing total');
      c.ok(statusRes.json.items.every((item) => item.status === 'doing'), 'status=doing 结果全部为 doing');
    }
    const typeRes = await api(chen, 'GET', '/items?project=hesio&type=milestone&pageSize=100');
    if (expectPaginated(c, typeRes, 'type=milestone')) {
      c.eq(typeRes.json.total, 3, 'type=milestone total');
      c.ok(typeRes.json.items.every((item) => item.type === 'milestone'), 'type=milestone 结果全部为 milestone');
    }
    const ownerRes = await api(chen, 'GET', '/items?project=hesio&owner=u-chen&pageSize=100');
    if (expectPaginated(c, ownerRes, 'owner=u-chen')) {
      c.eq(ownerRes.json.total, 10, 'owner=u-chen total');
      c.ok(ownerRes.json.items.every((item) => item.owner?.id === 'u-chen'), 'owner=u-chen 结果 owner 全为 u-chen');
    }
    const blockedRes = await api(chen, 'GET', '/items?project=hesio&blocked=true&pageSize=100');
    if (expectPaginated(c, blockedRes, 'blocked=true')) {
      c.eq(blockedRes.json.total, 3, 'blocked=true total');
      c.ok(blockedRes.json.items.every((item) => item.blocked === true), 'blocked=true 结果全部 blocked');
    }
    const qRes = await api(chen, 'GET', `/items?project=hesio&q=${encodeURIComponent('登录态')}&pageSize=100`);
    if (expectPaginated(c, qRes, 'q=登录态')) {
      c.ok(qRes.json.total >= 1, 'q=登录态 total 应 ≥ 1');
      c.includes(idsOf(qRes.json.items), 'HE-0142', 'q=登录态 结果含 HE-0142');
      c.ok(qRes.json.items.every((item) => `${item.code} ${item.title} ${item.description ?? ''}`.includes('登录态')), 'q=登录态 结果文本均命中关键词');
    }
    const combo = await api(chen, 'GET', '/items?project=hesio&status=review&owner=u-chen&pageSize=100');
    if (expectPaginated(c, combo, 'status=review&owner=u-chen')) {
      c.eq(combo.json.total, 2, 'status=review&owner=u-chen total');
      c.ok(combo.json.items.every((item) => item.status === 'review' && item.owner?.id === 'u-chen'), '组合筛选结果一致性');
    }
    c.note('status=doing→5；type=milestone→3；owner=u-chen→10；blocked=true→3；q=登录态→命中 HE-0142；review+u-chen→2');
  });

  await runCheck(G, 'API-15', '事项列表跨项目隔离：viewer 可读、非成员 403', async (c) => {
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/items?project=hesio&pageSize=100');
    if (expectPaginated(c, zhaoRes, 'zhao GET /items?project=hesio')) {
      c.eq(zhaoRes.json.total, 23, 'zhao 读取 hesio 事项 total');
      c.ok(zhaoRes.json.items.every((item) => item.projectId === 'hesio'), 'zhao 读取结果均为 hesio 事项');
    }
    const zhouHesio = await api(sessions.get('zhou'), 'GET', '/items?project=hesio&pageSize=100');
    if (expectPaginated(c, zhouHesio, 'zhou GET /items?project=hesio')) c.eq(zhouHesio.json.total, 23, 'zhou 读取 hesio total');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/items?project=campus'), 403, 'forbidden', 'zhou（非 campus 成员）GET /items?project=campus');
    expectError(c, await api(sessions.get('zhao'), 'GET', '/items?project=ds'), 403, 'forbidden', 'zhao（非 ds 成员）GET /items?project=ds');
    const chenCampus = await api(sessions.get('chen'), 'GET', '/items?project=campus&pageSize=100');
    if (expectPaginated(c, chenCampus, 'chen GET /items?project=campus')) {
      c.eq(chenCampus.json.total, 1, 'campus total');
      c.eq(chenCampus.json.items[0]?.code, 'HE-0162', 'campus 唯一事项编号');
    }
    c.note('zhao→hesio 23 条可读；zhou→hesio 23 条；zhou→campus 403；zhao→ds 403；campus 仅 HE-0162');
  });

  await runCheck(G, 'API-16', '事项详情 GET /api/items/:id（含 404）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/items/HE-0142');
    if (!expectStatus(c, res, 200, 'GET /items/HE-0142')) return;
    const item = res.json;
    c.eq(item.id, 'HE-0142', 'detail.id');
    c.eq(item.code, 'HE-0142', 'detail.code');
    c.eq(item.title, '登录态失效时前端未跳转', 'detail.title');
    c.eq(item.status, 'doing', 'detail.status');
    c.eq(item.owner?.id, 'u-li', 'detail.owner.id');
    c.eq(item.blocked, true, 'detail.blocked');
    c.ok(typeof item.blockReason === 'string' && item.blockReason.length > 0, 'detail.blockReason 非空');
    c.eq(item.acceptance?.length, 3, 'detail.acceptance 条数');
    c.deepAccess(item, ['acceptance', 0, 'id'], 'detail.acceptance[0].id 非空');
    c.eq(item.deliverables?.length, 1, 'detail.deliverables 条数');
    c.includes(idsOf(item.dependsOn), 'HE-0140', 'detail.dependsOn 含 HE-0140');
    c.includes(idsOf(item.downstream), 'HE-0153', 'detail.downstream 含 HE-0153');
    expectError(c, await api(sessions.get('chen'), 'GET', '/items/HE-9999'), 404, 'not_found', 'GET /items/HE-9999');
    c.note(`HE-0142：status=doing、owner=u-li、blocked=true、验收 ${item.acceptance.length} 条、交付物 ${item.deliverables.length} 个、dependsOn=[${idsOf(item.dependsOn).join(',')}]、downstream=[${idsOf(item.downstream).join(',')}]；不存在 → 404 not_found`);
  });

  await runCheck(G, 'API-17', '事项下游 GET /api/items/:id/downstream', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/items/HE-0142/downstream');
    if (!expectStatus(c, res, 200, 'GET /items/HE-0142/downstream')) return;
    const items = res.json?.items;
    if (!c.ok(Array.isArray(items), 'downstream.items 非数组')) return;
    c.includes(idsOf(items), 'HE-0153', 'HE-0142 下游');
    for (const entry of items) {
      c.ok(typeof entry.id === 'string' && typeof entry.code === 'string' && typeof entry.title === 'string', '下游条目含 id/code/title');
    }
    expectError(c, await api(sessions.get('chen'), 'GET', '/items/HE-9999/downstream'), 404, 'not_found', 'GET /items/HE-9999/downstream');
    c.note(`HE-0142 downstream=[${idsOf(items).join(',')}]`);
  });

  await runCheck(G, 'API-18', '事项状态机/权限负例（409 非法迁移、400 驳回无原因、403 viewer 写、无部分落库）', async (c) => {
    const chen = sessions.get('chen');
    expectError(c, await api(chen, 'PATCH', '/items/HE-0144', { status: 'todo' }), 409, 'invalid_transition', 'PATCH HE-0144 review→todo');
    expectError(c, await api(chen, 'PATCH', '/items/HE-0144', { status: 'doing' }), 400, 'validation_error', 'PATCH HE-0144 review→doing 无 reason');
    expectError(c, await api(chen, 'PATCH', '/items/HE-0144', { reason: '只有原因没有变更' }), 400, null, 'PATCH HE-0144 无变更字段');
    expectError(c, await api(sessions.get('zhao'), 'PATCH', '/items/HE-0144', { status: 'done' }), 403, 'forbidden', 'zhao viewer PATCH HE-0144');
    const after = await api(chen, 'GET', '/items/HE-0144');
    if (expectStatus(c, after, 200, 'GET /items/HE-0144 复查')) c.eq(after.json?.status, 'review', '负例后 HE-0144 状态应保持 review');
    c.note('review→todo 409 invalid_transition；review→doing 无原因 400 validation_error；仅 reason 400；zhao 写入 403 forbidden；复查 HE-0144 仍为 review');
  });

  await runCheck(G, 'API-19', '讨论列表 GET /api/discussions?project=hesio（分页形状 + 种子计数）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/discussions?project=hesio');
    if (!expectPaginated(c, res, 'GET /discussions?project=hesio')) return;
    const body = res.json;
    c.eq(body.total, 4, 'discussions total');
    c.eq(body.items.length, 4, 'discussions items.length');
    c.eq(body.page, 1, 'discussions page');
    c.eq(body.pageSize, 20, 'discussions 默认 pageSize');
    const ds1 = body.items.find((item) => item.id === 'ds-1');
    if (c.ok(Boolean(ds1), '讨论列表缺少 ds-1')) {
      expectKeys(c, ds1, ['id', 'projectId', 'title', 'topic', 'author', 'status', 'messageCount', 'convertedItemId', 'createdAt', 'updatedAt'], 'ds-1 摘要');
      c.eq(ds1.projectId, 'hesio', 'ds-1.projectId');
      c.eq(ds1.status, 'open', 'ds-1.status');
      c.eq(ds1.messageCount, 3, 'ds-1.messageCount');
      c.eq(ds1.convertedItemId, null, 'ds-1.convertedItemId');
      c.eq(ds1.author?.id, 'u-zhou', 'ds-1.author.id');
    }
    c.eq(body.items.find((item) => item.id === 'ds-2')?.messageCount, 2, 'ds-2.messageCount');
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/discussions?project=hesio');
    if (expectPaginated(c, zhaoRes, 'zhao GET /discussions?project=hesio')) c.eq(zhaoRes.json.total, 4, 'zhao 读取讨论 total');
    expectError(c, await api(sessions.get('chen'), 'GET', '/discussions'), 400, 'validation_error', 'GET /discussions 缺 project');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/discussions?project=campus'), 403, 'forbidden', 'zhou GET /discussions?project=campus');
    c.note('hesio 讨论 total=4，ds-1 messageCount=3、status=open、convertedItemId=null；缺 project 400；zhou→campus 403');
  });

  await runCheck(G, 'API-20', '讨论详情 GET /api/discussions/:id（messages 形状 + 404）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/discussions/ds-1');
    if (!expectStatus(c, res, 200, 'GET /discussions/ds-1')) return;
    const d = res.json;
    expectKeys(c, d, ['id', 'projectId', 'title', 'status', 'messageCount', 'convertedItemId', 'messages'], 'DiscussionDetail');
    c.eq(d.id, 'ds-1', 'detail.id');
    c.eq(d.messageCount, 3, 'detail.messageCount');
    c.ok(Array.isArray(d.messages) && d.messages.length === 3, `messages 应 3 条（实际 ${d.messages?.length}）`);
    c.eq(idsOf(d.messages).join(','), 'ds-1-m1,ds-1-m2,ds-1-m3', 'messages 顺序');
    for (const message of d.messages ?? []) {
      expectKeys(c, message, ['id', 'discussionId', 'author', 'body', 'kind', 'createdAt'], `message ${message.id}`);
      c.eq(message.discussionId, 'ds-1', `message ${message.id}.discussionId`);
      c.eq(message.kind, 'text', `message ${message.id}.kind`);
      c.ok(typeof message.body === 'string' && message.body.length > 0, `message ${message.id}.body 非空`);
      c.ok(typeof message.author?.name === 'string' && message.author.name.length > 0, `message ${message.id}.author.name 非空`);
    }
    expectError(c, await api(sessions.get('chen'), 'GET', '/discussions/ds-999'), 404, 'not_found', 'GET /discussions/ds-999');
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/discussions/ds-1');
    if (expectStatus(c, zhaoRes, 200, 'zhao GET /discussions/ds-1')) c.eq(zhaoRes.json?.messages?.length, 3, 'zhao 读取 ds-1 messages');
    c.note('ds-1 messages 3 条（ds-1-m1..m3），含 author/body/kind/createdAt；不存在 → 404 not_found；viewer 可读');
  });

  await runCheck(G, 'API-21', '通知列表 GET /api/notifications（{items,unread} + unread 过滤）', async (c) => {
    const chen = sessions.get('chen');
    const res = await api(chen, 'GET', '/notifications');
    if (!expectStatus(c, res, 200, 'chen GET /notifications')) return;
    expectKeys(c, res.json, ['items', 'unread'], 'Notifications');
    const { items = [], unread } = res.json ?? {};
    c.ok(Array.isArray(items), 'notifications.items 非数组');
    c.eq(unread, 3, 'chen 未读通知数');
    c.eq(items.length, 5, 'chen 通知总数');
    c.ok(items.every((item) => item.userId === 'u-chen'), '通知 userId 均为 u-chen');
    const n1 = items.find((item) => item.id === 'n1');
    if (c.ok(Boolean(n1), '通知列表缺少 n1')) {
      expectKeys(c, n1, ['id', 'userId', 'kind', 'title', 'detail', 'linkTo', 'read', 'createdAt', 'readAt'], 'n1');
      c.eq(n1.read, false, 'n1.read');
      c.eq(n1.kind, 'system', 'n1.kind');
      c.ok(typeof n1.title === 'string' && n1.title.length > 0, 'n1.title 非空');
    }
    const unreadRes = await api(chen, 'GET', '/notifications?unread=true');
    if (expectStatus(c, unreadRes, 200, 'GET /notifications?unread=true')) {
      c.eq(unreadRes.json?.unread, 3, 'unread=true 时 unread 计数');
      c.eq(unreadRes.json?.items?.length, 3, 'unread=true 条数');
      c.eq(idsOf(unreadRes.json?.items).sort().join(','), 'n1,n2,n3', '未读通知 ids');
      c.ok((unreadRes.json?.items ?? []).every((item) => item.read === false), 'unread=true 结果全部 read=false');
    }
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/notifications');
    if (expectStatus(c, zhaoRes, 200, 'zhao GET /notifications')) {
      c.eq(zhaoRes.json?.unread, 0, 'zhao 未读通知数');
      c.eq(zhaoRes.json?.items?.length, 0, 'zhao 通知条数');
    }
    c.note('chen：items 5 条、unread=3（n1,n2,n3）；unread=true → 3 条；zhao：items 0、unread 0');
  });

  await runCheck(G, 'API-22', '变更列表 GET /api/changes?project=hesio（分页 + status 过滤 + 权限）', async (c) => {
    const chen = sessions.get('chen');
    const res = await api(chen, 'GET', '/changes?project=hesio');
    if (!expectPaginated(c, res, 'GET /changes?project=hesio')) return;
    c.eq(res.json.total, 3, 'changes total');
    c.eq(res.json.items.length, 3, 'changes items.length');
    c.eq(res.json.page, 1, 'changes page');
    c.eq(res.json.pageSize, 20, 'changes pageSize');
    c.eq(idsOf(res.json.items, 'code').sort().join(','), 'CR-08,CR-09,CR-10', '种子变更编号集合');
    const statuses = new Set(res.json.items.map((item) => item.status));
    for (const status of ['pending', 'revise', 'approved']) c.includes([...statuses], status, `种子变更状态含 ${status}`);
    for (const item of res.json.items) {
      expectKeys(
        c,
        item,
        ['id', 'code', 'projectId', 'title', 'applicant', 'status', 'before', 'after', 'reason', 'impact', 'reviewers', 'affectedItems', 'decisionReason', 'decidedBy', 'decidedAt', 'createdAt', 'updatedAt'],
        `变更 ${item.code}`,
      );
      c.eq(item.projectId, 'hesio', `变更 ${item.code}.projectId`);
      c.ok(isObjLike(item.before) && isObjLike(item.after) && Array.isArray(item.affectedItems) && Array.isArray(item.reviewers), `变更 ${item.code} before/after/reviewers/affectedItems 形状`);
    }
    const pending = await api(chen, 'GET', '/changes?project=hesio&status=pending');
    if (expectPaginated(c, pending, 'GET /changes?project=hesio&status=pending')) {
      c.eq(pending.json.total, 1, 'pending 变更 total');
      c.eq(pending.json.items[0]?.code, 'CR-09', 'pending 变更编号');
    }
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/changes?project=hesio');
    if (expectPaginated(c, zhaoRes, 'zhao GET /changes?project=hesio')) c.eq(zhaoRes.json.total, 3, 'zhao 可读变更 total');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/changes?project=campus'), 403, 'forbidden', 'zhou GET /changes?project=campus');
    expectError(c, await api(chen, 'GET', '/changes'), 400, 'validation_error', 'GET /changes 缺 project');
    c.note('total=3（CR-08 approved / CR-09 pending / CR-10 revise）；status=pending → 仅 CR-09；zhou→campus 403；缺 project 400');
  });

  await runCheck(G, 'API-23', '变更详情 GET /api/changes/:id（id 或 CR 编号 + before/after 快照 + 404）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/changes/CR-09');
    if (!expectStatus(c, res, 200, 'GET /changes/CR-09')) return;
    const cr = res.json;
    c.eq(cr.id, 'CR-09', 'detail.id');
    c.eq(cr.code, 'CR-09', 'detail.code');
    c.eq(cr.status, 'pending', 'detail.status');
    c.eq(cr.projectId, 'hesio', 'detail.projectId');
    c.eq(cr.applicant?.id, 'u-chen', 'detail.applicant.id');
    c.ok(typeof cr.title === 'string' && cr.title.length > 0, 'detail.title 非空');
    // 种子变更（CR-09 等）的 before/after 是阶段级文本快照（来自 mock 的 from/to），不含 items 数组；
    // items 级 before.items/after.items 快照只在新建变更时产生，由 FLOW-C 对本次创建的变更断言。
    c.ok(isObjLike(cr.before) && isObjLike(cr.after), 'before/after 均为对象（阶段级快照）');
    c.ok(typeof cr.before?.text === 'string' && cr.before.text.length > 0, 'before.text 非空（变更前阶段快照说明）');
    c.ok(typeof cr.after?.text === 'string' && cr.after.text.length > 0, 'after.text 非空（变更后阶段快照说明）');
    c.ok(cr.before?.items === undefined && cr.after?.items === undefined, '种子变更 CR-09 的 before/after 不含 items 数组');
    c.eq(cr.decisionReason, null, 'pending 变更 decisionReason 为 null');
    c.eq(cr.decidedBy, null, 'pending 变更 decidedBy 为 null');
    c.eq(cr.decidedAt, null, 'pending 变更 decidedAt 为 null');
    c.match(cr.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'detail.createdAt ISO8601');
    const affected = idsOf(cr.affectedItems);
    for (const id of ['HE-0142', 'HE-0146', 'HE-0148', 'HE-0153']) c.includes(affected, id, 'CR-09.affectedItems');
    c.eq(idsOf(cr.reviewers).sort().join(','), 'u-lin,u-wang', 'CR-09.reviewers');
    expectError(c, await api(sessions.get('chen'), 'GET', '/changes/CR-999'), 404, 'not_found', 'GET /changes/CR-999');
    c.note(`CR-09 pending（种子），before/after 为阶段级文本快照：before.text=「${brief(cr.before?.text, 40)}」→ after.text=「${brief(cr.after?.text, 40)}」；affectedItems=[${affected.join(',')}]（4 条），reviewers=wang,lin；items 级 before/after 快照由 FLOW-C 新建变更断言；不存在 → 404 not_found`);
  });

  await runCheck(G, 'API-24', '变更决策负例（400 缺理由 / 403 非审批人 / 409 已处理）且无副作用', async (c) => {
    const chen = sessions.get('chen');
    expectError(c, await api(sessions.get('zhao'), 'POST', '/changes/CR-09/approve', {}), 403, 'forbidden', 'zhao（viewer，非审批人）approve CR-09');
    expectError(c, await api(sessions.get('zhou'), 'POST', '/changes/CR-09/revise', { reason: '非审批人' }), 403, 'forbidden', 'zhou（member，非审批人）revise CR-09');
    expectError(c, await api(chen, 'POST', '/changes/CR-09/revise', {}), 400, 'validation_error', 'chen revise CR-09 无理由');
    expectError(c, await api(chen, 'POST', '/changes/CR-09/reject', { reason: '   ' }), 400, 'validation_error', 'chen reject CR-09 空白理由');
    expectError(c, await api(chen, 'POST', '/changes/CR-08/approve', {}), 409, 'conflict', 'chen approve 已处理的 CR-08');
    const still = await api(chen, 'GET', '/changes/CR-09');
    if (expectStatus(c, still, 200, '复查 CR-09')) c.eq(still.json?.status, 'pending', '负例后 CR-09 状态');
    const item = await api(chen, 'GET', '/items/HE-0142');
    if (expectStatus(c, item, 200, '复查 HE-0142')) {
      c.eq(item.json?.stageId, 'hesio:development', '负例后 HE-0142.stageId');
      c.eq(item.json?.dueDate, '2025-11-20', '负例后 HE-0142.dueDate');
    }
    c.note('zhao approve 403；zhou revise 403；缺/空白理由 400 validation_error；CR-08 approve 409 conflict；CR-09 仍 pending，HE-0142 未变');
  });

  await runCheck(G, 'API-25', '贡献列表 GET /api/contributions?project=hesio（{items}、聚合与筛选）', async (c) => {
    const chen = sessions.get('chen');
    const res = await api(chen, 'GET', '/contributions?project=hesio');
    if (!expectStatus(c, res, 200, 'GET /contributions?project=hesio')) return;
    const items = res.json?.items;
    if (!c.ok(Array.isArray(items), 'contributions.items 非数组')) return;
    c.eq(items.length, 7, '贡献聚合行数');
    const statusCounts = {};
    for (const item of items) statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
    c.eq(statusCounts.confirmed, 3, 'confirmed 行数');
    c.eq(statusCounts.pending, 3, 'pending 行数');
    c.eq(statusCounts.disputed, 1, 'disputed 行数');
    for (const item of items) {
      expectKeys(c, item, ['id', 'projectId', 'member', 'items', 'types', 'evidence', 'status', 'note', 'createdAt', 'updatedAt'], `贡献 ${item.id}`);
      c.eq(item.projectId, 'hesio', `贡献 ${item.id}.projectId`);
      c.ok(isObjLike(item.member) && typeof item.member.id === 'string' && typeof item.member.name === 'string', `贡献 ${item.id}.member 形状`);
      c.ok(Array.isArray(item.items) && Array.isArray(item.types) && Array.isArray(item.evidence), `贡献 ${item.id} items/types/evidence 为数组`);
    }
    const wang = await api(chen, 'GET', '/contributions?project=hesio&member=u-wang');
    if (expectStatus(c, wang, 200, 'contributions?member=u-wang')) {
      c.eq(wang.json?.items?.length, 3, 'u-wang 贡献行数');
      c.ok((wang.json?.items ?? []).every((item) => item.member?.id === 'u-wang'), 'member=u-wang 过滤');
    }
    const wangConfirmed = await api(chen, 'GET', '/contributions?project=hesio&member=u-wang&status=confirmed');
    if (expectStatus(c, wangConfirmed, 200, 'contributions?member=u-wang&status=confirmed')) {
      c.eq(idsOf(wangConfirmed.json?.items).join(','), 'crow_4', 'u-wang confirmed 记录');
    }
    const pending = await api(chen, 'GET', '/contributions?project=hesio&status=pending');
    if (expectStatus(c, pending, 200, 'contributions?status=pending')) c.eq(pending.json?.items?.length, 3, 'status=pending 行数');
    expectError(c, await api(chen, 'GET', '/contributions'), 400, 'validation_error', 'GET /contributions 缺 project');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/contributions?project=campus'), 403, 'forbidden', 'zhou GET /contributions?project=campus');
    c.note('items 7 行 = confirmed 3 + pending 3 + disputed 1；u-wang 3 行（confirmed 仅 crow_4）；缺 project 400；非成员 403');
  });

  await runCheck(G, 'API-26', '贡献确认/异议（200 状态流转 + viewer 403 + 空理由 400 + member 非本人 403）', async (c) => {
    const chen = sessions.get('chen');
    expectError(c, await api(sessions.get('zhao'), 'POST', '/contributions/crow_2/confirm', {}), 403, 'forbidden', 'zhao viewer confirm crow_2');
    expectError(c, await api(chen, 'POST', '/contributions/crow_2/dispute', {}), 400, 'validation_error', 'chen dispute crow_2 无理由');
    expectError(c, await api(sessions.get('zhou'), 'POST', '/contributions/crow_2/confirm', {}), 403, 'forbidden', 'zhou（member，非本人记录）confirm crow_2');
    const confirmed = await api(chen, 'POST', '/contributions/crow_2/confirm', {});
    if (expectStatus(c, confirmed, 200, 'chen confirm crow_2')) {
      c.eq(confirmed.json?.id, 'crow_2', 'confirm 返回 id');
      c.eq(confirmed.json?.status, 'confirmed', 'confirm 后 status');
    }
    const confirmNote = await api(chen, 'POST', '/contributions/crow_6/confirm', { note: 'E2E 确认贡献' });
    if (expectStatus(c, confirmNote, 200, 'chen confirm crow_6')) {
      c.eq(confirmNote.json?.id, 'crow_6', 'confirm crow_6 id');
      c.eq(confirmNote.json?.status, 'confirmed', 'confirm crow_6 后 status');
      c.eq(confirmNote.json?.note, 'E2E 确认贡献', 'confirm crow_6 note');
    }
    const disputed = await api(chen, 'POST', '/contributions/crow_4/dispute', { note: 'E2E 异议：证据待补充' });
    if (expectStatus(c, disputed, 200, 'chen dispute crow_4')) {
      c.eq(disputed.json?.id, 'crow_4', 'dispute 返回 id');
      c.eq(disputed.json?.status, 'disputed', 'dispute 后 status');
      c.eq(disputed.json?.note, 'E2E 异议：证据待补充', 'dispute 后 note');
    }
    const confirmedList = await api(chen, 'GET', '/contributions?project=hesio&status=confirmed');
    if (expectStatus(c, confirmedList, 200, 'confirm 后 status=confirmed 列表')) {
      // 种子基线 confirmed = crow_1（李思远）、crow_4（王梓涵）、crow_5（周迟）；本用例 confirm crow_2/crow_6 且 dispute crow_4。
      c.eq(idsOf(confirmedList.json?.items).sort().join(','), 'crow_1,crow_2,crow_5,crow_6', 'confirm 后 confirmed 记录集合');
    }
    const disputedList = await api(chen, 'GET', '/contributions?project=hesio&status=disputed');
    if (expectStatus(c, disputedList, 200, 'dispute 后 status=disputed 列表')) {
      c.eq(idsOf(disputedList.json?.items).sort().join(','), 'crow_4,crow_7', 'dispute 后 disputed 记录集合');
    }
    c.note('zhao confirm→403；空理由 dispute→400；zhou 非本人→403；chen confirm crow_2/crow_6→confirmed（note 保留）；dispute crow_4→disputed（crow_4 原为 confirmed）；列表 confirmed=[crow_1,crow_2,crow_5,crow_6]（crow_5 为种子已有 confirmed）、disputed=[crow_4,crow_7]');
  });

  await runCheck(G, 'API-27', '搜索 GET /api/search（形状 + 可见范围 + hiddenCount + 负例）', async (c) => {
    const chen = sessions.get('chen');
    const login = await api(chen, 'GET', `/search?q=${encodeURIComponent('登录')}`);
    if (!expectStatus(c, login, 200, 'chen GET /search?q=登录')) return;
    const s = login.json;
    expectKeys(c, s, ['matters', 'discussions', 'changes', 'people', 'hiddenCount'], 'SearchResults');
    for (const key of ['matters', 'discussions', 'changes', 'people']) c.ok(Array.isArray(s[key]), `search.${key} 非数组`);
    c.ok(typeof s.hiddenCount === 'number', 'search.hiddenCount 非数字');
    c.eq(s.hiddenCount, 0, 'chen 可见全部 3 个项目 → hiddenCount');
    c.includes(idsOf(s.matters), 'HE-0142', '搜索「登录」matters 含 HE-0142');
    expectError(c, await api(chen, 'GET', '/search'), 400, 'validation_error', 'GET /search 缺 q');
    expectError(c, await api(chen, 'GET', '/search?q=%20%20%20'), 400, 'validation_error', 'GET /search 空白 q');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/search?q=%E5%86%85%E6%B5%8B&project=campus'), 403, 'forbidden', 'zhou（非 campus 成员）搜索 project=campus');
    const zhou = await api(sessions.get('zhou'), 'GET', `/search?q=${encodeURIComponent('内测')}`);
    if (!expectStatus(c, zhou, 200, 'zhou GET /search?q=内测')) return;
    const z = zhou.json;
    c.includes(idsOf(z.matters), 'HE-0153', 'zhou 搜索「内测」matters 含 HE-0153');
    c.ok(!idsOf(z.matters).includes('HE-0162'), 'zhou 搜索「内测」不应返回隐藏项目 campus 的 HE-0162');
    c.ok(z.matters.every((item) => ['hesio', 'ds'].includes(item.projectId)), 'zhou 搜索 matters 仅来自可见项目');
    c.ok(z.discussions.every((item) => ['hesio', 'ds'].includes(item.projectId)), 'zhou 搜索 discussions 仅来自可见项目');
    c.ok(z.changes.every((item) => ['hesio', 'ds'].includes(item.projectId)), 'zhou 搜索 changes 仅来自可见项目');
    c.ok(typeof z.hiddenCount === 'number' && z.hiddenCount >= 1, `zhou 搜索「内测」hiddenCount 应 ≥ 1（实际 ${z.hiddenCount}）`);
    const zhao = await api(sessions.get('zhao'), 'GET', `/search?q=${encodeURIComponent('测试')}`);
    if (expectStatus(c, zhao, 200, 'zhao GET /search?q=测试')) {
      for (const key of ['matters', 'discussions', 'changes', 'people', 'hiddenCount']) c.ok(key in zhao.json, `zhao 搜索结果缺 ${key}`);
    }
    c.note(`chen q=登录：matters 含 HE-0142、hiddenCount=0；zhou q=内测：matters 含 HE-0153 且不含隐藏的 HE-0162，hiddenCount=${z.hiddenCount}（campus 1 条隐藏）；缺/空白 q 400；非成员项目搜索 403`);
  });

  await runCheck(G, 'API-28', '审计列表 GET /api/audit（owner-only、分页、过滤、ISO 时间、倒序）', async (c) => {
    const chen = sessions.get('chen');
    const res = await api(chen, 'GET', '/audit?project=hesio&pageSize=100');
    if (!expectPaginated(c, res, 'chen GET /audit?project=hesio&pageSize=100')) return;
    const body = res.json;
    // 注意：本用例运行在前序写操作（验收/驳回/贡献确认等）之后，hesio 审计已不止 7 条种子记录。
    // 因此不对总数与「最新一条」写死，改为按种子记录集合 + 排序/过滤/分页自洽 + 时间戳断言。
    c.eq(body.page, 1, 'audit page');
    c.eq(body.pageSize, 100, 'audit pageSize');
    c.ok(body.total >= 7, `hesio 审计 total 应 ≥ 7（7 条种子 + 前序写操作追加；实际 ${body.total}）`);
    c.eq(body.items.length, body.total, 'pageSize=100 时 items.length 应等于 total');
    for (const entry of body.items) {
      expectKeys(c, entry, ['id', 'actor', 'action', 'targetType', 'targetId', 'targetLabel', 'projectId', 'ip', 'detail', 'createdAt'], `审计 ${entry.id}`);
      c.match(entry.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, `审计 ${entry.id}.createdAt ISO8601`);
      c.eq(entry.projectId, 'hesio', `审计 ${entry.id}.projectId`);
    }
    const times = body.items.map((entry) => Date.parse(entry.createdAt));
    c.ok(times.every((value, index) => index === 0 || times[index - 1] >= value), '审计列表按 createdAt 倒序');
    const seedEntries = body.items.filter((entry) => /^aud_seed_\d+$/.test(entry.id));
    c.eq(seedEntries.map((entry) => entry.id).join(','), 'aud_seed_1,aud_seed_2,aud_seed_3,aud_seed_4,aud_seed_5,aud_seed_6,aud_seed_7', '7 条种子审计全部存在且按时间倒序（aud_seed_1 最新 → aud_seed_7 最旧）');
    const seed1 = seedEntries.find((entry) => entry.id === 'aud_seed_1');
    c.eq(seed1?.action, 'accept', 'aud_seed_1.action');
    c.eq(seed1?.targetType, 'item', 'aud_seed_1.targetType');
    c.eq(seed1?.targetId, 'HE-0142', 'aud_seed_1.targetId');
    c.eq(seed1?.actor?.id, 'u-chen', 'aud_seed_1.actor.id');
    c.eq(seedEntries.find((entry) => entry.id === 'aud_seed_7')?.actor?.id, 'u-zhou', 'aud_seed_7.actor.id');
    const firstAuditId = body.items[0]?.id;
    c.ok(typeof body.items[0]?.createdAt === 'string' && typeof seed1?.createdAt === 'string' && body.items[0].createdAt >= seed1.createdAt, '最新一条审计时间不早于种子审计');
    // 按动作过滤：结果全部为 accept，且包含种子 aud_seed_1
    const accept = await api(chen, 'GET', '/audit?project=hesio&action=accept&pageSize=100');
    if (expectPaginated(c, accept, 'audit?action=accept')) {
      c.ok(accept.json.total >= 1, 'action=accept total 应 ≥ 1');
      c.eq(accept.json.items.length, accept.json.total, 'action=accept items 数与 total 一致');
      c.ok(accept.json.items.every((entry) => entry.action === 'accept'), 'action=accept 过滤结果全部为 accept');
      c.includes(idsOf(accept.json.items), 'aud_seed_1', 'action=accept 结果包含种子 aud_seed_1');
    }
    // 按操作人过滤：结果全部为 u-lin，且包含种子 aud_seed_2
    const lin = await api(chen, 'GET', '/audit?project=hesio&actor=u-lin&pageSize=100');
    if (expectPaginated(c, lin, 'audit?actor=u-lin')) {
      c.ok(lin.json.total >= 1, 'actor=u-lin total 应 ≥ 1');
      c.ok(lin.json.items.length >= 1 && lin.json.items.every((entry) => entry.actor?.id === 'u-lin'), 'actor=u-lin 过滤结果 actor 全为 u-lin');
      c.includes(idsOf(lin.json.items), 'aud_seed_2', 'actor=u-lin 结果包含种子 aud_seed_2');
    }
    // 组合过滤：action=create 且 actor=u-lin（种子 aud_seed_2 为林夏提交计划变更 → create）
    const combo = await api(chen, 'GET', '/audit?project=hesio&action=create&actor=u-lin&pageSize=100');
    if (expectPaginated(c, combo, 'audit?action=create&actor=u-lin')) {
      c.ok(combo.json.items.length >= 1 && combo.json.items.every((entry) => entry.action === 'create' && entry.actor?.id === 'u-lin'), '组合过滤 action=create&actor=u-lin 结果自洽');
      c.includes(idsOf(combo.json.items), 'aud_seed_2', '组合过滤结果包含 aud_seed_2');
    }
    // 分页：page=2&pageSize=2 与全量列表切片一致
    const paged = await api(chen, 'GET', '/audit?project=hesio&page=2&pageSize=2');
    if (expectPaginated(c, paged, 'audit?project=hesio&page=2&pageSize=2')) {
      c.eq(paged.json.total, body.total, '分页 total 与全量一致');
      c.eq(paged.json.page, 2, '分页 page');
      c.eq(paged.json.pageSize, 2, '分页 pageSize');
      c.eq(idsOf(paged.json.items).join(','), idsOf(body.items.slice(2, 4)).join(','), '第 2 页 ids 与全量列表第 3–4 条一致');
    }
    expectError(c, await api(chen, 'GET', '/audit?project=hesio&action=hack'), 400, 'validation_error', 'audit 非法 action');
    expectError(c, await api(chen, 'GET', '/audit?project=hesio&pageSize=101'), 400, 'validation_error', 'audit pageSize=101');
    expectError(c, await api(sessions.get('zhao'), 'GET', '/audit?project=hesio'), 403, 'forbidden', 'zhao viewer GET audit');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/audit?project=hesio'), 403, 'forbidden', 'zhou member（非 owner）GET audit?project=hesio');
    const zhouOwn = await api(sessions.get('zhou'), 'GET', '/audit');
    if (expectPaginated(c, zhouOwn, 'zhou GET /audit（无 project，仅本人 owner 项目 ds）')) {
      c.eq(zhouOwn.json.total, 0, 'zhou owner 项目审计 total');
      c.eq(zhouOwn.json.items.length, 0, 'zhou owner 项目审计 items.length');
      c.eq(zhouOwn.json.page, 1, 'zhou audit page');
      c.eq(zhouOwn.json.pageSize, 20, 'zhou audit 默认 pageSize');
    }
    const chenAll = await api(chen, 'GET', '/audit?pageSize=100');
    if (expectPaginated(c, chenAll, 'chen GET /audit（无 project，汇总本人 owner 项目）')) {
      c.eq(chenAll.json.total, body.total, 'chen owner 项目审计 total 与 hesio 一致');
      c.ok(chenAll.json.items.every((entry) => entry.projectId === 'hesio'), 'chen 默认审计仅含 hesio（campus 无审计、ds 为 member 不纳入）');
    }
    c.note(`chen hesio：total=${body.total} = 7 条种子（aud_seed_1..7 按时间倒序，aud_seed_1=chen accept HE-0142）+ 前序用例新写入的 ${body.total - 7} 条；最新一条 ${firstAuditId}；全部 ISO8601、字段齐全、createdAt 非递增；action=accept → ${accept.json?.total} 条（含 aud_seed_1）、actor=u-lin → ${lin.json?.total} 条（含 aud_seed_2）、组合过滤 → ${combo.json?.total} 条；page=2&pageSize=2 与全量切片一致；非法 action / pageSize=101 → 400；zhao/zhou 查 hesio 审计 403；zhou 无 project→total 0；chen 无 project→total ${chenAll.json?.total}（=hesio）`);
  });

  await runCheck(G, 'API-29', '审计表 DB 触发器拒绝 UPDATE / DELETE（只追加）', async (c) => {
    const db = opts.dbName || '';
    c.ok(Boolean(db), '本地 MySQL E2E 库可用');
    if (!db) return;
    const before = Number(mysqlQuery("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = 'hesio'", [], { db })[0]?.n ?? 0);
    // 动态读取原值（前序写操作已追加审计，不再假设总数/最新一条固定，也不硬编码 label）。
    const original = mysqlQuery("SELECT id, target_label, action, target_id, detail FROM audit_log WHERE id = 'aud_seed_1'", [], { db })[0];
    const latest = mysqlQuery('SELECT id FROM audit_log ORDER BY created_at DESC, id DESC LIMIT 1', [], { db })[0];
    c.ok(isObjLike(original), '种子审计 aud_seed_1 存在');
    const updateError = mysqlExec("UPDATE audit_log SET target_label = 'tampered' WHERE id = 'aud_seed_1'", { db });
    const deleteError = mysqlExec("DELETE FROM audit_log WHERE id = 'aud_seed_1'", { db });
    // 本次运行新写入的审计行（最新一条）同样必须不可改。
    const latestError = latest ? mysqlExec(`UPDATE audit_log SET target_label = 'tampered' WHERE id = ${sqlLit(latest.id)}`, { db }) : null;
    c.ok(!updateError.ok, 'UPDATE audit_log 未被拒绝（应抛出触发器错误）');
    c.ok(!deleteError.ok, 'DELETE audit_log 未被拒绝（应抛出触发器错误）');
    if (!updateError.ok) c.match(updateError.error, /append-only/i, 'UPDATE 错误信息包含 append-only');
    if (!deleteError.ok) c.match(deleteError.error, /append-only/i, 'DELETE 错误信息包含 append-only');
    c.ok(Boolean(latestError) && !latestError.ok, 'UPDATE 本次运行新写入的审计行同样被拒绝（append-only）');
    if (latestError && !latestError.ok) c.match(latestError.error, /append-only/i, '新审计行 UPDATE 错误信息包含 append-only');
    const row = mysqlQuery("SELECT id, target_label, action, target_id, detail FROM audit_log WHERE id = 'aud_seed_1'", [], { db })[0];
    const after = Number(mysqlQuery("SELECT COUNT(*) AS n FROM audit_log WHERE project_id = 'hesio'", [], { db })[0]?.n ?? 0);
    c.eq(after, before, '被拒绝的改删后 hesio 审计条数');
    c.eq(row?.target_label, original?.target_label, 'aud_seed_1.target_label 未被篡改');
    c.eq(row?.action, original?.action, 'aud_seed_1.action 未被篡改');
    c.eq(row?.target_id, original?.target_id, 'aud_seed_1.target_id 未被篡改');
    c.eq(row?.detail, original?.detail, 'aud_seed_1.detail 未被篡改');
    const triggers = mysqlQuery(
      'SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ? ORDER BY TRIGGER_NAME',
      ['audit_log'],
      { db },
    ).map((item) => item.name);
    c.includes(triggers, 'trg_audit_log_no_update', 'trg_audit_log_no_update 存在');
    c.includes(triggers, 'trg_audit_log_no_delete', 'trg_audit_log_no_delete 存在');
    c.note(`库内改前 hesio 审计 ${before} 条（aud_seed_1 原 label「${original?.target_label}」、action=${original?.action}）；UPDATE → ${brief(updateError.error || 'NO ERROR', 120)}；DELETE → ${brief(deleteError.error || 'NO ERROR', 120)}；对本次新写入行 ${latest?.id} 的 UPDATE → ${brief(latestError?.error || 'NO ERROR', 120)}；改删被拒后 hesio 审计仍 ${after} 条，aud_seed_1 原值保留；触发器 [${triggers.join(', ')}]`);
  });

  await runCheck(G, 'API-30', '智能体成员 GET /api/agents（仅 type=agent，项目过滤 + 权限）', async (c) => {
    const res = await api(sessions.get('chen'), 'GET', '/agents?project=hesio');
    if (!expectStatus(c, res, 200, 'chen GET /agents?project=hesio')) return;
    const items = res.json?.items;
    if (!c.ok(Array.isArray(items), 'agents.items 非数组')) return;
    c.eq(items.length, 1, 'hesio 智能体成员数');
    c.eq(items[0]?.id, 'u-agent', '智能体 id');
    c.eq(items[0]?.name, '何小协', '智能体姓名');
    c.eq(items[0]?.type, 'agent', '智能体 type');
    c.ok(items.every((item) => item.type === 'agent'), 'agents 列表全部 type=agent');
    const all = await api(sessions.get('chen'), 'GET', '/agents');
    if (expectStatus(c, all, 200, 'chen GET /agents')) {
      c.eq(all.json?.items?.length, 1, '全部智能体数量');
      c.includes(idsOf(all.json?.items), 'u-agent', '全部智能体包含 u-agent');
    }
    const zhaoRes = await api(sessions.get('zhao'), 'GET', '/agents?project=hesio');
    if (expectStatus(c, zhaoRes, 200, 'zhao GET /agents?project=hesio')) c.eq(zhaoRes.json?.items?.length, 1, 'viewer 可读智能体列表');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/agents?project=campus'), 403, 'forbidden', 'zhou GET /agents?project=campus');
    c.note('agents?project=hesio → [u-agent 何小协 type=agent]；无 project → 1 个；viewer 可读；非成员项目 403');
  });

  await runCheck(G, 'API-31', 'FR-13 委派全链路：委派→重复 409→承接→完成→记录/审计/权限', async (c) => {
    const chen = sessions.get('chen');
    const wang = sessions.get('wang');
    const zhao = sessions.get('zhao');
    const before = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, before, 200, '委派前 GET /items/HE-0159')) {
      c.eq(before.json?.owner?.id, 'u-li', '委派前 HE-0159.owner.id');
      c.eq(before.json?.status, 'doing', '委派前 HE-0159.status');
    }
    const created = await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: 'u-agent', note: 'E2E 委派何小协' });
    let delegation = null;
    if (expectStatus(c, created, 201, 'chen POST /items/HE-0159/delegate')) {
      delegation = created.json;
      expectKeys(c, delegation, ['id', 'projectId', 'itemId', 'fromUser', 'toAgent', 'action', 'status', 'note', 'createdAt', 'updatedAt'], 'DelegationDto');
      c.ok(typeof delegation.id === 'string' && delegation.id.length > 0, '委派 id 非空');
      c.eq(delegation.projectId, 'hesio', '委派 projectId');
      c.eq(delegation.itemId, 'HE-0159', '委派 itemId');
      c.eq(delegation.fromUser?.id, 'u-chen', '委派 fromUser.id');
      c.eq(delegation.toAgent?.id, 'u-agent', '委派 toAgent.id');
      c.eq(delegation.action, 'delegated', '委派 action');
      c.eq(delegation.status, 'pending', '委派 status');
      c.eq(delegation.note, 'E2E 委派何小协', '委派 note');
    }
    const afterDelegate = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterDelegate, 200, '委派后 GET /items/HE-0159')) {
      c.eq(afterDelegate.json?.owner?.id, 'u-agent', '委派后 HE-0159.owner.id');
      c.eq(afterDelegate.json?.status, 'doing', '委派不改变事项状态');
    }
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: 'u-agent', note: '重复委派' }), 409, 'delegation_exists', '重复委派（pending 已存在）');
    expectError(c, await api(zhao, 'POST', '/items/HE-0159/delegate', { agentId: 'u-agent' }), 403, 'forbidden', 'zhao viewer 委派');
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: 'u-li' }), 400, 'agent_not_found', '委派给非 agent 的 u-li');
    if (!delegation?.id) return;
    const dlgId = delegation.id;
    const accepted = await api(wang, 'POST', `/agent-delegations/${encodeURIComponent(dlgId)}/accept`, {});
    if (expectStatus(c, accepted, 200, 'wang（项目成员代操作）accept')) {
      c.eq(accepted.json?.id, dlgId, 'accept id');
      c.eq(accepted.json?.status, 'accepted', 'accept 后 status');
      c.eq(accepted.json?.action, 'accepted', 'accept 后 action');
    }
    expectError(c, await api(wang, 'POST', `/agent-delegations/${encodeURIComponent(dlgId)}/accept`, {}), 409, 'invalid_delegation_status', '重复 accept');
    const completed = await api(wang, 'POST', `/agent-delegations/${encodeURIComponent(dlgId)}/complete`, { note: 'E2E 已交付成果' });
    if (expectStatus(c, completed, 200, 'wang complete')) {
      c.eq(completed.json?.id, dlgId, 'complete id');
      c.eq(completed.json?.status, 'completed', 'complete 后 status');
      c.eq(completed.json?.action, 'completed', 'complete 后 action');
      c.eq(completed.json?.note, 'E2E 已交付成果', 'complete 后 note');
    }
    expectError(c, await api(wang, 'POST', `/agent-delegations/${encodeURIComponent(dlgId)}/complete`, { note: '再次完成' }), 409, 'invalid_delegation_status', '重复 complete');
    expectError(c, await api(zhao, 'POST', `/agent-delegations/${encodeURIComponent(dlgId)}/accept`, {}), 403, 'forbidden', 'zhao viewer accept 委派');
    const afterComplete = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterComplete, 200, '完成后 GET /items/HE-0159')) {
      c.eq(afterComplete.json?.owner?.id, 'u-agent', '完成后 HE-0159.owner.id 仍为 agent');
      c.eq(afterComplete.json?.status, 'doing', '完成后 HE-0159.status 不变');
    }
    const byItem = await api(chen, 'GET', '/projects/hesio/delegations?itemId=HE-0159');
    if (expectStatus(c, byItem, 200, 'GET /projects/hesio/delegations?itemId=HE-0159')) {
      c.ok(Array.isArray(byItem.json?.items), '委派列表 items 非数组');
      const found = (byItem.json?.items ?? []).find((entry) => entry.id === dlgId);
      if (c.ok(Boolean(found), '项目委派列表缺少新建记录')) c.eq(found.status, 'completed', '委派列表记录状态');
      c.ok((byItem.json?.items ?? []).every((entry) => entry.itemId === 'HE-0159'), 'itemId 过滤生效');
    }
    const byProject = await api(zhao, 'GET', '/projects/hesio/delegations');
    if (expectStatus(c, byProject, 200, 'zhao GET /projects/hesio/delegations')) c.includes(idsOf(byProject.json?.items), dlgId, 'viewer 可读项目委派列表');
    expectError(c, await api(sessions.get('zhou'), 'GET', '/projects/campus/delegations'), 403, 'forbidden', 'zhou GET /projects/campus/delegations');
    if (opts.dbName) {
      const auditRows = mysqlQuery('SELECT action FROM audit_log WHERE target_type = ? AND target_id = ? ORDER BY created_at, id', ['agent_delegation', dlgId], { db: opts.dbName }).map((row) => row.action);
      c.eq(auditRows.join(','), 'create,accept,update', 'agent_delegation 审计动作序列');
      const itemAudit = Number(mysqlQuery("SELECT COUNT(*) AS n FROM audit_log WHERE target_type = 'item' AND target_id = 'HE-0159' AND action = 'update'", [], { db: opts.dbName })[0]?.n ?? 0);
      c.ok(itemAudit >= 1, '委派改 owner 应落事项 update 审计');
      c.note(`审计目标 agent_delegation/${dlgId}：[${auditRows.join(', ')}]，另有 HE-0159 事项 update 审计 ${itemAudit} 条`);
    }
    c.note('chen 委派 HE-0159→u-agent：201 pending、事项 owner 变为 u-agent（状态仍 doing）；重复委派 409 delegation_exists；zhao 委派 403；委派给 u-li 400 agent_not_found；wang accept→accepted、重复 409；wang complete→completed（note 保留）、重复 409；完成后 owner 仍 u-agent；项目委派列表（itemId 过滤/全量）含该记录且 viewer 可读；zhou 非成员项目 403');
  });

  await runCheck(G, 'API-32', '自助注册 POST /api/auth/register：参数校验 400 → 201 创建账号并自动登录（Cookie）→ 重名 409 → 新账号重新登录成功、项目列表为空', async (c) => {
    const fresh = makeSession('api-register');
    const suffix = Date.now().toString(36).slice(-6);
    const username = `e2e_reg_${suffix}`;
    const email = `${username}@example.com`;
    const password = 'e2ePass123';

    const empty = await api(fresh, 'POST', '/auth/register', {});
    if (expectError(c, empty, 400, 'validation_error', '注册空对象')) {
      const paths = (empty.json?.error?.details ?? []).map((d) => d?.path);
      c.ok(paths.includes('username') && paths.includes('name') && paths.includes('password'), `空对象 details 应含 username/name/password（实际 ${JSON.stringify(paths)}）`);
    }
    expectError(c, await api(fresh, 'POST', '/auth/register', { username: 'ab', name: '注册', password: '12345' }), 400, 'validation_error', '用户名过短 + 密码过短');
    expectError(c, await api(fresh, 'POST', '/auth/register', { username: `e2e_reg_bad_${suffix}`, name: '注册', password, email: 'not-an-email' }), 400, 'validation_error', '邮箱格式非法');
    c.eq(fresh.cookie, '', '校验失败的注册不应下发会话 Cookie');

    const created = await api(fresh, 'POST', '/auth/register', { username, name: '注册测试员', password, email });
    if (expectStatus(c, created, 201, 'POST /api/auth/register')) {
      c.eq(created.json?.user?.username, username, '注册响应 user.username');
      c.eq(created.json?.user?.name, '注册测试员', '注册响应 user.name');
      c.eq(created.json?.user?.type, 'human', '注册账号 type=human');
      c.ok(typeof created.json?.user?.id === 'string' && created.json.user.id.startsWith('u_'), '注册响应 user.id 形如 u_…');
      c.eq(created.json?.user?.passwordHash, undefined, '注册响应不应泄露 passwordHash');
      c.eq(created.json?.user?.password, undefined, '注册响应不应泄露 password');
    }
    c.ok(Boolean(fresh.cookie) && /hesio_session=/.test(fresh.cookie), '注册成功应下发 hesio_session Cookie');

    const me = await api(fresh, 'GET', '/auth/me');
    if (expectStatus(c, me, 200, '注册后 GET /auth/me')) c.eq(me.json?.user?.username, username, '注册自动登录：/auth/me 返回新账号');
    const projects = await api(fresh, 'GET', '/projects');
    if (expectStatus(c, projects, 200, '新账号 GET /projects')) {
      c.ok(Array.isArray(projects.json?.items), '新账号 GET /projects 返回 items 数组');
      c.eq((projects.json?.items ?? []).length, 0, '新注册账号没有任何项目（默认空库，无内置演示数据）');
    }

    expectError(c, await api(fresh, 'POST', '/auth/register', { username, name: '重复用户名', password, email: `other_${email}` }), 409, 'username_taken', '重复用户名');
    expectError(c, await api(fresh, 'POST', '/auth/register', { username: `${username}_x`, name: '重复邮箱', password, email }), 409, 'email_taken', '重复邮箱');

    const logout = await api(fresh, 'POST', '/auth/logout');
    c.eq(logout.status, 204, '新账号 POST /auth/logout');
    const relogin = await api(fresh, 'POST', '/auth/login', { username, password });
    if (expectStatus(c, relogin, 200, '新账号重新登录')) c.eq(relogin.json?.user?.username, username, '新账号登录响应 username');
    expectError(c, await api(makeSession('api-register-wrong'), 'POST', '/auth/login', { username, password: 'wrong-password' }), 401, 'invalid_credentials', '新账号错误密码登录');
    c.note(`空对象 → 400 validation_error（details paths=${JSON.stringify((empty.json?.error?.details ?? []).map((d) => d?.path))}）；用户名过短/密码过短/邮箱非法 → 400；合法注册 → 201 ${created.json?.user?.id} 并自动登录（Cookie 生效、/auth/me ${me.status}、/projects items=${(projects.json?.items ?? []).length}）；重名 → 409 username_taken；重复邮箱 → 409 email_taken；logout ${logout.status} → 重新登录 ${relogin.status}；错误密码 → 401`);
  });

  await runCheck(G, 'API-33', 'FR-13 AI 协作成员配置：工具/权限目录 → 新增（校验/权限/标签去重）→ 编辑 → 移除与审计', async (c) => {
    const chen = sessions.get('chen');
    const wang = sessions.get('wang');
    const zhao = sessions.get('zhao');
    const zhou = sessions.get('zhou');

    expectError(c, await api(makeSession('api33-anon'), 'GET', '/agents/catalog'), 401, 'unauthorized', '匿名 GET /agents/catalog');
    const catalog = await api(chen, 'GET', '/agents/catalog');
    if (!expectStatus(c, catalog, 200, 'chen GET /agents/catalog')) return;
    c.eq(idsOf(catalog.json?.tools).join(','), 'summarize_discussion,extract_tasks,search_context,analyze_dependencies,draft_acceptance', '可调用工具目录 id');
    c.eq(idsOf(catalog.json?.accessScopes).join(','), 'project,analysis,readonly', '访问权限目录 id');
    c.ok((catalog.json?.tools ?? []).every((t) => typeof t.name === 'string' && t.name && typeof t.description === 'string' && t.description), '工具目录每项含 name/description');
    c.ok((catalog.json?.accessScopes ?? []).every((t) => typeof t.name === 'string' && t.name && typeof t.description === 'string' && t.description), '权限目录每项含 name/description');
    const zhaoCatalog = await api(zhao, 'GET', '/agents/catalog');
    if (expectStatus(c, zhaoCatalog, 200, 'zhao GET /agents/catalog')) c.eq(zhaoCatalog.json?.tools?.length, 5, 'viewer 可读目录（工具 5 项）');

    // 既有成员列表：种子何小协（未配置 profile，默认 project 权限）可读、非成员拒绝
    const baseline = await api(chen, 'GET', '/projects/hesio/agents');
    if (!expectStatus(c, baseline, 200, 'chen GET /projects/hesio/agents')) return;
    const seedAgent = (baseline.json?.items ?? []).find((a) => a.id === 'u-agent');
    if (c.ok(Boolean(seedAgent), '项目 AI 成员应包含种子 u-agent（何小协）')) {
      c.eq(seedAgent.name, '何小协', '种子成员 name');
      c.eq(seedAgent.type, 'agent', '种子成员 type');
      expectKeys(c, seedAgent, ['roleTitle', 'responsibilities', 'capabilities', 'tools', 'accessScope', 'configured', 'delegationStats'], 'AgentProfile 字段');
      c.eq(seedAgent.configured, false, '种子成员未配置 project_agents → configured=false');
      c.eq(seedAgent.accessScope, 'project', '种子成员默认权限 project');
      c.eq(seedAgent.roleTitle, 'AI 协作成员', '种子成员默认职责标题');
      c.ok(Array.isArray(seedAgent.capabilities) && seedAgent.capabilities.length === 0, '种子成员 capabilities 为空数组');
      c.ok(Array.isArray(seedAgent.tools) && seedAgent.tools.length === 0, '种子成员 tools 为空数组');
      c.ok(isObjLike(seedAgent.delegationStats) && typeof seedAgent.delegationStats.completed === 'number', '种子成员含 delegationStats 统计');
      c.eq(seedAgent.delegationStats.completed, 1, '种子成员已完成委派统计（API-31 已完成 1 条）');
    }
    for (const [name, reader, label] of [['zhao', zhao, 'viewer'], ['zhou', zhou, 'member']]) {
      const res = await api(reader, 'GET', '/projects/hesio/agents');
      if (expectStatus(c, res, 200, `${name}（${label}）GET /projects/hesio/agents`)) c.ok(Array.isArray(res.json?.items), `${label} 可读成员列表（items 数组）`);
    }
    const outsider = makeSession('api33-outsider');
    const regOutsider = await api(outsider, 'POST', '/auth/register', { username: `e2e_ag_${Date.now().toString(36)}`, name: 'E2E 外部人员', password: 'e2ePass123' });
    if (expectStatus(c, regOutsider, 201, '注册非项目成员账号')) {
      expectError(c, await api(outsider, 'GET', '/projects/hesio/agents'), 403, 'forbidden', '非成员 GET /projects/hesio/agents');
      expectError(c, await api(outsider, 'POST', '/projects/hesio/agents', { name: '项目外助手' }), 403, 'forbidden', '非成员 POST /projects/hesio/agents');
    }

    // 校验：一次性触发全部字段错误，details 应逐字段指出
    const invalidBody = {
      name: '   ',
      roleTitle: '角'.repeat(61),
      responsibilities: '责'.repeat(501),
      capabilities: Array.from({ length: 9 }, (_, i) => `能力${i + 1}`),
      tools: ['not_a_tool'],
      accessScope: 'global',
    };
    const invalid = await api(chen, 'POST', '/projects/hesio/agents', invalidBody);
    if (expectError(c, invalid, 400, 'validation_error', '非法成员配置')) {
      const paths = (invalid.json?.error?.details ?? []).map((d) => d?.path);
      for (const field of ['name', 'roleTitle', 'responsibilities', 'capabilities', 'tools', 'accessScope']) {
        c.includes(paths, field, `校验错误 details 含 ${field}`);
      }
    }
    // 权限：项目 owner 才能新增/编辑/移除 AI 协作成员
    const wangCreate = await api(wang, 'POST', '/projects/hesio/agents', { name: '越权成员' });
    expectError(c, wangCreate, 403, 'forbidden', 'wang（member）新增 AI 成员');
    expectError(c, await api(zhao, 'POST', '/projects/hesio/agents', { name: '越权成员' }), 403, 'forbidden', 'zhao（viewer）新增 AI 成员');
    expectError(c, await api(zhou, 'POST', '/projects/hesio/agents', { name: '越权成员' }), 403, 'forbidden', 'zhou（项目普通成员）新增 AI 成员');

    // 新增主成员：标签/工具去重，未知工具剔除后保留目录内工具
    const mainBody = {
      name: 'E2E 验收助手',
      roleTitle: '验收起草专员',
      responsibilities: '根据事项描述起草可核对的验收条件。',
      capabilities: ['验收标准', '测试设计', '验收标准'],
      tools: ['draft_acceptance', 'extract_tasks', 'draft_acceptance'],
      accessScope: 'project',
    };
    const created = await api(chen, 'POST', '/projects/hesio/agents', mainBody);
    if (!expectStatus(c, created, 201, 'chen 新增 AI 协作成员（验收）')) return;
    const projectAgent = created.json?.id;
    c.ok(typeof projectAgent === 'string' && projectAgent.startsWith('u-ai'), `新增成员 id 形如 u-ai…（${projectAgent}）`);
    c.eq(created.json?.type, 'agent', '新增成员 type=agent');
    c.eq(created.json?.name, 'E2E 验收助手', '新增成员 name');
    c.eq(created.json?.roleTitle, '验收起草专员', '新增成员 roleTitle');
    c.eq(created.json?.responsibilities, '根据事项描述起草可核对的验收条件。', '新增成员 responsibilities');
    c.eq((created.json?.capabilities ?? []).join('|'), '验收标准|测试设计', '能力标签去重并计数');
    c.eq((created.json?.tools ?? []).join('|'), 'draft_acceptance|extract_tasks', '工具按选择去重并保留目录顺序');
    c.eq(created.json?.accessScope, 'project', '新增成员 accessScope');
    c.eq(created.json?.configured, true, '新增成员 configured=true');
    c.ok(created.json?.passwordHash === undefined && created.json?.password === undefined, '成员响应不泄露口令字段');
    expectKeys(c, created.json?.delegationStats, ['pending', 'accepted', 'completed', 'returned', 'total'], '新增成员 delegationStats 字段');
    c.eq(created.json?.delegationStats?.total, 0, '新成员委派统计为 0');

    // 同名唯一：同一项目内不能出现重名 AI 成员（忽略大小写与首尾空格）；不同项目互不影响
    const dupCreate = await api(chen, 'POST', '/projects/hesio/agents', { name: '  e2e 验收助手  ', roleTitle: '重复成员' });
    if (expectError(c, dupCreate, 400, 'validation_error', '新增同名 AI 成员（忽略大小写与首尾空格）')) {
      const dupDetails = dupCreate.json?.error?.details ?? [];
      c.ok(dupDetails.some((d) => d?.path === 'name' && String(d?.message ?? '').includes('已存在同名')), '同名错误定位到 name 字段并提示已存在同名');
    }
    c.eq(Number(mysqlQuery("SELECT COUNT(*) AS n FROM project_agents pa JOIN users u ON u.id = pa.user_id WHERE pa.project_id = 'hesio' AND LOWER(TRIM(u.name)) = LOWER('e2e 验收助手')", [], { db: opts.dbName })[0]?.n ?? -1), 1, 'DB：重名新增未落库（同名成员仍为 1 位）');

    const analystCreated = await api(chen, 'POST', '/projects/hesio/agents', {
      name: 'E2E 分析助手', roleTitle: '风险分析员', tools: ['analyze_dependencies'], accessScope: 'analysis',
    });
    if (expectStatus(c, analystCreated, 201, '新增 AI 协作成员（分析权限）')) {
      c.eq(analystCreated.json?.accessScope, 'analysis', '分析成员 accessScope=analysis');
      c.eq((analystCreated.json?.tools ?? []).join(','), 'analyze_dependencies', '分析成员 tools');
    }
    const renameConflict = await api(chen, 'PATCH', `/projects/hesio/agents/${projectAgent}`, { name: 'E2E 分析助手' });
    if (expectError(c, renameConflict, 400, 'validation_error', '编辑改名为项目内已有成员同名')) {
      c.ok((renameConflict.json?.error?.details ?? []).some((d) => d?.path === 'name' && String(d?.message ?? '').includes('已存在同名')), '改名冲突同样定位到 name 字段');
    }
    const sameNameEdit = await api(chen, 'PATCH', `/projects/hesio/agents/${analystCreated.json?.id}`, { name: 'E2E 分析助手', roleTitle: '风险分析员' });
    if (expectStatus(c, sameNameEdit, 200, '编辑保留自己的姓名（不与自己冲突）')) c.eq(sameNameEdit.json?.name, 'E2E 分析助手', '保留原名生效');
    const tempCreated = await api(chen, 'POST', '/projects/hesio/agents', { name: 'E2E 临时助手' });
    if (expectStatus(c, tempCreated, 201, '新增 AI 协作成员（默认配置）')) {
      c.eq(tempCreated.json?.roleTitle, 'AI 协作成员', '默认 roleTitle');
      c.eq(tempCreated.json?.accessScope, 'project', '默认 accessScope=project');
      c.ok(Array.isArray(tempCreated.json?.capabilities) && tempCreated.json.capabilities.length === 0, '默认 capabilities 为空数组');
      c.ok(Array.isArray(tempCreated.json?.tools) && tempCreated.json.tools.length === 0, '默认 tools 为空数组');
    }
    c.eq(new Set([projectAgent, analystCreated.json?.id, tempCreated.json?.id]).size, 3, '同一项目新增的 AI 成员 id 各不相同');
    expectError(c, await api(zhou, 'POST', '/projects/campus/agents', { name: '项目外助手' }), 403, 'forbidden', 'zhou 无法在非成员项目 campus 新增 AI 成员');

    // 编辑：规则校验、部分字段保留、非 owner 拒绝、不存在成员 404
    expectError(c, await api(wang, 'PATCH', `/projects/hesio/agents/${projectAgent}`, { name: '越权改名' }), 403, 'forbidden', 'wang（member）编辑 AI 成员');
    expectError(c, await api(zhao, 'PATCH', `/projects/hesio/agents/${projectAgent}`, { name: '越权改名' }), 403, 'forbidden', 'zhao（viewer）编辑 AI 成员');
    const badPatch = await api(chen, 'PATCH', `/projects/hesio/agents/${projectAgent}`, { roleTitle: '职'.repeat(61), capabilities: Array.from({ length: 9 }, (_, i) => `能力${i}`), tools: ['bad_tool'], accessScope: 'global' });
    if (expectError(c, badPatch, 400, 'validation_error', '非法 PATCH 成员配置')) {
      const paths = (badPatch.json?.error?.details ?? []).map((d) => d?.path);
      for (const field of ['roleTitle', 'capabilities', 'tools', 'accessScope']) c.includes(paths, field, `PATCH 校验错误 details 含 ${field}`);
    }
    const edited = await api(chen, 'PATCH', `/projects/hesio/agents/${projectAgent}`, {
      name: 'E2E 验收专家', roleTitle: '验收起草专家',
      capabilities: ['验收标准', '测试设计', '边界分析'], tools: ['draft_acceptance', 'search_context'],
    });
    if (expectStatus(c, edited, 200, 'chen 编辑 AI 成员')) {
      c.eq(edited.json?.name, 'E2E 验收专家', '编辑后 name');
      c.eq(edited.json?.roleTitle, '验收起草专家', '编辑后 roleTitle');
      c.eq((edited.json?.capabilities ?? []).join('|'), '验收标准|测试设计|边界分析', '编辑后 capabilities');
      c.eq((edited.json?.tools ?? []).join('|'), 'draft_acceptance|search_context', '编辑后 tools');
      c.eq(edited.json?.accessScope, 'project', '未传 accessScope 时保留原值');
      c.eq(edited.json?.responsibilities, '根据事项描述起草可核对的验收条件。', '未传 responsibilities 时保留原值');
    }
    const partial = await api(chen, 'PATCH', `/projects/hesio/agents/${projectAgent}`, { responsibilities: '按验收条件逐条可复核，并标注证据。' });
    if (expectStatus(c, partial, 200, 'chen 仅更新职责说明')) {
      c.eq(partial.json?.responsibilities, '按验收条件逐条可复核，并标注证据。', '部分更新生效');
      c.eq(partial.json?.name, 'E2E 验收专家', '部分更新不改 name');
      c.eq((partial.json?.tools ?? []).join(','), 'draft_acceptance,search_context', '部分更新不改 tools');
    }
    expectError(c, await api(chen, 'PATCH', '/projects/hesio/agents/u-ai-not-exist', { name: '幽灵' }), 404, 'agent_not_found', '编辑不存在的 AI 成员');
    expectError(c, await api(chen, 'DELETE', '/projects/hesio/agents/u-ai-not-exist'), 404, 'agent_not_found', '移除不存在的 AI 成员');

    // 移除临时成员：viewer/member 拒绝；owner 移除后列表消失、成员关系删除、用户行保留、审计留痕
    expectError(c, await api(wang, 'DELETE', `/projects/hesio/agents/${tempCreated.json?.id}`), 403, 'forbidden', 'wang 移除 AI 成员');
    expectError(c, await api(zhao, 'DELETE', `/projects/hesio/agents/${tempCreated.json?.id}`), 403, 'forbidden', 'zhao 移除 AI 成员');
    const removed = await api(chen, 'DELETE', `/projects/hesio/agents/${tempCreated.json?.id}`);
    if (expectStatus(c, removed, 200, 'chen 移除临时 AI 成员')) {
      c.eq(removed.json?.ok, true, '移除响应 ok=true');
      c.eq(removed.json?.id, tempCreated.json?.id, '移除响应 id');
    }
    const afterRemove = await api(chen, 'GET', '/projects/hesio/agents');
    if (expectStatus(c, afterRemove, 200, '移除后 GET /projects/hesio/agents')) {
      const ids = idsOf(afterRemove.json?.items);
      c.ok(!ids.includes(tempCreated.json?.id), '移除后列表不再包含临时成员');
      c.includes(ids, projectAgent, '列表仍包含验收成员');
      c.includes(ids, 'u-agent', '列表仍包含种子成员 u-agent');
    }
    c.eq(Number(mysqlQuery('SELECT COUNT(*) AS n FROM project_agents WHERE project_id = ? AND user_id = ?', ['hesio', tempCreated.json?.id], { db: opts.dbName })[0]?.n ?? -1), 0, 'DB：临时成员配置行已删除');
    c.eq(Number(mysqlQuery('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND user_id = ?', ['hesio', tempCreated.json?.id], { db: opts.dbName })[0]?.n ?? -1), 0, 'DB：临时成员成员关系已删除');
    const keptUser = mysqlQuery('SELECT type FROM users WHERE id = ?', [tempCreated.json?.id], { db: opts.dbName })[0];
    c.eq(keptUser?.type, 'agent', 'DB：临时成员的 users 身份行保留');
    const auditActionsOf = (targetId) => mysqlQuery('SELECT action FROM audit_log WHERE target_type = ? AND target_id = ?', ['project_agent', targetId], { db: opts.dbName }).map((r) => r.action).sort().join(',');
    c.eq(auditActionsOf(projectAgent), 'create,update,update', '审计：验收成员 create + 全量编辑 update + 局部 PATCH update');
    c.eq(auditActionsOf(analystCreated.json?.id), 'create,update', '审计：分析成员 create + 保留原名的编辑 update（撞名改名未产生审计）');
    c.eq(auditActionsOf(tempCreated.json?.id), 'create,update', '审计：临时成员 create + 移除 update');
    const auditRow = mysqlQuery("SELECT action, target_label, project_id, detail FROM audit_log WHERE target_type = 'project_agent' AND target_id = ? AND action = 'create'", [projectAgent], { db: opts.dbName })[0];
    c.eq(auditRow?.project_id, 'hesio', '审计行 project_id=hesio');
    c.match(String(auditRow?.target_label ?? ''), /E2E 验收助手/, '审计行 target_label 含成员名称');
    c.match(String(auditRow?.detail ?? ''), /权限=project/, '审计行 detail 记录访问权限');
    c.note(`创建 3 个 AI 成员（id 形如 u-ai…，能力/工具按选择去重、未知工具 400）；校验 details 覆盖 6 字段；owner-only 新增/编辑/移除；默认 roleTitle=AI 协作成员、accessScope=project；部分 PATCH 保留字段；移除临时成员保留 users 行与历史审计（project_agent: create+update）`);
  });

  await runCheck(G, 'API-34', 'FR-13 委派闭环：范围拒绝 → 接受/退回 → 负责人交还 → 通知 → 活动委派阻止移除 → 移除后不可委派', async (c) => {
    const chen = sessions.get('chen');
    const wang = sessions.get('wang');
    const zhao = sessions.get('zhao');
    const item = await api(chen, 'GET', '/items/HE-0159');
    if (!expectStatus(c, item, 200, 'API-34 基线 GET /items/HE-0159')) return;
    c.eq(item.json?.owner?.id, 'u-agent', '基线：API-31 后 HE-0159 owner=u-agent');
    c.eq(item.json?.status, 'doing', '基线：HE-0159 status=doing');
    const list = await api(chen, 'GET', '/projects/hesio/agents');
    if (!expectStatus(c, list, 200, 'API-34 GET /projects/hesio/agents')) return;
    const projectAgent = (list.json?.items ?? []).find((a) => a.name === 'E2E 验收专家')?.id;
    const analyst = (list.json?.items ?? []).find((a) => a.name === 'E2E 分析助手')?.id;
    if (!c.ok(Boolean(projectAgent) && Boolean(analyst), `前置：API-33 应已创建验收专家(${projectAgent})与分析助手(${analyst})`)) return;

    // 1) 访问权限不含承接事项的 AI 成员委派被拒
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: analyst, note: '分析范围不承接' }), 403, 'agent_scope_denied', '委派给 analysis 权限成员');
    const unchanged = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, unchanged, 200, '范围拒绝后 GET /items/HE-0159')) c.eq(unchanged.json?.owner?.id, 'u-agent', '范围拒绝后事项负责人不变');

    // 2) 委派 → 接受 → 活动期间不可移除 → 退回
    const first = await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: projectAgent, note: 'E2E 退回重派' });
    if (!expectStatus(c, first, 201, 'chen 委派 HE-0159→验收专家')) return;
    const d1 = first.json?.id;
    c.eq(first.json?.status, 'pending', '新委派 status=pending');
    c.eq(first.json?.action, 'delegated', '新委派 action=delegated');
    c.eq(first.json?.toAgent?.id, projectAgent, '新委派 toAgent 指向验收专家');
    c.eq(first.json?.fromUser?.id, 'u-chen', '新委派 fromUser=u-chen');
    const afterDelegate = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterDelegate, 200, '委派后 GET /items/HE-0159')) {
      c.eq(afterDelegate.json?.owner?.id, projectAgent, '委派后事项 owner=验收专家');
      c.eq(afterDelegate.json?.status, 'doing', '委派后事项 status 仍 doing');
    }
    // 待接受时：承接方可接受；非承接方接受 403
    expectError(c, await api(zhao, 'POST', `/agent-delegations/${d1}/accept`), 403, 'forbidden', 'zhao 接受委派');
    const accepted = await api(wang, 'POST', `/agent-delegations/${d1}/accept`);
    if (expectStatus(c, accepted, 200, 'wang 接受委派')) {
      c.eq(accepted.json?.status, 'accepted', '接受后 status=accepted');
      c.eq(accepted.json?.action, 'accepted', '接受后 action=accepted');
      c.eq(accepted.json?.note, 'E2E 退回重派', '接受不清空委派备注');
    }
    expectError(c, await api(wang, 'POST', `/agent-delegations/${d1}/accept`), 409, 'invalid_delegation_status', '重复接受委派');
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: projectAgent, note: '重复委派' }), 409, 'delegation_exists', 'accepted 期间重复委派同一 agent');
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: analyst, note: '范围拒绝优先' }), 403, 'agent_scope_denied', 'accepted 期间委派给非承接权限成员仍先报 403');
    expectError(c, await api(zhao, 'POST', `/agent-delegations/${d1}/return`, { reason: 'viewer 退回' }), 403, 'forbidden', 'zhao 退回委派');
    const blockedRemove = await api(chen, 'DELETE', `/projects/hesio/agents/${projectAgent}`);
    if (expectError(c, blockedRemove, 409, 'agent_has_active_delegations', '有进行中委派时移除 AI 成员')) {
      c.match(String(blockedRemove.json?.error?.message ?? ''), /1 条待接受或进行中的委派/, '移除冲突消息含活动委派数量');
    }
    const stillThere = await api(chen, 'GET', '/projects/hesio/agents');
    if (expectStatus(c, stillThere, 200, '移除受阻后 GET /projects/hesio/agents')) c.includes(idsOf(stillThere.json?.items), projectAgent, '移除受阻后成员仍在列表');

    const returned = await api(chen, 'POST', `/agent-delegations/${d1}/return`, { reason: '需求范围调整，先退回' });
    if (expectStatus(c, returned, 200, 'chen 退回已接受委派')) {
      c.eq(returned.json?.status, 'returned', '退回后 status=returned');
      c.eq(returned.json?.action, 'returned', '退回后 action=returned');
      c.eq(returned.json?.note, 'E2E 退回重派\n退回原因：需求范围调整，先退回', '退回备注保留原备注并追加退回原因');
    }
    const afterReturn = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterReturn, 200, '退回后 GET /items/HE-0159')) {
      c.eq(afterReturn.json?.owner?.id, 'u-chen', '退回后事项负责人交还委派人 u-chen');
      c.eq(afterReturn.json?.status, 'doing', '退回后事项 status 仍 doing');
    }
    expectError(c, await api(chen, 'POST', `/agent-delegations/${d1}/return`, { reason: '再退一次' }), 409, 'invalid_delegation_status', '重复退回');
    expectError(c, await api(wang, 'POST', `/agent-delegations/${d1}/complete`, { note: '退回后完成' }), 409, 'invalid_delegation_status', '退回后不可再完成');
    expectError(c, await api(wang, 'POST', `/agent-delegations/${d1}/accept`), 409, 'invalid_delegation_status', '退回后不可再接受');
    const chenNotes = await api(chen, 'GET', '/notifications?unread=1');
    if (expectStatus(c, chenNotes, 200, 'chen GET /notifications?unread=1')) {
      const n = (chenNotes.json?.items ?? []).find((x) => x.title === '委派被退回' && x.linkTo === '/items/HE-0159');
      if (c.ok(Boolean(n), '委派人收到「委派被退回」通知（linkTo=/items/HE-0159）')) {
        c.eq(n.detail, '需求范围调整，先退回', '退回通知 detail=退回原因');
        c.eq(n.read, false, '退回通知未读');
      }
    }

    // 3) 待接受状态可直接退回（无原因时备注保留原值、不追加退回原因）
    const second = await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: projectAgent, note: 'E2E 待接受退回' });
    if (!expectStatus(c, second, 201, '第二次委派（待接受退回）')) return;
    const d2 = second.json?.id;
    expectError(c, await api(wang, 'POST', `/agent-delegations/${d2}/complete`, { note: '未接受就完成' }), 409, 'invalid_delegation_status', 'pending 状态直接完成');
    const returnedPending = await api(chen, 'POST', `/agent-delegations/${d2}/return`, {});
    if (expectStatus(c, returnedPending, 200, 'pending 状态直接退回（无原因）')) {
      c.eq(returnedPending.json?.status, 'returned', 'pending 退回后 status=returned');
      c.eq(returnedPending.json?.note, 'E2E 待接受退回', '无退回原因时备注保持原委派说明');
    }
    const afterPendingReturn = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterPendingReturn, 200, 'pending 退回后 GET /items/HE-0159')) c.eq(afterPendingReturn.json?.owner?.id, 'u-chen', 'pending 退回后事项负责人交还 u-chen');

    // 4) 正常完成路径：委派 → 接受 → 委派人确认完成；事项负责人保持为 agent
    const third = await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: projectAgent, note: 'E2E 完成路径' });
    if (!expectStatus(c, third, 201, '第三次委派（完成路径）')) return;
    const d3 = third.json?.id;
    const acc3 = await api(wang, 'POST', `/agent-delegations/${d3}/accept`);
    if (expectStatus(c, acc3, 200, '接受第三次委派')) c.eq(acc3.json?.status, 'accepted', '第三次委派 accepted');
    const completed = await api(chen, 'POST', `/agent-delegations/${d3}/complete`, { note: 'E2E 确认交付成果' });
    if (expectStatus(c, completed, 200, 'chen 以委派人身份确认完成委派')) {
      c.eq(completed.json?.status, 'completed', '完成后 status=completed');
      c.eq(completed.json?.action, 'completed', '完成后 action=completed');
      c.eq(completed.json?.note, 'E2E 确认交付成果', '完成后 note 记录交付说明');
    }
    expectError(c, await api(chen, 'POST', `/agent-delegations/${d3}/complete`, { note: '重复完成' }), 409, 'invalid_delegation_status', '重复完成委派');
    expectError(c, await api(chen, 'POST', `/agent-delegations/${d3}/return`, { reason: '完成后退回' }), 409, 'invalid_delegation_status', '完成后不可退回');
    const afterComplete = await api(chen, 'GET', '/items/HE-0159');
    if (expectStatus(c, afterComplete, 200, '完成后 GET /items/HE-0159')) {
      c.eq(afterComplete.json?.owner?.id, projectAgent, '完成后事项负责人仍为验收专家');
      c.eq(afterComplete.json?.status, 'doing', '完成后事项 status 仍 doing');
    }
    const doneNotes = await api(chen, 'GET', '/notifications?unread=1');
    if (expectStatus(c, doneNotes, 200, '完成后 chen GET /notifications?unread=1')) {
      const n = (doneNotes.json?.items ?? []).find((x) => x.title === '委派已完成' && x.detail === 'E2E 确认交付成果');
      if (c.ok(Boolean(n), '委派人收到「委派已完成」通知（detail=交付说明）')) c.eq(n.linkTo, '/items/HE-0159', '完成通知 linkTo');
    }
    const dto3 = await api(chen, 'GET', '/projects/hesio/delegations?itemId=HE-0159');
    if (expectStatus(c, dto3, 200, 'GET /projects/hesio/delegations?itemId=HE-0159')) {
      const mine = (dto3.json?.items ?? []).filter((d) => d.itemId === 'HE-0159' && d.toAgent?.id === projectAgent);
      c.eq(mine.length, 3, 'API-34 产生 3 条验收专家委派记录');
      const statuses = mine.map((d) => `${d.status}:${d.action}`).sort().join('|');
      c.eq(statuses, 'completed:completed|returned:returned|returned:returned', '三条委派最终状态/action 汇总');
    }

    // 5) 审计动作（按最终事件核对集合，避免同毫秒 uuid 排序歧义）
    const actionsOf = (dlgId) => mysqlQuery('SELECT action FROM audit_log WHERE target_type = ? AND target_id = ?', ['agent_delegation', dlgId], { db: opts.dbName }).map((r) => r.action).sort().join(',');
    c.eq(actionsOf(d1), 'accept,create,reject', '审计：d1 create + accept + reject（退回）');
    c.eq(actionsOf(d2), 'create,reject', '审计：d2 create + reject（pending 直接退回）');
    c.eq(actionsOf(d3), 'accept,create,update', '审计：d3 create + accept + update（完成）');
    c.eq(mysqlQuery('SELECT status, action FROM agent_delegations WHERE id = ?', [d3], { db: opts.dbName })[0]?.status, 'completed', 'DB：d3 状态落库 completed');
    c.eq(mysqlQuery('SELECT status, action FROM agent_delegations WHERE id = ?', [d1], { db: opts.dbName })[0]?.action, 'returned', 'DB：d1 action 落库 returned');

    // 6) 无活动委派后可移除；移除后列表消失、历史委派保留、不能再被委派
    const rmMain = await api(chen, 'DELETE', `/projects/hesio/agents/${projectAgent}`);
    if (expectStatus(c, rmMain, 200, '完成后移除验收专家')) c.eq(rmMain.json?.id, projectAgent, '移除响应 id=验收专家');
    const rmAnalyst = await api(chen, 'DELETE', `/projects/hesio/agents/${analyst}`);
    if (expectStatus(c, rmAnalyst, 200, '移除分析助手')) c.eq(rmAnalyst.json?.ok, true, '移除分析助手 ok=true');
    const finalList = await api(chen, 'GET', '/projects/hesio/agents');
    if (expectStatus(c, finalList, 200, '清理后 GET /projects/hesio/agents')) {
      c.eq(idsOf(finalList.json?.items).join(','), 'u-agent', '清理后只剩种子 AI 成员 u-agent');
    }
    const history = await api(chen, 'GET', '/projects/hesio/delegations?itemId=HE-0159');
    if (expectStatus(c, history, 200, '移除后历史委派列表仍可读')) {
      const mine = (history.json?.items ?? []).filter((d) => d.toAgent?.id === projectAgent);
      c.eq(mine.length, 3, '移除成员后历史委派 3 条仍保留');
      c.ok(mine.every((d) => d.toAgent?.name === 'E2E 验收专家'), '历史委派仍带承接成员显示名');
    }
    expectError(c, await api(chen, 'POST', '/items/HE-0159/delegate', { agentId: projectAgent, note: '移除后再委派' }), 400, 'agent_not_found', '委派给已移除的 AI 成员');
    c.eq(auditActionsOf2(projectAgent), 'create,update,update,update', '审计：验收专家 create + 两次编辑 update + 移除 update');
    c.eq(auditActionsOf2(analyst), 'create,update,update', '审计：分析助手 create + 保留原名编辑 update + 移除 update');
    c.note('范围拒绝 403 agent_scope_denied；委派→201 pending owner→agent；accepted 期间重复委派 409 delegation_exists、移除 409 agent_has_active_delegations；退回（accepted/pending）→returned、备注追加/保留原因、负责人交还 u-chen、审计 reject、委派人收到通知；完成→completed/completed、负责人保持 agent、通知委派人；完成后可移除成员且历史委派 3 条保留、再委派 400 agent_not_found');

    function auditActionsOf2(targetId) {
      return mysqlQuery('SELECT action FROM audit_log WHERE target_type = ? AND target_id = ?', ['project_agent', targetId], { db: opts.dbName }).map((r) => r.action).sort().join(',');
    }

    // 收尾留存样例：供只读数据约束检查 AG-03 验证「同项目唯一姓名」在有配置数据时成立
    const retained = await api(chen, 'POST', '/projects/hesio/agents', { name: 'E2E 留存助手', roleTitle: '收尾留存样例' });
    if (expectStatus(c, retained, 201, '收尾新增留存 AI 成员（供 AG-03 数据检查）')) {
      c.eq(retained.json?.name, 'E2E 留存助手', '留存成员姓名');
      c.eq(retained.json?.delegationStats?.total, 0, '留存成员无委派');
    }
  });
}

// 本地小工具（避免额外导入）
function isObjLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
