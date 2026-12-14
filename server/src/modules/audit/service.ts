import type { DB } from '../../db/database.js';
import { badRequest } from '../../lib/errors.js';
import { toUserRef } from '../../lib/serialize.js';
import type {
  AuditAction,
  AuditLogDto,
  Paginated,
  UserRef,
} from '../../types.js';

interface AuditRow {
  id: string;
  actor_id: string | null;
  actor_name: string;
  action: AuditAction;
  target_type: string | null;
  target_id: string | null;
  target_label: string;
  project_id: string | null;
  ip: string | null;
  detail: string | null;
  created_at: string;
  u_name: string | null;
  u_short: string | null;
}

const AUDIT_SELECT = `
  SELECT a.id, a.actor_id, a.actor_name, a.action, a.target_type, a.target_id,
         a.target_label, a.project_id, a.ip, a.detail, a.created_at,
         u.name AS u_name, u.short_name AS u_short
    FROM audit_log a
    LEFT JOIN users u ON u.id = a.actor_id
`;

function toAuditDto(row: AuditRow): AuditLogDto {
  const actor: UserRef | null =
    row.actor_id && row.u_name
      ? toUserRef({ id: row.actor_id, name: row.u_name, short_name: row.u_short ?? row.u_name })
      : null;
  return {
    id: row.id,
    actor,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    targetLabel: row.target_label,
    projectId: row.project_id,
    ip: row.ip,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export interface ListAuditFilters {
  projectIds: string[];
  actor?: string;
  action?: AuditAction;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export function listAuditLogs(
  db: DB,
  filters: ListAuditFilters,
): Paginated<AuditLogDto> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 100);

  if (filters.projectIds.length === 0) {
    return { total: 0, items: [], page, pageSize };
  }

  const where: string[] = [];
  const params: string[] = [];

  const placeholders = filters.projectIds.map(() => '?').join(', ');
  where.push(`a.project_id IN (${placeholders})`);
  params.push(...filters.projectIds);

  if (filters.actor?.trim()) {
    const actor = filters.actor.trim();
    where.push('(a.actor_id = ? OR a.actor_name LIKE ?)');
    params.push(actor, `%${actor}%`);
  }
  if (filters.action) {
    where.push('a.action = ?');
    params.push(filters.action);
  }
  if (filters.from?.trim()) {
    const from = filters.from.trim();
    if (DATE_ONLY.test(from)) {
      if (Number.isNaN(Date.parse(`${from}T00:00:00Z`))) {
        throw badRequest('起始日期格式不正确');
      }
      where.push('substr(a.created_at, 1, 10) >= ?');
      params.push(from);
    } else {
      if (Number.isNaN(Date.parse(from))) throw badRequest('起始时间格式不正确');
      where.push('a.created_at >= ?');
      params.push(from);
    }
  }
  if (filters.to?.trim()) {
    const to = filters.to.trim();
    if (DATE_ONLY.test(to)) {
      if (Number.isNaN(Date.parse(`${to}T00:00:00Z`))) {
        throw badRequest('结束日期格式不正确');
      }
      where.push('substr(a.created_at, 1, 10) <= ?');
      params.push(to);
    } else {
      if (Number.isNaN(Date.parse(to))) throw badRequest('结束时间格式不正确');
      where.push('a.created_at <= ?');
      params.push(to);
    }
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;

  const total = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM audit_log a ${whereSql}`)
      .get(...params) as { n: number }
  ).n;

  const rows = db
    .prepare(
      `${AUDIT_SELECT} ${whereSql}
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as AuditRow[];

  return { total, items: rows.map(toAuditDto), page, pageSize };
}

export function ownedProjectIds(db: DB, userId: string): string[] {
  return (
    db
      .prepare(`SELECT project_id FROM project_members WHERE user_id = ? AND role = 'owner'`)
      .all(userId) as Array<{ project_id: string }>
  ).map((row) => row.project_id);
}
