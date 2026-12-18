import worker from "./worker";

type PreviewEnv = Parameters<typeof worker.fetch>[1] & { PREVIEW_SHA256?: string };

// Only for the staging configuration. Every request, including JSON, goes through this gate.
const preview = {
  async fetch(request: Request, env: PreviewEnv) {
    const headers = { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store" };
    const url = new URL(request.url);
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers });
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (!token || !env.PREVIEW_SHA256 || await fingerprint(token) !== env.PREVIEW_SHA256) {
      return new Response(null, { status: 401, headers });
    }
    // Never forward the credential to the asset service.
    const clean = new Request(url, { method: request.method });
    const asset = await env.ASSETS.fetch(clean);
    const result = asset.status === 404 ? await worker.fetch(clean, env) : asset;
    const response = new Response(request.method === "HEAD" ? null : result.body, result);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }
};

async function fingerprint(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export default preview;
