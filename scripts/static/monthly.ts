/** Query GitHub on every run. A local file, a completed pg_dump or a PR artifact is not a receipt. */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const now = new Date();
const month = now.toISOString().slice(0, 7);

async function api(path: string) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`, {
    headers: { Authorization: "Bearer " + process.env.GH_TOKEN }, redirect: "error", signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("Backup lookup failed: " + response.status);
  return response.json();
}

export async function receipt(period: string, upload = false) {
  const name = "static-monthly-" + period;
  const list = await api("artifacts?per_page=100&name=" + name);
  for (const item of list.artifacts) {
    if (item.name !== name || item.expired || !(item.size_in_bytes > 0) || !/^sha256:[a-f0-9]{64}$/.test(item.digest) ||
        item.workflow_run?.head_branch !== "main" || !(Date.parse(item.expires_at) > now.getTime())) continue;
    if (upload && (String(item.id) !== process.env.ARTIFACT_ID || item.digest !== "sha256:" + process.env.ARTIFACT_DIGEST?.replace(/^sha256:/, "") ||
        String(item.workflow_run.id) !== process.env.GITHUB_RUN_ID)) continue;
    const run = await api("runs/" + item.workflow_run.id);
    if (run.path === ".github/workflows/ingest.yml" && run.head_repository?.full_name === process.env.GITHUB_REPOSITORY &&
        run.head_branch === "main" && ["workflow_dispatch", "schedule"].includes(run.event)) return item;
  }
}

export async function recentMonth() {
  for (let i = 0; i < 3; i++) {
    const period = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
    const item = await receipt(period);
    if (item && now.getTime() - Date.parse(item.created_at) <= 35 * 86400000) return period;
  }
  throw new Error("No verified monthly backup in 35 days");
}

async function main(command?: string) {
  if (command === "check") {
    appendFileSync(process.env.GITHUB_OUTPUT!, `month=${month}\nneeded=${!await receipt(month)}\n`);
  } else if (command === "verify") {
    for (const seconds of [0, 5, 15, 30]) {
      await new Promise(resolve => setTimeout(resolve, seconds * 1000));
      if (await receipt(process.env.MONTH!, true)) return;
    }
    throw new Error("No matching uploaded backup. Check artifact ID, digest, expiry and source workflow");
  } else if (command === "monitor") {
    if (await recentMonth() !== month) console.warn("::warning::Current UTC month still outstanding");
  } else throw new Error("Unknown monthly command");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
