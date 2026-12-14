import type { DB } from '../../db/database.js';
import { recordAuditDiff } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { nowIso } from '../../lib/ids.js';
import { toStage, toUserRef } from '../../lib/serialize.js';
import type {
  ProjectDetail,
  ProjectMemberDto,
  ProjectRole,
  ProjectSummary,
  StageDto,
  UserPublic,
} from '../../types.js';

export interface ProjectRow {
  id: string;
  project_key: string;
  name: string;
  goal: string | null;
  description: string | null;
  color: string | null;
  status: 'active' | 'archived';
  owner_id: string;
  current_stage: string | null;
  start_date: string | null;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  u_owner_name: string | null;
  u_owner_short: string | null;
  my_role?: ProjectRole;
}

export interface StageRow {
  id: string;
  project_id: string;
  stage_key: string;
  name: string;
  sort_order: number;
  start_date: string | null;
  end_date: string | null;
}

interface UserRow {
  id: string;
  username: string;
  name: string;
  short_name: string;
  email: string | null;
  type: 'human' | 'agent';
  title: string | null;
  avatar_color: string | null;
  created_at: string;
}

interface MemberRow {
  role: ProjectRole;
  joined_at: string;
  u_id: string;
  u_username: string;
  u_name: string;
  u_short: string;
  u_email: string | null;
  u_type: 'human' | 'agent';
  u_title: string | null;
  u_avatar_color: string | null;
  u_created_at: string;
}

export interface ProjectInput {
  key?: string | null;
  name: string;
  goal?: string | null;
  description?: string | null;
  color?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  stages?: string[];
}

export interface ProjectPatch {
  name?: string;
  goal?: string | null;
  description?: string | null;
  color?: string | null;
  status?: 'active' | 'archived';
  startDate?: string | null;
  dueDate?: string | null;
  currentStage?: string | null;
}

const PROJECT_SELECT = `
  SELECT p.*,
         u.name AS u_owner_name,
         u.short_name AS u_owner_short
    FROM projects p
    LEFT JOIN users u ON u.id = p.owner_id
`;

const DEFAULT_STAGES = ['需求', '设计', '开发', '测试', '发布'];

export function mapUser(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    shortName: row.short_name,
    email: row.email,
    type: row.type,
    title: row.title,
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
  };
}

export function listStages(db: DB, projectId: string): StageDto[] {
  const rows = db
    .prepare(
      'SELECT * FROM stages WHERE project_id = ? ORDER BY sort_order ASC, id ASC',
    )
    .all(projectId) as StageRow[];
  return rows.map(toStage);
}

export function listMembers(db: DB, projectId: string): ProjectMemberDto[] {
  const rows = db
    .prepare(
      `SELECT pm.role, pm.joined_at,
              u.id AS u_id, u.username AS u_username, u.name AS u_name,
              u.short_name AS u_short, u.email AS u_email, u.type AS u_type,
              u.title AS u_title, u.avatar_color AS u_avatar_color,
              u.created_at AS u_created_at
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
        WHERE pm.project_id = ?
        ORDER BY CASE pm.role
                   WHEN 'owner' THEN 0
                   WHEN 'member' THEN 1
                   ELSE 2
                 END, pm.joined_at ASC, u.name ASC`,
    )
    .all(projectId) as MemberRow[];

  return rows.map((row) => ({
    user: mapUser({
      id: row.u_id,
      username: row.u_username,
      name: row.u_name,
      short_name: row.u_short,
      email: row.u_email,
      type: row.u_type,
      title: row.u_title,
      avatar_color: row.u_avatar_color,
      created_at: row.u_created_at,
    }),
    role: row.role,
    joinedAt: row.joined_at,
  }));
}

export function getProjectRow(db: DB, projectId: string): ProjectRow | null {
  const row = db
    .prepare(`${PROJECT_SELECT} WHERE p.id = ?`)
    .get(projectId) as ProjectRow | undefined;
  return row ?? null;
}

