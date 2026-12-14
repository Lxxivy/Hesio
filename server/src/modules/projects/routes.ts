import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { toUserRef } from '../../lib/serialize.js';
import type { AuditAction, AuditLogDto } from '../../types.js';
import { createItem, listProjectItems } from '../items/service.js';
import {
  addProjectMember,
  createProject,
  getProjectDetail,
  getProjectRow,
  listMembers,
  listProjectsForUser,
  listStages,
  removeProjectMember,
  updateProject,
  updateProjectMemberRole,
} from './service.js';

const itemStatus = z.enum(['draft', 'todo', 'doing', 'review', 'done']);
const itemType = z.enum(['task', 'milestone', 'decision']);
const projectRole = z.enum(['owner', 'member', 'viewer']);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const listItemsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: itemStatus.optional(),
  type: itemType.optional(),
  ownerId: z.string().min(1).optional(),
  stageId: z.string().min(1).optional(),
  blocked: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional(),
  q: z.string().trim().min(1).max(200).optional(),
});

const createItemBody = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200),
  type: itemType.default('task'),
  status: itemStatus.default('todo'),
  description: z.string().max(20_000).nullish(),
  stageId: z.string().min(1).nullish(),
  ownerId: z.string().min(1).nullish(),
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

const createProjectBody = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,23}$/, '项目代号应为字母数字')
    .nullish(),
  name: z.string().trim().min(1, '项目名称不能为空').max(100),
  goal: z.string().max(2_000).nullish(),
  description: z.string().max(20_000).nullish(),
  color: z.string().max(32).nullish(),
  startDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  dueDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  stages: z.array(z.string().trim().min(1).max(50)).min(1).max(20).optional(),
});

const updateProjectBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  goal: z.string().max(2_000).nullish(),
  description: z.string().max(20_000).nullish(),
  color: z.string().max(32).nullish(),
  status: z.enum(['active', 'archived']).optional(),
  startDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  dueDate: z.string().regex(datePattern, '日期格式应为 YYYY-MM-DD').nullish(),
  currentStage: z.string().min(1).nullish(),
});

const memberBody = z.object({
  userId: z.string().min(1, '必须指定用户'),
  role: projectRole.default('member'),
});

const memberRoleBody = z.object({
  role: projectRole,
});

const auditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  action: z
    .enum([
      'create',
      'update',
      'accept',
      'reject',
      'approve',
      'block',
      'archive',
      'login',
      'logout',
    ])
    .optional(),
});

function projectOrThrow(
  db: import('../../db/database.js').DB,
  projectId: string,
): NonNullable<ReturnType<typeof getProjectRow>> {
  const project = getProjectRow(db, projectId);
  if (!project) throw notFound('项目不存在');
  return project;
}

function blockedFilter(
  value: boolean | 'true' | 'false' | '1' | '0' | undefined,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === 'true' || value === '1') return true;
  return false;
}

