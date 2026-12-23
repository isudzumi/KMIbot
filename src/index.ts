import { type Question, answer } from "./answer.ts";
import { deleteMessage, findByLineId, saveMessage } from "./history.ts";
import { type LineEvent, fetchMemberName, send, verifySignature } from "./line.ts";
import { BOT_SENDER, idFromEpochMs } from "./text.ts";

export interface QuestionJob {
  eventId: string;
  replyToken: string;
  groupId: string;
  question: Question;
}

// 書き出したトーク履歴での表記にそろえる
const PLACEHOLDERS: Record<string, string> = {
  image: "[Photo]",
  video: "[Video]",
  audio: "[Voice message]",
  file: "[File]",
  sticker: "[Sticker]",
};

async function memberName(env: Env, groupId: string, userId: string | undefined): Promise<string> {
  if (!userId) return "不明";
  const known = await env.DB.prepare("SELECT name FROM members WHERE user_id = ?").bind(userId).first<string>("name");
  if (known) return known;
  const name = await fetchMemberName(env.LINE_ACCESS_TOKEN, groupId, userId);
  if (!name) return "不明";
  await env.DB.prepare("INSERT OR IGNORE INTO members (user_id, name) VALUES (?, ?)").bind(userId, name).run();
  return name;
}

/** botに向けた発言なら、呼びかけを除いた本文を返す。 */
export function extractQuestion(message: NonNullable<LineEvent["message"]>, keyword: string): string | null {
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

async function handleEvent(env: Env, event: LineEvent): Promise<void> {
  const groupId = event.source?.groupId;
  if (!groupId) return;
  if (groupId !== env.ALLOWED_GROUP_ID) {
    // ほかのグループに入れられても、履歴を見せない。設定時は、このログで groupId を確かめる
    console.warn(`許可していないグループからのイベントを無視しました: ${groupId}`);
    return;
  }

  if (event.type === "unsend" && event.unsend) {
    await deleteMessage(env.DB, event.unsend.messageId);
    return;
  }
  const message = event.message;
  if (event.type !== "message" || !message) return;
  const text = message.type === "text" ? message.text : PLACEHOLDERS[message.type];
  if (!text) return;

  const sender = await memberName(env, groupId, event.source?.userId);
  const id = await saveMessage(env.DB, {
    firstId: idFromEpochMs(event.timestamp),
    sender,
    text,
    lineMessageId: message.id,
  });

  const questionText = message.type === "text" ? extractQuestion(message, env.MAGIC_KEYWORD) : null;
  if (questionText === null || !event.replyToken) return;
  const quoted = message.quotedMessageId ? await findByLineId(env.DB, message.quotedMessageId) : null;
  await env.QUESTIONS.send({
    eventId: event.webhookEventId,
    replyToken: event.replyToken,
    groupId,
    question: { id, asker: sender, text: questionText, quoted },
  });
}

export async function handleQuestion(env: Env, job: QuestionJob): Promise<void> {
  // 同じ質問が二度届いても、答えるのは一度だけにする
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO answered_events (event_id) VALUES (?)").bind(job.eventId).run();
  if (claim.meta.changes === 0) return;

  let text: string;
  try {
    text = await answer(env, job.question);
  } catch (error) {
    console.error("回答に失敗", error);
    text = "ごめん、今ちょっと調べられなかった。少し待ってからもう一回聞いて";
  }
  const sentId = await send(env.LINE_ACCESS_TOKEN, job, text);
  if (sentId) {
    await saveMessage(env.DB, { firstId: idFromEpochMs(Date.now()), sender: BOT_SENDER, text, lineMessageId: sentId });
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/webhook") {
      return new Response("Not Found", { status: 404 });
    }
    const body = await request.text();
    const signature = request.headers.get("x-line-signature");
    if (!signature || !(await verifySignature(body, signature, env.LINE_CHANNEL_SECRET))) {
      return new Response("Invalid signature", { status: 401 });
    }
    const { events } = JSON.parse(body) as { events: LineEvent[] };
    for (const event of events) await handleEvent(env, event);
    return new Response("OK");
  },

  async queue(batch, env): Promise<void> {
    for (const message of batch.messages) await handleQuestion(env, message.body);
  },
} satisfies ExportedHandler<Env, QuestionJob>;
