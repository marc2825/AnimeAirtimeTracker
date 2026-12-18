/** Calculations shared by the PostgreSQL and static file readers. */
import { overlapOf, sharedChannelSlugs, type CompareSide } from "@/domain/compare";
import { channelSlugsFor, TRACKED_CHANNELS, type NetworkKey, type RegionKey } from "@/domain/coverage";
import { computeTitlePositions } from "@/domain/slots";
import { seasonOrdinal, seasonsBetween, type Season } from "@/domain/season";
import { channelBreakdown, concurrencyProfile, regionalDelay, seasonTrendFromGroups, weekdayHourEntries, weekdayHourMatrix, type CountUnit, type StatAiring, type TrendGroup } from "@/domain/stats";
import { inTimeBand, TIME_BANDS, type LengthKey, type RerunMode, type TimeBand } from "@/lib/search-params";
import type { AiringFilter, ChannelInfo } from "@/server/queries/common";

type ReadTitles = (ids: number[]) => Promise<{ id: number; slug: string; name: string }[]>;
type ReadAirings = (where: AiringFilter, channels: ChannelInfo[]) => Promise<StatAiring[]>;

/** Conditions shared by every figure on /stats. The time band is judged on the start time (see /about). */
export interface StatsFilter {
  /** null = every tracked channel (useful with a network across regions). */
  region: RegionKey | null;
  rerun: RerunMode;
  band: TimeBand | null;
  network: NetworkKey | null;
  channelSlug: string | null;
  length: LengthKey | null;
}

export function statsFilter(overrides: Partial<StatsFilter> = {}): StatsFilter {
  return { region: "kanto", rerun: "exclude", band: null, network: null, channelSlug: null, length: null, ...overrides };
}

export function toAiringFilter(filter: StatsFilter, extra: Pick<AiringFilter, "season" | "range">): AiringFilter {
  return { ...extra, region: filter.region, network: filter.network, channelSlug: filter.channelSlug, band: filter.band, length: filter.length, rerun: filter.rerun, allKinds: false };
}

/** Concurrency is drawn from the band start to two hours past its end (capped at 29:00), or 18:00–29:00 without a band. */
export function concurrencyWindow(band: TimeBand | null): { fromMinute: number; toMinute: number } {
  if (!band) return { fromMinute: 18 * 60, toMinute: 29 * 60 };
  return { fromMinute: TIME_BANDS[band].from, toMinute: Math.min(29 * 60, TIME_BANDS[band].to + 120) };
}

/**
 * The titles and channels behind each heatmap cell, for the hover panel. Names are stored once and cells
 * point at them by index, so a season on every channel stays small.
 */
export interface HeatmapDetails {
  titles: { name: string; slug: string }[];
  channels: string[];
  /** `weekday * 24 + hourIndex` → [title index, channel index, start minute, airings][] in start order. */
  cells: Record<number, [number, number, number, number][]>;
}

async function heatmapDetails(airings: StatAiring[], channels: ChannelInfo[], readTitles: ReadTitles): Promise<HeatmapDetails> {
  const entries = weekdayHourEntries(airings);
  const titleIds = [...new Set(airings.map((a) => a.titleId))];
  const rows = await readTitles(titleIds);
  const titleIndex = new Map(rows.map((row, index) => [row.id, index]));
  const usedChannels = channels.filter((channel) => airings.some((a) => a.channelId === channel.id));
  const channelIndex = new Map(usedChannels.map((channel, index) => [channel.id, index]));
  const cells: HeatmapDetails["cells"] = {};
  for (const [cell, list] of Object.entries(entries)) {
    cells[Number(cell)] = list.flatMap((entry) => {
      const title = titleIndex.get(entry.titleId);
      const channel = channelIndex.get(entry.channelId);
      return title === undefined || channel === undefined ? [] : [[title, channel, entry.startMinute, entry.airings] as [number, number, number, number]];
    });
  }
  return { titles: rows.map((row) => ({ name: row.name, slug: row.slug })), channels: usedChannels.map((channel) => channel.shortName), cells };
}

