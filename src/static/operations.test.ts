import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { healthy, heartbeat, target } from "../../scripts/static/operations";
import { auditListing, issues, plan } from "../../scripts/static/retention";

describe("private bucket configuration", () => {
  const { lock, lifecycle } = plan;
  it("reports all missing prefixes even with a default multipart abort rule", () => {
    expect(issues([], [{ enabled: true }])).toEqual([
      "lock history/", "lock monthly/", "expiry history/", "expiry monthly/", "expiry failed/"
    ]);
    expect(issues(lock.rules, [...lifecycle.rules, { enabled: true }])).toEqual([]);
  });

  it("rejects a global lock, disabled protection, stale durations and transitions", () => {
    expect(issues([...lock.rules, { enabled: true }], lifecycle.rules)).toContain("extra active rules");
    expect(issues(lock.rules.map(r => ({ ...r, enabled: false })), lifecycle.rules)).toContain("lock history/");
    expect(issues(lock.rules, lifecycle.rules.map(r => ({
      ...r, deleteObjectsTransition: { condition: { type: "Age", maxAge: 90 } }, storageClassTransitions: [{}]
    })))).toEqual(["expiry history/", "expiry monthly/", "expiry failed/", "storage class transition"]);
  });

  it("allows a clean initial bucket but detects missing or stale recovery points once live", () => {
    const now = Date.parse("2026-12-18T00:00:00Z");
    const current = { key: "current.v1", size: 128, storage_class: "Standard", last_modified: new Date(now).toISOString() };
    const monthly = { ...current, key: "monthly/2026-12.bin" };
    expect(auditListing([], false)).toMatchObject({ projectedBytes: 0 });
    expect(auditListing([current, monthly], true, now)).toMatchObject({ projectedBytes: 256, monthly: 1 });
    expect(() => auditListing([current], true, now)).toThrow("monthly");
    expect(() => auditListing([current, monthly], true, now + 49 * 3600000)).toThrow("stale");
    expect(() => auditListing([current, { ...monthly, last_modified: "2026-11-01" }], true, now)).toThrow("monthly");
    expect(() => auditListing([{ ...current, size: -1 }], false)).toThrow("size");
    expect(() => auditListing(Array(1000).fill(current), false)).toThrow("listing");
  });

  it("keeps locked probes in the size and expiry checks without counting them as recovery points", () => {
    const now = Date.parse("2026-12-18T00:00:00Z");
    const current = { key: "current.v1", size: 128, storage_class: "Standard", last_modified: new Date(now).toISOString() };
    const probe = { ...current, key: "monthly/probe-" + crypto.randomUUID() + ".txt", size: 36 };
    const months = ["09","10","11","12"].map(month => ({ ...current, key: "monthly/2026-" + month + ".bin" }));
    expect(auditListing([current, ...months, probe], true, now)).toEqual({
      history: 0, monthly: 4, failed: 0, probes: 1, projectedBytes: 676
    });
    expect(() => auditListing([current, probe], true, now)).toThrow("monthly");
    expect(() => auditListing([probe], false, now + 94 * 86400000)).toThrow("lifecycle");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(auditListing([...months, { ...probe, size: 128 }], false, now).monthly).toBe(5);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("generation count"));
    warn.mockRestore();
  });
});

describe("production deployment and monitoring", () => {
  const worker = "anime-airtime-tracker";
  const origin = "https://anime-airtime-tracker.test.workers.dev";
  const bucket = "anime-airtime-tracker-production";
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps the former public hostname on a path-preserving static 301", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(config.framework).toBeNull();
    expect(config.outputDirectory).toBe("redirect-output");
    const oldHost = [{ type: "host", value: "anime-airtime-tracker.vercel.app" }];
    const destination = "https://anime-airtime-tracker.marckono2825-033.workers.dev/";
    // Vercel matches sources strictly, so the catch-all misses a trailing slash. The former Next.js site
    // redirected /x/ to /x; strip it here in the same single hop, before the catch-all.
    expect(config.redirects).toEqual([
      { source: "/", has: oldHost, destination, statusCode: 301 },
      { source: "/:path+/", has: oldHost, destination: destination + ":path+", statusCode: 301 },
      { source: "/:path*", has: oldHost, destination: destination + ":path*", statusCode: 301 }
    ]);
  });

  it("blocks a different project, preview, origin mismatch or staging bucket before object access", () => {
    expect(() => target(worker, origin, bucket)).not.toThrow();
    expect(() => target(worker, origin, bucket + "-recovery-20261218")).not.toThrow();
    expect(() => target("other", origin, bucket)).toThrow();
    expect(() => target(worker + "-preview", origin, bucket)).toThrow();
    expect(() => target(worker, origin + ".example.org", bucket)).toThrow();
    expect(() => target(worker, origin, worker + "-staging")).toThrow();
  });

  it("requires a successful health response from the expected publication", async () => {
    const now = Date.now();
    const lastSuccessAt = new Date(now).toISOString();
    const data = { ok: true, lastSuccessAt, staleAfterHours: 48 };
    const headers = { "X-Airtime-Worker": "1" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(data, { headers })));
    expect(await healthy(origin, lastSuccessAt, now)).toBe(true);
    expect(await healthy(origin, "different", now)).toBe(false);
    expect(await healthy(origin, undefined, now + 49 * 3600000)).toBe(false);
    expect(await healthy(origin, undefined, now - 1)).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(data)));
    expect(await healthy(origin, undefined, now)).toBe(false);
  });

  it("sends no payload, follows no redirect and never includes the notification URL in an error", async () => {
    const url = "https://hc-ping.com/" + crypto.randomUUID();
    const send = vi.fn(async () => new Response("OK"));
    vi.stubGlobal("fetch", send);
    await expect(heartbeat(url + "?other", "success")).rejects.toThrow("configuration");
    expect(send).not.toHaveBeenCalled();
    await heartbeat(url, "failure");
    await heartbeat(url, "success");
    expect(send).toHaveBeenCalledWith(url + "/fail", { method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    expect(send).toHaveBeenCalledWith(url, expect.anything());
    send.mockRejectedValueOnce(new Error(url));
    await expect(heartbeat(url, "failure")).rejects.toThrow(/^External monitor did not acknowledge the signal$/);
    send.mockResolvedValueOnce(new Response("OK", { status: 302 }));
    await expect(heartbeat(url, "success")).rejects.toThrow("acknowledge");
  });
});
