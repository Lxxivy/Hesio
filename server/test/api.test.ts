import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { seedDatabase } from '../src/db/seed.js';

const PASSWORD = 'demo1234';

let app: FastifyInstance;

interface LoginResult {
  cookie: string;
  response: Awaited<ReturnType<FastifyInstance['inject']>>;
}

async function login(username: string, password = PASSWORD): Promise<LoginResult> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
  });
  const session = response.cookies.find((cookie) => cookie.name === 'hesio_session');
  return {
    cookie: session ? `hesio_session=${session.value}` : '',
    response,
  };
}

beforeAll(async () => {
  app = await buildApp({ databasePath: ':memory:', logger: false });
  const seed = await seedDatabase(app.db);
  expect(seed.items).toBeGreaterThanOrEqual(21);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('health', () => {
  it('GET /api/health returns ok + version', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, version: '1.0.0' });
  });
});

describe('auth', () => {
  it('logs in with demo password and sets an httpOnly SameSite=Lax cookie', async () => {
    const { response } = await login('chen');
    expect(response.statusCode).toBe(200);
    const body = response.json() as { user: { id: string; username: string; type: string } };
    expect(body.user.id).toBe('u-chen');
    expect(body.user.username).toBe('chen');
    expect(body.user.type).toBe('human');
    expect(body.user).not.toHaveProperty('password_hash');

    const raw = response.headers['set-cookie'];
    const setCookie = Array.isArray(raw) ? raw.join(';') : String(raw);
    expect(setCookie).toContain('hesio_session=');
    expect(setCookie.toLowerCase()).toContain('httponly');
    expect(setCookie.toLowerCase()).toContain('samesite=lax');
    expect(setCookie.toLowerCase()).toContain('path=/');
  });

  it('rejects a wrong password with 401 invalid_credentials', async () => {
    const { response } = await login('chen', 'not-the-password');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: {
        code: 'invalid_credentials',
        message: '用户名或密码不正确',
      },
    });
  });

  it('returns 401 from /auth/me without a session cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(response.statusCode).toBe(401);
    expect((response.json() as { error: { code: string } }).error.code).toBe('unauthorized');
  });

  it('returns the current user from /auth/me with a session cookie', async () => {
    const { cookie } = await login('chen');
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { user: { id: string; name: string; email: string } };
    expect(body.user.id).toBe('u-chen');
    expect(body.user.name).toBe('陈晓豪');
    expect(body.user.email).toBe('chen.xh@hesio.team');
  });

  it('logs out and invalidates the session', async () => {
    const { cookie } = await login('chen');
    const logout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(204);

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(401);
  });
});

describe('seeded demo data', () => {
  it('contains the required demo dataset', () => {
    const count = (table: string): number =>
      (app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

    // 6 位人类成员 + 1 位 type=agent 的 AI 协作成员（FR-13）
    expect(count('users')).toBe(7);
    expect(count('projects')).toBe(3);
    expect(count('items')).toBeGreaterThanOrEqual(21);
    expect(count('discussions')).toBe(4);
    expect(count('messages')).toBeGreaterThanOrEqual(4);
    expect(count('change_requests')).toBe(3);
    expect(count('audit_log')).toBeGreaterThan(0);
  });

  it('is idempotent (skips a second seed)', async () => {
    const result = await seedDatabase(app.db);
    expect(result.skipped).toBe(true);
    expect(result.items).toBeGreaterThanOrEqual(21);
  });
});

describe('project authorization', () => {
  it('returns 401 for unauthenticated project access', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/projects' });
    expect(response.statusCode).toBe(401);
    expect((response.json() as { error: { code: string } }).error.code).toBe('unauthorized');
  });

  it('lets a viewer read but not write (403 forbidden)', async () => {
    const { cookie, response: loginResponse } = await login('zhao');
    expect(loginResponse.statusCode).toBe(200);

    const read = await app.inject({
      method: 'GET',
      url: '/api/projects/hesio/items?page=1&pageSize=5',
      headers: { cookie },
    });
    expect(read.statusCode).toBe(200);
    const list = read.json() as {
      total: number;
      items: unknown[];
      page: number;
      pageSize: number;
    };
    expect(list.total).toBeGreaterThanOrEqual(21);
    expect(list.items).toHaveLength(5);
    expect(list.page).toBe(1);
    expect(list.pageSize).toBe(5);

    const write = await app.inject({
      method: 'POST',
      url: '/api/projects/hesio/items',
      headers: { cookie },
      payload: { title: 'viewer 不应能创建事项' },
    });
    expect(write.statusCode).toBe(403);
    expect(write.json()).toEqual({
      error: {
        code: 'forbidden',
        message: '当前项目角色无权执行此操作',
      },
    });
  });

  it('rejects a non-member with 403', async () => {
    const { cookie } = await login('zhao');
    const response = await app.inject({
      method: 'GET',
      url: '/api/projects/ds',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    expect((response.json() as { error: { code: string } }).error.code).toBe('forbidden');
  });

  it('lets a member create an item and writes an audit record', async () => {
    const { cookie } = await login('li');
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/hesio/items',
      headers: { cookie },
      payload: {
        title: 'API 契约验证事项',
        type: 'task',
        status: 'todo',
        acceptance: [{ text: '接口返回 201' }],
      },
    });

    expect(response.statusCode).toBe(201);
    const item = response.json() as {
      id: string;
      code: string;
      title: string;
      owner: { id: string };
      status: string;
      acceptance: Array<{ text: string; done: boolean }>;
    };
    expect(item.code).toMatch(/^HE-\d{4}$/);
    expect(item.title).toBe('API 契约验证事项');
    expect(item.owner.id).toBe('u-li');
    expect(item.status).toBe('todo');
    expect(item.acceptance).toHaveLength(1);

    const audit = app.db
      .prepare(
        `SELECT action, target_id AS targetId, actor_id AS actorId
           FROM audit_log WHERE action = 'create' AND target_id = ?`,
      )
      .get(item.id) as { action: string; targetId: string; actorId: string } | undefined;
    expect(audit?.actorId).toBe('u-li');
  });

  it('restricts audit log reads to the project owner', async () => {
    const member = await login('li');
    const denied = await app.inject({
      method: 'GET',
      url: '/api/projects/hesio/audit-logs',
      headers: { cookie: member.cookie },
    });
    expect(denied.statusCode).toBe(403);

    const owner = await login('chen');
    const allowed = await app.inject({
      method: 'GET',
      url: '/api/projects/hesio/audit-logs?page=1&pageSize=10',
      headers: { cookie: owner.cookie },
    });
    expect(allowed.statusCode).toBe(200);
    const body = allowed.json() as {
      total: number;
      items: Array<{ action: string; actor: { id: string } | null }>;
    };
    expect(body.total).toBeGreaterThan(0);
    expect(body.items.length).toBeGreaterThan(0);
  });
});

describe('audit_log append-only guarantee', () => {
  it('rejects UPDATE and DELETE at the database level', () => {
    const row = app.db.prepare('SELECT id FROM audit_log LIMIT 1').get() as
      | { id: string }
      | undefined;
    expect(row).toBeDefined();

    expect(() =>
      app.db
        .prepare('UPDATE audit_log SET detail = ? WHERE id = ?')
        .run('tampered', row?.id),
    ).toThrow(/append-only/i);

    expect(() =>
      app.db.prepare('DELETE FROM audit_log WHERE id = ?').run(row?.id),
    ).toThrow(/append-only/i);

    const count = (
      app.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }
    ).n;
    expect(count).toBeGreaterThan(0);
  });
});
