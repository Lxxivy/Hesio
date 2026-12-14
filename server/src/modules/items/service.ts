import type { DB } from '../../db/database.js';
import { recordAuditDiff } from '../../lib/audit.js';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  notFound,
} from '../../lib/errors.js';
import { newId, nowIso } from '../../lib/ids.js';
import { readJson, toStage, toUserRef } from '../../lib/serialize.js';
import type {
  AcceptanceDto,
  AuditAction,
  DeliverableDto,
  DeliverableStatus,
  ItemDto,
  ItemRef,
  ItemStatus,
  ItemType,
  Paginated,
  ProjectRole,
  UserPublic,
  UserRef,
} from '../../types.js';

/** The minimal project shape needed by the item domain. */
export interface ProjectLike {
  id: string;
  project_key: string;
  current_stage: string | null;
}

export interface ItemRow {
  id: string;
  code: string;
  project_id: string;
  stage_id: string | null;
  title: string;
  type: ItemType;
  status: ItemStatus;
  owner_id: string | null;
  reviewer_id: string | null;
  description: string | null;
  start_day: number | null;
  end_day: number | null;
  due_date: string | null;
  blocked: number;
  block_reason: string | null;
  collaborator_ids: string;
  tags: string;
  position: number;
  created_at: string;
  updated_at: string;
  st_key: string | null;
  st_name: string | null;
  st_order: number | null;
  st_start: string | null;
  st_end: string | null;
  u_owner_id: string | null;
  u_owner_name: string | null;
  u_owner_short: string | null;
  u_reviewer_id: string | null;
  u_reviewer_name: string | null;
  u_reviewer_short: string | null;
}

export interface AcceptanceRow {
  id: string;
  item_id: string;
  text: string;
  done: number;
  sort_order: number;
}

interface DependencyRow {
  item_id: string;
  depends_on_item_id: string;
}

const ITEM_SELECT = `
  SELECT i.*,
         s.stage_key AS st_key, s.name AS st_name, s.sort_order AS st_order,
         s.start_date AS st_start, s.end_date AS st_end,
         o.id AS u_owner_id, o.name AS u_owner_name, o.short_name AS u_owner_short,
         rv.id AS u_reviewer_id, rv.name AS u_reviewer_name,
         rv.short_name AS u_reviewer_short
    FROM items i
    LEFT JOIN stages s ON s.id = i.stage_id
    LEFT JOIN users o ON o.id = i.owner_id
    LEFT JOIN users rv ON rv.id = i.reviewer_id
`;

function userRef(
  id: string | null,
  name: string | null,
  short: string | null,
): UserRef | null {
  if (!id || !name || !short) return null;
  return { id, name, shortName: short };
}

// ---------------------------------------------------------------------------
// Item DTO
// ---------------------------------------------------------------------------

interface AcceptanceAuditRow {
  target_id: string;
  actor_id: string | null;
  name: string | null;
  short_name: string | null;
}

/**
 * Resolve "last handled by" for acceptance rows from the append-only audit log.
 * Acceptance rows have no done_by column, so the audit trail is the durable
 * record of who ticked each condition.
 */
