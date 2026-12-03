-- Cloudflare D1 schema for @mailtrace/cloudflare
-- Apply with: wrangler d1 execute mailtrace --file=./schema.sql

CREATE TABLE IF NOT EXISTS mailtrace_messages (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL DEFAULT 'default',
  tracking_token TEXT NOT NULL UNIQUE,
  provider_message_id TEXT NOT NULL DEFAULT '',
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  tags TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT '',
  open_count INTEGER NOT NULL DEFAULT 0,
  unique_open_count INTEGER NOT NULL DEFAULT 0,
  click_count INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  delivered_at TEXT,
  first_opened_at TEXT,
  last_opened_at TEXT,
  first_clicked_at TEXT,
  bounced_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mailtrace_links (
  token TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES mailtrace_messages(id) ON DELETE CASCADE,
  original_url TEXT NOT NULL,
  click_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mailtrace_events (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT UNIQUE,
  message_id TEXT NOT NULL REFERENCES mailtrace_messages(id) ON DELETE CASCADE,
  project TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0,
  is_proxy INTEGER NOT NULL DEFAULT 0,
  proxy_name TEXT NOT NULL DEFAULT '',
  raw_payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mt_messages_project_created ON mailtrace_messages(project, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mt_messages_provider_id ON mailtrace_messages(provider_message_id);
CREATE INDEX IF NOT EXISTS idx_mt_messages_to ON mailtrace_messages(to_email);
CREATE INDEX IF NOT EXISTS idx_mt_events_message ON mailtrace_events(message_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mt_links_message ON mailtrace_links(message_id);
