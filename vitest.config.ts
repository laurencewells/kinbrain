import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        bindings: {
          GOOGLE_GENERATIVE_AI_API_KEY: "test-google-key",
          TELEGRAM_BOT_TOKEN: "test-telegram-token",
          TELEGRAM_WEBHOOK_SECRET: "test-telegram-secret",
          ADMIN_API_TOKEN: "test-verify-token",
          EVAL_MODE: "1",
          LEGACY_ADMIN_ROUTES: "true",
          BYOK_ENCRYPTION_KEY: "test-byok-master-key-32bytes!",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
