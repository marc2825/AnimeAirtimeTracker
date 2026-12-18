import type { PrismaClient } from "@/generated/prisma/client";
import { seasonInstantRange, type Season } from "@/domain/season";
import type { CountUnit, StatAiring, TrendGroup } from "@/domain/stats";
import { dbDateToIsoDate } from "@/domain/time";
import { delayStats, seasonStats, seasonTrend, toAiringFilter, type StatsFilter } from "@/lib/programming";
import { datasetCacheProfile } from "../cache";
import { db } from "../db";
import { airingSqlWhere, airingWhere, getTrackedChannels, type AiringFilter, type ChannelInfo } from "./common";
import { getCoveredSeasonOrdinals } from "./status";

export { statsFilter, toAiringFilter, concurrencyWindow, scopeChannelNames, TREND_BANDS, type StatsFilter, type HeatmapDetails } from "@/lib/programming";

const STAT_SELECT = { titleId: true, channelId: true, animeDate: true, animeWeekday: true, animeStartMinute: true, durationMinutes: true, startAt: true, episodeNumber: true } as const;

export async function loadAirings(where: AiringFilter, channels: ChannelInfo[]): Promise<StatAiring[]> {
  const rows = await db().broadcast.findMany({ where: airingWhere(where, channels), select: STAT_SELECT });
  return rows.map((row) => ({ ...row, animeDate: dbDateToIsoDate(row.animeDate) }));
}

export async function readTitles(ids: number[]) {
  return ids.length ? db().title.findMany({ where: { id: { in: ids } }, select: { id: true, slug: true, name: true } }) : [];
}

export async function getSeasonStats(season: Season, unit: CountUnit, filter: StatsFilter) {
  "use cache";
  datasetCacheProfile();
  return seasonStats(season, unit, filter, await getTrackedChannels(), loadAirings, readTitles);
}

export async function getRegionalDelay(season: Season, filter: Pick<StatsFilter, "band" | "network" | "length">) {
  "use cache";
  datasetCacheProfile();
  return delayStats(season, filter, await getTrackedChannels(), loadAirings, readTitles);
}

export async function getSeasonTrend(filter: StatsFilter, from: Season, to: Season) {
  "use cache";
  datasetCacheProfile();
  const channels = await getTrackedChannels();
  const range = { start: seasonInstantRange(from).start, end: seasonInstantRange(to).end };
  return seasonTrend(await trendGroups(toAiringFilter(filter, { range }), channels), from, to, await getCoveredSeasonOrdinals());
}

/**
 * Airings grouped by title, season and start minute, counted in the database: this query spans every covered season,
 * and the groups are ≈ 1/10 of the airings (same airings as `airingWhere`, see common.db.test.ts).
 */
export async function trendGroups(filter: AiringFilter, channels: ChannelInfo[], client: Pick<PrismaClient, "$queryRaw"> = db()): Promise<TrendGroup[]> {
  return client.$queryRaw<TrendGroup[]>`
    SELECT b."titleId" AS "titleId",
      EXTRACT(YEAR FROM b."animeDate")::int * 10 + (EXTRACT(MONTH FROM b."animeDate")::int - 1) / 3 + 1 AS "seasonOrdinal",
      b."animeStartMinute" AS "animeStartMinute", count(*)::int AS count
    FROM "Broadcast" AS b JOIN "Title" AS t ON t.id = b."titleId"
    WHERE ${airingSqlWhere(filter, channels)}
    GROUP BY 1, 2, 3`;
}
