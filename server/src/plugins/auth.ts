import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from '../db/database.js';
import type { ProjectRole } from '../types.js';
import { errorBody } from '../lib/errors.js';
import {
  SESSION_COOKIE,
  deleteSessionByToken,
  getSessionUser,
} from '../modules/auth/session.js';

/**
 * Registers request authentication state, the `requireAuth` guard and the
 * project-role guard. Authentication itself is non-blocking: routes decide
 * whether a session is required, so `/api/health` and login stay public.
 */
export function registerAuth(app: FastifyInstance, db: DB): void {
  app.decorate('db', db);
  app.decorateRequest('currentUser', null);
  app.decorateRequest('currentSessionId', null);
  app.decorateRequest('projectRole', null);

  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.currentUser) {
      return reply.code(401).send(errorBody('unauthorized', '请先登录'));
    }
  };

  const requireProjectRole = (roles: ProjectRole[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.currentUser) {
        return reply.code(401).send(errorBody('unauthorized', '请先登录'));
      }

      const params = request.params as Record<string, unknown>;
      const projectId =
        typeof params.projectId === 'string' ? params.projectId : undefined;
      if (!projectId) {
        throw new Error('requireProjectRole used on a route without :projectId');
      }

      const membership = db
        .prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?')
        .get(projectId, request.currentUser.id) as { role: ProjectRole } | undefined;

      if (!membership) {
        return reply
          .code(403)
          .send(errorBody('forbidden', '你不是该项目成员，无权访问'));
      }

      if (!roles.includes(membership.role)) {
        return reply
          .code(403)
          .send(errorBody('forbidden', '当前项目角色无权执行此操作'));
      }

      request.projectRole = membership.role;
    };
  };

  app.decorate('requireAuth', requireAuth);
  app.decorate('requireProjectRole', requireProjectRole);

  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;

    const session = getSessionUser(db, token, app.config.sessionSecret);
    if (!session) {
      deleteSessionByToken(db, token, app.config.sessionSecret);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return;
    }

    request.currentUser = session.user;
    request.currentSessionId = session.sessionId;
  });
}
