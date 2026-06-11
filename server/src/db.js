import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new Database(path.join(config.dataDir, 'coconuts.sqlite'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  avatar        TEXT NOT NULL DEFAULT '🥥',
  email         TEXT UNIQUE,
  pass_hash     TEXT,
  pass_salt     TEXT,
  balance       INTEGER NOT NULL DEFAULT 0,
  is_guest      INTEGER NOT NULL DEFAULT 1,
  banned        INTEGER NOT NULL DEFAULT 0,
  last_bonus_at INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL REFERENCES users(id),
  type           TEXT NOT NULL,
  amount         INTEGER NOT NULL,
  balance_before INTEGER NOT NULL,
  balance_after  INTEGER NOT NULL,
  match_id       TEXT,
  payment_id     TEXT,
  meta           TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id, id DESC);

CREATE TABLE IF NOT EXISTS matches (
  id            TEXT PRIMARY KEY,
  mode          TEXT NOT NULL,            -- 'ai' | 'private' | 'public'
  p1_id         TEXT NOT NULL,
  p2_id         TEXT NOT NULL,            -- AI opponents use synthetic ids ('ai:lao', …)
  ai_profile    TEXT,
  rounds_played INTEGER NOT NULL DEFAULT 0,
  p1_score      INTEGER NOT NULL DEFAULT 0,
  p2_score      INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL,
  ended_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_matches_p1 ON matches(p1_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_p2 ON matches(p2_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rounds (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id     TEXT NOT NULL REFERENCES matches(id),
  round_no     INTEGER NOT NULL,
  hider_id     TEXT NOT NULL,
  guesser_id   TEXT NOT NULL,
  hidden_index INTEGER,
  guess_index  INTEGER,
  stake        INTEGER NOT NULL,
  pot          INTEGER NOT NULL,
  winner_id    TEXT,
  result       TEXT,                      -- 'correct' | 'wrong' | 'timeout' | 'cancelled'
  shuffle_seed INTEGER,
  started_at   INTEGER NOT NULL,
  ended_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_rounds_match ON rounds(match_id);

CREATE TABLE IF NOT EXISTS payments (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id),
  pack_id            TEXT NOT NULL,
  amount_cents       INTEGER NOT NULL,
  currency           TEXT NOT NULL,
  tokens             INTEGER NOT NULL,
  status             TEXT NOT NULL,       -- 'created' | 'completed' | 'failed' | 'refunded'
  provider           TEXT NOT NULL,
  provider_order_id  TEXT,
  provider_capture_id TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_order ON payments(provider_order_id)
  WHERE provider_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_stats (
  user_id     TEXT PRIMARY KEY REFERENCES users(id),
  games       INTEGER NOT NULL DEFAULT 0,
  wins        INTEGER NOT NULL DEFAULT 0,
  losses      INTEGER NOT NULL DEFAULT 0,
  cur_streak  INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  ai_games    INTEGER NOT NULL DEFAULT 0,
  ai_wins     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  action     TEXT NOT NULL,
  target     TEXT,
  meta       TEXT,
  created_at INTEGER NOT NULL
);
`);

export const now = () => Date.now();