function acceptanceDoneBy(db: DB, ids: string[]): Map<string, UserRef> {
  const result = new Map<string, UserRef>();
  if (ids.length === 0) return result;

  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT a.target_id, a.actor_id, u.name, u.short_name
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.target_type = 'acceptance'
          AND a.target_id IN (${placeholders})
        ORDER BY a.created_at ASC, a.rowid ASC`,
    )
    .all(...ids) as AcceptanceAuditRow[];

  for (const row of rows) {
    if (!row.actor_id || !row.name || !row.short_name) continue;
    result.set(row.target_id, {
      id: row.actor_id,
      name: row.name,
      shortName: row.short_name,
    });
  }
  return result;
}

export function toItemDto(db: DB, row: ItemRow): ItemDto {
  const stage = row.st_name
    ? toStage({
        id: row.stage_id ?? '',
        stage_key: row.st_key ?? '',
        name: row.st_name,
        sort_order: row.st_order ?? 0,
        start_date: row.st_start,
        end_date: row.st_end,
      })
    : null;

  const acceptanceRows = db
    .prepare(
      `SELECT id, item_id, text, done, sort_order FROM item_acceptance
        WHERE item_id = ? ORDER BY sort_order ASC, id ASC`,
    )
    .all(row.id) as AcceptanceRow[];
  const doneBy = acceptanceDoneBy(
    db,
    acceptanceRows.map((entry) => entry.id),
  );

  const deliverables = db
    .prepare(
      `SELECT d.*, u.name AS u_name, u.short_name AS u_short
         FROM item_deliverables d
         LEFT JOIN users u ON u.id = d.uploaded_by
        WHERE d.item_id = ?
        ORDER BY d.created_at ASC, d.id ASC`,
    )
    .all(row.id) as Array<{
    id: string;
    version: string;
    name: string;
    size: string | null;
    uploaded_by: string | null;
    u_name: string | null;
    u_short: string | null;
    uploaded_at: string | null;
    status: DeliverableStatus;
    notes: string | null;
  }>;

  const dependsOn = db
    .prepare(
      `SELECT i.id, i.code, i.title, i.status, i.type
         FROM item_dependencies d JOIN items i ON i.id = d.depends_on_item_id
        WHERE d.item_id = ? ORDER BY i.code ASC`,
    )
    .all(row.id) as ItemRef[];

  const downstream = db
    .prepare(
      `SELECT i.id, i.code, i.title, i.status, i.type
         FROM item_dependencies d JOIN items i ON i.id = d.item_id
        WHERE d.depends_on_item_id = ? ORDER BY i.code ASC`,
    )
    .all(row.id) as ItemRef[];

  const collaboratorIds = readJson<string[]>(row.collaborator_ids, []);
  const collaborators: UserRef[] = [];
  if (collaboratorIds.length > 0) {
    const placeholders = collaboratorIds.map(() => '?').join(',');
    const userRows = db
      .prepare(
        `SELECT id, name, short_name FROM users WHERE id IN (${placeholders})`,
      )
      .all(...collaboratorIds) as Array<{
      id: string;
      name: string;
      short_name: string;
    }>;
    const byId = new Map(userRows.map((user) => [user.id, user]));
    for (const id of collaboratorIds) {
      const user = byId.get(id);
      if (user) collaborators.push(toUserRef(user));
    }
  }

  const acceptance: AcceptanceDto[] = acceptanceRows.map((entry) => ({
    id: entry.id,
    text: entry.text,
    done: Boolean(entry.done),
    order: entry.sort_order,
    doneBy: doneBy.get(entry.id) ?? null,
  }));

  const deliverableDtos: DeliverableDto[] = deliverables.map((entry) => ({
    id: entry.id,
    version: entry.version,
    name: entry.name,
    size: entry.size,
    uploadedBy: userRef(entry.uploaded_by, entry.u_name, entry.u_short),
    uploadedAt: entry.uploaded_at,
    status: entry.status,
    notes: entry.notes,
  }));

  return {
    id: row.id,
    code: row.code,
    title: row.title,
    type: row.type,
    status: row.status,
    projectId: row.project_id,
    stageId: row.stage_id,
    stage,
    owner: userRef(row.owner_id, row.u_owner_name, row.u_owner_short),
    reviewer: userRef(row.reviewer_id, row.u_reviewer_name, row.u_reviewer_short),
    collaborators,
    startDay: row.start_day,
    endDay: row.end_day,
    dueDate: row.due_date,
    blocked: Boolean(row.blocked),
    blockReason: row.block_reason,
    tags: readJson<string[]>(row.tags, []),
    description: row.description,
    acceptance,
    deliverables: deliverableDtos,
    dependsOn,
    downstream,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Reads and access control
// ---------------------------------------------------------------------------

export function getItemRow(db: DB, itemId: string): ItemRow | null {
  const row = db
    .prepare(`${ITEM_SELECT} WHERE i.id = ?`)
    .get(itemId) as ItemRow | undefined;
  return row ?? null;
}

export function getProjectLike(db: DB, projectId: string): ProjectLike | null {
  const row = db
    .prepare('SELECT id, project_key, current_stage FROM projects WHERE id = ?')
    .get(projectId) as ProjectLike | undefined;
  return row ?? null;
}

export function getItemDto(db: DB, itemId: string): ItemDto | null {
  const row = getItemRow(db, itemId);
  return row ? toItemDto(db, row) : null;
}

export function requireItem(db: DB, itemId: string): ItemRow {
  const row = getItemRow(db, itemId);
  if (!row) throw notFound('事项不存在');
  return row;
}

export function getProjectRole(
  db: DB,
  projectId: string,
  userId: string,
): ProjectRole | null {
  const row = db
    .prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId) as { role: ProjectRole } | undefined;
  return row?.role ?? null;
}

export interface ItemAccess {
  row: ItemRow;
  role: ProjectRole;
}

/** Resolve an item and enforce the caller's project role in one step. */
export function requireItemAccess(
  db: DB,
  itemId: string,
  userId: string,
  roles: ProjectRole[],
): ItemAccess {
  const row = getItemRow(db, itemId);
  if (!row) throw notFound('事项不存在');

  const role = getProjectRole(db, row.project_id, userId);
  if (!role) throw forbidden('你不是该项目成员，无权访问');
  if (!roles.includes(role)) throw forbidden('当前项目角色无权执行此操作');
  return { row, role };
}

export function assertProjectMember(
  db: DB,
  projectId: string,
  userId: string,
  field: string,
): void {
  const membership = db
    .prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId);
  if (!membership) throw badRequest(`${field}必须是项目成员`);
}

function assertStageInProject(
  db: DB,
  projectId: string,
  stageId: string,
): void {
  const stage = db
    .prepare('SELECT 1 FROM stages WHERE id = ? AND project_id = ?')
    .get(stageId, projectId);
  if (!stage) throw badRequest('阶段不属于该项目');
}

export interface ListItemsFilters {
  projectId?: string;
  status?: ItemStatus;
  type?: ItemType;
  ownerId?: string;
  stageId?: string;
  blocked?: boolean;
  q?: string;
  page: number;
  pageSize: number;
}

interface WhereParts {
  sql: string;
  params: Array<string | number>;
}

function buildItemWhere(filters: ListItemsFilters): WhereParts {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (filters.projectId) {
    where.push('i.project_id = ?');
    params.push(filters.projectId);
  }
  if (filters.status) {
    where.push('i.status = ?');
    params.push(filters.status);
  }
  if (filters.type) {
    where.push('i.type = ?');
    params.push(filters.type);
  }
  if (filters.ownerId) {
    where.push('i.owner_id = ?');
    params.push(filters.ownerId);
  }
  if (filters.stageId) {
    where.push('i.stage_id = ?');
    params.push(filters.stageId);
  }
  if (filters.blocked !== undefined) {
    where.push('i.blocked = ?');
    params.push(filters.blocked ? 1 : 0);
  }
  if (filters.q) {
    where.push('(i.title LIKE ? OR i.code LIKE ? OR i.description LIKE ?)');
    const like = `%${filters.q}%`;
    params.push(like, like, like);
  }

  return { sql: where.length > 0 ? where.join(' AND ') : '1 = 1', params };
}

/** Paginated item list scoped to a single project. */
export function listProjectItems(
  db: DB,
  projectId: string,
  filters: ListItemsFilters,
): Paginated<ItemDto> {
  const where = buildItemWhere({ ...filters, projectId });
  return runItemList(db, where, filters);
}

/**
 * Paginated item list across every project the user is a member of.
 * Membership is enforced inside the query so viewers can read but never see
 * projects they do not belong to.
 */
export function listItemsForUser(
  db: DB,
  userId: string,
  filters: ListItemsFilters,
): Paginated<ItemDto> {
  const where = buildItemWhere(filters);
  const membershipJoin =
    'JOIN project_members pm ON pm.project_id = i.project_id AND pm.user_id = ?';

  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS total FROM items i ${membershipJoin} WHERE ${where.sql}`,
      )
      .get(userId, ...where.params) as { total: number }
  ).total;

  const offset = (filters.page - 1) * filters.pageSize;
  const rows = db
    .prepare(
      `${ITEM_SELECT} ${membershipJoin}
        WHERE ${where.sql}
        ORDER BY i.position ASC, i.created_at ASC, i.code ASC
        LIMIT ? OFFSET ?`,
    )
    .all(userId, ...where.params, filters.pageSize, offset) as ItemRow[];

  return {
    total,
    items: rows.map((row) => toItemDto(db, row)),
    page: filters.page,
    pageSize: filters.pageSize,
  };
}

