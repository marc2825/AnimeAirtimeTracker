// Run on a fresh local production build. See docs/operations.md. No external HTTP targets.
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

import pg from "pg";

const require = createRequire(import.meta.url);

// Only instrument the next start process. Count PostgreSQL protocol bytes, including row descriptions.
if (process.send && process.env.CATALOG_PROBE === "1") {
  let queries = 0;
  let bytes = 0;
  const { query, connect } = pg.Client.prototype;
  pg.Client.prototype.connect = function (...args) {
    this.connection.stream.on("data", (chunk) => {
      bytes += chunk.length;
    });
    return connect.apply(this, args);
  };
  pg.Client.prototype.query = function (...args) {
    queries++;
    return query.apply(this, args);
  };
  process.on("message", msg => {
    if (msg !== "measure") return;
    const { user, system } = process.cpuUsage();
    process.send({ cpu: user + system, queries, bytes, rss: process.memoryUsage.rss() });
  });
} else {
  await benchmark();
}

async function benchmark() {
  const db = new URL(process.env.BENCH_DATABASE_URL ?? "file:///");
  if (db.hostname !== "127.0.0.1" || db.search || !["postgres:", "postgresql:"].includes(db.protocol)) {
    throw new Error("Use an isolated local database on 127.0.0.1 without connection parameters.");
  }
  const client = new pg.Client({ connectionString: db.href });
  await client.connect();
  const sample = async (sql, path) => (await client.query(sql)).rows.map(row => path + encodeURIComponent(row.slug));
  const titles = await sample(`SELECT slug FROM "Title" t
    WHERE EXISTS (SELECT 1 FROM "Broadcast" b WHERE b."titleId"=t.id)
    ORDER BY md5(slug) LIMIT 121`, "/titles/");
  const slots = await sample('SELECT slug FROM "Slot" ORDER BY md5(slug) LIMIT 20', "/slots/");
  await client.end();
  if (titles.length < 2) throw new Error("Need at least two titles with broadcasts.");
  const port = 3378;
  const server = fork(require.resolve("next/dist/bin/next"), ["start", "-H", "127.0.0.1", "-p", String(port)], {
    execArgv: ["--import", import.meta.url],
    env: { ...process.env, CATALOG_PROBE: "1", DATABASE_URL: db.href, NEXT_TELEMETRY_DISABLED: "1" },
    silent: true
  });
  server.stderr.pipe(process.stderr);
  const measure = async () => {
    const reply = once(server, "message", { signal: AbortSignal.timeout(30_000) });
    server.send("measure");
    return (await reply)[0];
  };
  const agents = ["Mozilla/5.0", "Applebot/0.1", "Googlebot/2.1", "bingbot/2.0", "Meta-WebIndexer/1.1", "OAI-SearchBot/1.0"];
  const browserOnly = process.argv.includes("--browser-only");
  async function batch(label, paths, ua) {
    const times = [];
    let hits = 0, size = 0;
    const start = await measure();
    for (const [i, path] of paths.entries()) {
      const t = performance.now();
      const response = await fetch("http://127.0.0.1:" + port + path, {
        headers: { "user-agent": ua ?? agents[browserOnly ? 0 : i % agents.length], "accept-encoding": "identity" },
        redirect: "error", signal: AbortSignal.timeout(30000)
      });
      const html = await response.text();
      times.push(performance.now() - t);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
      if (path !== "/api/live" && (!html.includes("application/ld+json") || !html.includes('rel="canonical"'))) {
        throw new Error("Missing metadata on " + path);
      }
      if (response.headers.get("x-nextjs-cache") === "HIT") hits++;
      size += Buffer.byteLength(html);
    }
    await delay(500); // include deferred work in CPU, not in latency
    const end = await measure();
    times.sort((a, b) => a - b);
    const n = times.length;
    console.log(JSON.stringify({
      label, n, hits, cpuMs: (end.cpu - start.cpu) / 1000,
      p50: times[Math.ceil(n * 0.5) - 1], p95: times[Math.ceil(n * 0.95) - 1],
      rssMiB: end.rss / 1048576, queries: end.queries - start.queries, dbBytes: end.bytes - start.bytes, responseBytes: size
    }));
  }
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on("data", data => { if (data.toString().includes("Ready")) resolve(); });
      server.once("exit", () => reject(new Error("Server exited before startup")));
    });
    await batch("first", [titles[0]], agents[0]);
    await batch("warm-up", agents.map(() => titles[0]));
    for (const agent of agents) await batch(agent, Array(20).fill(titles[0]), agent);
    await batch("titles", titles.slice(1));
    await batch("titles-repeat", titles.slice(1));
    if (slots.length) {
      await batch("slots", slots);
      await batch("slots-repeat", slots);
    }
    if (existsSync("app/api/live/route.ts")) {
      await batch("live", ["/api/live"]);
      await batch("live-repeat", Array(20).fill("/api/live"));
    }
  } finally {
    server.kill("SIGTERM");
  }
}
