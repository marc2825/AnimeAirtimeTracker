/** Full-copy comparison and local crawler. Explicit loopback origins, never exercise a deployed site. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const root = "out/current/public";
const origin = "http://127.0.0.1:8787";
const baseline = "http://127.0.0.1:3200";
const compare = process.argv.includes("--compare");
const folder = compare ? ".artifacts/static/comparison" : ".artifacts/static/offline";
await mkdir(folder, { recursive: true });
const manifest = JSON.parse(await readFile("out/current/manifest.json", "utf8"));
for (const [file, sha] of Object.entries(manifest.files)) {
  const bytes = await readFile(root + "/" + file);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha, file);
}

const titles = (await readdir(root + "/titles")).sort();
const slots = (await readdir(root + "/slots")).sort();
const choose = (list, item) => list.includes(item + ".html") ? item : list[0]?.slice(0, -5);
const title = "/titles/" + choose(titles, "8053");
const slot = slots.length ? "/slots/" + encodeURIComponent(choose(slots, "ノイタミナ")) : "/slots";
const paths = [title, slot, "/", "/schedule?week=2026-11-16&day=mon&time=latenight", "/stats?season=2026-autumn&region=all",
  "/search?q=PSYREN&season=all", "/search?view=airings&season=all&time=latenight&page=2", "/search?view=slots&time=late",
  "/slots?kind=source", "/seasons/2026-autumn?region=kansai", "/channels/mx", "/compare/channels?a=mx&b=bs11&season=2025-winter",
  "/compare/slots?s=ノイタミナ&s=アニメイズム", "/analysis/implicit-slots", "/analysis/late-night", "/status", "/terms", "/about",
  "/search?season=all&sort=name&region=kansai&rerun=include&page=3", "/search?season=all&sort=first&channel=bs11",
  "/search?view=airings&season=2026-autumn&region=kansai&rerun=include&time=latelate",
  "/stats?season=2025-winter&unit=broadcasts&rerun=include&time=latenight&region=kansai",
  "/schedule?week=2026-11-16&day=thu&region=bs&rerun=include&clock=real", "/stats", "/search", "/seasons"];
const agents = ["Mozilla/5.0", "Applebot", "Googlebot", "Bingbot", "OAI-SearchBot", "Meta-WebIndexer"];
const durations = [];
let worker = 0, total = 0;
const routes = [...titles.slice(0, 120).map((file) => "/titles/" + file.slice(0, -5)),
  ...slots.slice(0, 20).map((file) => "/slots/" + encodeURIComponent(file.slice(0, -5)))];
for (let pass = 0; pass < 2; pass++) {
  const start = durations.length;
  for (let i = 0; i < routes.length; i += 6) {
    await Promise.all(routes.slice(i, i + 6).map(async (route, j) => {
      const t = performance.now();
      const res = await fetch(origin + route, { headers: { "User-Agent": agents[j] }, redirect: "error" });
      const html = await res.text();
      assert.equal(res.status, 200, route);
      assert.ok(!html.includes('hidden id="S:') && html.includes("<h1") && html.includes("application/ld+json") && html.includes('rel="canonical"') && !html.includes("_vercel/"), route);
      if (res.headers.has("x-airtime-worker")) worker++;
      durations.push(performance.now() - t);
      total += gzipSync(html).length;
    }));
  }
  const d = durations.slice(start).sort((a,b) => a-b);
  console.log("crawl", { pass, count: d.length, p50: d[Math.floor(d.length / 2)], p95: d[Math.floor(d.length * 0.95)], worker });
}
assert.equal(worker, 0);
console.log("mean gzip HTML", Math.round(total / durations.length));
for (const route of ["/titles/0", "/titles/9999999", "/unknown", "/slots/missing", "/seasons/1900-spring", "/channels/not-a-station"]) {
  assert.equal((await fetch(origin + route)).status, 404, route);
}
const live = await fetch(origin + "/api/live");
assert.equal(live.headers.get("x-airtime-worker"), null);
const fresh = (await live.json()).lastSuccessAt;
const health = await fetch(origin + "/api/health");
assert.equal(health.headers.get("x-airtime-worker"), "1");
assert.equal(health.status, fresh && Date.now() - Date.parse(fresh) <= 48 * 3600000 ? 200 : 503);

const browser = await chromium.launch();
const findings = [];
const comparisons = [];
async function visit(path, host, width, colorScheme, capture, mobile) {
  const context = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", colorScheme, reducedMotion: "reduce",
    viewport: { width, height: width < 500 ? 844 : 900 }, isMobile: width < 500, hasTouch: width < 500 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message.slice(0, 100)));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== host) return route.abort();
    if (url.pathname.startsWith("/_vercel/")) return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    if (host === origin && (url.pathname.endsWith(".rsc") || url.searchParams.has("_rsc"))) errors.push("Unexpected RSC");
    return route.continue();
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  if (mobile) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const res = await page.goto(host + path, { waitUntil: "networkidle", timeout: 45000 });
  assert.equal(res.status(), 200, path);
  // A CPU-throttled tab can still be calculating after the last network packet.
  await page.waitForFunction(() => !document.querySelector('main[aria-busy], main [role="status"][aria-live="polite"] noscript') &&
    !document.querySelector('main')?.innerText.includes("指定条件で読み込み中"));
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate(isSnapshot => {
    const main = document.querySelector("main");
    // Compare the common fields, preserving all other text, links and table cells.
    const notes = main.querySelectorAll("[data-source-comment], #members tr > :nth-child(4), #members details");
    const headers = main.querySelectorAll("#history th:nth-child(4)");
    if (isSnapshot) {
      if (notes.length || [...headers].some(h => h.textContent !== "サブタイトル")) throw Error("Unexpected source notes");
    } else {
      notes.forEach(node => node.remove());
      headers.forEach(h => {
        if (h.textContent !== "サブタイトル・備考") throw Error("Unexpected history column");
        h.textContent = "サブタイトル";
      });
    }
    const entries = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")];
    return {
      title: document.title,
      og: ["title","description","image","image:type","image:width","image:height","type","locale","site_name"].map(k => document.querySelector(`meta[property="og:${k}"]`)?.content?.split("?opengraph-image.")[0]),
      canonical: document.querySelector("link[rel=canonical]")?.href,
      description: document.querySelector('meta[name="description"]')?.content,
      json: Array.from(document.querySelectorAll('script[type="application/ld+json"]'), node => JSON.parse(node.textContent)),
      body: main.innerText.replace(/\s+/g," "), rows: Array.from(main.querySelectorAll("tr"), e => e.textContent),
      links: Array.from(main.querySelectorAll("a"), e => e.getAttribute("href")),
      bytes: entries.reduce((n,r) => n + r.decodedBodySize, 0),
      encoded: entries.reduce((n,r) => n + r.encodedBodySize, 0),
      requests: entries.length, fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      ready: Math.max(...entries.map(e => e.responseEnd)), overflow: document.documentElement.scrollWidth > innerWidth + 1
    };
  }, host === origin);
  if (result.overflow || errors.length || !result.body || await page.locator("main [role=alert]").count()) findings.push({ path, host, width, errors, overflow: result.overflow });
  const heap = (await cdp.send("Performance.getMetrics")).metrics.find(m => m.name === "JSHeapUsedSize").value;
  if (mobile) console.log(JSON.stringify({ path, host, bytes: result.bytes, encoded: result.encoded, requests: result.requests, heap, fcp: result.fcp, ready: result.ready }));
  if (capture) {
    const name = `${paths.indexOf(path)}-${width}-${colorScheme}-${host === origin ? "after" : "before"}`;
    await page.screenshot({ path: `${folder}/${name}.png` });
  }
  await context.close();
  return result;
}

try {
  for (const [width, theme] of [[1366,"light"],[1366,"dark"],[390,"dark"],[390,"light"]]) {
    const full = width === 1366 && theme === "light";
    for (const path of paths.slice(0, full ? paths.length : 6)) {
      const args = [width, theme, paths.indexOf(path) < 6, width === 390 && theme === "light"];
      const after = await visit(path, origin, ...args);
      if (compare) {
        const before = await visit(path, baseline, ...args);
        if (path === "/status") {
          // Only the snapshot can omit failed attempts that never made it to publication.
          const liveLead = "実際の取得履歴（停止や失敗もそのまま表示）";
          const snapshotLead = "公開時点の取得履歴です。公開に至らなかった更新の失敗は表示されません。";
          assert.ok(before.body.includes(liveLead) && after.body.includes(snapshotLead));
          assert.equal(after.body, before.body.replace(liveLead, snapshotLead));
          before.body = before.body.replace(liveLead, snapshotLead);
        }
        const diff = ["title","canonical","description","og","json","body","rows","links"].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
        if (diff.length) {
          console.log("difference", path, width, theme, diff);
          await writeFile(`${folder}/${paths.indexOf(path)}-${width}-diff.json`, JSON.stringify({ before, after }));
        }
        comparisons.push({ path, width, theme, diff });
      }
    }
  }
} finally {
  await browser.close();
  await writeFile(folder + "/report.json", JSON.stringify({ comparisons, findings }, null, 2));
}
assert.deepEqual(findings, []);
assert.deepEqual(comparisons.filter(c => c.diff.length), []);
