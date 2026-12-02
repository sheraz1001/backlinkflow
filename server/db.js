/**
 * BacklinkFlow Dashboard — SQLite storage (node:sqlite, no native build).
 * One file at $DATA_DIR/backlinkflow.db holds sites, directories, submissions,
 * settings, saved logins and the activity log.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data-runtime');
fs.mkdirSync(DATA_DIR, { recursive: true });
export const PROOF_DIR = path.join(DATA_DIR, 'proofs');
fs.mkdirSync(PROOF_DIR, { recursive: true });

export const db = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'backlinkflow.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL,
  name TEXT NOT NULL,
  tagline TEXT DEFAULT '',
  short_desc TEXT DEFAULT '',
  long_desc TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  niche TEXT DEFAULT '',
  categories TEXT DEFAULT '',          -- comma list of directory categories to target
  email TEXT DEFAULT '',
  logo_url TEXT DEFAULT '',
  country TEXT DEFAULT '',
  min_dr INTEGER DEFAULT 0,
  per_day INTEGER DEFAULT 10,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS directories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  submit_url TEXT NOT NULL,
  domain TEXT NOT NULL,
  category TEXT NOT NULL,
  niches TEXT DEFAULT '',
  type TEXT DEFAULT 'form',
  auto TEXT DEFAULT 'manual',          -- yes | manual | no (from source data)
  lang TEXT DEFAULT 'en',
  dr INTEGER,
  dofollow INTEGER,
  status TEXT DEFAULT 'alive',         -- alive | dead | paid | new
  notes TEXT DEFAULT '',
  source TEXT DEFAULT 'yaml',          -- yaml | discovered | manual
  has_captcha INTEGER DEFAULT 0,       -- learned by the worker
  needs_login INTEGER DEFAULT 0,       -- learned by the worker
  homepage_only INTEGER DEFAULT 0,
  auto_ok INTEGER DEFAULT 0,           -- learned: an automatic submission worked here
  attempts INTEGER DEFAULT 0,
  successes INTEGER DEFAULT 0,
  approvals INTEGER DEFAULT 0,
  last_checked TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(category, submit_url)
);
CREATE INDEX IF NOT EXISTS dir_domain ON directories(domain);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  directory_id INTEGER NOT NULL REFERENCES directories(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued',
  -- queued | running | submitted | needs_human | confirmed | live | failed | skipped | rejected
  mode TEXT DEFAULT 'auto',            -- auto | manual
  reason TEXT DEFAULT '',
  payload TEXT,                        -- JSON copy for this directory
  proof TEXT,
  listing_url TEXT,
  attempts INTEGER DEFAULT 0,
  priority INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  submitted_at TEXT,
  confirmed_at TEXT,
  live_at TEXT,
  last_link_check TEXT,
  UNIQUE(site_id, directory_id)
);
CREATE INDEX IF NOT EXISTS sub_status ON submissions(status);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS logins (
  id INTEGER PRIMARY KEY,
  domain TEXT NOT NULL UNIQUE,
  cookies TEXT NOT NULL,               -- Playwright cookie array JSON
  note TEXT DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  at TEXT DEFAULT (datetime('now')),
  level TEXT DEFAULT 'info',
  kind TEXT,
  site_id INTEGER,
  directory_id INTEGER,
  message TEXT
);
CREATE INDEX IF NOT EXISTS act_at ON activity(at);
`);

export const one = (sql, ...a) => db.prepare(sql).get(...a);
export const all = (sql, ...a) => db.prepare(sql).all(...a);
export const run = (sql, ...a) => db.prepare(sql).run(...a);

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Settings: DB value wins, then env var, then default. */
const ENV_MAP = {
  ai_base_url: 'AI_BASE_URL', ai_api_key: 'AI_API_KEY', ai_model: 'AI_MODEL',
  imap_host: 'IMAP_HOST', imap_port: 'IMAP_PORT', imap_user: 'IMAP_USER', imap_pass: 'IMAP_PASS',
  submit_email: 'SUBMIT_EMAIL', search_provider: 'SEARCH_PROVIDER', search_api_key: 'SEARCH_API_KEY',
};
const DEFAULTS = {
  ai_model: 'gpt-4o-mini', imap_port: '993', worker_enabled: '1', worker_concurrency: '1',
  min_gap_seconds: '60', global_per_day: '150', search_provider: 'brave', auto_queue_new: '1',
};
export function getSetting(key) {
  const r = one('SELECT value FROM settings WHERE key = ?', key);
  if (r && r.value !== null && r.value !== '') return r.value;
  if (ENV_MAP[key] && process.env[ENV_MAP[key]]) return process.env[ENV_MAP[key]];
  return DEFAULTS[key] ?? '';
}
export function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}
export const SECRET_KEYS = ['ai_api_key', 'imap_pass', 'search_api_key'];

export function log(kind, message, { level = 'info', site_id = null, directory_id = null } = {}) {
  run('INSERT INTO activity(level, kind, site_id, directory_id, message) VALUES(?,?,?,?,?)', level, kind, site_id, directory_id, String(message).slice(0, 1000));
  if (process.env.NODE_ENV !== 'test') console.log(`[${kind}] ${message}`);
}

export function domainOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}
