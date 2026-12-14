import type { DB } from '../../db/database.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { newId, nowIso } from '../../lib/ids.js';
import { recordAudit, recordAuditDiff } from '../../lib/audit.js';
import { readJson, toUserRef } from '../../lib/serialize.js';
import type {
  ChangeRequestDto,
  ChangeRequestStatus,
  ItemRef,
  ItemStatus,
  Paginated,
  ProjectRole,
  UserPublic,
  UserRef,
} from '../../types.js';
import {
  getProjectRole,
  getItemRow,
  requireItem,
  updateItem,
  type UpdateItemInput,
} from '../items/service.js';
import { notify, notifyItemAssigned } from '../notifications/service.js';
import type { ProjectRow } from '../collab/access.js';

interface ChangeRow {
  id: string;
  project_id: string;
  code: string;
  title: string;
  applicant_id: string | null;
  status: ChangeRequestStatus;
  before_json: string;
  after_json: string;
  reason: string | null;
  impact: string | null;
  reviewers_json: string;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  ap_name: string | null;
  ap_short: string | null;
  db_name: string | null;
  db_short: string | null;
}

const CHANGE_SELECT = `
  SELECT c.id, c.project_id, c.code, c.title, c.applicant_id, c.status,
         c.before_json, c.after_json, c.reason, c.impact, c.reviewers_json,
         c.decided_by, c.decided_at, c.created_at, c.updated_at,
         ap.name AS ap_name, ap.short_name AS ap_short,
         db.name AS db_name, db.short_name AS db_short
    FROM change_requests c
    LEFT JOIN users ap ON ap.id = c.applicant_id
    LEFT JOIN users db ON db.id = c.decided_by
`;

export interface ChangeItemPatch {
  itemId: string;
  status?: ItemStatus;
  stageId?: string | null;
  ownerId?: string;
  dueDate?: string | null;
  startDay?: number | null;
  endDay?: number | null;
}

interface ItemSnapshot {
  id: string;
  code: string;
  title: string;
  type: string;
  status: string;
  stageId: string | null;
  ownerId: string | null;
  reviewerId: string | null;
  dueDate: string | null;
  startDay: number | null;
  endDay: number | null;
}

function snapshotItem(db: DB, itemId: string): ItemSnapshot {
  const row = getItemRow(db, itemId);
  if (!row) throw badRequest(`事项不存在：${itemId}`);
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    type: row.type,
    status: row.status,
    stageId: row.stage_id,
    ownerId: row.owner_id,
    reviewerId: row.reviewer_id,
    dueDate: row.due_date,
    startDay: row.start_day,
    endDay: row.end_day,
  };
}

function affectedItems(db: DB, changeId: string): ItemRef[] {
  return db
    .prepare(
      `SELECT i.id, i.code, i.title, i.status, i.type
         FROM change_request_items ci
         JOIN items i ON i.id = ci.item_id
        WHERE ci.change_request_id = ?
        ORDER BY i.code ASC`,
    )
    .all(changeId) as ItemRef[];
}

