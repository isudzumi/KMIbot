import { expect, test } from "vitest";
import { parseExport } from "../scripts/export-format.ts";
import { jstFromId } from "../src/time.ts";

const source = [
  "[LINE] Chat history in テスト",
  "Saved on: 2026/01/03, 10:00",
  "",
  "2026/01/01 Thu",
  "09:05\tさくら\tあけまして",
  '09:05\tたろう\t"一行目',
  '「"中の引用"」',
  '三行目"',
  "09:06\t\tさくら changed the group name",
  "09:07\tたろう unsent a message.",
  "2026/01/02(金)",
  "0:10\tさくら\t[Photo]",
].join("\r\n");

test("日付、複数行、システムの行を読む", () => {
  const messages = parseExport(source);
  expect(messages.map((m) => [jstFromId(m.id), m.sender, m.text])).toEqual([
    ["2026-01-01 09:05", "さくら", "あけまして"],
    ["2026-01-01 09:05", "たろう", '一行目\n「"中の引用"」\n三行目'],
    ["2026-01-01 09:06", "（システム）", "さくら changed the group name"],
    ["2026-01-01 09:07", "（システム）", "たろう unsent a message."],
    ["2026-01-02 00:10", "さくら", "[Photo]"],
  ]);
  expect(new Set(messages.map((m) => m.id)).size).toBe(5);
});
