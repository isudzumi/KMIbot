// 受信用の Lambda から処理用の Lambda に渡す依頼
export type Job =
  | { type: "image"; id: number; lineMessageId: string }
  | {
      type: "question";
      eventId: string;
      replyToken: string;
      /** 画像を配信する URL の先頭 */
      baseUrl: string;
      groupId: string;
      /** 質問の発言の id */
      id: number;
      asker: string;
      text: string;
      quotedId: number | null;
    }
  | { type: "spontaneous" };
