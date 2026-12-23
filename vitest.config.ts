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
    // Most tests take well under a second, but a full sharded run on a busy machine
    // can pass the default 5s. This only has to catch a test that is stuck.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
