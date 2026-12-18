import { mkdtemp, readFile, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Release, segment } from "../../scripts/static/files";
import { fromAnimeTime } from "@/domain/time";
import { FORMAT, NEW, RERUN, type Groups, type Index, type Title, type WeekRow } from "./format";
import { reader } from "./reader";
import worker from "./worker";

describe("static publishing", () => {
  it("keeps valid Japanese slugs and rejects path traversal", () => {
    expect(segment("ノイタミナ")).toBe("ノイタミナ");
    expect(segment("+Ultra")).toBe("+Ultra");
    for (const path of ["..", ".", "/a", "%2f", "a?b", "x#y", "x\\y"]) expect(() => segment(path)).toThrow();
  });

  it("keeps the last good release on render/link failure and verifies cached pages and assets", async () => {
    const base = await mkdtemp(join(tmpdir(), "airtime-"));
    const first = new Release(base);
    await first.begin();
    const data = await first.data({ format: FORMAT });
    expect(await first.data({ format: FORMAT })).toBe(data);
    const html = "<html><main>test</main></html>";
    await first.page("/", "a", async () => html);
    await first.finish();
    const active = await readlink(first.current);
    const next = new Release(base);
    await next.begin();
    const render = vi.fn(async () => html);
    await next.page("/", "a", render);
    expect(render).not.toHaveBeenCalled();
    await expect(next.page("/incomplete", "b", async () => '<html><main hidden id="S:1"></main></html>')).rejects.toThrow("Incomplete");
    await next.page("/quote", "c", async () => "<html><main>取得できませんでした</main></html>");
    await expect(next.page("/error", "d", async () => '<html><main role="alert">error</main></html>')).rejects.toThrow("Incomplete");
    await next.write("bad.html", '<a href="https://example.invalid/missing">test</a>');
    vi.stubEnv("SITE_URL", "https://example.invalid");
    try {
      await expect(next.finish()).rejects.toThrow("Broken links");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await readlink(first.current)).toBe(active);
    expect(await readFile(join(first.current, "public/index.html"), "utf8")).toBe(html);
    await next.verifyPrevious();
    await writeFile(first.root + data, "damaged");
    await expect(next.verifyPrevious()).rejects.toThrow("Damaged release");
  });

  it("serves a true 404 and fails health checks closed for old, corrupt or unavailable state", async () => {
    const check = (value: string, status = 200, route = "/api/health") =>
      worker.fetch(new Request("https://example.invalid" + route), { ASSETS: { fetch: async () => new Response(value, { status }) } });
    expect((await check(JSON.stringify({ lastSuccessAt: new Date() }))).status).toBe(200);
    for (const value of ["", "{}", '{"lastSuccessAt":"?"}', '{"lastSuccessAt":"2020-01-01"}', '{"lastSuccessAt":"3000-01-01"}']) {
      expect((await check(value)).status).toBe(503);
    }
    expect((await check("{}", 404)).status).toBe(503);
    const missing = await check("not found", 200, "/titles/0");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("X-Robots-Tag")).toBe("noindex");
  });
});

describe("immutable data reader", () => {
  const index: Index = {
    format: FORMAT, titles: "titles", weeks: { "2026-11-16": "one", "2026-11-23": "two" },
    channels: [{ id: 1, slug: "mx", name: "TOKYO MX", shortName: "MX", area: "KANTO", medium: "TERRESTRIAL", sortOrder: 1, externalId: "19" }],
    groups: "groups", slots: "slots", comparisons: "pairs", strips: "strips", dates: {}, covered: [20264], coverage: {}, lastSuccessAt: null
  };
  const titles: Title[] = [{ id: 2, name: "作品", slug: "2", nameEn: "ABC", known: true, shortName: null, yomi: null, sourceCategory: null, readingOrder: 1, nameOrder: 1 }];
  const t = fromAnimeTime("2026-11-16", 1530).getTime();
  const one: WeekRow[] = [[1, 2, 1, t, t + 1800000, 30, NEW, "UNKNOWN", 1, null, "字幕"]];
  const groups: Groups = { 20264: [
    [2, 1, 0, 1530, 30, 0, 4, t, t + 1000, NEW],
    [2, 1, 0, 1300, 30, 0, 1, t, t, 0],
    [2, 1, 1, 1000, 30, RERUN, 3, t, t, 0]
  ] };
  const filter = { region: "kanto", allKinds: false, rerun: "exclude" } as const;
  function testReader() {
    const files: Record<string, unknown> = { titles, groups, one, two: [] };
    const seen = new Set<string>();
    return { seen, query: reader(index, async <T>(path: string) => { seen.add(path); return files[path] as T; }) };
  }
  it("resolves 25:30 on the previous anime date and only loads the requested week", async () => {
    const { query, seen } = testReader();
    const q = { ...filter, from: "2026-11-16", days: 7, channelSlug: null };
    expect((await query.getSchedule(q)).items[0]).toMatchObject({ animeDate: q.from, animeStartMinute: 1530, subtitle: "字幕", flagNew: true });
    expect((await query.getSchedule(q)).items[0]).not.toHaveProperty("comment");
    expect(seen).toEqual(new Set(["one", "titles"]));
    expect((await query.getSchedule({ ...q, region: "kansai" })).items).toEqual([]);
    expect((await query.getSchedule({ ...q, rerun: "only" })).items).toEqual([]);
  });
  it("uses weighted modes, preserves totals past the last page, and separates English and broadcast queries", async () => {
    const { query, seen } = testReader();
    const results = await query.searchTitles(filter, "abc", "position", 1, 10);
    expect(results.rows[0]).toMatchObject({ airings: 5, modalMinute: 1530, hasNew: true });
    expect(await query.searchTitles(filter, "", "position", 20, 10)).toEqual({ total: 1, rows: [] });
    expect(await query.searchBroadcasts(filter, "abc", "asc", 1, 10)).toEqual({ total: 0, rows: [] });
    expect((await query.searchTitles({ ...filter, rerun: "only" }, "", "name", 1, 10)).rows[0]?.airings).toBe(3);
    expect(seen).toEqual(new Set(["titles", "groups"]));
    expect(() => reader({ ...index, format: 99 } as unknown as Index, async () => { throw new Error(); })).toThrow("version");
  });
});
