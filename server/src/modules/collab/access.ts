import type { DB } from '../../db/database.js';
import { forbidden, notFound } from '../../lib/errors.js';
import type { ProjectRole } from '../../types.js';
import { getProjectRole } from '../items/service.js';

export interface ProjectRow {
  id: string;
  project_key: string;
  name: string;
  goal: string | null;
  description: string | null;
  color: string | null;
  status: string;
  owner_id: string | null;
  current_stage: string | null;
  start_date: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
}

export const READ_ROLES: ProjectRole[] = ['owner', 'member', 'viewer'];
export const WRITE_ROLES: ProjectRole[] = ['owner', 'member'];
export const OWNER_ONLY: ProjectRole[] = ['owner'];

/**
 * Resolve a project by id, falling back to the human-readable project_key so
 * URLs stay friendly (`/api/discussions?project=HES`).
 */
export function findProject(db: DB, ref: string): ProjectRow | null {
  const row = db
    .prepare(
      `SELECT id, project_key, name, goal, description, color, status, owner_id,
              current_stage, start_date, due_date, created_at, updated_at
         FROM projects
        WHERE id = ? OR project_key = ?
        LIMIT 1`,
    )
    .get(ref, ref) as ProjectRow | undefined;
  return row ?? null;
}

export function requireProject(db: DB, ref: string): ProjectRow {
  const row = findProject(db, ref);
  if (!row) throw notFound('项目不存在');
  return row;
}

export interface ProjectAccess {
  project: ProjectRow;
  role: ProjectRole;
}

/** Resolve the project and enforce that the caller holds one of `roles`. */
export function requireProjectAccess(
  db: DB,
  ref: string,
  userId: string,
  roles: ProjectRole[] = READ_ROLES,
): ProjectAccess {
  const project = requireProject(db, ref);
  const role = getProjectRole(db, project.id, userId);
  if (!role) throw forbidden('你不是该项目成员，无权访问');
  if (!roles.includes(role)) throw forbidden('当前项目角色无权执行此操作');
  return { project, role };
}

/** Projects visible to a user, used by global search / audit fallbacks. */
export function listMemberProjectIds(db: DB, userId: string): string[] {
  return (
    db
      .prepare('SELECT project_id FROM project_members WHERE user_id = ?')
      .all(userId) as Array<{ project_id: string }>
  ).map((row) => row.project_id);
}
