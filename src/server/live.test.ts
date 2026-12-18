import { afterEach, expect, it, vi } from "vitest";

import { GET } from "../../app/api/live/route";
import { getAiringWindow } from "./queries/seasons";
import { getImportFreshness } from "./queries/status";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("./queries/seasons", () => ({ getAiringWindow: vi.fn() }));
vi.mock("./queries/status", () => ({ getImportFreshness: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("covers the next anime day across 05:00 JST without a cache key per minute", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-18T04:59:00+09:00"));
  vi.mocked(getImportFreshness).mockResolvedValue({ lastSuccessAt: null });
  const airing = { titleSlug: "8053", titleName: "PSYREN -サイレン-", channelShortName: "MX", channelOrder: 1, isRerun: false };
  vi.mocked(getAiringWindow).mockResolvedValue([
    { ...airing, id: 1, startAt: "2026-11-17T19:29:00Z", endAt: "2026-11-17T19:59:00Z" },
    { ...airing, id: 2, startAt: "2026-11-17T20:00:00Z", endAt: "2026-11-17T20:30:00Z" },
    { ...airing, id: 3, startAt: "2026-11-17T21:59:00Z", endAt: "2026-11-17T22:29:00Z" }
  ]);
  const response = await GET();
  expect(getAiringWindow).toHaveBeenCalledWith("2026-11-16T20:00:00.000Z", "2026-11-17T22:00:00.000Z");
  expect(response.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=300");
  expect(await response.json()).toMatchObject({ lastSuccessAt: null, airings: [{ id: 2 }] });
  vi.advanceTimersByTime(60_000);
  await GET();
  expect(getAiringWindow).toHaveBeenLastCalledWith("2026-11-17T20:00:00.000Z", "2026-11-18T22:00:00.000Z");
});

it("does not cache or expose database failures", async () => {
  vi.mocked(getImportFreshness).mockRejectedValue(new Error("private details"));
  const response = await GET();
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ ok: false });
});
