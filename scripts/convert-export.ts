// LINEアプリが書き出したトーク履歴を、D1に取り込むSQLに変換する。
//   npm run convert -- data/history.txt data/import.sql [--until "2026-12-24 03:00"]
import { createWriteStream, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { idFromJst } from "../src/text.ts";
import { parseExport, toSql } from "./export-format.ts";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { until: { type: "string" } } });
const [input, output] = positionals;
const until = values.until === undefined ? Infinity : idFromJst(values.until);
if (!input || !output || until === null) {
  console.error('使い方: npm run convert -- <書き出したtxt> <出力するsql> [--until "YYYY-MM-DD HH:MM"]');
  process.exit(1);
}

const messages = parseExport(readFileSync(input, "utf8")).filter((m) => m.id < until);
const out = createWriteStream(output);
for (const statement of toSql(messages)) out.write(statement);
out.end();

const counts = new Map<string, number>();
for (const m of messages) counts.set(m.sender, (counts.get(m.sender) ?? 0) + 1);
console.log(`${messages.length} 件を ${output} に書きました`);
for (const [sender, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${sender}`);
