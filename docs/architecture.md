# Architecture

Production uses [Cloudflare Workers Static Assets](static-delivery.md) and a private R2 checkpoint. GitHub Actions restores a temporary PostgreSQL 18 copy, runs the importer and generates HTML and JSON. Static assets serve the normal pages and live snapshot. The Worker handles freshness and missing routes. The Next.js diagram below describes local development and the retained legacy application.

```
Syoboi Calendar db.php (XML)
   │  serial queue · ≥3 s after each response + jitter · 429/Retry-After · backoff · identifying UA
   ▼
src/ingest   plan windows → fetch → parse/validate (Result/Code, zod) → normalize → upsert (tx) → derive
   │  RawPayload (gzip+sha256) · FetchLog · ImportRun · CoverageWindow · BroadcastRevision
   ▼
PostgreSQL (Prisma 7 + @prisma/adapter-pg)
   ▲  src/server/queries/*  — "use cache" + cacheLife("dataset") + cacheTag("dataset")
   │
Next.js 16 App Router — Server Components; client components only for interaction
```

## Optional static delivery

The [static publisher](static-delivery.md) runs separately from Next. Only the publisher reads a local PostgreSQL restore. It renders the existing React views with `react-dom/static`, compiles local fonts and CSS Modules, and replaces Next navigation and request caches at bundle time. The browser bundle refuses server, Prisma and ingestion imports. `src/static/reader.ts` loads content-addressed, public projections for query URLs. Both paths share the rules in `src/domain`, `src/lib/programming.ts` and `src/lib/premieres.ts`. Keep the pre-rendered default view and its browser query results in sync when changing a filter.

`npm run build` remains database-independent. The separate `npm run static:build` is a data publication command. It writes to `out/current/public` via a staged release. Only this directory is public. The Worker handles health and missing URLs. The encrypted database, restore tests and deployment are confined to the opt-in ingestion job.

## Layers

| Layer | Path | May depend on | Notes |
| --- | --- | --- | --- |
| Domain | `src/domain` | nothing | Pure functions; all time/statistics/slot semantics and their tests |
| Ingest | `src/ingest`, `scripts/ingest.ts` | domain, Prisma | The only code that talks to the source |
| Server queries | `src/server` | domain, Prisma | The only code pages use to read the DB |
| UI | `app`, `src/components`, `src/styles`, `src/lib` | domain (types/formatting), server queries | No Prisma imports in components |

## Rendering and caching

