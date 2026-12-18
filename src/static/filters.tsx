import type { RawSearchParams } from "@/lib/search-params";
import Search from "../../app/search/page";
import Stats from "../../app/stats/page";
import Slots from "../../app/slots/page";
import Schedule from "../../app/schedule/page";
import CompareSlots from "../../app/compare/slots/page";
import CompareChannels from "../../app/compare/channels/page";
import Season from "../../app/seasons/[season]/page";

const views = { "/search": Search, "/stats": Stats, "/slots": Slots, "/schedule": Schedule,
  "/compare/channels": CompareChannels, "/compare/slots": CompareSlots };

export function filteredPage(path: string, query: URLSearchParams) {
  const raw = new Map<string, RawSearchParams[string]>();
  for (const key of new Set(query.keys())) {
    const values = query.getAll(key);
    raw.set(key, values.length === 1 ? values[0] : values);
  }
  const searchParams = Promise.resolve(Object.fromEntries(raw));
  if (path.startsWith("/seasons/")) return <Season params={Promise.resolve({ season: path.slice(9) })} searchParams={searchParams} />;
  const Page = views[path as keyof typeof views];
  return <Page params={Promise.resolve({})} searchParams={searchParams} />;
}