export async function seasonStats(season: Season, unit: CountUnit, filter: StatsFilter, channels: ChannelInfo[], loadAirings: ReadAirings, readTitles: ReadTitles) {
  const airings = await loadAirings(toAiringFilter(filter, { season }), channels);
  const heatmap = { ...weekdayHourMatrix(airings, unit), details: await heatmapDetails(airings, channels, readTitles) };
  const byChannel = channelBreakdown(airings).map((row) => ({ ...row, channel: channels.find((c) => c.id === row.channelId)! }));
  // Positions come from airings that start in the band; their full length is drawn, even past the band's end.
  const positions = computeTitlePositions(airings.map((a) => ({ ...a, isRerun: false, deleted: false }))).filter((p) => p.seasonOrdinal === seasonOrdinal(season));
  const window = concurrencyWindow(filter.band);
  const concurrency = concurrencyProfile(
    positions.map((p) => ({ titleId: p.titleId, channelId: p.channelId, weekday: p.weekday, startMinute: p.startMinute, durationMinutes: p.durationMinutes })),
    { bucketMinutes: 15, ...window }
  );
  return {
    heatmap,
    byChannel,
    concurrency,
    positionCount: positions.length,
    titleCount: new Set(airings.map((a) => a.titleId)).size,
    airingCount: airings.length
  };
}

/**
 * Kansai's delay behind Kanto. The band is judged on the Kanto airing (the Kansai airing may fall outside it);
 * network and length apply to both sides; a single channel cannot be compared and is ignored.
 */
export async function delayStats(season: Season, filter: Pick<StatsFilter, "band" | "network" | "length">, channels: ChannelInfo[], loadAirings: ReadAirings, readTitles: ReadTitles) {
  const base = { season, network: filter.network, length: filter.length, rerun: "exclude" as const, allKinds: false };
  const [kantoAll, kansai] = await Promise.all([loadAirings({ ...base, region: "kanto" }, channels), loadAirings({ ...base, region: "kansai" }, channels)]);
  // NHK is receivable in both regions; comparing it with itself would only add zero-delay noise.
  const nhk = new Set(channels.filter((c) => c.slug.startsWith("nhk-")).map((c) => c.id));
  const east = kantoAll.filter((a) => !nhk.has(a.channelId));
  const west = kansai.filter((a) => !nhk.has(a.channelId));
  const band = filter.band;
  const eastInBand = band ? east.filter((a) => inTimeBand(a.animeStartMinute, band)) : east;
  const result = regionalDelay(eastInBand, west);
  // "Kansai only" = titles starting in the band in Kansai that Kanto did not air at all.
  const eastTitles = new Set(east.map((a) => a.titleId));
  const westInBand = band ? west.filter((a) => inTimeBand(a.animeStartMinute, band)) : west;
  const kansaiOnly = new Set(westInBand.filter((a) => !eastTitles.has(a.titleId)).map((a) => a.titleId)).size;
  const titleIds = result.compared.map((c) => c.titleId);
  const titles = await readTitles(titleIds);
  const byId = new Map(titles.map((t) => [t.id, t]));
  return {
    ...result,
    kansaiOnly,
    examples: [...result.compared]
      .sort((a, b) => b.delayMinutes - a.delayMinutes)
      .slice(0, 8)
      .map((c) => ({ ...c, slug: byId.get(c.titleId)?.slug ?? "", name: byId.get(c.titleId)?.name ?? "" }))
  };
}

/** Five ordered start-time groups for the trend (morning and daytime are merged: few titles, and 5 sequential steps stay distinguishable). */
export const TREND_BANDS = [
  { key: "day", label: "5–17時", from: TIME_BANDS.morning.from, to: TIME_BANDS.daytime.to },
  { key: "evening", label: "夕方 17–19時", from: TIME_BANDS.evening.from, to: TIME_BANDS.evening.to },
  { key: "prime", label: "夜 19–23時", from: TIME_BANDS.prime.from, to: TIME_BANDS.prime.to },
  { key: "late", label: "深夜 23–25時", from: TIME_BANDS.late.from, to: TIME_BANDS.late.to },
  { key: "latelate", label: "25時以降", from: TIME_BANDS.latelate.from, to: TIME_BANDS.latelate.to }
] as const;

