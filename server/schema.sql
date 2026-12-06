-- 記憶のバー「記録を守る」。再実行しても壊れない。
-- name は正規化した名前（save-rules.js の normalizeName）。合言葉は HMAC にしたものだけを残す。
CREATE TABLE IF NOT EXISTS players (
  name TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  album TEXT NOT NULL DEFAULT '[]',     -- 思い出した人の key の配列（JSON）
  prog INTEGER NOT NULL DEFAULT 0,      -- 続きから：次に来るお客さんの番号（0 は最初から）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,     -- この1時間に合言葉を間違えた回数
  fail_since INTEGER NOT NULL DEFAULT 0
);
-- 接続元ごとの回数の上限（接続元は HMAC にして残し、2時間で消す）
CREATE TABLE IF NOT EXISTS limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limits_since ON limits(since);
