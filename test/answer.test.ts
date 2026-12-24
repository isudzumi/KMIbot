import type Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "vitest";
import { answerQuestion } from "../src/claude.ts";
import { History } from "../src/history.ts";
import { idFromJst } from "../src/time.ts";

const id = idFromJst("2025-06-01 12:00")!;
const history = new History([{ id, sender: "たろう", text: "[Photo]", note: "海の写真", image: true }]);
const persona = { name: "たろう", senders: ["たろう"], since: "2025-01-01", style: "短く話す" };
const models = { answer: "a", image: "i", effort: "low" } as const;
const question = { id: id + 60_000, asker: "はなこ", text: "海の写真ある？", quoted: undefined, quotedImage: null };

function fakeClient(responses: object[]) {
  const requests: Anthropic.Beta.Messages.MessageCreateParams[] = [];
  const create = async (request: Anthropic.Beta.Messages.MessageCreateParams) => {
    requests.push(structuredClone(request));
    return responses[Math.min(requests.length, responses.length) - 1];
  };
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, requests };
}
const use = (name: string, input: object, toolId = name) => ({ type: "tool_use", id: toolId, name, input });

test("道具の結果を返しながら答え、画像を添える", async () => {
  const thinking = { type: "thinking", thinking: "", signature: "s" };
  const first = [thinking, use("search_messages", { keywords: ["海"] }), use("search_messages", { from: "x" }, "bad")];
  const { client, requests } = fakeClient([
    { stop_reason: "tool_use", content: first },
    { stop_reason: "tool_use", content: [use("attach_images", { ids: [id] })] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "ありましたわ" }] },
  ]);
  expect(await answerQuestion(client, models, history, persona, question)).toEqual({ text: "ありましたわ", imageIds: [id] });
  const sent = requests[1]!.messages;
  expect(sent[1]!.content).toEqual(first);
  expect(sent[2]!.content).toMatchObject([
    { tool_use_id: "search_messages", content: expect.stringContaining("海の写真（画像あり）") },
    { tool_use_id: "bad", is_error: true },
  ]);
});

test("調べ続けても、最後は道具なしで答えさせる", async () => {
  const { client, requests } = fakeClient([{ stop_reason: "tool_use", content: [use("search_messages", {})] }]);
  await expect(answerQuestion(client, models, history, persona, question)).rejects.toThrow();
  expect(requests.at(-1)!.tool_choice).toEqual({ type: "none" });
});

test("発言者ごとの呼び方を伝える", async () => {
  const { client, requests } = fakeClient([{ stop_reason: "end_turn", content: [{ type: "text", text: "はい" }] }]);
  await answerQuestion(client, models, history, { ...persona, addresses: { はなこ: "はなちゃん" } }, question);
  await answerQuestion(client, models, history, persona, question);
  const systems = requests.map((r) => JSON.stringify(r.system));
  expect(systems[0]).toContain("- はなこ: はなちゃん");
  expect(systems[1]).not.toContain("メンバーの呼び方");
});

test("拒否された応答は使わない", async () => {
  const { client } = fakeClient([{ stop_reason: "refusal", content: [{ type: "text", text: "途中" }] }]);
  await expect(answerQuestion(client, models, history, persona, question)).rejects.toThrow("refusal");
});
