import type { DB } from '../../db/database.js';
import { conflict, notFound, badRequest } from '../../lib/errors.js';
import { newId, nowIso } from '../../lib/ids.js';
import { recordAudit } from '../../lib/audit.js';
import { toUserRef } from '../../lib/serialize.js';
import type {
  DiscussionDetail,
  DiscussionSummary,
  ItemDto,
  ItemType,
  MessageDto,
  Paginated,
  UserPublic,
  UserRef,
} from '../../types.js';
import { createItem } from '../items/service.js';
import { notify } from '../notifications/service.js';
import type { ProjectRow } from '../collab/access.js';

export interface DiscussionRow {
  id: string;
  project_id: string;
  title: string;
  topic: string | null;
  author_id: string | null;
  status: 'open' | 'closed';
  converted_item_id: string | null;
  created_at: string;
  updated_at: string;
  a_name: string | null;
  a_short: string | null;
  message_count: number;
}

interface MessageRow {
  id: string;
  discussion_id: string;
  author_id: string | null;
  body: string;
  kind: 'text' | 'system';
  seq: number;
  created_at: string;
  a_name: string | null;
  a_short: string | null;
}

const DISCUSSION_SELECT = `
  SELECT d.id, d.project_id, d.title, d.topic, d.author_id, d.status,
         d.converted_item_id, d.created_at, d.updated_at,
         u.name AS a_name, u.short_name AS a_short,
         (SELECT COUNT(*) FROM messages m WHERE m.discussion_id = d.id) AS message_count
    FROM discussions d
    LEFT JOIN users u ON u.id = d.author_id
`;

const MESSAGE_SELECT = `
  SELECT m.id, m.discussion_id, m.author_id, m.body, m.kind, m.seq, m.created_at,
         u.name AS a_name, u.short_name AS a_short
    FROM messages m
    LEFT JOIN users u ON u.id = m.author_id
`;

export function toDiscussionSummary(row: DiscussionRow): DiscussionSummary {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    topic: row.topic,
    author:
      row.author_id && row.a_name
        ? { id: row.author_id, name: row.a_name, shortName: row.a_short ?? row.a_name }
        : null,
    status: row.status,
    messageCount: row.message_count,
    convertedItemId: row.converted_item_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): MessageDto {
  const author: UserRef | null =
    row.author_id && row.a_name
      ? { id: row.author_id, name: row.a_name, shortName: row.a_short ?? row.a_name }
      : null;
  return {
    id: row.id,
    discussionId: row.discussion_id,
    author,
    body: row.body,
    kind: row.kind,
    createdAt: row.created_at,
  };
}

export interface ListDiscussionFilters {
  projectId: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export function listDiscussions(
  db: DB,
  filters: ListDiscussionFilters,
): Paginated<DiscussionSummary> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), 100);

  const where: string[] = ['d.project_id = ?'];
  const params: string[] = [filters.projectId];
  if (filters.q?.trim()) {
    const like = `%${filters.q.trim()}%`;
    where.push(
      `(d.title LIKE ? OR COALESCE(d.topic, '') LIKE ? OR EXISTS (
         SELECT 1 FROM messages mq WHERE mq.discussion_id = d.id AND mq.body LIKE ?
       ))`,
    );
    params.push(like, like, like);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const total = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM discussions d ${whereSql}`)
      .get(...params) as { n: number }
  ).n;

  const rows = db
    .prepare(
      `${DISCUSSION_SELECT} ${whereSql}
        ORDER BY d.updated_at DESC, d.created_at DESC, d.rowid DESC
        LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize) as DiscussionRow[];

  return { total, items: rows.map(toDiscussionSummary), page, pageSize };
}

export function getDiscussionRow(db: DB, id: string): DiscussionRow {
  const row = db.prepare(`${DISCUSSION_SELECT} WHERE d.id = ?`).get(id) as
    | DiscussionRow
    | undefined;
  if (!row) throw notFound('讨论不存在');
  return row;
}

export function getDiscussion(db: DB, id: string): DiscussionDetail {
  const summary = toDiscussionSummary(getDiscussionRow(db, id));
  const messages = db
    .prepare(`${MESSAGE_SELECT} WHERE m.discussion_id = ? ORDER BY m.seq ASC, m.created_at ASC`)
    .all(id) as MessageRow[];
  return { ...summary, messages: messages.map(toMessage) };
}

export interface CreateDiscussionInput {
  title: string;
  topic?: string | null;
  body?: string | null;
}

export function createDiscussion(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  input: CreateDiscussionInput,
): DiscussionDetail {
  const id = newId('disc');
  const now = nowIso();
  const title = input.title.trim();
  if (!title) throw badRequest('讨论标题不能为空');

  db.transaction(() => {
    db.prepare(
      `INSERT INTO discussions
         (id, project_id, title, topic, author_id, status, converted_item_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', NULL, ?, ?)`,
    ).run(id, project.id, title, input.topic?.trim() || null, actor.id, now, now);

    if (input.body?.trim()) {
      db.prepare(
        `INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)
         VALUES (?, ?, ?, ?, 'text', 1, ?)`,
      ).run(newId('msg'), id, actor.id, input.body.trim(), now);
    }

    recordAudit(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: 'create',
      targetType: 'discussion',
      targetId: id,
      targetLabel: title,
      projectId: project.id,
      detail: `发起讨论「${title}」`,
    });
  })();

  return getDiscussion(db, id);
}

