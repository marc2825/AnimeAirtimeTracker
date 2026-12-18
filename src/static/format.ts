import type { ChannelInfo } from "@/server/queries/common";
import type { SlotDetail, SlotListItem } from "@/server/queries/slots";

export const FORMAT = 1;

export interface Title {
  id: number;
  slug: string;
  name: string;
  shortName: string | null;
  yomi: string | null;
  nameEn: string | null;
  sourceCategory: number | null;
  known: boolean;
  // Preserve the source database's collation, including ties.
  nameOrder: number;
  readingOrder: number;
}

export type WeekRow = [
  id: number, title: number, channel: number, start: number, end: number, duration: number,
  flags: number, basis: string, number: number | null, label: string | null, subtitle: string | null, comment: string | null
];
export const NEW = 1, FINAL = 2, NOTE = 4, RERUN = 8;

// Never combine groups across a filter boundary. Weighted counts preserve SQL MODE and first/last.
export type Group = [
  title: number, channel: number, day: number, minute: number, duration: number,
  rerun: number, count: number, first: number, last: number, hasNew: number
];
export type Groups = Record<number, Group[]>;

export type Comparison = Pick<SlotDetail, "slug" | "name" | "kind" | "channel" | "latest" | "titleCount"> & {
  timeline: { ordinal: number; position: SlotDetail["timeline"][number]["position"]; moved: boolean; titles: { length: number } }[];
};
export interface Index {
  format: typeof FORMAT;
  channels: ChannelInfo[];
  covered: number[];
  dates: { min?: string; max?: string };
  lastSuccessAt: string | null;
  coverage: Record<number, { fraction: number; coveredUntil: string | null }>;
  titles: string;
  groups: string;
  weeks: Record<string, string>;
  slots: string;
  comparisons: string;
  strips: string;
}

export function comparison(slot: SlotDetail): Comparison {
  const { slug, name, kind, channel, latest, titleCount } = slot;
  return { slug, name, kind, channel, latest, titleCount,
    timeline: slot.timeline.map(({ ordinal, position, moved, titles }) => ({ ordinal, position, moved, titles: { length: titles.length } })) };
}

export type SlotIndex = SlotListItem[];
