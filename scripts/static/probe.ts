// Run only with staging's bucket-scoped S3 credentials. Never accepts an existing key.
import { randomUUID } from "node:crypto";
import { AwsClient } from "aws4fetch";

const { CLOUDFLARE_ACCOUNT_ID: account, SNAPSHOT_BUCKET: bucket, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env;
if (bucket !== "anime-airtime-tracker-staging" || !/^[a-f0-9]{32}$/.test(account ?? "") ||
    !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) throw new Error("Staging S3 settings required");
const client = new AwsClient({ service: "s3", region: "auto", accessKeyId: AWS_ACCESS_KEY_ID,
  secretAccessKey: AWS_SECRET_ACCESS_KEY, retries: 0 });

async function probe(prefix: "failed" | "history" | "monthly") {
  const key = prefix + "/probe-" + randomUUID() + ".txt";
  const url = `https://${account}.r2.cloudflarestorage.com/${bucket}/${key}`;
  function send(method: string, body?: string, headers?: Record<string, string>) {
    return client.fetch(url, { method, body, headers, redirect: "error", signal: AbortSignal.timeout(15000) });
  }
  const original = randomUUID();
  const created = await send("PUT", original, { "If-None-Match": "*" });
  if (!created.ok) throw new Error();
  const read = await send("GET");
  const etag = read.headers.get("etag");
  if (!read.ok || !etag || await read.text() !== original) throw new Error();
  const expiration = read.headers.get("x-amz-expiration");
  const replacement = randomUUID();
  const overwrite = await send("PUT", replacement, { "If-Match": etag });
  const check = await send("GET");
  if (!check.ok || await check.text() !== (overwrite.ok ? replacement : original)) throw new Error();
  const removal = await send("DELETE");
  const after = await send("GET");
  console.log(prefix, "overwrite", overwrite.status, "delete", removal.status, "read after", after.status,
    "expiration header", !!expiration);
  if (prefix === "failed") return overwrite.ok && removal.ok && after.status === 404;
  // 403 (credentials) or 412 (ETag) are not evidence of bucket lock enforcement.
  const locked = async (res: Response) => res.status === 409 && (await res.text()).includes("ObjectLockedByBucketPolicy");
  return await locked(overwrite) && await locked(removal) && after.ok && await after.text() === original;
}

try {
  for (const prefix of ["failed", "history", "monthly"] as const) {
    if (!await probe(prefix)) process.exitCode = 1;
  }
} catch {
  console.error("Staging probe interrupted. Inspect test objects and permissions.");
  process.exitCode = 1;
}
