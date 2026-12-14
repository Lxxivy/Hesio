import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/db/seed.js';
import type { ItemDto } from '../src/types.js';

const PASSWORD = 'demo1234';
const DEVELOPMENT_STAGE = 'hesio:development';

let app: FastifyInstance;
let chenCookie = '';
let liCookie = '';
let zhaoCookie = '';

interface ApiResponse {
  statusCode: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: () => any;
}

async function login(username: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password: PASSWORD },
  });
  expect(response.statusCode).toBe(200);
  const session = response.cookies.find((cookie) => cookie.name === 'hesio_session');
  return session ? `hesio_session=${session.value}` : '';
}

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  cookie: string,
  payload?: unknown,
): Promise<ApiResponse> {
  // light-my-request's payload type is not re-exported by Fastify, so keep the
  // options bag loosely typed here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const options: any = {
    method,
    url,
    headers: cookie ? { cookie } : {},
  };
  if (payload !== undefined) {
    options.payload = payload;
  }
  return app.inject(options) as unknown as ApiResponse;
}

async function createItem(
  cookie: string,
  overrides: Record<string, unknown> = {},
): Promise<ItemDto> {
  const response = await call('POST', '/api/items', cookie, {
    projectId: 'hesio',
    stageId: DEVELOPMENT_STAGE,
    ownerId: 'u-chen',
    title: `测试事项 ${Math.random().toString(36).slice(2, 8)}`,
    acceptance: [{ text: '接口返回成功' }],
    ...overrides,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ItemDto;
}

function auditRows(targetId: string): Array<{
  action: string;
  target_type: string;
  target_id: string;
  actor_id: string | null;
  detail: string | null;
  ip: string | null;
}> {
  return app.db
    .prepare(
      `SELECT action, target_type, target_id, actor_id, detail, ip
         FROM audit_log WHERE target_id = ? ORDER BY created_at ASC, rowid ASC`,
    )
    .all(targetId) as Array<{
    action: string;
    target_type: string;
    target_id: string;
    actor_id: string | null;
    detail: string | null;
    ip: string | null;
  }>;
}

beforeAll(async () => {
  app = await buildApp({ databasePath: ':memory:', logger: false });
  await seedDatabase(app.db);
  await app.ready();
  chenCookie = await login('chen');
  liCookie = await login('li');
  zhaoCookie = await login('zhao');
});

afterAll(async () => {
  await app.close();
});

describe('item state machine', () => {
  it('walks the happy path draft → todo → doing → review → done and audits each hop', async () => {
    const item = await createItem(chenCookie, { status: 'draft' });
    expect(item.status).toBe('draft');

    const todo = await call('PATCH', `/api/items/${item.id}`, chenCookie, {
      status: 'todo',
    });
    expect(todo.statusCode).toBe(200);
    expect((todo.json() as ItemDto).status).toBe('todo');

    const doing = await call('PATCH', `/api/items/${item.id}`, chenCookie, {
      status: 'doing',
    });
    expect(doing.statusCode).toBe(200);
    expect((doing.json() as ItemDto).status).toBe('doing');

    const review = await call('PATCH', `/api/items/${item.id}`, chenCookie, {
      status: 'review',
    });
    expect(review.statusCode).toBe(200);
    expect((review.json() as ItemDto).status).toBe('review');

    const done = await call('PATCH', `/api/items/${item.id}`, chenCookie, {
      status: 'done',
    });
    expect(done.statusCode).toBe(200);
    expect((done.json() as ItemDto).status).toBe('done');

    const audits = auditRows(item.id);
    const transitionRows = audits.filter(
      (row) => row.action === 'update' || row.action === 'accept',
    );
    expect(transitionRows.length).toBeGreaterThanOrEqual(4);
    const acceptRow = audits.find((row) => row.action === 'accept');
    expect(acceptRow).toBeDefined();
    expect(acceptRow?.detail).toContain('review → done');
    expect(acceptRow?.ip).toBeTruthy();
    const detail = JSON.parse(acceptRow?.detail ?? '{}') as {
      before?: { status?: string };
      after?: { status?: string };
    };
    expect(detail.before?.status).toBe('review');
    expect(detail.after?.status).toBe('done');
  });

  it('rejects an illegal transition with 409 invalid_transition', async () => {
    // HE-0144 is seeded in review; review may only go to done or back to doing.
    const response = await call('PATCH', '/api/items/HE-0144', chenCookie, {
      status: 'todo',
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('invalid_transition');
  });

  it('requires a reason when review is rejected back to doing', async () => {
    const missing = await call('PATCH', '/api/items/HE-0160', chenCookie, {
      status: 'doing',
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe('validation_error');
    expect(missing.json().error.message).toContain('驳回');

    const rejected = await call('PATCH', '/api/items/HE-0160', chenCookie, {
      status: 'doing',
      reason: '验收条件未覆盖异常分支',
    });
    expect(rejected.statusCode).toBe(200);
    expect((rejected.json() as ItemDto).status).toBe('doing');

    const audit = auditRows('HE-0160').find((row) => row.action === 'reject');
    expect(audit).toBeDefined();
    expect(audit?.detail).toContain('验收条件未覆盖异常分支');
  });
});

describe('blocked items', () => {
  it('registers and clears a block without changing the item status', async () => {
    const before = await call('GET', '/api/items/HE-0135', chenCookie);
    expect(before.statusCode).toBe(200);
    expect((before.json() as ItemDto).status).toBe('todo');

    const blocked = await call('POST', '/api/items/HE-0135/block', chenCookie, {
      reason: '等待设计稿确认',
      waitingOn: 'u-zhou',
    });
    expect(blocked.statusCode).toBe(200);
    const blockedItem = blocked.json() as ItemDto;
    expect(blockedItem.blocked).toBe(true);
    expect(blockedItem.blockReason).toBe('等待设计稿确认');
    expect(blockedItem.status).toBe('todo');

    const duplicate = await call('POST', '/api/items/HE-0135/block', chenCookie, {
      reason: '重复登记',
    });
    expect(duplicate.statusCode).toBe(409);

    const listed = await call(
      'GET',
      '/api/items?project=hesio&blocked=true',
      chenCookie,
    );
    expect(listed.statusCode).toBe(200);
    const listBody = listed.json() as { total: number; items: ItemDto[] };
    expect(listBody.items.every((entry) => entry.blocked)).toBe(true);
    expect(listBody.items.some((entry) => entry.id === 'HE-0135')).toBe(true);
    expect(listBody.total).toBeGreaterThanOrEqual(1);

    const unblocked = await call('DELETE', '/api/items/HE-0135/block', chenCookie);
    expect(unblocked.statusCode).toBe(200);
    const cleared = unblocked.json() as ItemDto;
    expect(cleared.blocked).toBe(false);
    expect(cleared.blockReason).toBeNull();

    const audit = auditRows('HE-0135').find((row) => row.action === 'block');
    expect(audit).toBeDefined();
    expect(audit?.detail).toContain('等待设计稿确认');
  });
});

describe('acceptance and deliverables', () => {
  it('ticks an acceptance condition and records who did it', async () => {
    const detail = (await call('GET', '/api/items/HE-0144', chenCookie)).json() as ItemDto;
    expect(detail.acceptance.length).toBeGreaterThanOrEqual(1);
    const condition = detail.acceptance[0];
    expect(condition).toBeDefined();
    const acceptanceId = condition?.id ?? '';

    const response = await call(
      'PATCH',
      '/api/items/HE-0144/acceptance',
      liCookie,
      { acceptanceId, done: true },
    );
    expect(response.statusCode).toBe(200);
    const updated = response.json() as ItemDto;
    const ticked = updated.acceptance.find((entry) => entry.id === acceptanceId);
    expect(ticked?.done).toBe(true);
    expect(ticked?.doneBy?.id).toBe('u-li');

    const audit = auditRows(acceptanceId).find(
      (row) => row.target_type === 'acceptance',
    );
    expect(audit).toBeDefined();
    expect(audit?.actor_id).toBe('u-li');
    expect(audit?.detail).toContain('"by":"u-li"');
  });

  it('appends deliverable versions without overwriting history', async () => {
    const first = await call(
      'POST',
      '/api/items/HE-0135/deliverables',
      liCookie,
      { name: '回归报告.pdf', size: '1.2MB', notes: '首个版本' },
    );
    expect(first.statusCode).toBe(201);
    const v1 = first.json() as { id: string; version: string; uploadedBy: { id: string } };
    expect(v1.version).toBe('v1');
    expect(v1.uploadedBy.id).toBe('u-li');

    const second = await call(
      'POST',
      '/api/items/HE-0135/deliverables',
      liCookie,
      { name: '回归报告.pdf', size: '1.4MB', version: 'v1.1', notes: '补充用例' },
    );
    expect(second.statusCode).toBe(201);
    expect((second.json() as { version: string }).version).toBe('v1.1');

    const detail = (await call('GET', '/api/items/HE-0135', liCookie)).json() as ItemDto;
    expect(detail.deliverables).toHaveLength(2);
    expect(detail.deliverables[0]?.notes).toBe('首个版本');
    expect(detail.deliverables[1]?.notes).toBe('补充用例');

    const audit = auditRows(v1.id);
    expect(audit[0]?.target_type).toBe('deliverable');
  });
});

describe('dependencies', () => {
  it('rejects dependency cycles and self references with 409/400', async () => {
    const itemA = await createItem(chenCookie, { title: '依赖环 A' });
    const itemB = await createItem(chenCookie, { title: '依赖环 B' });

    const self = await call(
      'POST',
      `/api/items/${itemA.id}/dependencies`,
      chenCookie,
      { dependsOn: itemA.id },
    );
    expect(self.statusCode).toBe(400);

    const addAB = await call(
      'POST',
      `/api/items/${itemA.id}/dependencies`,
      chenCookie,
      { dependsOn: itemB.id },
    );
    expect(addAB.statusCode).toBe(201);
    const dtoA = addAB.json() as ItemDto;
    expect(dtoA.dependsOn.map((entry) => entry.id)).toContain(itemB.id);

    const addBA = await call(
      'POST',
      `/api/items/${itemB.id}/dependencies`,
      chenCookie,
      { dependsOn: itemA.id },
    );
    expect(addBA.statusCode).toBe(409);
    expect(addBA.json().error.code).toBe('dependency_cycle');

    const downstream = await call(
      'GET',
      `/api/items/${itemB.id}/downstream`,
      chenCookie,
    );
    expect(downstream.statusCode).toBe(200);
    const downstreamBody = downstream.json() as { items: Array<{ id: string }> };
    expect(downstreamBody.items.map((entry) => entry.id)).toContain(itemA.id);

    const removed = await call(
      'DELETE',
      `/api/items/${itemA.id}/dependencies/${itemB.id}`,
      chenCookie,
    );
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as ItemDto).dependsOn).toHaveLength(0);

    const missing = await call(
      'DELETE',
      `/api/items/${itemA.id}/dependencies/${itemB.id}`,
      chenCookie,
    );
    expect(missing.statusCode).toBe(404);

    const audit = auditRows(`${itemA.id}->${itemB.id}`);
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(audit[0]?.target_type).toBe('item_dependency');
  });

  it('rejects a dependency on an item from another project', async () => {
    const item = await createItem(chenCookie, { title: '跨项目依赖' });
    const response = await call(
      'POST',
      `/api/items/${item.id}/dependencies`,
      chenCookie,
      { dependsOn: 'HE-0162' },
    );
    expect(response.statusCode).toBe(400);
  });
});

describe('item validation, listing and permissions', () => {
  it('requires title, owner, stage, project and at least one acceptance condition', async () => {
    const base = {
      projectId: 'hesio',
      stageId: DEVELOPMENT_STAGE,
      ownerId: 'u-chen',
      title: '必填校验',
      acceptance: [{ text: '条件' }],
    };

    const noTitle = await call('POST', '/api/items', chenCookie, {
      ...base,
      title: '',
    });
    expect(noTitle.statusCode).toBe(400);

    const noOwner = await call('POST', '/api/items', chenCookie, {
      ...base,
      ownerId: undefined,
    });
    expect(noOwner.statusCode).toBe(400);

    const noStage = await call('POST', '/api/items', chenCookie, {
      ...base,
      stageId: undefined,
    });
    expect(noStage.statusCode).toBe(400);

    const noProject = await call('POST', '/api/items', chenCookie, {
      ...base,
      projectId: undefined,
    });
    expect(noProject.statusCode).toBe(400);

    const noAcceptance = await call('POST', '/api/items', chenCookie, {
      ...base,
      acceptance: [],
    });
    expect(noAcceptance.statusCode).toBe(400);
    expect(noAcceptance.json().error.code).toBe('validation_error');
  });

  it('blocks viewers from mutating items', async () => {
    const patch = await call('PATCH', '/api/items/HE-0146', zhaoCookie, {
      title: '查看者改名',
    });
    expect(patch.statusCode).toBe(403);

    const block = await call('POST', '/api/items/HE-0146/block', zhaoCookie, {
      reason: '查看者阻塞',
    });
    expect(block.statusCode).toBe(403);

    const create = await call('POST', '/api/items', zhaoCookie, {
      projectId: 'hesio',
      stageId: DEVELOPMENT_STAGE,
      ownerId: 'u-chen',
      title: '查看者新建',
      acceptance: [{ text: 'x' }],
    });
    expect(create.statusCode).toBe(403);

    const read = await call('GET', '/api/items/HE-0146', zhaoCookie);
    expect(read.statusCode).toBe(200);
  });

  it('lists items with filters and pagination and hides other projects', async () => {
    const all = await call('GET', '/api/items?page=1&pageSize=5', chenCookie);
    expect(all.statusCode).toBe(200);
    const body = all.json() as { total: number; items: ItemDto[] };
    expect(body.total).toBeGreaterThanOrEqual(21);
    expect(body.items).toHaveLength(5);

    const doing = await call(
      'GET',
      '/api/items?project=hesio&status=doing&owner=u-li',
      chenCookie,
    );
    const doingBody = doing.json() as { items: ItemDto[] };
    expect(doingBody.items.length).toBeGreaterThanOrEqual(1);
    expect(
      doingBody.items.every(
        (entry) => entry.status === 'doing' && entry.owner?.id === 'u-li',
      ),
    ).toBe(true);

    const search = await call(
      'GET',
      `/api/items?q=${encodeURIComponent('登录态')}`,
      chenCookie,
    );
    const searchBody = search.json() as { items: ItemDto[] };
    expect(searchBody.items.some((entry) => entry.id === 'HE-0142')).toBe(true);

    // zhao is not a member of the DS project, so a DS-scoped list is forbidden
    // and the global list never contains DS items.
    const ds = await call('GET', '/api/items?project=ds', zhaoCookie);
    expect(ds.statusCode).toBe(403);
    const zhaoList = await call('GET', '/api/items', zhaoCookie);
    const zhaoBody = zhaoList.json() as { items: ItemDto[] };
    expect(zhaoBody.items.every((entry) => entry.projectId !== 'ds')).toBe(true);
  });

  it('returns 404 for an unknown item', async () => {
    const response = await call('GET', '/api/items/NOPE-0001', chenCookie);
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
  });
});

describe('projects and members', () => {
  it('creates a project with default stages and lets only the owner edit it', async () => {
    const created = await call('POST', '/api/projects', chenCookie, {
      key: 'TEST',
      name: '测试项目',
      goal: '验证项目域接口',
      stages: ['启动', '开发'],
    });
    expect(created.statusCode).toBe(201);
    const project = created.json() as {
      id: string;
      key: string;
      role: string;
      stages: Array<{ id: string; name: string }>;
      members: Array<{ user: { id: string }; role: string }>;
    };
    expect(project.key).toBe('TEST');
    expect(project.role).toBe('owner');
    expect(project.stages).toHaveLength(2);
    expect(project.members).toHaveLength(1);
    expect(project.members[0]?.user.id).toBe('u-chen');

    const list = await call('GET', '/api/projects', chenCookie);
    expect(
      (list.json() as { items: Array<{ id: string }> }).items.some(
        (entry) => entry.id === project.id,
      ),
    ).toBe(true);

    const memberEdit = await call('PATCH', `/api/projects/${project.id}`, liCookie, {
      name: '非负责人修改',
    });
    expect(memberEdit.statusCode).toBe(403);

    const edited = await call('PATCH', `/api/projects/${project.id}`, chenCookie, {
      name: '测试项目（改名）',
    });
    expect(edited.statusCode).toBe(200);
    expect((edited.json() as { name: string }).name).toBe('测试项目（改名）');

    const detail = await call('GET', `/api/projects/${project.id}`, liCookie);
    expect(detail.statusCode).toBe(403);
  });

  it('manages members and transfers the project owner', async () => {
    const created = await call('POST', '/api/projects', chenCookie, {
      key: 'TST2',
      name: '成员管理项目',
    });
    expect(created.statusCode).toBe(201);
    const projectId = (created.json() as { id: string }).id;

    const added = await call('POST', `/api/projects/${projectId}/members`, chenCookie, {
      userId: 'u-li',
      role: 'member',
    });
    expect(added.statusCode).toBe(201);
    expect(
      (added.json() as { items: Array<{ user: { id: string }; role: string }> }).items,
    ).toHaveLength(2);

    const duplicated = await call(
      'POST',
      `/api/projects/${projectId}/members`,
      chenCookie,
      { userId: 'u-li', role: 'member' },
    );
    expect(duplicated.statusCode).toBe(409);

    const secondOwner = await call(
      'POST',
      `/api/projects/${projectId}/members`,
      chenCookie,
      { userId: 'u-wang', role: 'owner' },
    );
    expect(secondOwner.statusCode).toBe(409);

    const addWang = await call(
      'POST',
      `/api/projects/${projectId}/members`,
      chenCookie,
      { userId: 'u-wang', role: 'member' },
    );
    expect(addWang.statusCode).toBe(201);

    const transfer = await call(
      'PATCH',
      `/api/projects/${projectId}/members/u-wang`,
      chenCookie,
      { role: 'owner' },
    );
    expect(transfer.statusCode).toBe(200);
    const roles = (transfer.json() as {
      items: Array<{ user: { id: string }; role: string }>;
    }).items;
    expect(roles.find((entry) => entry.user.id === 'u-wang')?.role).toBe('owner');
    expect(roles.find((entry) => entry.user.id === 'u-chen')?.role).toBe('member');
    const ownerRow = app.db
      .prepare('SELECT owner_id FROM projects WHERE id = ?')
      .get(projectId) as { owner_id: string };
    expect(ownerRow.owner_id).toBe('u-wang');

    // The former owner is now a plain member and can no longer manage members.
    const forbidden = await call('DELETE', `/api/projects/${projectId}/members/u-li`, chenCookie);
    expect(forbidden.statusCode).toBe(403);

    const removed = await call('DELETE', `/api/projects/${projectId}/members/u-li`, liCookie);
    expect(removed.statusCode).toBe(403);

    const wangCookie = await login('wang');
    const removedByOwner = await call(
      'DELETE',
      `/api/projects/${projectId}/members/u-li`,
      wangCookie,
    );
    expect(removedByOwner.statusCode).toBe(200);
    expect(
      (removedByOwner.json() as { items: Array<{ user: { id: string } }> }).items.some(
        (entry) => entry.user.id === 'u-li',
      ),
    ).toBe(false);

    const removeOwner = await call(
      'DELETE',
      `/api/projects/${projectId}/members/u-wang`,
      chenCookie,
    );
    expect(removeOwner.statusCode).toBe(403);

    const audit = app.db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE project_id = ? AND target_type IN ('project','project_member')",
      )
      .get(projectId) as { n: number };
    expect(audit.n).toBeGreaterThanOrEqual(3);
  });
});

describe('item code prefix', () => {
  it('keeps seeded HE-#### codes and continues the HE- prefix for new items', async () => {
    const seededHesio = app.db
      .prepare(
        "SELECT code FROM items WHERE project_id = 'hesio' AND code IN ('HE-0142', 'HE-0146', 'HE-0166') ORDER BY code",
      )
      .all() as Array<{ code: string }>;
    expect(seededHesio.map((row) => row.code)).toEqual(['HE-0142', 'HE-0146', 'HE-0166']);

    const before = app.db
      .prepare(
        "SELECT MAX(CAST(SUBSTR(code, 4) AS INTEGER)) AS max_no FROM items WHERE project_id = 'hesio' AND code LIKE 'HE-%'",
      )
      .get() as { max_no: number };
    expect(before.max_no).toBeGreaterThanOrEqual(166);

    const first = await createItem(chenCookie, { title: '编号前缀回归 A' });
    const second = await createItem(chenCookie, { title: '编号前缀回归 B' });
    expect(first.code).toMatch(/^HE-\d{4}$/);
    expect(first.code).toBe(`HE-${String(before.max_no + 1).padStart(4, '0')}`);
    expect(second.code).toBe(`HE-${String(before.max_no + 2).padStart(4, '0')}`);
    expect(Number(first.code.slice(3))).toBeGreaterThanOrEqual(143);
    expect(first.code.startsWith('HES-')).toBe(false);

    const legacyPrefix = app.db
      .prepare("SELECT COUNT(*) AS n FROM items WHERE code LIKE 'HES-%'")
      .get() as { n: number };
    expect(legacyPrefix.n).toBe(0);

    const duplicates = app.db
      .prepare('SELECT code, COUNT(*) AS n FROM items GROUP BY code HAVING n > 1')
      .all() as Array<{ code: string; n: number }>;
    expect(duplicates).toEqual([]);
  });
});
