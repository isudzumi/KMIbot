// DynamoDB（botを入れたあとの発言）と S3（取り込んだ過去の履歴、口調、画像）の読み書き。
//
// DynamoDB のキー:
//   MONTH#2026-12 / id        発言
//   LINE#<メッセージID> / 0    LINEのIDから発言を引く。二重保存も防ぐ
//   MEMBER#<userId> / 0       メンバーの名前
//   EVENT#<webhookEventId> / 0 答え終えた質問
import { gunzipSync } from "node:zlib";
import { ConditionalCheckFailedException, DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { History, type Message, markBots } from "./history.ts";
import { monthOf, monthsBetween } from "./time.ts";
import type { Persona } from "./voice.ts";

const FIRST_LIVE_MONTH = "2026-12";
const HISTORY_KEY = "history/import.json.gz";
const PERSONA_KEY = "history/persona.json";

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const s3 = new S3Client({});
const table = () => process.env.TABLE_NAME!;
const bucket = () => process.env.BUCKET_NAME!;

const imageKey = (id: number, preview = false) => `images/${id}${preview ? "-preview" : ""}`;
const messageKey = (id: number) => ({ pk: `MONTH#${monthOf(id)}`, sk: id });

/** 発言を保存して id を返す。同じ LINE のメッセージが再び届いたら、前と同じ id を返す。 */
export async function saveMessage(message: Message, lineMessageId: string): Promise<number> {
  for (let id = message.id; id < message.id + 50; id++) {
    try {
      await dynamo.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: table(),
                Item: { pk: `LINE#${lineMessageId}`, sk: 0, id },
                ConditionExpression: "attribute_not_exists(pk)",
              },
            },
            {
              Put: {
                TableName: table(),
                Item: { ...messageKey(id), sender: message.sender, text: message.text, note: message.note },
                ConditionExpression: "attribute_not_exists(pk)",
              },
            },
          ],
        }),
      );
      return id;
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error;
      const existing = await findIdByLineId(lineMessageId);
      if (existing !== null) return existing;
      if (error.CancellationReasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
      // 同じミリ秒に別の発言がある。次の id を試す
    }
  }
  throw new Error("空いている id がありません");
}

export async function findIdByLineId(lineMessageId: string): Promise<number | null> {
  const { Item } = await dynamo.send(
    new GetCommand({ TableName: table(), Key: { pk: `LINE#${lineMessageId}`, sk: 0 }, ConsistentRead: true }),
  );
  return Item ? (Item.id as number) : null;
}

/** 送信取り消しされた発言を、画像ごと消す。 */
export async function deleteMessage(lineMessageId: string): Promise<void> {
  const id = await findIdByLineId(lineMessageId);
  if (id === null) return;
  await dynamo.send(
    new TransactWriteCommand({
      TransactItems: [
        { Delete: { TableName: table(), Key: messageKey(id) } },
        { Delete: { TableName: table(), Key: { pk: `LINE#${lineMessageId}`, sk: 0 } } },
      ],
    }),
  );
  await deleteImage(id);
}

async function deleteImage(id: number): Promise<void> {
  await s3.send(
    new DeleteObjectsCommand({
      Bucket: bucket(),
      Delete: { Objects: [{ Key: imageKey(id) }, { Key: imageKey(id, true) }] },
    }),
  );
}

export interface Image {
  body: Uint8Array;
  contentType: string;
}

export async function saveImage(id: number, original: Image, preview: Image): Promise<void> {
  const put = (Key: string, image: Image) =>
    s3.send(new PutObjectCommand({ Bucket: bucket(), Key, Body: image.body, ContentType: image.contentType }));
  await Promise.all([put(imageKey(id), original), put(imageKey(id, true), preview)]);
  if (!(await updateMessage(id, "SET image = :v", true))) await deleteImage(id);
}

export async function saveNote(id: number, note: string): Promise<void> {
  await updateMessage(id, "SET note = :v", note);
}

/** 処理中に送信取り消しされていたら、何もせず false を返す。 */
async function updateMessage(id: number, expression: string, value: unknown): Promise<boolean> {
  try {
    await dynamo.send(
      new UpdateCommand({
        TableName: table(),
        Key: messageKey(id),
        UpdateExpression: expression,
        ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeValues: { ":v": value },
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
}

export async function loadImage(id: number, preview = false): Promise<Image | null> {
  const object = await getObject(imageKey(id, preview));
  return object && { body: object.body, contentType: object.contentType ?? "image/jpeg" };
}

async function getObject(key: string): Promise<{ body: Uint8Array; contentType: string | undefined } | null> {
  try {
    const { Body, ContentType } = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
    return { body: await Body!.transformToByteArray(), contentType: ContentType };
  } catch (error) {
    if (error instanceof NoSuchKey) return null;
    throw error;
  }
}

export async function getMemberName(userId: string): Promise<string | null> {
  const { Item } = await dynamo.send(new GetCommand({ TableName: table(), Key: { pk: `MEMBER#${userId}`, sk: 0 } }));
  return Item ? (Item.name as string) : null;
}

export async function saveMemberName(userId: string, name: string): Promise<void> {
  await dynamo.send(new PutCommand({ TableName: table(), Item: { pk: `MEMBER#${userId}`, sk: 0, name } }));
}

/** 質問に答える権利を取る。すでに誰かが取っていれば false。 */
export async function claimEvent(eventId: string): Promise<boolean> {
  try {
    await dynamo.send(
      new PutCommand({
        TableName: table(),
        Item: { pk: `EVENT#${eventId}`, sk: 0, expiresAt: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60 },
        ConditionExpression: "attribute_not_exists(pk)",
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
}

export async function loadPersona(): Promise<Persona> {
  const object = await getObject(PERSONA_KEY);
  if (!object) throw new Error(`S3 に ${PERSONA_KEY} がありません`);
  return JSON.parse(new TextDecoder().decode(object.body)) as Persona;
}

// 取り込んだ過去の履歴は変わらないので、Lambda が動いているあいだ使い回す
let imported: Promise<Message[]> | undefined;

async function loadImported(): Promise<Message[]> {
  const object = await getObject(HISTORY_KEY);
  if (!object) return [];
  const rows = JSON.parse(gunzipSync(object.body).toString("utf8")) as [number, string, string][];
  return rows.map(([id, sender, text]) => ({ id, sender, text }));
}

async function queryMonth(month: string): Promise<Message[]> {
  const messages: Message[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const page = await dynamo.send(
      new QueryCommand({
        TableName: table(),
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: { ":pk": `MONTH#${month}` },
        ConsistentRead: true,
        ExclusiveStartKey,
      }),
    );
    for (const { sk, sender, text, note, image } of page.Items ?? []) messages.push({ id: sk, sender, text, note, image });
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return messages;
}

/** beforeId より前の全発言 */
export async function loadHistory(beforeId: number, botSenders: string[] = []): Promise<History> {
  imported ??= loadImported().catch((error) => {
    imported = undefined;
    throw error;
  });
  const [old, ...months] = await Promise.all([imported, ...monthsBetween(FIRST_LIVE_MONTH, monthOf(beforeId)).map(queryMonth)]);
  const live = months.flat();
  // 書き出した履歴と、bot が直接受け取った発言の期間が重なっていたら、後者を使う
  const liveFrom = live[0] ? Math.floor(live[0].id / 60_000) * 60_000 : Infinity;
  const messages = [...old.filter((m) => m.id < liveFrom), ...live].filter((m) => m.id < beforeId);
  return new History(markBots(messages, botSenders));
}
