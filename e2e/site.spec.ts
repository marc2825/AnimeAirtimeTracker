import { expect, test } from "@playwright/test";

import { currentSeason, seasonId, shiftSeason } from "../src/domain/season";

import { LEAKY_FRAGMENTS } from "./status-fixture";

// Fixtures: one recorded anime day (Mon 2026-11-16) for TOKYO MX, BS11 and Fuji TV, plus 11 titles.
const snapshot = process.env.E2E_STATIC === "true";
const FIXTURE_WEEK = "/schedule?week=2026-11-16&day=mon";

test("home renders the main entry points", async ({ page }) => {
  await page.goto("/");
  // The site name and what it lists are in the h1; the description is always shown, not folded away.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("アニメ放送枠観測所 TVアニメの放送枠一覧と年表・編成統計");
  if (snapshot) {
    const home = await page.locator("body").getAttribute("data-home");
    const items = await (await page.request.get(home!)).json();
    for (const item of items) {
      expect(item).not.toHaveProperty("comment");
      expect(item).not.toHaveProperty("subtitle");
    }
  }
  await expect(page).toHaveTitle("アニメ放送枠観測所 — TVアニメの放送枠一覧・年表と編成統計");
  await expect(page.getByText(/放送枠と編成の移り変わりを、年表・統計・番組表で調べるデータベースです/)).toBeVisible();
  await page.getByRole("link", { name: "今週の番組表" }).click();
  await expect(page).toHaveURL(/\/schedule/);
  await expect(page.getByRole("heading", { level: 1, name: "週間番組表" })).toBeVisible();
});

test("schedule shows real fixture airings and links to the title", async ({ page, isMobile }) => {
  await page.goto(FIXTURE_WEEK);
  if (snapshot) {
    const path = await page.locator("body").getAttribute("data-index");
    const index = await (await page.request.get(path!)).json();
    const rows = await (await page.request.get(index.weeks["2026-11-16"])).json();
    expect(rows.length).toBeGreaterThan(0);
    // The final column is the episode subtitle. Free-text broadcast notes stay out of the index.
    for (const row of rows) expect(row).toHaveLength(11);
  }
  const link = page.getByRole("link", { name: /PSYREN/ }).first();
  await expect(link).toBeVisible();
  if (!isMobile) {
    await expect(page.getByRole("region", { name: "番組表（局×時刻）" })).toBeVisible();
    await expect(page.getByText("日付変更").first()).toBeVisible();
  }
  await link.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("PSYREN -サイレン-");
  await expect(page.getByRole("link", { name: /TID 8053/ })).toHaveAttribute("href", "https://cal.syoboi.jp/tid/8053");
});

test("mobile schedule switches to a list instead of the wide grid", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile only");
  await page.goto(FIXTURE_WEEK);
  await expect(page.getByRole("region", { name: "番組表（局×時刻）" })).toBeHidden();
  await expect(page.getByRole("navigation", { name: "メイン（モバイル）" })).toBeVisible();
});

test("week list and region filter are reflected in the URL", async ({ page }) => {
  await page.goto(FIXTURE_WEEK);
  await page.getByRole("link", { name: "週間リスト" }).click();
  await expect(page).toHaveURL(/view=list/);
  await expect(page.getByRole("heading", { name: /月曜/ })).toBeVisible();
  await page.getByRole("navigation", { name: "地域・媒体" }).getByRole("link", { name: "BS" }).click();
  await expect(page).toHaveURL(/region=bs/);
  await expect(page.getByRole("link", { name: /PSYREN/ }).first()).toBeVisible();
});

test("search finds a title across all seasons", async ({ page }) => {
  await page.goto("/search?season=all");
  await page.getByRole("searchbox", { name: "キーワード" }).fill("PSYREN");
  await page.getByRole("button", { name: "検索" }).click();
  await expect(page).toHaveURL(/q=PSYREN/);
  await expect(page.getByRole("heading", { name: /1\s*作品/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "PSYREN -サイレン-" })).toBeVisible();
  await page.getByRole("link", { name: "放送", exact: true }).click();
  await expect(page.getByRole("heading", { name: /2\s*件の放送/ })).toBeVisible();
});

// Fixture Monday on TOKYO MX (Kanto): 21:54, 22:00, 22:30 … then 23:00 PSYREN, 23:30, 24:00 信者ゼロ, 24:30 rerun.
const mondayTab = (page: import("@playwright/test").Page) => page.getByRole("navigation", { name: "曜日" }).getByRole("link").first();

