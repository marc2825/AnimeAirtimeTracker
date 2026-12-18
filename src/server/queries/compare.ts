import type { CompareSide } from "@/domain/compare";
import type { Season } from "@/domain/season";
import { pairComparison } from "@/lib/programming";
import { datasetCacheProfile } from "../cache";
import { getTrackedChannels } from "./common";
import { loadAirings, readTitles } from "./stats";

export { sideFilter } from "@/lib/programming";

export async function getPairComparison(season: Season, a: CompareSide, b: CompareSide) {
  "use cache";
  datasetCacheProfile();
  return pairComparison(season, a, b, await getTrackedChannels(), loadAirings, readTitles);
}
