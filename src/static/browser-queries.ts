import type { Premiere } from "@/lib/premieres";
import type { RegionKey } from "@/domain/coverage";
import type { Season } from "@/domain/season";
import { FORMAT, type Index } from "./format";
import { reader } from "./reader";

export { statsFilter, scopeChannelNames, TREND_BANDS, sideFilter } from "@/lib/programming";

const files = new Map<string, Promise<unknown>>();
function read<T>(path: string): Promise<T> {
  if (!/^\/data\/[0-9a-f]{32}\.json$/.test(path)) throw new Error("Invalid data path");
  if (!files.has(path)) files.set(path, fetch(path).then((response) => {
    if (!response.ok) throw new Error("Missing data file");
    return response.json();
  }));
  return files.get(path)! as Promise<T>;
}

type SeasonIndex = { format: number; covered: number[]; premieres: Record<string, (Omit<Premiere, "startAt"> & { startAt: string })[]> };
const index = await read<Index | SeasonIndex>(document.body.dataset.index!);
if (index.format !== FORMAT) throw new Error("Unknown static data version");
export const getCoveredSeasonOrdinals = async () => index.covered;
export async function getSeasonPremieres(_season: Season, region: RegionKey | null) {
  if (!("premieres" in index)) throw new Error("Missing premiere index");
  return index.premieres[region ?? "all"]!.map((item) => ({ ...item, startAt: new Date(item.startAt) }));
}
const general = "premieres" in index ? null : reader(index, read);
export const {
  getTrackedChannels, getSeasonCoverage, getImportFreshness, coverageDates,
  listSlots, getSlotStripTitles, getSlotDetail, getSchedule, searchTitles, searchBroadcasts,
  getSeasonStats, getRegionalDelay, getPairComparison, getSeasonTrend
} = general ?? {};
