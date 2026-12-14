/**
 * Shared API/server types for the Hesio API (contract v1.0).
 *
 * This file is the single shared type surface for all server modules.
 * Downstream modules may extend it, but must not rename or remove existing
 * fields — the web client is written against these shapes.
 */
import type { Database as SqliteDatabase } from 'better-sqlite3';
import type { preHandlerHookHandler } from 'fastify';
import type { AppConfig } from './config.js';

export type ProjectRole = 'owner' | 'member' | 'viewer';
export type UserType = 'human' | 'agent';
export type ItemType = 'task' | 'milestone' | 'decision';
export type ItemStatus = 'draft' | 'todo' | 'doing' | 'review' | 'done';
export type ChangeRequestStatus = 'pending' | 'approved' | 'revise' | 'rejected';
export type DeliverableStatus = 'draft' | 'submitted' | 'accepted' | 'rejected';
export type NotificationKind = 'assign' | 'review' | 'mention' | 'change' | 'system';
export type AuditAction =
  | 'create'
  | 'update'
  | 'accept'
  | 'reject'
  | 'approve'
  | 'block'
  | 'archive'
  | 'login'
  | 'logout';
export type DelegationStatus = 'pending' | 'accepted' | 'returned' | 'cancelled';

export interface UserRef {
  id: string;
  name: string;
  shortName: string;
}

export interface UserPublic extends UserRef {
  username: string;
  email: string | null;
  type: UserType;
  title: string | null;
  avatarColor: string | null;
  createdAt: string;
}

export interface StageDto {
  id: string;
  key: string;
  name: string;
  order: number;
  startDate: string | null;
  endDate: string | null;
}

export interface ProjectMemberDto {
  user: UserPublic;
  role: ProjectRole;
  joinedAt: string;
}

export interface ProjectSummary {
  id: string;
  key: string;
  name: string;
  goal: string | null;
  color: string | null;
  status: 'active' | 'archived';
  role: ProjectRole;
  currentStage: StageDto | null;
  startDate: string | null;
  dueDate: string | null;
  memberCount: number;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDetail extends ProjectSummary {
  stages: StageDto[];
  members: ProjectMemberDto[];
}

export interface AcceptanceDto {
  id: string;
  text: string;
  done: boolean;
  order: number;
  /** Set by the API when an acceptance condition was last ticked/unticked. */
  doneBy?: UserRef | null;
}

export interface DeliverableDto {
  id: string;
  version: string;
  name: string;
  size: string | null;
  uploadedBy: UserRef | null;
  uploadedAt: string | null;
  status: DeliverableStatus;
  notes: string | null;
}

export interface ItemRef {
  id: string;
  code: string;
  title: string;
  status: ItemStatus;
  type: ItemType;
}

export interface ItemDto {
  id: string;
  code: string;
  title: string;
  type: ItemType;
  status: ItemStatus;
  projectId: string;
  stageId: string | null;
  stage: StageDto | null;
  owner: UserRef | null;
  reviewer: UserRef | null;
  collaborators: UserRef[];
  startDay: number | null;
  endDay: number | null;
  dueDate: string | null;
  blocked: boolean;
  blockReason: string | null;
  tags: string[];
  description: string | null;
  acceptance: AcceptanceDto[];
  deliverables: DeliverableDto[];
  dependsOn: ItemRef[];
  downstream: ItemRef[];
  createdAt: string;
  updatedAt: string;
}

export interface DiscussionSummary {
  id: string;
  projectId: string;
  title: string;
  topic: string | null;
  author: UserRef | null;
  status: 'open' | 'closed';
  messageCount: number;
  convertedItemId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageDto {
  id: string;
  discussionId: string;
  author: UserRef | null;
  body: string;
  kind: 'text' | 'system';
  createdAt: string;
}

export interface DiscussionDetail extends DiscussionSummary {
  messages: MessageDto[];
}

export interface ChangeRequestDto {
  id: string;
  code: string;
  projectId: string;
  title: string;
  applicant: UserRef | null;
  status: ChangeRequestStatus;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  reason: string | null;
  impact: string | null;
  reviewers: UserRef[];
  affectedItems: ItemRef[];
  /** Audit detail of the latest approve/revise/reject decision, if any. */
  decisionReason?: string | null;
  decidedBy: UserRef | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContributionRowDto {
  id: string;
  projectId: string;
  member: UserRef | null;
  items: Array<{ itemId: string; title: string }>;
  types: string[];
  evidence: Array<{ count: number }>;
  status: 'pending' | 'confirmed' | 'disputed';
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SearchMatter extends ItemRef {
  projectId: string;
  projectName: string;
  owner: UserRef | null;
  updatedAt: string;
}

export interface SearchChangeItem {
  id: string;
  code: string;
  title: string;
  status: ChangeRequestStatus;
  projectId: string;
  projectName: string;
  updatedAt: string;
}

export interface SearchResults {
  matters: SearchMatter[];
  discussions: DiscussionSummary[];
  changes: SearchChangeItem[];
  people: UserPublic[];
  hiddenCount: number;
}

export interface NotificationDto {
  id: string;
  userId: string;
  kind: NotificationKind;
  title: string;
  detail: string | null;
  linkTo: string | null;
  read: boolean;
  createdAt: string;
  readAt: string | null;
}

export interface AuditLogDto {
  id: string;
  actor: UserRef | null;
  action: AuditAction;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string;
  projectId: string | null;
  ip: string | null;
  detail: string | null;
  createdAt: string;
}

export interface AgentDelegationDto {
  id: string;
  projectId: string;
  itemId: string | null;
  fromUser: UserRef | null;
  toAgent: UserRef | null;
  action: 'delegated' | 'accepted' | 'returned';
  status: DelegationStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HealthResponse {
  ok: true;
  version: string;
}

export interface LoginResponse {
  user: UserPublic;
}

export interface MeResponse {
  user: UserPublic;
}

export interface Paginated<T> {
  total: number;
  items: T[];
  page: number;
  pageSize: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    currentUser: UserPublic | null;
    currentSessionId: string | null;
    projectRole: ProjectRole | null;
  }

  interface FastifyInstance {
    db: SqliteDatabase;
    config: AppConfig;
    requireAuth: preHandlerHookHandler;
    requireProjectRole: (roles: ProjectRole[]) => preHandlerHookHandler;
  }
}
