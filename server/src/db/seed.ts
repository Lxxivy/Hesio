import { existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hashSync } from 'bcryptjs';
import { loadConfig } from '../config.js';
import { closeDatabase, openDatabase } from './database.js';
import { runMigrations } from './migrate.js';
import type { DB } from './database.js';
import { newId } from '../lib/ids.js';

const here = dirname(fileURLToPath(import.meta.url));
const MOCK_PATH = resolve(here, '../../../web/src/mock/data.js');
const YEAR = 2025;
const BASE_TIME = `${YEAR}-11-19T10:30:00+08:00`;

interface MockUser {
  id: string;
  name: string;
  short: string;
  role: string;
  email: string;
}

interface MockProject {
  id: string;
  name: string;
  color: string;
  goal: string;
  stages: string[];
  currentStage: string;
  members: string[];
}

interface MockAcceptance {
  text: string;
  done: boolean;
}

interface MockDeliverable {
  version: string;
  name: string;
  size: string;
  by: string;
  at: string;
  status: string;
}

interface MockMessage {
  id?: string;
  by: string;
  at: string;
  text: string;
}

interface MockItem {
  id: string;
  code: string;
  type: '任务' | '问题' | '决策';
  status: 'todo' | 'doing' | 'review' | 'done';
  projectId: string;
  stage: string;
  title: string;
  owner: string;
  collaborators?: string[];
  startDay?: number;
  endDay?: number;
  due?: string;
  blocked?: boolean;
  blockReason?: string;
  dependsOn?: string[];
  description?: string;
  acceptance?: MockAcceptance[];
  deliverables?: MockDeliverable[];
  reviewer?: string;
  discussions?: MockMessage[];
}

interface MockDiscussion {
  id: string;
  project: string;
  topic: string;
  open: boolean;
  replies: number;
  updated: string;
  messages: MockMessage[];
}

interface MockChangeRequest {
  id: string;
  title: string;
  by: string;
  at: string;
  status: 'pending' | 'recheck' | 'approved' | 'rejected';
  from: string;
  to: string;
  reason: string;
  affected: string[];
  impact: string;
  reviewers: string[];
}

interface MockContributionRow {
  item: string;
  title: string;
  members: Array<{
    by: string;
    short: string;
    kind: string;
    count: number;
    state: 'confirmed' | 'pending' | 'disputed';
    note?: string;
  }>;
}

interface MockNotification {
  id: string;
  type: string;
  title: string;
  detail: string;
  at: string;
  unread: boolean;
}

interface MockAudit {
  at: string;
  actor: string;
  action: string;
  target: string;
  ip: string;
}

interface MockMilestone {
  id: string;
  name: string;
  day: number;
  reached: boolean;
}

interface MockData {
  currentUser: MockUser;
  projects: MockProject[];
  stageWindow: { start: string; end: string; days: number; today: number };
  items: MockItem[];
  discussions: MockDiscussion[];
  changeRequests: MockChangeRequest[];
  contributionRows: MockContributionRow[];
  notifications: MockNotification[];
  auditLog: MockAudit[];
  milestones: MockMilestone[];
}

const PROFILES: Record<
  string,
  {
    id: string;
    username: string;
    email: string;
    title: string;
    color: string;
    type?: 'human' | 'agent';
  }
> = {
  陈晓豪: {
    id: 'u-chen',
    username: 'chen',
    email: 'chen.xh@hesio.team',
    title: '项目负责人',
    color: '#4F46E5',
  },
  李思远: {
    id: 'u-li',
    username: 'li',
    email: 'li.sy@hesio.team',
    title: '前端工程师',
    color: '#0EA5E9',
  },
  周迟: {
    id: 'u-zhou',
    username: 'zhou',
    email: 'zhou.chi@hesio.team',
    title: '产品设计',
    color: '#F59E0B',
  },
  林夏: {
    id: 'u-lin',
    username: 'lin',
    email: 'lin.xia@hesio.team',
    title: '测试工程师',
    color: '#10B981',
  },
  王梓涵: {
    id: 'u-wang',
    username: 'wang',
    email: 'wang.zh@hesio.team',
    title: '后端工程师',
    color: '#EF4444',
  },
  赵启明: {
    id: 'u-zhao',
    username: 'zhao',
    email: 'zhao.qm@hesio.team',
    title: '观察员（只读）',
    color: '#8B5CF6',
  },
  // FR-13：AI 协作成员（不接外部大模型），作为 type=agent 的参与人登记，可被委派事项。
  何小协: {
    id: 'u-agent',
    username: 'agent',
    email: 'agent@hesio.team',
    title: 'AI 协作成员',
    color: '#14B8A6',
    type: 'agent',
  },
};