test("schedule: the late-night preset filters airings and day counts, and survives view and week changes", async ({ page }) => {
  await page.goto(FIXTURE_WEEK);
  const bands = page.getByRole("navigation", { name: "時間帯" });
  await expect(bands.getByRole("link", { name: "全時間帯" })).toHaveAttribute("aria-current", "true");
  await bands.getByRole("link", { name: "深夜アニメ" }).click();
  await expect(page).toHaveURL(/time=latenight/);
  await expect(page.getByRole("link", { name: /PSYREN/ }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: /信者ゼロ/ }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "ふんばるず" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /惚れ薬/ })).toHaveCount(0);
  await expect(mondayTab(page)).toHaveText(/^月\s*11\/16\s*4$/);
  await expect(page.getByRole("link", { name: "次の週" })).toHaveAttribute("href", /time=latenight/);

  await page.getByRole("link", { name: "週間リスト" }).click();
  await expect(page).toHaveURL(/view=list/);
  await expect(page).toHaveURL(/time=latenight/);
  await expect(page.getByRole("heading", { name: /月曜.*4件/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "ふんばるず" })).toHaveCount(0);
});

test("schedule: the band combines with rerun, region and the real-time clock", async ({ page }) => {
  await page.goto(`${FIXTURE_WEEK}&time=latenight&rerun=exclude`);
  await expect(mondayTab(page)).toHaveText(/^月\s*11\/16\s*3$/);
  await expect(page.getByRole("link", { name: /逃げ上手/ })).toHaveCount(0);

  // BS11 airs 転生ゴブリン at 24:00 (MX airs it at 22:00, outside the band).
  await page.goto(`${FIXTURE_WEEK}&time=latenight&region=bs`);
  await expect(page.getByRole("link", { name: /転生ゴブリン/ }).first()).toBeVisible();
  await expect(mondayTab(page)).toHaveText(/^月\s*11\/16\s*4$/);

  // The clock setting changes labels only; the band is judged on the anime-clock start time.
  await page.goto(`${FIXTURE_WEEK}&time=latenight&clock=real`);
  await expect(mondayTab(page)).toHaveText(/^月\s*11\/16\s*4$/);
  await expect(page.getByRole("link", { name: "ふんばるず" })).toHaveCount(0);
});

test("schedule: an empty band explains itself, and unknown band values fall back to all", async ({ page }) => {
  await page.goto(`${FIXTURE_WEEK}&time=morning`);
  await expect(page.getByRole("main").getByText("この週に該当する番組はありません")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "時間帯" }).getByRole("link", { name: "朝 5–12時" })).toHaveAttribute("aria-current", "true");
  await page.getByRole("link", { name: "条件を外す" }).click();
  await expect(page).not.toHaveURL(/time=/);
  await expect(page.getByRole("link", { name: "ふんばるず" }).first()).toBeVisible();

  await page.goto(`${FIXTURE_WEEK}&time=constructor`);
  await expect(page.getByRole("navigation", { name: "時間帯" }).getByRole("link", { name: "全時間帯" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("link", { name: "ふんばるず" }).first()).toBeVisible();
});

test("search: the late-night preset applies to titles and airings and can be removed", async ({ page }) => {
  await page.goto("/search?season=all&time=latenight");
  await expect(page.getByRole("heading", { name: /4\s*作品/ })).toBeVisible();
  // The representative time comes from the matching airings only (MX 22:00 is outside the band).
  const goblin = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: /転生ゴブリン/ }) });
  await expect(goblin).toContainText("24:00");
  await expect(goblin).not.toContainText("22:00");

  await page.getByRole("link", { name: "放送", exact: true }).click();
  await expect(page).toHaveURL(/time=latenight/);
  await expect(page.getByRole("heading", { name: /6\s*件の放送/ })).toBeVisible();

  await page.getByRole("link", { name: "深夜アニメ 23–29時 を解除" }).click();
  await expect(page).not.toHaveURL(/time=/);
  await expect(page.getByRole("link", { name: "深夜アニメ 23–29時 を解除" })).toHaveCount(0);
  await expect(page).toHaveURL(/view=airings/);
});

// Scope text locators to the main landmark. React can also have a hidden streaming segment under body.
test("search: the slot tab states how time conditions are judged", async ({ page }) => {
  await page.goto("/search?view=slots&time=latenight");
  await expect(page.getByRole("main").getByText("各枠の最新クールの放送位置で判定しています")).toBeVisible();
  await page.goto("/search?view=slots&season=all&time=latenight&rerun=include");
  await expect(page.getByRole("main").getByText(/いずれかのクールで条件に一致した枠です/)).toBeVisible();
  await expect(page.getByRole("main").getByText(/再放送・番組の種類・放送時間の条件は放送枠には適用されません/)).toBeVisible();
});

test("stats always state scope and units", async ({ page }) => {
  await page.goto("/stats?season=2026-autumn");
  await expect(page.getByRole("main").getByText("集計対象", { exact: true })).toBeVisible();
  await expect(page.getByText(/単位: 作品本数/).first()).toBeVisible();
  await page.getByRole("link", { name: "放送件数" }).click();
  await expect(page).toHaveURL(/unit=broadcasts/);
});

