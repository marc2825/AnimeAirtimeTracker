import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { XMLParser } from "fast-xml-parser";
import { digest } from "./files";

async function request(key: string, method = "GET", body?: Buffer, match?: string) {
  const { CLOUDFLARE_ACCOUNT_ID: account, SNAPSHOT_BUCKET: bucket, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env;
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !bucket || !/^[a-z0-9-]+$/.test(bucket) ||
      !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) throw new Error("Missing R2 settings");
  const client = new AwsClient({ service: "s3", region: "auto", accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY, retries: 0 });
  const headers = new Headers();
  if (body) {
    if (!match) throw new Error("Unconditional write refused");
    headers.set(match === "*" ? "If-None-Match" : "If-Match", match);
    headers.set("Content-MD5", createHash("md5").update(body).digest("base64"));
  }
  const url = `https://${account}.r2.cloudflarestorage.com/${bucket}${key.startsWith("?") ? "" : "/"}${key}`;
  return client.fetch(url, { method, headers, body: body && new Uint8Array(body), redirect: "error", signal: AbortSignal.timeout(180000) });
}

function checked(response: Response) {
  if (!response.ok) throw new Error(`R2 ${response.status} (412 means a competing write)`);
  return response;
}

export async function get(key: string, optional = false) {
  const res = await request(key);
  if (optional && res.status === 404) return;
  const etag = checked(res).headers.get("etag");
  if (!etag) throw new Error("Missing ETag");
  return { etag, bytes: Buffer.from(await res.arrayBuffer()) };
}

export async function put(key: string, bytes: Buffer, match: string) {
  checked(await request(key, "PUT", bytes, match));
}

export async function retain(key: string, bytes: Buffer, monthly = false) {
  // A concurrent retry or a locked object must never cause an unconditional overwrite.
  const existing = await request(key, "HEAD");
  if (existing.status === 404) {
    const res = await request(key, "PUT", bytes, "*");
    if (res.status !== 412) { checked(res); return; }
  } else checked(existing);
  if (monthly) return;
  if (digest((await get(key))!.bytes) !== digest(bytes)) throw new Error("History collision");
}

type Item = { Key: string; Size: number; LastModified: string };
export function budget(items: Item[], extraBytes: number, now = Date.now()) {
  let bytes = extraBytes;
  const counts = { history: 0, monthly: 0, failed: 0 };
  for (const item of items) {
    bytes += Number(item.Size);
    const group = item.Key.split("/")[0];
    if (group !== "history" && group !== "monthly" && group !== "failed") continue;
    counts[group]++;
    const age = (now - Date.parse(item.LastModified)) / 86400000;
    if (!Number.isFinite(age) || age > (group === "monthly" ? 93 : 10)) throw new Error("Check R2 lifecycle: expired objects");
  }
  if (!Number.isSafeInteger(bytes) || bytes > 9_000_000_000 || counts.history >= 48 || counts.failed >= 10 || counts.monthly >= 5) {
    throw new Error("R2 safety limit reached. Check lifecycle, storage and generation count");
  }
  return { ...counts, projectedBytes: bytes };
}

export async function inventory(extraBytes = 0) {
  const xml = await checked(await request("?list-type=2")).text();
  const list = new XMLParser({ processEntities: false, isArray: name => name === "Contents" }).parse(xml).ListBucketResult;
  if (!list || String(list.IsTruncated) !== "false" || Number(list.KeyCount) !== (list.Contents?.length ?? 0)) throw new Error("Incomplete R2 inventory");
  console.log("R2", budget(list.Contents ?? [], extraBytes));
}
