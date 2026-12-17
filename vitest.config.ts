import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Run via `npm test` (scripts/run-vitest.mjs), which normalizes the Windows
// drive-letter casing of the cwd before Vitest starts.
export default defineConfig({
  resolve: {
    alias: {
      "@forms": fileURLToPath(new URL("./forms", import.meta.url)),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Some tests play whole calls or start processes, and all files run at the same time.
    testTimeout: 20_000,
    setupFiles: ["tests/no-paid-api.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    // These need PostgreSQL: npm run test:integration.
    exclude: ["tests/integration/**"],
  },
});
