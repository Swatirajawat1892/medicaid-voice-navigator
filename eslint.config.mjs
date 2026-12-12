import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Per node_modules/next/dist/docs/app/api-reference/config/eslint.md (Next 16.5.1).
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Mastra dev/build output:
    ".mastra/**",
  ]),
]);

export default eslintConfig;
