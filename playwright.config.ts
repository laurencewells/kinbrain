import { defineConfig } from "@playwright/test";

/**
 * Drives the real Flutter web build (public/app/, from `npm run build:web`) in
 * Chromium against the mock API in e2e/mock/server.ts. The mock holds one
 * household in memory, so tests run one at a time (workers: 1).
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "list" : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:8790",
    headless: true,
    locale: "en-US", // app strings are the en_US defaults
    viewport: { width: 1280, height: 840 },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npx tsx e2e/mock/server.ts",
    url: "http://localhost:8790/__test/health",
    reuseExistingServer: !process.env.CI,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
