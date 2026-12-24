import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { imagePath, parseImagePath, verifySignature } from "../src/line.ts";
import { extractQuestion, toStored } from "../src/receiver.ts";

const message = (rest: object) => ({ id: "1", type: "text", ...rest });

test("署名を確かめる", () => {
  const signature = createHmac("sha256", "secret").update("本文").digest("base64");
  expect(verifySignature("本文", signature, "secret")).toBe(true);
  expect(verifySignature("改ざん", signature, "secret")).toBe(false);
  expect(verifySignature("本文", "", "secret")).toBe(false);
});

test("画像のURLは署名が合うときだけ通る", () => {
  const path = imagePath(123, true, "secret");
  expect(parseImagePath(path, "secret")).toEqual({ id: 123, preview: true });
  expect(parseImagePath(path.replace("123", "124"), "secret")).toBeNull();
  expect(parseImagePath(path.replace("-preview", ""), "secret")).toBeNull();
  expect(parseImagePath(path, "other")).toBeNull();
});

describe("呼びかけ", () => {
  test("自分へのメンションを除く", () => {
    const mention = { mentionees: [{ index: 0, length: 4, isSelf: true }] };
    expect(extractQuestion(message({ text: "@bot 去年の旅行は？", mention }), "")).toBe("去年の旅行は？");
  });
  test("他の人へのメンションには反応しない", () => {
    expect(extractQuestion(message({ text: "@はなこ やあ", mention: { mentionees: [{ index: 0, length: 4 }] } }), "")).toBeNull();
  });
  test("合言葉は設定したときだけ使う", () => {
    expect(extractQuestion(message({ text: "ねえbot 元気？" }), "ねえbot")).toBe("元気？");
    expect(extractQuestion(message({ text: "ねえbot 元気？" }), "")).toBeNull();
  });
});

test("スタンプはキーワードを添えて保存する", () => {
  expect(toStored(message({ type: "sticker", packageId: "1", stickerId: "2", keywords: ["笑う", "OK"] }))).toEqual({
    text: "[Sticker]",
    note: "笑う OK sticker:1/2",
  });
  expect(toStored(message({ type: "location" }))).toBeNull();
});
