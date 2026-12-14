import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parseInput, unauthorized } from '../../lib/errors.js';
import { requireProjectAccess, READ_ROLES, WRITE_ROLES } from '../collab/access.js';
import {
  convertDiscussion,
  createDiscussion,
  getDiscussion,
  getDiscussionRow,
  listDiscussions,
  postMessage,
} from './service.js';

const listQuery = z.object({
  project: z.string().min(1, '必须指定项目'),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const createBody = z
  .object({
    projectId: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(200),
    topic: z.string().trim().max(500).optional(),
    body: z.string().max(20_000).optional(),
  })
  .refine((value) => Boolean(value.projectId ?? value.project), {
    message: '必须指定项目',
    path: ['projectId'],
  });

const messageBody = z.object({
  body: z.string().trim().min(1).max(20_000),
});

// 前端既可传 ["验收点"] 也可传 [{ text, done }]，统一归一化为事项域的结构。
const acceptanceItem = z.union([
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .transform((text) => ({ text, done: false })),
  z
    .object({
      text: z.string().trim().min(1).max(500),
      done: z.boolean().optional(),
    })
    .transform((value) => ({ text: value.text, done: value.done ?? false })),
]);

const convertBody = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    type: z.enum(['task', 'milestone', 'decision']).optional(),
    ownerId: z.string().min(1).optional(),
    owner: z.string().min(1).optional(),
    stageId: z.string().min(1).optional(),
    stage: z.string().min(1).optional(),
    reviewerId: z.string().min(1).optional(),
    acceptance: z.array(acceptanceItem).min(1),
    dueDate: z.string().min(1).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  })
  .refine((value) => Boolean(value.ownerId ?? value.owner), {
    message: '必须指定负责人',
    path: ['ownerId'],
  });

export const discussionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/discussions', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const query = parseInput(listQuery, request.query);
    const { project } = requireProjectAccess(app.db, query.project, actor.id, READ_ROLES);
    return listDiscussions(app.db, {
      projectId: project.id,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
    });
  });

  app.post('/discussions', { preHandler: app.requireAuth }, async (request, reply) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const body = parseInput(createBody, request.body);
    const ref = (body.projectId ?? body.project) as string;
    const { project } = requireProjectAccess(app.db, ref, actor.id, WRITE_ROLES);
    const discussion = createDiscussion(app.db, actor, project, {
      title: body.title,
      topic: body.topic,
      body: body.body,
    });
    return reply.code(201).send(discussion);
  });

  app.get('/discussions/:discussionId', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw unauthorized();
    const { discussionId } = request.params as { discussionId: string };
    const row = getDiscussionRow(app.db, discussionId);
    requireProjectAccess(app.db, row.project_id, actor.id, READ_ROLES);
    return getDiscussion(app.db, row.id);
  });

  app.post(
    '/discussions/:discussionId/messages',
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { discussionId } = request.params as { discussionId: string };
      const row = getDiscussionRow(app.db, discussionId);
      requireProjectAccess(app.db, row.project_id, actor.id, WRITE_ROLES);
      const body = parseInput(messageBody, request.body);
      const message = postMessage(app.db, actor, row, { body: body.body });
      return reply.code(201).send(message);
    },
  );

  app.post(
    '/discussions/:discussionId/convert',
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const actor = request.currentUser;
      if (!actor) throw unauthorized();
      const { discussionId } = request.params as { discussionId: string };
      const row = getDiscussionRow(app.db, discussionId);
      const { project } = requireProjectAccess(
        app.db,
        row.project_id,
        actor.id,
        WRITE_ROLES,
      );
      const body = parseInput(convertBody, request.body);
      const result = convertDiscussion(app.db, actor, row, project, {
        title: body.title,
        type: body.type,
        ownerId: (body.ownerId ?? body.owner) as string,
        stageId: body.stageId ?? body.stage,
        reviewerId: body.reviewerId,
        acceptance: body.acceptance,
        dueDate: body.dueDate ?? null,
        tags: body.tags,
      });
      return reply.code(201).send(result);
    },
  );
};
