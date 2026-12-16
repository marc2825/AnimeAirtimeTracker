import { cacheLife, cacheTag } from "next/cache";

/** Apply the shared profile from next.config.ts and tag each cached dataset read. */
export function datasetCacheProfile(): void {
  cacheLife("dataset");
  cacheTag("dataset");
}
