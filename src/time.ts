// 発言の id は「日本時間を UTC とみなしたエポックミリ秒」。id の順が時系列順になり、そのまま日時に戻せる。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const idFromEpochMs = (ms: number): number => ms + JST_OFFSET_MS;

/** "YYYY-MM-DD" または "YYYY-MM-DD HH:MM"（日本時間）を id にする。読めなければ null。 */
export function idFromJst(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map((part) => Number(part ?? 0));
  return Date.UTC(y!, mo! - 1, d!, h!, mi!);
}

/** "YYYY-MM-DD HH:MM"（日本時間） */
export const jstFromId = (id: number): string => new Date(id).toISOString().slice(0, 16).replace("T", " ");

export const monthOf = (id: number): string => new Date(id).toISOString().slice(0, 7);

/** from から to までの月（両端を含む） */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  const [year, month] = from.split("-").map(Number);
  for (let i = 0; ; i++) {
    const m = new Date(Date.UTC(year!, month! - 1 + i, 1)).toISOString().slice(0, 7);
    if (m > to) return months;
    months.push(m);
  }
}
