// DynamoDB Local で動かす。DYNAMODB_ENDPOINT がなければ飛ばす。
import { gzipSync } from "node:zlib";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { beforeAll, describe, expect, test } from "vitest";
import { idFromJst } from "../src/time.ts";

const endpoint = process.env.DYNAMODB_ENDPOINT;

describe.skipIf(!endpoint)("保存と読み出し", async () => {
  process.env.AWS_ENDPOINT_URL_DYNAMODB = endpoint;
  process.env.AWS_REGION = "ap-northeast-1";
  process.env.AWS_ACCESS_KEY_ID = "local";
  process.env.AWS_SECRET_ACCESS_KEY = "local";
  delete process.env.AWS_SESSION_TOKEN;
  process.env.TABLE_NAME = `test-${Date.now()}`;
  process.env.BUCKET_NAME = "bucket";
  const store = await import("../src/store.ts");
  const s3 = mockClient(S3Client);

  const base = idFromJst("2026-12-31 23:59")!;
  const save = (offset: number, text: string, lineId: string) =>
    store.saveMessage({ id: base + offset, sender: "たろう", text }, lineId);
  const image = { body: new Uint8Array([1]), contentType: "image/jpeg" };

  beforeAll(async () => {
    await new DynamoDBClient({}).send(
      new CreateTableCommand({
        TableName: process.env.TABLE_NAME,
        BillingMode: "PAY_PER_REQUEST",
        KeySchema: [
          { AttributeName: "pk", KeyType: "HASH" },
          { AttributeName: "sk", KeyType: "RANGE" },
        ],
        AttributeDefinitions: [
          { AttributeName: "pk", AttributeType: "S" },
          { AttributeName: "sk", AttributeType: "N" },
        ],
      }),
    );
    const rows = [
      [base - 60_000, "はなこ", "取り込んだ発言"],
      [base, "たろう", "期間が重なる発言"],
    ];
    s3.on(GetObjectCommand).rejects(new NoSuchKey({ message: "", $metadata: {} }));
    s3.on(GetObjectCommand, { Key: "history/import.json.gz" }).resolves({
      Body: { transformToByteArray: async () => gzipSync(JSON.stringify(rows)) } as never,
    });
    s3.on(PutObjectCommand).resolves({});
    s3.on(DeleteObjectsCommand).resolves({});
  });

  test("再送は一度だけ保存し、同じ時刻の別の発言はずらす", async () => {
    expect(await save(1000, "一", "a")).toBe(base + 1000);
    expect(await save(1000, "一", "a")).toBe(base + 1000);
    expect(await save(1000, "[Photo]", "b")).toBe(base + 1001);
    expect(await save(70_000, "年明け", "c")).toBe(base + 70_000);
  });

  test("画像と説明をつけ、月をまたいで履歴とつなぐ", async () => {
    await store.saveImage(base + 1001, image, image);
    await store.saveNote(base + 1001, "海の写真");
    const { messages } = await store.loadHistory(base + 80_000);
    expect(messages.map((m) => m.text)).toEqual(["取り込んだ発言", "一", "[Photo]", "年明け"]);
    expect(messages[2]).toMatchObject({ note: "海の写真", image: true });
    expect((await store.loadHistory(base + 70_000)).messages).toHaveLength(3);
  });

  test("送信取り消しで消え、あとから届いた画像も残さない", async () => {
    await store.deleteMessage("b");
    s3.resetHistory();
    await store.saveImage(base + 1001, image, image);
    await store.saveNote(base + 1001, "消えたはず");
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(1);
    const { messages } = await store.loadHistory(base + 80_000);
    expect(messages.map((m) => m.text)).toEqual(["取り込んだ発言", "一", "年明け"]);
  });

  test("同じ質問には一度しか答えない", async () => {
    expect(await store.claimEvent("e1")).toBe(true);
    expect(await store.claimEvent("e1")).toBe(false);
  });
});
