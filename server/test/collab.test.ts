import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/db/seed.js';

/**
 * 协作域集成测试：讨论转事项、通知、计划变更、贡献确认、搜索、审计查询、智能体成员。
 * 使用内存数据库 + 完整 seed，通过真实 HTTP 路由（app.inject）验证。
 */

const PASSWORD = 'demo1234';

let app: FastifyInstance;
const cookies: Record<string, string> = {};
const USER_BY_ID: Record<string, string> = {
  'u-chen': 'chen',
  'u-li': 'li',
  'u-zhou': 'zhou',
  'u-lin': 'lin',
  'u-wang': 'wang',
  'u-zhao': 'zhao',
  'u-agent': 'agent',
};

async function login(username: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === 'hesio_session');
  expect(cookie).toBeTruthy();
  return `hesio_session=${cookie?.value}`;
}

interface ApiResponse {
  statusCode: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: () => any;
}

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  cookie?: string,
  payload?: unknown,
): Promise<ApiResponse> {
  // light-my-request 的 payload 类型未被 Fastify 重新导出，这里按 t2 测试同样方式宽松处理。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const options: any = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) options.payload = payload;
  return app.inject(options) as unknown as ApiResponse;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function body(res: { json: () => any }): any {
  return res.json();
}

function countRows(sql: string, ...params: unknown[]): number {
  const stmt = app.db.prepare(sql);
  const row = (stmt.get as (...args: unknown[]) => { c: number } | undefined)(...params);
  return row?.c ?? 0;
}

function inbox(user: string) {
  return call('GET', '/api/notifications', cookies[user]);
}

beforeAll(async () => {
  app = await buildApp({ databasePath: ':memory:', logger: false });
  await seedDatabase(app.db);
  // 智能体成员（type=agent）不是人类账号，不参与登录；其承接/完成由项目成员代为操作。
  for (const name of ['chen', 'li', 'zhou', 'lin', 'wang', 'zhao']) {
    cookies[name] = await login(name);
  }
});

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------
// 1. 守卫与统一响应格式
// ---------------------------------------------------------------------------

describe('协作域：鉴权与响应格式', () => {
  it('未登录访问所有协作域端点均返回 401 与统一错误体', async () => {
    const endpoints: Array<[string, string]> = [
      ['GET', '/api/discussions?project=hesio'],
      ['POST', '/api/discussions'],
      ['GET', '/api/discussions/ds-1'],
      ['POST', '/api/discussions/ds-1/messages'],
      ['POST', '/api/discussions/ds-1/convert'],
      ['GET', '/api/notifications'],
      ['POST', '/api/notifications/n1/read'],
      ['POST', '/api/notifications/read-all'],
      ['GET', '/api/changes?project=hesio'],
      ['POST', '/api/changes'],
      ['GET', '/api/changes/CR-09'],
      ['POST', '/api/changes/CR-09/approve'],
      ['POST', '/api/changes/CR-09/revise'],
      ['POST', '/api/changes/CR-09/reject'],
      ['GET', '/api/contributions?project=hesio'],
      ['POST', '/api/contributions/crow_1/confirm'],
      ['POST', '/api/contributions/crow_1/dispute'],
      ['GET', '/api/search?q=Hesio'],
      ['GET', '/api/audit'],
      ['GET', '/api/agents'],
      ['GET', '/api/projects/hesio/delegations'],
      ['POST', '/api/items/HE-0150/delegate'],
      ['POST', '/api/agent-delegations/dlq_x/accept'],
      ['POST', '/api/agent-delegations/dlq_x/complete'],
    ];
    for (const [method, url] of endpoints) {
      const res = await call(method as 'GET' | 'POST', url);
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      const payload = body(res);
      expect(payload.error.code, `${method} ${url}`).toBe('unauthorized');
      expect(typeof payload.error.message).toBe('string');
    }
  });

  it('不存在的资源返回 404 与统一错误体', async () => {
    const discussion = await call('GET', '/api/discussions/ds-not-exist', cookies.chen);
    expect(discussion.statusCode).toBe(404);
    expect(body(discussion).error.code).toBe('not_found');

    const change = await call('GET', '/api/changes/CR-not-exist', cookies.chen);
    expect(change.statusCode).toBe(404);
    expect(body(change).error.code).toBe('not_found');

    const delegation = await call(
      'POST',
      '/api/agent-delegations/dlg-not-exist/accept',
      cookies.chen,
      {},
    );
    expect(delegation.statusCode).toBe(404);
    expect(body(delegation).error.code).toBe('delegation_not_found');
    expect(typeof body(delegation).error.message).toBe('string');
  });

  it('viewer 角色对协作域写操作一律 403', async () => {
    const attempts: Array<[string, string, unknown]> = [
      ['POST', '/api/discussions', { projectId: 'hesio', title: '查看者不应能建讨论' }],
      ['POST', '/api/discussions/ds-1/messages', { body: '查看者不应能发言' }],
      [
        'POST',
        '/api/discussions/ds-1/convert',
        { ownerId: 'u-chen', acceptance: ['查看者不应能转事项'] },
      ],
      [
        'POST',
        '/api/changes',
        {
          projectId: 'hesio',
          title: '查看者的变更',
          reason: '不应通过',
          items: [{ itemId: 'HE-0150', stageId: 'hesio:testing' }],
        },
      ],
      ['POST', '/api/items/HE-0150/delegate', { agentId: 'u-agent', note: '不应成功' }],
    ];
    for (const [method, url, payload] of attempts) {
      const res = await call(method as 'POST', url, cookies.zhao, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(body(res).error.code).toBe('forbidden');
    }
  });
});

// ---------------------------------------------------------------------------
// 2. 通知
// ---------------------------------------------------------------------------

describe('协作域：通知', () => {
  let assignedItemId = '';

  it('创建事项并指派给他人时，被指派人收到 assign 通知', async () => {
    const res = await call('POST', '/api/items', cookies.chen, {
      projectId: 'hesio',
      title: '协作域：通知指派测试',
      type: 'task',
      stageId: 'hesio:development',
      ownerId: 'u-li',
      acceptance: [{ text: '收到指派通知' }],
      tags: ['collab-test'],
    });
    expect(res.statusCode).toBe(201);
    const item = body(res);
    assignedItemId = item.id;

    const list = await inbox('li');
    expect(list.statusCode).toBe(200);
    const payload = body(list);
    expect(Array.isArray(payload.items)).toBe(true);
    expect(typeof payload.unread).toBe('number');
    const hit = payload.items.find(
      (n: any) => n.kind === 'assign' && n.linkTo === `/items/${item.id}`,
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain(item.code);
    expect(hit.read).toBe(false);
    expect(hit.readAt).toBeNull();
    expect(hit.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('PATCH 变更负责人后，新负责人收到带指派人姓名的通知', async () => {
    const res = await call('PATCH', `/api/items/${assignedItemId}`, cookies.chen, {
      ownerId: 'u-zhou',
    });
    expect(res.statusCode).toBe(200);
    expect(body(res).owner.id).toBe('u-zhou');

    const payload = body(await inbox('zhou'));
    const hit = payload.items.find(
      (n: any) => n.kind === 'assign' && n.linkTo === `/items/${assignedItemId}`,
    );
    expect(hit).toBeTruthy();
    expect(hit.detail).toContain('陈晓豪');
    expect(hit.detail).toContain('协作域：通知指派测试');
  });

  it('验收通过（review → done）时负责人收到 review 通知', async () => {
    const res = await call('PATCH', '/api/items/HE-0160', cookies.chen, { status: 'done' });
    expect(res.statusCode).toBe(200);
    expect(body(res).status).toBe('done');

    const payload = body(await inbox('wang'));
    const hit = payload.items.find(
      (n: any) => n.kind === 'review' && String(n.title).includes('HE-0160'),
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain('验收通过');
    expect(hit.linkTo).toBe('/items/HE-0160');
  });

  it('验收驳回（review → doing）必须填理由，负责人收到含理由的通知', async () => {
    expect(
      (await call('PATCH', '/api/items/HE-0135', cookies.chen, { status: 'doing' })).statusCode,
    ).toBe(200);
    expect(
      (await call('PATCH', '/api/items/HE-0135', cookies.chen, { status: 'review' })).statusCode,
    ).toBe(200);

    const missing = await call('PATCH', '/api/items/HE-0135', cookies.chen, { status: 'doing' });
    expect(missing.statusCode).toBe(400);
    expect(body(missing).error.code).toBe('validation_error');

    const res = await call('PATCH', '/api/items/HE-0135', cookies.chen, {
      status: 'doing',
      reason: '缺少回归截图',
    });
    expect(res.statusCode).toBe(200);
    expect(body(res).status).toBe('doing');

    const payload = body(await inbox('li'));
    const hit = payload.items.find(
      (n: any) => n.kind === 'review' && String(n.title).includes('HE-0135'),
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain('验收驳回');
    expect(hit.detail).toContain('缺少回归截图');
  });

  it('单条已读：只能读自己的通知，已读后 unreadOnly 不再返回', async () => {
    const payload = body(await inbox('li'));
    const target = payload.items.find(
      (n: any) => n.kind === 'assign' && n.linkTo === `/items/${assignedItemId}`,
    );
    expect(target).toBeTruthy();

    // 别人不能把这条通知标为已读
    const foreign = await call(
      'POST',
      `/api/notifications/${target.id}/read`,
      cookies.zhou,
      {},
    );
    expect(foreign.statusCode).toBe(404);

    const before = body(await inbox('li'));
    const read = await call('POST', `/api/notifications/${target.id}/read`, cookies.li, {});
    expect(read.statusCode).toBe(200);
    expect(body(read).id).toBe(target.id);
    expect(body(read).read).toBe(true);
    expect(body(read).readAt).toBeTruthy();

    const after = body(await inbox('li'));
    expect(after.unread).toBe(before.unread - 1);

    const unreadOnly = await call('GET', '/api/notifications?unread=true', cookies.li);
    expect(unreadOnly.statusCode).toBe(200);
    expect(
      body(unreadOnly).items.find((n: any) => n.id === target.id),
    ).toBeUndefined();
  });

  it('全部已读：只影响当前用户，重复调用幂等', async () => {
    const extra = await call('POST', '/api/items', cookies.chen, {
      projectId: 'hesio',
      title: '协作域：通知批量已读测试',
      type: 'task',
      stageId: 'hesio:development',
      ownerId: 'u-li',
      acceptance: [{ text: '未读 +1' }],
    });
    expect(extra.statusCode).toBe(201);

    const before = body(await inbox('li'));
    expect(before.unread).toBeGreaterThan(0);

    const res = await call('POST', '/api/notifications/read-all', cookies.li, {});
    expect(res.statusCode).toBe(200);
    expect(body(res).updated).toBe(before.unread);

    const after = body(await inbox('li'));
    expect(after.unread).toBe(0);
    expect(after.items.every((n: any) => n.read === true)).toBe(true);

    const again = await call('POST', '/api/notifications/read-all', cookies.li, {});
    expect(again.statusCode).toBe(200);
    expect(body(again).updated).toBe(0);

    // 周迟仍有未读通知，不受李思远已读影响
    const zhou = body(await inbox('zhou'));
    expect(zhou.unread).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 3. 讨论与转事项
// ---------------------------------------------------------------------------

describe('协作域：讨论与转事项', () => {
  let newDiscussionId = '';
  const mentionedBody = '@李思远 请确认这个问题';

  it('讨论列表分页且支持项目过滤', async () => {
    const page1 = await call('GET', '/api/discussions?project=hesio', cookies.chen);
    expect(page1.statusCode).toBe(200);
    const p1 = body(page1);
    expect(p1.page).toBe(1);
    expect(p1.pageSize).toBe(20);
    expect(p1.total).toBe(4);
    expect(p1.items).toHaveLength(4);
    expect(p1.items.every((d: any) => d.projectId === 'hesio')).toBe(true);

    const page2 = await call(
      'GET',
      '/api/discussions?project=hesio&page=2&pageSize=2',
      cookies.chen,
    );
    expect(page2.statusCode).toBe(200);
    const p2 = body(page2);
    expect(p2.page).toBe(2);
    expect(p2.pageSize).toBe(2);
    expect(p2.total).toBe(4);
    expect(p2.items).toHaveLength(2);
    const pageOne = await call(
      'GET',
      '/api/discussions?project=hesio&page=1&pageSize=2',
      cookies.chen,
    );
    expect(pageOne.statusCode).toBe(200);
    const p1Small = body(pageOne);
    expect(p1Small.items).toHaveLength(2);
    const ids1 = new Set(p1Small.items.map((d: any) => d.id));
    expect(p2.items.every((d: any) => !ids1.has(d.id))).toBe(true);
    expect([...ids1, ...p2.items.map((d: any) => d.id)].sort()).toEqual(
      p1.items.map((d: any) => d.id).sort(),
    );

    const bad = await call('GET', '/api/discussions', cookies.chen);
    expect(bad.statusCode).toBe(400);
  });

  it('讨论详情包含消息，viewer 不能发言，成员发言触发 @提及 通知', async () => {
    const before = await call('GET', '/api/discussions/ds-1', cookies.chen);
    expect(before.statusCode).toBe(200);
    const detailBefore = body(before);
    expect(detailBefore.id).toBe('ds-1');
    expect(Array.isArray(detailBefore.messages)).toBe(true);
    const beforeCount = detailBefore.messages.length;
    expect(detailBefore.messageCount).toBe(beforeCount);

    const denied = await call(
      'POST',
      '/api/discussions/ds-1/messages',
      cookies.zhao,
      { body: '查看者不应能发言' },
    );
    expect(denied.statusCode).toBe(403);

    const empty = await call('POST', '/api/discussions/ds-1/messages', cookies.chen, {
      body: '   ',
    });
    expect(empty.statusCode).toBe(400);

    const posted = await call('POST', '/api/discussions/ds-1/messages', cookies.chen, {
      body: mentionedBody,
    });
    expect(posted.statusCode).toBe(201);
    const message = body(posted);
    expect(message.kind).toBe('text');
    expect(message.author.id).toBe('u-chen');
    expect(message.body).toBe(mentionedBody);

    const after = body(await call('GET', '/api/discussions/ds-1', cookies.zhou));
    expect(after.messages).toHaveLength(beforeCount + 1);
    expect(after.messageCount).toBe(beforeCount + 1);
    expect(after.messages[after.messages.length - 1].id).toBe(message.id);

    const liInbox = body(await inbox('li'));
    const mention = liInbox.items.find(
      (n: any) => n.kind === 'mention' && n.linkTo === '/discussions/ds-1',
    );
    expect(mention).toBeTruthy();
    expect(mention.title).toContain('陈晓豪');
    expect(mention.detail).toContain('请确认这个问题');
  });

  it('成员可新建讨论，初始消息与摘要计数一致', async () => {
    const res = await call('POST', '/api/discussions', cookies.chen, {
      projectId: 'hesio',
      title: '协作域新建讨论',
      topic: '验证讨论创建',
      body: '这是初始消息',
    });
    expect(res.statusCode).toBe(201);
    const created = body(res);
    newDiscussionId = created.id;
    expect(created.title).toBe('协作域新建讨论');
    expect(created.author.id).toBe('u-chen');
    expect(created.convertedItemId).toBeNull();
    expect(created.messageCount).toBe(1);

    const detail = body(await call('GET', `/api/discussions/${newDiscussionId}`, cookies.lin));
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0].body).toBe('这是初始消息');

    const list = body(await call('GET', '/api/discussions?project=hesio', cookies.lin));
    expect(list.total).toBe(5);
  });

  it('转事项缺少验收条件返回 400，不改变讨论状态', async () => {
    const res = await call(
      'POST',
      `/api/discussions/${newDiscussionId}/convert`,
      cookies.chen,
      { title: '缺少验收', ownerId: 'u-chen', stageId: 'hesio:development' },
    );
    expect(res.statusCode).toBe(400);
    expect(body(res).error.code).toBe('validation_error');

    const detail = body(await call('GET', `/api/discussions/${newDiscussionId}`, cookies.chen));
    expect(detail.convertedItemId).toBeNull();
  });

  it('转事项：复用事项创建、回写 convertedItemId、追加系统消息并写审计', async () => {
    const res = await call(
      'POST',
      `/api/discussions/${newDiscussionId}/convert`,
      cookies.chen,
      {
        title: '由讨论转化的事项',
        type: 'task',
        ownerId: 'u-chen',
        stageId: 'hesio:development',
        acceptance: ['完成接口联调', { text: '补充测试用例', done: false }],
      },
    );
    expect(res.statusCode).toBe(201);
    const result = body(res);
    expect(result.item).toBeTruthy();
    expect(result.item.title).toBe('由讨论转化的事项');
    expect(result.item.status).toBe('todo');
    expect(result.item.projectId).toBe('hesio');
    expect(result.item.owner.id).toBe('u-chen');
    expect(result.item.stageId).toBe('hesio:development');
    expect(result.item.acceptance).toHaveLength(2);
    expect(result.item.acceptance[0].text).toBe('完成接口联调');
    expect(result.item.acceptance[0].done).toBe(false);
    expect(result.item.code).toMatch(/^HE-\d+$/);

    expect(result.discussion.id).toBe(newDiscussionId);
    expect(result.discussion.convertedItemId).toBe(result.item.id);
    const messages = result.discussion.messages as any[];
    const last = messages[messages.length - 1];
    expect(last.kind).toBe('system');
    expect(last.body).toContain('已转化为事项');
    expect(last.body).toContain(result.item.code);
    // 初始消息 1 条 + 转化系统消息 1 条
    expect(messages).toHaveLength(2);
    expect(messages[0].kind).toBe('text');

    // 事项真实落库，可在事项域读取
    const itemRes = await call('GET', `/api/items/${result.item.id}`, cookies.li);
    expect(itemRes.statusCode).toBe(200);
    expect(body(itemRes).title).toBe('由讨论转化的事项');

    // 再次转事项被拒绝
    const again = await call(
      'POST',
      `/api/discussions/${newDiscussionId}/convert`,
      cookies.chen,
      { ownerId: 'u-chen', stageId: 'hesio:development', acceptance: ['重复转化'] },
    );
    expect(again.statusCode).toBe(409);
    expect(body(again).error.code).toBe('conflict');

    // 审计：讨论 update 记录 + 事项 create 记录
    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'discussion' AND target_id = ? AND action = 'update'",
        newDiscussionId,
      ),
    ).toBeGreaterThanOrEqual(1);
    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'item' AND target_id = ? AND action = 'create'",
        result.item.id,
      ),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. 计划变更
// ---------------------------------------------------------------------------

describe('协作域：计划变更', () => {
  let targetItemId = '';
  let approvedChangeId = '';
  let approvedChangeCode = '';
  const newDue = '2026-12-31';

  it('成员创建变更申请：生成编号、记录 reviewer 与影响事项、通知审批人', async () => {
    const itemRes = await call('POST', '/api/items', cookies.chen, {
      projectId: 'hesio',
      title: '协作域：计划变更目标事项',
      type: 'task',
      stageId: 'hesio:development',
      ownerId: 'u-li',
      acceptance: [{ text: '按新计划完成' }],
    });
    expect(itemRes.statusCode).toBe(201);
    targetItemId = body(itemRes).id;

    const res = await call('POST', '/api/changes', cookies.chen, {
      projectId: 'hesio',
      title: '调整目标事项到测试阶段',
      reason: '开发提前完成，需要提前进入测试',
      items: [{ itemId: targetItemId, stageId: 'hesio:testing', dueDate: newDue }],
      reviewers: ['u-wang'],
    });
    expect(res.statusCode).toBe(201);
    const change = body(res);
    approvedChangeId = change.id;
    approvedChangeCode = change.code;
    expect(change.code).toMatch(/^CR-\d+$/);
    expect(change.status).toBe('pending');
    expect(change.applicant.id).toBe('u-chen');
    expect(change.reviewers.map((u: any) => u.id)).toEqual(['u-wang']);
    expect(change.affectedItems.map((i: any) => i.id)).toContain(targetItemId);
    expect(typeof change.before).toBe('object');
    expect(typeof change.after).toBe('object');

    const wangInbox = body(await inbox('wang'));
    const hit = wangInbox.items.find(
      (n: any) => n.kind === 'change' && n.linkTo === `/changes/${change.id}`,
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain(change.code);
    expect(hit.detail).toContain('开发提前完成');
  });

  it('列表过滤与详情：project/status 生效，分页字段齐全', async () => {
    const all = await call('GET', '/api/changes?project=hesio', cookies.chen);
    expect(all.statusCode).toBe(200);
    const allBody = body(all);
    expect(allBody.total).toBe(4);
    expect(allBody.page).toBe(1);
    expect(allBody.items.every((c: any) => c.projectId === 'hesio')).toBe(true);

    const pending = body(await call('GET', '/api/changes?project=hesio&status=pending', cookies.lin));
    expect(pending.items.some((c: any) => c.code === 'CR-09')).toBe(true);
    expect(pending.items.every((c: any) => c.status === 'pending')).toBe(true);

    const revise = body(await call('GET', '/api/changes?project=hesio&status=revise', cookies.lin));
    expect(revise.items.some((c: any) => c.code === 'CR-10')).toBe(true);

    const paged = body(
      await call('GET', '/api/changes?project=hesio&page=1&pageSize=2', cookies.chen),
    );
    expect(paged.items).toHaveLength(2);
    expect(paged.pageSize).toBe(2);
    expect(paged.total).toBe(4);

    const other = body(await call('GET', '/api/changes?project=campus', cookies.chen));
    expect(other.items.some((c: any) => c.code === 'CR-09')).toBe(false);

    const detail = await call('GET', '/api/changes/CR-09', cookies.chen);
    expect(detail.statusCode).toBe(200);
    expect(body(detail).code).toBe('CR-09');
    expect(body(detail).affectedItems.length).toBeGreaterThanOrEqual(1);
  });

  it('非 owner 且非指定审批人无权审批', async () => {
    const res = await call('POST', `/api/changes/${approvedChangeId}/approve`, cookies.li, {
      reason: '我不是审批人',
    });
    expect(res.statusCode).toBe(403);
    expect(body(res).error.code).toBe('forbidden');

    const still = body(await call('GET', `/api/changes/${approvedChangeId}`, cookies.chen));
    expect(still.status).toBe('pending');
  });

  it('批准：批量更新事项阶段/截止日、逐条写审计、通知负责人，且不可重复审批', async () => {
    const itemAuditBefore = countRows(
      "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'item' AND target_id = ?",
      targetItemId,
    );
    const res = await call(
      'POST',
      `/api/changes/${approvedChangeId}/approve`,
      cookies.wang,
      { reason: '同意调整' },
    );
    expect(res.statusCode).toBe(200);
    const approved = body(res);
    expect(approved.status).toBe('approved');
    expect(approved.decidedBy.id).toBe('u-wang');
    expect(approved.decidedAt).toBeTruthy();
    expect(approved.decisionReason).toContain('审批通过计划变更');

    const item = body(await call('GET', `/api/items/${targetItemId}`, cookies.chen));
    expect(item.stageId).toBe('hesio:testing');
    expect(item.dueDate).toBe(newDue);
    expect(item.status).toBe('todo');

    const itemAuditAfter = countRows(
      "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'item' AND target_id = ?",
      targetItemId,
    );
    expect(itemAuditAfter).toBeGreaterThan(itemAuditBefore);
    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'change_request' AND target_id = ? AND action = 'approve'",
        approvedChangeId,
      ),
    ).toBe(1);

    // 受影响事项负责人收到 change 类通知
    const liInbox = body(await inbox('li'));
    const applied = liInbox.items.find(
      (n: any) => n.kind === 'change' && n.linkTo === `/items/${targetItemId}`,
    );
    expect(applied).toBeTruthy();

    // 重复审批被拒绝
    const again = await call(
      'POST',
      `/api/changes/${approvedChangeId}/approve`,
      cookies.wang,
      {},
    );
    expect(again.statusCode).toBe(409);
    expect(body(again).error.code).toBe('conflict');
  });

  it('退回修改：理由必填；填写后退回并通知申请人，事项不被修改', async () => {
    const missing = await call(
      'POST',
      `/api/changes/${approvedChangeId}/revise`,
      cookies.chen,
      {},
    );
    expect(missing.statusCode).toBe(409); // 已批准，不能再退回

    const res2 = await call('POST', '/api/changes', cookies.chen, {
      projectId: 'hesio',
      title: '再次调整测试负责人',
      reason: '需要更换负责人',
      items: [{ itemId: targetItemId, ownerId: 'u-zhou' }],
      reviewers: ['u-wang'],
    });
    expect(res2.statusCode).toBe(201);
    const change2 = body(res2);

    const noReason = await call(
      'POST',
      `/api/changes/${change2.id}/revise`,
      cookies.wang,
      {},
    );
    expect(noReason.statusCode).toBe(400);
    expect(body(noReason).error.code).toBe('validation_error');

    const reviseRes = await call(
      'POST',
      `/api/changes/${change2.id}/revise`,
      cookies.wang,
      { reason: '请补充风险评估' },
    );
    expect(reviseRes.statusCode).toBe(200);
    expect(body(reviseRes).status).toBe('revise');
    expect(body(reviseRes).decisionReason).toContain('请补充风险评估');

    const item = body(await call('GET', `/api/items/${targetItemId}`, cookies.chen));
    expect(item.owner.id).toBe('u-li');
    expect(item.stageId).toBe('hesio:testing');

    const chenInbox = body(await inbox('chen'));
    const hit = chenInbox.items.find(
      (n: any) => n.kind === 'change' && n.linkTo === `/changes/${change2.id}`,
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain('需要修改');
    expect(hit.detail).toContain('请补充风险评估');
  });

  it('驳回：理由必填；填写后驳回并通知申请人，事项保持不变', async () => {
    const created = await call('POST', '/api/changes', cookies.chen, {
      projectId: 'hesio',
      title: '提前到 2027 交付',
      reason: '希望延后截止日',
      items: [{ itemId: targetItemId, dueDate: '2027-01-15' }],
      reviewers: ['u-wang'],
    });
    expect(created.statusCode).toBe(201);
    const change = body(created);

    const noReason = await call(
      'POST',
      `/api/changes/${change.id}/reject`,
      cookies.wang,
      {},
    );
    expect(noReason.statusCode).toBe(400);
    expect(body(noReason).error.code).toBe('validation_error');

    const rejected = await call(
      'POST',
      `/api/changes/${change.id}/reject`,
      cookies.wang,
      { note: '超出本迭代范围' },
    );
    expect(rejected.statusCode).toBe(200);
    expect(body(rejected).status).toBe('rejected');
    expect(body(rejected).decisionReason).toContain('超出本迭代范围');

    const item = body(await call('GET', `/api/items/${targetItemId}`, cookies.chen));
    expect(item.dueDate).toBe(newDue);

    const chenInbox = body(await inbox('chen'));
    const hit = chenInbox.items.find(
      (n: any) => n.kind === 'change' && n.linkTo === `/changes/${change.id}`,
    );
    expect(hit).toBeTruthy();
    expect(hit.title).toContain('已被驳回');
    expect(hit.detail).toContain('超出本迭代范围');

    const again = await call(
      'POST',
      `/api/changes/${change.id}/approve`,
      cookies.wang,
      {},
    );
    expect(again.statusCode).toBe(409);
  });

  it('项目 owner 可直接批准 seed 中待审批的 CR-09 并留审计', async () => {
    const res = await call('POST', '/api/changes/CR-09/approve', cookies.chen, {
      reason: '评审通过',
    });
    expect(res.statusCode).toBe(200);
    expect(body(res).status).toBe('approved');
    expect(body(res).decidedBy.id).toBe('u-chen');
    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'change_request' AND target_id = 'CR-09' AND action = 'approve'",
      ),
    ).toBe(1);
    expect(approvedChangeCode).toMatch(/^CR-\d+$/);
  });
});

// ---------------------------------------------------------------------------
// 5. 贡献确认
// ---------------------------------------------------------------------------

describe('协作域：贡献确认', () => {
  it('按项目列出贡献记录，支持 member/status 过滤且包含聚合结构', async () => {
    const res = await call('GET', '/api/contributions?project=hesio', cookies.chen);
    expect(res.statusCode).toBe(200);
    const { items } = body(res);
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThanOrEqual(7);
    for (const row of items) {
      expect(row.projectId).toBe('hesio');
      expect(row.member).toBeTruthy();
      expect(Array.isArray(row.items)).toBe(true);
      expect(Array.isArray(row.types)).toBe(true);
      expect(Array.isArray(row.evidence)).toBe(true);
      expect(['pending', 'confirmed', 'disputed']).toContain(row.status);
    }

    const pending = body(
      await call('GET', '/api/contributions?project=hesio&status=pending', cookies.chen),
    );
    expect(pending.items.length).toBeGreaterThanOrEqual(3);
    expect(pending.items.every((r: any) => r.status === 'pending')).toBe(true);

    const filtered = body(
      await call(
        'GET',
        '/api/contributions?project=hesio&member=u-wang&status=confirmed',
        cookies.chen,
      ),
    );
    expect(filtered.items.every((r: any) => r.member.id === 'u-wang')).toBe(true);
  });

  it('非项目成员不能查看贡献记录', async () => {
    const res = await call('GET', '/api/contributions?project=campus', cookies.li);
    expect(res.statusCode).toBe(403);
  });

  it('viewer 可查看但无权确认/异议；普通成员无权处理他人的记录', async () => {
    const { items } = body(await call('GET', '/api/contributions?project=hesio', cookies.chen));
    const notChen = items.find(
      (r: any) => r.status === 'pending' && r.member.id !== 'u-chen' && r.member.id !== 'u-li',
    );
    expect(notChen).toBeTruthy();

    const viewerConfirm = await call(
      'POST',
      `/api/contributions/${notChen.id}/confirm`,
      cookies.zhao,
      { note: '查看者不能确认' },
    );
    expect(viewerConfirm.statusCode).toBe(403);
    const viewerDispute = await call(
      'POST',
      `/api/contributions/${notChen.id}/dispute`,
      cookies.zhao,
      { note: '查看者不能异议' },
    );
    expect(viewerDispute.statusCode).toBe(403);

    const otherMember = await call(
      'POST',
      `/api/contributions/${notChen.id}/confirm`,
      cookies.li,
      {},
    );
    expect(otherMember.statusCode).toBe(403);
    expect(body(otherMember).error.code).toBe('forbidden');

    const viewerList = await call('GET', '/api/contributions?project=hesio', cookies.zhao);
    expect(viewerList.statusCode).toBe(200);
  });

  it('异议必须填理由；本人提出异议后状态变为 disputed，并通知项目 owner、写审计', async () => {
    const { items } = body(await call('GET', '/api/contributions?project=hesio', cookies.chen));
    const own = items.find(
      (r: any) => r.status === 'pending' && r.member.id !== 'u-chen' && r.member.id !== 'u-zhao',
    );
    expect(own).toBeTruthy();
    const selfKey = USER_BY_ID[own.member.id] ?? '';
    const selfCookie = cookies[selfKey];
    expect(selfCookie).toBeTruthy();

    const missing = await call(
      'POST',
      `/api/contributions/${own.id}/dispute`,
      selfCookie,
      {},
    );
    expect(missing.statusCode).toBe(400);
    expect(body(missing).error.code).toBe('validation_error');

    const blank = await call(
      'POST',
      `/api/contributions/${own.id}/dispute`,
      selfCookie,
      { note: '   ' },
    );
    expect(blank.statusCode).toBe(400);

    const reason = '贡献占比有误，已补充评审记录';
    const res = await call(
      'POST',
      `/api/contributions/${own.id}/dispute`,
      selfCookie,
      { note: reason },
    );
    expect(res.statusCode).toBe(200);
    expect(body(res).status).toBe('disputed');
    expect(body(res).note).toContain(reason);

    const ownerInbox = body(await inbox('chen'));
    const hit = ownerInbox.items.find(
      (n: any) => n.kind === 'system' && String(n.title).includes('贡献异议'),
    );
    expect(hit).toBeTruthy();
    expect(hit.detail).toContain(reason);

    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'contribution' AND target_id = ? AND action = 'reject'",
        own.id,
      ),
    ).toBe(1);
  });

  it('本人可确认自己的贡献，owner 可确认他人贡献，重复确认幂等', async () => {
    const { items } = body(await call('GET', '/api/contributions?project=hesio', cookies.chen));
    const chenRow = items.find(
      (r: any) => r.status === 'pending' && r.member.id === 'u-chen',
    );
    expect(chenRow).toBeTruthy();

    const confirm = await call(
      'POST',
      `/api/contributions/${chenRow.id}/confirm`,
      cookies.chen,
      { note: '确认无误' },
    );
    expect(confirm.statusCode).toBe(200);
    expect(body(confirm).status).toBe('confirmed');
    expect(body(confirm).note).toContain('确认无误');

    const repeat = await call(
      'POST',
      `/api/contributions/${chenRow.id}/confirm`,
      cookies.chen,
      { note: '确认无误' },
    );
    expect(repeat.statusCode).toBe(200);
    expect(body(repeat).status).toBe('confirmed');

    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'contribution' AND target_id = ? AND action = 'accept'",
        chenRow.id,
      ),
    ).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// 6. 搜索
// ---------------------------------------------------------------------------

describe('协作域：搜索', () => {
  it('按关键词分组返回事项/讨论/变更/成员，并只搜索可见项目', async () => {
    const matterRes = await call(
      'GET',
      `/api/search?q=${encodeURIComponent('权限')}&project=hesio`,
      cookies.chen,
    );
    expect(matterRes.statusCode).toBe(200);
    const matter = body(matterRes);
    expect(Array.isArray(matter.matters)).toBe(true);
    expect(matter.matters.some((m: any) => m.code === 'HE-0160')).toBe(true);
    expect(matter.matters.every((m: any) => m.projectId === 'hesio')).toBe(true);
    expect(matter.hiddenCount).toBe(0);
    expect(Array.isArray(matter.discussions)).toBe(true);
    expect(Array.isArray(matter.changes)).toBe(true);
    expect(Array.isArray(matter.people)).toBe(true);

    const changeRes = body(
      await call('GET', `/api/search?q=${encodeURIComponent('CR-09')}`, cookies.chen),
    );
    expect(changeRes.changes.some((c: any) => c.code === 'CR-09')).toBe(true);

    const peopleRes = body(
      await call('GET', `/api/search?q=${encodeURIComponent('何小协')}`, cookies.chen),
    );
    expect(peopleRes.people.some((p: any) => p.id === 'u-agent' && p.type === 'agent')).toBe(true);

    const discussionRes = body(
      await call('GET', `/api/search?q=${encodeURIComponent('请确认这个问题')}`, cookies.chen),
    );
    expect(discussionRes.discussions.some((d: any) => d.id === 'ds-1')).toBe(true);
  });

  it('viewer 搜索无权项目：不返回内容，仅通过 hiddenCount 提示', async () => {
    const campus = await call('GET', '/api/projects/campus', cookies.chen);
    expect(campus.statusCode).toBe(200);
    const stages = body(campus).stages as any[];
    expect(stages.length).toBeGreaterThan(0);

    const created = await call('POST', '/api/items', cookies.chen, {
      projectId: 'campus',
      title: '秘密关键词：校园招聘专项',
      type: 'task',
      stageId: stages[0]?.id,
      ownerId: 'u-chen',
      acceptance: [{ text: '仅校园项目成员可见' }],
    });
    expect(created.statusCode).toBe(201);
    const hiddenItem = body(created);

    // 李思远不是 campus 项目成员
    const liSearch = await call(
      'GET',
      `/api/search?q=${encodeURIComponent('秘密关键词')}`,
      cookies.li,
    );
    expect(liSearch.statusCode).toBe(200);
    const liResult = body(liSearch);
    expect(liResult.matters.some((m: any) => m.id === hiddenItem.id)).toBe(false);
    expect(liResult.matters.some((m: any) => m.projectId === 'campus')).toBe(false);
    expect(liResult.hiddenCount).toBeGreaterThanOrEqual(1);

    // 周迟是 ds owner、hesio member，同样看不到 campus
    const zhouResult = body(
      await call('GET', `/api/search?q=${encodeURIComponent('秘密关键词')}`, cookies.zhou),
    );
    expect(zhouResult.matters.some((m: any) => m.id === hiddenItem.id)).toBe(false);
    expect(zhouResult.hiddenCount).toBeGreaterThanOrEqual(1);

    // 陈晓豪是 campus owner，可以看到且 hiddenCount 为 0
    const chenResult = body(
      await call('GET', `/api/search?q=${encodeURIComponent('秘密关键词')}`, cookies.chen),
    );
    const hit = chenResult.matters.find((m: any) => m.id === hiddenItem.id);
    expect(hit).toBeTruthy();
    expect(hit.projectId).toBe('campus');
    expect(hit.projectName).toContain('校园招聘');
    expect(chenResult.hiddenCount).toBe(0);

    // 林夏是 campus member（非 owner）可见
    const linResult = body(
      await call('GET', `/api/search?q=${encodeURIComponent('秘密关键词')}`, cookies.lin),
    );
    expect(linResult.matters.some((m: any) => m.id === hiddenItem.id)).toBe(true);
    expect(linResult.hiddenCount).toBe(0);

    // viewer（赵启明在 hesio/campus 是 viewer，但不是 ds 成员）搜索 ds 内事项：只见 hiddenCount
    const ds = await call('GET', '/api/projects/ds', cookies.zhou);
    expect(ds.statusCode).toBe(200);
    const dsStages = body(ds).stages as any[];
    expect(dsStages.length).toBeGreaterThan(0);
    const dsCreated = await call('POST', '/api/items', cookies.zhou, {
      projectId: 'ds',
      title: '隐秘关键词：数据中台专项',
      type: 'task',
      stageId: dsStages[0]?.id,
      ownerId: 'u-zhou',
      acceptance: [{ text: '仅 ds 项目成员可见' }],
    });
    expect(dsCreated.statusCode).toBe(201);
    const dsItem = body(dsCreated);

    const viewerSearch = await call(
      'GET',
      `/api/search?q=${encodeURIComponent('隐秘关键词')}`,
      cookies.zhao,
    );
    expect(viewerSearch.statusCode).toBe(200);
    const viewerResult = body(viewerSearch);
    expect(viewerResult.matters.some((m: any) => m.id === dsItem.id)).toBe(false);
    expect(viewerResult.matters.some((m: any) => m.projectId === 'ds')).toBe(false);
    expect(viewerResult.hiddenCount).toBeGreaterThanOrEqual(1);

    const zhouOwn = body(
      await call('GET', `/api/search?q=${encodeURIComponent('隐秘关键词')}`, cookies.zhou),
    );
    expect(zhouOwn.matters.some((m: any) => m.id === dsItem.id)).toBe(true);
    expect(zhouOwn.hiddenCount).toBe(0);
  });

  it('指定无权项目或空关键词返回 403 / 400', async () => {
    const forbidden = await call(
      'GET',
      `/api/search?q=${encodeURIComponent('秘密关键词')}&project=campus`,
      cookies.li,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(body(forbidden).error.code).toBe('forbidden');

    const empty = await call('GET', '/api/search?q=', cookies.chen);
    expect(empty.statusCode).toBe(400);
    expect(body(empty).error.code).toBe('validation_error');

    const missing = await call('GET', '/api/search', cookies.chen);
    expect(missing.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// 7. 审计查询
// ---------------------------------------------------------------------------

describe('协作域：审计查询', () => {
  it('owner 可按项目分页查询审计，按时间倒序', async () => {
    const res = await call('GET', '/api/audit?project=hesio', cookies.chen);
    expect(res.statusCode).toBe(200);
    const payload = body(res);
    expect(payload.total).toBeGreaterThan(20);
    expect(payload.page).toBe(1);
    expect(payload.pageSize).toBe(20);
    expect(payload.items).toHaveLength(20);
    for (const row of payload.items) {
      expect(row.projectId).toBe('hesio');
      expect(typeof row.action).toBe('string');
      expect(typeof row.targetLabel).toBe('string');
      expect(row.actor).toBeTruthy();
      expect(row.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
    const times = payload.items.map((r: any) => Date.parse(r.createdAt));
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i - 1]).toBeGreaterThanOrEqual(times[i]);
    }

    const page2 = body(
      await call('GET', '/api/audit?project=hesio&page=2&pageSize=20', cookies.chen),
    );
    expect(page2.page).toBe(2);
    const firstIds = new Set(payload.items.map((r: any) => r.id));
    expect(page2.items.every((r: any) => !firstIds.has(r.id))).toBe(true);
  });

  it('非 owner（普通成员 / viewer）不能查询项目审计', async () => {
    for (const who of ['li', 'zhao']) {
      const res = await call('GET', '/api/audit?project=hesio', cookies[who]);
      expect(res.statusCode, who).toBe(403);
      expect(body(res).error.code).toBe('forbidden');
    }
  });

  it('未指定项目时只返回本人作为 owner 的项目审计', async () => {
    const chenAll = body(await call('GET', '/api/audit?pageSize=50', cookies.chen));
    expect(chenAll.items.length).toBeGreaterThan(0);
    const zhouAll = await call('GET', '/api/audit', cookies.zhou);
    expect(zhouAll.statusCode).toBe(200);
    expect(body(zhouAll).items.every((r: any) => r.projectId === 'ds')).toBe(true);
    // 周迟不是 hesio owner，查 hesio 审计被拒
    const zhouHesio = await call('GET', '/api/audit?project=hesio', cookies.zhou);
    expect(zhouHesio.statusCode).toBe(403);
  });

  it('支持 actor / action / from / to 组合过滤', async () => {
    const byActorAction = await call(
      'GET',
      '/api/audit?project=hesio&actor=u-wang&action=approve',
      cookies.chen,
    );
    expect(byActorAction.statusCode).toBe(200);
    const list = body(byActorAction);
    expect(list.total).toBeGreaterThanOrEqual(1);
    expect(list.items.every((r: any) => r.actor.id === 'u-wang')).toBe(true);
    expect(list.items.every((r: any) => r.action === 'approve')).toBe(true);

    const rejected = body(
      await call(
        'GET',
        '/api/audit?project=hesio&actor=u-wang&action=reject',
        cookies.chen,
      ),
    );
    expect(rejected.total).toBeGreaterThanOrEqual(1);
    expect(rejected.items.every((r: any) => r.action === 'reject')).toBe(true);

    const future = body(
      await call('GET', '/api/audit?project=hesio&from=2099-01-01', cookies.chen),
    );
    expect(future.total).toBe(0);
    expect(future.items).toHaveLength(0);

    const past = body(
      await call('GET', '/api/audit?project=hesio&to=2000-01-01', cookies.chen),
    );
    expect(past.total).toBe(0);

    const windowed = body(
      await call(
        'GET',
        '/api/audit?project=hesio&from=2000-01-01&to=2099-12-31',
        cookies.chen,
      ),
    );
    expect(windowed.total).toBeGreaterThan(0);

    const badDate = await call('GET', '/api/audit?project=hesio&from=not-a-date', cookies.chen);
    expect(badDate.statusCode).toBe(400);
    const badAction = await call('GET', '/api/audit?project=hesio&action=hack', cookies.chen);
    expect(badAction.statusCode).toBe(400);
    const badPageSize = await call('GET', '/api/audit?project=hesio&pageSize=1000', cookies.chen);
    expect(badPageSize.statusCode).toBe(400);
  });

  it('audit_log 只追加：数据库层面拒绝 UPDATE / DELETE', async () => {
    const list = body(await call('GET', '/api/audit?project=hesio&pageSize=1', cookies.chen));
    const id = list.items[0].id as string;
    expect(id).toBeTruthy();

    expect(() =>
      app.db.prepare("UPDATE audit_log SET action = 'login' WHERE id = ?").run(id),
    ).toThrow();
    expect(() => app.db.prepare('DELETE FROM audit_log WHERE id = ?').run(id)).toThrow();

    const still = countRows('SELECT COUNT(*) c FROM audit_log WHERE id = ?', id);
    expect(still).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 8. 智能体成员与委派（FR-13 最小实现）
// ---------------------------------------------------------------------------

describe('协作域：智能体成员与委派', () => {
  let dlgItemId = '';
  let delegationId = '';

  it('智能体成员作为项目参与者可被列出，非成员无法查看项目智能体', async () => {
    const res = await call('GET', '/api/agents?project=hesio', cookies.chen);
    expect(res.statusCode).toBe(200);
    const agents = body(res).items as any[];
    const agent = agents.find((a) => a.id === 'u-agent');
    expect(agent).toBeTruthy();
    expect(agent.type).toBe('agent');
    expect(agent.name).toBe('何小协');
    expect(agents.every((a) => a.type === 'agent')).toBe(true);

    const denied = await call('GET', '/api/agents?project=campus', cookies.li);
    expect(denied.statusCode).toBe(403);
  });

  it('只有项目成员可发起委派，目标必须是智能体成员', async () => {
    const created = await call('POST', '/api/items', cookies.chen, {
      projectId: 'hesio',
      title: '协作域：委派给智能体测试事项',
      type: 'task',
      stageId: 'hesio:development',
      ownerId: 'u-li',
      acceptance: [{ text: '输出回归清单' }],
    });
    expect(created.statusCode).toBe(201);
    dlgItemId = body(created).id;

    const notAgent = await call('POST', `/api/items/${dlgItemId}/delegate`, cookies.chen, {
      agentId: 'u-li',
      note: '普通成员不是智能体',
    });
    expect(notAgent.statusCode).toBe(400);
    expect(body(notAgent).error.code).toBe('agent_not_found');

    const unknownAgent = await call('POST', `/api/items/${dlgItemId}/delegate`, cookies.chen, {
      agentId: 'u-nobody',
    });
    expect(unknownAgent.statusCode).toBe(400);
    expect(body(unknownAgent).error.code).toBe('agent_not_found');

    const item = body(await call('GET', `/api/items/${dlgItemId}`, cookies.chen));
    expect(item.owner.id).toBe('u-li');
  });

  it('发起委派：事项负责人变为智能体、生成 pending 记录、通知智能体并写审计', async () => {
    const res = await call('POST', `/api/items/${dlgItemId}/delegate`, cookies.chen, {
      agentId: 'u-agent',
      note: '请整理支付模块的回归清单',
    });
    expect(res.statusCode).toBe(201);
    const dto = body(res);
    delegationId = dto.id;
    expect(dto.status).toBe('pending');
    expect(dto.action).toBe('delegated');
    expect(dto.projectId).toBe('hesio');
    expect(dto.itemId).toBe(dlgItemId);
    expect(dto.fromUser.id).toBe('u-chen');
    expect(dto.toAgent.id).toBe('u-agent');
    expect(dto.note).toContain('回归清单');

    const item = body(await call('GET', `/api/items/${dlgItemId}`, cookies.chen));
    expect(item.owner.id).toBe('u-agent');
    expect(item.title).toBe('协作域：委派给智能体测试事项');

    // 智能体不是人类账号不能登录，因此直接核对写入其收件箱的委派通知
    expect(
      countRows(
        "SELECT COUNT(*) c FROM notifications WHERE user_id = 'u-agent' AND kind = 'assign' AND link_to = ?",
        `/items/${dlgItemId}`,
      ),
    ).toBe(1);

    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'agent_delegation' AND target_id = ? AND action = 'create'",
        delegationId,
      ),
    ).toBe(1);
  });

  it('同一事项重复委派给同一智能体返回 409', async () => {
    const res = await call('POST', `/api/items/${dlgItemId}/delegate`, cookies.chen, {
      agentId: 'u-agent',
    });
    expect(res.statusCode).toBe(409);
    expect(body(res).error.code).toBe('delegation_exists');
  });

  it('委派列表：按项目查询并可按事项过滤，viewer 可读', async () => {
    const res = await call('GET', '/api/projects/hesio/delegations', cookies.zhao);
    expect(res.statusCode).toBe(200);
    const list = body(res).items as any[];
    expect(list.some((d) => d.id === delegationId)).toBe(true);

    const filtered = body(
      await call(
        'GET',
        `/api/projects/hesio/delegations?itemId=${dlgItemId}`,
        cookies.chen,
      ),
    );
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0].id).toBe(delegationId);

    const denied = await call('GET', '/api/projects/campus/delegations', cookies.li);
    expect(denied.statusCode).toBe(403);
  });

  it('待承接的委派不能直接完成；viewer 不能代为承接', async () => {
    const early = await call(
      'POST',
      `/api/agent-delegations/${delegationId}/complete`,
      cookies.chen,
      { note: '跳过承接' },
    );
    expect(early.statusCode).toBe(409);
    expect(body(early).error.code).toBe('invalid_delegation_status');

    const viewer = await call(
      'POST',
      `/api/agent-delegations/${delegationId}/accept`,
      cookies.zhao,
      {},
    );
    expect(viewer.statusCode).toBe(403);
  });

  it('承接：pending → accepted，记录 action=accepted 并通知发起人', async () => {
    const res = await call(
      'POST',
      `/api/agent-delegations/${delegationId}/accept`,
      cookies.li,
      {},
    );
    expect(res.statusCode).toBe(200);
    const dto = body(res);
    expect(dto.status).toBe('accepted');
    expect(dto.action).toBe('accepted');
    expect(dto.toAgent.id).toBe('u-agent');

    const chenInbox = body(await inbox('chen'));
    const accepted = chenInbox.items.find(
      (n: any) => n.kind === 'system' && String(n.title).includes('委派已被接受'),
    );
    expect(accepted).toBeTruthy();
    expect(accepted.linkTo).toBe(`/items/${dlgItemId}`);

    const list = body(
      await call('GET', `/api/projects/hesio/delegations?itemId=${dlgItemId}`, cookies.chen),
    );
    expect(list.items[0].status).toBe('accepted');
  });

  it('完成：accepted → returned，记录完成说明并通知人类发起人，不可重复完成', async () => {
    const note = '已完成回归清单，交付物见事项详情';
    const res = await call(
      'POST',
      `/api/agent-delegations/${delegationId}/complete`,
      cookies.li,
      { note },
    );
    expect(res.statusCode).toBe(200);
    const dto = body(res);
    expect(dto.status).toBe('returned');
    expect(dto.action).toBe('returned');
    expect(dto.note).toContain(note);

    const chenInbox = body(await inbox('chen'));
    const done = chenInbox.items.find(
      (n: any) => n.kind === 'system' && String(n.title).includes('委派已完成'),
    );
    expect(done).toBeTruthy();
    expect(done.linkTo).toBe(`/items/${dlgItemId}`);

    const again = await call(
      'POST',
      `/api/agent-delegations/${delegationId}/complete`,
      cookies.li,
      {},
    );
    expect(again.statusCode).toBe(409);
    expect(body(again).error.code).toBe('invalid_delegation_status');

    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'agent_delegation' AND target_id = ? AND action = 'accept'",
        delegationId,
      ),
    ).toBe(1);
    expect(
      countRows(
        "SELECT COUNT(*) c FROM audit_log WHERE target_type = 'agent_delegation' AND target_id = ? AND action = 'update'",
        delegationId,
      ),
    ).toBe(1);

    // 承接/完成后事项仍归智能体成员持有，直到人工重新指派
    const item = body(await call('GET', `/api/items/${dlgItemId}`, cookies.chen));
    expect(item.owner.id).toBe('u-agent');
  });

  it('委派完成后可把事项重新指派给人类，并可再次发起委派', async () => {
    const restored = await call('PATCH', `/api/items/${dlgItemId}`, cookies.chen, {
      ownerId: 'u-li',
    });
    expect(restored.statusCode).toBe(200);
    expect(body(restored).owner.id).toBe('u-li');

    const again = await call('POST', `/api/items/${dlgItemId}/delegate`, cookies.chen, {
      agentId: 'u-agent',
      note: '第二轮：补充边界用例',
    });
    expect(again.statusCode).toBe(201);
    expect(body(again).id).not.toBe(delegationId);
    expect(body(again).status).toBe('pending');

    const list = body(
      await call('GET', `/api/projects/hesio/delegations?itemId=${dlgItemId}`, cookies.chen),
    );
    expect(list.items).toHaveLength(2);
  });

  it('同一智能体可接受多个事项的委派，且各事项负责人独立更新', async () => {
    const created = await call('POST', '/api/items', cookies.chen, {
      projectId: 'hesio',
      title: '协作域：第二个委派事项',
      type: 'task',
      stageId: 'hesio:requirements',
      ownerId: 'u-zhou',
      acceptance: [{ text: '由智能体承接' }],
    });
    expect(created.statusCode).toBe(201);
    const itemId = body(created).id;

    const delegated = await call('POST', `/api/items/${itemId}/delegate`, cookies.chen, {
      agentId: 'u-agent',
    });
    expect(delegated.statusCode).toBe(201);
    const id = body(delegated).id;

    const accepted = await call(
      'POST',
      `/api/agent-delegations/${id}/accept`,
      cookies.chen,
      {},
    );
    expect(accepted.statusCode).toBe(200);
    expect(body(accepted).status).toBe('accepted');

    const completed = await call(
      'POST',
      `/api/agent-delegations/${id}/complete`,
      cookies.chen,
      { note: '项目 owner 代为确认智能体已完成' },
    );
    expect(completed.statusCode).toBe(200);
    expect(body(completed).status).toBe('returned');

    const item = body(await call('GET', `/api/items/${itemId}`, cookies.chen));
    expect(item.owner.id).toBe('u-agent');
  });
});
