/**
 * Owner workstation only. Capture and verify under one read-only snapshot, with two
 * independent empty local targets. Never pass a DSN to a subprocess on its command line.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { inspect, settings } from "./evidence";
import { digest } from "./files";
import { local, restore } from "./postgres";

process.umask(0o077);
const destination = resolve(".artifacts/recovery");
mkdirSync(destination, { recursive: true, mode: 0o700 });
const work = mkdtempSync(resolve(destination, "tmp-"));
const dump = resolve(work, "source.dump");
const cert = ".github/backup/backup-cert.pem";
const key = process.env.BACKUP_PRIVATE_KEY ?? resolve(process.env.HOME!, ".config/anime-airtime-tracker/backup-key.pem");
const minimal = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, NODE_ENV: process.env.NODE_ENV };
let step = "preflight";

function decrypt(file: string) {
  execFileSync("openssl", ["cms", "-decrypt", "-binary", "-inform", "DER", "-in", file, "-inkey", key, "-out", dump],
    { stdio: "pipe", env: minimal });
}

function sourceURL(remote: boolean) {
  if (!remote) return new URL(local(process.env.SOURCE_DATABASE_URL));
  if (process.argv[3] !== "--after-launch" || !process.env.RECOVERY_PROJECT_ID) throw new Error();
  const url = new URL(execFileSync("neon", ["connection-string", "--project-id", process.env.RECOVERY_PROJECT_ID,
    "--ssl", "verify-full"], { stdio: "pipe", encoding: "utf8", timeout: 30000 }).trim());
  if (!url.hostname.endsWith(".neon.tech") || url.hostname.includes("-pooler") || !url.password) throw new Error();
  return url;
}

async function capture(remote: boolean) {
  const db = sourceURL(remote);
  const params = {
    host: db.hostname, user: decodeURIComponent(db.username), password: decodeURIComponent(db.password),
    port: Number(db.port || 5432), database: decodeURIComponent(db.pathname.slice(1))
  };
  const options = "-c default_transaction_read_only=on -c statement_timeout=180000";
  const client = new pg.Client({ ...params, ssl: remote, options, connectionTimeoutMillis: 20000 });
  await client.connect();
  try {
    const source = await settings(client, false);
    if (source.major !== 18 || source.encoding !== "UTF8") throw new Error();
    console.log("Source", source);
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    const snapshot = (await client.query("SELECT pg_export_snapshot() AS id")).rows[0].id;
    step = "source table verification";
    const expected = await inspect(client);
    step = "snapshot dump";
    execFileSync("pg_dump", ["--no-password", "--no-owner", "--no-privileges", "-Fc", "--snapshot", snapshot, "-f", dump], {
      stdio: "pipe", timeout: 600000,
      env: { ...minimal, PGHOST: params.host, PGUSER: params.user, PGPORT: String(params.port), PGDATABASE: params.database,
        PGPASSWORD: params.password, PGOPTIONS: options, PGCONNECT_TIMEOUT: "20", PGSSLMODE: remote ? "verify-full" : "disable",
        ...(remote ? { PGSSLROOTCERT: "system", PGCHANNELBINDING: "require" } : {}) }
    });
    return expected;
  } finally {
    await client.end();
  }
}

try {
  const first = local(process.env.DATABASE_URL), second = local(process.env.VERIFY_DATABASE_URL);
  if (first === second || process.env.PG_IMAGE) throw new Error();
  const mode = process.argv[2];
  if (!["capture", "rehearse", "verify"].includes(mode ?? "")) throw new Error();
  if (!execFileSync("pg_restore", ["--version"], { encoding: "utf8" }).includes(" 18.")) throw new Error();
  step = "read-only source connection";
  const expected = mode === "verify" ? undefined : await capture(mode === "capture");
  if (!expected) {
    step = "open owner backup";
    decrypt(process.argv[3]!);
  }
  const hash = digest(readFileSync(dump));
  const file = resolve(destination, `${mode}-${Date.now()}.dump.cms`);
  step = "owner encryption";
  execFileSync("openssl", ["cms", "-encrypt", "-binary", "-aes256", "-in", dump, "-outform", "DER", "-out", file, cert],
    { stdio: "pipe", env: minimal });
  writeFileSync(file + ".sha256", digest(readFileSync(file)) + "  " + file + "\n");
  step = "first restore";
  const result = await restore(work, first, expected);
  step = "decrypt new backup";
  rmSync(dump);
  decrypt(file);
  if (hash !== digest(readFileSync(dump))) throw new Error();
  step = "second restore";
  await restore(work, second, result);
  console.log("Compared", result.counts, "last run", result.run, "last revision", result.revision,
    "program cursor", result.cursor ? new Date(result.cursor).toISOString() : null);
  console.log("Retain the verified CMS file and checksum on independent media", file);
} catch {
  console.error("Recovery stopped during", step, "— verify source, target, disk and key before retrying");
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
