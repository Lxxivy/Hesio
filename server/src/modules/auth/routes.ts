import { compareSync } from 'bcryptjs';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../../lib/audit.js';
import { AppError, parseInput } from '../../lib/errors.js';
import { toUserPublic, type UserRow } from '../../lib/serialize.js';
import {
  SESSION_COOKIE,
  createSession,
  deleteSessionByToken,
  sessionCookieOptions,
} from './session.js';

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(120),
  password: z.string().min(1, '请输入密码').max(200),
});

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post('/auth/login', async (request, reply) => {
    const body = parseInput(loginSchema, request.body);

    const user = app.db
      .prepare(
        `SELECT * FROM users
          WHERE type = 'human'
            AND (username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE)`,
      )
      .get(body.username, body.username) as UserRow | undefined;

    if (!user || !user.password_hash || !compareSync(body.password, user.password_hash)) {
      request.log.warn({ username: body.username }, 'login failed');
      throw new AppError(401, 'invalid_credentials', '用户名或密码不正确');
    }

    const previousToken = request.cookies[SESSION_COOKIE];
    deleteSessionByToken(app.db, previousToken, app.config.sessionSecret);

    const session = createSession(app.db, user.id, {
      ttlDays: app.config.sessionTtlDays,
      ip: request.ip,
      userAgent: request.headers['user-agent'] ?? null,
    }, app.config.sessionSecret);

    recordAudit(app.db, {
      actorId: user.id,
      actorName: user.name,
      action: 'login',
      targetType: 'session',
      targetId: session.sessionId,
      targetLabel: `登录 ${user.username}`,
      ip: request.ip,
      detail: request.headers['user-agent'] ?? null,
    });

    reply.setCookie(
      SESSION_COOKIE,
      session.token,
      sessionCookieOptions(app.config),
    );
    return reply.code(200).send({ user: toUserPublic(user) });
  });

  app.post('/auth/logout', async (request, reply) => {
    const user = request.currentUser;
    if (user) {
      recordAudit(app.db, {
        actorId: user.id,
        actorName: user.name,
        action: 'logout',
        targetType: 'session',
        targetId: request.currentSessionId,
        targetLabel: `登出 ${user.username}`,
        ip: request.ip,
      });
      deleteSessionByToken(
        app.db,
        request.cookies[SESSION_COOKIE],
        app.config.sessionSecret,
      );
    }

    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/auth/me', { preHandler: app.requireAuth }, async (request) => {
    return { user: request.currentUser };
  });
};
