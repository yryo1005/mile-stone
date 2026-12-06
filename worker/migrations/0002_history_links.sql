-- ボードの変更履歴（ユーザーごとに直近50件を保持する）
CREATE TABLE IF NOT EXISTS board_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(user_id),
  version    INTEGER NOT NULL,
  data       TEXT NOT NULL,
  source     TEXT NOT NULL,  -- ui / api / link / restore / init
  summary    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_user ON board_history(user_id, id);

-- 適用済みのリンク（同じリンクが2回開かれた場合に重複して適用しないために用いる）
CREATE TABLE IF NOT EXISTS applied_links (
  user_id    TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  version    INTEGER NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, nonce)
);

-- 既存のボードを最初の履歴として登録する
INSERT INTO board_history (user_id, version, data, source, summary, created_at)
  SELECT user_id, version, data, 'init', '', updated_at FROM boards;