const tileValue = (page: import("@playwright/test").Page, label: string) =>
  page.getByRole("main").locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd[1]");

test("stats: time band, network and length narrow the figures and are stated in the scope", async ({ page }) => {
  await page.goto("/stats?season=2026-autumn");
  const all = Number((await tileValue(page, "作品本数").innerText()).replace(/\D/g, ""));
  await page.goto("/stats?season=2026-autumn&time=latenight");
  await expect(page.getByText(/深夜アニメ 23–29時に始まる放送/).first()).toBeVisible();
  // Kanto, reruns excluded: PSYREN 23:00, ロメリア戦記 23:30 and 信者ゼロ 24:00 on MX.
  await expect(tileValue(page, "作品本数")).toHaveText(/^3\s*作品$/);
  expect(all).toBeGreaterThan(3);
  const bands = page.getByRole("main").locator("#bands");
  await expect(bands.getByRole("heading", { name: "時間帯別の推移" })).toBeVisible();
  await bands.getByText("表で見る").click();
  await expect(bands.getByRole("row", { name: /2026年秋/ })).toContainText("100%");

  await page.goto("/stats?season=2026-autumn&region=all&network=independent&length=standard");
  const scope = page.getByRole("main").getByText("集計対象", { exact: true }).locator("..");
  await expect(scope).toContainText("全対象局の独立局（MX・BS11・AT-X）");
  await expect(scope).toContainText("30分前後（16〜45分）");
});

test("network (系列) and length filters on the schedule and search", async ({ page, isMobile }) => {
  await page.goto(`${FIXTURE_WEEK}&region=all&network=independent`);
  await expect(page.getByRole("link", { name: /PSYREN/ }).first()).toBeVisible();
  if (!isMobile) {
    const grid = page.getByRole("region", { name: "番組表（局×時刻）" });
    await expect(grid).toContainText("AT-X");
    await expect(grid).not.toContainText("日テレ");
  }
  // The fixture has no Fuji TV airing that week: a filtered-empty week is not reported as missing data.
  await page.goto(`${FIXTURE_WEEK}&region=all&network=cx`);
  await expect(page.getByRole("main").getByText("この週に該当する番組はありません")).toBeVisible();
  await expect(page.getByRole("main").getByText(/フジテレビ系に該当する放送がありません/)).toBeVisible();

  await page.goto("/search?season=all&network=independent&time=latenight");
  await expect(page.getByRole("heading", { name: /4\s*作品/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "独立局（MX・BS11・AT-X） を解除" })).toBeVisible();
  // ふんばるず is the only 5-minute short in the fixture.
  await page.goto("/search?season=all&length=short");
  await expect(page.getByRole("heading", { name: /1\s*作品/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "ふんばるず" })).toBeVisible();
  await page.goto("/search?season=all&length=long");
  await expect(page.getByRole("main").getByText("該当する作品はありません")).toBeVisible();
});

test("season pages list covered seasons and are honest about missing data", async ({ page }) => {
  await page.goto("/seasons");
  await expect(page.getByRole("heading", { level: 1, name: "クール別の新作" })).toBeVisible();
  await page.getByRole("link", { name: /秋\s*0\s*作品/ }).click();
  await expect(page).toHaveURL(/\/seasons\/2026-autumn/);
  await expect(page.getByRole("heading", { level: 1, name: "2026年秋の新作アニメ" })).toBeVisible();
  // The fixture day has no first-episode airing.
  await expect(page.getByRole("main").getByText("新作の記録がありません")).toBeVisible();
  // The next season is in scope (schedules are published ahead) but not fetched in the fixtures.
  await page.goto(`/seasons/${seasonId(shiftSeason(currentSeason(), 1))}`);
  await expect(page.getByRole("main").getByText("このクールのデータはまだありません")).toBeVisible();
  await page.goto("/seasons/not-a-season");
  await expect(page.getByText("ページが見つかりません")).toBeVisible();
});

test("channel pages summarise a channel and link to filtered views", async ({ page }) => {
  await page.goto("/channels");
  await expect(page.getByRole("heading", { level: 2, name: "関東地上波" })).toBeVisible();
  await page.getByRole("link", { name: /TOKYO MX/ }).click();
  await expect(page).toHaveURL(/\/channels\/mx$/);
  await expect(page.getByRole("heading", { level: 1, name: "TOKYO MX" })).toBeVisible();
  await expect(page.getByRole("main").getByText("地上波・関東・独立局")).toBeVisible();
  await expect(page.getByRole("link", { name: "この局の番組表" })).toHaveAttribute("href", "/schedule?region=all&channel=mx");
  await expect(page.getByRole("heading", { name: "クール別の作品本数" })).toBeVisible();
  await page.goto("/channels/no-such-channel");
  await expect(page.getByText("ページが見つかりません")).toBeVisible();
});

