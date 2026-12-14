import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import type { AuditAction } from '../../types.js';
import { OWNER_ONLY, requireProjectAccess } from '../collab/access.js';
import { listAuditLogs, ownedProjectIds } from './service.js';

const AUDIT_ACTIONS: [AuditAction, ...AuditAction[]] = [
  'create',
  'update',
  'accept',
  'reject',
  'approve',
  'block',
  'archive',
  'login',
  'logout',
];

const auditQuery = z.object({
  project: z.string().min(1).optional(),
  actor: z.string().optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const auditRoutes: FastifyPluginAsync = async (app) => {
  // 审计只读且仅项目 owner 可查（t1 契约）；未指定项目时汇总我作为 owner 的项目。
  app.get('/audit', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(auditQuery, request.query);

    let projectIds: string[];
    if (query.project) {
      const { project } = requireProjectAccess(app.db, query.project, actor.id, OWNER_ONLY);
      projectIds = [project.id];
    } else {
      projectIds = ownedProjectIds(app.db, actor.id);
    }

    return listAuditLogs(app.db, {
      projectIds,
      actor: query.actor,
      action: query.action,
      from: query.from,
      to: query.to,
      page: query.page,
      pageSize: query.pageSize,
    });
  });
};
