-- Hesio schema for MySQL 8.0 (ported from the v1.0 SQLite schema; SDS §3.5)
-- Conventions: VARCHAR ids, ISO-8601 UTC timestamps as strings, JSON columns as TEXT.
-- Idempotent: executed on every startup. Triggers live in DatabaseInitializer.

CREATE TABLE IF NOT EXISTS users (
  id            VARCHAR(64) PRIMARY KEY,
  username      VARCHAR(100) NOT NULL UNIQUE,
  name          VARCHAR(200) NOT NULL,
  short_name    VARCHAR(80) NOT NULL,
  email         VARCHAR(255) UNIQUE,
  password_hash VARCHAR(200),
  type          VARCHAR(16) NOT NULL DEFAULT 'human' CHECK (type IN ('human', 'agent')),
  title         VARCHAR(200),
  avatar_color  VARCHAR(32),
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id           VARCHAR(64) PRIMARY KEY,
  user_id      VARCHAR(64) NOT NULL,
  token_hash   VARCHAR(128) NOT NULL UNIQUE,
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  expires_at   VARCHAR(32) NOT NULL,
  last_seen_at VARCHAR(32),
  ip           VARCHAR(64),
  user_agent   TEXT,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 个人 AI 密钥库：每个用户可保存多条命名的 OpenAI 兼容密钥。
-- 密文由应用层用 AES-256-GCM 封装；API 只返回掩码，不保存/回显明文。
CREATE TABLE IF NOT EXISTS user_ai_keys (
  id            VARCHAR(64) PRIMARY KEY,
  user_id       VARCHAR(64) NOT NULL,
  name          VARCHAR(80) NOT NULL,
  base_url      VARCHAR(500) NOT NULL,
  model         VARCHAR(200) NOT NULL,
  api_key_enc   TEXT NOT NULL,
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_user_ai_keys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uq_user_ai_keys_user_name (user_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS projects (
  id            VARCHAR(64) PRIMARY KEY,
  project_key   VARCHAR(32) NOT NULL UNIQUE,
  name          VARCHAR(200) NOT NULL,
  goal          TEXT,
  description   TEXT,
  color         VARCHAR(32),
  status        VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  owner_id      VARCHAR(64),
  current_stage VARCHAR(64),
  start_date    VARCHAR(32),
  due_date      VARCHAR(32),
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_projects_owner FOREIGN KEY (owner_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS stages (
  id         VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(64) NOT NULL,
  stage_key  VARCHAR(64) NOT NULL,
  name       VARCHAR(200) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  start_date VARCHAR(32),
  end_date   VARCHAR(32),
  CONSTRAINT fk_stages_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  UNIQUE KEY uq_stages_project_key (project_id, stage_key),
  INDEX idx_stages_project (project_id, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS project_members (
  project_id VARCHAR(64) NOT NULL,
  user_id    VARCHAR(64) NOT NULL,
  role       VARCHAR(16) NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
  joined_at  VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  -- Generated helper so the unique index can enforce "at most one owner per project"
  -- (MySQL has no partial indexes; NULL slots do not collide in a UNIQUE index).
  owner_slot TINYINT GENERATED ALWAYS AS (CASE WHEN role = 'owner' THEN 1 ELSE NULL END) STORED,
  PRIMARY KEY (project_id, user_id),
  CONSTRAINT fk_members_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_members_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_project_members_user (user_id),
  UNIQUE KEY ux_project_single_owner (project_id, owner_slot)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS items (
  id               VARCHAR(64) PRIMARY KEY,
  code             VARCHAR(64) NOT NULL,
  project_id       VARCHAR(64) NOT NULL,
  stage_id         VARCHAR(64),
  -- FR-03 事项分解：直接上级事项（同一项目，单父级；顶层为 NULL）。
  parent_id        VARCHAR(64),
  title            VARCHAR(500) NOT NULL,
  type             VARCHAR(16) NOT NULL DEFAULT 'task',
  status           VARCHAR(16) NOT NULL DEFAULT 'todo' CHECK (status IN ('draft', 'todo', 'doing', 'review', 'done', 'cancelled')),
  owner_id         VARCHAR(64),
  reviewer_id      VARCHAR(64),
  description      TEXT,
  start_day        INT,
  end_day          INT,
  due_date         VARCHAR(32),
  blocked          TINYINT NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  block_reason     TEXT,
  -- FR-07：登记阻塞时可选填写正在等待的对象（人、交付物或外部条件），解除阻塞时一并清空。
  waiting_on       VARCHAR(200),
  -- FR-08：登记阻塞时填写的解除条件；解除时须登记依据，随后与阻塞信息一并清空。
  block_release_condition TEXT,
  -- FR-08：取消必须记录原因/时间/操作者；重开后保留最近重开时间并清空取消快照（历史仍由审计留痕）。
  cancel_reason    TEXT,
  cancelled_at     VARCHAR(32),
  cancelled_by     VARCHAR(64),
  reopened_at      VARCHAR(32),
  collaborator_ids TEXT NOT NULL DEFAULT ('[]'),
  tags             TEXT NOT NULL DEFAULT ('[]'),
  position         INT NOT NULL DEFAULT 0,
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_items_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_items_stage FOREIGN KEY (stage_id) REFERENCES stages(id) ON DELETE SET NULL,
  CONSTRAINT fk_items_parent FOREIGN KEY (parent_id) REFERENCES items(id) ON DELETE SET NULL,
  CONSTRAINT fk_items_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_items_reviewer FOREIGN KEY (reviewer_id) REFERENCES users(id),
  CONSTRAINT chk_items_type CHECK (type IN ('task', 'milestone', 'decision', 'issue')),
  UNIQUE KEY uq_items_project_code (project_id, code),
  INDEX idx_items_project_status (project_id, status),
  INDEX idx_items_owner (owner_id),
  INDEX idx_items_stage (stage_id),
  INDEX idx_items_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS item_dependencies (
  item_id            VARCHAR(64) NOT NULL,
  depends_on_item_id VARCHAR(64) NOT NULL,
  created_at         VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  PRIMARY KEY (item_id, depends_on_item_id),
  CONSTRAINT fk_dep_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  CONSTRAINT fk_dep_depends_on FOREIGN KEY (depends_on_item_id) REFERENCES items(id) ON DELETE CASCADE,
  CHECK (item_id <> depends_on_item_id),
  INDEX idx_item_dependencies_dep (depends_on_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS item_acceptance (
  id         VARCHAR(64) PRIMARY KEY,
  item_id    VARCHAR(64) NOT NULL,
  text       VARCHAR(1000) NOT NULL,
  done       TINYINT NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  sort_order INT NOT NULL DEFAULT 0,
  created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_acceptance_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  INDEX idx_item_acceptance_item (item_id, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS item_deliverables (
  id          VARCHAR(64) PRIMARY KEY,
  item_id     VARCHAR(64) NOT NULL,
  version     VARCHAR(64) NOT NULL,
  name        VARCHAR(255) NOT NULL,
  size        VARCHAR(64),
  uploaded_by VARCHAR(64),
  uploaded_at VARCHAR(32),
  status      VARCHAR(16) NOT NULL DEFAULT 'submitted' CHECK (status IN ('draft', 'submitted', 'accepted', 'rejected')),
  notes       TEXT,
  created_at  VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at  VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_deliverables_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  CONSTRAINT fk_deliverables_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id),
  INDEX idx_item_deliverables_item (item_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-17：成果附件二进制元数据。附件表与交付物版本一对一并随交付物删除；
-- 文件本体保存在 HESIO_FILES_DIR/deliverables，使用随机存储键，不可通过 URL 猜测。
CREATE TABLE IF NOT EXISTS item_deliverable_files (
  deliverable_id VARCHAR(64) PRIMARY KEY,
  original_name  VARCHAR(255) NOT NULL,
  mime_type      VARCHAR(100) NOT NULL,
  file_size      BIGINT NOT NULL,
  sha256         CHAR(64) NOT NULL,
  storage_key    VARCHAR(80) NOT NULL,
  created_at     VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_deliverable_file_deliverable FOREIGN KEY (deliverable_id) REFERENCES item_deliverables(id) ON DELETE CASCADE,
  CONSTRAINT uq_deliverable_file_storage UNIQUE (storage_key),
  CHECK (file_size >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS discussions (
  id                VARCHAR(64) PRIMARY KEY,
  project_id        VARCHAR(64) NOT NULL,
  title             VARCHAR(500) NOT NULL,
  topic             VARCHAR(500),
  author_id         VARCHAR(64),
  status            VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  converted_item_id VARCHAR(64),
  created_at        VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at        VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_discussions_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_discussions_author FOREIGN KEY (author_id) REFERENCES users(id),
  CONSTRAINT fk_discussions_item FOREIGN KEY (converted_item_id) REFERENCES items(id) ON DELETE SET NULL,
  INDEX idx_discussions_project (project_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS messages (
  id            VARCHAR(64) PRIMARY KEY,
  discussion_id VARCHAR(64) NOT NULL,
  author_id     VARCHAR(64),
  body          TEXT NOT NULL,
  kind          VARCHAR(16) NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'system')),
  seq           INT NOT NULL DEFAULT 0,
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_messages_discussion FOREIGN KEY (discussion_id) REFERENCES discussions(id) ON DELETE CASCADE,
  CONSTRAINT fk_messages_author FOREIGN KEY (author_id) REFERENCES users(id),
  UNIQUE KEY uq_messages_discussion_seq (discussion_id, seq),
  INDEX idx_messages_discussion (discussion_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS change_requests (
  id             VARCHAR(64) PRIMARY KEY,
  project_id     VARCHAR(64) NOT NULL,
  code           VARCHAR(64) NOT NULL,
  title          VARCHAR(500) NOT NULL,
  applicant_id   VARCHAR(64),
  status         VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'revise', 'rejected')),
  before_json    TEXT NOT NULL DEFAULT ('{}'),
  after_json     TEXT NOT NULL DEFAULT ('{}'),
  baseline_version INT NULL,
  applied_version INT NULL,
  reason         TEXT,
  impact         TEXT,
  reviewers_json TEXT NOT NULL DEFAULT ('[]'),
  decided_by     VARCHAR(64),
  decided_at     VARCHAR(32),
  created_at     VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at     VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_changes_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_changes_applicant FOREIGN KEY (applicant_id) REFERENCES users(id),
  CONSTRAINT fk_changes_decided_by FOREIGN KEY (decided_by) REFERENCES users(id),
  UNIQUE KEY uq_change_requests_project_code (project_id, code),
  INDEX idx_change_requests_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS change_request_items (
  change_request_id VARCHAR(64) NOT NULL,
  item_id           VARCHAR(64) NOT NULL,
  PRIMARY KEY (change_request_id, item_id),
  CONSTRAINT fk_cri_change FOREIGN KEY (change_request_id) REFERENCES change_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_cri_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  INDEX idx_change_request_items_item (item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-09 计划版本历史：每次批准一份计划变更，保存一份统一生效后的完整计划快照。
-- version 在项目内从 1 递增；change_requests.baseline_version 记录申请所依据的版本。
CREATE TABLE IF NOT EXISTS plan_versions (
  id                VARCHAR(64) PRIMARY KEY,
  project_id        VARCHAR(64) NOT NULL,
  version           INT NOT NULL,
  change_request_id VARCHAR(64) NULL,
  snapshot_json     LONGTEXT NOT NULL,
  summary_json      TEXT NULL,
  created_by        VARCHAR(64) NULL,
  created_at        VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_plan_versions_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_plan_versions_change FOREIGN KEY (change_request_id) REFERENCES change_requests(id) ON DELETE SET NULL,
  CONSTRAINT fk_plan_versions_user FOREIGN KEY (created_by) REFERENCES users(id),
  UNIQUE KEY uq_plan_versions_project_version (project_id, version),
  INDEX idx_plan_versions_project (project_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS contribution_rows (
  id            VARCHAR(64) PRIMARY KEY,
  project_id    VARCHAR(64) NOT NULL,
  member_id     VARCHAR(64),
  member_name   VARCHAR(200) NOT NULL,
  items_json    TEXT NOT NULL DEFAULT ('[]'),
  types_json    TEXT NOT NULL DEFAULT ('[]'),
  evidence_json TEXT NOT NULL DEFAULT ('[]'),
  meta_json     TEXT NULL,
  status        VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'disputed')),
  note          TEXT,
  sort_order    INT NOT NULL DEFAULT 0,
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_contrib_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_contrib_member FOREIGN KEY (member_id) REFERENCES users(id),
  INDEX idx_contribution_rows_project (project_id, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS notifications (
  id         VARCHAR(64) PRIMARY KEY,
  user_id    VARCHAR(64) NOT NULL,
  project_id VARCHAR(64),
  kind       VARCHAR(16) NOT NULL DEFAULT 'system' CHECK (kind IN ('assign', 'review', 'mention', 'change', 'system', 'blocked')),
  title      VARCHAR(500) NOT NULL,
  detail     TEXT,
  link_to    VARCHAR(500),
  `read`     TINYINT NOT NULL DEFAULT 0 CHECK (`read` IN (0, 1)),
  created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  read_at    VARCHAR(32),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_notifications_user (user_id, `read`, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-11 通知订阅：按「成员 × 项目 × 事件类型」保存分发开关；没有记录的类型默认视为订阅。
CREATE TABLE IF NOT EXISTS notification_subscriptions (
  user_id    VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  kind       VARCHAR(16) NOT NULL CHECK (kind IN ('assign', 'review', 'mention', 'change', 'system', 'blocked')),
  enabled    TINYINT NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at VARCHAR(32) NOT NULL,
  PRIMARY KEY (user_id, project_id, kind),
  CONSTRAINT fk_notif_sub_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_sub_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id           VARCHAR(64) PRIMARY KEY,
  actor_id     VARCHAR(64),
  actor_name   VARCHAR(200) NOT NULL,
  action       VARCHAR(16) NOT NULL CHECK (action IN ('create', 'update', 'delete', 'accept', 'reject', 'approve', 'block', 'archive', 'cancel', 'reopen', 'login', 'logout')),
  target_type  VARCHAR(64),
  target_id    VARCHAR(64),
  target_label VARCHAR(500) NOT NULL,
  project_id   VARCHAR(64),
  ip           VARCHAR(64),
  detail       TEXT,
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  INDEX idx_audit_project (project_id, created_at),
  INDEX idx_audit_actor (actor_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS agent_delegations (
  id           VARCHAR(64) PRIMARY KEY,
  project_id   VARCHAR(64) NOT NULL,
  item_id      VARCHAR(64),
  from_user_id VARCHAR(64),
  to_agent_id  VARCHAR(64),
  action       VARCHAR(16) NOT NULL DEFAULT 'delegated' CHECK (action IN ('delegated', 'accepted', 'completed', 'returned')),
  status       VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'completed', 'returned', 'cancelled')),
  note         TEXT,
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_agent_deleg_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_agent_deleg_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL,
  CONSTRAINT fk_agent_deleg_from FOREIGN KEY (from_user_id) REFERENCES users(id),
  CONSTRAINT fk_agent_deleg_agent FOREIGN KEY (to_agent_id) REFERENCES users(id),
  INDEX idx_agent_delegations_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- AI 协作成员（FR-13）：每个项目可为本项目内的 agent 成员配置职责、能力、工具与访问权限。
-- 成员身份仍落在 users(type='agent') + project_members；删除项目时配置随之级联清理。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_agents (
  project_id       VARCHAR(64) NOT NULL,
  user_id          VARCHAR(64) NOT NULL,
  role_title       VARCHAR(120) NOT NULL DEFAULT 'AI 协作成员',
  responsibilities TEXT,
  capabilities     TEXT,
  tools            VARCHAR(500),
  access_scope     VARCHAR(32) NOT NULL DEFAULT 'project' CHECK (access_scope IN ('project', 'analysis', 'readonly')),
  user_ai_key_id   VARCHAR(64) NULL,
  created_by       VARCHAR(64),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  PRIMARY KEY (project_id, user_id),
  CONSTRAINT fk_project_agents_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_project_agents_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_project_agents_ai_key FOREIGN KEY (user_ai_key_id) REFERENCES user_ai_keys(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- FR-13 / UC-09 部门承接与指派：AI 成员可担任部门经理或执行成员。
-- 一个事项至多由一个部门承接；每个子事项至多形成一条部门指派记录。
-- 承接/指派记录保留部门、经理、执行成员及上下文，不因成员配置变化而丢失。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_departments (
  id               VARCHAR(64) PRIMARY KEY,
  project_id       VARCHAR(64) NOT NULL,
  name             VARCHAR(80) NOT NULL,
  description      VARCHAR(500) NOT NULL DEFAULT '',
  manager_agent_id VARCHAR(64) NOT NULL,
  created_by       VARCHAR(64),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  UNIQUE KEY uq_project_departments_name (project_id, name),
  CONSTRAINT fk_project_departments_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_project_departments_manager FOREIGN KEY (manager_agent_id) REFERENCES users(id),
  INDEX idx_project_departments_manager (manager_agent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS department_members (
  department_id VARCHAR(64) NOT NULL,
  agent_id      VARCHAR(64) NOT NULL,
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  PRIMARY KEY (department_id, agent_id),
  CONSTRAINT fk_department_members_department FOREIGN KEY (department_id) REFERENCES project_departments(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_members_agent FOREIGN KEY (agent_id) REFERENCES users(id),
  INDEX idx_department_members_agent (agent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS department_undertakings (
  id               VARCHAR(64) PRIMARY KEY,
  project_id       VARCHAR(64) NOT NULL,
  item_id          VARCHAR(64) NOT NULL,
  department_id    VARCHAR(64) NOT NULL,
  manager_agent_id VARCHAR(64) NOT NULL,
  requested_by     VARCHAR(64) NOT NULL,
  status           VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active')),
  note             VARCHAR(500),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  UNIQUE KEY uq_department_undertaking_item (item_id),
  CONSTRAINT fk_department_undertakings_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_undertakings_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_undertakings_department FOREIGN KEY (department_id) REFERENCES project_departments(id),
  CONSTRAINT fk_department_undertakings_manager FOREIGN KEY (manager_agent_id) REFERENCES users(id),
  CONSTRAINT fk_department_undertakings_requester FOREIGN KEY (requested_by) REFERENCES users(id),
  INDEX idx_department_undertakings_project (project_id, created_at),
  INDEX idx_department_undertakings_department (department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS department_assignments (
  id               VARCHAR(64) PRIMARY KEY,
  undertaking_id   VARCHAR(64) NOT NULL,
  project_id       VARCHAR(64) NOT NULL,
  child_item_id    VARCHAR(64) NOT NULL,
  assignee_id      VARCHAR(64) NOT NULL,
  manager_agent_id VARCHAR(64) NOT NULL,
  assigned_by      VARCHAR(64) NOT NULL,
  previous_owner_id VARCHAR(64) NULL,
  note             VARCHAR(500),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  revoked_at       VARCHAR(32) NULL,
  revoked_by       VARCHAR(64) NULL,
  revoke_reason    VARCHAR(500) NULL,
  active_child_item_id VARCHAR(64) GENERATED ALWAYS AS
    (CASE WHEN revoked_at IS NULL THEN child_item_id ELSE NULL END) VIRTUAL,
  UNIQUE KEY uq_department_assignment_active_child (active_child_item_id),
  INDEX idx_department_assignment_child_history (child_item_id, created_at),
  CONSTRAINT fk_department_assignments_undertaking FOREIGN KEY (undertaking_id) REFERENCES department_undertakings(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_assignments_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_assignments_child FOREIGN KEY (child_item_id) REFERENCES items(id) ON DELETE CASCADE,
  CONSTRAINT fk_department_assignments_assignee FOREIGN KEY (assignee_id) REFERENCES users(id),
  CONSTRAINT fk_department_assignments_manager FOREIGN KEY (manager_agent_id) REFERENCES users(id),
  CONSTRAINT fk_department_assignments_actor FOREIGN KEY (assigned_by) REFERENCES users(id),
  CONSTRAINT fk_department_assignments_previous_owner FOREIGN KEY (previous_owner_id) REFERENCES users(id),
  CONSTRAINT fk_department_assignments_revoker FOREIGN KEY (revoked_by) REFERENCES users(id),
  INDEX idx_department_assignments_undertaking (undertaking_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------------
-- AI 讨论提取（付费增值功能）：项目级设置、建议、运行记录、讨论进度、额度钱包
-- 说明：AI 运行记录/提案/额度流水为业务数据，删除项目只级联删除设置与提案；
--       ai_runs 与 ai_credit_ledger 保留作审计凭据，故不对其建 ON DELETE 级联外键。
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ai_settings (
  project_id       VARCHAR(64) PRIMARY KEY,
  provider         VARCHAR(16) NOT NULL DEFAULT 'official' CHECK (provider IN ('official', 'custom')),
  auto_enabled     TINYINT NOT NULL DEFAULT 0 CHECK (auto_enabled IN (0, 1)),
  interval_minutes INT NOT NULL DEFAULT 30 CHECK (interval_minutes BETWEEN 1 AND 1440),
  base_url         VARCHAR(500),
  model            VARCHAR(200),
  api_key_enc      TEXT,
  user_ai_key_id   VARCHAR(64) NULL,
  last_run_at      VARCHAR(32),
  last_run_status  VARCHAR(16),
  last_error       VARCHAR(1000),
  updated_by       VARCHAR(64),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_ai_settings_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_settings_ai_key FOREIGN KEY (user_ai_key_id) REFERENCES user_ai_keys(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS ai_runs (
  id                VARCHAR(64) PRIMARY KEY,
  project_id        VARCHAR(64) NOT NULL,
  discussion_id     VARCHAR(64),
  trigger_type      VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual', 'schedule')),
  provider          VARCHAR(16) NOT NULL DEFAULT 'official' CHECK (provider IN ('official', 'custom')),
  model             VARCHAR(200),
  status            VARCHAR(16) NOT NULL CHECK (status IN ('success', 'empty', 'failed')),
  proposal_count    INT NOT NULL DEFAULT 0,
  message_count     INT NOT NULL DEFAULT 0,
  prompt_tokens     INT NOT NULL DEFAULT 0,
  completion_tokens INT NOT NULL DEFAULT 0,
  credit_cost       INT NOT NULL DEFAULT 0,
  latency_ms        INT NOT NULL DEFAULT 0,
  error             VARCHAR(1000),
  created_by        VARCHAR(64),
  created_at        VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  INDEX idx_ai_runs_project (project_id, created_at),
  INDEX idx_ai_runs_discussion (discussion_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS ai_proposals (
  id                   VARCHAR(64) PRIMARY KEY,
  project_id           VARCHAR(64) NOT NULL,
  discussion_id        VARCHAR(64),
  run_id               VARCHAR(64),
  title                VARCHAR(300) NOT NULL,
  description          TEXT,
  type                 VARCHAR(16) NOT NULL DEFAULT 'task',
  acceptance_json      TEXT,
  suggested_owner_name VARCHAR(200),
  suggested_owner_id   VARCHAR(64),
  due_date             VARCHAR(32),
  confidence           INT NOT NULL DEFAULT 60,
  rationale            TEXT,
  status               VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_item_id      VARCHAR(64),
  decided_by           VARCHAR(64),
  decided_at           VARCHAR(32),
  decision_note        VARCHAR(500),
  created_at           VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at           VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_ai_proposals_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_proposals_discussion FOREIGN KEY (discussion_id) REFERENCES discussions(id) ON DELETE SET NULL,
  CONSTRAINT fk_ai_proposals_owner FOREIGN KEY (suggested_owner_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ai_proposals_item FOREIGN KEY (created_item_id) REFERENCES items(id) ON DELETE SET NULL,
  CONSTRAINT chk_ai_proposals_type CHECK (type IN ('task', 'milestone', 'decision', 'issue')),
  INDEX idx_ai_proposals_project (project_id, status, created_at),
  INDEX idx_ai_proposals_discussion (discussion_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS ai_discussion_state (
  discussion_id     VARCHAR(64) PRIMARY KEY,
  last_analyzed_seq INT NOT NULL DEFAULT 0,
  last_analyzed_at  VARCHAR(32),
  last_success_at   VARCHAR(32),
  last_status       VARCHAR(16),
  last_error        VARCHAR(1000),
  last_run_id       VARCHAR(64),
  CONSTRAINT fk_ai_state_discussion FOREIGN KEY (discussion_id) REFERENCES discussions(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS ai_wallets (
  user_id      VARCHAR(64) PRIMARY KEY,
  plan         VARCHAR(16) NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  credits      INT NOT NULL DEFAULT 0,
  period_start VARCHAR(32),
  period_end   VARCHAR(32),
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_ai_wallets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS ai_credit_ledger (
  id            VARCHAR(64) PRIMARY KEY,
  user_id       VARCHAR(64) NOT NULL,
  delta         INT NOT NULL,
  balance_after INT NOT NULL,
  reason        VARCHAR(24) NOT NULL,
  project_id    VARCHAR(64),
  run_id        VARCHAR(64),
  note          VARCHAR(500),
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_ai_ledger_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_ai_ledger_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-06 自由画布：展示布局与业务属性分离。item 节点引用工作事项（坐标仅组织视图，不构成依赖/优先级）；
-- note 节点是自由资料卡（文档标题、说明、链接），只属于画布，不进入事项列表/依赖图。
CREATE TABLE IF NOT EXISTS canvas_nodes (
  id            VARCHAR(64) PRIMARY KEY,
  project_id    VARCHAR(64) NOT NULL,
  kind          VARCHAR(8) NOT NULL CHECK (kind IN ('item', 'note')),
  item_id       VARCHAR(64),
  title         VARCHAR(120),
  body          TEXT,
  link_url      VARCHAR(500),
  color         VARCHAR(16),
  x             DOUBLE NOT NULL DEFAULT 48,
  y             DOUBLE NOT NULL DEFAULT 48,
  z_index       INT NOT NULL DEFAULT 0,
  created_by    VARCHAR(64),
  created_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at    VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_canvas_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_canvas_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  CONSTRAINT fk_canvas_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_canvas_ref CHECK ((kind = 'item' AND item_id IS NOT NULL) OR (kind = 'note' AND item_id IS NULL)),
  CONSTRAINT chk_canvas_coords CHECK (x >= 0 AND y >= 0),
  UNIQUE KEY uk_canvas_item (project_id, item_id),
  INDEX idx_canvas_project (project_id, z_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-05 项目资料与知识组织：项目内资料（文档/决策记录/成果）及与工作事项、其他资料的双向引用。
CREATE TABLE IF NOT EXISTS resources (
  id          VARCHAR(64) PRIMARY KEY,
  project_id  VARCHAR(64) NOT NULL,
  kind        VARCHAR(16) NOT NULL CHECK (kind IN ('doc', 'decision', 'outcome')),
  title       VARCHAR(200) NOT NULL,
  summary     VARCHAR(500),
  content     TEXT,
  source      VARCHAR(500),
  created_by  VARCHAR(64),
  created_at  VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at  VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_resources_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_resources_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_resources_project (project_id, kind, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 引用规范化：资料↔事项固定 resource_id=资料；资料↔资料按资源 id 字典序存放（resource_id < target_id），同一对只存一条。
CREATE TABLE IF NOT EXISTS resource_links (
  id           VARCHAR(64) PRIMARY KEY,
  project_id   VARCHAR(64) NOT NULL,
  resource_id  VARCHAR(64) NOT NULL,
  target_type  VARCHAR(16) NOT NULL CHECK (target_type IN ('item', 'resource')),
  target_id    VARCHAR(64) NOT NULL,
  context      VARCHAR(500),
  created_by   VARCHAR(64),
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_resource_links_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_resource_links_resource FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE,
  CONSTRAINT fk_resource_links_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE KEY uk_resource_links (resource_id, target_type, target_id),
  INDEX idx_resource_links_target (project_id, target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- FR-12 归档前强制结项清单：每次成功归档写入一条当时的处置记录；解除归档不删除历史，再次归档会新增一条。
-- 未完成事项（status <> 'done'）和待处理交付物（submitted / rejected）必须在归档请求中逐项处置，
-- 记录保存归档时的标题/状态快照，不随源数据或成员后续变更而改写。
CREATE TABLE IF NOT EXISTS project_archive_records (
  id               VARCHAR(64) PRIMARY KEY,
  project_id       VARCHAR(64) NOT NULL,
  archived_by      VARCHAR(64) NOT NULL,
  archived_by_name VARCHAR(200) NOT NULL,
  archived_at      VARCHAR(32) NOT NULL,
  closeout_note    VARCHAR(1000),
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_archive_records_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  INDEX idx_archive_records_project (project_id, archived_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS project_archive_resolutions (
  id                    VARCHAR(64) PRIMARY KEY,
  archive_id            VARCHAR(64) NOT NULL,
  project_id            VARCHAR(64) NOT NULL,
  blocker_kind          VARCHAR(16) NOT NULL CHECK (blocker_kind IN ('item', 'deliverable')),
  blocker_id            VARCHAR(64) NOT NULL,
  blocker_code          VARCHAR(80) NOT NULL,
  blocker_title         VARCHAR(500) NOT NULL,
  blocker_status        VARCHAR(32) NOT NULL,
  disposition           VARCHAR(16) NOT NULL CHECK (disposition IN ('carry_over', 'waived')),
  note                  VARCHAR(500) NOT NULL,
  follow_up_owner_id    VARCHAR(64),
  follow_up_owner_name  VARCHAR(200),
  created_at            VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_archive_resolutions_record FOREIGN KEY (archive_id) REFERENCES project_archive_records(id) ON DELETE CASCADE,
  CONSTRAINT fk_archive_resolutions_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  UNIQUE KEY uq_archive_resolution_blocker (archive_id, blocker_kind, blocker_id),
  INDEX idx_archive_resolutions_project (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