const PROJECT_KEYS: Record<string, string> = {
  // hesio 的既有事项编号为 HE-####（seed 自 web mock），project_key 必须为 'HE'，
  // 这样 nextItemCode() 才会生成同前缀的 HE-0143 起编号，而不是 HES-0001。
  // project_key 在库内有 UNIQUE 约束，其余演示项目保持各自唯一的 key。
  hesio: 'HE',
  campus: 'CAMP',
  ds: 'DS',
};

const PROJECT_MEMBERS: Record<string, Array<[string, 'owner' | 'member' | 'viewer']>> = {
  hesio: [
    ['陈晓豪', 'owner'],
    ['李思远', 'member'],
    ['周迟', 'member'],
    ['林夏', 'member'],
    ['王梓涵', 'member'],
    ['赵启明', 'viewer'],
    ['何小协', 'member'],
  ],
  campus: [
    ['陈晓豪', 'owner'],
    ['林夏', 'member'],
    ['赵启明', 'viewer'],
  ],
  ds: [
    ['周迟', 'owner'],
    ['陈晓豪', 'member'],
    ['林夏', 'member'],
    ['王梓涵', 'member'],
  ],
};

const STAGE_SLUGS: Record<string, string> = {
  需求: 'requirements',
  设计: 'design',
  开发: 'development',
  测试: 'testing',
  发布: 'release',
  筹备: 'preparation',
  宣讲: 'info-session',
  面试: 'interview',
  录用: 'offer',
  调研: 'research',
  规范: 'spec',
  落地: 'rollout',
};

function stageId(projectId: string, name: string): string | null {
  const slug = STAGE_SLUGS[name];
  return slug ? `${projectId}:${slug}` : null;
}

function projectIdOfName(data: MockData, name: string): string {
  return data.projects.find((project) => project.name === name)?.id ?? 'hesio';
}

function profileId(name: string): string | null {
  return PROFILES[name]?.id ?? null;
}

