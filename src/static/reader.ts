import type { CompareSide } from "@/domain/compare";
import { seasonDateRange, seasonFromOrdinal, seasonOrdinal, type Season } from "@/domain/season";
import type { CountUnit, TrendGroup } from "@/domain/stats";
import { addDays, animeWeekStart, toAnimeTime } from "@/domain/time";
import { delayStats, pairComparison, seasonStats, seasonTrend, type StatsFilter } from "@/lib/programming";
import type { AiringFilter } from "@/server/queries/common";
import type { ScheduleQuery } from "@/server/queries/schedule";
import type { StripTitles } from "@/server/queries/slots";
import type { TitleSort } from "@/server/queries/titles";
import { FINAL, FORMAT, NEW, NOTE, RERUN, type Comparison, type Groups, type Index, type SlotIndex, type Title, type WeekRow } from "./format";
import { matchingGroups, predicate, titleResults } from "./search";

/** One immutable index per document. The loader is shared by browser and offline comparison tests. */
export function reader(index: Index, read: <T>(path: string) => Promise<T>) {
  if (index.format !== FORMAT) throw new Error("Unknown static data version");
  const { channels } = index;
  const titles = () => read<Title[]>(index.titles).then((rows) => new Map(rows.map((t) => [t.id, t])));
  const readTitles = async (ids: number[]) => {
    const map = await titles();
    return ids.map((id) => map.get(id)!);
  };
  async function rowsFor(first: string, last: string, filter: AiringFilter, query = "") {
    const files: Promise<WeekRow[]>[] = [];
    for (let week = animeWeekStart(first); week <= last; week = addDays(week, 7)) {
      const path = index.weeks[week];
      if (path) files.push(read<WeekRow[]>(path));
    }
    const [weeks, map] = await Promise.all([Promise.all(files), titles()]);
    const test = predicate(channels, map, filter, query);
    const result = [];
    for (const rows of weeks) for (const [id, titleId, channelId, start, end, durationMinutes, flags, rerunBasis, episodeNumber, episodeLabel, subtitle, comment] of rows) {
      const startAt = new Date(start);
      const { animeDate, weekday, animeMinute } = toAnimeTime(startAt);
      const isRerun = !!(flags & RERUN);
      if (animeDate < first || animeDate > last || !test(titleId, channelId, weekday, animeMinute, durationMinutes, isRerun)) continue;
      const t = map.get(titleId)!;
      const c = channels.find((channel) => channel.id === channelId)!;
      result.push({ id, titleId, channelId, titleSlug: t.slug, titleName: t.name, titleKnown: t.known, channelSlug: c.slug, channelShortName: c.shortName,
        startAt, endAt: new Date(end), animeDate, animeWeekday: weekday, animeStartMinute: animeMinute, durationMinutes, episodeNumber, episodeLabel, subtitle,
        flagNew: !!(flags & NEW), flagFinal: !!(flags & FINAL), flagNote: !!(flags & NOTE), isRerun, rerunBasis, comment });
    }
    return result;
  }
  const loadAirings = (filter: AiringFilter, query = "") => {
    const { first, last } = seasonDateRange(filter.season!);
    return rowsFor(first, last, filter, query);
  };
  const statsRows = (filter: AiringFilter) => loadAirings(filter);
  async function select(filter: AiringFilter, query = "", english = false) {
    const [map, groups] = await Promise.all([titles(), read<Groups>(index.groups)]);
    return matchingGroups(groups, filter, predicate(channels, map, filter, query, english));
  }
  return {
    getTrackedChannels: async () => channels,
    getCoveredSeasonOrdinals: async () => index.covered,
    getSeasonCoverage: async (season: Season) => {
      const entry = index.coverage[seasonOrdinal(season)];
      return { fraction: entry?.fraction ?? 0, coveredUntil: entry?.coveredUntil ? new Date(entry.coveredUntil) : null };
    },
    getImportFreshness: async () => ({ lastSuccessAt: index.lastSuccessAt ? new Date(index.lastSuccessAt) : null }),
    coverageDates: async () => index.dates,
    listSlots: () => read<SlotIndex>(index.slots),
    getSlotStripTitles: () => read<StripTitles>(index.strips),
    getSlotDetail: async (slug: string) => (await read<Comparison[]>(index.comparisons)).find((s) => s.slug === slug) ?? null,
    async getSchedule(q: ScheduleQuery) {
      const items = await rowsFor(q.from, addDays(q.from, q.days - 1), q);
      return { items, channels };
    },
    async searchTitles(filter: AiringFilter, query: string, sort: TitleSort, page: number, size: number) {
      return titleResults(await select(filter, query, true), await titles(), sort, page, size);
    },
    async searchBroadcasts(filter: AiringFilter, query: string, order: "asc" | "desc", page: number, size: number) {
      // Count with the aggregate index. Only open weeks in seasons that intersect this page.
      const selected = await select(filter, query);
      let total = 0;
      const offset = (page - 1) * size;
      const rows = [];
      const sign = order === "asc" ? 1 : -1;
      for (const ordinal of [...selected.keys()].sort((a, b) => sign * (a - b))) {
        const start = total;
        total += selected.get(ordinal)!.reduce((n, row) => n + row[6], 0);
        if (total <= offset || start >= offset + size) continue;
        const seasonRows = await loadAirings({ ...filter, season: seasonFromOrdinal(ordinal) }, query);
        seasonRows.sort((a, b) => sign * (a.startAt.getTime() - b.startAt.getTime()) || a.id - b.id);
        rows.push(...seasonRows.slice(Math.max(0, offset - start), offset + size - start));
      }
      return { total, rows };
    },
    getSeasonStats: (season: Season, unit: CountUnit, filter: StatsFilter) => seasonStats(season, unit, filter, channels, statsRows, readTitles),
    getRegionalDelay: (season: Season, filter: StatsFilter) => delayStats(season, filter, channels, statsRows, readTitles),
    getPairComparison: (season: Season, a: CompareSide, b: CompareSide) => pairComparison(season, a, b, channels, statsRows, readTitles),
    async getSeasonTrend(filter: StatsFilter, from: Season, to: Season) {
      const all = await select({ ...filter, allKinds: false });
      const groups: TrendGroup[] = [];
      for (const [ordinal, rows] of all) {
        if (ordinal < seasonOrdinal(from) || ordinal > seasonOrdinal(to)) continue;
        for (const [titleId, , , animeStartMinute, , , count] of rows) groups.push({ titleId, seasonOrdinal: ordinal, animeStartMinute, count });
      }
      return seasonTrend(groups, from, to, index.covered);
    }
  };
}
