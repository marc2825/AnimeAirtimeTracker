# アニメ放送枠観測所 — Anime Airtime Tracker

[![CI](https://github.com/marc2825/AnimeAirtimeTracker/actions/workflows/ci.yml/badge.svg)](https://github.com/marc2825/AnimeAirtimeTracker/actions/workflows/ci.yml)

日本のテレビアニメの**放送枠**と**放送編成**の歴史・変遷・統計を横断的に調べられる専門データベースです。一般的なアニメ情報サイト・番組表サイトではなく、蓄積したデータの体系化、出典に記載された枠と推定枠の区別、長期の時系列、地域・局・時間帯の比較、条件を明記した再現できる集計に重点を置いています（方針は [docs/roadmap.md](docs/roadmap.md)）。今週の番組表は日常の入口として提供します。番組データは[しょぼいカレンダー](https://cal.syoboi.jp/)の公式の非HTMLインターフェースから取得し、放送枠・統計・分析は本サイトが算出します。

**公開サイト: <https://anime-airtime-tracker.marckono2825-033.workers.dev>** — 2000年冬クール以降のデータ（出典の登録がそろうのは2006年以降）を掲載し、6時間ごとに差分更新を予定しています（[データ更新状況](https://anime-airtime-tracker.marckono2825-033.workers.dev/status)）。

## できること

- **週間番組表** — 局×時刻の番組表（アニメ時刻 25:30 表記、24時の日付変更線、現在時刻線）と週間リスト。関東・関西・BS・CS、系列、時間帯（深夜アニメなど）、放送時間、再放送の有無、実時刻表示をURLで共有可能
- **放送枠の年表** — 「ノイタミナ」などの枠で、クールごとにどの作品が放送され、時刻がいつ動いたか。出典記載枠と推定枠を区別し、判定根拠を表示
- **編成統計** — 曜日×時間帯ヒートマップ、同時放送数、局別本数、クール別・時間帯別の推移、クール間の比較、関東と関西の放送時差。時間帯・系列・放送局・放送時間で絞り込め、集計単位と対象範囲を必ず明示
- **検索・作品ページ** — 作品・放送・枠の検索、局別の放送履歴と観測した変更
- **クール別の新作・放送局ページ** — クールごとの新作を曜日別に、局ごとの本数の推移・時間帯・放送枠をまとめて表示
- **分析** — 蓄積したデータから一つの問いを調べるページ（例: 深夜アニメの長期的な変遷）。対象・単位・定義・データの限界・確かめ方を必ず明記し、結論はデータから計算

## 技術スタック

Next.js 16 (App Router, Cache Components) · React 19 · TypeScript 6 · PostgreSQL 18 · Prisma 7 · Vitest 5 · Playwright · Node.js 24

本番は Cloudflare Workers Static Assets で HTML と分割 JSON を配信します。GitHub Actions は非公開 R2 の暗号化スナップショットを一時的な PostgreSQL 18 に復元し、取得・保存と静的生成を行います。公開版はデータベースに接続せずに閲覧できます。

[運用概要](docs/operations.md) · [更新・監視・復旧](docs/static-delivery.md#更新と障害対応) · [移行時のデータ照合](docs/static-recovery.md)

## 開発環境のセットアップ

```bash
nvm use                 # Node 24
npm ci
cp .env.example .env
npm run db:local        # 別ターミナル: 組み込みPostgreSQL (Docker不要, :54320)
npm run db:deploy       # マイグレーション
npm run db:fixtures     # オフラインのサンプル（記録済みの実データ1日分）を投入
npm run dev             # http://localhost:3000
```

実データを取得する場合は `.env` の `SYOBOI_USER_AGENT` を設定してから `npm run ingest -- season`（今期、約20リクエスト）。取得元のルールと手順は [docs/data-pipeline.md](docs/data-pipeline.md)。

## テスト・ビルド

```bash
npm run lint && npm run typecheck && npm test && npm run build
npm run test:db         # DB統合テスト（TEST_DATABASE_URL、DB名に "test" を含むこと）
npm run build && npm run test:e2e
npm run test:e2e:static # 同じ記録済み fixtures とローカルテストDBを使用（Wrangler）
npm run screenshots     # 画面確認（PC/タブレット/スマホ × ライト/ダーク）
```

## ドキュメント

- [CHANGELOG.md](CHANGELOG.md) — これまでの主な変更
- [docs/roadmap.md](docs/roadmap.md) — 今後の開発予定と優先度
- [docs/README.md](docs/README.md) — プロダクト、アーキテクチャ、データモデル、データ取得、デザインシステム、運用
- [AGENTS.md](AGENTS.md) — コーディングエージェント向けの規則

## データとクレジット

- 番組データ: しょぼいカレンダー（有志による手入力の番組表）。同サイトの[利用について](https://docs.cal.syoboi.jp/about/)と[botについて](https://docs.cal.syoboi.jp/rule/bot/)に従って取得しています。HTMLのスクレイピングは行いません。
- 放送枠の判定・再放送の推定・統計は本サイトの算出であり、出典や放送局の見解ではありません。
- 作品画像は使用していません。

## 訂正・問い合わせ

- 本サイトの判定・表示の誤りや不具合: [GitHub Issues](https://github.com/marc2825/AnimeAirtimeTracker/issues/new/choose)
- 放送データ自体の誤り: しょぼいカレンダーで修正されると、次回の取得で反映されます。
- セキュリティ上の問題: 公開Issueにせず [SECURITY.md](SECURITY.md) の方法で連絡してください。

## ライセンス

ソースコードは [MIT License](LICENSE) です。番組データ（しょぼいカレンダー由来）と、本サイトが算出した放送枠・統計の値には適用されません。番組データの扱いは出典の[利用について](https://docs.cal.syoboi.jp/about/)に従ってください。
