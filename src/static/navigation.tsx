import type { ComponentProps } from "react";

let path = "/";
export function setPathname(value: string) { path = value; }
export function usePathname() { return typeof location === "undefined" ? path : location.pathname; }
export function useRouter() { return { push: (href: string) => location.assign(href) }; }
export function notFound(): never { throw new Error(`Unexpected missing record at ${path}`); }

// Native document navigation. No Flight requests, prefetch or router runtime.
export default function Link({ prefetch, scroll, ...props }: ComponentProps<"a"> & { prefetch?: boolean; scroll?: boolean }) {
  void prefetch;
  void scroll;
  return <a {...props} />;
}

// The standalone renderer and browser have no Next request or cache.
export function io() {}
export function connection() {}
export function cacheLife() {}
export function cacheTag() {}
export function datasetCacheProfile() {}
