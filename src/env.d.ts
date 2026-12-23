interface Env {
  DB: D1Database;
  QUESTIONS: Queue<import("./index.ts").QuestionJob>;
  ANTHROPIC_MODEL: string;
  ANTHROPIC_EFFORT: string;
  MAGIC_KEYWORD: string;
  LINE_ACCESS_TOKEN: string;
  LINE_CHANNEL_SECRET: string;
  ANTHROPIC_API_KEY: string;
  /** 未設定のあいだは、どのグループにも反応しない */
  ALLOWED_GROUP_ID?: string;
}
