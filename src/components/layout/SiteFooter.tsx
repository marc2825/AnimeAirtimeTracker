import Link from "next/link";

import { CHANGELOG_URL, REPOSITORY_URL, SITE_NAME, SOURCE_NAME, SOURCE_URL } from "@/lib/site";

import { Freshness } from "./Freshness";
import styles from "./SiteFooter.module.css";

export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className={`container ${styles.inner}`}>
        <div className={styles.about}>
          <p className={styles.name}>{SITE_NAME}</p>
          <p className={styles.attribution}>
            番組データ:{" "}
            <a href={SOURCE_URL} className="inline-link" rel="noopener" target="_blank">
              {SOURCE_NAME}
            </a>
            （有志による手入力データ）。放送枠・統計は本サイトが算出したものです。
          </p>
          <Freshness />
        </div>
        <nav className={styles.links} aria-label="フッター">
          <Link href="/seasons">クール別の新作</Link>
          <Link href="/channels">放送局</Link>
          <Link href="/about">このサイトについて</Link>
          <Link href="/about#method">方法論と定義</Link>
          <Link href="/about#limits">データの限界</Link>
          <Link href="/status">データ更新状況</Link>
          <Link href="/about#corrections">訂正・問い合わせ</Link>
          <Link href="/terms">利用規約・免責事項</Link>
          <Link href="/privacy">プライバシーポリシー</Link>
          <a href={CHANGELOG_URL} rel="noopener" target="_blank">
            更新履歴
          </a>
          <a href={REPOSITORY_URL} rel="noopener" target="_blank">
            ソースコード
          </a>
        </nav>
      </div>
    </footer>
  );
}
