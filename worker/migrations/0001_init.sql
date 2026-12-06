-- ユーザー（ページの所有者）
CREATE TABLE IF NOT EXISTS users (
  user_id      TEXT PRIMARY KEY,
  pin_hash     TEXT NOT NULL,
  pin_salt     TEXT NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

-- ユーザーごとのボード（JSON文書）
CREATE TABLE IF NOT EXISTS boards (
  user_id    TEXT PRIMARY KEY REFERENCES users(user_id),
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 編集用トークン（トークンそのものではなくSHA-256のハッシュを保存する）
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(user_id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ユーザー作成の記録（IPアドレスごとの作成数の制限に用いる）
CREATE TABLE IF NOT EXISTS create_log (
  ip         TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_create_log_ip ON create_log(ip, created_at);
