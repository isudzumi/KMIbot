import { describe, expect, test } from "vitest";
import { runTool } from "../src/claude.ts";
import { BOT_SENDER, History, type Message, SYSTEM_SENDER, markBots } from "../src/history.ts";
import { idFromJst } from "../src/time.ts";
import { type Persona, collectExchanges, sampleLines, sampleOpeners, seededRandom, similarExchanges } from "../src/voice.ts";

const at = (when: string, sender: string, text: string, rest: Partial<Message> = {}): Message => ({
  id: idFromJst(when)!,
  sender,
  text,
  ...rest,
});

const history = new History([
  at("2025-01-01 10:00", "たろう", "ラーメン食べたい"),
  at("2025-01-01 10:01", "はなこ", "ﾗｰﾒﾝ いいね"),
  at("2025-06-01 23:59", "はなこ", "[Photo]", { note: "味噌ラーメンの写真", image: true }),
  at("2025-06-02 00:00", "たろう", "カレー"),
  at("2025-06-02 00:01", BOT_SENDER, "ラーメンの話が3件"),
  at("2025-06-02 00:02", SYSTEM_SENDER, "ラーメン部に変更しました"),
]);
const texts = (messages: Message[]) => messages.map((m) => m.text);

describe("検索", () => {
  test("表記の違いと画像の説明を拾い、botとシステムは除く", () => {
    expect(history.filter({ keywords: ["ラーメン"] })).toHaveLength(3);
  });
  test("to の日を含む", () => {
    expect(texts(history.filter({ from: "2025-06-01", to: "2025-06-01" }))).toEqual(["[Photo]"]);
    expect(texts(history.filter({ from: "2025-06-02 00:00", to: "2025-06-02 00:00" }))).toEqual(["カレー"]);
  });
  test("any と all", () => {
    expect(history.filter({ keywords: ["カレー", "いいね"], match: "any" })).toHaveLength(2);
    expect(history.filter({ keywords: ["カレー", "いいね"] })).toHaveLength(0);
  });
  test("空白だけの語では何も返さない", () => {
    expect(history.filter({ keywords: [" "] })).toEqual([]);
  });
  test("種類で絞る", () => {
    expect(texts(history.filter({ kind: "image" }))).toEqual(["[Photo]"]);
    expect(history.filter({ kind: "text" })).toHaveLength(3);
  });
  test("履歴に残るbotの発言は、前後の会話にだけ出す", () => {
    const marked = new History(markBots(history.messages, ["はなこ"]));
    expect(marked.senders()).toEqual(["たろう"]);
    expect(marked.count({ keywords: ["ラーメン"] }, "sender")).toEqual([["たろう", 1]]);
    expect(marked.filter({ senders: ["はなこ"] })).toEqual([]);
    const id = idFromJst("2025-01-01 10:01")!;
    expect(runTool(marked, new Set(), "get_context", { id, before: 0, after: 0 })).toContain("はなこ（bot）: ");
  });
  test("数える", () => {
    expect(history.count({ keywords: ["ラーメン"] }, "sender")).toEqual([
      ["はなこ", 2],
      ["たろう", 1],
    ]);
    expect(history.count({}, "month")).toEqual([
      ["2025-01", 2],
      ["2025-06", 2],
    ]);
  });
});

describe("道具", () => {
  test("保存した画像だけを添えられる", () => {
    const attached = new Set<number>();
    const [saved, unsaved] = [idFromJst("2025-06-01 23:59")!, idFromJst("2025-01-01 10:00")!];
    runTool(history, attached, "attach_images", { ids: [saved, unsaved, 1] });
    expect([...attached]).toEqual([saved]);
  });
  test("日付の形式が違えばエラーになる", () => {
    expect(() => runTool(history, new Set(), "search_messages", { from: "去年" })).toThrow("YYYY-MM-DD");
  });
  test("前後を読む", () => {
    const id = idFromJst("2025-01-01 10:01")!;
    expect(runTool(history, new Set(), "get_context", { id, before: 1, after: 0 }).split("\n")).toHaveLength(2);
  });
});

describe("口調の手本", () => {
  const persona: Persona = { name: "たろう", senders: ["たろう"], since: "2025-01-01", style: "" };
  const chat = new History([
    at("2024-12-31 10:00", "たろう", "昔の口調の発言"),
    at("2025-01-01 10:00", "たろう", "急に山に登りたい"),
    at("2025-01-01 10:01", "はなこ", "野球見た？"),
    at("2025-01-01 10:02", "たろう", "見ましたわ"),
    at("2025-01-01 10:03", "たろう", "最高でしたわ"),
    at("2025-01-01 12:00", "はなこ", "夕飯どうする"),
    at("2025-01-01 12:01", "たろう", "寿司ですわ"),
    at("2025-01-02 12:00", "たろう", "未来の発言"),
  ]);
  const before = idFromJst("2025-01-02")!;

  test("期間の外と、質問より後の発言は使わない", () => {
    const lines = sampleLines(chat, persona, before, 10, seededRandom(1));
    expect(lines.toSorted()).toEqual(["寿司ですわ", "急に山に登りたい", "最高でしたわ", "見ましたわ"].toSorted());
    expect(sampleLines(chat, persona, before, 10, seededRandom(1))).toEqual(lines);
  });
  test("続けて送った返しをまとめ、近い話題を選ぶ", () => {
    const exchanges = collectExchanges(chat, persona, before);
    expect(exchanges).toEqual([
      { prompt: "野球見た？", reply: "見ましたわ\n最高でしたわ" },
      { prompt: "夕飯どうする", reply: "寿司ですわ" },
    ]);
    expect(similarExchanges(exchanges, "昨日の野球の試合", 1)[0]?.prompt).toBe("野球見た？");
  });
  test("しばらく静かなあとの第一声", () => {
    expect(sampleOpeners(chat, persona, before, 10, seededRandom(1))).toEqual(["急に山に登りたい"]);
  });
});
