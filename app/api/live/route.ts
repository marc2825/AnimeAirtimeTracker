import { connection } from "next/server";

import { animeDayRange, currentAnimeDate } from "@/domain/time";
import { getAiringWindow } from "@/server/queries/seasons";
import { getImportFreshness } from "@/server/queries/status";

const HOUR = 3_600_000;

/** One public snapshot shared by all pages. No cookies, search parameters or private job details. */
export async function GET() {
  await connection();
  const now = Date.now();
  const day = animeDayRange(currentAnimeDate(new Date(now)));
  try {
    // One cache key per anime day. Overlap 05:00 so a cached response still covers the next client refresh.
    const [{ lastSuccessAt }, window] = await Promise.all([
      getImportFreshness(),
      getAiringWindow(day.start.toISOString(), new Date(day.end.getTime() + 2 * HOUR).toISOString())
    ]);
    const airings = window.filter((a) => Date.parse(a.endAt) > now && Date.parse(a.startAt) < now + 2 * HOUR);
    return Response.json(
      { lastSuccessAt, airings },
      { headers: { "Cache-Control": "public, max-age=60, s-maxage=300" } }
    );
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
