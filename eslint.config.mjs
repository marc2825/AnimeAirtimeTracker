import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    ".wrangler/**",
    "build/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    ".artifacts/**",
    ".data/**",
    "src/generated/**",
    "next-env.d.ts"
  ])
]);