function runItemList(
  db: DB,
  where: WhereParts,
  filters: ListItemsFilters,
): Paginated<ItemDto> {
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS total FROM items i WHERE ${where.sql}`)
      .get(...where.params) as { total: number }
  ).total;

  const offset = (filters.page - 1) * filters.pageSize;
  const rows = db
    .prepare(
      `${ITEM_SELECT} WHERE ${where.sql}
        ORDER BY i.position ASC, i.created_at ASC, i.code ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...where.params, filters.pageSize, offset) as ItemRow[];

  return {
    total,
    items: rows.map((row) => toItemDto(db, row)),
    page: filters.page,
    pageSize: filters.pageSize,
  };
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export const ALLOWED_TRANSITIONS: Record<ItemStatus, readonly ItemStatus[]> = {
  draft: ['todo'],
  todo: ['doing'],
  doing: ['review'],
  review: ['done', 'doing'],
  done: [],
};

/**
 * Validate a status transition. Illegal transitions are a 409 conflict;
 * rejecting a review back to doing requires a reason (400).
 * Returns the audit action used for the transition.
 */
export function assertStatusTransition(
  from: ItemStatus,
  to: ItemStatus,
  reason: string | undefined,
): AuditAction {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError(
      409,
      'invalid_transition',
      `不允许的状态流转：${from} → ${to}`,
    );
  }
  if (from === 'review' && to === 'doing' && !reason?.trim()) {
    throw badRequest('驳回时必须填写原因');
  }
  if (from === 'review' && to === 'done') return 'accept';
  if (from === 'review' && to === 'doing') return 'reject';
  return 'update';
}

