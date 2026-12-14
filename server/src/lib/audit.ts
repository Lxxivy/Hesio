import type { DB } from '../db/database.js';
import type { AuditAction } from '../types.js';
import { newId, nowIso } from './ids.js';

export interface AuditInput {
  actorId: string | null;
  actorName: string;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  targetLabel: string;
  projectId?: string | null;
  ip?: string | null;
  detail?: string | null;
  createdAt?: string;
}

/**
 * Audit payload for mutations that must preserve the before/after state.
 * `audit_log` has no dedicated before/after columns, so both snapshots are
 * serialized into `detail` together with a human readable message.
 */
export interface AuditDiffInput extends Omit<AuditInput, 'detail'> {
  message?: string | null;
  before?: unknown;
  after?: unknown;
  extra?: unknown;
}

/**
 * Append one audit record. Audit writes intentionally use a plain INSERT:
 * the audit_log table rejects UPDATE/DELETE at the database layer.
 */
export function recordAudit(db: DB, input: AuditInput): string {
  const id = newId('aud');
  db.prepare(
    `INSERT INTO audit_log
       (id, actor_id, actor_name, action, target_type, target_id, target_label,
        project_id, ip, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.actorId,
    input.actorName,
    input.action,
    input.targetType ?? null,
    input.targetId ?? null,
    input.targetLabel,
    input.projectId ?? null,
    input.ip ?? null,
    input.detail ?? null,
    input.createdAt ?? nowIso(),
  );
  return id;
}

/**
 * Append one audit record carrying a structured before/after diff.
 * The detail column is always valid JSON: `{ message, before, after, extra }`.
 */
export function recordAuditDiff(db: DB, input: AuditDiffInput): string {
  const { message, before, after, extra, ...rest } = input;
  return recordAudit(db, {
    ...rest,
    detail: JSON.stringify({
      message: message ?? null,
      before: before ?? null,
      after: after ?? null,
      ...(extra === undefined ? {} : { extra }),
    }),
  });
}
