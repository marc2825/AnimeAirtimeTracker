import { NextResponse, type NextRequest } from "next/server";

import { routeExists } from "@/lib/route-guards";

/**
 * Answers URLs that cannot exist with a real 404 before the page streams (a streamed page is already `200`
 * when it finds out). No database access here: see src/lib/route-guards.ts.
 */
export function proxy(request: NextRequest) {
  if (routeExists(request.nextUrl.pathname)) return NextResponse.next();
  // No route matches this path, so the router renders app/not-found.tsx with status 404.
  return NextResponse.rewrite(new URL("/__not-found", request.url));
}

export const config = {
  // Skip the proxy on normal title traffic. Malformed IDs must still return 404 for streaming bots.
  matcher: ["/titles/((?![1-9][0-9]{0,6}/?$).*)", "/seasons/:path+", "/channels/:path+", "/analysis/:path+"]
};
