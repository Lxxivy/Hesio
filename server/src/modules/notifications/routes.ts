import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import {
  listNotifications,
  markAllRead,
  markRead,
  unreadCount,
} from './service.js';

const listQuery = z.object({
  unread: z.union([z.boolean(), z.string(), z.number()]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function truthy(value: boolean | string | number | undefined): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    return ['1', 'true', 'yes'].includes(value.toLowerCase());
  }
  return false;
}

export const notificationRoutes: FastifyPluginAsync = async (app) => {
  app.get('/notifications', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();

    const query = parseInput(listQuery, request.query);
    const items = listNotifications(app.db, actor.id, {
      unreadOnly: truthy(query.unread),
      limit: query.limit,
    });

    return { items, unread: unreadCount(app.db, actor.id) };
  });

  app.post(
    '/notifications/read-all',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      return { updated: markAllRead(app.db, actor.id) };
    },
  );

  app.post(
    '/notifications/:notificationId/read',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { notificationId } = request.params as { notificationId: string };
      return markRead(app.db, actor.id, notificationId);
    },
  );
};
