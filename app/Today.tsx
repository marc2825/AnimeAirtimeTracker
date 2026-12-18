import Link from "next/link";
import type { CSSProperties } from "react";

import { FlagBadges } from "@/components/ui/primitives";
import { WEEKDAY_KEYS, formatIsoDateJa, toAnimeTime, weekdayOf } from "@/domain/time";
import { episodeText, formatStartTime } from "@/lib/format";
import type { ScheduleItem } from "@/server/queries/schedule";
import styles from "./home.module.css";

type TodayItem = Pick<ScheduleItem, "id" | "animeDate" | "animeStartMinute" | "durationMinutes" | "channelShortName" | "titleName" | "titleSlug" | "episodeNumber" | "episodeLabel" | "flagNew" | "flagFinal">;

export function Today({ now, items, unavailable }: { now: Date; items: TodayItem[]; unavailable?: boolean }) {
  const { animeDate: today, animeMinute: nowMinute } = toAnimeTime(now);
  const upcoming = items.filter((item) => item.animeDate === today && item.animeStartMinute + item.durationMinutes > nowMinute).slice(0, 8);
  return (
    <aside className={styles.onAir} aria-labelledby="onair-title">
      <div className={styles.onAirHead}>
        <h2 id="onair-title" className={styles.onAirTitle}>
          今日のこれからの新作
        </h2>
        <span className={styles.onAirMeta}>
          {formatIsoDateJa(today, { withWeekday: true })}・関東地上波
        </span>
      </div>
      {upcoming.length === 0 ? (
        <p className={styles.onAirEmpty}>{unavailable ? "今日の放送情報は更新待ちです。" : "本日（5時切替）の関東地上波の新作放送は終了しました。"}</p>
      ) : (
        <ol role="list" className={styles.onAirList} style={{ "--rows": Math.ceil(upcoming.length / 2) } as CSSProperties}>
          {upcoming.map((item) => {
            const live = item.animeStartMinute <= nowMinute;
            return (
              <li key={item.id} className={styles.onAirItem}>
                <span className={styles.onAirTime}>
                  {formatStartTime(item.animeStartMinute, "anime")}
                  {live ? <span className={styles.live}>放送中</span> : null}
                </span>
                <span className={styles.onAirChannel}>{item.channelShortName}</span>
                <span className={styles.onAirMain}>
                  <Link href={`/titles/${item.titleSlug}`} className={styles.onAirName}>
                    {item.titleName}
                  </Link>
                  <span className={styles.onAirSub}>
                    {episodeText(item.episodeNumber, item.episodeLabel)}
                    <FlagBadges flagNew={item.flagNew} flagFinal={item.flagFinal} compact />
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <Link href={`/schedule?day=${WEEKDAY_KEYS[weekdayOf(today)]}`} className={styles.onAirMore}>
        今日の番組表をすべて見る →
      </Link>
    </aside>
  );
}