export interface PostMessageInput {
  body: string;
}

export function postMessage(
  db: DB,
  actor: UserPublic,
  discussion: DiscussionRow,
  input: PostMessageInput,
): MessageDto {
  const body = input.body.trim();
  if (!body) throw badRequest('消息内容不能为空');
  if (discussion.status === 'closed') throw conflict('讨论已关闭，无法继续发言');

  const messageId = newId('msg');
  const now = nowIso();

  db.transaction(() => {
    const maxSeq = (
      db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE discussion_id = ?')
        .get(discussion.id) as { n: number }
    ).n;
    db.prepare(
      `INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)
       VALUES (?, ?, ?, ?, 'text', ?, ?)`,
    ).run(messageId, discussion.id, actor.id, body, maxSeq + 1, now);
    db.prepare('UPDATE discussions SET updated_at = ? WHERE id = ?').run(now, discussion.id);

    recordAudit(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: 'update',
      targetType: 'discussion',
      targetId: discussion.id,
      targetLabel: discussion.title,
      projectId: discussion.project_id,
      detail: `在讨论「${discussion.title}」发言`,
    });
  })();

  notifyMentions(db, actor, discussion, body);

  const row = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(messageId) as
    | MessageRow
    | undefined;
  if (!row) throw new Error('message disappeared after insert');
  return toMessage(row);
}

/** Notify project members named in `@短名` / `@姓名` mentions. */
function notifyMentions(
  db: DB,
  actor: UserPublic,
  discussion: DiscussionRow,
  body: string,
): void {
  const members = db
    .prepare(
      `SELECT u.id, u.name, u.short_name
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
        WHERE pm.project_id = ?`,
    )
    .all(discussion.project_id) as Array<{
    id: string;
    name: string;
    short_name: string;
  }>;

  const snippet = body.length > 120 ? `${body.slice(0, 120)}…` : body;
  for (const member of members) {
    if (member.id === actor.id) continue;
    const mentioned =
      body.includes(`@${member.short_name}`) || body.includes(`@${member.name}`);
    if (!mentioned) continue;
    notify(db, {
      userId: member.id,
      kind: 'mention',
      title: `${actor.name} 在讨论中提到了你`,
      detail: snippet,
      linkTo: `/discussions/${discussion.id}`,
    });
  }
}

export interface ConvertDiscussionInput {
  title?: string;
  type?: ItemType;
  ownerId: string;
  stageId?: string;
  reviewerId?: string;
  acceptance: Array<{ text: string; done?: boolean }>;
  dueDate?: string | null;
  tags?: string[];
}

export interface ConvertResult {
  item: ItemDto;
  discussion: DiscussionDetail;
}

/**
 * Turn a discussion into a tracked item. Creation itself goes through the item
 * domain service, so numbering, validation, dependency and audit rules stay in
 * one place; this function only links the two records and appends a system
 * message to the thread.
 */
export function convertDiscussion(
  db: DB,
  actor: UserPublic,
  discussion: DiscussionRow,
  project: ProjectRow,
  input: ConvertDiscussionInput,
): ConvertResult {
  if (discussion.converted_item_id) {
    throw conflict('该讨论已转化为事项，不能重复转化');
  }

  const title = (input.title ?? discussion.title).trim();
  if (!title) throw badRequest('事项标题不能为空');
  if (!input.acceptance || input.acceptance.length === 0) {
    throw badRequest('转化事项至少需要一条验收条件');
  }

  let item: ItemDto | null = null;
  db.transaction(() => {
    const created = createItem(db, actor, project, {
      title,
      type: input.type ?? 'task',
      status: 'todo',
      description: `由讨论「${discussion.title}」转化`,
      stageId: input.stageId,
      ownerId: input.ownerId,
      reviewerId: input.reviewerId,
      dueDate: input.dueDate ?? null,
      tags: input.tags,
      acceptance: input.acceptance,
    });
    item = created;

    const now = nowIso();
    db.prepare(
      'UPDATE discussions SET converted_item_id = ?, updated_at = ? WHERE id = ?',
    ).run(created.id, now, discussion.id);

    const maxSeq = (
      db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE discussion_id = ?')
        .get(discussion.id) as { n: number }
    ).n;
    db.prepare(
      `INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)
       VALUES (?, ?, ?, ?, 'system', ?, ?)`,
    ).run(
      newId('msg'),
      discussion.id,
      actor.id,
      `已转化为事项 ${created.code}：${created.title}`,
      maxSeq + 1,
      now,
    );

    recordAudit(db, {
      actorId: actor.id,
      actorName: actor.name,
      action: 'update',
      targetType: 'discussion',
      targetId: discussion.id,
      targetLabel: discussion.title,
      projectId: project.id,
      detail: `讨论转化为事项 ${created.code}`,
    });
  })();

  if (!item) throw new Error('conversion did not produce an item');
  return { item, discussion: getDiscussion(db, discussion.id) };
}
