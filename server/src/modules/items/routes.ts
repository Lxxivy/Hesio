import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AppError, badRequest, notFound, parseInput } from '../../lib/errors.js';
import {
  addDependency,
  appendDeliverable,
  blockItem,
  createItem,
  getItemDto,
  getProjectLike,
  getProjectRole,
  listDownstream,
  listItemsForUser,
  removeDependency,
  requireItem,
  requireItemAccess,
  unblockItem,
  updateAcceptance,
  updateItem,
  type ListItemsFilters,
} from './service.js';
import { notifyItemAssigned, notifyReviewResult } from '../notifications/service.js';

const itemStatus = z.enum(['draft', 'todo', 'doing', 'review', 'done']);
const itemType = z.enum(['task', 'milestone', 'decision']);
const deliverableStatus = z.enum(['draft', 'submitted', 'accepted', 'rejected']);

const writeRoles = ['owner', 'member'] as const;
const readRoles = ['owner', 'member', 'viewer'] as const;

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const listItemsQuery = z.object({
  project: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  status: itemStatus.optional(),
  type: itemType.optional(),
  owner: z.string().min(1).optional(),
  ownerId: z.string().min(1).optional(),
  stage: z.string().min(1).optional(),
  stageId: z.string().min(1).optional(),
  blocked: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional(),
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const createItemBody = z.object({
  projectId: z.string().min(1, '必须指定项目').optional(),
  project: z.string().min(1).optional(),
  title: z.string().trim().min(1, '标题不能为空').max(200),
  type: itemType.default('task'),
  status: itemStatus.default('todo'),
  description: z.string().max(20_000).nullish(),
  stageId: z.string().min(1, '必须指定阶段'),
  ownerId: z.string().min(1, '必须指定负责人'),
  reviewerId: z.string().min(1).nullish(),
  dueDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  blocked: z.boolean().default(false),
  blockReason: z.string().max(2_000).nullish(),
  dependsOn: z.array(z.string().min(1)).max(50).default([]),
  acceptance: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(500),
        done: z.boolean().default(false),
      }),
    )
    .min(1, '至少需要一条验收条件')
    .max(50),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
});

const updateItemBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  type: itemType.optional(),
  status: itemStatus.optional(),
  description: z.string().max(20_000).nullish(),
  stageId: z.string().min(1).nullish(),
  ownerId: z.string().min(1).optional(),
  reviewerId: z.string().min(1).nullish(),
  dueDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  reason: z.string().trim().max(2_000).optional(),
});

const blockBody = z.object({
  reason: z.string().trim().min(1, '必须填写阻塞原因').max(2_000),
  waitingOn: z.string().trim().max(200).nullish(),
});

const acceptanceBody = z
  .object({
    acceptanceId: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    done: z.boolean(),
  })
  .refine((value) => Boolean(value.acceptanceId ?? value.id), {
    message: '必须指定验收条件',
    path: ['acceptanceId'],
  });

const deliverableBody = z.object({
  name: z.string().trim().min(1, '成果名称不能为空').max(200),
  version: z.string().trim().min(1).max(50).nullish(),
  size: z.string().trim().max(50).nullish(),
  notes: z.string().max(2_000).nullish(),
  status: deliverableStatus.optional(),
});

const dependencyBody = z
  .object({
    dependsOn: z.string().min(1).optional(),
    dependsOnItemId: z.string().min(1).optional(),
  })
  .refine((value) => Boolean(value.dependsOn ?? value.dependsOnItemId), {
    message: '必须指定依赖事项',
    path: ['dependsOn'],
  });

