import type { DB } from '../../db/database.js';
import { badRequest } from '../../lib/errors.js';
import { toUserRef, toUserPublic } from '../../lib/serialize.js';
import type {
  DiscussionSummary,
  SearchChangeItem,
  SearchMatter,
  SearchResults,
  UserPublic,
} from '../../types.js';
import { listMemberProjectIds } from '../collab/access.js';
import { toDiscussionSummary, type DiscussionRow } from '../discussions/service.js';

const RESULT_LIMIT = 10;

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

interface Scope {
  sql: string;
  params: string[];
}

function projectScope(column: string, projectIds: string[]): Scope {
  if (projectIds.length === 0) return { sql: '1 = 0', params: [] };
  const placeholders = projectIds.map(() => '?').join(', ');
  return { sql: `${column} IN (${placeholders})`, params: projectIds };
}

function hiddenScope(column: string, visibleIds: string[]): Scope {
  if (visibleIds.length === 0) return { sql: '1 = 1', params: [] };
  const placeholders = visibleIds.map(() => '?').join(', ');
  return { sql: `${column} NOT IN (${placeholders})`, params: visibleIds };
}

interface MatterRow {
  id: string;
  code: string;
  title: string;
  status: string;
  type: string;
  project_id: string;
  project_name: string;
  updated_at: string;
  o_name: string | null;
  o_short: string | null;
  o_id: string | null;
}

interface ChangeSearchRow {
  id: string;
  code: string;
  title: string;
  status: SearchChangeItem['status'];
  project_id: string;
  project_name: string;
  updated_at: string;
}

export interface SearchInput {
  q: string;
  projectId?: string;
  userId: string;
}

/**
 * Global, permission-filtered search. Results are grouped by domain so the UI
 * can render one merged list or per-scope tabs; `hiddenCount` tells the caller
 * how many additional matches exist in projects the user cannot see.
 */
