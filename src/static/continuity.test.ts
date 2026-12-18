import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inventory, put, quarantine, retain, retainMonth } from "../../scripts/static/r2";
import { compare } from "../../scripts/static/reconcile";
import { auditListing } from "../../scripts/static/retention";

describe("recovery after repeated failed imports", () => {
  beforeEach(() => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "0".repeat(32));
    vi.stubEnv("SNAPSHOT_BUCKET", "test");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it.each([10, 20])("keeps the last good version and permits publication after %i failures", async failures => {
    const files = new Map([["current.v1", "good"], ["site.v1", "live"]]);
    const last = new Date(Date.now() - 7.5 * 86400000).toISOString();
    vi.stubGlobal("fetch", async (req: Request) => {
      const url = new URL(req.url);
      if (url.searchParams.has("list-type")) {
        const rows = [...files].map(([key, body]) =>
          `<Contents><Key>${key}</Key><Size>${body.length}</Size><LastModified>${last}</LastModified></Contents>`);
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>${rows.length}</KeyCount>${rows.join("")}</ListBucketResult>`);
      }
      const key = url.pathname.slice("/test/".length);
      if (req.method === "HEAD") return new Response(null, { status: files.has(key) ? 200 : 404 });
      expect(req.method).toBe("PUT");
      if (files.has(key)) expect(req.headers.get("If-Match")).toBe('"old"');
      else expect(req.headers.get("If-None-Match")).toBe("*");
      files.set(key, await req.text());
      return new Response(null);
    });
    for (let n = 0; n < failures; n++) await quarantine(Buffer.from("failure-" + n));
    expect(files.get("current.v1")).toBe("good");
    expect(files.get("site.v1")).toBe("live");
    expect((await inventory()).failed).toBe(10);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("failed/"));
    // Older deployments may already have stored more than today's cap.
    const rows = Array.from({ length: failures }, (_, i) => ({
      key: "failed/" + i, size: 100, storage_class: "Standard", last_modified: last
    }));
    expect(auditListing(rows, false).failed).toBe(failures);
    const fresh = (key: string) => ({ ...rows[0]!, key, last_modified: new Date().toISOString() });
    expect(auditListing([...rows, fresh("current.v1"), fresh("monthly/2026-12.bin")], true).failed).toBe(failures);
    for (const row of rows.slice(10)) files.set(row.key, "older");
    expect((await inventory(100)).failed).toBe(failures);
    await retain("history/previous", Buffer.from("good"));
    await put("current.v1", Buffer.from("new"), '"old"');
    await inventory(100);
    await put("site.v1", Buffer.from("published"), '"old"');
    expect(files.get("history/previous")).toBe("good");
    expect(files.get("current.v1")).toBe("new");
    expect(files.get("site.v1")).toBe("published");
    await expect(inventory(9_000_000_000)).rejects.toThrow("limit");
  });

  it.each([200, 409, 412])("uses a verified local copy with a conditional monthly write (%i)", async status => {
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      requests.push(req);
      if (requests.length === 1) return new Response(null, { status: 404 });
      if (requests.length === 2) return new Response("<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>0</KeyCount></ListBucketResult>");
      if (requests.length === 3) return new Response(null, { status });
      return new Response(null);
    });
    await retainMonth("monthly/2026-12.bin", () => Buffer.from("verified"));
    expect(requests.map(r => r.method)).toEqual(["HEAD", "GET", "PUT", ...(status === 200 ? [] : ["HEAD"])]);
    expect(requests[1]!.url).toContain("list-type=2");
    expect(requests[2]!.headers.get("If-None-Match")).toBe("*");
    expect(await requests[2]!.text()).toBe("verified");
  });

  it("never reads current or the local snapshot for an existing month, and propagates transport failures", async () => {
    const source = vi.fn(() => Buffer.from("verified"));
    const send = vi.fn<(request: Request) => Promise<Response>>(async () => new Response(null));
    vi.stubGlobal("fetch", send);
    await retainMonth("monthly/2026-12.bin", source);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0].method).toBe("HEAD");
    expect(source).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error("connection lost"));
    await expect(retainMonth("monthly/2026-12.bin", source)).rejects.toThrow("connection lost");
    expect(source).not.toHaveBeenCalled();
  });
});

it("publishes before any optional catch-up and reports failures before quarantining", () => {
  const workflow = readFileSync(".github/workflows/ingest.yml", "utf8").split("\n  static:")[1]!;
  const order = ["state.ts push", "npm run static:build", "wrangler deploy --name", "operations.ts published",
    "state.ts save-site", "static/catchup.ts", "state.ts resume", "npm run ingest -- recent",
    "id: recent_pack", "id: recent_push", "::error::Update published", "operations.ts heartbeat", "state.ts quarantine"];
  let pos = -1;
  for (const step of order) {
    const next = workflow.indexOf(step);
    expect(next, step).toBeGreaterThan(pos);
    pos = next;
  }
  const after = workflow.slice(workflow.indexOf("static/catchup.ts"));
  expect(after).not.toMatch(/static:build|wrangler deploy|state.ts save-site|continue-on-error/);
  expect(after).toContain("failure() && steps.failed_pack.outcome == 'success'");
  expect(after).toContain("RESULT: ${{ job.status }}");
});

it("matches observations once across forks regardless of local IDs and reports broken chains", () => {
  const row = (id: number, hash: string, broken = false) => ({ id, hash, broken });
  expect(compare([row(1, "a"), row(2, "a"), row(3, "b")],
    [row(42, "a"), row(3, "c", true), row(4, "c")])).toEqual({
    onlyA: [2, 3], onlyB: [3, 4], repeatsA: [2], repeatsB: [4], brokenA: [], brokenB: [3]
  });
});
