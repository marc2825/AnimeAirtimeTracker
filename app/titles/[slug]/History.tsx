"use client";

import { Disclosure } from "@/components/ui/controls";
import { Badge, FlagBadges } from "@/components/ui/primitives";
import { WEEKDAY_LABELS } from "@/domain/time";
import { episodeText, formatDateShort, formatStartTime } from "@/lib/format";
import type { TitleBroadcastRow } from "@/server/queries/titles";

import styles from "./title.module.css";

// Keep the entire table in server-rendered HTML but send rows, not hundreds of element trees, in Flight.
export function History({ groups }: { groups: { slug: string; name: string; broadcasts: TitleBroadcastRow[] }[] }) {
  const showComments = process.env.STATIC_SITE !== "true";
  return (
    <div className={styles.histories}>
      {groups.map((group, index) => (
        <Disclosure
          key={group.slug}
          defaultOpen={index === 0}
          summary={
            <span className={styles.historySummary}>
              <strong>{group.name}</strong>
              <span className="muted">{group.broadcasts.length}件</span>
            </span>
          }
        >
          <div className={styles.tableWrap} role="region" aria-label={`${group.name}の放送履歴`} tabIndex={0}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">放送日</th>
                  <th scope="col">時刻</th>
                  <th scope="col">話数</th>
                  <th scope="col">{showComments ? "サブタイトル・備考" : "サブタイトル"}</th>
                  <th scope="col">区分</th>
                </tr>
              </thead>
              <tbody>
                {group.broadcasts.map((b) => (
                  <tr key={b.id} className={b.deleted || b.missing ? styles.struck : undefined}>
                    <td className="mono">
                      {formatDateShort(b.animeDate)}
                      <span className={b.animeWeekday === 5 ? "sat" : b.animeWeekday === 6 ? "sun" : "muted"}>({WEEKDAY_LABELS[b.animeWeekday]})</span>
                    </td>
                    <td className="mono">{formatStartTime(b.animeStartMinute, "anime")}</td>
                    <td className="mono">{episodeText(b.episodeNumber, b.episodeLabel) ?? "—"}</td>
                    <td>
                      <div className={styles.subtitleCell}>
                        {b.subtitle ? <span>「{b.subtitle}」</span> : null}
                        {/* Syoboi prefixes notable notes with "!" */}
                        {showComments && b.comment ? <span className={styles.comment} data-source-comment="">{b.comment.replace(/^!+\s*/, "")}</span> : null}
                      </div>
                    </td>
                    <td>
                      <span className={styles.flagCell}>
                        <FlagBadges flagNew={b.flagNew} flagFinal={b.flagFinal} isRerun={b.isRerun} rerunBasis={b.rerunBasis} flagNote={b.flagNote} />
                        {b.deleted ? <Badge tone="danger" variant="outline">削除</Badge> : null}
                        {b.missing ? <Badge tone="danger" variant="dashed" title="出典の再取得で見つからなくなった放送">消失</Badge> : null}
                        {b.revisionCount > 0 ? <Badge title="本サイトが観測した変更回数">変更{b.revisionCount}</Badge> : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Disclosure>
      ))}
    </div>
  );
}
