import type { DB } from '../../db/database.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { nowIso } from '../../lib/ids.js';
import { recordAudit } from '../../lib/audit.js';
import { readJson, toUserRef } from '../../lib/serialize.js';
import type {
  ContributionRowDto,
  ProjectRole,
  UserPublic,
  UserRef,
} from '../../types.js';
import { notify } from '../notifications/service.js';

interface ContributionRow {
  id: string;
  project_id: string;
  member_id: string | null;
  member_name: string;
  items_json: string;
  types_json: string;
  evidence_json: string;
  status: 'pending' | 'confirmed' | 'disputed';
  note: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  u_name: string | null;
  u_short: string | null;
}

const CONTRIBUTION_SELECT = `
  SELECT c.id, c.project_id, c.member_id, c.member_name, c.items_json, c.types_json,
         c.evidence_json, c.status, c.note, c.sort_order, c.created_at, c.updated_at,
         u.name AS u_name, u.short_name AS u_short
    FROM contribution_rows c
    LEFT JOIN users u ON u.id = c.member_id
`;

function toContributionDto(row: ContributionRow): ContributionRowDto {
  const member: UserRef | null =
    row.member_id && row.u_name
      ? toUserRef({
          id: row.member_id,
          name: row.u_name,
          short_name: row.u_short ?? row.u_name,
        })
      : null;
  return {
    id: row.id,
    projectId: row.project_id,
    member,
    items: readJson<Array<{ itemId: string; title: string }>>(row.items_json, []),
    types: readJson<string[]>(row.types_json, []),
    evidence: readJson<Array<{ count: number }>>(row.evidence_json, []),
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ListContributionFilters {
  projectId: string;
  memberId?: string;
  status?: 'pending' | 'confirmed' | 'disputed';
}

export function listContributions(
  db: DB,
  filters: ListContributionFilters,
): ContributionRowDto[] {
  const where = ['c.project_id = ?'];
  const params: string[] = [filters.projectId];
  if (filters.memberId) {
    where.push('c.member_id = ?');
    params.push(filters.memberId);
  }
  if (filters.status) {
    where.push('c.status = ?');
    params.push(filters.status);
  }
  const rows = db
    .prepare(
      `${CONTRIBUTION_SELECT}
        WHERE ${where.join(' AND ')}
        ORDER BY c.sort_order ASC, c.member_name ASC, c.created_at ASC`,
    )
    .all(...params) as ContributionRow[];
  return rows.map(toContributionDto);
}

export function getContributionRow(db: DB, id: string): ContributionRow {
  const row = db.prepare(`${CONTRIBUTION_SELECT} WHERE c.id = ?`).get(id) as
    | ContributionRow
    | undefined;
  if (!row) throw notFound('贡献记录不存在');
  return row;
}

export interface ContributionContext {
  projectId: string;
  projectName: string;
  ownerId: string | null;
}

export function getContributionContext(db: DB, row: ContributionRow): ContributionContext {
  const project = db
    .prepare('SELECT name, owner_id FROM projects WHERE id = ?')
    .get(row.project_id) as { name: string; owner_id: string | null } | undefined;
  if (!project) throw notFound('项目不存在');
  return { projectId: row.project_id, projectName: project.name, ownerId: project.owner_id };
}

function assertCanDecide(
  row: ContributionRow,
  actor: UserPublic,
  role: ProjectRole,
): void {
  if (role === 'owner') return;
  if (role === 'viewer') throw forbidden('查看者无权确认贡献');
  if (row.member_id !== actor.id) {
    throw forbidden('只能确认或异议自己的贡献记录');
  }
}

export interface ContributionDecisionInput {
  note?: string | null;
}

export function confirmContribution(
  db: DB,
  actor: UserPublic,
  row: ContributionRow,
  role: ProjectRole,
  input: ContributionDecisionInput,
): ContributionRowDto {
  assertCanDecide(row, actor, role);
  return applyDecision(db, actor, row, 'confirmed', input.note ?? null);
}

export function disputeContribution(
  db: DB,
  actor: UserPublic,
  row: ContributionRow,
  role: ProjectRole,
  input: ContributionDecisionInput,
): ContributionRowDto {
  assertCanDecide(row, actor, role);
  const note = input.note?.trim() ?? '';
  if (!note) throw badRequest('提出异议时必须填写理由');

  const dto = applyDecision(db, actor, row, 'disputed', note);
  const context = getContributionContext(db, row);
  if (context.ownerId && context.ownerId !== actor.id) {
    notify(db, {
      userId: context.ownerId,
      kind: 'system',
      title: `贡献异议：${row.member_name}`,
      detail: `${actor.name} 对「${context.projectName}」的贡献记录提出异议：${note}`,
      linkTo: `/contributions?project=${encodeURIComponent(row.project_id)}`,
    });
  }
  return dto;
}

function applyDecision(
  db: DB,
  actor: UserPublic,
  row: ContributionRow,
  status: 'confirmed' | 'disputed',
  note: string | null,
): ContributionRowDto {
  if (row.status === status && (note === null || note === row.note)) {
    return toContributionDto(row);
  }

  const now = nowIso();
  db.transaction(() => {
    db.prepare(
      'UPDATE contribution_rows SET status = ?, note = ?, updated_at = ? WHERE id = ?',
    ).run(status, note, now, row.id);

    recordAudit(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: status === 'confirmed' ? 'accept' : 'reject',
      targetType: 'contribution',
      targetId: row.id,
      targetLabel: `${row.member_name} 的贡献记录`,
      projectId: row.project_id,
      detail:
        status === 'confirmed'
          ? `确认贡献${note ? `：${note}` : ''}`
          : `异议贡献：${note ?? ''}`,
    });
  })();

  const updated = getContributionRow(db, row.id);
  if (updated.status !== status) {
    throw conflict('贡献状态更新失败，请重试');
  }
  return toContributionDto(updated);
}
