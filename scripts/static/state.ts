import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { resolve } from "node:path";

import { advance, inspect, type Proof } from "./evidence";
import { local, postgres, restore, withDatabase } from "./postgres";
import { get, inventory, put, retain } from "./r2";
import { digest } from "./files";

const folder = resolve(".artifacts/checkpoint");
const path = (name: string) => resolve(folder, name);
const liveKey = "current.v1";
const magic = Buffer.from("AAT2");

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

function decode(bytes: Buffer) {
  const archive = open(bytes);
  const split = archive.indexOf(10);
  if (split < 0 || archive.toString("ascii", split + 1, split + 6) !== "PGDMP") throw new Error("Invalid DB archive");
  return { proof: JSON.parse(archive.toString("utf8", 0, split)) as Proof, dump: archive.subarray(split + 1) };
}

function prior() {
  const bytes = readFileSync(path("previous.bin"));
  const { proof } = decode(bytes);
  const parent = digest(bytes);
  const ticket = JSON.parse(open(readFileSync(path("etag"))).toString()) as { etag: string; parent: string };
  if (ticket.parent !== parent) throw new Error("Rejected mixed pull results");
  return { bytes, proof, parent, etag: ticket.etag };
}

const tmp = (name: string) => resolve(scratch, name);
function write(name: string, bytes: Buffer | string) {
  writeFileSync(tmp(name), bytes, { mode: 0o600 });
  renameSync(tmp(name), path(name));
}

async function pack(seed = false) {
  const url = local(process.env.DATABASE_URL);
  const base = !seed && existsSync(path("etag")) ? prior() : undefined;
  const evidence = await withDatabase(url, async client => {
    const result = await inspect(client, base?.proof.evidence);
    if (seed) {
      const check = await client.query(`SELECT 1 FROM "ImportRun" WHERE command='fixtures' LIMIT 1`);
      if (check.rowCount || !result.counts.BroadcastRevision || !result.counts.Slot || !result.cursor) throw new Error("Invalid initial archive");
    }
    return result;
  });
  const proof: Proof = { generation: (base?.proof.generation ?? 0) + 1, parent: base?.parent ?? "", evidence };
  if (base) advance(base.proof, proof, base.parent);
  postgres(scratch, url, "pg_dump");
  await restore(scratch, local(process.env.VERIFY_DATABASE_URL), evidence, base?.proof.evidence);
  const encrypted = seal(Buffer.concat([Buffer.from(JSON.stringify(proof) + "\n"), readFileSync(tmp("source.dump"))]));
  write("next.bin", encrypted);
  console.log("Checkpoint generation", proof.generation, "bytes", encrypted.length);
  return encrypted;
}

async function unpack(bytes: Buffer) {
  const { proof, dump } = decode(bytes);
  writeFileSync(tmp("source.dump"), dump, { mode: 0o600 });
  await restore(scratch, local(process.env.DATABASE_URL), proof.evidence);
}

function tar(args: string[], input?: Buffer) {
  return execFileSync("tar", args, { input, env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH } });
}

// The site cache has no authority over database recovery. Published versions are rolled back
// separately in Workers. An interrupted cache write just requires a new full/incremental build.
async function loadSite() {
  const site = await get("site.v1", true);
  if (site) {
    if (existsSync("out/current")) throw new Error("Use an empty work directory");
    mkdirSync("out/releases", { recursive: true });
    const directory = mkdtempSync("out/releases/restored-");
    tar(["-xzf", "-", "-C", directory], open(site.bytes));
    symlinkSync(directory.slice(4), "out/current");
  }
  write("site-etag", site?.etag ?? "*");
}

