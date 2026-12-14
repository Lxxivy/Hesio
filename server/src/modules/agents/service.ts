import type { DB } from '../../db/database.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { newId, nowIso } from '../../lib/ids.js';
import { toUserPublic, toUserRef } from '../../lib/serialize.js';
import type {
  AgentDelegationDto,
  DelegationStatus,
  UserPublic,
  UserRef,
} from '../../types.js';
import { getItemRow, updateItem } from '../items/service.js';
import { notify } from '../notifications/service.js';

interface AgentDelegationRow {
  id: string;
  project_id: string;
  item_id: string | null;
  from_user_id: string;
  to_agent_id: string;
  action: AgentDelegationDto['action'];
  status: DelegationStatus;
  note: string | null;
  created_at: string;
  updated_at: string;
  from_name: string | null;
  from_short: string | null;
  agent_name: string | null;
  agent_short: string | null;
}

const DELEGATION_SELECT = `
  SELECT d.id, d.project_id, d.item_id, d.from_user_id, d.to_agent_id, d.action,
         d.status, d.note, d.created_at, d.updated_at,
         fu.name AS from_name, fu.short_name AS from_short,
         ag.name AS agent_name, ag.short_name AS agent_short
    FROM agent_delegations d
    LEFT JOIN users fu ON fu.id = d.from_user_id
    LEFT JOIN users ag ON ag.id = d.to_agent_id
`;

