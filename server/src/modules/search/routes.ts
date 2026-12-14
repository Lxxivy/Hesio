import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import { READ_ROLES, requireProjectAccess } from '../collab/access.js';
import { search } from './service.js';

const searchQuery = z.object({
  q: z.string().trim().min(1, '搜索关键词不能为空').max(100),
  project: z.string().min(1).optional(),
});

export const searchRoutes: FastifyPluginAsync = async (app) => {
  app.get('/search', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(searchQuery, request.query);

    let projectId: string | undefined;
    if (query.project) {
      const { project } = requireProjectAccess(app.db, query.project, actor.id, READ_ROLES);
      projectId = project.id;
    }

    return search(app.db, { q: query.q, projectId, userId: actor.id });
  });
};