test("sitemap index lists child sitemaps for pages, seasons and channels, slots and titles", async ({ request }) => {
  const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]!);
  const index = await request.get("/sitemap.xml");
  expect(index.headers()["content-type"]).toContain("application/xml");
  const indexXml = await index.text();
  expect(indexXml).toContain("<sitemapindex");
  const children = locs(indexXml).map((url) => new URL(url).pathname);
  expect(children).toEqual(["/sitemaps/static.xml", "/sitemaps/seasons.xml", "/sitemaps/slots.xml", "/sitemaps/titles.xml"]);

  const xml: Record<string, string> = {};
  for (const path of children) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"], path).toContain("application/xml");
    xml[path] = await response.text();
  }
  const pages = locs(xml["/sitemaps/static.xml"]!).map((url) => new URL(url).pathname);
  expect(pages).toEqual(expect.arrayContaining(["/", "/slots", "/stats", "/schedule", "/about"]));
  // Kept out so that they do not outrank the home page for the site's own name (the pages themselves stay).
  for (const path of ["/terms", "/privacy", "/status", "/search"]) expect(pages).not.toContain(path);
  expect(xml["/sitemaps/seasons.xml"]).toContain("/seasons/2026-autumn");
  expect(xml["/sitemaps/seasons.xml"]).toContain("/channels/mx");

  // robots.txt keeps crawlers off query-string variants; every URL the sitemaps offer must stay allowed.
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /*?");
  const urls = Object.values(xml).flatMap(locs);
  expect(urls.length).toBeGreaterThan(10);
  expect(urls.filter((url) => url.includes("?") || new URL(url).pathname.startsWith("/api/"))).toEqual([]);
  // A lastmod is the last change to the data: never in the future.
  const lastmods = Object.values(xml).flatMap((text) => [...text.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => Date.parse(match[1]!)));
  expect(lastmods.length).toBeGreaterThan(0);
  expect(lastmods.filter((time) => Number.isNaN(time) || time > Date.now())).toEqual([]);
});

test("slots, about and status pages render honestly with limited data", async ({ page }) => {
  await page.goto("/slots");
  await expect(page.getByRole("heading", { level: 1, name: "放送枠" })).toBeVisible();
  await page.goto("/about");
  await expect(page.getByRole("heading", { name: "データの出典と利用条件" })).toBeVisible();
  await page.goto("/status");
  await expect(page.getByRole("cell", { name: "テスト用データ" })).toBeVisible();
});

test("status shows only a summary for failed runs, never the stored exception", async ({ page, request }) => {
  await page.goto("/status");
  await expect(page.getByRole("cell", { name: "データベースの処理でエラーが発生しました" })).toBeVisible();
  // The full response (HTML + streamed RSC payload) must not carry any part of the stored message.
  const html = await (await request.get("/status")).text();
  for (const fragment of LEAKY_FRAGMENTS) expect(html).not.toContain(fragment);
});

test("admin and unknown routes are not exposed", async ({ page, request }) => {
  expect((await request.get("/admin")).status()).toBe(404);
  // URLs that cannot exist are answered with a real 404 before the page streams (proxy.ts).
  for (const path of ["/titles/abc", "/titles/0", "/channels/no-such-channel", "/seasons/1999-autumn", `/seasons/${seasonId(shiftSeason(currentSeason(), 2))}`, "/seasons/not-a-season"]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  await page.goto("/titles/abc");
  await expect(page.getByText("ページが見つかりません")).toBeVisible();
  expect((await request.get("/titles/abc", { headers: { "user-agent": "Googlebot/2.1" } })).status()).toBe(404);
  // On-demand static output resolves missing titles before sending headers.
  const missing = await request.get("/titles/9999999");
  expect(missing.status()).toBe(404);
  await page.goto("/titles/9999999");
  await expect(page.getByText("ページが見つかりません")).toBeVisible();
  await expect(page.locator('meta[name="robots"][content="noindex"]').first()).toBeAttached();
  // The sitemap is XML and lists the tracked channel pages.
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toContain("application/xml");
});

test("keyboard: skip link moves focus to the main content", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard flow on desktop");
  await page.goto("/about");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "本文へスキップ" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});

test("theme toggle switches and persists the color scheme", async ({ page }) => {
  await page.goto("/about");
  const html = page.locator("html");
  const initial = await html.getAttribute("data-theme");
  await page.getByRole("button", { name: /モードに切り替え/ }).click();
  await expect(html).not.toHaveAttribute("data-theme", initial ?? "");
  await page.reload();
  await expect(html).not.toHaveAttribute("data-theme", initial ?? "");
});

test("security headers are sent", async ({ request }) => {
  const response = await request.get("/about");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["content-security-policy"]).toContain("script-src-attr 'none'");
  expect(headers["content-security-policy"]).not.toContain("unsafe-eval");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-powered-by"]).toBeUndefined();
  expect(headers["permissions-policy"]).not.toContain("browsing-topics");
  // Pages, data and text files name their charset instead of relying on <meta charset> alone.
  expect(headers["content-type"]).toBe("text/html; charset=utf-8");
  if (snapshot) {
    const home = (await (await request.get("/")).text()).match(/data-home="([^"]+)"/)?.[1];
    expect(home).toBeTruthy();
    const types: Record<string, string> = {
      "/": "text/html; charset=utf-8",
      "/titles/8053": "text/html; charset=utf-8",
      "/titles/9999999": "text/html; charset=utf-8",
      [home!]: "application/json; charset=utf-8",
      "/sitemap.xml": "application/xml; charset=utf-8",
      "/robots.txt": "text/plain; charset=utf-8"
    };
    for (const [path, type] of Object.entries(types)) {
      expect((await request.get(path)).headers()["content-type"], path).toBe(type);
    }
    expect((await request.get("/apple-icon.png")).headers()["content-type"]).toBe("image/png");
  }
});

test("no page breaks the content security policy", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const store = window as unknown as { __csp?: string[] };
      (store.__csp ??= []).push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const routes = ["/", FIXTURE_WEEK, "/search?season=all", "/search?view=airings&season=all", "/slots", "/stats", "/seasons", "/channels", "/analysis", "/compare/slots", "/compare/channels", "/about", "/privacy", "/terms", "/status"];
  for (const route of routes) {
    await page.goto(route);
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []), route).toEqual([]);
  }
});

test("search crawlers get the metadata of data pages in <head>", async ({ request }) => {
  const head = async (userAgent: string) => {
    const html = await (await request.get("/titles/8053", { headers: { "user-agent": userAgent } })).text();
    return html.slice(0, html.indexOf("</head>"));
  };
  for (const crawler of ["Applebot/0.1", "Meta-WebIndexer/1.1", "OAI-SearchBot/1.0", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)"]) {
    const html = await head(crawler);
    expect(html, crawler).toMatch(/<link rel="canonical" href="[^"]*\/titles\/8053"/);
    expect(html, crawler).toContain("PSYREN -サイレン-の放送日時・放送局");
  }
});

test("search engines get a site name, breadcrumbs, datasets and descriptive titles", async ({ page }) => {
  const jsonLd = async () =>
    page.locator('script[type="application/ld+json"]').evaluateAll((scripts) => scripts.map((script) => JSON.parse(script.textContent ?? "null") as Record<string, unknown>));

  await page.goto("/");
  // Every canonical link names the home page (static shells can carry the build's and the request's copy).
  const homeCanonicals = await page.locator('link[rel="canonical"]').evaluateAll((links) => links.map((link) => new URL(link.getAttribute("href") ?? "").pathname));
  expect(homeCanonicals.length).toBeGreaterThan(0);
  expect(new Set(homeCanonicals)).toEqual(new Set(["/"]));
  const website = (await jsonLd()).find((data) => data["@type"] === "WebSite");
  expect(website).toMatchObject({ name: "アニメ放送枠観測所", alternateName: "Anime Airtime Tracker", potentialAction: { "@type": "SearchAction" } });
  expect((website as { potentialAction: { target: { urlTemplate: string } } }).potentialAction.target.urlTemplate).toMatch(/\/search\?q=\{search_term_string\}$/);

  // A title page: what people search for in the title, facts from the stored airings in the description.
  await page.goto("/titles/8053");
  await expect(page).toHaveTitle("PSYREN -サイレン-の放送日時・放送局 | アニメ放送枠観測所");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /^『PSYREN -サイレン-』.*のテレビ放送の記録。\d{4}年\d{1,2}月\d{1,2}日から.*で放送.*データ出典: しょぼいカレンダー。$/);
  const crumbs = (await jsonLd()).find((data) => data["@type"] === "BreadcrumbList") as { itemListElement: { position: number; name: string; item: string }[] };
  expect(crumbs.itemListElement.map((item) => [item.position, item.name, new URL(item.item).pathname])).toEqual([
    [1, "アニメ放送枠観測所", "/"],
    [2, "作品を探す", "/search"],
    [3, "PSYREN -サイレン-", "/titles/8053"]
  ]);
  // The work itself, from stored source facts only (category アニメ → TVSeries; the source page as sameAs).
  const work = (await jsonLd()).find((data) => data["@type"] === "TVSeries") as { name: string; url: string; sameAs: string[] };
  expect(work.name).toBe("PSYREN -サイレン-");
  expect(new URL(work.url).pathname).toBe("/titles/8053");
  expect(work.sameAs).toContain("https://cal.syoboi.jp/tid/8053");

  await page.goto("/analysis/late-night");
  expect(await jsonLd()).toContainEqual(expect.objectContaining({ "@type": "Dataset", name: "深夜アニメの長期的な変遷" }));
  await page.goto("/seasons/2026-autumn");
  await expect(page).toHaveTitle("2026年秋アニメ一覧（新作・曜日別） | アニメ放送枠観測所");
});

test("search past the last page says where the results are", async ({ page }) => {
  await page.goto("/search?season=all&page=9");
  await expect(page.getByRole("main").getByText("このページには結果がありません")).toBeVisible();
  await expect(page.getByRole("main").getByText(/結果は1ページまでです/)).toBeVisible();
  await page.getByRole("link", { name: "1ページ目へ" }).click();
  await expect(page).not.toHaveURL(/page=/);
});

test("search pages beyond the limit answer with a notice instead of running the search", async ({ page }) => {
  for (const view of ["", "&view=airings"]) {
    await page.goto(`/search?season=all${view}&page=101`);
    await expect(page.getByRole("main").getByText("101ページ目以降は表示していません")).toBeVisible();
    await page.getByRole("link", { name: "1ページ目へ" }).click();
    await expect(page).not.toHaveURL(/page=/);
  }
});

test("health endpoint reports fresh data without internal detail", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const body = await response.json();
  expect(body).toMatchObject({ ok: true, staleAfterHours: 48 });
  expect(Object.keys(body).sort()).toEqual(["ageHours", "lastSuccessAt", "ok", "staleAfterHours"]);
});

// Playwright's javaScriptEnabled: false still parses <noscript> as raw text, so check the served HTML instead.
test("data pages carry a noscript notice instead of loading forever without JavaScript", async ({ request }) => {
  const html = await (await request.get("/search")).text();
  if (snapshot) {
    expect(html).toContain("<noscript>表示は標準条件です。検索・絞り込みには JavaScript が必要です。</noscript>");
    expect(html).not.toContain('hidden id="S:');
    return;
  }
  expect(html).toMatch(/<noscript><p[^>]*>このページのデータを表示するには、JavaScriptを有効にしてください。<\/p><\/noscript>/);
});

test.describe("with motion allowed", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("key figures count up and settle on the final value", async ({ page }) => {
    await page.goto("/stats?season=2026-autumn&time=latenight");
    // Kanto late night in the fixture: 3 titles (see the stats filter test).
    await expect(tileValue(page, "作品本数")).toHaveText(/^3\s*作品$/);
    await expect(tileValue(page, "放送件数")).toHaveText(/^3\s*件$/);
  });
});

test("the month calendar opens the chosen day's guide and keeps the current conditions", async ({ page }) => {
  // The week before the fixture day; the fixtures cover 2026-11-16 only, so that is the one day with a link.
  await page.goto("/schedule?week=2026-11-09&region=all");
  await page.getByText("カレンダーから選ぶ").click();
  const calendar = page.getByRole("table", { name: /2026年11月/ });
  await expect(calendar.getByRole("link")).toHaveCount(1);
  await calendar.getByRole("link", { name: /11月16日（月）/ }).click();
  await expect(page).toHaveURL(/week=2026-11-16/);
  await expect(page).toHaveURL(/day=mon/);
  await expect(page).toHaveURL(/region=all/);
});

test("heatmap cells name their titles, and the range can be cropped and enlarged", async ({ page }) => {
  await page.goto("/stats?season=2026-autumn&region=all");
  const heatmap = page.getByRole("group", { name: /曜日×時間帯ヒートマップ/ });
  await expect(heatmap.locator('[data-cell^="0-"]')).toHaveCount(24);
  // Crop to late night: 22時台–28時台. The colour scale and the counts do not change.
  await page.getByRole("button", { name: "深夜", exact: true }).click();
  await expect(heatmap.locator('[data-cell^="0-"]')).toHaveCount(7);
  await page.getByRole("button", { name: "拡大", exact: true }).click();
  const filled = heatmap.locator('[data-cell]:not([data-step="0"])').first();
  await expect(filled).toHaveText(/^\d+$/);
  // A click pins the panel; its titles are links, each with its channel and time.
  await filled.click();
  const panel = page.getByRole("tooltip");
  await expect(panel.getByRole("link").first()).toBeVisible();
  await expect(panel).toContainText(/\d{2}:\d{2}/);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("privacy policy and terms are linked from every page and state how the site works", async ({ page }) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await footer.getByRole("link", { name: "プライバシーポリシー" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1, name: "プライバシーポリシー" })).toBeVisible();
  // The storage keys named on the page are the ones the code uses.
  await expect(page.getByText("theme", { exact: true })).toBeVisible();
  await expect(page.getByText("nowAiringHiddenUntil", { exact: true })).toBeVisible();
  await page.getByRole("contentinfo").getByRole("link", { name: "利用規約・免責事項" }).click();
  await expect(page).toHaveURL(/\/terms$/);
  await expect(page.getByRole("heading", { name: "非公式のサイトです" })).toBeVisible();
});

test("outbound links open a new tab without an opener handle and use http(s) only", async ({ page }) => {
  for (const path of ["/privacy", "/about", "/terms"]) {
    await page.goto(path);
    const links = await page.locator('a[target="_blank"]').evaluateAll((anchors) => anchors.map((a) => ({ href: a.getAttribute("href") ?? "", rel: a.getAttribute("rel") ?? "" })));
    expect(links.length, path).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.href, path).toMatch(/^https?:\/\//);
      // noreferrer is optional: the footer's source and repository links send the origin (Referrer-Policy) on purpose.
      expect(link.rel.split(" "), link.href).toContain("noopener");
    }
  }
});

test("web analytics: one same-origin script and one page view per page, without CSP errors", async ({ page }) => {
  const cspErrors: string[] = [];
  page.on("console", (message) => {
    if (/content[- ]security[- ]policy/i.test(message.text())) cspErrors.push(message.text());
  });
  if (snapshot) {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { name: "アクセス解析", exact: true })).toBeVisible();
    await expect(page.locator('script[src*="/_vercel/"]')).toHaveCount(0);
    expect(cspErrors).toEqual([]);
    return;
  }
  // There is no Vercel endpoint locally: stand in for the script and record the page views the page reports.
  await page.route("**/_vercel/insights/script.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'window.__views=[];window.va=function(n,d){if(n==="pageview")window.__views.push(d.path)};(window.vaq||[]).forEach(function(c){window.va(c[0],c[1])});'
    })
  );
  const views = () => page.evaluate(() => (window as unknown as { __views?: string[] }).__views);
  await page.goto("/");
  await expect.poll(views).toEqual(["/"]);
  // A client-side navigation adds exactly one page view.
  await page.getByRole("contentinfo").getByRole("link", { name: "プライバシーポリシー" }).click();
  await expect(page.getByRole("heading", { name: "アクセス解析（Vercel Web Analytics）" })).toBeVisible();
  await expect.poll(views).toEqual(["/", "/privacy"]);
  await expect(page.locator('script[src*="/_vercel/insights/"]')).toHaveCount(1);
  // Every script, the analytics one included, comes from this site.
  const origins = await page.locator("script[src]").evaluateAll((scripts) => scripts.map((script) => new URL((script as HTMLScriptElement).src).origin));
  expect(new Set(origins)).toEqual(new Set([new URL(page.url()).origin]));
  expect(cspErrors).toEqual([]);
});