// ---------------------------------------------------------------------------
// Dependency helpers
// ---------------------------------------------------------------------------

/** True when adding `dependsOnItemId` -> itemId would close a dependency cycle. */
export function wouldCreateCycle(
  db: DB,
  itemId: string,
  dependsOnItemId: string,
): boolean {
  if (itemId === dependsOnItemId) return true;

  const next = db.prepare(
    'SELECT depends_on_item_id AS dep FROM item_dependencies WHERE item_id = ?',
  );
  const seen = new Set<string>();
  const stack: string[] = [dependsOnItemId];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    if (current === itemId) return true;
    if (seen.has(current)) continue;
    seen.add(current);

    const rows = next.all(current) as Array<{ dep: string }>;
    for (const row of rows) stack.push(row.dep);
  }
  return false;
}

function nextItemCode(db: DB, project: ProjectLike): string {
  const prefix = `${project.project_key.toUpperCase()}-`;
  const row = db
    .prepare(
      `SELECT MAX(CAST(SUBSTR(code, ?) AS INTEGER)) AS max_no
         FROM items WHERE project_id = ? AND code LIKE ?`,
    )
    .get(prefix.length + 1, project.id, `${prefix}%`) as {
    max_no: number | null;
  };
  const next = (row.max_no ?? 0) + 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
}

function itemState(row: ItemRow): Record<string, unknown> {
  return {
    title: row.title,
    type: row.type,
    status: row.status,
    stageId: row.stage_id,
    ownerId: row.owner_id,
    reviewerId: row.reviewer_id,
    description: row.description,
    dueDate: row.due_date,
    blocked: Boolean(row.blocked),
    blockReason: row.block_reason,
    tags: readJson<string[]>(row.tags, []),
  };
}

// ---------------------------------------------------------------------------
// Mutations (every write appends an audit record)
// ---------------------------------------------------------------------------

export interface CreateItemInput {
  title: string;
  type?: ItemType;
  status?: ItemStatus;
  description?: string | null;
  stageId?: string | null;
  ownerId: string;
  reviewerId?: string | null;
  dueDate?: string | null;
  tags?: string[];
  dependsOn?: string[];
  acceptance?: Array<{ text: string; done?: boolean }>;
  blocked?: boolean;
  blockReason?: string | null;
}

