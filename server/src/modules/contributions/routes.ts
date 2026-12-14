import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import { READ_ROLES, requireProjectAccess } from '../collab/access.js';
import {
  confirmContribution,
  disputeContribution,
  getContributionRow,
  listContributions,
} from './service.js';

const listQuery = z.object({
  project: z.string().min(1, '必须指定项目'),
  member: z.string().min(1).optional(),
  status: z.enum(['pending', 'confirmed', 'disputed']).optional(),
});

const decisionBody = z.object({
  note: z.string().trim().max(2000).optional(),
});

const disputeBody = z.object({
  note: z.string().trim().min(1, '提出异议时必须填写理由').max(2000),
});

export const contributionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/contributions', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(listQuery, request.query);
    const { project } = requireProjectAccess(app.db, query.project, actor.id, READ_ROLES);
    return {
      items: listContributions(app.db, {
        projectId: project.id,
        memberId: query.member,
        status: query.status,
      }),
    };
  });

  app.post(
    '/contributions/:contributionId/confirm',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { contributionId } = request.params as { contributionId: string };
      const row = getContributionRow(app.db, contributionId);
      const { role } = requireProjectAccess(app.db, row.project_id, actor.id, READ_ROLES);
      const body = parseInput(decisionBody, request.body ?? {});
      return confirmContribution(app.db, actor, row, role, { note: body.note });
    },
  );

  app.post(
    '/contributions/:contributionId/dispute',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { contributionId } = request.params as { contributionId: string };
      const row = getContributionRow(app.db, contributionId);
      const { role } = requireProjectAccess(app.db, row.project_id, actor.id, READ_ROLES);
      const body = parseInput(disputeBody, request.body);
      return disputeContribution(app.db, actor, row, role, { note: body.note });
    },
  );
};
