-- Migration 001: the spec §7.2 schema, verbatim. STRICT tables; WAL and
-- foreign_keys are set by open.ts, not here. Forward-only: never edit an
-- applied migration — add the next numbered file instead.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  theme_mode TEXT CHECK (theme_mode IN ('light', 'dark')),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  persons TEXT,
  time_minutes TEXT,
  tags TEXT,
  notes TEXT,
  source TEXT,
  ingredients TEXT,
  steps TEXT,
  rev INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE meal_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_date TEXT,
  days TEXT,
  rev INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE shopping_items (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT
) STRICT;
