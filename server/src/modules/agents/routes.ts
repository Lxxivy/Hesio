import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import type { UserPublic } from '../../types.js';
import {
  READ_ROLES,
  WRITE_ROLES,
  requireProjectAccess,
} from '../collab/access.js';
import { requireItemAccess } from '../items/service.js';
import {
  acceptDelegation,
  completeDelegation,
  createDelegation,
  getDelegationRow,
  listAgents,
  listDelegations,
} from './service.js';

const agentsQuery = z.object({ project: z.string().min(1).optional() });
const delegationsQuery = z.object({ itemId: z.string().min(1).optional() });
const delegateBody = z.object({
  agentId: z.string().min(1, 'agentId 不能为空'),
  note: z.string().max(500).optional(),
});
const noteBody = z.object({ note: z.string().max(500).optional() });

function requireDelegationActor(
  app: FastifyInstance,
  request: FastifyRequest,
  delegationId: string,
  actor: UserPublic,
): void {
  const row = getDelegationRow(app.db, delegationId);
  if (actor.id === row.to_agent_id) return;
  requireProjectAccess(app.db, row.project_id, actor.id, WRITE_ROLES);
}

export const agentRoutes: FastifyPluginAsync = async (app) => {
  app.get('/agents', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(agentsQuery, request.query);
    if (query.project) {
      const { project } = requireProjectAccess(app.db, query.project, actor.id, READ_ROLES);
      return { items: listAgents(app.db, project.id) };
    }
    return { items: listAgents(app.db) };
  });

  app.get('/projects/:projectId/delegations', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const { projectId } = request.params as { projectId: string };
    const { project } = requireProjectAccess(app.db, projectId, actor.id, READ_ROLES);
    const query = parseInput(delegationsQuery, request.query);
    return { items: listDelegations(app.db, project.id, query.itemId) };
  });

  app.post('/items/:itemId/delegate', { preHandler: app.requireAuth }, async (request, reply) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const { itemId } = request.params as { itemId: string };
    const { row } = requireItemAccess(app.db, itemId, actor.id, WRITE_ROLES);
    const input = parseInput(delegateBody, request.body ?? {});
    const delegation = createDelegation(
      app.db,
      actor,
      row.project_id,
      row.id,
      input,
      request.ip,
    );
    reply.code(201);
    return delegation;
  });

  app.post(
    '/agent-delegations/:delegationId/accept',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { delegationId } = request.params as { delegationId: string };
      requireDelegationActor(app, request, delegationId, actor);
      return acceptDelegation(app.db, actor, delegationId, request.ip);
    },
  );

  app.post(
    '/agent-delegations/:delegationId/complete',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { delegationId } = request.params as { delegationId: string };
      requireDelegationActor(app, request, delegationId, actor);
      const input = parseInput(noteBody, request.body ?? {});
      return completeDelegation(app.db, actor, delegationId, input.note, request.ip);
    },
  );
};
