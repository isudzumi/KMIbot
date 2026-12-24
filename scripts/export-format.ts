import { type Message, SYSTEM_SENDER } from "../src/history.ts";
import { idFromJst } from "../src/time.ts";

// 英語表示「2016/08/23 Tue」と日本語表示「2016/08/23(火)」
const DATE_LINE = /^(\d{4})\/(\d{2})\/(\d{2})(?: (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)|\([日月火水木金土]\))$/;
const MESSAGE_LINE = /^(\d{1,2}):(\d{2})\t(.*)$/;

/** LINEアプリが書き出したトーク履歴を読む。同じ分の発言は、1ミリ秒ずつずらした id にする。 */
export function parseExport(source: string): Message[] {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const messages: Message[] = [];
  const used = new Map<number, number>();
  let date: string | null = null;
  let open: { base: number; sender: string; lines: string[] } | null = null;

  const close = () => {
    if (!open) return;
    let text = open.lines.join("\n").trimEnd();
    // 複数行の発言は全体が " で囲まれる。中の " はエスケープされない
    if (open.lines.length > 1 && text.length > 1 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
    text = text.trim();
    const n = used.get(open.base) ?? 0;
    used.set(open.base, n + 1);
    if (text) messages.push({ id: open.base + n, sender: open.sender || SYSTEM_SENDER, text });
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
        base: idFromJst(`${date} ${m[1]!.padStart(2, "0")}:${m[2]}`)!,
        sender: tab < 0 ? "" : rest.slice(0, tab),
        lines: [rest.slice(tab + 1)],
      };
      continue;
    }
    (open as { lines: string[] } | null)?.lines.push(line);
  }
  close();
  return messages.sort((a, b) => a.id - b.id);
}