export function search(
  db: DB,
  input: SearchInput,
): SearchResults {
  const q = input.q.trim();
  if (!q) throw badRequest('搜索关键词不能为空');
  const like = likePattern(q);
  const visibleProjectIds = input.projectId
    ? [input.projectId]
    : listMemberProjectIds(db, input.userId);

  const scope = projectScope('i.project_id', visibleProjectIds);
  const matters = db
    .prepare(
      `SELECT i.id, i.code, i.title, i.status, i.type, i.project_id, i.updated_at,
              p.name AS project_name,
              u.name AS o_name, u.short_name AS o_short, u.id AS o_id
         FROM items i
         JOIN projects p ON p.id = i.project_id
         LEFT JOIN users u ON u.id = i.owner_id
        WHERE ${scope.sql}
          AND (i.code LIKE ? ESCAPE '\\' OR i.title LIKE ? ESCAPE '\\'
               OR COALESCE(i.description, '') LIKE ? ESCAPE '\\')
        ORDER BY i.updated_at DESC, i.code ASC
        LIMIT ?`,
    )
    .all(...scope.params, like, like, like, RESULT_LIMIT) as MatterRow[];

  const discussionScope = projectScope('d.project_id', visibleProjectIds);
  const discussionRows = db
    .prepare(
      `SELECT d.id, d.project_id, d.title, d.topic, d.author_id, d.status,
              d.converted_item_id, d.created_at, d.updated_at,
              u.name AS a_name, u.short_name AS a_short,
              (SELECT COUNT(*) FROM messages m WHERE m.discussion_id = d.id) AS message_count
         FROM discussions d
         LEFT JOIN users u ON u.id = d.author_id
        WHERE ${discussionScope.sql}
          AND (d.title LIKE ? ESCAPE '\\' OR COALESCE(d.topic, '') LIKE ? ESCAPE '\\'
               OR EXISTS (SELECT 1 FROM messages mq
                           WHERE mq.discussion_id = d.id
                             AND mq.body LIKE ? ESCAPE '\\'))
        ORDER BY d.updated_at DESC
        LIMIT ?`,
    )
    .all(...discussionScope.params, like, like, like, RESULT_LIMIT) as Array<
    DiscussionRow & { project_name?: string }
  >;

  const changeScope = projectScope('c.project_id', visibleProjectIds);
  const changeRows = db
    .prepare(
      `SELECT c.id, c.code, c.title, c.status, c.project_id, c.updated_at,
              p.name AS project_name
         FROM change_requests c
         JOIN projects p ON p.id = c.project_id
        WHERE ${changeScope.sql}
          AND (c.code LIKE ? ESCAPE '\\' OR c.title LIKE ? ESCAPE '\\'
               OR COALESCE(c.reason, '') LIKE ? ESCAPE '\\')
        ORDER BY c.created_at DESC
        LIMIT ?`,
    )
    .all(...changeScope.params, like, like, like, RESULT_LIMIT) as ChangeSearchRow[];

  const peopleScope = projectScope('pm.project_id', visibleProjectIds);
  const peopleRows = db
    .prepare(
      `SELECT DISTINCT u.id, u.username, u.name, u.short_name, u.email, u.type,
              u.title, u.avatar_color, u.created_at
         FROM users u
         JOIN project_members pm ON pm.user_id = u.id
        WHERE ${peopleScope.sql}
          AND (u.name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\'
               OR u.short_name LIKE ? ESCAPE '\\' OR COALESCE(u.title, '') LIKE ? ESCAPE '\\')
        ORDER BY u.name ASC
        LIMIT ?`,
    )
    .all(...peopleScope.params, like, like, like, like, RESULT_LIMIT) as Array<{
    id: string;
    username: string;
    name: string;
    short_name: string;
    email: string | null;
    type: string;
    title: string | null;
    avatar_color: string | null;
    created_at: string;
  }>;

  return {
    matters: matters.map(
      (row): SearchMatter => ({
        id: row.id,
        code: row.code,
        title: row.title,
        status: row.status as SearchMatter['status'],
        type: row.type as SearchMatter['type'],
        projectId: row.project_id,
        projectName: row.project_name,
        owner:
          row.o_id && row.o_name
            ? toUserRef({ id: row.o_id, name: row.o_name, short_name: row.o_short ?? row.o_name })
            : null,
        updatedAt: row.updated_at,
      }),
    ),
    discussions: discussionRows.map(toDiscussionSummary),
    changes: changeRows.map(
      (row): SearchChangeItem => ({
        id: row.id,
        code: row.code,
        title: row.title,
        status: row.status,
        projectId: row.project_id,
        projectName: row.project_name,
        updatedAt: row.updated_at,
      }),
    ),
    people: peopleRows.map(
      (row): UserPublic =>
        toUserPublic({
          id: row.id,
          username: row.username,
          name: row.name,
          short_name: row.short_name,
          email: row.email,
          type: row.type,
          title: row.title,
          avatar_color: row.avatar_color,
          created_at: row.created_at,
        }),
    ),
    hiddenCount: input.projectId
      ? 0
      : hiddenCount(db, like, visibleProjectIds),
  };
}

function hiddenCount(db: DB, like: string, visibleProjectIds: string[]): number {
  const items = hiddenScope('project_id', visibleProjectIds);
  const discussions = hiddenScope('project_id', visibleProjectIds);
  const changes = hiddenScope('project_id', visibleProjectIds);

  const itemCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM items
          WHERE ${items.sql}
            AND (code LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
                 OR COALESCE(description, '') LIKE ? ESCAPE '\\')`,
      )
      .get(...items.params, like, like, like) as { n: number }
  ).n;

  const discussionCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM discussions d
          WHERE ${discussions.sql}
            AND (d.title LIKE ? ESCAPE '\\' OR COALESCE(d.topic, '') LIKE ? ESCAPE '\\'
                 OR EXISTS (SELECT 1 FROM messages mq
                             WHERE mq.discussion_id = d.id
                               AND mq.body LIKE ? ESCAPE '\\'))`,
      )
      .get(...discussions.params, like, like, like) as { n: number }
  ).n;

  const changeCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM change_requests
          WHERE ${changes.sql}
            AND (code LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
                 OR COALESCE(reason, '') LIKE ? ESCAPE '\\')`,
      )
      .get(...changes.params, like, like, like) as { n: number }
  ).n;

  return itemCount + discussionCount + changeCount;
}
