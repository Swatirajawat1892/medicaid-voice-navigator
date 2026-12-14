import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Live evaluations (real OpenAI calls, cost money). Never part of `npm test`.
// Run: node --env-file=.env scripts/run-vitest.mjs run --config vitest.eval.config.ts
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["evals/**/*.eval.ts"],
    testTimeout: 3_600_000,
  },
});
