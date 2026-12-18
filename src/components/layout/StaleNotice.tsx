import Link from "next/link";

import { isDataStale } from "@/domain/freshness";
import { formatDateTime } from "@/lib/format";

import styles from "./StaleNotice.module.css";

export function StaleNotice({ status }: { status?: { lastSuccessAt: string | null } | null }) {
  const lastSuccessAt = status?.lastSuccessAt ? new Date(status.lastSuccessAt) : null;
  if (!status || !isDataStale(lastSuccessAt)) return null;
  return (
    <div className={styles.notice} role="status">
      <p className={`container ${styles.inner}`}>
        <strong>データの更新が止まっています</strong>
        <span>
          {lastSuccessAt ? `最終更新 ${formatDateTime(lastSuccessAt)}。` : "まだ取得に成功していません。"}
          表示はその時点のデータで、その後の放送予定の変更は反映されていません。
        </span>
        <Link href="/status" className="inline-link">
          更新状況
        </Link>
      </p>
    </div>
  );
}