test("analysis pages state their scope and are reachable from the index", async ({ page, request }) => {
  await page.goto("/analysis");
  await page.getByRole("link", { name: "深夜アニメの長期的な変遷" }).click();
  await expect(page).toHaveURL(/\/analysis\/late-night$/);
  await expect(page.getByRole("heading", { level: 1, name: "深夜アニメの長期的な変遷" })).toBeVisible();
  // The frame states what is counted before any figure, and how to reproduce it after.
  for (const term of ["対象", "単位", "出典", "データ"]) await expect(page.getByRole("term").filter({ hasText: new RegExp(`^${term}$`) })).toBeVisible();
  await expect(page.getByRole("heading", { name: "定義" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "確かめる" })).toBeVisible();
  // One recorded day cannot be compared across years: the page says so instead of inventing a result.
  await expect(page.getByRole("main").getByText("比べられる年がまだありません")).toBeVisible();
  expect((await request.get("/analysis/no-such-analysis")).status()).toBe(404);
});

test("the implicit-slot analysis is marked as an experiment and honest without slots", async ({ page }) => {
  await page.goto("/analysis");
  await page.getByRole("link", { name: "制作会社・出版社から見た暗黙の放送枠（実験）" }).click();
  await expect(page).toHaveURL(/\/analysis\/implicit-slots$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("実験");
  for (const term of ["対象", "単位"]) await expect(page.getByRole("term").filter({ hasText: new RegExp(`^${term}$`) })).toBeVisible();
  // The fixtures hold no slots: the page says there is nothing to count yet instead of showing empty figures.
  await expect(page.getByRole("main").getByText("まだ集計できる放送枠がありません")).toBeVisible();
});

test("title pages state the studio and publisher from the source, or that none is stated", async ({ page }) => {
  await page.goto("/titles/8053");
  await expect(page.locator("#history th:nth-child(4)").first()).toHaveText(snapshot ? "サブタイトル" : "サブタイトル・備考");
  if (snapshot) await expect(page.locator("[data-source-comment]")).toHaveCount(0);
  const facts = page.getByRole("complementary", { name: "作品データ" });
  await expect(facts).toContainText("アニメーション制作（出典）");
  await expect(facts).toContainText("サテライト");
  await expect(facts).toContainText("集英社");
  await page.goto("/titles/2968");
  const none = page.getByRole("complementary", { name: "作品データ" });
  await expect(none).toContainText("原作の出版社・レーベル（出典）");
  await expect(none.getByText("記載なし").first()).toBeVisible();
});

test("a figure exports its data as CSV with source and conditions, and shares a link that pins them", async ({ page, browserName, context }) => {
  await page.goto("/stats?season=2026-autumn&region=all");
  const heatmap = page.getByRole("main").locator("#heatmap");
  const [download] = await Promise.all([page.waitForEvent("download"), heatmap.getByRole("button", { name: "CSV", exact: true }).click()]);
  expect(download.suggestedFilename()).toBe("stats-heatmap-2026-autumn.csv");
  const csv = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString("utf8"));
  expect(csv).toContain("# 出典: 番組データ しょぼいカレンダー");
  expect(csv).toContain("# URL: ");
  expect(csv).toContain("season=2026-autumn");
  expect(csv).toMatch(/\r\n月曜,(\d+,){23}\d+\r\n/);
  const [svg] = await Promise.all([page.waitForEvent("download"), heatmap.getByRole("button", { name: "SVG", exact: true }).click()]);
  expect(svg.suggestedFilename()).toBe("stats-heatmap-2026-autumn.svg");
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await heatmap.getByRole("button", { name: "リンクをコピー" }).click();
    await expect(heatmap.getByRole("status")).toHaveText("この条件のリンクをコピーしました");
    const url = await page.evaluate(() => navigator.clipboard.readText());
    expect(url).toMatch(/\/stats\?season=2026-autumn&region=all&rerun=exclude#heatmap$/);
  }
});

