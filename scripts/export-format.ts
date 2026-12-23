import { SYSTEM_SENDER, idFromJst, isPlaceholder, toGrams } from "../src/text.ts";

export interface ExportedMessage {
  id: number;
  sender: string;
  text: string;
}

// 英語表示「2016/08/23 Tue」と日本語表示「2016/08/23(火)」
const DATE_LINE = /^(\d{4})\/(\d{2})\/(\d{2})(?: (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)|\([日月火水木金土]\))$/;
const MESSAGE_LINE = /^(\d{1,2}):(\d{2})\t(.*)$/;

/** LINEアプリが書き出したトーク履歴を読む。 */
export function parseExport(source: string): ExportedMessage[] {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const messages: ExportedMessage[] = [];
  let date: string | null = null;
  let open: { minute: string; sender: string; lines: string[] } | null = null;
  const used = new Map<number, number>();

  const close = () => {
    if (!open) return;
    let text = open.lines.join("\n").trimEnd();
    // 複数行の発言は全体が " で囲まれる。中の " はエスケープされない
    if (open.lines.length > 1 && text.length > 1 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
    text = text.replaceAll("\0", "").trim();
    const base = idFromJst(open.minute)!;
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    if (n > 999) throw new Error(`${open.minute} の発言が1000件を超えています`);
    if (text) messages.push({ id: base + n, sender: open.sender || SYSTEM_SENDER, text });
    open = null;
  };

  for (const line of lines) {
    const d = DATE_LINE.exec(line);
    if (d) {
      close();
      date = `${d[1]}-${d[2]}-${d[3]}`;
      continue;
    }
    const m = date ? MESSAGE_LINE.exec(line) : null;
    if (m) {
      close();
      const rest = m[3]!;
      const tab = rest.indexOf("\t");
      open = {
        minute: `${date} ${m[1]!.padStart(2, "0")}:${m[2]}`,
        sender: tab < 0 ? "" : rest.slice(0, tab),
        lines: [rest.slice(tab + 1)],
      };
      continue;
    }
    (open as { lines: string[] } | null)?.lines.push(line);
  }
  close();
  return messages;
}

const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
const MAX_STATEMENT_BYTES = 90_000; // D1の上限は100,000バイト

function* inserts(prefix: string, rows: Iterable<string>): Generator<string> {
  let values: string[] = [];
  let size = 0;
  for (const row of rows) {
    const bytes = Buffer.byteLength(row) + 2;
    if (size + bytes > MAX_STATEMENT_BYTES && values.length > 0) {
      yield `${prefix} VALUES\n${values.join(",\n")};\n`;
      values = [];
      size = 0;
    }
    values.push(row);
    size += bytes;
  }
  if (values.length > 0) yield `${prefix} VALUES\n${values.join(",\n")};\n`;
}

/** D1に流し込むSQL。同じ範囲をもう一度流しても重複しない。 */
export function* toSql(messages: ExportedMessage[]): Generator<string> {
  if (messages.length === 0) return;
  const searchable = messages.filter((m) => m.sender !== SYSTEM_SENDER && !isPlaceholder(m.text));
  yield* inserts(
    "INSERT OR IGNORE INTO messages (id, sender, text)",
    messages.map((m) => `(${m.id},${literal(m.sender)},${literal(m.text)})`),
  );
  yield* inserts(
    "INSERT OR REPLACE INTO messages_fts (rowid, grams)",
    searchable.map((m) => `(${m.id},${literal(toGrams(m.text))})`),
  );
  yield* inserts(
    "INSERT OR IGNORE INTO senders (name)",
    [...new Set(messages.map((m) => m.sender))].map((s) => `(${literal(s)})`),
  );
}
