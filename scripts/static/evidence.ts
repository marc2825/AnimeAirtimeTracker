import type pg from "pg";

export type Evidence = {
  counts: Record<string, number>;
  fingerprints: Record<string, string>;
  run: number;
  revision: number;
  cursor: number;
  runs: string;
  revisions: string;
};
export type Proof = { generation: number; parent: string; evidence: Evidence };

export function advance(previous: Proof, next: Proof, parent: string) {
  const a = previous.evidence, b = next.evidence;
  if (!Number.isSafeInteger(previous.generation) || next.generation !== previous.generation + 1 || next.parent !== parent ||
      b.run < a.run || b.revision < a.revision || b.cursor < a.cursor ||
      b.counts.ImportRun! < a.counts.ImportRun! || b.counts.BroadcastRevision! < a.counts.BroadcastRevision! ||
      (b.run === a.run && b.counts._prisma_migrations === a.counts._prisma_migrations &&
        JSON.stringify(a.fingerprints) !== JSON.stringify(b.fingerprints))) {
    throw new Error("Rejected stale or unrelated checkpoint");
  }
}

// Recompute these prefixes on the restored candidate. New runs, corrections, logical deletions
// and re-derivation may change application rows, but cannot replace the observations they came from.
async function prefixes(client: pg.Client, run: number, revision: number) {
  const result = await client.query(`SELECT
    (SELECT md5(coalesce(string_agg(concat_ws('/',id,command,"startedAt"), ',' ORDER BY id), ''))
     FROM "ImportRun" WHERE id <= $1) AS runs,
    (SELECT md5(coalesce(string_agg(md5(t::text), '' ORDER BY id), ''))
     FROM "BroadcastRevision" t WHERE id <= $2) AS revisions`, [run, revision]);
  return result.rows[0] as Pick<Evidence, "runs" | "revisions">;
}

export async function inspect(client: pg.Client, previous?: Evidence): Promise<Evidence> {
  const tables = await client.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"`);
  const counts: Record<string, number> = {}, fingerprints: Record<string, string> = {};
  for (const { tablename } of tables.rows) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tablename)) throw new Error("Unexpected table name");
    const { rows } = await client.query(`SELECT count(*), coalesce(sum(hashtextextended(t::text,0)),0)::text AS checksum FROM "${tablename}" t`);
    counts[tablename] = Number(rows[0].count);
    fingerprints[tablename] = rows[0].checksum;
  }
  if (!counts.Title || !counts.Broadcast || !counts.ImportRun || !counts._prisma_migrations) throw new Error("Incomplete database");
  const { rows: [row] } = await client.query(`SELECT
    (SELECT max(id) FROM "ImportRun") AS run,
    (SELECT coalesce(max(id),0) FROM "BroadcastRevision") AS revision,
    (SELECT value FROM "SyncCursor" WHERE key='syoboi:programs:lastUpdate') AS cursor`);
  const cursor = row.cursor == null ? 0 : Date.parse(row.cursor);
  if (!Number.isFinite(cursor)) throw new Error("Invalid sync cursor");
  if (previous) {
    const prefix = await prefixes(client, previous.run, previous.revision);
    if (prefix.runs !== previous.runs || prefix.revisions !== previous.revisions) throw new Error("Rejected divergent observation history");
  }
  return { counts, fingerprints, run: row.run, revision: row.revision, cursor, ...await prefixes(client, row.run, row.revision) };
}

export async function settings(client: pg.Client, target = true) {
  const { rows: [row] } = await client.query(`SELECT datcollate, datctype, datlocprovider, datlocale,
    current_setting('server_encoding') AS encoding, current_setting('TimeZone') AS zone,
    current_setting('server_version_num')::int / 10000 AS major FROM pg_database WHERE datname = current_database()`);
  if (target && (row.datcollate !== "C.UTF-8" || row.datctype !== "C.UTF-8" || row.datlocale !== "C.UTF-8" ||
    row.datlocprovider !== "b" || row.encoding !== "UTF8" || row.zone !== "UTC" || row.major !== 18)) {
    throw new Error("Expected PostgreSQL 18, builtin C.UTF-8, UTF8, UTC");
  }
  return row;
}
