// メモリに読み込んだ全発言を探す・数える。AWS には触らない。
import { idFromJst, jstFromId } from "./time.ts";

export const BOT_SENDER = "（bot）";
export const SYSTEM_SENDER = "（システム）";

export interface Message {
  id: number;
  sender: string;
  /** 本文。画像やスタンプは "[Photo]" "[Sticker]" など */
  text: string;
  /** 画像の説明や、スタンプのキーワード */
  note?: string;
  /** 画像を保存してあれば true */
  image?: boolean;
}

export interface Filter {
  keywords?: string[];
  match?: "all" | "any";
  senders?: string[];
  kind?: "text" | "image" | "sticker";
  from?: string;
  to?: string;
}

export type GroupBy = "sender" | "year" | "month" | "hour" | "weekday";

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const isPlaceholder = (text: string): boolean => /^\[[^\]\n]{1,20}\]$/.test(text);
const isPerson = (m: Message): boolean => !m.sender.endsWith(BOT_SENDER) && m.sender !== SYSTEM_SENDER;

/** 履歴に残っているbotの発言に印をつけ、人の発言として扱われないようにする。 */
export function markBots(messages: Message[], botSenders: string[]): Message[] {
  const bots = new Set(botSenders);
  return messages.map((m) => (bots.has(m.sender) ? { ...m, sender: `${m.sender}${BOT_SENDER}` } : m));
}

/** 全角半角と大文字小文字をそろえ、空白を除く。 */
export const normalize = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s/g, "");

export class History {
  readonly messages: Message[];
  readonly #searchable: string[];

  /** messages は id の昇順であること */
  constructor(messages: Message[]) {
    this.messages = messages;
    this.#searchable = messages.map((m) => normalize(`${m.text} ${m.note ?? ""}`));
  }

  senders(): string[] {
    return [...new Set(this.messages.filter(isPerson).map((m) => m.sender))];
  }

  find(id: number): Message | undefined {
    const i = this.#indexAtOrAfter(id);
    return this.messages[i]?.id === id ? this.messages[i] : undefined;
  }

  /** 条件に合う、人の発言。古い順。 */
  filter(f: Filter): Message[] {
    const terms = (f.keywords ?? []).map(normalize).filter(Boolean);
    // 検索できる文字のない語だけを渡されたときに、全件を返さない
    if (f.keywords?.length && terms.length === 0) return [];
    const senders = f.senders?.length ? new Set(f.senders) : null;
    const from = parseBound(f.from, "from") ?? -Infinity;
    const toStart = parseBound(f.to, "to");
    // to はその日（時刻つきならその分）を含む
    const to = toStart === null ? Infinity : toStart + (f.to!.trim().length > 10 ? MINUTE_MS : DAY_MS);

    return this.messages.filter((m, i) => {
      if (m.id < from || m.id >= to || !isPerson(m)) return false;
      if (senders && !senders.has(m.sender)) return false;
      if (f.kind === "image" && m.text !== "[Photo]") return false;
      if (f.kind === "sticker" && m.text !== "[Sticker]") return false;
      if (f.kind === "text" && isPlaceholder(m.text)) return false;
      if (terms.length === 0) return true;
      const text = this.#searchable[i]!;
      return f.match === "any" ? terms.some((t) => text.includes(t)) : terms.every((t) => text.includes(t));
    });
  }

  count(f: Filter, groupBy: GroupBy): [key: string, count: number][] {
    const counts = new Map<string, number>();
    for (const m of this.filter(f)) {
      const key = groupKey(m, groupBy);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const entries = [...counts];
    return groupBy === "sender" || groupBy === "weekday"
      ? entries.sort((a, b) => b[1] - a[1])
      : entries.sort((a, b) => a[0].localeCompare(b[0]));
  }

  /** ある発言と、その前後の流れ。 */
  around(id: number, before: number, after: number): Message[] {
    const i = this.#indexAtOrAfter(id);
    if (this.messages[i]?.id !== id) return [];
    return this.messages.slice(Math.max(0, i - before), i + after + 1);
  }

  before(id: number, count: number): Message[] {
    const i = this.#indexAtOrAfter(id);
    return this.messages.slice(Math.max(0, i - count), i);
  }

  #indexAtOrAfter(id: number): number {
    let low = 0;
    let high = this.messages.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.messages[mid]!.id < id) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}

function parseBound(value: string | undefined, name: string): number | null {
  if (!value) return null;
  const id = idFromJst(value);
  if (id === null) throw new Error(`${name} は YYYY-MM-DD か YYYY-MM-DD HH:MM で指定してください: ${value}`);
  return id;
}

function groupKey(m: Message, groupBy: GroupBy): string {
  const jst = jstFromId(m.id);
  switch (groupBy) {
    case "sender":
      return m.sender;
    case "year":
      return jst.slice(0, 4);
    case "month":
      return jst.slice(0, 7);
    case "hour":
      return `${jst.slice(11, 13)}時`;
    case "weekday":
      return "日月火水木金土"[new Date(m.id).getUTCDay()]!;
  }
}

export function formatMessages(messages: Message[], maxChars: number): string {
  return messages
    .map((m) => {
      const full = m.note ? `${m.text} ${m.note}` : m.text;
      const text = full.length > maxChars ? `${full.slice(0, maxChars)}…（以下略）` : full;
      return `#${m.id} ${jstFromId(m.id)} ${m.sender}: ${text}${m.image ? "（画像あり）" : ""}`;
    })
    .join("\n");
}
