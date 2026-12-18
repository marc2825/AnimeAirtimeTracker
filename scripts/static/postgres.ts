import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import pg from "pg";
import { inspect, settings, type Evidence } from "./evidence";

export function local(url: string | undefined) {
  if (!url) throw new Error("Missing local database");
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || parsed.search || !/^postgres(ql)?:$/.test(parsed.protocol) ||
      !/^\/[a-z0-9_]+$/.test(parsed.pathname)) throw new Error("Use a new, local PostgreSQL database");
  return url;
}

// PostgreSQL 18 client on PATH locally, or the pinned PostgreSQL image on Actions.
export function postgres(folder: string, url: string, command: "pg_dump" | "pg_restore") {
  const db = new URL(local(url));
  const pgEnv = { PGDATABASE: db.pathname.slice(1), PGHOST: db.hostname, PGUSER: decodeURIComponent(db.username),
    PGPASSWORD: decodeURIComponent(db.password), PGPORT: db.port || "5432" };
  const env = { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, HOME: process.env.HOME, ...pgEnv };
  const image = process.env.PG_IMAGE;
  const file = image ? "/checkpoint/source.dump" : resolve(folder, "source.dump");
  const args = ["--no-password", "--no-owner", "--no-privileges", ...(command === "pg_dump" ? ["-Fc", "-f", file] : ["--exit-on-error", "--single-transaction", "-d", pgEnv.PGDATABASE, file])];
  if (image) {
    execFileSync("docker", ["run", "--rm", "--user", process.getuid!() + ":" + process.getgid!(), "--network", "host", ...Object.keys(pgEnv).flatMap((name) => ["-e", name]), "-v", folder + ":/checkpoint", image, command, ...args], { env, stdio: "pipe" });
  } else execFileSync(command, args, { env, stdio: "pipe" });
}

export async function withDatabase<T>(url: string, read: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: local(url), options: "-c timezone=UTC" });
  await client.connect();
  try {
    await settings(client);
    return await read(client);
  } finally {
    await client.end();
  }
}

export async function restore(folder: string, url: string, expected?: Evidence, parent?: Evidence) {
  await withDatabase(url, async client => {
    const { rows } = await client.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' LIMIT 1");
    if (rows.length) throw new Error("Restore requires an empty database");
  });
  postgres(folder, url, "pg_restore");
  const actual = await withDatabase(url, client => inspect(client, parent));
  if (expected && JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Database fingerprint mismatch");
  console.log("Verified tables", Object.keys(actual.counts).length, "broadcasts", actual.counts.Broadcast, "revisions", actual.counts.BroadcastRevision);
  return actual;
}