export function seasonTrend(groups: TrendGroup[], from: Season, to: Season, ordinals: number[]) {
  const trend = seasonTrendFromGroups(groups, TREND_BANDS);
  // Covered seasons without matching airings are zero rows (a real zero); seasons not fetched yet are left out.
  const covered = new Set(ordinals);
  const byOrdinal = new Map(trend.map((row) => [row.seasonOrdinal, row]));
  return seasonsBetween(from, to)
    .filter((season) => covered.has(seasonOrdinal(season)))
    .map(
    (season) =>
      byOrdinal.get(seasonOrdinal(season)) ?? {
        seasonOrdinal: seasonOrdinal(season),
        titles: 0,
        broadcasts: 0,
        newTitles: 0,
        lateNightShare: 0,
        bandTitles: Object.fromEntries(TREND_BANDS.map((group) => [group.key, 0]))
      }
  );
}

/** Channel names in scope, for the scope line under every figure. */
export function scopeChannelNames(filter: Pick<StatsFilter, "region" | "network" | "channelSlug">): string {
  const slugs = filter.channelSlug ? new Set([filter.channelSlug]) : channelSlugsFor(filter.region, filter.network);
  return TRACKED_CHANNELS.filter((c) => !slugs || slugs.has(c.slug))
    .map((c) => c.shortName)
    .join("・");
}

/** The stats filter for one side: a region's channels, or a single channel; first-run airings only. */
export function sideFilter(side: CompareSide): StatsFilter {
  return side.kind === "region" ? statsFilter({ region: side.key }) : statsFilter({ region: null, channelSlug: side.slug });
}

/**
 * Titles both sides aired in the season and the time difference of the same episode (B − A). Channels that
 * both sides receive are left out on both sides: their airings are the same broadcast and would match trivially.
 */
export async function pairComparison(season: Season, a: CompareSide, b: CompareSide, channels: ChannelInfo[], loadAirings: ReadAirings, readTitles: ReadTitles) {
  const shared = new Set(sharedChannelSlugs(a, b));
  const sharedIds = new Set(channels.filter((channel) => shared.has(channel.slug)).map((channel) => channel.id));
  const load = async (side: CompareSide) => (await loadAirings(toAiringFilter(sideFilter(side), { season }), channels)).filter((airing) => !sharedIds.has(airing.channelId));
  const [airingsA, airingsB] = await Promise.all([load(a), load(b)]);
  const result = regionalDelay(airingsA, airingsB);
  // The titles furthest apart in each direction, for the reader to check.
  const ranked = [...result.compared].sort((x, y) => Math.abs(y.delayMinutes) - Math.abs(x.delayMinutes)).slice(0, 8);
  const titles = await readTitles(ranked.map((r) => r.titleId));
  const byId = new Map(titles.map((title) => [title.id, title]));
  return {
    overlap: overlapOf(result),
    buckets: result.buckets,
    sharedChannels: [...shared],
    examples: ranked.flatMap((row) => {
      const title = byId.get(row.titleId);
      return title ? [{ slug: title.slug, name: title.name, delayMinutes: row.delayMinutes, episodes: row.episodes }] : [];
    })
  };
}

/** Resolve channel, or region ∩ network, to channel ids (null = all tracked channels). A channel wins. */
export function resolveChannelIds(channels: ChannelInfo[], filter: Pick<AiringFilter, "region" | "network" | "channelSlug">): number[] | null {
  if (filter.channelSlug) {
    const channel = channels.find((c) => c.slug === filter.channelSlug);
    return channel ? [channel.id] : [];
  }
  const slugs = channelSlugsFor(filter.region ?? null, filter.network ?? null);
  return slugs ? channels.filter((c) => slugs.has(c.slug)).map((c) => c.id) : null;
}
