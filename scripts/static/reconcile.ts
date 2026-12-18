/** Compare two isolated restores. Report local row references only. Never select a winner. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { local, withDatabase } from "./postgres";

const run = 'i.command, i."startedAt"';
const joinRun = 'LEFT JOIN "ImportRun" i ON i.id = r."importRunId"';
const queries = {
  ImportRun: 'SELECT id, to_jsonb(i) - \'id\' AS value FROM "ImportRun" i',
  FetchLog: `SELECT r.id, jsonb_build_array(${run}, to_jsonb(r) - 'id' - 'importRunId') AS value FROM "FetchLog" r ${joinRun}`,
  CoverageWindow: `SELECT r.id, jsonb_build_array(${run}, to_jsonb(r) - 'id' - 'importRunId') AS value FROM "CoverageWindow" r ${joinRun}`,
  RawPayload: 'SELECT hash AS id, jsonb_build_array(hash, bytes) AS value FROM "RawPayload"',
  SyncCursor: 'SELECT key AS id, jsonb_build_array(key, value) AS value FROM "SyncCursor"',
  BroadcastIdentity: 'SELECT id, jsonb_build_array(source, "externalId") AS value FROM "Broadcast"',
  BroadcastSeen: 'SELECT id, jsonb_build_array(source, "externalId", "firstSeenAt", "lastSeenAt") AS value FROM "Broadcast"',
  Broadcast: `SELECT id, jsonb_build_array(source, "externalId", "contentHash", deleted, "missingSince",
    "sourceRevision", "sourceUpdatedAt") AS value FROM "Broadcast"`,
  // A serial ID can point to entirely different records after a fork. Preserve the
  // observation time even when the two observations describe the same transition.
  BroadcastRevision: `SELECT r.id, jsonb_build_array(b.source, b."externalId", r."observedAt", r."changeType", ${run},
      r.before - 'titleId' - 'channelId', t0.source, t0."externalId", c0.source, c0."externalId",
      r.after - 'titleId' - 'channelId', t1.source, t1."externalId", c1.source, c1."externalId") AS value,
      b.id IS NULL OR t1.id IS NULL OR c1.id IS NULL OR
      (r.before IS NOT NULL AND (t0.id IS NULL OR c0.id IS NULL)) OR
      (r.before IS DISTINCT FROM lag(r.after) OVER (PARTITION BY r."broadcastId" ORDER BY r."observedAt", r.id)) AS broken
    FROM "BroadcastRevision" r ${joinRun}
    LEFT JOIN "Broadcast" b ON b.id = r."broadcastId"
    LEFT JOIN "Title" t0 ON t0.id = (r.before->>'titleId')::int
    LEFT JOIN "Channel" c0 ON c0.id = (r.before->>'channelId')::int
    LEFT JOIN "Title" t1 ON t1.id = (r.after->>'titleId')::int
    LEFT JOIN "Channel" c1 ON c1.id = (r.after->>'channelId')::int`
};

type Row = { id: number | string; hash: string; broken: boolean };
async function read(client: pg.Client, table: keyof typeof queries) {
  const broken = table === "BroadcastRevision" ? "broken" : "false";
  return (await client.query<Row>(`SELECT id, ${broken} AS broken,
    encode(sha256(convert_to(value::text, 'UTF8')), 'hex') COLLATE "C" AS hash
    FROM (${queries[table]}) rows ORDER BY 3, id`)).rows;
}

// Match each occurrence once, so one duplicate cannot conceal a missing observation.
export function compare(a: Row[], b: Row[]) {
  const onlyA = [], onlyB = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i], right = b[j];
    if (left && (!right || left.hash < right.hash)) { onlyA.push(left.id); i++; }
    else if (right && (!left || right.hash < left.hash)) { onlyB.push(right.id); j++; }
    else { i++; j++; }
  }
  const repeats = (rows: Row[]) => rows.filter((r, n) => r.hash === rows[n - 1]?.hash).map(r => r.id);
  const broken = (rows: Row[]) => rows.filter(r => r.broken).map(r => r.id);
  return { onlyA, onlyB, repeatsA: repeats(a), repeatsB: repeats(b), brokenA: broken(a), brokenB: broken(b) };
}

async function reconcile() {
  process.umask(0o077);
  const a = local(process.env.DATABASE_URL), b = local(process.env.SUPPLEMENT_DATABASE_URL);
  if (a === b) throw new Error();
  const root = resolve(".artifacts/reconciliation");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(resolve(root, "diff-"));
  await withDatabase(a, left => withDatabase(b, async right => {
    for (const client of [left, right]) await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    for (const table of Object.keys(queries) as (keyof typeof queries)[]) {
      const diff = compare(await read(left, table), await read(right, table));
      writeFileSync(resolve(dir, table + ".json"), JSON.stringify(diff), { flag: "wx" });
      console.log(table, Object.fromEntries(Object.entries(diff).map(([k, v]) => [k, v.length])));
      if (diff.brokenA.length || diff.brokenB.length) process.exitCode = 1;
    }
  }));
  console.log("Review both restores before selecting a seed", dir);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await reconcile(); } catch {
    console.error("Comparison incomplete. Check both local PostgreSQL 18 restores. Do not seed.");
    process.exitCode = 1;
  }
}
