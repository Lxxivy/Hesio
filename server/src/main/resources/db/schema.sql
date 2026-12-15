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
  title            VARCHAR(500) NOT NULL,
  type             VARCHAR(16) NOT NULL DEFAULT 'task' CHECK (type IN ('task', 'milestone', 'decision')),
  status           VARCHAR(16) NOT NULL DEFAULT 'todo' CHECK (status IN ('draft', 'todo', 'doing', 'review', 'done')),
  owner_id         VARCHAR(64),
  reviewer_id      VARCHAR(64),
  description      TEXT,
  start_day        INT,
  end_day          INT,
  due_date         VARCHAR(32),
  blocked          TINYINT NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  block_reason     TEXT,
  collaborator_ids TEXT NOT NULL DEFAULT ('[]'),
  tags             TEXT NOT NULL DEFAULT ('[]'),
  position         INT NOT NULL DEFAULT 0,
  created_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at       VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_items_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_items_stage FOREIGN KEY (stage_id) REFERENCES stages(id) ON DELETE SET NULL,
  CONSTRAINT fk_items_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT fk_items_reviewer FOREIGN KEY (reviewer_id) REFERENCES users(id),
  UNIQUE KEY uq_items_project_code (project_id, code),
  INDEX idx_items_project_status (project_id, status),
  INDEX idx_items_owner (owner_id),
  INDEX idx_items_stage (stage_id)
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

CREATE TABLE IF NOT EXISTS contribution_rows (
  id            VARCHAR(64) PRIMARY KEY,
  project_id    VARCHAR(64) NOT NULL,
  member_id     VARCHAR(64),
  member_name   VARCHAR(200) NOT NULL,
  items_json    TEXT NOT NULL DEFAULT ('[]'),
  types_json    TEXT NOT NULL DEFAULT ('[]'),
  evidence_json TEXT NOT NULL DEFAULT ('[]'),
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
  kind       VARCHAR(16) NOT NULL DEFAULT 'system' CHECK (kind IN ('assign', 'review', 'mention', 'change', 'system')),
  title      VARCHAR(500) NOT NULL,
  detail     TEXT,
  link_to    VARCHAR(500),
  `read`     TINYINT NOT NULL DEFAULT 0 CHECK (`read` IN (0, 1)),
  created_at VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  read_at    VARCHAR(32),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_notifications_user (user_id, `read`, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id           VARCHAR(64) PRIMARY KEY,
  actor_id     VARCHAR(64),
  actor_name   VARCHAR(200) NOT NULL,
  action       VARCHAR(16) NOT NULL CHECK (action IN ('create', 'update', 'accept', 'reject', 'approve', 'block', 'archive', 'login', 'logout')),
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
  action       VARCHAR(16) NOT NULL DEFAULT 'delegated' CHECK (action IN ('delegated', 'accepted', 'returned')),
  status       VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'returned', 'cancelled')),
  note         TEXT,
  created_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  updated_at   VARCHAR(32) NOT NULL DEFAULT (DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%fZ')),
  CONSTRAINT fk_agent_deleg_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_agent_deleg_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL,
  CONSTRAINT fk_agent_deleg_from FOREIGN KEY (from_user_id) REFERENCES users(id),
  CONSTRAINT fk_agent_deleg_agent FOREIGN KEY (to_agent_id) REFERENCES users(id),
  INDEX idx_agent_delegations_project (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
