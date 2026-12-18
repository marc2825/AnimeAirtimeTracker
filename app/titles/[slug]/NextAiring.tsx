"use client";

import { useEffect, useState } from "react";

import { FlagBadges } from "@/components/ui/primitives";
import { formatIsoDateJa } from "@/domain/time";
import { episodeText, formatStartTime } from "@/lib/format";
import { nextAiring } from "@/lib/title-headline";
import type { TitleBroadcastRow } from "@/server/queries/titles";

import styles from "./title.module.css";

type Candidate = Pick<TitleBroadcastRow, "startAt" | "animeDate" | "animeStartMinute" | "episodeNumber" | "episodeLabel" | "isRerun" | "deleted" | "missing">;
type Group = { channel: { shortName: string }; broadcasts: Candidate[] };

export function NextAiring({ groups }: { groups: Group[] }) {
  const [next, setNext] = useState<ReturnType<typeof nextAiring<Group>>>(null);
  useEffect(() => {
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const now = new Date();
      const candidate = nextAiring(groups, now);
      setNext(candidate);
      if (candidate) timer = window.setTimeout(update, Math.min(candidate.airing.startAt.getTime() - now.getTime(), 3_600_000));
    }
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [groups]);
  if (!next) return null;
  return (
    <p className={styles.headlineFact}>
      <span className={styles.headlineLabel}>次回の放送</span>
      <span>
        {formatIsoDateJa(next.airing.animeDate, { withWeekday: true })} <span className="mono">{formatStartTime(next.airing.animeStartMinute, "anime")}</span>
      </span>
      <span>{next.group.channel.shortName}</span>
      {episodeText(next.airing.episodeNumber, next.airing.episodeLabel) ? <span className="mono">{episodeText(next.airing.episodeNumber, next.airing.episodeLabel)}</span> : null}
      <FlagBadges isRerun={next.airing.isRerun} />
    </p>
  );
}
