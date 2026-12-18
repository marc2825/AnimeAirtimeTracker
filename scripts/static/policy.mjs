// Node 24. This process only needs the R2 read token, never the snapshot key or S3 credentials.
import { auditListing, issues, plan } from "./retention.ts";

const { CLOUDFLARE_ACCOUNT_ID: account, SNAPSHOT_BUCKET: bucket, R2_POLICY_READ_TOKEN: token } = process.env;
async function read(part) {
  if (!/^[0-9a-f]{32}$/.test(account ?? "") || !/^[a-z0-9-]+$/.test(bucket ?? "") || !token) throw new Error("Missing audit settings");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}${part}`, {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Cannot verify ${part || "bucket"}: HTTP ${response.status}`);
  const data = await response.json();
  if (!data.success || data.result_info?.is_truncated || data.result_info?.cursor) throw new Error("Incomplete R2 response");
  return data.result;
}

const mode = process.argv[2];
if (mode === "plan") {
  console.log(JSON.stringify(plan, null, 2));
} else if (mode === "check" || mode === "monitor") {
  const [managed, custom, bucketInfo, locks, lifecycle, objects] = await Promise.all([
    "/domains/managed", "/domains/custom", "", "/lock", "/lifecycle", "/objects?per_page=1000"
  ].map(read));
  const problems = issues(locks.rules, lifecycle.rules);
  if (managed.enabled !== false || !Array.isArray(custom.domains) || custom.domains.length) problems.push("public access");
  else console.log("R2 managed domain disabled, no custom domains");
  if (bucketInfo.storage_class !== "Standard") problems.push("default storage class");
  if (problems.length) {
    console.error("R2 configuration mismatch:", problems.join(", "));
    process.exitCode = 1;
  }
  const totals = auditListing(objects, mode === "monitor");
  console.log("R2 inventory", totals);
  if (totals.projectedBytes >= 8_000_000_000) console.warn("::warning::R2 usage reached 8 GB");
  if (!problems.length) console.log("Private access, locks and lifecycle checked");
} else throw new Error("Use plan, check or monitor");
