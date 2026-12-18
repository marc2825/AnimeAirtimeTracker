import { securityHeaders } from "@/lib/security-headers";

/**
 * First path segments that serve extensionless HTML pages. Workers Static Assets sends `text/html` without a
 * charset, so the rules below name UTF-8 explicitly (the pages keep their `<meta charset>` too). The unit test
 * keeps this list equal to the page directories under app/.
 */
export const PAGE_ROUTES = ["/about", "/analysis", "/channels", "/compare", "/privacy", "/schedule", "/search", "/seasons",
  "/slots", "/stats", "/status", "/terms", "/titles"] as const;

const rules = (patterns: readonly string[], headers: readonly string[]) => patterns.flatMap((pattern) => [pattern, ...headers.map((header) => "  " + header)]);

/** The `_headers` file of a static release. Rules only add headers; `/assets/*` keeps the types Cloudflare derives. */
export function staticHeaders(): string {
  const html = ["Content-Type: text/html; charset=utf-8"];
  return [
    ...rules(["/*"], securityHeaders.map(({ key, value }) => `${key}: ${value}`)),
    // The Worker's 404 response copies the headers of the /404 asset.
    ...rules(["/", "/404", ...PAGE_ROUTES.flatMap((route) => [route, route + "/*"])], html),
    ...rules(["/api/live"], ["Content-Type: application/json; charset=utf-8", "Cache-Control: public, max-age=60"]),
    ...rules(["/assets/*"], ["Cache-Control: public, max-age=31536000, immutable"]),
    ...rules(["/data/*"], ["Content-Type: application/json; charset=utf-8", "Cache-Control: public, max-age=31536000, immutable"]),
    ...rules(["/sitemap.xml", "/sitemaps/*"], ["Content-Type: application/xml; charset=utf-8"]),
    ...rules(["/robots.txt"], ["Content-Type: text/plain; charset=utf-8"]),
    ""
  ].join("\n");
}