The [route inventory](performance.md#静的配信に向けた引き継ぎ) maps each route to its clock, URL and database dependencies, including candidates for static delivery.

- Next.js 16.5.2 uses `cacheComponents` and `partialPrefetching`. Filters, regions and current-season cutoffs still run inside request-time Suspense boundaries. Static information pages need no database or request-time clock.
- Title and slot details opt into [on-demand static generation](https://nextjs.org/docs/app/guides/incremental-static-regeneration-cache-components) with `ensureStatic = "navigation"`. Each returns one reserved, database-free 404 from `generateStaticParams` for build validation. **No database is needed at build time.** Exercise real slugs in E2E, since validation of these placeholders skips the data path. An ordinary first request waits for the complete page. The HTML and Flight payload can then be reused for that slug. Query strings never select detail content. Large result lists disable link prefetch for details to avoid speculative work.
- Metadata and body share a request via React `cache`. The SQL projection includes episode subtitles and indexed revision counts without loading revision records. Membership joins avoid fetching entire titles and slot profiles. History tables and timelines still render in HTML, with rows in the client payload in place of repeated element trees.
- The shared layout has no server clock. After hydration the browser reads `/api/live` for the last successful import and the next two hours of on-air candidates. The server selects overlapping airings from a day-keyed window extending past 05:00 JST. Browser visibility controls hourly refreshes. On-air selection still uses [start, end) and dismissal expires at the next 05:00 JST. Title pages pass upcoming candidates from their cached schedule to a timer that selects the next valid start and advances at that instant. Changes to the schedule itself require refreshed data.
- Cached queries and the rendered `/slots` list use `datasetCacheProfile()` in `src/server/cache.ts`. It applies the `dataset` tag and the profile from `next.config.ts` (stale 5 min, revalidate 60 min, expire 1 day). Ingestion does not invalidate the tag. A request after the revalidation interval triggers a refresh. New imports can take longer to appear.
- The in-memory cache is per instance. A query cache miss reads from Neon and uses its transfer allowance. Queries over many airings let the database aggregate (the season trend reads title × season × start-minute counts, the slot list one row per slot with its seasons as arrays), and DB tests check that each aggregate equals what the code computed from full rows. Measured on a copy of production (2026-11-24), a cold read of the 20 main pages sends 3.8 MB from the database (18.3 MB before). `robots.txt` keeps crawlers off query-string variants (`Disallow: /*?`), which are endless and each a fresh read; the sitemaps list only clean paths.
- **Search engines** (`src/lib/seo.ts`). Every indexable page has its own title, description and canonical URL. Titles and descriptions use the words people search with (a title page is 「作品名の放送日時・放送局」, its description states the first airing, the number of channels and the regular slot from stored airings; a season page is 「2026年秋アニメ一覧（新作・曜日別）」), and leave out what is not stored. JSON-LD:
  - `WebSite` with the English alternate name and a `SearchAction` for `/search?q=` on the home page;
  - `BreadcrumbList` mirroring the visible breadcrumbs on title, slot, channel, season and analysis pages;
  - on title pages, the work from stored source facts only (`TVSeries` / `Movie` / `CreativeWork` from the source category; names; the source's first and last broadcast year and month for TV series; the official site and the source page as `sameAs`);
  - an `ItemList` of member titles on slot pages;
  - `Dataset` on analysis pages (no license claimed).

  Streamed routes can place metadata in `<body>` for visitors. Googlebot joins Next.js's list of crawlers that get it in `<head>` (`htmlLimitedBots` in `next.config.ts`), so `rel=canonical` is where search engines read it. Next 16.5.2 bypasses PPR for HTML-limited bots including Applebot, Googlebot and Bingbot, even on the two detail routes. The home page `<h1>` holds the site name and 「TVアニメの放送枠一覧と年表・編成統計」, and its description is always shown, not folded away.
- **Sitemaps** (`src/lib/sitemap.ts`, `src/server/sitemaps.ts`). `/sitemap.xml` is an index of four child sitemaps:
  - `/sitemaps/static.xml`: the fixed pages and analyses;
  - `/sitemaps/seasons.xml`: seasons up to the next one, and the tracked channels;
  - `/sitemaps/slots.xml`;
  - `/sitemaps/titles.xml`.

  Rules:
  - `/terms`, `/privacy`, `/status` and `/search` are left out. They outranked the home page for the site's own name; the pages stay, without noindex.
  - A title is listed when it has at least 4 live airings, belongs to a slot, or has an airing in the last 60 days or later. That is 5,668 of 6,486 titles on a 2026-11-21 copy; the rest are mostly single TV showings of films and OVAs, still linked and indexable.
  - `lastmod` is the last BroadcastRevision of the airings behind the page: per channel, per season, per slot (members' airings on the member's channel) and per title (or the title row's own update). `Broadcast.updatedAt` is not used, since every re-fetch touches it. Data pages among the fixed ones use the last change to any airing; `/about` has none.
  - A date later than the request is dropped: a slot's latest airing day used to put upcoming dates in the sitemap.
- **Status codes.** A streamed page has sent `200` with its shell before data is read, so a page cannot turn into a `404`/`5xx` afterwards. Hence:
  - `proxy.ts` answers URLs that cannot exist with a real `404` before rendering, from the URL alone (`src/lib/route-guards.ts`): malformed title IDs, unknown channels, seasons outside 2000 winter … next season. It never reads the database (proxies must not rely on shared state).
  - Valid numeric title paths skip the proxy. Absent records return 404 on blocking static generation. Streamed responses can still show the not-found UI with `noindex` after a 200.
  - A database failure is never shown as "not found" or as empty data: data components show a "読み込めませんでした" notice or throw to `app/error.tsx` (which adds `noindex`), and `generateMetadata` falls back to a neutral, `noindex` title. Route handlers that are not streamed answer `503`: `/api/health`, and the child sitemaps `/sitemaps/*.xml` (with `Retry-After`, so crawlers keep the last good sitemap instead of a shortened one). The index `/sitemap.xml` reads no data.
- **Stale data.** The site-wide notice compares cached `getImportFreshness()` data with the browser clock. Both `/status` and `/api/health` evaluate freshness on the server at request time (`src/domain/freshness.ts`). If no import has succeeded or the last success is over 48 h old, pages show a warning and `/api/health` returns HTTP 503. Pages keep serving the last good data. Cached status can delay detection of a database outage or recovery.
- **Limits.** Search text ≤ 80 characters (LIKE wildcards in it are matched literally, whitespace runs collapsed), search pages ≤ 100 (`MAX_SEARCH_PAGE`; later pages answer with a notice without querying), slugs validated; the web's database client cancels any statement after 15 s (`src/server/db.ts`; ingestion and migrations have no limit). `/slots` caches its rendered list per filter, since rendering 866 slots cost more than the cached reads.

## Key decisions

| Decision | Why | Alternatives considered |
| --- | --- | --- |
| Keep Next.js + PostgreSQL + Prisma, upgrade to current majors | Matches existing work; maintained; team familiarity | Static export (search/filters would need client-side data), Drizzle (unnecessary churn) |
| CSS Modules + design tokens, no UI framework | Dense custom layouts (grid, timeline); zero runtime; fewer dependencies | Tailwind/shadcn (fine, but adds a second styling vocabulary for little gain here) |
| Server-rendered CSS/SVG charts | Heatmaps and bars are simple; SSR-friendly; accessible table twins | Recharts/D3 (bundle size, client-only rendering) |
| No admin web UI in v1 | Avoids an authenticated surface; corrections are reviewed files; ops via CLI | Auth-protected admin (more attack surface and work than value right now) |
| Raw responses stored in PostgreSQL (gzip) | Single store, replayable, small (MBs) | Object storage (another service to operate) |
| Slots derived, not hand-entered | Every slot is traceable to source text or a published rule | Hand-curated slot master (unverifiable at scale) |
| Embedded PostgreSQL for local dev | Works without Docker (the original dev machine has none) | Docker Compose (supported implicitly: any PostgreSQL ≥ 16 works) |

## Security

- Read-only public site; no write endpoints, no forms that mutate state, no user data.
- Security headers in `next.config.ts` (CSP without nonces, `frame-ancestors 'none'`, HSTS, nosniff, Referrer-Policy, Permissions-Policy); `X-Powered-By` disabled.
- All URL parameters are whitelisted/validated (`src/lib/search-params.ts`) before reaching queries; SQL uses Prisma parameter binding (`Prisma.sql`).
- `/admin` does not exist (404). Secrets only via environment variables; `.env*` ignored.
- Dependency updates via Dependabot; `npm audit --omit=dev` reported 0 vulnerabilities at release.
