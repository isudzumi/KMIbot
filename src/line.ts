export interface LineEvent {
  type: string;
  webhookEventId: string;
  timestamp: number;
  replyToken?: string;
  source?: { type: string; groupId?: string; userId?: string };
  message?: {
    id: string;
    type: string;
    text?: string;
    quotedMessageId?: string;
    mention?: { mentionees: { index: number; length: number; isSelf?: boolean }[] };
  };
  unsend?: { messageId: string };
}

const API = "https://api.line.me/v2/bot";
const MAX_TEXT = 5000;

export async function verifySignature(body: string, signature: string, secret: string): Promise<boolean> {
  const encoder = new TextEncoder();
  let expected: Uint8Array<ArrayBuffer>;
  try {
    expected = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, expected, encoder.encode(body));
}

function post(token: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${API}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * 応答メッセージを送り、送ったメッセージのIDを返す。
 * 応答トークンは約1分で切れるので、切れていたらプッシュメッセージで送る（無料枠の通数を使う）。
 */
export async function send(token: string, to: { replyToken: string; groupId: string }, text: string): Promise<string | null> {
  const messages = [{ type: "text", text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text }];
  let response = await post(token, "/message/reply", { replyToken: to.replyToken, messages });
  if (response.status === 400) {
    console.warn("応答メッセージを送れないためプッシュで送ります", await response.text());
    response = await post(token, "/message/push", { to: to.groupId, messages });
  }
  if (!response.ok) throw new Error(`LINEへの送信に失敗: ${response.status} ${await response.text()}`);
  const { sentMessages } = await response.json<{ sentMessages?: { id: string }[] }>();
  return sentMessages?.[0]?.id ?? null;
}

export async function fetchMemberName(token: string, groupId: string, userId: string): Promise<string | null> {
  const response = await fetch(`${API}/group/${groupId}/member/${userId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    console.warn("メンバー名を取得できません", response.status);
    return null;
  }
  return (await response.json<{ displayName: string }>()).displayName;
}
