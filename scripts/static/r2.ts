import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { XMLParser } from "fast-xml-parser";
import { digest } from "./files";
import { budget, checkCapacity, FAILURE_LIMIT } from "./retention";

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

export async function retain(key: string, bytes: Buffer) {
  // A concurrent retry or a locked object must never cause an unconditional overwrite.
  const existing = await request(key, "HEAD");
  if (existing.status === 404) {
    const res = await request(key, "PUT", bytes, "*");
    if (res.status !== 412) { checked(res); return; }
  } else checked(existing);
  if (digest((await get(key))!.bytes) !== digest(bytes)) throw new Error("History collision");
}

export async function inventory(extraBytes = 0) {
  const xml = await checked(await request("?list-type=2")).text();
  const list = new XMLParser({ processEntities: false, isArray: name => name === "Contents" }).parse(xml).ListBucketResult;
  if (!list || String(list.IsTruncated) !== "false" || Number(list.KeyCount) !== (list.Contents?.length ?? 0)) throw new Error("Incomplete R2 inventory");
  const totals = budget(list.Contents ?? [], extraBytes);
  console.log("R2", totals);
  return totals;
}

// Each run is serialized by the ingest group. The failure cap is never a gate on current.v1.
export async function quarantine(bytes: Buffer) {
  const totals = await inventory();
  if (totals.failed >= FAILURE_LIMIT) return;
  checkCapacity(totals.projectedBytes + bytes.length);
  await retain("failed/" + digest(bytes) + ".bin", bytes);
  if (totals.failed + 1 === FAILURE_LIMIT) console.warn("::warning::R2 failure quarantine reached its limit");
}

export async function retainMonth(key: string, verified: () => Buffer) {
  const existing = await request(key, "HEAD");
  if (existing.status !== 404) { checked(existing); return; }
  const bytes = verified();
  await inventory(bytes.length);
  const response = await request(key, "PUT", bytes, "*");
  // A competing creator may already be protected by Bucket Lock (409).
  if ([409, 412].includes(response.status)) checked(await request(key, "HEAD"));
  else checked(response);
}