export function createItem(
  db: DB,
  actor: UserPublic,
  project: ProjectLike,
  input: CreateItemInput,
  ip: string | null = null,
): ItemDto {
  assertProjectMember(db, project.id, input.ownerId, '负责人');
  if (input.reviewerId) {
    assertProjectMember(db, project.id, input.reviewerId, '验收人');
  }

  const stageId =
    input.stageId === undefined ? project.current_stage : input.stageId;
  if (stageId) {
    assertStageInProject(db, project.id, stageId);
  }

  const blocked = input.blocked ?? false;
  if (blocked && !input.blockReason?.trim()) {
    throw badRequest('登记阻塞时必须填写原因');
  }

  const dependencyIds = [...new Set(input.dependsOn ?? [])];
  for (const dependencyId of dependencyIds) {
    const dependency = db
      .prepare('SELECT id, project_id FROM items WHERE id = ?')
      .get(dependencyId) as { id: string; project_id: string } | undefined;
    if (!dependency) throw badRequest(`依赖事项不存在：${dependencyId}`);
    if (dependency.project_id !== project.id) {
      throw badRequest('只能依赖同一项目内的事项');
    }
  }

  const code = nextItemCode(db, project);
  const itemId = code;
  const now = nowIso();
  const acceptance = input.acceptance ?? [];

  const insert = db.transaction(() => {
    db.prepare(
      `INSERT INTO items
         (id, code, project_id, stage_id, title, type, status, owner_id,
          reviewer_id, description, due_date, blocked, block_reason,
          collaborator_ids, tags, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 0, ?, ?)`,
    ).run(
      itemId,
      code,
      project.id,
      stageId ?? null,
      input.title,
      input.type ?? 'task',
      input.status ?? 'todo',
      input.ownerId,
      input.reviewerId ?? null,
      input.description ?? null,
      input.dueDate ?? null,
      blocked ? 1 : 0,
      blocked ? (input.blockReason ?? null) : null,
      JSON.stringify(input.tags ?? []),
      now,
      now,
    );

    const insertAcceptance = db.prepare(
      `INSERT INTO item_acceptance (id, item_id, text, done, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    acceptance.forEach((entry, index) => {
      insertAcceptance.run(
        newId('acc'),
        itemId,
        entry.text,
        entry.done ? 1 : 0,
        index,
        now,
        now,
      );
    });

    const insertDependency = db.prepare(
      `INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at)
       VALUES (?, ?, ?)`,
    );
    for (const dependencyId of dependencyIds) {
      insertDependency.run(itemId, dependencyId, now);
    }
  });

  try {
    insert();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('dependency cycle')) {
      throw new AppError(409, 'dependency_cycle', '依赖关系形成环，无法创建');
    }
    if (message.includes('UNIQUE constraint failed')) {
      throw new AppError(409, 'conflict', '事项编号冲突，请重试');
    }
    throw error;
  }

  const row = getItemRow(db, itemId);
  if (!row) throw new Error('created item could not be read back');
  const item = toItemDto(db, row);

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'create',
    targetType: 'item',
    targetId: itemId,
    targetLabel: `${code} · ${input.title}`,
    projectId: project.id,
    ip,
    message: '创建事项',
    before: null,
    after: itemState(row),
    extra: { dependsOn: dependencyIds },
  });

  return item;
}

export interface UpdateItemInput {
  title?: string;
  type?: ItemType;
  status?: ItemStatus;
  description?: string | null;
  stageId?: string | null;
  ownerId?: string;
  reviewerId?: string | null;
  dueDate?: string | null;
  tags?: string[];
  reason?: string;
}

export function updateItem(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  input: UpdateItemInput,
  ip: string | null = null,
): ItemDto {
  if (input.ownerId) {
    assertProjectMember(db, item.project_id, input.ownerId, '负责人');
  }
  if (input.reviewerId) {
    assertProjectMember(db, item.project_id, input.reviewerId, '验收人');
  }
  if (input.stageId) {
    assertStageInProject(db, item.project_id, input.stageId);
  }

  const before = itemState(item);
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  let auditAction: AuditAction = 'update';
  let message = '更新事项';

  const statusChanged =
    input.status !== undefined && input.status !== item.status;
  if (statusChanged && input.status) {
    auditAction = assertStatusTransition(item.status, input.status, input.reason);
    message = `状态流转：${item.status} → ${input.status}`;
    if (item.status === 'review' && input.status === 'doing' && input.reason) {
      message += `；驳回原因：${input.reason}`;
    }
    sets.push('status = ?');
    params.push(input.status);
  }

  if (input.title !== undefined) {
    sets.push('title = ?');
    params.push(input.title);
  }
  if (input.type !== undefined) {
    sets.push('type = ?');
    params.push(input.type);
  }
  if (input.description !== undefined) {
    sets.push('description = ?');
    params.push(input.description);
  }
  if (input.stageId !== undefined) {
    sets.push('stage_id = ?');
    params.push(input.stageId);
  }
  if (input.ownerId !== undefined) {
    sets.push('owner_id = ?');
    params.push(input.ownerId);
  }
  if (input.reviewerId !== undefined) {
    sets.push('reviewer_id = ?');
    params.push(input.reviewerId);
  }
  if (input.dueDate !== undefined) {
    sets.push('due_date = ?');
    params.push(input.dueDate);
  }
  if (input.tags !== undefined) {
    sets.push('tags = ?');
    params.push(JSON.stringify(input.tags));
  }

  if (sets.length === 0) {
    throw badRequest('没有需要更新的字段');
  }

  sets.push('updated_at = ?');
  params.push(nowIso());
  db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(
    ...params,
    item.id,
  );

  const updated = requireItem(db, item.id);
  const after = itemState(updated);

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: auditAction,
    targetType: 'item',
    targetId: item.id,
    targetLabel: `${item.code} · ${updated.title}`,
    projectId: item.project_id,
    ip,
    message,
    before,
    after,
    extra:
      item.status === 'review' && input.status === 'doing'
        ? { reason: input.reason ?? null }
        : undefined,
  });

  return toItemDto(db, updated);
}

export function blockItem(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  reason: string,
  waitingOn: string | null,
  ip: string | null = null,
): ItemDto {
  if (item.blocked) {
    throw conflict('事项已处于阻塞状态');
  }

  db.prepare(
    'UPDATE items SET blocked = 1, block_reason = ?, updated_at = ? WHERE id = ?',
  ).run(reason, nowIso(), item.id);

  const updated = requireItem(db, item.id);
  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'block',
    targetType: 'item',
    targetId: item.id,
    targetLabel: `${item.code} · ${item.title}`,
    projectId: item.project_id,
    ip,
    message: '登记阻塞',
    before: { blocked: false, blockReason: item.block_reason },
    after: {
      blocked: true,
      blockReason: reason,
      waitingOn,
      status: item.status,
    },
  });

  return toItemDto(db, updated);
}

/** Returns null when the item was not blocked (already unblocked). */
export function unblockItem(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  ip: string | null = null,
): ItemDto | null {
  if (!item.blocked) return null;

  db.prepare(
    'UPDATE items SET blocked = 0, block_reason = NULL, updated_at = ? WHERE id = ?',
  ).run(nowIso(), item.id);

  const updated = requireItem(db, item.id);
  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'item',
    targetId: item.id,
    targetLabel: `${item.code} · ${item.title}`,
    projectId: item.project_id,
    ip,
    message: '解除阻塞',
    before: { blocked: true, blockReason: item.block_reason },
    after: { blocked: false, blockReason: null, status: item.status },
  });

  return toItemDto(db, updated);
}

export function updateAcceptance(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  acceptanceId: string,
  done: boolean,
  ip: string | null = null,
): ItemDto {
  const row = db
    .prepare(
      'SELECT id, item_id, text, done, sort_order FROM item_acceptance WHERE id = ? AND item_id = ?',
    )
    .get(acceptanceId, item.id) as AcceptanceRow | undefined;
  if (!row) throw notFound('验收条件不存在');

  db.prepare(
    'UPDATE item_acceptance SET done = ?, updated_at = ? WHERE id = ?',
  ).run(done ? 1 : 0, nowIso(), row.id);

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: done ? 'accept' : 'update',
    targetType: 'acceptance',
    targetId: row.id,
    targetLabel: `${item.code} · ${row.text}`,
    projectId: item.project_id,
    ip,
    message: done ? '勾选验收条件' : '取消验收条件',
    before: { done: Boolean(row.done) },
    after: { done, by: actor.id },
  });

  return toItemDto(db, requireItem(db, item.id));
}

export interface DeliverableInput {
  name: string;
  version?: string | null;
  size?: string | null;
  notes?: string | null;
  status?: DeliverableStatus;
}

function toDeliverableDto(
  db: DB,
  deliverableId: string,
): DeliverableDto | null {
  const row = db
    .prepare(
      `SELECT d.*, u.name AS u_name, u.short_name AS u_short
         FROM item_deliverables d
         LEFT JOIN users u ON u.id = d.uploaded_by
        WHERE d.id = ?`,
    )
    .get(deliverableId) as
    | {
        id: string;
        version: string;
        name: string;
        size: string | null;
        uploaded_by: string | null;
        u_name: string | null;
        u_short: string | null;
        uploaded_at: string | null;
        status: DeliverableStatus;
        notes: string | null;
      }
    | undefined;
  if (!row) return null;

  return {
    id: row.id,
    version: row.version,
    name: row.name,
    size: row.size,
    uploadedBy: userRef(row.uploaded_by, row.u_name, row.u_short),
    uploadedAt: row.uploaded_at,
    status: row.status,
    notes: row.notes,
  };
}

export function appendDeliverable(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  input: DeliverableInput,
  ip: string | null = null,
): DeliverableDto {
  const count = (
    db
      .prepare('SELECT COUNT(*) AS n FROM item_deliverables WHERE item_id = ?')
      .get(item.id) as { n: number }
  ).n;
  const version = input.version?.trim() || `v${count + 1}`;
  const id = newId('dlv');
  const now = nowIso();
  const status = input.status ?? 'submitted';

  db.prepare(
    `INSERT INTO item_deliverables
       (id, item_id, version, name, size, uploaded_by, uploaded_at, status, notes,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    item.id,
    version,
    input.name,
    input.size ?? null,
    actor.id,
    now,
    status,
    input.notes ?? null,
    now,
    now,
  );

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'create',
    targetType: 'deliverable',
    targetId: id,
    targetLabel: `${item.code} · ${input.name}`,
    projectId: item.project_id,
    ip,
    message: '追加成果版本',
    before: { versionCount: count },
    after: { version, name: input.name, status },
  });

  const deliverable = toDeliverableDto(db, id);
  if (!deliverable) {
    throw new Error('created deliverable could not be read back');
  }
  return deliverable;
}