function toDelegationDto(row: AgentDelegationRow): AgentDelegationDto {
  const fromUser: UserRef | null =
    row.from_name === null
      ? null
      : toUserRef({ id: row.from_user_id, name: row.from_name, short_name: row.from_short ?? row.from_name });
  const toAgent: UserRef | null =
    row.agent_name === null
      ? null
      : toUserRef({ id: row.to_agent_id, name: row.agent_name, short_name: row.agent_short ?? row.agent_name });
  return {
    id: row.id,
    projectId: row.project_id,
    itemId: row.item_id,
    fromUser,
    toAgent,
    action: row.action,
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 参与人类型为 agent 的成员（可被设为 owner/委派对象）。 */
export function listAgents(db: DB, projectId?: string): UserPublic[] {
  const rows = projectId
    ? db
        .prepare(
          `SELECT u.* FROM users u
            JOIN project_members pm ON pm.user_id = u.id
           WHERE pm.project_id = ? AND u.type = 'agent'
           ORDER BY u.name ASC`,
        )
        .all(projectId)
    : db.prepare(`SELECT * FROM users WHERE type = 'agent' ORDER BY name ASC`).all();
  return (rows as Array<Parameters<typeof toUserPublic>[0]>).map(toUserPublic);
}

export function listDelegations(
  db: DB,
  projectId: string,
  itemId?: string,
): AgentDelegationDto[] {
  const rows = itemId
    ? db
        .prepare(
          `${DELEGATION_SELECT} WHERE d.project_id = ? AND d.item_id = ?
            ORDER BY d.created_at DESC, d.rowid DESC`,
        )
        .all(projectId, itemId)
    : db
        .prepare(
          `${DELEGATION_SELECT} WHERE d.project_id = ?
            ORDER BY d.created_at DESC, d.rowid DESC`,
        )
        .all(projectId);
  return (rows as AgentDelegationRow[]).map(toDelegationDto);
}

export function getDelegationRow(db: DB, id: string): AgentDelegationRow {
  const row = db
    .prepare(`${DELEGATION_SELECT} WHERE d.id = ?`)
    .get(id) as AgentDelegationRow | undefined;
  if (!row) throw new AppError(404, 'delegation_not_found', '委派记录不存在');
  return row;
}

export interface CreateDelegationInput {
  agentId: string;
  note?: string;
}

/**
 * 委派 = 记录一条 delegated 动作 + 把事项 owner 设为该 agent（FR-13 最小实现）。
 * 事项状态机仍由事项域 updateItem 处理，本域不重复状态变更。
 */
export function createDelegation(
  db: DB,
  actor: UserPublic,
  projectId: string,
  itemId: string,
  input: CreateDelegationInput,
  ip?: string | null,
): AgentDelegationDto {
  const item = getItemRow(db, itemId);
  if (!item || item.project_id !== projectId) {
    throw new AppError(404, 'item_not_found', '事项不存在');
  }

  const agent = db
    .prepare(
      `SELECT u.* FROM users u
        WHERE u.id = ? AND u.type = 'agent'
          AND EXISTS (SELECT 1 FROM project_members pm
                       WHERE pm.project_id = ? AND pm.user_id = u.id)`,
    )
    .get(input.agentId, projectId) as Parameters<typeof toUserPublic>[0] | undefined;
  if (!agent) throw new AppError(400, 'agent_not_found', '该智能体不是本项目的成员');

  const duplicate = db
    .prepare(
      `SELECT id FROM agent_delegations
        WHERE item_id = ? AND to_agent_id = ? AND status = 'pending'`,
    )
    .get(itemId, input.agentId) as { id: string } | undefined;
  if (duplicate) throw new AppError(409, 'delegation_exists', '该事项已存在待接受的委派');

  if (item.owner_id !== input.agentId) {
    updateItem(db, actor, item, { ownerId: input.agentId }, ip);
  }

  const id = newId('dlg');
  const now = nowIso();
  db.prepare(
    `INSERT INTO agent_delegations
       (id, project_id, item_id, from_user_id, to_agent_id, action, status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'delegated', 'pending', ?, ?, ?)`,
  ).run(id, projectId, item.id, actor.id, input.agentId, input.note ?? null, now, now);

  recordAudit(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'create',
    targetType: 'agent_delegation',
    targetId: id,
    targetLabel: `${item.code} ${item.title} → ${agent.name}`,
    projectId,
    ip: ip ?? null,
    detail: input.note ?? null,
  });
  notify(db, {
    userId: input.agentId,
    kind: 'assign',
    title: `你收到新的委派：${item.code} ${item.title}`,
    detail: input.note ?? null,
    linkTo: `/items/${item.id}`,
  });

  return toDelegationDto(getDelegationRow(db, id));
}

export function acceptDelegation(
  db: DB,
  actor: UserPublic,
  delegationId: string,
  ip?: string | null,
): AgentDelegationDto {
  const row = getDelegationRow(db, delegationId);
  if (row.status !== 'pending') {
    throw new AppError(409, 'invalid_delegation_status', '只有待接受的委派可以接受');
  }
  const now = nowIso();
  db.prepare(
    `UPDATE agent_delegations
        SET status = 'accepted', action = 'accepted', updated_at = ?
      WHERE id = ?`,
  ).run(now, delegationId);

  recordAudit(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'accept',
    targetType: 'agent_delegation',
    targetId: delegationId,
    targetLabel: row.note ?? delegationId,
    projectId: row.project_id,
    ip: ip ?? null,
  });
  notify(db, {
    userId: row.from_user_id,
    kind: 'system',
    title: '委派已被接受',
    detail: row.note ?? null,
    linkTo: row.item_id ? `/items/${row.item_id}` : null,
  });
  return toDelegationDto(getDelegationRow(db, delegationId));
}

export function completeDelegation(
  db: DB,
  actor: UserPublic,
  delegationId: string,
  note?: string,
  ip?: string | null,
): AgentDelegationDto {
  const row = getDelegationRow(db, delegationId);
  if (row.status !== 'accepted') {
    throw new AppError(409, 'invalid_delegation_status', '只有已接受的委派可以完成');
  }
  const now = nowIso();
  db.prepare(
    `UPDATE agent_delegations
        SET status = 'returned', action = 'returned', note = COALESCE(?, note), updated_at = ?
      WHERE id = ?`,
  ).run(note ?? null, now, delegationId);

  recordAudit(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'agent_delegation',
    targetId: delegationId,
    targetLabel: note ?? row.note ?? delegationId,
    projectId: row.project_id,
    ip: ip ?? null,
    detail: note ?? null,
  });
  notify(db, {
    userId: row.from_user_id,
    kind: 'system',
    title: '委派已完成',
    detail: note ?? null,
    linkTo: row.item_id ? `/items/${row.item_id}` : null,
  });
  return toDelegationDto(getDelegationRow(db, delegationId));
}
