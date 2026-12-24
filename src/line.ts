import { createHmac, timingSafeEqual } from "node:crypto";
import type { Image } from "./store.ts";

export interface LineEvent {
  type: string;
  webhookEventId: string;
  timestamp: number;
  replyToken?: string;
  source?: { type: string; groupId?: string; userId?: string };
  message?: LineMessage;
  unsend?: { messageId: string };
}

export interface LineMessage {
  id: string;
  type: string;
  text?: string;
  quotedMessageId?: string;
  mention?: { mentionees: { index: number; length: number; isSelf?: boolean }[] };
  contentProvider?: { type: string };
  packageId?: string;
  stickerId?: string;
  keywords?: string[];
}

export type OutgoingMessage =
  | { type: "text"; text: string }
  | { type: "image"; originalContentUrl: string; previewImageUrl: string };

const API = "https://api.line.me/v2/bot";
const CONTENT_API = "https://api-data.line.me/v2/bot";

const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest();

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifySignature(body: string, signature: string, secret: string): boolean {
  return sameBytes(hmac(secret, body), Buffer.from(signature, "base64"));
}

/** bot が送る画像の URL。知っている人だけが開けるように署名をつける。 */
export function imagePath(id: number, preview: boolean, secret: string): string {
  const name = `${id}${preview ? "-preview" : ""}`;
  return `/images/${name}/${hmac(secret, `image:${name}`).toString("base64url")}`;
}

export function parseImagePath(path: string, secret: string): { id: number; preview: boolean } | null {
  const m = /^\/images\/(\d+)(-preview)?\/([\w-]+)$/.exec(path);
  if (!m) return null;
  const image = { id: Number(m[1]), preview: m[2] !== undefined };
  return sameBytes(Buffer.from(imagePath(image.id, image.preview, secret)), Buffer.from(path)) ? image : null;
}

export class LineClient {
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  #fetch(url: string, init: RequestInit = {}): Promise<Response> {
    return fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${this.#token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
  }

  /**
   * 返信する。応答トークンは約1分で切れるので、切れていたらプッシュメッセージで送る（無料の通数を使う）。
   * 送ったメッセージの ID を返す。
   */
  async reply(replyToken: string, groupId: string, messages: OutgoingMessage[]): Promise<string[]> {
    const response = await this.#fetch(`${API}/message/reply`, {
      method: "POST",
      body: JSON.stringify({ replyToken, messages }),
    });
    if (response.status === 400) {
      console.warn("応答メッセージを送れないため、プッシュで送ります", await response.text());
      return this.push(groupId, messages);
    }
    return sentIds(response);
  }

  async push(groupId: string, messages: OutgoingMessage[]): Promise<string[]> {
    return sentIds(
      await this.#fetch(`${API}/message/push`, { method: "POST", body: JSON.stringify({ to: groupId, messages }) }),
    );
  }

  async memberName(groupId: string, userId: string): Promise<string | null> {
    const response = await this.#fetch(`${API}/group/${groupId}/member/${userId}`);
    if (!response.ok) {
      console.warn("メンバー名を取得できません", response.status);
      return null;
    }
    return ((await response.json()) as { displayName: string }).displayName;
  }

  async content(messageId: string, preview = false): Promise<Image> {
    const response = await this.#fetch(`${CONTENT_API}/message/${messageId}/content${preview ? "/preview" : ""}`);
    if (!response.ok) throw new Error(`画像を取得できません: ${response.status}`);
    return {
      body: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get("content-type")?.split(";")[0] ?? "image/jpeg",
    };
  }
}

async function sentIds(response: Response): Promise<string[]> {
  if (!response.ok) throw new Error(`LINEへの送信に失敗しました: ${response.status} ${await response.text()}`);
  const { sentMessages = [] } = (await response.json()) as { sentMessages?: { id: string }[] };
  return sentMessages.map((m) => m.id);
}
