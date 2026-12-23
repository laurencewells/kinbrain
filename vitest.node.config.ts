import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    execArgv: ["--disable-warning=ExperimentalWarning"],
    include: ["evals/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
