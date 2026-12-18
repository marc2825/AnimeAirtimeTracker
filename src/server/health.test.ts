import { afterEach, expect, it, vi } from "vitest";

import { GET } from "../../app/api/health/route";
import { getImportFreshness } from "./queries/status";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("./queries/status", () => ({ getImportFreshness: vi.fn() }));

const readStatus = vi.mocked(getImportFreshness, { partial: true });

afterEach(() => {
  vi.useRealTimers();
  readStatus.mockReset();
});

it("rechecks the age of the same cached import on each health request", async () => {
  const lastSuccessAt = new Date("2026-11-20T12:00:00Z");
  readStatus.mockResolvedValue({ lastSuccessAt });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-22T12:00:00Z"));

  expect((await GET()).status).toBe(200);
  vi.advanceTimersByTime(1_000);
  const response = await GET();
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ ok: false, lastSuccessAt: lastSuccessAt.toISOString(), staleAfterHours: 48 });
});

it("reports a missing import or a failed status read as unhealthy", async () => {
  readStatus.mockResolvedValueOnce({ lastSuccessAt: null });
  expect((await GET()).status).toBe(503);

  readStatus.mockRejectedValueOnce(new Error("private details"));
  const response = await GET();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ ok: false, error: "database unavailable" });
});
