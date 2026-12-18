// The WebServer starts before Playwright globalSetup. Seed the same disposable E2E DB first.
import globalSetup from "../../e2e/global-setup";

const url = process.env.TEST_DATABASE_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname) || new URL(url).search ||
    !new URL(url).pathname.includes("test") || process.env.APP_ENV === "production") {
  throw new Error("Static E2E requires a local TEST_DATABASE_URL");
}
Object.assign(process.env, { E2E_DATABASE_URL: url, DIRECT_DATABASE_URL: url, DATABASE_URL: url,
  STATIC_TEST_OUTPUT: "true", PGOPTIONS: "-c timezone=UTC" });
await globalSetup();
await import("./build");
