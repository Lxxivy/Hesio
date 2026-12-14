import type { DB } from '../../db/database.js';
import { notFound } from '../../lib/errors.js';
import { newId, nowIso } from '../../lib/ids.js';
import type {
  ItemDto,
  ItemStatus,
  NotificationDto,
  NotificationKind,
  UserPublic,
} from '../../types.js';

export interface NotificationRow {
  id: string;
  user_id: string;
  kind: NotificationKind;
  title: string;
  detail: string | null;
  link_to: string | null;
  read: number;
  created_at: string;
  read_at: string | null;
}

const NOTIFICATION_SELECT = `
  SELECT id, user_id, kind, title, detail, link_to, read, created_at, read_at
    FROM notifications
`;

export interface NotifyInput {
  userId: string;
  kind: NotificationKind;
  title: string;
  detail?: string | null;
  linkTo?: string | null;
  /** Suppress an identical notification created within this window. Default 60s. */
  dedupeWindowMs?: number;
}

export function toNotificationDto(row: NotificationRow): NotificationDto {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    linkTo: row.link_to,
    read: Boolean(row.read),
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

/**
 * The single write path for notifications. Any module that needs to notify a
 * user (assignment, review result, plan change, @mention, delegation) calls
 * this function so dedupe and shape stay consistent.
 *
 * Dedupe is intentionally time-boxed instead of permanent: the schema has no
 * event key column, and a repeated reminder days later is meaningful.
 */
export function notify(db: DB, input: NotifyInput): NotificationDto | null {
  const title = input.title.trim();
  if (!title) return null;

  const windowMs = input.dedupeWindowMs ?? 60_000;
  if (windowMs > 0) {
    const cutoff = new Date(Date.now() - windowMs).toISOString();
    const existing = db
      .prepare(
        `SELECT id FROM notifications
          WHERE user_id = ? AND kind = ? AND title = ?
            AND COALESCE(link_to, '') = COALESCE(?, '')
            AND created_at >= ?
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(
        input.userId,
        input.kind,
        title,
        input.linkTo ?? null,
        cutoff,
      ) as { id: string } | undefined;
    if (existing) {
      const row = getNotificationRow(db, existing.id);
      return row ? toNotificationDto(row) : null;
    }
  }

  const id = newId('ntf');
  const now = nowIso();
  db.prepare(
    `INSERT INTO notifications
       (id, user_id, kind, title, detail, link_to, read, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
  ).run(
    id,
    input.userId,
    input.kind,
    title,
    input.detail ?? null,
    input.linkTo ?? null,
    now,
  );

  const row = getNotificationRow(db, id);
  return row ? toNotificationDto(row) : null;
}

function getNotificationRow(db: DB, id: string): NotificationRow | null {
  const row = db
    .prepare(`${NOTIFICATION_SELECT} WHERE id = ?`)
    .get(id) as NotificationRow | undefined;
  return row ?? null;
}

/** Current user's notifications: unread first, then newest. */
export function listNotifications(
  db: DB,
  userId: string,
  options: { unreadOnly?: boolean; limit?: number } = {},
): NotificationDto[] {
  const where = ['user_id = ?'];
  const params: Array<string | number> = [userId];
  if (options.unreadOnly) {
    where.push('read = 0');
  }
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const rows = db
    .prepare(
      `${NOTIFICATION_SELECT}
        WHERE ${where.join(' AND ')}
        ORDER BY read ASC, created_at DESC, rowid DESC
        LIMIT ?`,
    )
    .all(...params, limit) as NotificationRow[];
  return rows.map(toNotificationDto);
}

export function markRead(db: DB, userId: string, notificationId: string): NotificationDto {
  const row = getNotificationRow(db, notificationId);
  if (!row || row.user_id !== userId) {
    throw notFound('通知不存在');
  }

  if (!row.read) {
    db.prepare('UPDATE notifications SET read = 1, read_at = ? WHERE id = ?').run(
      nowIso(),
      row.id,
    );
  }
  const updated = getNotificationRow(db, row.id);
  if (!updated) throw new Error('notification disappeared after update');
  return toNotificationDto(updated);
}

export function markAllRead(db: DB, userId: string): number {
  const result = db
    .prepare('UPDATE notifications SET read = 1, read_at = ? WHERE user_id = ? AND read = 0')
    .run(nowIso(), userId);
  return result.changes;
}

export function unreadCount(db: DB, userId: string): number {
  return (
    db
      .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0')
      .get(userId) as { n: number }
  ).n;
}

// ---------------------------------------------------------------------------
// Semantic helpers reused by the item routes (assignment / review outcome)
// ---------------------------------------------------------------------------

/** Notify an item's owner when they are assigned work by somebody else. */
export function notifyItemAssigned(
  db: DB,
  actor: UserPublic,
  item: ItemDto,
  previousOwnerId?: string | null,
): NotificationDto | null {
  const owner = item.owner;
  if (!owner) return null;
  if (owner.id === actor.id) return null;
  if (previousOwnerId && previousOwnerId === owner.id) return null;

  return notify(db, {
    userId: owner.id,
    kind: 'assign',
    title: `你被指派了事项 ${item.code}`,
    detail: `${actor.name} 将「${item.title}」指派给你`,
    linkTo: `/items/${item.id}`,
  });
}

/**
 * Review outcome notification:
 *  - review -> done: pass (kind=review)
 *  - review -> doing: rejection, reason required by the state machine
 */
export function notifyReviewResult(
  db: DB,
  actor: UserPublic,
  item: ItemDto,
  fromStatus: ItemStatus,
  toStatus: ItemStatus,
  reason?: string | null,
): NotificationDto | null {
  if (fromStatus !== 'review') return null;
  const owner = item.owner;
  if (!owner || owner.id === actor.id) return null;

  if (toStatus === 'done') {
    return notify(db, {
      userId: owner.id,
      kind: 'review',
      title: `验收通过：${item.code}`,
      detail: `${actor.name} 验收通过了「${item.title}」`,
      linkTo: `/items/${item.id}`,
    });
  }

  if (toStatus === 'doing') {
    return notify(db, {
      userId: owner.id,
      kind: 'review',
      title: `验收驳回：${item.code}`,
      detail: reason?.trim()
        ? `${actor.name} 驳回了「${item.title}」：${reason.trim()}`
        : `${actor.name} 驳回了「${item.title}」，请修改后重新提交`,
      linkTo: `/items/${item.id}`,
    });
  }

  return null;
}
