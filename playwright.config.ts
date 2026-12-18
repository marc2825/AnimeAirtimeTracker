import { existsSync } from "node:fs";

import { defineConfig, devices } from "@playwright/test";

if (existsSync(".env")) process.loadEnvFile(".env");

const snapshot = process.env.E2E_STATIC === "true";
const PORT = Number(process.env.E2E_PORT ?? (snapshot ? 8788 : 3200));
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("Invalid E2E port");
// E2E runs against the disposable test database filled with recorded fixtures (see e2e/global-setup.ts).
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
// The server can connect as a role limited like production's web role (globalSetup creates it; CI sets this), so a
// page that reads a table outside src/server/web-role.ts fails here first.
const WEB_DATABASE_URL = process.env.E2E_WEB_DATABASE_URL ?? DATABASE_URL;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  globalSetup: snapshot ? undefined : "./e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    // Figures count up when they come into view; tests read final values unless a test opts back in.
    contextOptions: { reducedMotion: "reduce" },
    trace: "retain-on-failure"
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } }
  ],
  webServer: {
    // Requires `npm run build` first (CI does this). Uses the production server, not dev.
    command: snapshot
      ? `npx tsx scripts/static/fixture.ts && AAT_WRANGLER_MODE=local npx wrangler dev --local --ip 127.0.0.1 --port ${PORT} --assets .artifacts/static-fixture/current/public --show-interactive-dev-session=false`
      : `npx next start --port ${PORT}`,
    // The server starts before globalSetup seeds the database. Poll a route that reads no data, so the
    // cached dataset status (rendered in every page footer) is not filled from the pre-seed database.
    url: `http://localhost:${PORT}/robots.txt`,
    reuseExistingServer: !snapshot && !process.env.CI,
    timeout: 120_000,
    env: snapshot
      ? { TEST_DATABASE_URL: DATABASE_URL ?? "", SITE_URL: `http://localhost:${PORT}`, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false", WRANGLER_SEND_METRICS: "false" }
      : { DATABASE_URL: WEB_DATABASE_URL ?? "", SITE_URL: `http://localhost:${PORT}` }
  }
});
