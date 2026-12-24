// 書き出したトーク履歴と口調の設定を S3 に置く。
//   npm run import -- --bucket <BucketName> --history data/history.txt --persona data/persona.json
// --bucket を省くと、読み取った件数を表示するだけで、何も送らない。
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { Persona } from "../src/voice.ts";
import { parseExport } from "./export-format.ts";

const { values } = parseArgs({
  options: { bucket: { type: "string" }, history: { type: "string" }, persona: { type: "string" } },
});
if (!values.history && !values.persona) {
  console.error("使い方: npm run import -- --bucket <バケット名> [--history <書き出したtxt>] [--persona <persona.json>]");
  process.exit(1);
}

const uploads: { Key: string; Body: Buffer; ContentType: string }[] = [];
if (values.history) {
  const messages = parseExport(readFileSync(values.history, "utf8"));
  if (messages.length === 0) throw new Error("発言を1件も読み取れませんでした。書き出したファイルか確かめてください");
  const counts = Map.groupBy(messages, (m) => m.sender);
  console.log(`履歴: ${messages.length} 件`);
  for (const [sender, list] of [...counts].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${list.length}\t${sender}`);
  const rows = messages.map((m) => [m.id, m.sender, m.text]);
  uploads.push({ Key: "history/import.json.gz", Body: gzipSync(JSON.stringify(rows)), ContentType: "application/gzip" });
}
if (values.persona) {
  const persona = JSON.parse(readFileSync(values.persona, "utf8")) as Partial<Persona>;
  if (!persona.name || !persona.senders?.length || !persona.since || !persona.style) {
    throw new Error("persona.json には name、senders、since、style が必要です");
  }
  uploads.push({ Key: "history/persona.json", Body: Buffer.from(JSON.stringify(persona)), ContentType: "application/json" });
}

if (values.bucket) {
  const s3 = new S3Client({ region: "ap-northeast-1" });
  for (const upload of uploads) {
    await s3.send(new PutObjectCommand({ Bucket: values.bucket, ...upload }));
    console.log(`s3://${values.bucket}/${upload.Key} に置きました（${upload.Body.length} バイト）`);
  }
} else {
  console.log("--bucket がないので、送らずに終わります");
}