export function getProjectDetail(
  db: DB,
  projectId: string,
  role: ProjectRole,
): ProjectDetail | null {
  const row = getProjectRow(db, projectId);
  return row ? toProjectDetail(db, row, role) : null;
}

function requireProjectRow(db: DB, projectId: string): ProjectRow {
  const row = getProjectRow(db, projectId);
  if (!row) throw notFound('项目不存在');
  return row;
}

function counts(db: DB, projectId: string): {
  memberCount: number;
  itemCount: number;
} {
  const memberCount = (
    db
      .prepare('SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?')
      .get(projectId) as { n: number }
  ).n;
  const itemCount = (
    db
      .prepare('SELECT COUNT(*) AS n FROM items WHERE project_id = ?')
      .get(projectId) as { n: number }
  ).n;
  return { memberCount, itemCount };
}

export function toProjectSummary(
  db: DB,
  row: ProjectRow,
  role: ProjectRole,
): ProjectSummary {
  const stages = listStages(db, row.id);
  const currentStage =
    stages.find((stage) => stage.id === row.current_stage) ?? null;
  const { memberCount, itemCount } = counts(db, row.id);

  return {
    id: row.id,
    key: row.project_key,
    name: row.name,
    goal: row.goal,
    color: row.color,
    status: row.status,
    role,
    currentStage,
    startDate: row.start_date,
    dueDate: row.due_date,
    memberCount,
    itemCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toProjectDetail(
  db: DB,
  row: ProjectRow,
  role: ProjectRole,
): ProjectDetail {
  return {
    ...toProjectSummary(db, row, role),
    stages: listStages(db, row.id),
    members: listMembers(db, row.id),
  };
}

export function listProjectsForUser(
  db: DB,
  userId: string,
): ProjectSummary[] {
  const rows = db
    .prepare(
      `SELECT p.*, u.name AS u_owner_name, u.short_name AS u_owner_short,
              pm.role AS my_role
         FROM projects p
         JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
         LEFT JOIN users u ON u.id = p.owner_id
        ORDER BY p.start_date IS NULL, p.start_date DESC, p.name ASC`,
    )
    .all(userId) as ProjectRow[];
  return rows.map((row) => toProjectSummary(db, row, row.my_role ?? 'viewer'));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function compactKey(value: string): string {
  const compact = value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return compact.slice(0, 8) || `p${Date.now().toString(36).slice(-4)}`;
}

function uniqueProjectKey(db: DB, key: string): string {
  let candidate = key.slice(0, 24);
  let n = 1;
  while (
    db.prepare('SELECT 1 FROM projects WHERE project_key = ?').get(candidate)
  ) {
    n += 1;
    candidate = `${key.slice(0, 20)}-${n}`;
  }
  return candidate;
}

function uniqueProjectId(db: DB, key: string): string {
  let candidate = key;
  let n = 1;
  while (db.prepare('SELECT 1 FROM projects WHERE id = ?').get(candidate)) {
    n += 1;
    candidate = `${key}-${n}`;
  }
  return candidate;
}

function slugifyStage(name: string, index: number): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `stage-${index + 1}`;
}

function projectState(row: ProjectRow): Record<string, unknown> {
  return {
    key: row.project_key,
    name: row.name,
    goal: row.goal,
    description: row.description,
    color: row.color,
    status: row.status,
    ownerId: row.owner_id,
    startDate: row.start_date,
    dueDate: row.due_date,
    currentStage: row.current_stage,
  };
}

// ---------------------------------------------------------------------------
// Mutations (every write appends an audit record)
// ---------------------------------------------------------------------------

export function createProject(
  db: DB,
  actor: UserPublic,
  input: ProjectInput,
  ip: string | null = null,
): ProjectDetail {
  const rawKey = input.key?.trim();
  const baseKey = rawKey
    ? rawKey.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || compactKey(input.name)
    : compactKey(input.name);
  const projectKey = uniqueProjectKey(db, baseKey);
  const projectId = uniqueProjectId(db, projectKey);
  const now = nowIso();
  const stages = (input.stages ?? []).filter((stage) => stage.trim().length > 0);
  const stageNames = stages.length > 0 ? stages : DEFAULT_STAGES;

  const insert = db.transaction(() => {
    db.prepare(
      `INSERT INTO projects
         (id, project_key, name, goal, description, color, status, owner_id,
          current_stage, start_date, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, ?)`,
    ).run(
      projectId,
      projectKey,
      input.name,
      input.goal ?? null,
      input.description ?? null,
      input.color ?? null,
      actor.id,
      input.startDate ?? null,
      input.dueDate ?? null,
      now,
      now,
    );

    const insertStage = db.prepare(
      `INSERT INTO stages
         (id, project_id, stage_key, name, sort_order, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    );
    const usedKeys = new Set<string>();
    const created: string[] = [];
    stageNames.forEach((name, index) => {
      let stageKey = slugifyStage(name, index);
      while (usedKeys.has(stageKey)) stageKey = `${stageKey}-${index + 1}`;
      usedKeys.add(stageKey);
      created.push(`${projectId}:${stageKey}`);
      insertStage.run(
        `${projectId}:${stageKey}`,
        projectId,
        stageKey,
        name,
        index,
      );
    });

    db.prepare('UPDATE projects SET current_stage = ? WHERE id = ?').run(
      created[0] ?? null,
      projectId,
    );

    db.prepare(
      `INSERT INTO project_members (project_id, user_id, role, joined_at)
       VALUES (?, ?, 'owner', ?)`,
    ).run(projectId, actor.id, now);
  });

  insert();

  const row = requireProjectRow(db, projectId);
  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'create',
    targetType: 'project',
    targetId: projectId,
    targetLabel: `${projectKey} · ${input.name}`,
    projectId,
    ip,
    message: '创建项目',
    before: null,
    after: projectState(row),
  });

  return toProjectDetail(db, row, 'owner');
}

export function updateProject(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  input: ProjectPatch,
  ip: string | null = null,
): ProjectDetail {
  const before = projectState(project);
  const sets: string[] = [];
  const params: Array<string | number | null> = [];

  if (input.currentStage !== undefined && input.currentStage !== null) {
    const stage = db
      .prepare('SELECT 1 FROM stages WHERE id = ? AND project_id = ?')
      .get(input.currentStage, project.id);
    if (!stage) throw badRequest('阶段不属于该项目');
    sets.push('current_stage = ?');
    params.push(input.currentStage);
  }

  if (input.name !== undefined) {
    sets.push('name = ?');
    params.push(input.name);
  }
  if (input.goal !== undefined) {
    sets.push('goal = ?');
    params.push(input.goal);
  }
  if (input.description !== undefined) {
    sets.push('description = ?');
    params.push(input.description);
  }
  if (input.color !== undefined) {
    sets.push('color = ?');
    params.push(input.color);
  }
  if (input.status !== undefined) {
    sets.push('status = ?');
    params.push(input.status);
  }
  if (input.startDate !== undefined) {
    sets.push('start_date = ?');
    params.push(input.startDate);
  }
  if (input.dueDate !== undefined) {
    sets.push('due_date = ?');
    params.push(input.dueDate);
  }

  if (sets.length === 0) throw badRequest('没有需要更新的字段');

  sets.push('updated_at = ?');
  params.push(nowIso());
  db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(
    ...params,
    project.id,
  );

  const updated = requireProjectRow(db, project.id);
  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: input.status === 'archived' ? 'archive' : 'update',
    targetType: 'project',
    targetId: project.id,
    targetLabel: `${project.project_key} · ${updated.name}`,
    projectId: project.id,
    ip,
    message: input.status === 'archived' ? '归档项目' : '更新项目',
    before,
    after: projectState(updated),
  });

  return toProjectDetail(db, updated, 'owner');
}

function assertUserExists(db: DB, userId: string): void {
  const user = db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId);
  if (!user) throw notFound('用户不存在');
}

export function addProjectMember(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  userId: string,
  role: ProjectRole,
  ip: string | null = null,
): ProjectMemberDto[] {
  assertUserExists(db, userId);

  const existing = db
    .prepare(
      'SELECT role FROM project_members WHERE project_id = ? AND user_id = ?',
    )
    .get(project.id, userId) as { role: ProjectRole } | undefined;
  if (existing) throw conflict('该用户已是项目成员');
  if (role === 'owner' && project.owner_id !== userId) {
    throw conflict('项目已存在负责人，请使用角色变更接口转让');
  }

  db.prepare(
    `INSERT INTO project_members (project_id, user_id, role, joined_at)
     VALUES (?, ?, ?, ?)`,
  ).run(project.id, userId, role, nowIso());

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'create',
    targetType: 'project_member',
    targetId: `${project.id}:${userId}`,
    targetLabel: `${project.project_key} · ${userId} (${role})`,
    projectId: project.id,
    ip,
    message: '新增项目成员',
    before: null,
    after: { userId, role },
  });

  return listMembers(db, project.id);
}

export function updateProjectMemberRole(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  userId: string,
  role: ProjectRole,
  ip: string | null = null,
): ProjectMemberDto[] {
  const existing = db
    .prepare(
      'SELECT role FROM project_members WHERE project_id = ? AND user_id = ?',
    )
    .get(project.id, userId) as { role: ProjectRole } | undefined;
  if (!existing) throw notFound('该项目中没有此成员');
  if (existing.role === role) throw badRequest('角色未发生变化');

  if (role === 'owner') {
    const transfer = db.transaction(() => {
      db.prepare(
        `UPDATE project_members SET role = 'member'
          WHERE project_id = ? AND user_id = ?`,
      ).run(project.id, project.owner_id);
      db.prepare(
        'UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?',
      ).run(role, project.id, userId);
      db.prepare(
        'UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?',
      ).run(userId, nowIso(), project.id);
    });
    transfer();
  } else {
    if (project.owner_id === userId) {
      throw conflict('不能直接降级负责人，请先转让负责人');
    }
    db.prepare(
      'UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?',
    ).run(role, project.id, userId);
  }

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'project_member',
    targetId: `${project.id}:${userId}`,
    targetLabel: `${project.project_key} · ${userId} (${existing.role} → ${role})`,
    projectId: project.id,
    ip,
    message: '变更项目成员角色',
    before: { userId, role: existing.role },
    after: { userId, role },
  });

  return listMembers(db, project.id);
}

export function removeProjectMember(
  db: DB,
  actor: UserPublic,
  project: ProjectRow,
  userId: string,
  ip: string | null = null,
): ProjectMemberDto[] {
  const existing = db
    .prepare(
      'SELECT role FROM project_members WHERE project_id = ? AND user_id = ?',
    )
    .get(project.id, userId) as { role: ProjectRole } | undefined;
  if (!existing) throw notFound('该项目中没有此成员');
  if (userId === project.owner_id) {
    throw conflict('不能移除项目负责人，请先转让负责人');
  }

  db.prepare(
    'DELETE FROM project_members WHERE project_id = ? AND user_id = ?',
  ).run(project.id, userId);

  recordAuditDiff(db, {
    actorId: actor.id,
    actorName: actor.name,
    action: 'update',
    targetType: 'project_member',
    targetId: `${project.id}:${userId}`,
    targetLabel: `${project.project_key} · ${userId}`,
    projectId: project.id,
    ip,
    message: '移除项目成员',
    before: { userId, role: existing.role },
    after: null,
  });

  return listMembers(db, project.id);
}
