// LINE からの通知を受けて保存し、時間のかかる処理は worker に任せる。bot が送った画像の配信も行う。
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import { type Secrets, loadSecrets } from "./config.ts";
import type { Job } from "./jobs.ts";
import { LineClient, type LineEvent, type LineMessage, parseImagePath, verifySignature } from "./line.ts";
import { deleteMessage, findIdByLineId, getMemberName, loadImage, saveMemberName, saveMessage } from "./store.ts";
import { idFromEpochMs } from "./time.ts";

const lambda = new LambdaClient({});

async function enqueue(job: Job): Promise<void> {
  await lambda.send(
    new InvokeCommand({
      FunctionName: process.env.WORKER_NAME!,
      InvocationType: "Event",
      Payload: new TextEncoder().encode(JSON.stringify(job)),
    }),
  );
}

// 書き出したトーク履歴での表記にそろえる
const PLACEHOLDERS: Record<string, string> = {
  image: "[Photo]",
  video: "[Video]",
  audio: "[Voice message]",
  file: "[File]",
  sticker: "[Sticker]",
};

export function toStored(message: LineMessage): { text: string; note?: string } | null {
  if (message.type === "text") return message.text ? { text: message.text } : null;
  const text = PLACEHOLDERS[message.type];
  if (!text) return null;
  if (message.type !== "sticker") return { text };
  const note = [message.text, ...(message.keywords ?? []), `sticker:${message.packageId}/${message.stickerId}`];
  return { text, note: note.filter(Boolean).join(" ") };
}

/** bot に向けた発言なら、呼びかけを除いた本文を返す。 */
export function extractQuestion(message: LineMessage, keyword: string): string | null {
  const text = message.text ?? "";
  const mentions = (message.mention?.mentionees ?? []).filter((m) => m.isSelf);
  if (mentions.length > 0) {
    return mentions
      .sort((a, b) => b.index - a.index)
      .reduce((rest, m) => rest.slice(0, m.index) + rest.slice(m.index + m.length), text)
      .trim();
  }
  return keyword && text.startsWith(keyword) ? text.slice(keyword.length).trim() : null;
}

async function senderName(line: LineClient, groupId: string, userId: string | undefined): Promise<string> {
  if (!userId) return "不明";
  const known = await getMemberName(userId);
  if (known) return known;
  const name = await line.memberName(groupId, userId);
  if (!name) return "不明";
  await saveMemberName(userId, name);
  return name;
}

async function handleEvent(event: LineEvent, secrets: Secrets, baseUrl: string): Promise<void> {
  const groupId = event.source?.groupId;
  if (!groupId) return;
  if (groupId !== secrets.allowedGroupId) {
    // 別のグループに入れられても履歴を見せない。設定するときは、このログで groupId を確かめる
    console.warn(`許可していないグループからの通知を無視しました: ${groupId}`);
    return;
  }
  if (event.type === "unsend" && event.unsend) return deleteMessage(event.unsend.messageId);
  if (event.type !== "message" || !event.message) return;

  const message = event.message;
  const stored = toStored(message);
  if (!stored) return;
  const sender = await senderName(new LineClient(secrets.lineAccessToken), groupId, event.source?.userId);
  const id = await saveMessage({ id: idFromEpochMs(event.timestamp), sender, ...stored }, message.id);

  if (message.type === "image" && message.contentProvider?.type !== "external") {
    await enqueue({ type: "image", id, lineMessageId: message.id });
  }
  const text = message.type === "text" ? extractQuestion(message, process.env.MAGIC_KEYWORD ?? "") : null;
  if (text !== null && event.replyToken) {
    await enqueue({
      type: "question",
      eventId: event.webhookEventId,
      replyToken: event.replyToken,
      baseUrl,
      groupId,
      id,
      asker: sender,
      text,
      quotedId: message.quotedMessageId ? await findIdByLineId(message.quotedMessageId) : null,
    });
  }
}

export async function handler(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  const { method, path } = event.requestContext.http;
  const secrets = await loadSecrets();

  if (method === "GET") {
    const requested = parseImagePath(path, secrets.lineChannelSecret);
    const image = requested && (await loadImage(requested.id, requested.preview));
    if (!image) return { statusCode: 404 };
    return {
      statusCode: 200,
      headers: { "content-type": image.contentType, "cache-control": "private, max-age=86400" },
      body: Buffer.from(image.body).toString("base64"),
      isBase64Encoded: true,
    };
  }

  if (method !== "POST" || path !== "/webhook") return { statusCode: 404 };
  const body = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString("utf8") : (event.body ?? "");
  const signature = event.headers["x-line-signature"];
  if (!signature || !verifySignature(body, signature, secrets.lineChannelSecret)) return { statusCode: 401 };

  const { events } = JSON.parse(body) as { events: LineEvent[] };
  for (const e of events) await handleEvent(e, secrets, `https://${event.requestContext.domainName}`);
  return { statusCode: 200 };
}
