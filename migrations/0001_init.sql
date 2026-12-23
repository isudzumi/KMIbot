-- id は「日本時間の分 * 1000 + その分の中での連番」。id の順が時系列順になり、期間の絞り込みにも使える。
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  sender TEXT NOT NULL,
  text TEXT NOT NULL,
  line_message_id TEXT
);
CREATE UNIQUE INDEX messages_line_message_id ON messages (line_message_id) WHERE line_message_id IS NOT NULL;

-- 日本語を部分一致で検索するため、本文を2文字ずつに区切った列を索引にする（src/text.ts の toGrams）。
CREATE VIRTUAL TABLE messages_fts USING fts5 (
  grams,
  tokenize = "unicode61 remove_diacritics 0 categories 'L* M* N* P* S* Co'"
);

CREATE TABLE senders (name TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE members (user_id TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE answered_events (event_id TEXT PRIMARY KEY) WITHOUT ROWID;
