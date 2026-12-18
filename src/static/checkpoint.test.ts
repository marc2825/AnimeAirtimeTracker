import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { advance, type Proof } from "../../scripts/static/evidence";
import { budget } from "../../scripts/static/retention";
import preview from "./preview";

const previous: Proof = { generation: 4, parent: "earlier", evidence: {
  run: 130, revision: 60, cursor: 1000, runs: "log", revisions: "log",
  counts: { ImportRun: 130, BroadcastRevision: 59, Broadcast: 80, _prisma_migrations: 4 }, fingerprints: { Broadcast: "current" }
} };
const next: Proof = { generation: 5, parent: "current", evidence: {
  ...previous.evidence, run: 131, counts: { ...previous.evidence.counts, Broadcast: 75, ImportRun: 131 },
  fingerprints: { Broadcast: "corrected" }
} };

describe("checkpoint safeguards", () => {
  it("T5 rejects an old dump even with a fresh ETag, new generation and parent hash", () => {
    for (const change of [{ run: 129 }, { revision: 59 }, { cursor: 999 }, { run: 130 },
      { counts: { ...next.evidence.counts, ImportRun: 129 } }, { counts: { ...next.evidence.counts, BroadcastRevision: 58 } }]) {
      expect(() => advance(previous, { ...next, evidence: { ...next.evidence, ...change } }, "current")).toThrow("Rejected");
    }
    expect(() => advance(previous, previous, "current")).toThrow("Rejected");
    expect(() => advance(previous, next, "other")).toThrow("Rejected");
    expect(() => advance(previous, next, "current")).not.toThrow();
  });

  it("warns about generation count and limits age and projected usage including the failed prefix", () => {
    const item = { Key: "history/a", LastModified: new Date().toISOString(), Size: 10 };
    expect(budget([item], 20)).toMatchObject({ projectedBytes: 30, history: 1 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(budget(Array(48).fill(item), 0).history).toBe(48);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("generation count"));
    warn.mockRestore();
    expect(() => budget([{ ...item, Key: "failed/x", LastModified: "2000-01-01" }], 0)).toThrow("lifecycle");
    expect(() => budget([item], 9000000000)).toThrow("limit");
  });

  it("fails closed before any asset request and strips credentials and public caching", async () => {
    const fetch = vi.fn<(req: Request) => Promise<Response>>(async () => new Response("ok", { headers: { "Cache-Control": "public" } }));
    const token = "a".repeat(64);
    const env = { ASSETS: { fetch }, PREVIEW_SHA256: createHash("sha256").update(token).digest("hex") };
    const request = new Request("https://example.invalid/data/test", { headers: { Authorization: "Bearer " + token } });
    expect((await preview.fetch(request, { ASSETS: env.ASSETS })).status).toBe(401);
    expect((await preview.fetch(new Request(request.url), env)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    const response = await preview.fetch(request, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(fetch.mock.calls[0]![0].headers.has("Authorization")).toBe(false);
    const config = JSON.parse(readFileSync("wrangler.preview.jsonc", "utf8"));
    expect(config).toMatchObject({ preview_urls: false, main: "src/static/preview.ts", assets: { run_worker_first: true } });
    expect(config.name).toBeUndefined();
  });
});