function toFilters(query: z.infer<typeof listItemsQuery>): ListItemsFilters {
  let blocked: boolean | undefined;
  if (query.blocked === true || query.blocked === 'true' || query.blocked === '1') {
    blocked = true;
  } else if (
    query.blocked === false ||
    query.blocked === 'false' ||
    query.blocked === '0'
  ) {
    blocked = false;
  }

  return {
    projectId: query.projectId ?? query.project,
    status: query.status,
    type: query.type,
    ownerId: query.ownerId ?? query.owner,
    stageId: query.stageId ?? query.stage,
    blocked,
    q: query.q,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export const itemRoutes: FastifyPluginAsync = async (app) => {
  app.get('/items', { preHandler: app.requireAuth }, async (request) => {
    const actor = request.currentUser;
    if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
    const query = parseInput(listItemsQuery, request.query);
    const filters = toFilters(query);

    // A single-project view must also prove membership for that project.
    if (filters.projectId) {
      const role = getProjectRole(app.db, filters.projectId, actor.id);
      if (!role) throw new AppError(403, 'forbidden', '你不是该项目成员，无权访问');
    }

    return listItemsForUser(app.db, actor.id, filters);
  });

  app.get(
    '/items/:itemId',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...readRoles]);
      return getItemDto(app.db, row.id);
    },
  );

  app.post('/items', { preHandler: app.requireAuth }, async (request, reply) => {
    const actor = request.currentUser;
    if (!actor) throw new AppError(401, 'unauthorized', '请先登录');

    const body = parseInput(createItemBody, request.body);
    const projectId = body.projectId ?? body.project;
    if (!projectId) throw badRequest('必须指定项目');

    const role = getProjectRole(app.db, projectId, actor.id);
    if (!role) throw new AppError(403, 'forbidden', '你不是该项目成员，无权创建');
    if (role === 'viewer') throw new AppError(403, 'forbidden', '查看者无权创建事项');

    const project = getProjectLike(app.db, projectId);
    if (!project) throw notFound('项目不存在');

    const item = createItem(app.db, actor, project, {
      title: body.title,
      type: body.type,
      status: body.status,
      description: body.description ?? null,
      stageId: body.stageId,
      ownerId: body.ownerId,
      reviewerId: body.reviewerId ?? null,
      dueDate: body.dueDate ?? null,
      tags: body.tags,
      dependsOn: body.dependsOn,
      acceptance: body.acceptance,
      blocked: body.blocked,
      blockReason: body.blockReason ?? null,
    }, request.ip);

    notifyItemAssigned(app.db, actor, item);
    return reply.code(201).send(item);
  });

  app.patch(
    '/items/:itemId',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(updateItemBody, request.body);
      const previousStatus = row.status;
      const previousOwnerId = row.owner_id;
      const updated = updateItem(app.db, actor, row, {
        title: body.title,
        type: body.type,
        status: body.status,
        description: body.description,
        stageId: body.stageId,
        ownerId: body.ownerId,
        reviewerId: body.reviewerId,
        dueDate: body.dueDate,
        tags: body.tags,
        reason: body.reason,
      }, request.ip);

      if (body.ownerId && body.ownerId !== previousOwnerId) {
        notifyItemAssigned(app.db, actor, updated, previousOwnerId);
      }
      if (body.status && body.status !== previousStatus) {
        notifyReviewResult(app.db, actor, updated, previousStatus, body.status, body.reason);
      }
      return updated;
    },
  );

  app.post(
    '/items/:itemId/block',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(blockBody, request.body);
      return blockItem(app.db, actor, row, body.reason, body.waitingOn ?? null, request.ip);
    },
  );

  app.delete(
    '/items/:itemId/block',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const dto = unblockItem(app.db, actor, row, request.ip);
      if (!dto) {
        throw new AppError(409, 'conflict', '事项当前未被阻塞');
      }
      return dto;
    },
  );

  app.patch(
    '/items/:itemId/acceptance',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(acceptanceBody, request.body);
      const acceptanceId = body.acceptanceId ?? body.id;
      if (!acceptanceId) throw badRequest('必须指定验收条件');
      return updateAcceptance(app.db, actor, row, acceptanceId, body.done, request.ip);
    },
  );

  app.post(
    '/items/:itemId/deliverables',
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(deliverableBody, request.body);
      const deliverable = appendDeliverable(app.db, actor, row, {
        name: body.name,
        version: body.version ?? null,
        size: body.size ?? null,
        notes: body.notes ?? null,
        status: body.status,
      }, request.ip);
      return reply.code(201).send(deliverable);
    },
  );

  app.get(
    '/items/:itemId/downstream',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      requireItemAccess(app.db, itemId, actor.id, [...readRoles]);
      return { items: listDownstream(app.db, itemId) };
    },
  );

  app.post(
    '/items/:itemId/dependencies',
    { preHandler: app.requireAuth },
    async (request, reply) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(dependencyBody, request.body);
      const dependsOnItemId = body.dependsOnItemId ?? body.dependsOn;
      if (!dependsOnItemId) throw badRequest('必须指定依赖事项');
      const item = addDependency(app.db, actor, row, dependsOnItemId, request.ip);
      return reply.code(201).send(item);
    },
  );

  app.delete(
    '/items/:itemId/dependencies',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId } = request.params as { itemId: string };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      const body = parseInput(dependencyBody, request.body);
      const dependsOnItemId = body.dependsOnItemId ?? body.dependsOn;
      if (!dependsOnItemId) throw badRequest('必须指定依赖事项');
      removeDependency(app.db, actor, row, dependsOnItemId, request.ip);
      return getItemDto(app.db, requireItem(app.db, itemId).id);
    },
  );

  app.delete(
    '/items/:itemId/dependencies/:dependsOnItemId',
    { preHandler: app.requireAuth },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { itemId, dependsOnItemId } = request.params as {
        itemId: string;
        dependsOnItemId: string;
      };
      const { row } = requireItemAccess(app.db, itemId, actor.id, [...writeRoles]);
      removeDependency(app.db, actor, row, dependsOnItemId, request.ip);
      return getItemDto(app.db, itemId);
    },
  );

};
