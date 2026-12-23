import { BOT_SENDER, SYSTEM_SENDER, idFromJst, isPlaceholder, jstFromId, termToMatch, toGrams } from "./text.ts";

export interface Message {
  id: number;
  sender: string;
  text: string;
}

export interface Filter {
  keywords?: string[];
  match?: "all" | "any";
  senders?: string[];
  from?: string;
  to?: string;
}

const NOT_PEOPLE = `sender NOT IN ('${BOT_SENDER}', '${SYSTEM_SENDER}')`;

/** 発言を1件保存する。Webhook が再送されても二重には入らない。 */
export async function saveMessage(
  db: D1Database,
  m: { firstId: number; sender: string; text: string; lineMessageId: string },
): Promise<number> {
  const statements = [
    db
      .prepare(
        `INSERT OR IGNORE INTO messages (id, sender, text, line_message_id)
         SELECT COALESCE(MAX(id), ?1 - 1) + 1, ?2, ?3, ?4 FROM messages WHERE id BETWEEN ?1 AND ?1 + 999`,
      )
      .bind(m.firstId, m.sender, m.text, m.lineMessageId),
    db.prepare("INSERT OR IGNORE INTO senders (name) SELECT ?1 WHERE ?1 <> ?2").bind(m.sender, BOT_SENDER),
  ];
  if (m.sender !== BOT_SENDER && !isPlaceholder(m.text)) {
    statements.push(
      db
        .prepare(
          `INSERT INTO messages_fts (rowid, grams)
           SELECT id, ?1 FROM messages
           WHERE line_message_id = ?2 AND NOT EXISTS (SELECT 1 FROM messages_fts WHERE rowid = messages.id)`,
        )
        .bind(toGrams(m.text), m.lineMessageId),
    );
  }
  await db.batch(statements);
  const row = await findByLineId(db, m.lineMessageId);
  if (!row) throw new Error("保存した発言が見つかりません");
  return row.id;
}

export function findByLineId(db: D1Database, lineMessageId: string): Promise<Message | null> {
  return db
    .prepare("SELECT id, sender, text FROM messages WHERE line_message_id = ?")
    .bind(lineMessageId)
    .first<Message>();
}

/** 送信取り消しされた発言を消す。 */
export async function deleteMessage(db: D1Database, lineMessageId: string): Promise<void> {
  await db.batch([
    db
      .prepare("DELETE FROM messages_fts WHERE rowid = (SELECT id FROM messages WHERE line_message_id = ?)")
      .bind(lineMessageId),
    db.prepare("DELETE FROM messages WHERE line_message_id = ?").bind(lineMessageId),
  ]);
}

