import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Real PostgreSQL only (TEST_DATABASE_URL). Files run one at a time because they share one database. */
export default defineConfig({
  resolve: {
    alias: {
      "@forms": fileURLToPath(new URL("./forms", import.meta.url)),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["tests/no-paid-api.ts"],
    globalSetup: ["tests/integration/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
