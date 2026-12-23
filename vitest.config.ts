import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
          LINE_ACCESS_TOKEN: "test-token",
          LINE_CHANNEL_SECRET: "test-secret",
          ANTHROPIC_API_KEY: "test-key",
          ALLOWED_GROUP_ID: "Cgroup",
          MAGIC_KEYWORD: "ねえbot",
        },
      },
    })),
  ],
});