test("comparisons: two sides side by side, and slots chosen in the URL", async ({ page }) => {
  // Wide tables scroll inside their own box; the page itself never scrolls sideways (390 px phones included).
  const fitsWidth = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await page.goto("/compare/channels?a=mx&b=bs11&season=2026-autumn");
  const summary = page.getByRole("region", { name: "比較の要約" });
  await expect(summary.getByRole("columnheader", { name: "TOKYO MX" })).toBeVisible();
  await expect(summary.getByRole("columnheader", { name: "BS11" })).toBeVisible();
  await expect(summary.getByRole("row", { name: /作品本数/ })).toContainText("作品");
  await expect(page.getByRole("heading", { name: "同じ作品・同じ話数の放送時差" })).toBeVisible();
  expect(await fitsWidth(), "mx and bs11").toBe(true);
  // Kanto and Kansai both receive NHK: those channels are left out of the overlap and timing, and the page says so.
  await page.goto("/compare/channels?a=kanto&b=kansai&season=2026-autumn");
  await page.getByText("詳しく").first().click();
  await expect(page.getByText(/両方に含まれる局（NHK総合・Eテレ）/).first()).toBeVisible();
  expect(await fitsWidth(), "kanto and kansai").toBe(true);
  // Slots: fewer than two asks for more; an unknown slug is dropped with a notice.
  await page.goto("/compare/slots?s=no-such-slot");
  await expect(page.getByRole("main").getByText("見つからない枠を除きました")).toBeVisible();
  await expect(page.getByRole("main").getByText("枠を2つ以上選んでください")).toBeVisible();
  expect(await fitsWidth(), "slots").toBe(true);
});

