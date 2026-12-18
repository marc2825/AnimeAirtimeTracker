import { performance } from "node:perf_hooks";
import pg from "pg";
import { ANALYSIS_SLUGS } from "@/analysis/slugs";
import { latestOrdinal, stripStartOrdinal } from "@/components/slots/SlotCard";
import { isDataStale } from "@/domain/freshness";
import { FIRST_SEASON, REGION_KEYS, TRACKED_CHANNELS } from "@/domain/coverage";
import { currentSeason, seasonId, seasonOrdinal, seasonsBetween, shiftSeason } from "@/domain/season";
import { publishedSeasons } from "@/lib/route-guards";
import { addDays, animeDayRange, currentAnimeDate } from "@/domain/time";
import { securityHeaders } from "@/lib/security-headers";
import { SITEMAP_FILES } from "@/lib/sitemap";
import { db } from "@/server/db";
import { publicRows } from "@/server/static-data";
import { sitemapIndexResponse, sitemapResponse } from "@/server/sitemaps";
import { comparison, FORMAT, type Comparison, type Index } from "@/static/format";
import * as home from "../../app/page";
import * as about from "../../app/about/page";
import * as privacy from "../../app/privacy/page";
import * as terms from "../../app/terms/page";
import * as schedule from "../../app/schedule/page";
import * as slots from "../../app/slots/page";
import * as slot from "../../app/slots/[slug]/page";
import * as title from "../../app/titles/[slug]/page";
import * as channels from "../../app/channels/page";
import * as channel from "../../app/channels/[slug]/page";
import * as seasons from "../../app/seasons/page";
import * as season from "../../app/seasons/[season]/page";
import * as analysis from "../../app/analysis/page";
import * as article from "../../app/analysis/[slug]/page";
import * as compareChannels from "../../app/compare/channels/page";
import * as compareSlots from "../../app/compare/slots/page";
import * as stats from "../../app/stats/page";
import * as search from "../../app/search/page";
import * as status from "../../app/status/page";
import * as notFound from "../../app/not-found";
import { ROBOTS_DISALLOW } from "../../app/robots";
import { documentFor, type Page } from "./document";
import { digest, Release, segment } from "./files";
import type { Assets } from "./package";
import * as q from "./queries";

const fixed = { "/about": about, "/terms": terms, "/privacy": privacy, "/analysis": analysis, "/404": notFound };
const interactive = { "/schedule": schedule, "/slots": slots, "/compare/channels": compareChannels, "/compare/slots": compareSlots, "/stats": stats, "/search": search };

function key(...input: unknown[]) { return digest(JSON.stringify(input)); }

// Bounded batches keep the Prisma pool and peak RSS small, including very long histories.
async function batches<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 5) {
    await Promise.all(items.slice(i, i + 5).map(run));
    if (i % 1000 === 995) console.log("Processed", i + 5);
  }
}