function parseMockTime(value: string | undefined, fallback = BASE_TIME): string {
  if (!value) return fallback;
  const match = /^(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return fallback;
  const [, month, day, hour, minute] = match;
  return `${YEAR}-${month}-${day}T${hour}:${minute}:00+08:00`;
}

function parseMockDate(value: string | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  return `${YEAR}-${match[1]}-${match[2]}`;
}

function relativeTime(value: string, baseMs = Date.parse(BASE_TIME)): string {
  const text = value.trim();
  let match = /^(\d+)\s*分钟前$/.exec(text);
  if (match) return new Date(baseMs - Number(match[1]) * 60_000).toISOString();
  match = /^(\d+)\s*小时前$/.exec(text);
  if (match) return new Date(baseMs - Number(match[1]) * 3_600_000).toISOString();
  match = /^(\d+)\s*天前$/.exec(text);
  if (match) return new Date(baseMs - Number(match[1]) * 86_400_000).toISOString();
  match = /^昨天\s*(\d{2}):(\d{2})$/.exec(text);
  if (match) {
    const date = new Date(baseMs - 86_400_000);
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(date.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${match[1]}:${match[2]}:00+08:00`;
  }
  return new Date(baseMs).toISOString();
}

function mockItemType(type: MockItem['type']): 'task' | 'decision' {
  return type === '决策' ? 'decision' : 'task';
}

function mapCrStatus(status: MockChangeRequest['status']): string {
  if (status === 'recheck') return 'revise';
  return status;
}

function mapNotificationKind(type: string): string {
  switch (type) {
    case 'review':
      return 'review';
    case 'change':
      return 'change';
    case 'todo':
      return 'assign';
    default:
      return 'system';
  }
}

function mapAuditAction(action: string): string {
  switch (action) {
    case '确认贡献':
      return 'accept';
    case '更新事项':
      return 'update';
    default:
      return 'create';
  }
}

function parseTarget(target: string): {
  type: string;
  id: string | null;
  link: string | null;
} {
  const item = /(HE-\d+)/.exec(target);
  if (item?.[1]) return { type: 'item', id: item[1], link: `/items/${item[1]}` };
  const cr = /(CR-\d+)/.exec(target);
  if (cr?.[1]) return { type: 'change_request', id: cr[1], link: `/changes/${cr[1]}` };
  return { type: 'general', id: null, link: null };
}

export interface SeedResult {
  skipped: boolean;
  users: number;
  projects: number;
  items: number;
  discussions: number;
  changeRequests: number;
}

function tableCount(db: DB, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number })
    .count;
}

function seedAll(db: DB, data: MockData): void {
  const passwordHash = hashSync('demo1234', 10);
  const createdAt = `${YEAR}-11-01T09:00:00+08:00`;

  const insertUser = db.prepare(
    `INSERT INTO users (id, username, name, short_name, email, password_hash, type, title, avatar_color, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [name, profile] of Object.entries(PROFILES)) {
    const short = name.slice(0, 1);
    insertUser.run(
      profile.id,
      profile.username,
      name,
      short,
      profile.email,
      passwordHash,
      profile.type ?? 'human',
      profile.title,
      profile.color,
      createdAt,
      createdAt,
    );
  }

  const insertProject = db.prepare(
    `INSERT INTO projects (id, project_key, name, goal, description, color, status, owner_id, current_stage, start_date, due_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
  );
  const insertStage = db.prepare(
    `INSERT INTO stages (id, project_id, stage_key, name, sort_order, start_date, end_date)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const project of data.projects) {
    const members = PROJECT_MEMBERS[project.id] ?? [];
    const owner = members.find(([, role]) => role === 'owner')?.[0] ?? data.currentUser.name;
    const projectStart = project.id === 'hesio' ? `${YEAR}-11-08` : null;
    const projectDue = project.id === 'hesio' ? `${YEAR}-12-01` : null;

    insertProject.run(
      project.id,
      PROJECT_KEYS[project.id] ?? project.id.toUpperCase(),
      project.name,
      project.goal,
      project.goal,
      project.color,
      profileId(owner),
      stageId(project.id, project.currentStage),
      projectStart,
      projectDue,
      createdAt,
      createdAt,
    );

    const totalStages = Math.max(project.stages.length - 1, 1);
    project.stages.forEach((name, index) => {
      const slug = STAGE_SLUGS[name] ?? `stage-${index}`;
      let startDate: string | null = null;
      let endDate: string | null = null;
      if (project.id === 'hesio') {
        const startDay = Math.round((index / totalStages) * 24);
        const endDay = Math.round(((index + 1) / totalStages) * 24);
        const start = new Date(Date.parse(`${YEAR}-11-08T00:00:00+08:00`) + startDay * 86_400_000);
        const end = new Date(Date.parse(`${YEAR}-11-08T00:00:00+08:00`) + endDay * 86_400_000);
        startDate = start.toISOString().slice(0, 10);
        endDate = end.toISOString().slice(0, 10);
      }
      insertStage.run(
        `${project.id}:${slug}`,
        project.id,
        slug,
        name,
        index,
        startDate,
        endDate,
      );
    });
  }

  const insertMember = db.prepare(
    `INSERT INTO project_members (project_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`,
  );
  for (const [projectId, members] of Object.entries(PROJECT_MEMBERS)) {
    for (const [name, role] of members) {
      const userId = profileId(name);
      if (!userId) throw new Error(`unknown seed user: ${name}`);
      insertMember.run(projectId, userId, role, createdAt);
    }
  }

  const insertItem = db.prepare(
    `INSERT INTO items
       (id, code, project_id, stage_id, title, type, status, owner_id, reviewer_id,
        description, start_day, end_day, due_date, blocked, block_reason,
        collaborator_ids, tags, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertAcceptance = db.prepare(
    `INSERT INTO item_acceptance (id, item_id, text, done, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertDeliverable = db.prepare(
    `INSERT INTO item_deliverables
       (id, item_id, version, name, size, uploaded_by, uploaded_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  data.items.forEach((item, index) => {
    const projectId = item.projectId;
    const ownerId = profileId(item.owner);
    if (!ownerId) throw new Error(`unknown item owner: ${item.owner}`);
    const reviewerId = item.reviewer ? profileId(item.reviewer) : null;
    const collaboratorIds = (item.collaborators ?? [])
      .map(profileId)
      .filter((id): id is string => Boolean(id));
    const itemCreated = `${YEAR}-11-${String(8 + (index % 10)).padStart(2, '0')}T09:00:00+08:00`;
    const tags = item.type === '问题' ? ['issue'] : [];

    insertItem.run(
      item.id,
      item.code,
      projectId,
      stageId(projectId, item.stage),
      item.title,
      mockItemType(item.type),
      item.status,
      ownerId,
      reviewerId,
      item.description ?? null,
      item.startDay ?? null,
      item.endDay ?? null,
      parseMockDate(item.due),
      item.blocked ? 1 : 0,
      item.blockReason ?? null,
      JSON.stringify(collaboratorIds),
      JSON.stringify(tags),
      index,
      itemCreated,
      itemCreated,
    );

    (item.acceptance ?? []).forEach((entry, acceptanceIndex) => {
      insertAcceptance.run(
        newId('acc'),
        item.id,
        entry.text,
        entry.done ? 1 : 0,
        acceptanceIndex,
        itemCreated,
        itemCreated,
      );
    });

    (item.deliverables ?? []).forEach((deliverable) => {
      const uploadedBy = profileId(deliverable.by);
      const status =
        deliverable.status === 'review'
          ? 'submitted'
          : deliverable.status === 'approved'
            ? 'accepted'
            : deliverable.status === 'rejected'
              ? 'rejected'
              : 'submitted';
      insertDeliverable.run(
        newId('dlv'),
        item.id,
        deliverable.version,
        deliverable.name,
        deliverable.size,
        uploadedBy,
        parseMockTime(deliverable.at),
        status,
        itemCreated,
        itemCreated,
      );
    });
  });

  const insertDependency = db.prepare(
    `INSERT INTO item_dependencies (item_id, depends_on_item_id, created_at) VALUES (?, ?, ?)`,
  );
  for (const item of data.items) {
    for (const dependency of item.dependsOn ?? []) {
      insertDependency.run(item.id, dependency, createdAt);
    }
  }

  // Milestones are first-class items (items.type = 'milestone') per SDS 3.5.
  data.milestones.forEach((milestone, index) => {
    const due = new Date(
      Date.parse(`${YEAR}-11-08T00:00:00+08:00`) + milestone.day * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    insertItem.run(
      milestone.id,
      milestone.id,
      'hesio',
      stageId('hesio', '发布'),
      milestone.name,
      'milestone',
      milestone.reached ? 'done' : 'todo',
      profileId('陈晓豪'),
      null,
      null,
      milestone.day,
      milestone.day,
      due,
      0,
      null,
      '[]',
      '[]',
      data.items.length + index,
      createdAt,
      createdAt,
    );
  });

  const insertDiscussion = db.prepare(
    `INSERT INTO discussions (id, project_id, title, topic, author_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertMessage = db.prepare(
    `INSERT INTO messages (id, discussion_id, author_id, body, kind, seq, created_at)
     VALUES (?, ?, ?, ?, 'text', ?, ?)`,
  );
  for (const discussion of data.discussions) {
    const projectId = projectIdOfName(data, discussion.project);
    const author = discussion.messages[0]?.by ?? data.currentUser.name;
    const discussionCreated = parseMockTime(
      discussion.messages[0]?.at,
      parseMockTime(discussion.updated),
    );
    insertDiscussion.run(
      discussion.id,
      projectId,
      discussion.topic,
      discussion.topic,
      profileId(author),
      discussion.open ? 'open' : 'closed',
      discussionCreated,
      parseMockTime(discussion.updated),
    );
    discussion.messages.forEach((message, index) => {
      insertMessage.run(
        message.id ?? `${discussion.id}-m${index + 1}`,
        discussion.id,
        profileId(message.by),
        message.text,
        index + 1,
        parseMockTime(message.at),
      );
    });
  }

  const insertChangeRequest = db.prepare(
    `INSERT INTO change_requests
       (id, project_id, code, title, applicant_id, status, before_json, after_json,
        reason, impact, reviewers_json, decided_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertChangeRequestItem = db.prepare(
    `INSERT INTO change_request_items (change_request_id, item_id) VALUES (?, ?)`,
  );
  for (const change of data.changeRequests) {
    const created = parseMockTime(change.at);
    insertChangeRequest.run(
      change.id,
      'hesio',
      change.id,
      change.title,
      profileId(change.by),
      mapCrStatus(change.status),
      JSON.stringify({ text: change.from }),
      JSON.stringify({ text: change.to }),
      change.reason,
      change.impact,
      JSON.stringify(
        change.reviewers.map(profileId).filter((id): id is string => Boolean(id)),
      ),
      change.status === 'approved' ? created : null,
      created,
      created,
    );
    for (const affected of change.affected) {
      insertChangeRequestItem.run(change.id, affected);
    }
  }

  const insertContribution = db.prepare(
    `INSERT INTO contribution_rows
       (id, project_id, member_id, member_name, items_json, types_json, evidence_json,
        status, note, sort_order, created_at, updated_at)
     VALUES (?, 'hesio', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let contributionOrder = 0;
  for (const row of data.contributionRows) {
    for (const member of row.members) {
      const memberId = profileId(member.by);
      if (!memberId) continue;
      insertContribution.run(
        `crow_${contributionOrder + 1}`,
        memberId,
        member.by,
        JSON.stringify([{ itemId: row.item, title: row.title }]),
        JSON.stringify([member.kind]),
        JSON.stringify([{ count: member.count }]),
        member.state,
        member.note ?? null,
        contributionOrder,
        parseMockTime(data.auditLog[0]?.at),
        parseMockTime(data.auditLog[0]?.at),
      );
      contributionOrder += 1;
    }
  }

  const insertNotification = db.prepare(
    `INSERT INTO notifications
       (id, user_id, kind, title, detail, link_to, read, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const notification of data.notifications) {
    const target = parseTarget(notification.title);
    const created = relativeTime(notification.at);
    insertNotification.run(
      notification.id,
      profileId(data.currentUser.name),
      mapNotificationKind(notification.type),
      notification.title,
      notification.detail,
      target.link,
      notification.unread ? 0 : 1,
      created,
      notification.unread ? null : created,
    );
  }

  const insertAudit = db.prepare(
    `INSERT INTO audit_log
       (id, actor_id, actor_name, action, target_type, target_id, target_label,
        project_id, ip, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'hesio', ?, ?, ?)`,
  );
  for (const [index, audit] of data.auditLog.entries()) {
    const target = parseTarget(audit.target);
    insertAudit.run(
      `aud_seed_${index + 1}`,
      profileId(audit.actor),
      audit.actor,
      mapAuditAction(audit.action),
      target.type,
      target.id,
      audit.target,
      audit.ip,
      audit.target,
      parseMockTime(audit.at, BASE_TIME),
    );
  }
}

export async function seedDatabase(db: DB): Promise<SeedResult> {
  if (tableCount(db, 'users') > 0) {
    return {
      skipped: true,
      users: tableCount(db, 'users'),
      projects: tableCount(db, 'projects'),
      items: tableCount(db, 'items'),
      discussions: tableCount(db, 'discussions'),
      changeRequests: tableCount(db, 'change_requests'),
    };
  }

  if (!existsSync(MOCK_PATH)) {
    throw new Error(`mock data not found: ${MOCK_PATH}`);
  }

  const mockModule = (await import(pathToFileURL(MOCK_PATH).href)) as {
    default?: MockData;
  } & MockData;
  const data = mockModule.default ?? mockModule;

  const run = db.transaction(() => seedAll(db, data));
  run();

  return {
    skipped: false,
    users: tableCount(db, 'users'),
    projects: tableCount(db, 'projects'),
    items: tableCount(db, 'items'),
    discussions: tableCount(db, 'discussions'),
    changeRequests: tableCount(db, 'change_requests'),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  if (process.env.NODE_ENV === 'production') {
    console.error('拒绝在生产环境执行 seed（仅用于本地演示/测试）');
    process.exit(1);
  }

  const config = loadConfig();
  if (process.argv.includes('--force')) {
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${config.databasePath}${suffix}`;
      if (existsSync(file)) rmSync(file, { force: true });
    }
    console.log(`removed existing database: ${config.databasePath}`);
  }

  const db = openDatabase(config.databasePath);
  try {
    runMigrations(db);
    const result = await seedDatabase(db);
    if (result.skipped) {
      console.log(
        `database already seeded, skipped (users=${result.users}, items=${result.items}). ` +
          'Use `pnpm seed -- --force` to rebuild the demo database.',
      );
    } else {
      console.log(
        `seed complete: users=${result.users}, projects=${result.projects}, ` +
          `items=${result.items}, discussions=${result.discussions}, ` +
          `changeRequests=${result.changeRequests} (password: demo1234)`,
      );
    }
  } finally {
    closeDatabase(db);
  }
}
