// 署名つきの通知から返信までを通す。LINE と Claude は偽物、DynamoDB は DynamoDB Local を使う。
import { createHmac } from "node:crypto";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { LambdaFunctionURLEvent } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Job } from "../src/jobs.ts";

const endpoint = process.env.DYNAMODB_ENDPOINT;
const SECRET = "channel-secret";

describe.skipIf(!endpoint)("通知から返信まで", async () => {
  Object.assign(process.env, {
    AWS_ENDPOINT_URL_DYNAMODB: endpoint,
    AWS_REGION: "ap-northeast-1",
    AWS_ACCESS_KEY_ID: "local",
    AWS_SECRET_ACCESS_KEY: "local",
    TABLE_NAME: `bot-${Date.now()}`,
    BUCKET_NAME: "bucket",
    WORKER_NAME: "worker",
    ANSWER_MODEL: "answer-model",
    IMAGE_MODEL: "image-model",
    ANSWER_EFFORT: "low",
    SPONTANEOUS_PROBABILITY: "1",
  });
  delete process.env.AWS_SESSION_TOKEN;
  const receiver = await import("../src/receiver.ts");
  const worker = await import("../src/worker.ts");

  const jobs: Job[] = [];
  const objects = new Map<string, { Body: Uint8Array; ContentType?: string }>();
  const lineCalls: { path: string; body: any }[] = [];
  const claudeCalls: any[] = [];
  let claudeReplies: object[] = [];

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
    const parameters = {
      "line-access-token": "token",
      "line-channel-secret": SECRET,
      "anthropic-api-key": "key",
      "allowed-group-id": "G1",
    };
    mockClient(SSMClient)
      .on(GetParametersCommand)
      .resolves({ Parameters: Object.entries(parameters).map(([k, Value]) => ({ Name: `/kmibot/${k}`, Value })) });
    mockClient(LambdaClient)
      .on(InvokeCommand)
      .callsFake((input) => {
        jobs.push(JSON.parse(new TextDecoder().decode(input.Payload)));
        return {};
      });
    const s3 = mockClient(S3Client);
    s3.on(PutObjectCommand).callsFake((input) => {
      objects.set(input.Key, input);
      return {};
    });
    s3.on(GetObjectCommand).callsFake((input) => {
      const object = objects.get(input.Key);
      if (!object) throw new NoSuchKey({ message: "", $metadata: {} });
      return { Body: { transformToByteArray: async () => object.Body }, ContentType: object.ContentType };
    });
    const persona = { name: "たろう", senders: ["たろう"], since: "2020-01-01", style: "短く話す" };
    objects.set("history/persona.json", { Body: new TextEncoder().encode(JSON.stringify(persona)) });

    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "api.anthropic.com") {
        claudeCalls.push(JSON.parse(String(init!.body)));
        return Response.json({ id: "m", type: "message", role: "assistant", model: "x", usage: {}, ...claudeReplies.shift() });
      }
      if (url.pathname.includes("/content")) {
        return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
      }
      if (url.pathname.includes("/member/")) return Response.json({ displayName: "はなこ" });
      const body = JSON.parse(String(init!.body));
      lineCalls.push({ path: url.pathname, body });
      return Response.json({ sentMessages: [{ id: `sent-${lineCalls.length}` }] });
    });
  });

  const request = (method: string, path: string, body = "", headers = {}) =>
    receiver.handler({
      requestContext: { http: { method, path }, domainName: "bot.example" },
      headers,
      body,
      isBase64Encoded: false,
    } as LambdaFunctionURLEvent);

  function webhook(event: object, groupId = "G1") {
    const source = { type: "group", groupId, userId: "U1" };
    const body = JSON.stringify({
      events: [{ type: "message", timestamp: Date.now() - 5000, replyToken: "r", webhookEventId: "e", source, ...event }],
    });
    return request("POST", "/webhook", body, { "x-line-signature": createHmac("sha256", SECRET).update(body).digest("base64") });
  }
  async function runJobs() {
    for (const job of jobs.splice(0)) await worker.handler(job);
  }
  const say = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

  test("画像を保存し、質問に画像つきで答え、その画像を配信する", async () => {
    claudeReplies = [say("夕焼けの海")];
    expect(await webhook({ message: { id: "1", type: "image", contentProvider: { type: "line" } } })).toEqual({ statusCode: 200 });
    const imageId = (jobs[0] as { id: number }).id;
    await runJobs();

    claudeReplies = [
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "attach_images", input: { ids: [imageId] } }] },
      say("これですわ"),
    ];
    const mention = { mentionees: [{ index: 0, length: 4, isSelf: true }] };
    const question = { webhookEventId: "q", message: { id: "2", type: "text", text: "@bot 海の写真ある？", mention, quotedMessageId: "1" } };
    await webhook(question);
    await webhook(question);
    await runJobs();

    expect(claudeCalls[1].messages[0].content[0].type).toBe("image");
    expect(claudeCalls[1].messages[0].content[1].text).toContain("夕焼けの海（画像あり）");
    expect(lineCalls).toHaveLength(1);
    const [text, image] = lineCalls[0]!.body.messages;
    expect(text).toEqual({ type: "text", text: "これですわ" });
    const url = new URL(image.originalContentUrl);
    expect(url.host).toBe("bot.example");
    expect(await request("GET", url.pathname)).toMatchObject({ statusCode: 200, body: "AQID" });
    expect(await request("GET", `${url.pathname}x`)).toEqual({ statusCode: 404 });
  });

  test("ほかのグループと、署名が違う通知は無視する", async () => {
    const mention = { mentionees: [{ index: 0, length: 4, isSelf: true }] };
    await webhook({ message: { id: "3", type: "text", text: "@bot 秘密は？", mention } }, "G2");
    expect(jobs).toEqual([]);
    expect(await request("POST", "/webhook", "{}", { "x-line-signature": "x" })).toEqual({ statusCode: 401 });
  });

  test("自発的な発言を送り、次の会話の流れに残す", async () => {
    claudeReplies = [say("山になりたいですわ"), say("はい")];
    await worker.handler({ type: "spontaneous" });
    expect(lineCalls.at(-1)).toMatchObject({ path: "/v2/bot/message/push", body: { to: "G1" } });

    const mention = { mentionees: [{ index: 0, length: 4, isSelf: true }] };
    await webhook({ timestamp: Date.now() + 10, webhookEventId: "q2", message: { id: "4", type: "text", text: "@bot 山？", mention } });
    await runJobs();
    expect(claudeCalls.at(-1).messages[0].content[0].text).toContain("（bot）: 山になりたいですわ");
  });
});
