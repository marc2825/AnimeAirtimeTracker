"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import type { WindowAiring } from "@/server/queries/seasons";

import { NowAiringBanner } from "./NowAiringBanner";
import { StaleNotice } from "./StaleNotice";

type LiveData = { lastSuccessAt: string | null; airings: WindowAiring[] };
const LiveContext = createContext<LiveData | null | undefined>(undefined);

export function useLiveData() {
  return useContext(LiveContext);
}

/** Fetch once per layout, including across client navigation. Pause refreshes in background tabs. */
export function LiveLayout({ children }: { children: ReactNode }) {
  const [data, setData] = useState<LiveData | null>();
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let nextRefresh = 0;
    let loading = false;
    async function refresh() {
      window.clearTimeout(timer);
      if (document.hidden || loading) return;
      if (Date.now() >= nextRefresh) {
        loading = true;
        try {
          const response = await fetch("/api/live", { signal: controller.signal });
          if (!response.ok) throw new Error("Live data unavailable");
          setData(await response.json());
          nextRefresh = Date.now() + 3_600_000;
        } catch {
          if (controller.signal.aborted) return;
          setData(null);
          nextRefresh = Date.now() + 300_000;
        } finally {
          loading = false;
        }
      }
      if (!document.hidden && !controller.signal.aborted) timer = window.setTimeout(refresh, nextRefresh - Date.now());
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return (
    <LiveContext.Provider value={data}>
      <StaleNotice status={data} />
      {data?.airings.length ? <NowAiringBanner airings={data.airings} /> : null}
      {children}
    </LiveContext.Provider>
  );
}