function resolveUsers(db: DB, ids: string[]): UserRef[] {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, name, short_name FROM users WHERE id IN (${placeholders})`,
    )
    .all(...unique) as Array<{ id: string; name: string; short_name: string }>;
  const byId = new Map(rows.map((row) => [row.id, row]));
  return unique
    .map((id) => byId.get(id))
    .filter((row): row is { id: string; name: string; short_name: string } => Boolean(row))
    .map(toUserRef);
}

function toChangeDto(db: DB, row: ChangeRow): ChangeRequestDto {
  const reviewerIds = readJson<string[]>(row.reviewers_json, []).filter(
    (id): id is string => typeof id === 'string',
  );
  const applicant: UserRef | null =
    row.applicant_id && row.ap_name
      ? { id: row.applicant_id, name: row.ap_name, shortName: row.ap_short ?? row.ap_name }
      : null;
  const decidedBy: UserRef | null =
    row.decided_by && row.db_name
      ? { id: row.decided_by, name: row.db_name, shortName: row.db_short ?? row.db_name }
      : null;
  const decision = db
    .prepare(
      `SELECT detail FROM audit_log
        WHERE target_type = 'change_request' AND target_id = ?
          AND action IN ('approve', 'reject')
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(row.id) as { detail: string | null } | undefined;

  return {
    id: row.id,
    code: row.code,
    projectId: row.project_id,
    title: row.title,
    applicant,
    status: row.status,
    before: readJson<Record<string, unknown>>(row.before_json, {}),
    after: readJson<Record<string, unknown>>(row.after_json, {}),
    reason: row.reason,
    impact: row.impact,
    reviewers: resolveUsers(db, reviewerIds),
    affectedItems: affectedItems(db, row.id),
    decisionReason: decision?.detail ?? null,
    decidedBy,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getChangeRow(db: DB, idOrCode: string): ChangeRow {
  const row = db
    .prepare(`${CHANGE_SELECT} WHERE c.id = ? OR c.code = ? LIMIT 1`)
    .get(idOrCode, idOrCode) as ChangeRow | undefined;
  if (!row) throw notFound('变更申请不存在');
  return row;
}

export function getChangeRequest(db: DB, idOrCode: string): ChangeRequestDto {
  return toChangeDto(db, getChangeRow(db, idOrCode));
}

export interface ListChangeFilters {
  projectId: string;
  status?: ChangeRequestStatus;
  page?: number;
  pageSize?: number;
}

export function listChangeRequests(
  db: DB,
  filters: ListChangeFilters,
): Paginated<ChangeRequestDto> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 100);

  const where = ['c.project_id = ?'];
  const params: string[] = [filters.projectId];
  if (filters.status) {
    where.push('c.status = ?');
    params.push(filters.status);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const total = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM change_requests c ${whereSql}`)
      .get(...params) as { n: number }
  ).n;

  const rows = db
    .prepare(
      `${CHANGE_SELECT} ${whereSql}
        ORDER BY c.created_at DESC, c.code DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as ChangeRow[];

  return { total, items: rows.map((row) => toChangeDto(db, row)), page, pageSize };
}

/** Recursively collect downstream item ids, excluding the roots themselves. */
function downstreamIds(db: DB, itemIds: string[]): string[] {
  const found = new Set<string>();
  for (const itemId of itemIds) {
    const rows = db
      .prepare(
        `WITH RECURSIVE reach(id) AS (
           SELECT item_id FROM item_dependencies WHERE depends_on_item_id = ?
           UNION
           SELECT d.item_id FROM item_dependencies d JOIN reach r ON d.depends_on_item_id = r.id
         )
         SELECT DISTINCT id FROM reach`,
      )
      .all(itemId) as Array<{ id: string }>;
    for (const row of rows) found.add(row.id);
  }
  return [...found];
}

function ownerIdsForItems(db: DB, itemIds: string[]): Map<string, ItemRef[]> {
  const byOwner = new Map<string, ItemRef[]>();
  if (itemIds.length === 0) return byOwner;
  const placeholders = itemIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, code, title, status, type, owner_id
         FROM items WHERE id IN (${placeholders})`,
    )
    .all(...itemIds) as Array<ItemRef & { owner_id: string | null }>;
  for (const row of rows) {
    if (!row.owner_id) continue;
    const list = byOwner.get(row.owner_id) ?? [];
    list.push({
      id: row.id,
      code: row.code,
      title: row.title,
      status: row.status,
      type: row.type,
    });
    byOwner.set(row.owner_id, list);
  }
  return byOwner;
}

function nextChangeCode(db: DB, projectId: string): string {
  const rows = db
    .prepare('SELECT code FROM change_requests WHERE project_id = ?')
    .all(projectId) as Array<{ code: string }>;
  let max = 0;
  for (const row of rows) {
    const match = /^CR-(\d+)$/i.exec(row.code);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `CR-${String(max + 1).padStart(2, '0')}`;
}

export interface CreateChangeInput {
  title: string;
  reason: string;
  items: ChangeItemPatch[];
  reviewers?: string[];
}

export function createChangeRequest(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  input: CreateChangeInput,
  ip: string | null = null,
): ChangeRequestDto {
  const title = input.title.trim();
  const reason = input.reason.trim();
  if (!title) throw badRequest('变更标题不能为空');
  if (!reason) throw badRequest('变更必须填写理由');

  const patches = new Map<string, ChangeItemPatch>();
  for (const patch of input.items) {
    if (!patches.has(patch.itemId)) patches.set(patch.itemId, patch);
  }
  if (patches.size === 0) throw badRequest('变更至少需要一个受影响事项');

  const beforeItems: ItemSnapshot[] = [];
  for (const itemId of patches.keys()) {
    const snapshot = snapshotItem(db, itemId);
    const itemProject = (
      db.prepare('SELECT project_id FROM items WHERE id = ?').get(itemId) as
        | { project_id: string }
        | undefined
    )?.project_id;
    if (itemProject !== project.id) {
      throw badRequest('变更只能影响同一项目内的事项');
    }
    beforeItems.push(snapshot);
  }

  const downstream = downstreamIds(db, beforeItems.map((item) => item.id));
  const afterItems = beforeItems.map((snapshot) => {
    const patch = patches.get(snapshot.id) as ChangeItemPatch;
    const after = {
      ...snapshot,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.stageId !== undefined ? { stageId: patch.stageId } : {}),
      ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
      ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
      ...(patch.startDay !== undefined ? { startDay: patch.startDay } : {}),
      ...(patch.endDay !== undefined ? { endDay: patch.endDay } : {}),
    };
    return { itemId: snapshot.id, code: snapshot.code, title: snapshot.title, changes: patch, after };
  });

  const reviewerIds = [...new Set(input.reviewers ?? [])];
  for (const reviewerId of reviewerIds) {
    const exists = db.prepare('SELECT 1 AS ok FROM users WHERE id = ?').get(reviewerId);
    if (!exists) throw badRequest(`审批人不存在：${reviewerId}`);
  }

  const code = nextChangeCode(db, project.id);
  const id = newId('chg');
  const now = nowIso();
  const before = {
    items: beforeItems,
    text: `当前影响 ${beforeItems.length} 个事项：${beforeItems
      .map((item) => item.code)
      .join('、')}`,
  };
  const after = {
    items: afterItems,
    text: `计划调整 ${afterItems.length} 个事项${
      downstream.length > 0 ? `，并联动 ${downstream.length} 个下游事项` : ''
    }`,
  };
  const impact = `影响 ${beforeItems.length} 个事项，联动下游 ${downstream.length} 个事项`;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO change_requests
         (id, project_id, code, title, applicant_id, status, before_json, after_json,
          reason, impact, reviewers_json, decided_by, decided_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    ).run(
      id,
      project.id,
      code,
      title,
      actor.id,
      JSON.stringify(before),
      JSON.stringify(after),
      reason,
      impact,
      JSON.stringify(reviewerIds),
      now,
      now,
    );

    const insertAffected = db.prepare(
      'INSERT INTO change_request_items (change_request_id, item_id) VALUES (?, ?)',
    );
    for (const snapshot of beforeItems) insertAffected.run(id, snapshot.id);

    recordAuditDiff(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: 'create',
      targetType: 'change_request',
      targetId: id,
      targetLabel: `${code} · ${title}`,
      projectId: project.id,
      ip,
      message: '发起计划变更',
      before,
      after,
      extra: { reason, reviewers: reviewerIds, affected: beforeItems.map((item) => item.id) },
    });
  })();

  // Notify the designated reviewers (or the project owner when none were given).
  const recipientIds =
    reviewerIds.length > 0
      ? reviewerIds
      : project.owner_id
        ? [project.owner_id]
        : [];
  for (const userId of recipientIds) {
    if (userId === actor.id) continue;
    const role = getProjectRole(db, project.id, userId);
    if (!role) continue;
    notify(db, {
      userId,
      kind: 'change',
      title: `待审批变更 ${code}：${title}`,
      detail: `${actor.name} 提交了计划变更：${reason}`,
      linkTo: `/changes/${id}`,
    });
  }

  return getChangeRequest(db, id);
}

export type ChangeDecision = 'approve' | 'revise' | 'reject';

function assertCanDecide(
  db: DB,
  row: ChangeRow,
  actor: UserPublic,
  reviewers: string[],
): void {
  if (row.status !== 'pending') {
    throw conflict('该变更已处理，不能重复审批');
  }
  const role = getProjectRole(db, row.project_id, actor.id);
  const isReviewer = reviewers.includes(actor.id);
  if (role !== 'owner' && !isReviewer) {
    throw forbidden('只有项目 owner 或指定审批人可以处理变更');
  }
}

export interface ChangeDecisionInput {
  decision: ChangeDecision;
  reason?: string | null;
  project: ProjectRow;
}

export function decideChangeRequest(
  db: DB,
  actor: UserPublic,
  idOrCode: string,
  input: ChangeDecisionInput,
  ip: string | null = null,
): ChangeRequestDto {
  const row = getChangeRow(db, idOrCode);
  if (row.project_id !== input.project.id) throw notFound('变更申请不存在');
  const reviewerIds = readJson<string[]>(row.reviewers_json, []);
  assertCanDecide(db, row, actor, reviewerIds);

  const reason = input.reason?.trim() ?? '';
  if (input.decision !== 'approve' && !reason) {
    throw badRequest('驳回或要求修改时必须填写理由');
  }

  const after = readJson<{
    items?: Array<{
      itemId: string;
      changes?: ChangeItemPatch;
    }>;
  }>(row.after_json, {});
  const affected: string[] = [];

  db.transaction(() => {
    if (input.decision === 'approve') {
      for (const entry of after.items ?? []) {
        const patch = entry.changes;
        if (!patch) continue;
        const itemRow = getItemRow(db, entry.itemId);
        if (!itemRow || itemRow.project_id !== row.project_id) continue;

        const update: UpdateItemInput = { reason: `计划变更 ${row.code} 审批通过` };
        let hasServiceField = false;
        if (patch.status !== undefined && patch.status !== itemRow.status) {
          update.status = patch.status;
          hasServiceField = true;
        }
        if (patch.stageId !== undefined) {
          update.stageId = patch.stageId;
          hasServiceField = true;
        }
        if (patch.ownerId !== undefined) {
          update.ownerId = patch.ownerId;
          hasServiceField = true;
        }
        if (patch.dueDate !== undefined) {
          update.dueDate = patch.dueDate;
          hasServiceField = true;
        }

        const previousOwner = itemRow.owner_id;
        let updated = itemRow;
        if (hasServiceField) {
          const dto = updateItem(db, actor, itemRow, update, ip);
          if (dto.owner) {
            notifyItemAssigned(db, actor, dto, previousOwner);
          }
          updated = requireItem(db, entry.itemId);
        }

        if (patch.startDay !== undefined || patch.endDay !== undefined) {
          const before = {
            startDay: updated.start_day,
            endDay: updated.end_day,
          };
          db.prepare('UPDATE items SET start_day = ?, end_day = ?, updated_at = ? WHERE id = ?').run(
            patch.startDay !== undefined ? patch.startDay : updated.start_day,
            patch.endDay !== undefined ? patch.endDay : updated.end_day,
            nowIso(),
            updated.id,
          );
          recordAuditDiff(db, {
            actorId: actor.id,
            actorName: actor.name,
            action: 'update',
            targetType: 'item',
            targetId: updated.id,
            targetLabel: `${updated.code} · ${updated.title}`,
            projectId: row.project_id,
            ip,
            message: `计划变更 ${row.code} 应用时间轴调整`,
            before,
            after: {
              startDay: patch.startDay !== undefined ? patch.startDay : updated.start_day,
              endDay: patch.endDay !== undefined ? patch.endDay : updated.end_day,
            },
            extra: { changeRequestId: row.id },
          });
        }

        affected.push(entry.itemId);
      }

      db.prepare(
        `UPDATE change_requests
            SET status = 'approved', decided_by = ?, decided_at = ?, updated_at = ?
          WHERE id = ?`,
      ).run(actor.id, nowIso(), nowIso(), row.id);
    } else {
      const status: ChangeRequestStatus = input.decision === 'revise' ? 'revise' : 'rejected';
      db.prepare(
        `UPDATE change_requests
            SET status = ?, decided_by = ?, decided_at = ?, updated_at = ?
          WHERE id = ?`,
      ).run(status, actor.id, nowIso(), nowIso(), row.id);
      for (const item of affectedItems(db, row.id)) affected.push(item.id);
    }

    recordAudit(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: input.decision === 'approve' ? 'approve' : 'reject',
      targetType: 'change_request',
      targetId: row.id,
      targetLabel: `${row.code} · ${row.title}`,
      projectId: row.project_id,
      ip,
      detail:
        input.decision === 'approve'
          ? `审批通过计划变更，应用 ${affected.length} 个事项`
          : `${input.decision === 'revise' ? '要求修改' : '驳回'}计划变更：${reason}`,
    });
  })();

  const updated = getChangeRequest(db, row.id);

  if (input.decision === 'approve') {
    notifyApplied(db, row, actor, affected);
  } else {
    if (row.applicant_id && row.applicant_id !== actor.id) {
      notify(db, {
        userId: row.applicant_id,
        kind: 'change',
        title: `${row.code} ${input.decision === 'revise' ? '需要修改' : '已被驳回'}`,
        detail: reason,
        linkTo: `/changes/${row.id}`,
      });
    }
  }

  return updated;
}

/** Notify owners of every affected item plus all recursive downstream owners. */
function notifyApplied(
  db: DB,
  row: ChangeRow,
  actor: UserPublic,
  affected: string[],
): void {
  const roots = affected.length > 0 ? affected : affectedItems(db, row.id).map((i) => i.id);
  const allIds = [...new Set([...roots, ...downstreamIds(db, roots)])];
  const byOwner = ownerIdsForItems(db, allIds);
  for (const [ownerId, items] of byOwner) {
    if (ownerId === actor.id) continue;
    const preview = items
      .slice(0, 3)
      .map((item) => `${item.code} ${item.title}`)
      .join('、');
    notify(db, {
      userId: ownerId,
      kind: 'change',
      title: `计划变更 ${row.code} 已生效`,
      detail: `${row.title} 影响 ${items.length} 个你负责的事项：${preview}${
        items.length > 3 ? ' 等' : ''
      }`,
      linkTo: `/items/${items[0]?.id ?? row.id}`,
    });
  }
}

export function projectRoleFor(
  db: DB,
  projectId: string,
  userId: string,
): ProjectRole | null {
  return getProjectRole(db, projectId, userId);
}
