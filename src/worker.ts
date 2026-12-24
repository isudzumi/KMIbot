// 画像の保存と説明づけ、質問への回答、ときどきの自発的な発言
import { type Models, answerQuestion, createClient, describeImage, saySomething } from "./claude.ts";
import { type Secrets, loadSecrets } from "./config.ts";
import { BOT_SENDER } from "./history.ts";
import type { Job } from "./jobs.ts";
import { LineClient, type OutgoingMessage, imagePath } from "./line.ts";
import { type Image, claimEvent, loadHistory, loadImage, loadPersona, saveImage, saveMessage, saveNote } from "./store.ts";
import { idFromEpochMs } from "./time.ts";

const MAX_TEXT = 5000;
// Lambda の応答は6MBまでで、base64にすると約1.33倍になる
const MAX_SERVABLE_BYTES = 4_300_000;
// Claude に渡す画像。これより大きければ縮小版を使う
const MAX_VISION_BYTES = 3_500_000;

const models = (): Models => ({
  answer: process.env.ANSWER_MODEL!,
  image: process.env.IMAGE_MODEL!,
  effort: process.env.ANSWER_EFFORT as Models["effort"],
});

const textMessage = (text: string): OutgoingMessage => ({
  type: "text",
  text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text,
});

async function saveBotMessage(text: string, lineMessageId: string | undefined): Promise<void> {
  if (lineMessageId) await saveMessage({ id: idFromEpochMs(Date.now()), sender: BOT_SENDER, text }, lineMessageId);
}

async function handleImage(job: Extract<Job, { type: "image" }>, secrets: Secrets): Promise<void> {
  const line = new LineClient(secrets.lineAccessToken);
  const [original, preview] = await Promise.all([line.content(job.lineMessageId), line.content(job.lineMessageId, true)]);
  // 送り返せない大きさなら、縮小版を本体として残す
  const kept = original.body.length > MAX_SERVABLE_BYTES ? preview : original;
  await saveImage(job.id, kept, preview);
  const image = original.body.length > MAX_VISION_BYTES ? preview : original;
  const note = await describeImage(createClient(secrets.anthropicApiKey), models().image, image);
  if (note) await saveNote(job.id, note);
}

async function handleQuestion(job: Extract<Job, { type: "question" }>, secrets: Secrets): Promise<void> {
  // 同じ質問が二度届いても、答えるのは一度だけにする
  if (!(await claimEvent(job.eventId))) return;
  const line = new LineClient(secrets.lineAccessToken);

  let text: string;
  let images: OutgoingMessage[] = [];
  try {
    const persona = await loadPersona();
    const history = await loadHistory(job.id, persona.botSenders);
    const quoted = job.quotedId === null ? undefined : history.find(job.quotedId);
    const quotedImage: Image | null = quoted?.image ? await loadImage(quoted.id, true) : null;
    const answer = await answerQuestion(createClient(secrets.anthropicApiKey), models(), history, persona, {
      id: job.id,
      asker: job.asker,
      text: job.text,
      quoted,
      quotedImage,
    });
    text = answer.text;
    const url = (id: number, preview: boolean) =>
      `${job.baseUrl}${imagePath(id, preview, secrets.lineChannelSecret)}`;
    images = answer.imageIds.map((id) => ({
      type: "image",
      originalContentUrl: url(id, false),
      previewImageUrl: url(id, true),
    }));
  } catch (error) {
    console.error("回答に失敗しました", error);
    text = "ごめん、今ちょっと調べられなかった。少し待ってからもう一回聞いて";
  }
  const [sentId] = await line.reply(job.replyToken, job.groupId, [textMessage(text), ...images]);
  await saveBotMessage(text, sentId);
}

async function handleSpontaneous(secrets: Secrets): Promise<void> {
  // 毎日呼ばれて、くじに当たった日だけ話す
  if (!secrets.allowedGroupId || Math.random() >= Number(process.env.SPONTANEOUS_PROBABILITY ?? 0)) return;
  const now = idFromEpochMs(Date.now());
  const persona = await loadPersona();
  const history = await loadHistory(now, persona.botSenders);
  const text = await saySomething(createClient(secrets.anthropicApiKey), models(), history, persona, now);
  const [sentId] = await new LineClient(secrets.lineAccessToken).push(secrets.allowedGroupId, [textMessage(text)]);
  await saveBotMessage(text, sentId);
}

export async function handler(job: Job): Promise<void> {
  const secrets = await loadSecrets();
  switch (job.type) {
    case "image":
      return handleImage(job, secrets);
    case "question":
      return handleQuestion(job, secrets);
    case "spontaneous":
      return handleSpontaneous(secrets);
  }
}
