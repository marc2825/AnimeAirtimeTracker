import type { Metadata } from "next";
import { createElement, type ComponentType } from "react";
import { prerender } from "react-dom/static";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SITE_DESCRIPTION, SITE_NAME, absoluteUrl } from "@/lib/site";
import { themeScript } from "@/lib/theme";
import { setPathname } from "@/static/navigation";
import layout from "../../app/layout.module.css";
import type { Assets } from "./package";

type Props = { params: Promise<{ slug: string; season: string }>; searchParams: Promise<Record<string, string>> };
export type Page = {
  default: ComponentType<Props>;
  metadata?: Metadata;
  generateMetadata?: (props: Props) => Promise<Metadata>;
};

export async function documentFor(page: Page, route: string, assets: Assets, data: { index?: string; day?: string; home?: string }) {
  setPathname(route);
  const slug = route.split("/").at(-1)!;
  const props: Props = { params: Promise.resolve({ slug, season: slug }), searchParams: Promise.resolve({}) };
  const meta = page.generateMetadata ? await page.generateMetadata(props) : page.metadata;
  const missing = route === "/404";
  const canonical = absoluteUrl(route.split("/").map(encodeURIComponent).join("/"));
  if (!missing && (!meta?.alternates?.canonical || absoluteUrl(String(meta.alternates.canonical)) !== canonical)) {
    throw new Error(`Canonical mismatch: ${route}`);
  }
  const title = missing ? "ページが見つかりません" : meta?.title ? `${meta.title} | ${SITE_NAME}` : `${SITE_NAME} — TVアニメの放送枠一覧・年表と編成統計`;
  const description = meta?.description ?? SITE_DESCRIPTION;
  const errors: unknown[] = [];
  const { prelude } = await prerender(
    <html lang="ja">
      {/* eslint-disable-next-line @next/next/no-head-element -- standalone HTML, outside Next */}
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#17171c" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#060608" />
        <meta name="format-detection" content="telephone=no" />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta name="application-name" content={SITE_NAME} />
        {missing ? <meta name="robots" content="noindex" /> : <link rel="canonical" href={canonical} />}
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:site_name" content={SITE_NAME} />
        <meta property="og:type" content="website" />
        <meta property="og:locale" content="ja_JP" />
        <meta property="og:url" content={canonical} />
        <meta property="og:image" content={absoluteUrl("/opengraph-image.png")} />
        <meta property="og:image:type" content="image/png" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={absoluteUrl("/twitter-image.png")} />
        {process.env.GOOGLE_SITE_VERIFICATION && <meta name="google-site-verification" content={process.env.GOOGLE_SITE_VERIFICATION} />}
        {process.env.BING_SITE_VERIFICATION && <meta name="msvalidate.01" content={process.env.BING_SITE_VERIFICATION} />}
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-icon.png" />
        <link rel="stylesheet" href={`/assets/${assets.style}`} />
        <script type="module" defer src={`/assets/${assets.js}`} />
      </head>
      <body data-index={data.index} data-day={data.day} data-home={data.home}>
        <a href="#main" className={layout.skipLink}>本文へスキップ</a>
        <div id="masthead" style={{ display: "contents" }}><SiteHeader /></div>
        <div id="live" style={{ display: "contents" }} />
        <main id="main" className={layout.main}>
          {data.index && <noscript>表示は標準条件です。検索・絞り込みには JavaScript が必要です。</noscript>}
          {createElement(page.default, props)}
        </main>
        <div id="footer" style={{ display: "contents" }}><SiteFooter /></div>
      </body>
    </html>, { onError: (error) => { errors.push(error); } }
  );
  const html = await new Response(prelude).text();
  if (errors.length) throw new AggregateError(errors, route);
  return html;
}
