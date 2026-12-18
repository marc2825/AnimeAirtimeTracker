"use client";

import Link from "next/link";

import { formatDateTime } from "@/lib/format";

import { useLiveData } from "./NowAiring";
import styles from "./SiteFooter.module.css";

export function Freshness() {
  const status = useLiveData();
  if (status === undefined) return <p className={styles.freshness}>&nbsp;</p>;
  if (!status) return <p className={styles.freshness}>データ更新状況を取得できませんでした</p>;
  return (
    <p className={styles.freshness}>
      <span className={styles.dot} aria-hidden="true" />
      データ最終更新 {status.lastSuccessAt ? <time dateTime={status.lastSuccessAt}>{formatDateTime(new Date(status.lastSuccessAt))}</time> : "—"}
      <Link href="/status" className={styles.statusLink}>
        更新状況
      </Link>
    </p>
  );
}