export function addDependency(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  dependsOnItemId: string,
  ip: string | null = null,
): ItemDto {
  if (dependsOnItemId === item.id) {
    throw badRequest('事项不能依赖自身');
  }

  const target = db
    .prepare('SELECT id, project_id, code, title FROM items WHERE id = ?')
    .get(dependsOnItemId) as
    | { id: string; project_id: string; code: string; title: string }
    | undefined;
  if (!target) throw notFound('依赖事项不存在');
  if (target.project_id !== item.project_id) {
    throw badRequest('只能依赖同一项目内的事项');
  }

  const exists = db
    .prepare(
      'SELECT 1 FROM item_dependencies WHERE item_id = ? AND depends_on_item_id = ?',
    )
    .get(item.id, dependsOnItemId);
  if (exists) throw conflict('依赖关系已存在');

  if (wouldCreateCycle(db, item.id, dependsOnItemId)) {
    throw new AppError(409, 'dependency_cycle', '依赖关系形成环，无法添加');
  }

  db.prepare(
    'INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at) VALUES (?, ?, ?)',
  ).run(item.id, dependsOnItemId, nowIso());

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'item_dependency',
    targetId: `${item.id}->${dependsOnItemId}`,
    targetLabel: `${item.code} 依赖 ${target.code}`,
    projectId: item.project_id,
    ip,
    message: '新增依赖',
    before: null,
    after: { itemId: item.id, dependsOnItemId, code: target.code },
  });

  return toItemDto(db, requireItem(db, item.id));
}

