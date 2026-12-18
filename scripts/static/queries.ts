// Only the publisher imports this module. Memoize heavy shared results within one isolated snapshot.
import * as credits from "@/server/queries/credits";
import * as titles from "@/server/queries/titles";
import * as slots from "@/server/queries/slots";
import * as status from "@/server/queries/status";

export * from "@/server/queries/common";
export * from "@/server/queries/compare";
export * from "@/server/queries/seasons";
export * from "@/server/queries/schedule";
export * from "@/server/queries/stats";
export * from "@/server/queries/status";
export * from "@/server/queries/titles";
export * from "@/server/queries/slots";
export * from "@/server/queries/credits";

function once<T>(read: () => Promise<T>) {
  let result: Promise<T> | undefined;
  return () => result ??= read();
}

export const getCreditSummary = once(credits.getCreditSummary);
export const listSlots = once(slots.listSlots);
export const getCoveredSeasonOrdinals = once(status.getCoveredSeasonOrdinals);
export const getDatasetStatus = once(status.getDatasetStatus);
export const getImportFreshness = once(status.getImportFreshness);

// The caller releases each detail after its metadata and body have both been rendered.
export const titleCache = new Map<string, Promise<titles.TitleDetail | null>>();
export const slotCache = new Map<string, Promise<slots.SlotDetail | null>>();
export function getTitleDetail(slug: string) {
  if (!titleCache.has(slug)) titleCache.set(slug, titles.getTitleDetail(slug));
  return titleCache.get(slug)!;
}
export function getSlotDetail(slug: string) {
  if (!slotCache.has(slug)) slotCache.set(slug, slots.getSlotDetail(slug));
  return slotCache.get(slug)!;
}
