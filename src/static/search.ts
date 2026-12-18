import { isAnimeCategory } from "@/domain/coverage";
import { seasonOrdinal } from "@/domain/season";
import { inLength, inTimeBand } from "@/lib/search-params";
import { resolveChannelIds } from "@/lib/programming";
import type { AiringFilter, ChannelInfo } from "@/server/queries/common";
import type { TitleSearchResult, TitleSort } from "@/server/queries/titles";
import type { Group, Groups, Title } from "./format";

export function predicate(channels: ChannelInfo[], titles: Map<number, Title>, filter: AiringFilter, query = "", english = false) {
  const ids = resolveChannelIds(channels, filter);
  const needle = query.toLowerCase();
  const matches = new Set<number>();
  for (const t of titles.values()) {
    if (!filter.allKinds && !isAnimeCategory(t.sourceCategory)) continue;
    if (!needle || [t.name, t.shortName, t.yomi, english ? t.nameEn : null].some((s) => s?.toLowerCase().includes(needle))) matches.add(t.id);
  }
  return (title: number, channel: number, day: number, minute: number, duration: number, rerun: boolean) =>
    matches.has(title) && (!ids || ids.includes(channel)) &&
    (filter.weekday == null || day === filter.weekday) &&
    (!filter.band || inTimeBand(minute, filter.band)) && (!filter.length || inLength(duration, filter.length)) &&
    (filter.rerun === "include" || (filter.rerun === "only") === rerun);
}

export function matchingGroups(groups: Groups, filter: AiringFilter, test: ReturnType<typeof predicate>) {
  const result = new Map<number, Group[]>();
  for (const [key, rows] of Object.entries(groups)) {
    if (filter.season && seasonOrdinal(filter.season) !== +key) continue;
    const selected = rows.filter(([title, channel, day, minute, duration, rerun]) => test(title, channel, day, minute, duration, !!rerun));
    if (selected.length) result.set(+key, selected);
  }
  return result;
}

function mode(counts: Map<number, number>) {
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a - b)[0]!;
}

export function titleResults(selected: Map<number, Group[]>, titles: Map<number, Title>, sort: TitleSort, page: number, pageSize: number): TitleSearchResult {
  const byId = new Map<number, Group[]>();
  for (const groups of selected.values()) for (const row of groups) {
    const list = byId.get(row[0]) ?? [];
    list.push(row);
    byId.set(row[0], list);
  }
  const rows = [...byId].map(([id, list]) => {
    const channels = new Map<number, number>(), positions = new Map<number, number>();
    let first = Infinity, last = -Infinity, airings = 0, hasNew = false;
    for (const [, channel, day, minute, , , count, start, end, fresh] of list) {
      const pos = day * 10000 + minute;
      positions.set(pos, (positions.get(pos) ?? 0) + count);
      channels.set(channel, (channels.get(channel) ?? 0) + count);
      first = Math.min(first, start);
      last = Math.max(last, end);
      airings += count;
      hasNew ||= !!fresh;
    }
    const pos = mode(positions);
    const t = titles.get(id)!;
    return { id, name: t.name, slug: t.slug, firstAt: new Date(first), lastAt: new Date(last), airings, hasNew,
      channelIds: [...channels.keys()].sort((a,b) => a-b), modalChannelId: mode(channels),
      modalWeekday: Math.floor(pos / 10000), modalMinute: pos % 10000 };
  });
  rows.sort((a, b) => {
    const x = titles.get(a.id)!, y = titles.get(b.id)!;
    const delta = sort === "position" ? a.modalWeekday - b.modalWeekday || a.modalMinute - b.modalMinute
      : sort === "first" ? b.firstAt.getTime() - a.firstAt.getTime()
      : sort === "name" ? x.readingOrder - y.readingOrder : b.airings - a.airings;
    return delta || x.nameOrder - y.nameOrder || a.id - b.id;
  });
  return { total: rows.length, rows: rows.slice((page - 1) * pageSize, page * pageSize) };
}