export function removeDependency(
  db: DB,
  actor: UserPublic,
  item: ItemRow,
  dependsOnItemId: string,
  ip: string | null = null,
): void {
  const result = db
    .prepare(
      'DELETE FROM item_dependencies WHERE item_id = ? AND depends_on_item_id = ?',
    )
    .run(item.id, dependsOnItemId);
  if (result.changes === 0) throw notFound('依赖关系不存在');

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'item_dependency',
    targetId: `${item.id}->${dependsOnItemId}`,
    targetLabel: `${item.code} 依赖 ${dependsOnItemId}`,
    projectId: item.project_id,
    ip,
    message: '移除依赖',
    before: { itemId: item.id, dependsOnItemId },
    after: null,
  });
}

export function listDownstream(db: DB, itemId: string): ItemRef[] {
  return db
    .prepare(
      `SELECT i.id, i.code, i.title, i.status, i.type
         FROM item_dependencies d JOIN items i ON i.id = d.item_id
        WHERE d.depends_on_item_id = ? ORDER BY i.code ASC`,
    )
    .all(itemId) as ItemRef[];
}

/** Raw dependency rows, used by tests and downstream modules. */
export function listDependencies(db: DB, itemId: string): DependencyRow[] {
  return db
    .prepare(
      'SELECT item_id, depends_on_item_id FROM item_dependencies WHERE item_id = ? ORDER BY depends_on_item_id ASC',
    )
    .all(itemId) as DependencyRow[];
}
