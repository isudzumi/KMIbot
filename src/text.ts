// Worker と取り込みスクリプトの両方が使う、時刻と検索用文字列の変換。

export const BOT_SENDER = "（bot）";
export const SYSTEM_SENDER = "（システム）";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** "2026-12-23 18:47"（日本時間）の、その分で最初の id。日付だけなら 0:00 とみなす。 */
export function idFromJst(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map((part) => Number(part ?? 0));
  return (Date.UTC(y!, mo! - 1, d!, h!, mi!) / 60_000) * 1000;
}

export function idFromEpochMs(ms: number): number {
  return Math.floor((ms + JST_OFFSET_MS) / 60_000) * 1000;
}

export function jstFromId(id: number): string {
  return new Date(Math.floor(id / 1000) * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

/** 表記ゆれをそろえ、空白と不可視文字を除く。 */
function normalize(text: string): string[] {
  return Array.from(text.normalize("NFKC").toLowerCase().replace(/[\s\p{C}]/gu, ""));
}

/** "ラーメン" を "ラー ーメ メン ン" にする。最後の1文字も入れて、1文字検索を前方一致で行えるようにする。 */
export function toGrams(text: string): string {
  const chars = normalize(text);
  return chars.map((c, i) => c + (chars[i + 1] ?? "")).join(" ");
}

/** 1つの検索語を、toGrams の索引に対する FTS5 の式にする。検索できる文字がなければ null。 */
export function termToMatch(term: string): string | null {
  const chars = normalize(term);
  if (chars.length === 0) return null;
  const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;
  if (chars.length === 1) return `${quote(chars[0]!)} *`;
  return quote(chars.slice(0, -1).map((c, i) => c + chars[i + 1]).join(" "));
}

/** 写真やスタンプの代わりに入る "[Photo]" などの行か。 */
export function isPlaceholder(text: string): boolean {
  return /^\[[^\]]{1,20}\]$/.test(text);
}
