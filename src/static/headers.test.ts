import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PAGE_ROUTES, staticHeaders } from "./headers";

/** `_headers` as { pattern: header lines }. */
function parse(text: string) {
  const blocks: Record<string, string[]> = {};
  let current = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("  ")) blocks[current]!.push(line.trim());
    else blocks[(current = line)] = [];
  }
  return blocks;
}

const hasPage = (dir: string): boolean =>
  readdirSync(dir, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? hasPage(join(dir, entry.name)) : entry.name === "page.tsx");

describe("static _headers", () => {
  const blocks = parse(staticHeaders());

  it("covers every page directory under app/ and nothing else", () => {
    const pages = readdirSync("app", { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && hasPage(join("app", entry.name)))
      .map((entry) => "/" + entry.name).sort();
    expect([...PAGE_ROUTES].sort()).toEqual(pages);
  });

  it("sends UTF-8 for pages, the 404 page, data, sitemaps and robots.txt", () => {
    const html = "Content-Type: text/html; charset=utf-8";
    for (const pattern of ["/", "/404", ...PAGE_ROUTES.flatMap((route) => [route, route + "/*"])]) {
      expect(blocks[pattern], pattern).toEqual([html]);
    }
    expect(blocks["/data/*"]).toContain("Content-Type: application/json; charset=utf-8");
    expect(blocks["/api/live"]).toContain("Content-Type: application/json; charset=utf-8");
    expect(blocks["/sitemap.xml"]).toEqual(["Content-Type: application/xml; charset=utf-8"]);
    expect(blocks["/sitemaps/*"]).toEqual(["Content-Type: application/xml; charset=utf-8"]);
    expect(blocks["/robots.txt"]).toEqual(["Content-Type: text/plain; charset=utf-8"]);
  });

  it("never sets a type for the whole site or for fonts, scripts and images", () => {
    expect(blocks["/*"]!.some((line) => line.startsWith("Content-Type"))).toBe(false);
    expect(blocks["/assets/*"]).toEqual(["Cache-Control: public, max-age=31536000, immutable"]);
  });

  it("keeps the security headers and stays within the Cloudflare rule limits", () => {
    expect(blocks["/*"]!.map((line) => line.split(":")[0])).toEqual(expect.arrayContaining(
      ["Content-Security-Policy", "X-Content-Type-Options", "Permissions-Policy", "Strict-Transport-Security"]));
    // Chromium warns on every page for the unknown browsing-topics feature.
    expect(blocks["/*"]!.join("\n")).not.toContain("browsing-topics");
    expect(Object.keys(blocks).length).toBeLessThanOrEqual(100);
    for (const line of staticHeaders().split("\n")) expect(line.length).toBeLessThanOrEqual(2000);
  });
});
