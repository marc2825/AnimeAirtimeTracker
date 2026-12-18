// Runs on Node 24 with no installation or DB credentials. Never log a notification URL or response body.
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export function target(worker?: string, origin?: string, bucket?: string) {
  if (worker !== "anime-airtime-tracker" ||
      !/^https:\/\/anime-airtime-tracker\.[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.workers\.dev$/.test(origin ?? "") ||
      !/^anime-airtime-tracker-production(?:-recovery-\d{8})?$/.test(bucket ?? "")) {
    throw new Error("Check production Worker, workers.dev origin and private bucket");
  }
}

export async function heartbeat(url: string | undefined, result: string | undefined) {
  if (!url) {
    console.warn("::warning::External monitoring is not configured");
    return;
  }
  if (!/^https:\/\/hc-ping\.com\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(url) ||
      !["success", "failure"].includes(result ?? "")) throw new Error("Invalid external monitoring configuration");
  try {
    const response = await fetch(url + (result === "success" ? "" : "/fail"), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000)
    });
    if (response.status === 200 && (await response.text()).trim() === "OK") return;
  } catch { /* Never surface fetch errors containing a secret URL. */ }
  throw new Error("External monitor did not acknowledge the signal");
}

export async function healthy(origin: string, expected?: string, now = Date.now()) {
  const response = await fetch(origin + "/api/health", {
    headers: { "User-Agent": "AnimeAirtimeTracker-Monitor/1.0 (+https://github.com/marc2825/AnimeAirtimeTracker)" },
    redirect: "error", signal: AbortSignal.timeout(15000)
  });
  if (response.status !== 200 || response.headers.get("X-Airtime-Worker") !== "1") return false;
  const data = await response.json();
  const age = now - Date.parse(data.lastSuccessAt);
  return data.ok === true && data.staleAfterHours === 48 && age >= 0 && age <= 48 * 3600000 &&
    (!expected || data.lastSuccessAt === expected);
}

async function run(command?: string) {
  const { SITE_URL, WORKER_NAME, SNAPSHOT_BUCKET, HEARTBEAT_URL, RESULT } = process.env;
  if (command === "heartbeat") return heartbeat(HEARTBEAT_URL, RESULT);
  target(WORKER_NAME, SITE_URL, SNAPSHOT_BUCKET);
  if (command === "target") return;
  if (command !== "health" && command !== "published") throw new Error("Unknown operation");
  const expected = command === "published" ? JSON.parse(readFileSync("out/current/public/api/live", "utf8")).lastSuccessAt : undefined;
  if (command === "published" && !expected) throw new Error("Missing local publication timestamp");
  for (const seconds of [0, 15, 30, 45]) {
    await delay(seconds * 1000);
    try {
      if (await healthy(SITE_URL!, expected)) return;
    } catch { /* Retry transient failures and propagation delays. */ }
  }
  throw new Error("Published data is stale, unavailable or differs from the generated version");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv[2]);
