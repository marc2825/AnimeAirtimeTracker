import type { NextConfig } from "next";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";

import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Dataset changes only when the ingest job runs (a few times per day).
  cacheLife: {
    dataset: { stale: 300, revalidate: 3_600, expire: 86_400 }
  },
  serverExternalPackages: ["pg"],
  // Pages that read data stream their metadata into <body> for most visitors. Search engines document <head> as
  // the place for rel=canonical, so Googlebot joins Next.js's default list of crawlers that get blocking metadata
  // in <head> (Bingbot is already on it). The default list is imported, so it follows Next.js upgrades.
  htmlLimitedBots: new RegExp(`${HTML_LIMITED_BOT_UA_RE.source}|Googlebot`, HTML_LIMITED_BOT_UA_RE.flags),
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  }
};

export default nextConfig;