async function run(command: string) {
  if (command === "inventory") return inventory();
  if (command === "pack") return pack();
  if (command === "unpack" || command === "pull" || command === "history") {
    rmSync(path("etag"), { force: true });
    rmSync(path("site-etag"), { force: true });
    if (command === "unpack") return unpack(readFileSync(process.argv[3] ?? path("next.bin")));
    if (command === "history") {
      const key = process.argv[3] ?? "";
      if (!/^(history\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{64}|monthly\/\d{4}-\d{2}|failed\/[0-9a-f]{64})\.bin$/.test(key)) throw new Error("Invalid recovery key");
      const bytes = (await get(key))!.bytes;
      if (!key.startsWith("monthly/") && !key.endsWith("/" + digest(bytes) + ".bin")) throw new Error("Rejected history digest mismatch");
      return unpack(bytes);
    }
    const live = (await get(liveKey))!;
    await unpack(live.bytes);
    write("previous.bin", live.bytes);
    write("etag", seal(Buffer.from(JSON.stringify({ etag: live.etag, parent: digest(live.bytes) }))));
    return;
  }
  if (command === "resume") {
    const live = (await get(liveKey))!;
    if (!live.bytes.equals(readFileSync(path("next.bin")))) throw new Error("Rejected concurrent update");
    decode(live.bytes);
    write("previous.bin", live.bytes);
    write("etag", seal(Buffer.from(JSON.stringify({ etag: live.etag, parent: digest(live.bytes) }))));
    return;
  }
  if (command === "load-site") return loadSite();
  if (command === "save-site") {
    tar(["-czf", tmp("site.tgz"), "-C", realpathSync("out/current"), "manifest.json", "public"]);
    const bytes = seal(readFileSync(tmp("site.tgz")));
    await inventory(bytes.length);
    return put("site.v1", bytes, readFileSync(path("site-etag"), "utf8"));
  }
  if (command === "seed" || command === "recover") {
    if (command === "recover" && process.argv[3] !== "--allow-rollback") throw new Error("Recovery requires --allow-rollback and a new bucket");
    const bytes = await pack(true);
    await inventory(bytes.length);
    return put(liveKey, bytes, "*");
  }
  if (command === "quarantine") {
    const bytes = readFileSync(path("next.bin"));
    decode(bytes);
    await inventory(bytes.length);
    return retain("failed/" + digest(bytes) + ".bin", bytes);
  }
  if (command === "push") {
    const base = prior();
    const next = readFileSync(path("next.bin"));
    advance(base.proof, decode(next).proof, base.parent);
    await inventory(base.bytes.length + next.length);
    await retain(`history/${new Date().toISOString().slice(0, 10)}/${base.parent}.bin`, base.bytes);
    await put(liveKey, next, base.etag);
    return;
  }
  if (command === "monthly") {
    const month = process.argv[3] ?? "";
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Missing UTC month");
    const bytes = (await get(liveKey))!.bytes;
    const { dump } = decode(bytes);
    // Only encrypt a current object that this run has actually restored and checked.
    if (!["previous.bin", "next.bin"].some(name => existsSync(path(name)) && bytes.equals(readFileSync(path(name))))) {
      throw new Error("Unverified monthly source");
    }
    execFileSync("openssl", ["cms", "-encrypt", "-binary", "-aes256", "-outform", "DER", "-out", "static.dump.cms",
      ".github/backup/backup-cert.pem"], { input: dump, env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH } });
    return;
  }
  if (command === "retain-month") {
    const bytes = (await get(liveKey))!.bytes;
    decode(bytes);
    await inventory(bytes.length);
    return retain("monthly/" + new Date().toISOString().slice(0, 7) + ".bin", bytes, true);
  }
  throw new Error("Unknown checkpoint command");
}

process.umask(0o077);
mkdirSync(folder, { recursive: true, mode: 0o700 });
const scratch = mkdtempSync(path("tmp-"));
try {
  await run(process.argv[2] ?? "");
} catch (error) {
  // Child-process errors can include DSNs, stderr or buffers containing plaintext.
  const message = error instanceof Error ? error.message : "";
  console.error(/^(R2 \d+|R2 safety|Rejected |Missing ETag|Unexpected |Check R2|Use an empty|Expected PostgreSQL|Invalid initial|Restore requires|Database fingerprint|Recovery requires)/.test(message)
    ? message.split("\n")[0] : "Checkpoint failed. Check authentication, integrity, local database and tool versions.");
  process.exitCode = 1;
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