/** 絞り込み条件を SQL にする。beforeId より前の発言だけを対象にする。 */
function where(filter: Filter, beforeId: number): { from: string; sql: string; params: (string | number)[] } | null {
  const clauses = [NOT_PEOPLE];
  const params: (string | number)[] = [];
  let from = "messages";

  const keywords = filter.keywords ?? [];
  if (keywords.length > 0) {
    const terms = keywords.map(termToMatch).filter((t) => t !== null);
    if (terms.length === 0) return null;
    from = "messages_fts JOIN messages ON messages.id = messages_fts.rowid";
    clauses.push("messages_fts MATCH ?");
    params.push(terms.join(filter.match === "any" ? " OR " : " AND "));
  }

  const idColumn = keywords.length > 0 ? "messages_fts.rowid" : "messages.id";
  const lower = filter.from ? idFromJst(filter.from) : null;
  if (lower !== null) {
    clauses.push(`${idColumn} >= ?`);
    params.push(lower);
  }
  // to はその日（時刻つきならその分）を含む
  const toStart = filter.to ? idFromJst(filter.to) : null;
  const span = filter.to && filter.to.length > 10 ? 1000 : 24 * 60 * 1000;
  clauses.push(`${idColumn} < ?`);
  params.push(toStart === null ? beforeId : Math.min(beforeId, toStart + span));

  if (filter.senders?.length) {
    clauses.push("sender IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(filter.senders));
  }
  return { from, sql: clauses.join(" AND "), params };
}

export async function searchMessages(
  db: D1Database,
  filter: Filter & { order?: "relevance" | "newest" | "oldest"; limit?: number },
  beforeId: number,
): Promise<{ total: number; messages: Message[] }> {
  const w = where(filter, beforeId);
  if (!w) return { total: 0, messages: [] };
  const byRelevance = filter.order === "relevance" && (filter.keywords?.length ?? 0) > 0;
  const order = byRelevance ? "messages_fts.rank" : `messages.id ${filter.order === "oldest" ? "ASC" : "DESC"}`;
  const limit = Math.max(1, Math.min(60, Math.trunc(filter.limit ?? 30)));
  const [total, rows] = await db.batch<{ n: number } | Message>([
    db.prepare(`SELECT COUNT(*) AS n FROM ${w.from} WHERE ${w.sql}`).bind(...w.params),
    db
      .prepare(`SELECT messages.id, sender, text FROM ${w.from} WHERE ${w.sql} ORDER BY ${order} LIMIT ?`)
      .bind(...w.params, limit),
  ]);
  return { total: (total!.results[0] as { n: number }).n, messages: rows!.results as Message[] };
}

const JST = "CAST(messages.id / 1000 AS INTEGER) * 60, 'unixepoch'";
const GROUPS = {
  sender: "sender",
  year: `strftime('%Y', ${JST})`,
  month: `strftime('%Y-%m', ${JST})`,
  hour: `strftime('%H', ${JST})`,
  weekday: `substr('日月火水木金土', strftime('%w', ${JST}) + 1, 1)`,
} as const;
export type GroupBy = keyof typeof GROUPS;
export const GROUP_KEYS = Object.keys(GROUPS) as GroupBy[];

export async function countMessages(
  db: D1Database,
  filter: Filter & { group_by: GroupBy },
  beforeId: number,
): Promise<{ key: string; count: number }[]> {
  const w = where(filter, beforeId);
  if (!w) return [];
  const order = filter.group_by === "year" || filter.group_by === "month" || filter.group_by === "hour" ? "key" : "count DESC";
  const { results } = await db
    .prepare(
      `SELECT ${GROUPS[filter.group_by]} AS key, COUNT(*) AS count FROM ${w.from}
       WHERE ${w.sql} GROUP BY key ORDER BY ${order} LIMIT 200`,
    )
    .bind(...w.params)
    .all<{ key: string; count: number }>();
  return results;
}

/** ある発言の前後の流れ。 */
export async function getContext(
  db: D1Database,
  id: number,
  before: number,
  after: number,
  beforeId: number,
): Promise<Message[]> {
  const clamp = (n: number) => Math.max(0, Math.min(40, Math.trunc(n)));
  const [prev, next] = await db.batch<Message>([
    db
      .prepare("SELECT id, sender, text FROM messages WHERE id <= ? AND id < ? ORDER BY id DESC LIMIT ?")
      .bind(id, beforeId, clamp(before) + 1),
    db
      .prepare("SELECT id, sender, text FROM messages WHERE id > ? AND id < ? ORDER BY id LIMIT ?")
      .bind(id, beforeId, clamp(after)),
  ]);
  return [...prev!.results.reverse(), ...next!.results];
}

export async function listSenders(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare("SELECT name FROM senders ORDER BY name").all<{ name: string }>();
  return results.map((r) => r.name).filter((n) => n !== SYSTEM_SENDER);
}

export interface Persona {
  name: string;
  senders: string[];
  since: string;
  style: string;
}

export async function loadPersona(db: D1Database): Promise<Persona | null> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  const s = Object.fromEntries(results.map((r) => [r.key, r.value]));
  if (!s.persona_name || !s.persona_senders) return null;
  return {
    name: s.persona_name,
    senders: JSON.parse(s.persona_senders) as string[],
    since: s.persona_since ?? "2000-01-01",
    style: s.persona_style ?? "",
  };
}

/** 口調の手本にする本人の発言を、期間内の3か所から拾う。 */
export async function sampleVoice(db: D1Database, persona: Persona, beforeId: number): Promise<string[]> {
  const start = idFromJst(persona.since) ?? 0;
  const pick = db.prepare(
    `SELECT id, sender, text FROM messages
     WHERE id >= ? AND id < ? AND sender IN (SELECT value FROM json_each(?))
       AND length(text) BETWEEN 4 AND 120 AND text NOT LIKE '[%' AND text NOT LIKE '%http%'
     ORDER BY id LIMIT 15`,
  );
  const rows = await db.batch<Message>(
    [0, 1, 2].map((i) =>
      pick.bind(
        Math.floor(start + ((i + Math.random()) / 3) * Math.max(0, beforeId - start)),
        beforeId,
        JSON.stringify(persona.senders),
      ),
    ),
  );
  const unique = new Map(rows.flatMap((r) => r.results).map((m) => [m.id, m.text]));
  return [...unique.values()];
}

export function formatMessages(messages: Message[], maxChars: number): string {
  return messages
    .map((m) => {
      const text = m.text.length > maxChars ? `${m.text.slice(0, maxChars)}…（以下略）` : m.text;
      return `#${m.id} ${jstFromId(m.id)} ${m.sender}: ${text}`;
    })
    .join("\n");
}
