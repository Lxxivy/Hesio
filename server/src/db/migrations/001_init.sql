-- Hesio initial schema (SDS v1.0 §3.5 + additive API columns)
-- Conventions: TEXT ids, ISO-8601 timestamps, JSON stored as TEXT.
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  short_name    TEXT NOT NULL,
  email         TEXT UNIQUE,
  password_hash TEXT,
  type          TEXT NOT NULL DEFAULT 'human' CHECK (type IN ('human', 'agent')),
  title         TEXT,
  avatar_color  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  project_key   TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  goal          TEXT,
  description   TEXT,
  color         TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  owner_id      TEXT REFERENCES users(id),
  current_stage TEXT,
  start_date    TEXT,
  due_date      TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE stages (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_key  TEXT NOT NULL,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  start_date TEXT,
  end_date   TEXT,
  UNIQUE (project_id, stage_key)
);
CREATE INDEX idx_stages_project ON stages(project_id, sort_order);

CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner', 'member', 'viewer')),
  joined_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX idx_project_members_user ON project_members(user_id);
-- A project has at most one owner.
CREATE UNIQUE INDEX ux_project_single_owner
  ON project_members(project_id) WHERE role = 'owner';

CREATE TABLE items (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_id        TEXT REFERENCES stages(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  type            TEXT NOT NULL DEFAULT 'task' CHECK (type IN ('task', 'milestone', 'decision')),
  status          TEXT NOT NULL DEFAULT 'todo'
                    CHECK (status IN ('draft', 'todo', 'doing', 'review', 'done')),
  owner_id        TEXT REFERENCES users(id),
  reviewer_id     TEXT REFERENCES users(id),
  description     TEXT,
  start_day       INTEGER,
  end_day         INTEGER,
  due_date        TEXT,
  blocked         INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  block_reason    TEXT,
  collaborator_ids TEXT NOT NULL DEFAULT '[]',
  tags            TEXT NOT NULL DEFAULT '[]',
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, code)
);
CREATE INDEX idx_items_project_status ON items(project_id, status);
CREATE INDEX idx_items_owner ON items(owner_id);
CREATE INDEX idx_items_stage ON items(stage_id);

CREATE TABLE item_dependencies (
  item_id            TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  depends_on_item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (item_id, depends_on_item_id),
  CHECK (item_id <> depends_on_item_id)
);
CREATE INDEX idx_item_dependencies_dep ON item_dependencies(depends_on_item_id);

CREATE TRIGGER trg_item_dependencies_no_cycle
BEFORE INSERT ON item_dependencies
BEGIN
  SELECT RAISE(ABORT, 'item dependency cycle detected')
  WHERE EXISTS (
    WITH RECURSIVE reach(id) AS (
      SELECT depends_on_item_id
        FROM item_dependencies
       WHERE item_id = NEW.depends_on_item_id
      UNION
      SELECT d.depends_on_item_id
        FROM item_dependencies d
        JOIN reach r ON d.item_id = r.id
    )
    SELECT 1 FROM reach WHERE id = NEW.item_id
  );
END;

CREATE TABLE item_acceptance (
  id         TEXT PRIMARY KEY,
  item_id    TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_item_acceptance_item ON item_acceptance(item_id, sort_order);

CREATE TABLE item_deliverables (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  version     TEXT NOT NULL,
  name        TEXT NOT NULL,
  size        TEXT,
  uploaded_by TEXT REFERENCES users(id),
  uploaded_at TEXT,
  status      TEXT NOT NULL DEFAULT 'submitted'
                CHECK (status IN ('draft', 'submitted', 'accepted', 'rejected')),
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_item_deliverables_item ON item_deliverables(item_id, created_at);

CREATE TABLE discussions (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title             TEXT NOT NULL,
  topic             TEXT,
  author_id         TEXT REFERENCES users(id),
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  converted_item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_discussions_project ON discussions(project_id, updated_at);

CREATE TABLE messages (
  id            TEXT PRIMARY KEY,
  discussion_id TEXT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
  author_id     TEXT REFERENCES users(id),
  body          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'system')),
  seq           INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (discussion_id, seq)
);
CREATE INDEX idx_messages_discussion ON messages(discussion_id, seq);

CREATE TABLE change_requests (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  title         TEXT NOT NULL,
  applicant_id  TEXT REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'revise', 'rejected')),
  before_json   TEXT NOT NULL DEFAULT '{}',
  after_json    TEXT NOT NULL DEFAULT '{}',
  reason        TEXT,
  impact        TEXT,
  reviewers_json TEXT NOT NULL DEFAULT '[]',
  decided_by    TEXT REFERENCES users(id),
  decided_at    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, code)
);
CREATE INDEX idx_change_requests_project ON change_requests(project_id, created_at);

CREATE TABLE change_request_items (
  change_request_id TEXT NOT NULL REFERENCES change_requests(id) ON DELETE CASCADE,
  item_id           TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  PRIMARY KEY (change_request_id, item_id)
);
CREATE INDEX idx_change_request_items_item ON change_request_items(item_id);

CREATE TABLE contribution_rows (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id     TEXT REFERENCES users(id),
  member_name   TEXT NOT NULL,
  items_json    TEXT NOT NULL DEFAULT '[]',
  types_json    TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'confirmed', 'disputed')),
  note          TEXT,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_contribution_rows_project ON contribution_rows(project_id, sort_order);

CREATE TABLE notifications (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'system'
               CHECK (kind IN ('assign', 'review', 'mention', 'change', 'system')),
  title      TEXT NOT NULL,
  detail     TEXT,
  link_to    TEXT,
  read       INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  read_at    TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read, created_at);

CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  actor_id     TEXT,
  actor_name   TEXT NOT NULL,
  action       TEXT NOT NULL
                 CHECK (action IN ('create', 'update', 'accept', 'reject', 'approve',
                                   'block', 'archive', 'login', 'logout')),
  target_type  TEXT,
  target_id    TEXT,
  target_label TEXT NOT NULL,
  project_id   TEXT,
  ip           TEXT,
  detail       TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_audit_project ON audit_log(project_id, created_at);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at);

-- Audit is append-only: mutation is rejected at the database layer.
CREATE TRIGGER trg_audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only: UPDATE is forbidden');
END;

CREATE TRIGGER trg_audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only: DELETE is forbidden');
END;

CREATE TABLE agent_delegations (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id      TEXT REFERENCES items(id) ON DELETE SET NULL,
  from_user_id TEXT REFERENCES users(id),
  to_agent_id  TEXT REFERENCES users(id),
  action       TEXT NOT NULL DEFAULT 'delegated'
                 CHECK (action IN ('delegated', 'accepted', 'returned')),
  status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'accepted', 'returned', 'cancelled')),
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_agent_delegations_project ON agent_delegations(project_id, created_at);
