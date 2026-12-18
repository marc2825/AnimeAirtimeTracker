import { dbDateToIsoDate, type IsoDate } from "@/domain/time";
import type { ChannelInfo } from "@/server/queries/common";

export interface Premiere {
  titleId: number;
  slug: string;
  name: string;
  /** The earliest first-episode airing in scope. */
  channelSlug: string;
  channelShortName: string;
  startAt: Date;
  animeDate: IsoDate;
  animeWeekday: number;
  animeStartMinute: number;
  /** Other channels in scope that aired the first episode. */
  otherChannels: number;
}

export interface PremiereRow {
  titleId: number;
  slug: string;
  name: string;
  channelId: number;
  startAt: Date;
  animeDate: Date;
  animeWeekday: number;
  animeStartMinute: number;
}

/** One entry per title at its earliest first-episode airing (rows must be ordered by startAt), counting other channels. */
export function groupPremieres(rows: PremiereRow[], channels: Pick<ChannelInfo, "id" | "slug" | "shortName">[]): Premiere[] {
  const byId = new Map(channels.map((c) => [c.id, c]));
  const premieres = new Map<number, Premiere & { channelIds: Set<number> }>();
  for (const row of rows) {
    const existing = premieres.get(row.titleId);
    if (existing) {
      existing.channelIds.add(row.channelId);
      continue;
    }
    const channel = byId.get(row.channelId);
    if (!channel) continue;
    premieres.set(row.titleId, {
      titleId: row.titleId,
      slug: row.slug,
      name: row.name,
      channelSlug: channel.slug,
      channelShortName: channel.shortName,
      startAt: row.startAt,
      animeDate: dbDateToIsoDate(row.animeDate),
      animeWeekday: row.animeWeekday,
      animeStartMinute: row.animeStartMinute,
      otherChannels: 0,
      channelIds: new Set([row.channelId])
    });
  }
  return [...premieres.values()].map(({ channelIds, ...premiere }) => ({ ...premiere, otherChannels: channelIds.size - 1 }));
}