export const projectRoutes: FastifyPluginAsync = async (app) => {
  app.get('/projects', { preHandler: app.requireAuth }, async (request) => {
    return { items: listProjectsForUser(app.db, request.currentUser?.id ?? '') };
  });

  app.post('/projects', { preHandler: app.requireAuth }, async (request, reply) => {
    const actor = request.currentUser;
    if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
    const body = parseInput(createProjectBody, request.body);
    const detail = createProject(app.db, actor, {
      key: body.key ?? null,
      name: body.name,
      goal: body.goal ?? null,
      description: body.description ?? null,
      color: body.color ?? null,
      startDate: body.startDate ?? null,
      dueDate: body.dueDate ?? null,
      stages: body.stages,
    }, request.ip);
    return reply.code(201).send(detail);
  });

  app.get(
    '/projects/:projectId',
    { preHandler: app.requireProjectRole(['owner', 'member', 'viewer']) },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      const detail = getProjectDetail(
        app.db,
        projectId,
        request.projectRole ?? 'viewer',
      );
      if (!detail) throw notFound('项目不存在');
      return detail;
    },
  );

  app.patch(
    '/projects/:projectId',
    { preHandler: app.requireProjectRole(['owner']) },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { projectId } = request.params as { projectId: string };
      const project = projectOrThrow(app.db, projectId);
      const body = parseInput(updateProjectBody, request.body);
      return updateProject(app.db, actor, project, {
        name: body.name,
        goal: body.goal,
        description: body.description,
        color: body.color,
        status: body.status,
        startDate: body.startDate,
        dueDate: body.dueDate,
        currentStage: body.currentStage,
      }, request.ip);
    },
  );

  app.get(
    '/projects/:projectId/stages',
    { preHandler: app.requireProjectRole(['owner', 'member', 'viewer']) },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      projectOrThrow(app.db, projectId);
      return { items: listStages(app.db, projectId) };
    },
  );

  app.get(
    '/projects/:projectId/members',
    { preHandler: app.requireProjectRole(['owner', 'member', 'viewer']) },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      projectOrThrow(app.db, projectId);
      return { items: listMembers(app.db, projectId) };
    },
  );

  app.post(
    '/projects/:projectId/members',
    { preHandler: app.requireProjectRole(['owner']) },
    async (request, reply) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { projectId } = request.params as { projectId: string };
      const project = projectOrThrow(app.db, projectId);
      const body = parseInput(memberBody, request.body);
      const items = addProjectMember(
        app.db,
        actor,
        project,
        body.userId,
        body.role,
        request.ip,
      );
      return reply.code(201).send({ items });
    },
  );

  app.patch(
    '/projects/:projectId/members/:userId',
    { preHandler: app.requireProjectRole(['owner']) },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { projectId, userId } = request.params as {
        projectId: string;
        userId: string;
      };
      const project = projectOrThrow(app.db, projectId);
      const body = parseInput(memberRoleBody, request.body);
      return {
        items: updateProjectMemberRole(
          app.db,
          actor,
          project,
          userId,
          body.role,
          request.ip,
        ),
      };
    },
  );

  app.delete(
    '/projects/:projectId/members/:userId',
    { preHandler: app.requireProjectRole(['owner']) },
    async (request) => {
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');
      const { projectId, userId } = request.params as {
        projectId: string;
        userId: string;
      };
      const project = projectOrThrow(app.db, projectId);
      return {
        items: removeProjectMember(app.db, actor, project, userId, request.ip),
      };
    },
  );

  app.get(
    '/projects/:projectId/items',
    { preHandler: app.requireProjectRole(['owner', 'member', 'viewer']) },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      projectOrThrow(app.db, projectId);
      const query = parseInput(listItemsQuery, request.query);
      return listProjectItems(app.db, projectId, {
        projectId,
        status: query.status,
        type: query.type,
        ownerId: query.ownerId,
        stageId: query.stageId,
        blocked: blockedFilter(query.blocked),
        q: query.q,
        page: query.page,
        pageSize: query.pageSize,
      });
    },
  );

  app.post(
    '/projects/:projectId/items',
    { preHandler: app.requireProjectRole(['owner', 'member']) },
    async (request, reply) => {
      const { projectId } = request.params as { projectId: string };
      const project = projectOrThrow(app.db, projectId);
      const body = parseInput(createItemBody, request.body);
      const actor = request.currentUser;
      if (!actor) throw new AppError(401, 'unauthorized', '请先登录');

      const item = createItem(app.db, actor, project, {
        title: body.title,
        type: body.type,
        status: body.status,
        description: body.description ?? null,
        stageId: body.stageId ?? null,
        ownerId: body.ownerId ?? actor.id,
        reviewerId: body.reviewerId ?? null,
        dueDate: body.dueDate ?? null,
        tags: body.tags,
        dependsOn: body.dependsOn,
        acceptance: body.acceptance,
        blocked: body.blocked,
        blockReason: body.blockReason ?? null,
      }, request.ip);

      return reply.code(201).send(item);
    },
  );

  app.get(
    '/projects/:projectId/audit-logs',
    { preHandler: app.requireProjectRole(['owner']) },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      projectOrThrow(app.db, projectId);
      const query = parseInput(auditQuery, request.query);

      const where = ['a.project_id = ?'];
      const params: Array<string | number> = [projectId];
      if (query.action) {
        where.push('a.action = ?');
        params.push(query.action);
      }
      const whereSql = where.join(' AND ');

      const total = (
        app.db
          .prepare(`SELECT COUNT(*) AS total FROM audit_log a WHERE ${whereSql}`)
          .get(...params) as { total: number }
      ).total;

      const rows = app.db
        .prepare(
          `SELECT a.*, u.name AS actor_display, u.short_name AS actor_short
             FROM audit_log a
             LEFT JOIN users u ON u.id = a.actor_id
            WHERE ${whereSql}
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ? OFFSET ?`,
        )
        .all(
          ...params,
          query.pageSize,
          (query.page - 1) * query.pageSize,
        ) as Array<{
        id: string;
        actor_id: string | null;
        actor_name: string;
        actor_display: string | null;
        actor_short: string | null;
        action: AuditAction;
        target_type: string | null;
        target_id: string | null;
        target_label: string;
        project_id: string | null;
        ip: string | null;
        detail: string | null;
        created_at: string;
      }>;

      const items: AuditLogDto[] = rows.map((row) => ({
        id: row.id,
        actor: row.actor_id
          ? toUserRef({
              id: row.actor_id,
              name: row.actor_display ?? row.actor_name,
              short_name: row.actor_short ?? row.actor_name.slice(0, 1),
            })
          : null,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        targetLabel: row.target_label,
        projectId: row.project_id,
        ip: row.ip,
        detail: row.detail,
        createdAt: row.created_at,
      }));

      return { total, items, page: query.page, pageSize: query.pageSize };
    },
  );
};