test("a shared title response keeps its clean canonical and live status comes from one public request", async ({ page, request }) => {
  const first = await request.get("/titles/8053");
  const repeat = await request.get("/titles/8053?from=search");
  if (snapshot) {
    expect(first.headers()["x-airtime-worker"]).toBeUndefined();
    expect(repeat.headers()["x-airtime-worker"]).toBeUndefined();
    expect(await repeat.text()).toEqual(await first.text());
    expect(await first.text()).not.toMatch(/hidden id="S:|<template id="B:/);
  } else {
    expect(first.headers()["cache-control"]).toContain("s-maxage=3600");
    expect(repeat.headers()["x-nextjs-cache"]).toBe("HIT");
  }
  expect(await repeat.text()).toMatch(/<link rel="canonical" href="[^"]*\/titles\/8053"/);

  const live = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/live");
  await page.goto("/titles/8053");
  const response = await live;
  expect(response.status()).toBe(200);
  expect(Object.keys(await response.json()).sort()).toEqual(["airings", "lastSuccessAt"]);
  await expect(page.locator("footer time")).toBeVisible();
  const firstAiring = page.locator("#history tbody tr").first();
  await expect(firstAiring).toBeVisible();
  await expect(firstAiring.locator("td").nth(1)).toHaveCSS("white-space", "nowrap");
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
});
