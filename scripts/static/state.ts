/** A single authenticated, conditional R2 write checkpoints both the DB and the reusable site.
 * No source table or object is removed. All restore targets must be empty local databases.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

import { digest } from "./files";

const folder = resolve(".artifacts/checkpoint");
const path = (name: string) => resolve(folder, name);
const liveKey = "current.v1";
const magic = Buffer.from("AAT1");

function secret() {
  const key = process.env.SNAPSHOT_KEY ?? "";
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("Expected a 32-byte hex SNAPSHOT_KEY");
  return Buffer.from(key, "hex");
}

function seal(bytes: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(), iv);
  cipher.setAAD(magic);
  const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([magic, iv, cipher.getAuthTag(), data]);
}

function open(bytes: Buffer) {
  if (!bytes.subarray(0, 4).equals(magic)) throw new Error("Unsupported archive format");
  const decipher = createDecipheriv("aes-256-gcm", secret(), bytes.subarray(4, 16));
  decipher.setAAD(magic);
  decipher.setAuthTag(bytes.subarray(16, 32));
  return Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]);
}

function local(url: string | undefined) {
  if (!url) throw new Error("Missing local database");
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || parsed.search || !/^postgres(ql)?:$/.test(parsed.protocol) ||
      !/^\/[a-z0-9_]+$/.test(parsed.pathname)) throw new Error("Use a new, local PostgreSQL database");
  return url;
}

// PostgreSQL 18 client on PATH locally, or the pinned PostgreSQL image on Actions.
function postgres(url: string, command: "pg_dump" | "pg_restore") {
  const db = new URL(local(url));
  const pgEnv = { PGDATABASE: db.pathname.slice(1), PGHOST: db.hostname, PGUSER: decodeURIComponent(db.username),
    PGPASSWORD: decodeURIComponent(db.password), PGPORT: db.port || "5432" };
  const env = { ...process.env, ...pgEnv };
  const image = process.env.PG_IMAGE;
  const file = image ? "/checkpoint/source.dump" : path("source.dump");
  const args = ["--no-password", "--no-owner", "--no-privileges", ...(command === "pg_dump" ? ["-Fc", "-f", file] : ["--exit-on-error", "--single-transaction", "-d", pgEnv.PGDATABASE, file])];
  if (image) {
    execFileSync("docker", ["run", "--rm", "--user", process.getuid!() + ":" + process.getgid!(), "--network", "host", ...Object.keys(pgEnv).flatMap((name) => ["-e", name]), "-v", folder + ":/checkpoint", image, command, ...args], { env, stdio: "inherit" });
  } else execFileSync(command, args, { env, stdio: "inherit" });
}

async function counts(url: string) {
  const client = new pg.Client({ connectionString: local(url) });
  await client.connect();
  try {
    const tables = await client.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE \"C\"");
    const result: Record<string, number> = {};
    for (const { tablename } of tables.rows) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tablename)) throw new Error("Unsafe table name");
      result[tablename] = Number((await client.query(`SELECT count(*) FROM "${tablename}"`)).rows[0].count);
    }
    return result;
  } finally {
    await client.end();
  }
}

async function restore(url: string, expected: Record<string, number>) {
  if (Object.keys(await counts(url)).length) throw new Error("Restore requires an empty database");
  postgres(url, "pg_restore");
  const actual = await counts(url);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Table count mismatch");
  console.log("Verified tables", Object.keys(actual).length, "broadcasts", actual.Broadcast, "revisions", actual.BroadcastRevision);
}

async function pack(seed = false) {
  const url = local(process.env.DATABASE_URL);
  const tables = await counts(url);
  if (!tables.Title || !tables.Broadcast || !tables.ImportRun || !tables._prisma_migrations) throw new Error("Incomplete DB");
  if (seed) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const check = await client.query(`SELECT 1 FROM "ImportRun" WHERE command = 'fixtures' LIMIT 1`);
      if (check.rowCount || !tables.BroadcastRevision || !tables.Slot || !tables.SyncCursor) throw new Error("Invalid initial archive");
    } finally {
      await client.end();
    }
  }
  postgres(url, "pg_dump");
  await restore(local(process.env.VERIFY_DATABASE_URL), tables);
  const files = ["source.dump", "counts.json"];
  writeFileSync(path("counts.json"), JSON.stringify(tables));
  if (!seed && existsSync("out/current/manifest.json")) {
    execFileSync("tar", ["-czf", path("site.tgz"), "-C", realpathSync("out/current"), "manifest.json", "public"]);
    files.push("site.tgz");
  }
  execFileSync("tar", ["-cf", path("state.tar"), "-C", folder, ...files]);
  const encrypted = seal(readFileSync(path("state.tar")));
  writeFileSync(path("next.bin"), encrypted, { mode: 0o600 });
  console.log("Checkpoint bytes", encrypted.length, "SHA-256", digest(encrypted));
}

async function unpack(file: string) {
  const archive = open(readFileSync(file)); // authenticate before any extraction
  if (existsSync("out/current")) throw new Error("Use an empty work directory");
  const scratch = mkdtempSync(path("restore-"));
  execFileSync("tar", ["-xf", "-", "-C", scratch], { input: archive });
  const dump = readFileSync(resolve(scratch, "source.dump"));
  writeFileSync(path("source.dump"), dump, { mode: 0o600 });
  await restore(local(process.env.DATABASE_URL), JSON.parse(readFileSync(resolve(scratch, "counts.json"), "utf8")));
  const site = resolve(scratch, "site.tgz");
  if (existsSync(site)) {
    mkdirSync("out/releases/restored", { recursive: true });
    execFileSync("tar", ["-xzf", site, "-C", "out/releases/restored"]);
    symlinkSync("releases/restored", "out/current");
  }
}

function r2(operation: string, key: string, ...args: string[]) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const bucket = process.env.SNAPSHOT_BUCKET ?? "";
  if (!/^[0-9a-f]{32}$/.test(account) || !/^[a-z0-9-]+$/.test(bucket)) throw new Error("Set the account and private bucket");
  const response = execFileSync("aws", ["s3api", operation, "--endpoint-url", `https://${account}.r2.cloudflarestorage.com`,
    "--region", "auto", "--bucket", bucket, "--key", key, "--output", "json", ...args],
    { encoding: "utf8", env: { ...process.env, AWS_REQUEST_CHECKSUM_CALCULATION: "when_required", AWS_RESPONSE_CHECKSUM_VALIDATION: "when_required" } });
  const etag = JSON.parse(response).ETag;
  if (typeof etag !== "string" || !etag) throw new Error("Missing R2 ETag");
  return etag;
}

mkdirSync(folder, { recursive: true, mode: 0o700 });
const command = process.argv[2];
if (command === "pack") await pack();
else if (command === "unpack") await unpack(process.argv[3] ?? path("next.bin"));
else if (command === "pull") {
  const etag = r2("get-object", liveKey, path("previous.bin"));
  await unpack(path("previous.bin"));
  writeFileSync(path("etag"), etag);
} else if (command === "seed") {
  // Build a fresh DB-only bootstrap. Never upload a stale local site, fixture or unverified file.
  await pack(true);
  open(readFileSync(path("next.bin")));
  r2("put-object", liveKey, "--body", path("next.bin"), "--if-none-match", "*");
} else if (command === "quarantine") {
  const bytes = readFileSync(path("next.bin"));
  open(bytes);
  r2("put-object", "failed/" + digest(bytes) + ".bin", "--body", path("next.bin"), "--if-none-match", "*");
} else if (command === "push") {
  const etag = readFileSync(path("etag"), "utf8");
  const prior = readFileSync(path("previous.bin"));
  open(prior);
  open(readFileSync(path("next.bin")));
  const history = `history/${new Date().toISOString().slice(0, 10)}/${digest(prior)}.bin`;
  r2("put-object", history, "--body", path("previous.bin"));
  r2("put-object", liveKey, "--body", path("next.bin"), "--if-match", etag);
} else throw new Error("Use pack, unpack, pull, seed, quarantine or push");
