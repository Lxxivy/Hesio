import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import type { UserPublic } from '../../types.js';
import { READ_ROLES, requireProjectAccess, WRITE_ROLES } from '../collab/access.js';
import {
  createChangeRequest,
  decideChangeRequest,
  getChangeRequest,
  getChangeRow,
  listChangeRequests,
  type ChangeDecision,
} from './service.js';

const itemPatch = z.object({
  itemId: z.string().min(1),
  status: z.enum(['draft', 'todo', 'doing', 'review', 'done']).optional(),
  stageId: z.string().min(1).nullable().optional(),
  ownerId: z.string().min(1).optional(),
  dueDate: z.string().min(1).nullable().optional(),
  startDay: z.number().int().nullable().optional(),
  endDay: z.number().int().nullable().optional(),
});

const listQuery = z.object({
  project: z.string().min(1, '必须指定项目'),
  status: z.enum(['pending', 'approved', 'revise', 'rejected']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const createBody = z
  .object({
    projectId: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(1).max(2000),
    items: z.array(itemPatch).min(1).max(100),
    reviewers: z.array(z.string().min(1)).max(20).optional(),
  })
  .refine((value) => Boolean(value.projectId ?? value.project), {
    message: '必须指定项目',
    path: ['projectId'],
  });

const decisionBody = z.object({
  reason: z.string().trim().max(2000).optional(),
  note: z.string().trim().max(2000).optional(),
});

async function decide(
  app: FastifyInstance,
  actor: UserPublic,
  changeId: string,
  decision: ChangeDecision,
  raw: unknown,
  ip: string,
) {
  const row = getChangeRow(app.db, changeId);
  const { project } = requireProjectAccess(app.db, row.project_id, actor.id, READ_ROLES);
  const body = parseInput(decisionBody, raw ?? {});
  return decideChangeRequest(app.db, actor, row.id, {
    decision,
    reason: body.reason ?? body.note,
    project,
  }, ip);
}

export const changeRoutes: FastifyPluginAsync = async (app) => {
  app.get('/changes', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(listQuery, request.query);
    const { project } = requireProjectAccess(app.db, query.project, actor.id, READ_ROLES);
    return listChangeRequests(app.db, {
      projectId: project.id,
      status: query.status,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.get('/changes/:changeId', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const { changeId } = request.params as { changeId: string };
    const row = getChangeRow(app.db, changeId);
    requireProjectAccess(app.db, row.project_id, actor.id, READ_ROLES);
    return getChangeRequest(app.db, row.id);
  });

  app.post('/changes', { preHandler: app.requireAuth }, async (request, reply) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const body = parseInput(createBody, request.body);
    const ref = (body.projectId ?? body.project) as string;
    const { project } = requireProjectAccess(app.db, ref, actor.id, WRITE_ROLES);
    const change = createChangeRequest(
      app.db,
      actor,
      project,
      {
        title: body.title,
        reason: body.reason,
        items: body.items,
        reviewers: body.reviewers,
      },
      request.ip,
    );
    return reply.code(201).send(change);
  });

  app.post(
    '/changes/:changeId/approve',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { changeId } = request.params as { changeId: string };
      return decide(app, actor, changeId, 'approve', request.body, request.ip);
    },
  );

  app.post(
    '/changes/:changeId/revise',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { changeId } = request.params as { changeId: string };
      return decide(app, actor, changeId, 'revise', request.body, request.ip);
    },
  );

  app.post(
    '/changes/:changeId/reject',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { changeId } = request.params as { changeId: string };
      return decide(app, actor, changeId, 'reject', request.body, request.ip);
    },
  );
};