async function publish(client: pg.Client, assets: Assets) {
  const day = currentAnimeDate();
  if (process.env.APP_ENV === "production" && (process.env.STATIC_TEST_OUTPUT === "true" || !process.env.SITE_URL?.startsWith("https://"))) {
    throw new Error("Production requires a public HTTPS origin and a dedicated release directory");
  }
  const release = new Release(process.env.STATIC_TEST_OUTPUT === "true" ? ".artifacts/static-fixture" : "out");
  await release.begin();
  const [dataset, covered, tracked, summaries] = await Promise.all([
    q.getDatasetStatus(), q.getCoveredSeasonOrdinals(), q.getTrackedChannels(), q.listSlots()
  ]);
  if (!dataset.lastSuccessAt || !dataset.totals.broadcasts || !covered.length || !tracked.length) throw new Error("Empty or incomplete snapshot");
  if (process.env.APP_ENV === "production") {
    if (isDataStale(dataset.lastSuccessAt) || dataset.lastSuccessAt > new Date() || dataset.recentRuns[0]?.status !== "SUCCEEDED" || !summaries.length || tracked.length !== TRACKED_CHANNELS.length ||
        await db().importRun.findFirst({ where: { command: "fixtures" }, select: { id: true } })) throw new Error("Unsafe production snapshot");
  }
  const signature = [];
  // Do not depend on mutable timestamps alone. Subtitle repairs, vanished rows, overrides,
  // neighbouring series, slot membership and observed changes can all affect HTML.
  for (const table of ["Broadcast", "BroadcastRevision", "Title", "TitleSubtitle", "Channel", "Slot", "SlotSeason", "SlotMembership", "CoverageWindow"]) {
    const { rows } = await client.query(`SELECT count(*), sum(hashtextextended(t::text, 0)) FROM "${table}" t`);
    signature.push(rows[0]);
  }
  const source = key(assets.version, FORMAT, day, dataset, signature);
  if (source === release.previous?.source) {
    await release.verifyPrevious();
    console.log("Unchanged snapshot. No pages generated.");
    return;
  }
  release.manifest.source = source;
  const render = (route: string, page: Page, inputs: unknown, data: Parameters<typeof documentFor>[3] = {}) =>
    release.page(route, key(assets.version, inputs, data), () => documentFor(page, route, assets, data));
  await release.copyAssets(assets.assets);
  await release.write("_headers", ["/*", ...securityHeaders.map(({ key, value }) => `  ${key}: ${value}`),
    "/api/live", "  Content-Type: application/json; charset=utf-8", "  Cache-Control: public, max-age=60",
    "/assets/*", "  Cache-Control: public, max-age=31536000, immutable",
    "/data/*", "  Cache-Control: public, max-age=31536000, immutable", ""].join("\n"));
  await release.write("robots.txt", ["User-agent: *", "Allow: /", ...ROBOTS_DISALLOW.map((v) => "Disallow: " + v),
    "Disallow: /data/", "", "Sitemap: " + process.env.SITE_URL + "/sitemap.xml", "Host: " + process.env.SITE_URL, ""].join("\n"));
  await release.write("sitemap.xml", await (await sitemapIndexResponse()).text());
  for (const file of SITEMAP_FILES) {
    const response = await sitemapResponse(file);
    if (!response.ok) throw new Error("Sitemap query failed");
    await release.write(`sitemaps/${file}.xml`, await response.text());
  }
  const { titles, weeks, groups } = await publicRows(client);
  const count = [...weeks.values()].reduce((sum, rows) => sum + rows.length, 0);
  const grouped = Object.values(groups).flat().reduce((sum, row) => sum + row[6], 0);
  if (titles.length !== dataset.totals.titles || summaries.length !== dataset.totals.slots || count !== dataset.totals.broadcasts ||
      count !== grouped || tracked.length !== dataset.totals.channels) throw new Error("Inconsistent public index");
  console.log("Public totals", dataset.totals, "weeks", weeks.size);
  const weekPaths: Record<string, string> = {};
  for (const [week, rows] of weeks) weekPaths[week] = await release.data(rows);
  const coverage: Index["coverage"] = {};
  const courList = seasonsBetween(FIRST_SEASON, shiftSeason(currentSeason(), 1));
  for (const cour of courList) {
    const { fraction, coveredUntil } = await q.getSeasonCoverage(cour);
    coverage[seasonOrdinal(cour)] = { fraction, coveredUntil: coveredUntil?.toISOString() ?? null };
  }
  const creditSummary = await q.getCreditSummary();
  const comparisons: Comparison[] = [];
  await batches(summaries, async ({ slug }) => {
    const detail = await q.getSlotDetail(slug);
    if (!detail) throw new Error("Missing slot");
    comparisons.push(comparison(detail));
    await render("/slots/" + segment(slug), slot, [detail, detail.credits && creditSummary]);
    q.slotCache.delete(slug);
  });
  comparisons.sort((a, b) => a.slug.localeCompare(b.slug, "ja"));
  const index: Index = {
    format: FORMAT, channels: tracked, covered, dates: await q.coverageDates(), coverage,
    lastSuccessAt: dataset.lastSuccessAt.toISOString(), weeks: weekPaths,
    titles: await release.data(titles), groups: await release.data(groups), slots: await release.data(summaries),
    comparisons: await release.data(comparisons),
    strips: await release.data(await q.getSlotStripTitles(stripStartOrdinal(latestOrdinal(summaries))))
  };
  const indexPath = await release.data(index);
  await release.write("api/live", JSON.stringify({
    lastSuccessAt: dataset.lastSuccessAt,
    airings: await q.getAiringWindow(animeDayRange(day).start.toISOString(), animeDayRange(addDays(day, 2)).end.toISOString())
  }));
  const today = await q.getSchedule({ from: day, days: 3, region: "kanto", channelSlug: null, rerun: "exclude", allKinds: false });
  // The home panel needs only these fields. Never serialize a full server query result.
  const homePath = await release.data(today.items.map(item => ({
    id: item.id, animeDate: item.animeDate, animeStartMinute: item.animeStartMinute, durationMinutes: item.durationMinutes,
    channelShortName: item.channelShortName, titleName: item.titleName, titleSlug: item.titleSlug,
    episodeNumber: item.episodeNumber, episodeLabel: item.episodeLabel, flagNew: item.flagNew, flagFinal: item.flagFinal
  })));
  for (const [path, page] of Object.entries(fixed)) await render(path, page, null);
  for (const [path, page] of Object.entries(interactive)) await render(path, page, null, { index: indexPath, day });
  const latest = Math.min(covered.at(-1)!, seasonOrdinal(currentSeason()));
  const scheduleKey = [tracked, covered, latest, groups[latest], index.titles];
  await render("/", home, [dataset.totals, dataset.coverage, index.lastSuccessAt, scheduleKey, groups[seasonOrdinal(currentSeason())], index.dates, index.slots, index.strips], { home: homePath, day });
  await render("/status", status, [dataset, day]);
  await render("/seasons", seasons, [covered, currentSeason(), [...await q.getPremiereCounts()]]);
  await render("/channels", channels, scheduleKey);
  for (const slug of ANALYSIS_SLUGS) await render("/analysis/" + segment(slug), article, [index.groups, creditSummary, await q.getDominatedSlots(), await q.getConfidentPredictions(), index.lastSuccessAt, tracked, covered, currentSeason()]);
  for (const row of TRACKED_CHANNELS) {
    const id = tracked.find((c) => c.slug === row.slug)?.id;
    const history = Object.entries(groups).map(([ordinal, rows]) => [ordinal, rows.filter((r) => r[1] === id)]);
    await render("/channels/" + segment(row.slug), channel, [history, latest, covered, tracked, index.lastSuccessAt,
      summaries.filter((slot) => slot.channel?.slug === row.slug), index.titles]);
  }
  // Include the publication boundary in the page input so previously announced
  // later seasons become navigable at rollover even if the underlying rows don't change.
  const seasonPages = publishedSeasons(covered);
  for (const cour of courList) {
    const premieres = await Promise.all([null, ...REGION_KEYS].map(async (region) => [region ?? "all", await q.getSeasonPremieres(cour, region)]));
    const path = await release.data({ format: FORMAT, covered: seasonPages, premieres: Object.fromEntries(premieres) });
    await render("/seasons/" + seasonId(cour), season, null, { index: path });
  }
  await batches(titles, async ({ slug }) => {
    const detail = await q.getTitleDetail(slug);
    if (!detail) throw new Error("Missing title");
    await render("/titles/" + segment(slug), title, { ...detail, asOf: undefined });
    q.titleCache.delete(slug);
  });
  if (currentAnimeDate() !== day) throw new Error("Anime date changed during generation. Retry.");
  await release.finish();
}

export async function generate(assets: Assets) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT pg_try_advisory_lock(727001) AS locked");
    if (!rows[0]?.locked) throw new Error("Ingestion in progress");
    await publish(client, assets);
    console.log("Process seconds", Math.round(performance.now() / 100) / 10, "peak RSS KiB", process.resourceUsage().maxRSS);
  } finally {
    await client.end();
    await db().$disconnect();
  }
}
