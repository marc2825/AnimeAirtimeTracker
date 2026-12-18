import { dataAgeHours, isDataStale, STALE_AFTER_HOURS } from "@/domain/freshness";

interface Env { ASSETS: { fetch(request: Request): Promise<Response> } }

// Matching static assets bypass this script, including HTML bots and /api/live.
const worker = {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const headers = { "Cache-Control": "no-store", "X-Airtime-Worker": "1" };
    if (url.pathname === "/api/health") {
      try {
        const response = await env.ASSETS.fetch(new Request(new URL("/api/live", url)));
        if (!response.ok) throw new Error("Missing snapshot");
        const { lastSuccessAt } = await response.json() as { lastSuccessAt: string | null };
        const date = lastSuccessAt ? new Date(lastSuccessAt) : null;
        const age = dataAgeHours(date);
        const ok = age !== null && Number.isFinite(age) && age >= 0 && !isDataStale(date);
        return Response.json({ ok, lastSuccessAt, ageHours: age === null ? null : Math.round(age * 10) / 10, staleAfterHours: STALE_AFTER_HOURS },
          { status: ok ? 200 : 503, headers });
      } catch {
        return Response.json({ ok: false, error: "snapshot unavailable" }, { status: 503, headers });
      }
    }
    const page = await env.ASSETS.fetch(new Request(new URL("/404", url)));
    const safe = new Headers(page.headers);
    safe.set("X-Airtime-Worker", "1");
    safe.set("X-Robots-Tag", "noindex");
    return new Response(request.method === "HEAD" ? null : page.body, { status: 404, headers: safe });
  }
};
export default worker;
