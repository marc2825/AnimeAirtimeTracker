import { afterEach, describe, expect, it, vi } from "vitest";
import { receipt, recentMonth } from "../../scripts/static/monthly";

const repo = "owner/repo";
const period = new Date().toISOString().slice(0, 7);
const day = 86400000;
const item = {
  name: "static-monthly-" + period, id: 12, size_in_bytes: 4096, expired: false, digest: "sha256:" + "a".repeat(64),
  created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 89 * day).toISOString(),
  workflow_run: { head_branch: "main", id: 32 }
};
function github(artifacts: unknown[], event = "schedule") {
  vi.stubEnv("GITHUB_REPOSITORY", repo);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/runs/") ?
    { event, head_repository: { full_name: repo }, head_branch: "main", path: ".github/workflows/ingest.yml" } : { artifacts })));
}

describe("independent monthly backups", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it("keeps retrying when missing, expired, untrusted, partial or without a digest", async () => {
    github([]);
    expect(await receipt(period)).toBeUndefined();
    github([{ ...item, expired: true }, { ...item, size_in_bytes: 0 }, { ...item, digest: null }]);
    expect(await receipt(period)).toBeUndefined();
    github([item], "pull_request");
    expect(await receipt(period)).toBeUndefined();
  });

  it("accepts scheduled and manual runs and checks the exact upload receipt", async () => {
    github([item]);
    expect(await recentMonth()).toEqual(period);
    github([item], "workflow_dispatch");
    vi.stubEnv("ARTIFACT_ID", "12");
    vi.stubEnv("ARTIFACT_DIGEST", item.digest.slice(7));
    vi.stubEnv("GITHUB_RUN_ID", "32");
    expect(await receipt(period, true)).toEqual(item);
    vi.stubEnv("ARTIFACT_DIGEST", "b".repeat(64));
    expect(await receipt(period, true)).toBeUndefined();
  });

  it("alerts after 35 days even if GitHub still lists an archive", async () => {
    github([{ ...item, created_at: new Date(Date.now() - 36 * day).toISOString() }]);
    await expect(recentMonth()).rejects.toThrow("35 days");
  });
});
