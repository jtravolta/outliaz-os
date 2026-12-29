-- Multi-mailbox team inbox: verified workspace domains, per-user & shared mailboxes, and thread/message attribution

CREATE TABLE IF NOT EXISTS workspace_domains (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  resend_domain_id TEXT,
  sending_enabled INTEGER NOT NULL DEFAULT 0,
  receiving_enabled INTEGER NOT NULL DEFAULT 0,
  inbound_subdomain TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

CREATE UNIQUE INDEX IF NOT EXISTS workspace_domains_ws_domain_uidx
  ON workspace_domains(workspace_id, domain);

CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  domain_id TEXT REFERENCES workspace_domains(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL,
  display_name TEXT NOT NULL,
  ownership TEXT NOT NULL CHECK (ownership IN ('PERSONAL', 'SHARED')) DEFAULT 'PERSONAL',
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('TEAM', 'PRIVATE')) DEFAULT 'TEAM',
  shared_access_mode TEXT NOT NULL CHECK (shared_access_mode IN ('ALL_MEMBERS', 'SELECTED')) DEFAULT 'ALL_MEMBERS',
  is_default INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'PAUSED')) DEFAULT 'ACTIVE',
  daily_send_cap INTEGER NOT NULL DEFAULT 40,
  signature_text TEXT,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

CREATE UNIQUE INDEX IF NOT EXISTS mailboxes_ws_email_uidx
  ON mailboxes(workspace_id, email_normalized);

CREATE INDEX IF NOT EXISTS mailboxes_ws_owner_idx
  ON mailboxes(workspace_id, owner_user_id, status);

CREATE TABLE IF NOT EXISTS mailbox_members (
  mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_send INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
  PRIMARY KEY (mailbox_id, user_id)
);

CREATE INDEX IF NOT EXISTS mailbox_members_ws_user_idx
  ON mailbox_members(workspace_id, user_id);

ALTER TABLE threads ADD COLUMN mailbox_id TEXT REFERENCES mailboxes(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN mailbox_id TEXT REFERENCES mailboxes(id) ON DELETE SET NULL;
ALTER TABLE enrollments ADD COLUMN mailbox_id TEXT REFERENCES mailboxes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS threads_ws_mailbox_last_msg_idx
  ON threads(workspace_id, mailbox_id, last_message_at);

CREATE INDEX IF NOT EXISTS messages_ws_mailbox_sent_idx
  ON messages(workspace_id, mailbox_id, direction, sent_at);

-- Zero-downtime backfill from existing workspaces.domain and workspace_members.sender_email
INSERT OR IGNORE INTO workspace_domains (
  id,
  workspace_id,
  domain,
  sending_enabled,
  receiving_enabled,
  inbound_subdomain,
  verified_at
)
SELECT
  'dom_' || lower(hex(randomblob(8))),
  w.id,
  lower(trim(w.domain)),
  CASE WHEN w.domain_verified_at IS NOT NULL THEN 1 ELSE 0 END,
  CASE WHEN w.inbound_domain IS NOT NULL AND trim(w.inbound_domain) != '' THEN 1 ELSE 0 END,
  w.inbound_domain,
  w.domain_verified_at
FROM workspaces w
WHERE w.domain IS NOT NULL AND trim(w.domain) != '';

INSERT OR IGNORE INTO mailboxes (
  id,
  workspace_id,
  domain_id,
  email,
  email_normalized,
  display_name,
  ownership,
  owner_user_id,
  visibility,
  shared_access_mode,
  is_default,
  status,
  daily_send_cap
)
SELECT
  'mb_' || lower(hex(randomblob(8))),
  wm.workspace_id,
  wd.id,
  trim(wm.sender_email),
  lower(trim(wm.sender_email)),
  COALESCE(NULLIF(trim(wm.sender_name), ''), u.name, trim(wm.sender_email)),
  'PERSONAL',
  wm.user_id,
  'TEAM',
  'ALL_MEMBERS',
  1,
  CASE WHEN wm.status = 'ACTIVE' THEN 'ACTIVE' ELSE 'PAUSED' END,
  40
FROM workspace_members wm
JOIN users u ON u.id = wm.user_id
LEFT JOIN workspace_domains wd
  ON wd.workspace_id = wm.workspace_id
  AND wd.domain = lower(substr(trim(wm.sender_email), instr(trim(wm.sender_email), '@') + 1))
WHERE wm.sender_email IS NOT NULL AND trim(wm.sender_email) != '';
