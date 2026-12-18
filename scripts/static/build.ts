import { compile } from "./package";

if (!process.env.DATABASE_URL || !process.env.SITE_URL) throw new Error("Set DATABASE_URL (isolated local PostgreSQL) and SITE_URL");
const url = new URL(process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search || !/^postgres(ql)?:$/.test(url.protocol)) {
  throw new Error("Static generation requires a local PostgreSQL snapshot");
}
const origin = new URL(process.env.SITE_URL);
if (origin.origin !== process.env.SITE_URL || (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname))) {
  throw new Error("SITE_URL must be an HTTPS origin or a loopback test origin, no trailing slash");
}
// Prisma's pg adapter expects timestamptz values in UTC, including on a JST host.
Object.assign(process.env, { NODE_ENV: "production", PGOPTIONS: "-c timezone=UTC" });
const assets = await compile();
const { generate } = await import(assets.bundle);
try {
  await generate(assets);
} catch (error) {
  if (!(error instanceof Error) || error.message !== "Anime date changed during generation. Retry.") throw error;
  // Start with fresh module caches, a fresh clock and a new database client.
  const fresh = await import(assets.bundle + "?retry");
  await fresh.generate(assets);
}
