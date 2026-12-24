// 本人の発言から、口調の手本を選ぶ。
import { type History, type Message, isPlaceholder, normalize } from "./history.ts";
import { idFromJst } from "./time.ts";

export interface Persona {
  /** bot がまねる人の呼び名 */
  name: string;
  /** その人の、履歴での発言者名 */
  senders: string[];
  /** 履歴に出てくるbotの発言者名。検索、集計、手本から除く */
  botSenders?: string[];
  /** 今の口調になった日（YYYY-MM-DD）。これより前の発言は手本にしない */
  since: string;
  /** 口調のまとめ */
  style: string;
  /** 発言者名ごとの呼び方 */
  addresses?: Record<string, string>;
}

/** 誰かの発言と、それへの本人の返し */
export interface Exchange {
  prompt: string;
  reply: string;
}

const REPLY_WITHIN_MS = 10 * 60 * 1000;
const SAME_TURN_MS = 2 * 60 * 1000;
const SILENCE_MS = 3 * 60 * 60 * 1000;

const isSample = (m: Message): boolean => !isPlaceholder(m.text) && !/https?:/.test(m.text) && m.text.length <= 200;

/** 決まった並びの乱数（mulberry32）。同じ seed なら同じ手本になる。 */
export function seededRandom(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick<T>(items: T[], count: number, random: () => number): T[] {
  const rest = [...items];
  const picked: T[] = [];
  while (picked.length < count && rest.length > 0) {
    picked.push(rest.splice(Math.floor(random() * rest.length), 1)[0]!);
  }
  return picked;
}

function ownMessages(history: History, persona: Persona, beforeId: number): { index: number; message: Message }[] {
  const since = idFromJst(persona.since) ?? 0;
  const senders = new Set(persona.senders);
  return history.messages.flatMap((message, index) =>
    message.id >= since && message.id < beforeId && senders.has(message.sender) ? [{ index, message }] : [],
  );
}

/** ふだんの発言の手本 */
export function sampleLines(history: History, persona: Persona, beforeId: number, count: number, random: () => number): string[] {
  const lines = ownMessages(history, persona, beforeId)
    .map(({ message }) => message)
    .filter((m) => isSample(m) && m.text.length >= 4)
    .map((m) => m.text);
  return pick(lines, count, random);
}

/** しばらく誰も話していないところで、本人が急に言い出したこと */
export function sampleOpeners(history: History, persona: Persona, beforeId: number, count: number, random: () => number): string[] {
  const openers = ownMessages(history, persona, beforeId)
    .filter(({ index, message }) => {
      const previous = history.messages[index - 1];
      return isSample(message) && previous !== undefined && message.id - previous.id >= SILENCE_MS;
    })
    .map(({ message }) => message.text);
  return pick(openers, count, random);
}

/** 本人が誰かに返したやり取りを集める。続けて送った発言は1つの返しにまとめる。 */
export function collectExchanges(history: History, persona: Persona, beforeId: number): Exchange[] {
  const senders = new Set(persona.senders);
  const exchanges: Exchange[] = [];
  for (const { index, message } of ownMessages(history, persona, beforeId)) {
    const previous = history.messages[index - 1];
    if (!previous || senders.has(previous.sender) || message.id - previous.id > REPLY_WITHIN_MS) continue;

    const prompt: string[] = [];
    for (let i = index - 1; i >= 0 && prompt.length < 3; i--) {
      const m = history.messages[i]!;
      if (senders.has(m.sender) || message.id - m.id > REPLY_WITHIN_MS) break;
      prompt.unshift(m.note ? `${m.text} ${m.note}` : m.text);
    }
    const reply: string[] = [];
    let last = message.id;
    for (let i = index; i < history.messages.length && reply.length < 4; i++) {
      const m = history.messages[i]!;
      if (!senders.has(m.sender) || m.id >= beforeId || m.id - last > SAME_TURN_MS) break;
      if (isSample(m)) reply.push(m.text);
      last = m.id;
    }
    if (reply.length > 0) exchanges.push({ prompt: prompt.join("\n").slice(0, 300), reply: reply.join("\n") });
  }
  return exchanges;
}

/** 話題が出やすい並びだけを使う。ひらがなだけの並びは、助詞や語尾がほとんどなので除く。 */
function bigrams(text: string): Set<string> {
  const chars = Array.from(normalize(text));
  const pairs = chars.slice(1).map((c, i) => chars[i]! + c);
  return new Set(pairs.filter((p) => /^[\p{L}\p{N}ー]{2}$/u.test(p) && !/^[ぁ-んー]{2}$/.test(p)));
}

/** 今の話に近い場面での返しを選ぶ。2文字の並びの重なりを、珍しい並びほど重く見て比べる。 */
export function similarExchanges(exchanges: Exchange[], query: string, count: number): Exchange[] {
  const documents = exchanges.map((e) => bigrams(`${e.prompt}\n${e.reply}`));
  const frequency = new Map<string, number>();
  for (const d of documents) for (const g of d) frequency.set(g, (frequency.get(g) ?? 0) + 1);
  const weight = (g: string) => Math.log((exchanges.length + 1) / ((frequency.get(g) ?? 0) + 1)) ** 2;

  const wanted = [...bigrams(query)].filter((g) => frequency.has(g));
  return documents
    .map((d, i) => {
      const overlap = wanted.reduce((sum, g) => sum + (d.has(g) ? weight(g) : 0), 0);
      return { exchange: exchanges[i]!, score: overlap / Math.sqrt(d.size + 10) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(({ exchange }) => exchange);
}
