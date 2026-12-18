# 静的配信の選定・検証と移行手順

**2026年12月18日確認。本番の切り替えは未実施。** 既定の Next.js と Neon を残し、移行先には Cloudflare Workers Static Assets、非公開 R2、更新時だけの PostgreSQL 18 を選んだ。定期取得は既存の GitHub Actions で行う。独自ドメイン代・税を除く米ドル建ての試算では月 $0 が目標。R2 は無料枠付きの従量課金で、支払い設定も実サービスの利用量も未確認。

## 出発点

[PR #74](https://github.com/marc2825/AnimeAirtimeTracker/pull/74) のマージ後の main（`57db1aa`）が比較元。直近の変更は作品・放送枠のオンデマンド生成、放送中と鮮度の共通取得、集計SQLの軽量化など。[同じ120作品のローカル再訪](performance.md)は CPU 2,013 → 799 ms で SQL 0回。一方、異なる120作品の初回は 2,741 → 2,999 ms、SQL 478回、受信1.647 MB。Applebot と Googlebot の反復ではそれぞれ20回中 Next の HIT が0件。HTML限定Botの処理と初見URLを考慮する必要がある。

12月16日の Neon 転送制限、18日の Vercel CPU 使用率75%は依頼者の観測。12時間6,200リクエストは最適化前であり、マージ後の本番CPU・リクエスト・Neon転送は未取得。以下では旧観測値を負荷シナリオの単位にだけ使う。実際の請求予測には切り替え前後の各7日間を同じ曜日・UA・経路ごとに採り、初回URL、再訪、静的ヒット、404、CPUと転送量を分けて見直す。

## 選択肢

G のみ全件で計測した。その他の所要時間・難易度は構成からの評価。A〜C の検索は都度DBに到達し得る。D〜G は同等のHTMLを生成すれば、初期表示・SEO・クライアント検索の特性はほぼ同じ。静的な候補は1日最大5回の通常更新を想定した。

| 案 | 月額・商用、転送と実行費 | 初期表示・検索・拡大時の限界 | 生成・保守・復旧 |
| --- | --- | --- | --- |
| A Vercel + Neon | 現状 $0、広告開始時は原則 Pro $20〜とDB。CPU月4時間、Neon月5 GBが課題 | SSR/ISRで本文あり。SQL検索を維持。初回・一部Bot・条件URLでCPUとDB受信が増す | 移行不要。コード変更時に Next ビルド。オンデマンド生成と月次バックアップ。DB停止時は未生成ページに弱い |
| B Workers + OpenNext + Neon | Free に収まれば $0、Paid $5〜とDB。商用条件は下記。Free の10 ms CPUとDB転送が残る | キャッシュ外でネットワーク往復とSQL。アダプターの互換性、バンドル上限、SEO応答の実測が必要 | 中〜高難度。Next ビルドと変換、キャッシュ管理。Neon復元。DB障害の影響あり |
| C Workers + D1 | Free $0、Paid $5〜。広告は下記条件。行スキャンと索引更新も計上 | SQL検索とSSRは可能。全期間集計・検索の行数と関数CPUが制約。単一DBの無料容量が小さい | 高難度。SQL・型・Prisma・移行履歴を検証し直す。コードをデプロイしDBは別更新。Time Travel とエクスポートが必要 |
| D 静的 + Neon | Free $0の可能性。通常閲覧のSQLと関数は0。更新時の差分抽出と集計に月5 GBの予算 | 静的本文、条件検索は端末。DB停止でも既存版は閲覧可能 | 中難度。公開約9千ファイルが目安。カーソル・訂正・派生枠の依存管理が必要。Neonの復元と静的版の再公開 |
| E 静的 + SQLite + 非公開R2 | 無料枠内 $0。SQLiteを更新時だけローカルで開きR2に保存 | 静的。閲覧数とDB負荷を分離。履歴DB全体のブラウザ転送は不要 | 高難度。JSONB、MODE、日時、配列、ロックの移植と同値検査が必要。閉じたDBの整合性検査と世代復元 |
| F 静的HTML + JSON + 公開用R2 + Worker | $0〜。各JSON取得をWorker経由にすると日10万件、R2のClass Bやキャッシュ失効が制約 | 大容量化に強い。別オリジンではCORS・CSP・キャッシュと追加往復に注意 | 中難度。HTML配備とR2への分割アップロードの順序、版ポインタ、別途正本DBの退避が必要 |
| **G 静的HTML + JSON + 非公開R2 + 一時PostgreSQL** | **試算 $0**。通常閲覧のSQL・関数・R2操作は0。Workerは不一致URLと監視用 | 事前生成本文、共有条件は端末で復元。検索・統計の端末転送増とファイル上限を管理 | 中難度。約30秒で全件生成。公開は1バージョン。従来SQL・履歴を維持。暗号化ダンプと月次退避から復元 |

D でユーザー想定の390 MBを月120回転送すると46.8 GB、毎日の再取得も含む150回なら58.5 GB。転送枠5 GBを150回で分けると1回33.3 MB未満で、取得ジョブその他も枠を共有する。今回の圧縮ダンプ約52.7 MBでも月7.9 GBになる。G は初回だけ既存の検証済みバックアップまたは計画した一度の退避を使う。以降の復元はR2内の専用オブジェクトから行い、更新元の Neon を読まない。

### フレームワーク

- Next.js 16.5.2 の同梱ガイド `node_modules/next/dist/docs/app/guides/static-exports.md` と [Static Exports](https://nextjs.org/docs/app/guides/static-exports) を確認。`output: 'export'` では Cache Components と Partial Prefetching が未対応。設定の分離、動的パラメーターの列挙、APIと条件URLの再設計に加え、HTML以外のルート用ファイルも数える必要がある。
- [OpenNext の対応表](https://opennext.js.org/cloudflare)には PPR の記載がある一方、16.3.8 / 16.4.0 でハング・500を報告した [#1450](https://github.com/opennextjs/opennextjs-cloudflare/issues/1450) は確認日に open。[Cloudflare の現行案内](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/) は vinext を推奨。現行16.5.2での再現・解消はいずれも未検証。アダプター単体では閲覧時のSQL依存は解消しない。
- [Astro の静的出力とアイランド](https://docs.astro.build/en/concepts/islands/) は適合するが、ルーティング・メタデータ・コンポーネント境界を移植する費用が高い。[React の prerender](https://react.dev/reference/react-dom/static/prerender) と esbuild で同じページを再利用した。Next固有APIを増やすときは `scripts/static/package.ts` の解決規則と両方のE2Eを必ず確認する。

## 配信と更新の境界

```mermaid
flowchart TD
  C[既存のIngestスケジュール] --> P[Actions の PostgreSQL 18]
  B[(非公開R2 current.v1)] -->|復号・復元・全表照合| P
  S[しょぼいカレンダー公式API] -->|既存の直列取得だけ| P
  P --> G[公開列の抽出・差分レンダリング・検査]
  G --> V[別DBに復元して件数照合]
  V -->|暗号化・世代保存・条件付きPUT| B
  V -->|月次に別鍵で暗号化| M[GitHub Artifact]
  B -->|保存成功後のみ| W[Workers Static Assets 一括配備]
  U[閲覧者・検索Bot] -->|HTMLと必要なファイル| W
  W -->|該当ファイルなし| H[Worker 404 または health]
```

- `src/server/static-data.ts` が公開対象を読み取り専用カーソルで1万行ずつ処理。削除済み・出典から消えた放送を番組表・集計から除外する。作品履歴には従来どおり変更や取り消しを残す。作品数・放送件数・局数・枠数を別々に検算し、週別件数と集約件数も突き合わせる。生XML、運用用エラー、内部の取得記録、認証情報は公開しない。
- `scripts/static/generate.tsx` が作品、放送枠、局、クール、統計、分析、比較、固定ページの標準条件とサイトマップを生成。SSRの一時表示を排除し、本文、canonical、JSON-LD、OGP、広告なしのプライバシー表示をHTMLで返す。クローラーも同じHTMLを受け取る。検索条件には標準URLをcanonicalにし、従来のクエリURL・APIと配信用データを robots で除外。Applebot 全面停止は静的版には適用しない。
- `src/static/reader.ts` は週別JSONを必要な週だけ開き、チャンネルIDから地域・系列を絞る。地域別の重複ファイルは作らない。作品検索は読み順・表記順・各放送位置の件数などを保持する索引、放送検索は集約件数から該当ページのクールだけを特定する。統計・比較には版を固定した週別データと事前集計を使う。サブタイトルは放送固有→話数別の順。クールの新作は地域別に事前集計。既存と同じ GET パラメーターを使い、条件適用にはJavaScriptが必要。ページ遷移は通常のリンクを使う。
- JST 05時切替、24〜28時台、再放送判定、集計の単位は既存のドメイン規則に従う。PostgreSQL接続はUTC固定。作品の次回は端末時刻から再計算し、`/api/live` は生成日のアニメ日から3日分の重複放送を含む静的JSON。トップの新作は別途関東・再放送除外。48時間超で警告とヘルス503。収録窓を超えたトップでは更新待ちを表示し、予定変更の保証はしない。長く開いた番組表は再読込で日付と最新世代を取り直す。
- 更新は現行の `LastUpdate`、安全マージン、直近再取得、字幕補完、履歴、推定枠を使う。データ形式は `FORMAT`、保存形式は `AAT1` と `current.v1`。非互換変更では形式番号を上げ、移行読取と旧版復元試験を先に用意。日付、ビルド、全対象表の行数と行ハッシュ集計、公開状況が一致すれば既存ファイルのSHA-256だけを確認。更新時も詳細データの読み出しと集約はローカルで全件行い、ページ別の入力ハッシュが一致するHTMLをハードリンクで再利用する。取得だけ成功しても更新日時や履歴を表示するページは更新対象。コード・スタイル変更は安全側で全件無効化する。
- 新規ディレクトリに現存URLだけを書き、前世代のハッシュ付き依存ファイルを1世代保持する。リンク、ファイル数、単体容量、欠落・エラー画面を検査し、成功時だけ `out/current` を同一ファイルシステムのrenameで交換。`out/current/public` だけが配信対象。WranglerはWorkerと資産を[単一バージョンで100%に配備](https://developers.cloudflare.com/workers/versions-and-deployments/)。拠点間の伝播は瞬時とは限らない。版別URLにより旧JSONを新HTMLと混ぜず、古すぎるリンクは再読込を促す。緊急の取り下げでは旧世代の依存ファイルも含まないクリーンな再生成とキャッシュ処理が必要。

## 課金の境界と費用試算

料金はアカウントの他の利用がない想定。下記リンクの公式資料は2026年12月18日に確認した。利用枠と実測値は別で、実アカウントの制限到達試験や請求確認はしていない。

| サービス | 条件と超過時の扱い |
| --- | --- |
| [Workers 料金](https://developers.cloudflare.com/workers/platform/pricing/)・[制限](https://developers.cloudflare.com/workers/platform/limits/) | [資産優先](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)で一致する静的資産は無料・回数無制限。**Workers Caching を有効にすると静的資産も課金対象になり得るため無効のままにする**。Free 動的10万回/日、CPU 10 ms/回、メモリ128 MB、資産2万ファイル/版、単体25 MiB。Paid は月最低 $5、資産10万、月1千万回・CPU 3千万 ms込み、以後100万回ごと $0.30、CPU 100万 msごと $0.02。Free 上限超過で失敗し得る |
| [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/)・[Pages](https://developers.cloudflare.com/pages/platform/limits/)・[API制限](https://developers.cloudflare.com/fundamentals/api/reference/limits/) | 前者 Free 月3,000分、1回20分、後者 Free 月500ビルド。今回使うのは Actions からの Wrangler 直接配備。直接配備の固定月間回数上限は上記 Workers 制限表で確認できず。一般APIはユーザー等ごと1,200件/5分。通常150回/月、31日で155回に手動分が加わる。1回の配備に複数API操作が伴うため429とアップロード所要時間を初回に確認 |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | 月10 GB-month、Class A 100万回、B 1千万回まで無料、外向き転送無料。超過は A $4.50/100万、B $0.36/100万と保存 $0.015/GB-month。2027年1月1日以後の新規・再契約は $0.0185、既契約も3月15日から新単価。課金単位の切り上げに注意。Infrequent Access は使わない |
| [D1](https://developers.cloudflare.com/d1/platform/limits/)・[行課金](https://developers.cloudflare.com/d1/platform/pricing/) | Free 1 DB 500 MB、合計5 GB、読取500万行/日、書込10万行/日。Paid 1 DB 10 GB。全履歴約32万行を毎回走査するなら十数回で日次読取枠。SQLite化後の実容量と索引の行課金は未測定 |
| [Neon](https://neon.com/docs/introduction/plans)・[料金](https://neon.com/pricing) | Free 1 GB/プロジェクト、100 CU時間/月、公開転送5 GB/月。Launch では $0.106/CU時間ほか。例として0.25 CU常時稼働で730時間なら計算分だけで約 $19.35/月。停止やスケールで変動 |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby)・[Pro](https://vercel.com/docs/plans/pro-plan) | Hobby の CDN リクエスト・関数呼び出し各月100万、Active CPU 月4時間。[Hobby規約](https://vercel.com/legal/terms)の個人・非商用条件から広告運用の前提には置かない。Pro は月 $20のプラットフォーム料金、利用クレジット $20、追加従量あり |
| [GitHub Actions 課金](https://docs.github.com/en/billing/concepts/product-billing/github-actions)・[実行上限](https://docs.github.com/en/actions/reference/limits)・[利用条件](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions) | 公開リポジトリの標準ホストランナーの計算時間は無料。1ジョブ上限6時間、設定は全体70分、取得45分。仮に平均10分なら月1,500分。非公開化、追加ストレージ、大型ランナー、Actions料金改定時は再計算。リポジトリのサイト生成・検証・配備に限定。永続DBや公開ファイルを Actions のキャッシュに依存させない |

### 月間アクセスの感度

30日、1日平均は旧観測の2倍、日内集中なし、資産不一致率を仮に1%、監視1回/日とする。リクエスト数はPVとは異なる。外向き転送の参考として全件を今回の巡回の平均 gzip HTML 5,689バイトとみなした値も示す。JS・字体・JSONを含む実際の転送量にはブラウザ比率とキャッシュが必要。

| 条件 | 全リクエスト/月 | 動的/日 | HTML換算/月 | 閲覧のDB・R2操作 | G の月額試算 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1倍 | 372,000 | 125 | 2.12 GB | 0 | $0 |
| 10倍 | 3,720,000 | 1,241 | 21.16 GB | 0 | $0 |
| 100倍 | 37,200,000 | 12,401 | 211.63 GB | 0 | $0 |

100倍では不一致率が約8.06%を超える日にはFreeの動的枠を超える。全件を誤って関数経由にすれば、100倍、仮に平均1 msで Paid は月約 $13.30（5 + 27.2×0.30 + 7.2×0.02）。静的優先を維持し、異常な404、壊れたリンクや監視の頻度を先に点検する。正規の巡回を一律に止める必要はない。既存のVercel/Neonを並走させる費用は別に監視する。

### 保存量とファイルの増加

1回の通常更新で `current.v1` をGET 1回、前世代と新しい正本をPUT計2回。150回なら月にB約150、A約300。復元と履歴退避・新規保存を合わせた通信は現状約40.1 GB/月、うち R2 からの読み出し約13.4 GB/月。再試行・手作業・失敗退避・初期投入を除く。公開からはR2にアクセスしない。

DBは依頼者の390 MBを基準に年100 MB増、保存物は実測89.04 MBが同じ比率で増える仮定。7日分と削除猶予1日、正本を合わせ41個で計算した。1日5回。新規に放送が確認された作品は復元DBで2024年339、2025年335、2026年354作品（収録済み範囲のみ、全局・再放送含む）。ファイル数は試算用に年400作品、100枠、53週、クール4本のHTMLとJSON計8件を加える。ファイル名変更時の追加の旧版資産を別途監視する。

| 時点 | DB | 暗号化1世代 | 41個の保存 | 公開ファイル概算 | 現行相当の無料枠なら月額 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 現在 | 390 MB | 89 MB | 3.65 GB | 9,182 | $0 |
| 3年後 | 690 MB | 158 MB | 6.46 GB | 10,865 | $0 |
| 5年後 | 890 MB | 203 MB | 8.33 GB | 11,987 | $0 |

D1の単一DBは同じ容量なら約1.1年で500 MB、Neonは約6.1年で1 GB。DB方式の違い、字幕、履歴増加、圧縮率、提供条件変更で予測はずれる。R2が8 GBに近づけば月次の外部復元を確認して履歴を5日へ短縮するか、少額の超過を比較する。仮に合計12 GB-monthなら新単価でも保存超過分は約 $0.037。失敗世代を無期限に溜めない。資産16,000件、単体20 MiB、動的7万件/日、利用量の70〜80%で見直す。先にJSONの再分割、週別データのまとめ方、不要な旧世代を調整する。2万件超なら生成処理は停止するため、Paid を選ぶ場合も先に上限設定と試験を更新する。

## ローカルで確認した結果

2026年12月18日、Node 24.21.0、Next 16.5.2、Wrangler 4.176.0。11月の保存データを別ディレクトリの PostgreSQL 18.6 に復元したコピーを使用。最終取得成功11月21日、後続の派生処理あり。DB実サイズ357,603,007バイト。外部の番組取得、本番DB変更、R2書き込み、公開配備はしていない。

| 検査 | 実測・判定 |
| --- | --- |
| データ | 全局・全収録期間、再放送含む。保存326,151放送、公開321,497放送、変更履歴326,152件、6,490作品、866枠、20局、枠所属10,470件、枠×クール15,532件。週別1,410ファイル相当。復元時点の話数別字幕表は0行で、補完は記録済みfixtureのテストで別途確認 |
| 全件生成 | HTML 7,502件（作品6,490、枠866、局20、クール109、その他17）。JSON 1,525、フォント135、JS 4、CSS 1、PNG 3、SVG 1、TXT 4、XML 5、`_headers` と `api/live` 各1。計9,182ファイル、306,090,919バイト、最大3,115,929バイト。うちJS 1件は旧版。Wrangler dry-run はディレクトリ10件込み9,192エントリ、Worker gzip 0.87 KiB |
| 整合性・SEO | 全HTMLとXMLの同一サイト参照280,326件、欠落0。サイトマップは作品5,663、枠866、局・クール128、一般12 URL。従来の掲載基準を適用。HTML生成時にcanonicalを照合。実際のインデックス登録は未確認 |
| 生成時間 | 全件29.9秒、ピークRSS 732,136 KiB。変更なし3.1秒、再生成0件。単一作品の公式URLをテストDBで未設定にした時19.8秒、1件再生成、7,501件再利用。元に戻すと20.6秒、HTMLハッシュも復元。計測は生成プロセスで、取得・復元・アップロードを含めない |
| 移行前後 | 26種類のURLと代表6画面の幅・テーマ違いで計44組。同じURLのタイトル、説明、canonical、OGP（Nextの画像キャッシュ用クエリを正規化）、構造化データ、本文・表・リンクを比較。差分、ブラウザ例外、横方向のはみ出し各0。検索3種、期間・地域・再放送指定、統計、局・枠比較、分析を含む。静的版の追加 og:url はcanonicalと同じ。プライバシー表示は配信先に合わせて意図的に変更 |
| 画面 | 作品・枠・トップ・番組表・統計・検索を1366×900と390×844、ライトとダークで新旧48枚保存。目視した代表画面で同じレイアウト。セルフホストしたフォントの字幅・改行に軽微な差。画素一致は要求していない |
| 障害 | 取得用advisory lock保持中に生成を拒否し、公開先不変。破損ファイル・リンク欠落時の停止も単体テスト済み。検証DBの停止後、環境変数を外してローカル配信の44画面を再検査。エラー0、既存の作品・番組表・検索・統計を閲覧できた。古いデータのhealthは503、最新fixtureは200、存在しないURLは404 |
| 巡回 | DB停止中、ブラウザ・Applebot・Googlebot・Bingbot・OAI-SearchBot・Meta-WebIndexer のUAを交替し、120作品と20枠を6並列で2周。280応答すべて200、Worker印0件、DB接続0件。1周目 p50/p95 31.0/104.2 ms、2周目17.2/22.6 ms。HTML平均 gzip 5,689バイト。`/api/live` も静的。healthのNode模擬試験は30,533バイトのJSONで1,000回平均 CPU 0.40 ms。Cloudflare 実機の課金CPUとは異なる |
| 復元 | 14テーブル各件数照合。pg_dump 52,722,559バイト、公開物と台帳の圧縮36,305,606バイト、認証付き暗号化後89,036,832バイト。別DBに復号・復元し台帳もバイト一致。暗号文1バイト変更で認証失敗、復元前に拒否 |
| 自動検査 | lint・型検査・通常 production build 成功、単体233件、DB統合50件通過。Next とローカルWorkers で各144件通過、各2件は対象端末限定でスキップ。axe両テーマ、キーボード、CSV、共有URL、CSP、404を含む。ワークフローはYAML構文とシェル構文を確認 |

### モバイルの実測

新しい Chromium コンテキスト、390×844、JST、ライト、CPU 4倍低速化、ローカル回線、各1回。Resource Timing の全レスポンス本文の合計を10進MBで表示。JSヒープは表示後のCDP値で、プロセス全体や最大値ではない。FCPは最初の描画で検索完了とは異なる。ネットワーク最終応答はナビゲーション開始からの値。

| 画面・条件 | 圧縮後 MB 旧→新 | 展開後 MB 新 | リクエスト 新 | JSヒープ MB 旧→新 | FCP ms 旧→新 | 最終応答 ms 新 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 作品8053 | 0.97 → 0.77 | 1.15 | 33 | 6.10 → 3.51 | 328 → 304 | 574 |
| ノイタミナ | 1.10 → 0.90 | 1.30 | 39 | 5.92 → 3.37 | 488 → 488 | 908 |
| トップ | 1.13 → 0.90 | 1.35 | 40 | 6.33 → 3.97 | 452 → 528 | 964 |
| 番組表 11/16深夜 | 0.95 → 1.28 | 2.99 | 41 | 5.66 → 6.20 | 308 → 400 | 756 |
| 2026秋の全局統計 | 1.14 → 2.18 | 7.07 | 72 | 5.75 → 14.90 | 612 → 408 | 1,312 |
| PSYREN 全期間検索 | 0.95 → 2.46 | 6.59 | 58 | 6.05 → 15.37 | 264 → 600 | 1,587 |

検索と条件付き統計は端末の通信・メモリ負担が増す。作品閲覧には検索索引を読み込まない。実端末の低速回線、長時間のタブ、検索語の全Unicode照合（PostgreSQL ILIKE とJSの小文字化の差）、全条件の直積、最新本番字幕込みのサイズは未検証。公開前に実端末と最新バックアップで再計測し、必要なら索引を年代・検索語の候補で分割する。外部ネットワークからのエッジ遅延や実際のWorker課金はローカル結果から断定できない。

### 再現手順

Node 24、Linux、PostgreSQL 18クライアント、Chromiumと実行用ライブラリを用意。通常の Next ビルドにデータベースは不要。静的生成コマンドは取得済みデータを公開用に変換する別工程。公開物やダンプをgitに入れない。

```sh
npm ci
npm run lint && npm run typecheck && npm test && npm run build
# TEST_DATABASE_URL は専用の空テストDB。DB名に test を含める。復元した本番コピーとは分離する
npm run test:db
npx playwright install --with-deps chromium
npm run test:e2e
npm run test:e2e:static
```

1. 別のローカルDBに過去の検証済み退避を復元する。`DATABASE_URL` と `DIRECT_DATABASE_URL` はそのローカルDBの同じ接続先、`PGOPTIONS='-c timezone=UTC'`、`SITE_URL=http://localhost:3200` を明示する。接続URLのクエリは付けない。過去のデータを試す時だけ `APP_ENV` を未設定にする。
2. `npm run build` を同じ SITE_URL で行い、別端末で `npm run start -- --hostname 127.0.0.1 --port 3200`。先に行った E2E のキャッシュを共有しない。次に `npm run static:build` を2回、`npm run static:dev` を別端末で起動する。開発用Wranglerは127.0.0.1の8787番。手元の古いリリースを解除する場合はローカルの作業ディレクトリごと分ける。
3. `npm run static:verify -- --compare`。結果とスクリーンショットは `.artifacts/static/comparison/` に出る。ファイル名先頭の0〜5は上表の順。比較時は現在時刻が放送開始や日付境界をまたぐと差分が出るため、同じ時刻帯で再確認する。
4. 比較用Nextと自分で作ったローカルDBだけを停止。DB接続変数を外し、`npm run static:verify` を実行する。結果は `.artifacts/static/offline/`。復元や再公開の後はWranglerも起動し直す。`CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false npx wrangler deploy --dry-run` で配備形式を確認する。

## 移行準備と日常運用

### アカウントと設定

- GitHub の公開リポジトリ管理権限と、main だけで使える `production` Environment。外部PRには本番権限を与えない。Ownerが切り替えるまで `STATIC_PIPELINE` を設定しない。通常のCIには秘密不要。
- Cloudflare アカウント、Workers Free、[R2 の利用登録](https://developers.cloudflare.com/r2/get-started/)、専用の非公開 Standard バケット、独自ドメインを使うならDNSと [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) が必要。R2の公開URL・公開ドメイン・CDN公開は無効。管理者が課金・利用通知とバケットの[ライフサイクル](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)を設定する。`history/` は7日、`failed/` は2日、**`current.v1` は期限なし**。バケット全体に失効規則を設定しない。
- 既存のVercel、Neonと月次バックアップ用秘密鍵を保持する。移行中の連絡先と監視先を決め、Google Search Console と必要なら Bing Webmaster Tools の新旧プロパティを用意する。

| 設定先 | 名前 | 用途 |
| --- | --- | --- |
| GitHub リポジトリ変数 | `STATIC_PIPELINE`、`INGEST_ENABLED` | 前者が `true` なら静的ジョブだけが main で実行される。後者が `true` の時だけ定期・手動取得を許可。両ジョブは同じ concurrency group `ingest` |
| 同上 | `STATIC_SITE_URL`、`STATIC_WORKER_NAME`、`SNAPSHOT_BUCKET` | 公開HTTPS origin（末尾スラッシュなし）、対象Worker名、非公開バケット名。Wranglerの既定名は検証用。配備先を必ず明示する |
| 同上 | `SITE_URL`、`GOOGLE_SITE_VERIFICATION`、`BING_SITE_VERIFICATION` | Monitor の実際の監視先と任意の公開HTML所有権タグ。切り替え時に新URLへ更新 |
| 同上 | `SUBTITLE_BACKFILL_PER_RUN`、`MIGRATE_ON_PUSH`、`WEB_DB_ROLE` | 字幕数は従来設定を引き継ぐ。後二つは旧系用。静的経路では自動Neon移行・定期ロール監査・定期Neon退避を抑止。手動の旧ジョブは引き続きNeonを操作する |
| production Secrets | `SYOBOI_USER_AGENT` | 既存の識別用UA。取得ステップのみに渡す。旧系の `DIRECT_DATABASE_URL` を静的ジョブに渡さない |
| 同上 | `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` | アカウントIDと対象アカウントに限定した Worker Scripts 編集用トークン。ルート・ドメインは管理画面で設定。トークンは配備ステップ専用 |
| 同上 | `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` | [指定バケットの Object Read & Write](https://developers.cloudflare.com/r2/api/tokens/) のS3互換キー。状態操作時のみ `AWS_ACCESS_KEY_ID` と `AWS_SECRET_ACCESS_KEY` に渡す |
| 同上 | `SNAPSHOT_KEY` | 暗号学的乱数32バイトの16進64桁。秘密管理ツールで作り別媒体にも保管。ログに表示しない。月次CMSの秘密鍵とは別管理 |
| 復元・生成用 | `DATABASE_URL`、`DIRECT_DATABASE_URL`、`VERIFY_DATABASE_URL`、`PGOPTIONS`、`APP_ENV`、`SITE_URL` | 使い捨てPG、同じPG、空の別DB、UTC、本番は `production`、公開URL。ローカルのURLはループバック限定。Actionsでは固定digestのPG18を `PG_IMAGE` で使用。ローカルでは未指定にしPG18コマンドをPATHに置く |

`scripts/static/state.ts` の R2 操作には AWS CLI v2（`s3api put-object --if-match` と `--if-none-match` 対応版）、tar、Node 24 が必要。初回の手元操作では上表と同じ変数を安全なシェル環境に渡す。作業ディレクトリには平文ダンプができる。暗号化ディスクまたは一時ランナーを使い、終了後は保管対象以外を安全に廃棄。GitHubに添付できるのは既存の公開証明書で暗号化した退避だけ。

### 切り替え前の確認と初回投入

1. 本番の取得は現状維持のまま、使い捨てバケットと検証用Workerを分けて用意する。検証URLにはアクセス制御を付け、誤インデックスを防ぐ。プレビューの確認は保存コピーのみで行い、取得元のAPIを重複して呼ばない。検証先でR2条件付きPUTの競合拒否、Cloudflare配備、旧版への復帰、実CPU、配備時間、課金対象を確認する。未実施のためリリース判断に含める。
2. 本番移行の承認後、旧定期取得を `INGEST_ENABLED=false` にして実行中の Ingest と Backup が終わるのを待つ。現行バージョン、DNS、最新の成功日時・件数、直近のカーソルを記録。既存の[暗号化バックアップの復元方法](operations.md#backup-and-restore)で新しいローカルPG18に復元する。古い月次コピー以後にも履歴がある場合は、Neonが読み出せるようになるまで待って最後の一度だけ完全退避し照合する。古いコピーで本番履歴を上書きしない。
3. DB名・接続先を確認し、ローカル復元先に `npm run db:deploy`、`npx prisma migrate status` を実行。全テーブル、RawPayload、FetchLog、SyncCursor、ImportRun、BroadcastRevision、Slot系、字幕、適用済み移行を照合する。空の `VERIFY_DATABASE_URL` を用意。`npx tsx scripts/static/state.ts seed` で**公開物を含めず**ダンプ・別DB復元・認証付き暗号化を行い、新規バケットへ初回投入する。`If-None-Match: *` で既存の正本があれば失敗する。検証環境と本番のキー、バケット、Workerを混用しない。
4. 検証済みのコードがmainに入った後にだけ、`STATIC_PIPELINE=true` を設定してから `INGEST_ENABLED=true` に戻す。スケジュールと重ならない時刻に Ingest の `publish` を手動実行する。これは復元・生成・配備のみ。データが48時間より古いときは配備を拒否するため、次の通常の `update` と `recent` を待つ。長期欠測分は[取得規則](data-pipeline.md)に沿って不足期間だけを補う。旧系と並行取得しない。
5. DNS変更前に生成元の `STATIC_SITE_URL` が移転先の正規URLであることを確認する。既存のカスタムドメインを保てるなら同じURLを優先。Cloudflareでゾーン・TLS・Workerのドメインを関連付ける。初回は検索・共有URL、`/titles/8053`、日本語と `+Ultra` の枠、24時以降、`/api/live` のContent-Type、`/api/health`、404・HEAD、robots、サイトマップ4子、構造化データを確認する。静的ヒットに `X-Airtime-Worker` がなく、healthと404では `1` であることを確かめる。監視用 `SITE_URL` も変更し、最低2回の更新と日次 recent を確認する。
6. 現行の [vercel.app は Vercel の割当ドメイン](https://vercel.com/docs/domains/working-with-domains)。所有者がそのままCloudflareへDNS移管できない。旧プロジェクトは維持し、新サイト安定後にVercel側だけで恒久転送を設定する。独自ドメインをVercelにも向ける場合は旧ホスト限定にしてループを避ける。[vercel.json](https://vercel.com/docs/project-configuration/vercel-json) の例を下に示す。`example.org` は取得したホストへ置換する。`permanent: true` は308なので301を明示した。同じクエリとエンコードを保った一段のLocation、旧サイトマップと404も試験する。転送を本リポジトリの有効設定には入れていない。Hobbyで商用サイトへの転送だけを継続できるかは広告開始前にVercelに確認する。
7. Search Console で旧サイトをHTMLタグ、新ドメインをDNS等で検証し、新しい `/sitemap.xml` を登録。利用可能ならアドレス変更ツールを使い、Bingも再登録。被リンク、README、監視先を更新し、クロール・正規URL・404を1週間は毎日、その後は月次に監視する。[Google の移転ガイド](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes)は転送を原則1年以上維持するよう推奨している。301はブラウザにも残るため、最終判断前は検証ホストでテストする。

```json
{
  "redirects": [
    {
      "source": "/:path*",
      "has": [{ "type": "host", "value": "anime-airtime-tracker.vercel.app" }],
      "destination": "https://example.org/:path*",
      "statusCode": 301
    }
  ]
}
```

### 更新と障害対応

- UTC 00・06・12・18時23分の `update`、19時41分の `recent`（JST 09・15・21・翌03時23分、翌04時41分）を継続。0〜239秒のランダム待機、既存の直列UA付き通信と応答後3秒以上、429・再試行処理を維持する。CLIは `scripts/run-ingest.sh` を共有。GitHubの同時実行制限とPGのadvisory lockを使用。変更がない手動検証も行える。取得を伴わない公開再試行は `publish` を使う。
- 毎回、`pull` で現在のETagと暗号文を取得し、AES-256-GCM認証後に空のPGに復元。`migrate deploy` はこのPGだけ。更新成功、非fixture、直近成功48時間以内、全局・枠・件数・リンク・ファイル予算とドライランを通してから `pack` で全表退避・再復元。`push` は前版を `history/日付/SHA256.bin` に退避して [If-Match 付きPUT](https://developers.cloudflare.com/r2/api/s3/api/) で `current.v1` を交換する。412なら他の書込が先行しているので、その作業内容を破棄し最新版を再取得する。無条件上書きは禁止。
- データ状態の確定と公開版の切り替えは別操作。**R2保存成功後にだけ** `wrangler deploy` を実行する。配備だけ失敗すればR2が先行する。公開中のバージョンIDを確認し、必要なら `publish` を再実行する。更新失敗や生成失敗では通常経路を中断し、可能な場合は私有 `failed/` に暗号化した調査用コピーを残す。失敗の記録は直前公開版の `/status` に即時反映されない。Actions失敗通知と監視を併用する。基盤停止・ジョブ強制終了時には調査用コピーも残らない場合がある。
- Daily Monitor は48時間超、時刻異常、破損等で503。失敗時はまずActions・取得元・R2・配備のどこで止まったかを確認。429では Retry-After を尊重し、無制限に手動再試行しない。定期処理は次回の差分で再開。履歴再集計は `derive`、記録済み作品の再解析は `reparse-titles`、必要なクールだけ `backfill` を使う。枠や判定規則の変更は生成差分と記事への影響を確認する。定期実行の無効化、権限、支払い通知、CPU、ファイル数、保存世代数を月次で点検する。
- 毎月1日UTCの日次 recent 成功時に既存の `.github/backup/backup-cert.pem` でPGダンプをCMS暗号化し、`static-monthly-<run id>` として90日保管。月初に失敗すれば自動補完はない。管理者が不足を確認して `pull` 後の `.artifacts/checkpoint/source.dump` を既存と同じ手順で暗号化し、別媒体へ退避する。毎月ダウンロードし、四半期ごとに独立した環境で復元試験を行う。秘密鍵とR2の鍵は別々に保管し、鍵更新時は旧世代の期限まで旧鍵も保護する。

### 復旧とロールバック

1. `INGEST_ENABLED=false` で停止し、配備中の処理が終わるのを待つ。表示だけに問題があるときは、Cloudflare の Deployments で前の正常版を選ぶか `npx wrangler rollback <version-id> --name <worker>` を使う。[直近100版は保持](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)されるが、古い版は期限がある。公開ファイルとWorkerを同時に戻してもR2のDBは自動では戻らない。
2. DB側も損傷している場合、最新の無傷な `history/` を読み取り専用で別ディスクに取得し、名前のSHA-256を照合。空の作業先、`out/current` なし、空のローカルDBを用意し `npx tsx scripts/static/state.ts unpack /absolute/path/to/archive.bin`。認証、14テーブル等の全件数、移行履歴、カーソル、直近変更・枠を照合。`npm run static:build` と配信試験を行う。現正本が無事なら `pull` が同じ復元を行う。R2または鍵を喪失した場合は、別途保管した月次CMSを[既存手順](operations.md#backup-and-restore)で復号し、新規DBに復元する。
3. 過去の版を復元するとその後の履歴は戻らない。現正本・失敗退避を残し、差異を調査・回収してから**別の新規バケット**に `seed` し、設定をそちらに変更する。必要な期間のみ再取得・派生再計算を行い、検証後に公開。次回の復旧可能時点は通常直近の成功、R2全損では最後の外部退避時点。所要時間は未測定。
4. Cloudflare全体の障害や旧構成へ戻す場合は、最新の正本を新しい互換PGへ復元し、旧版コードのスキーマ互換性と読み取りロール、Vercelの接続、正規URL、転送解除を確認する。古いNeonへ無条件で再接続しない。独自ドメインを旧配信先へ戻し、確認後に `STATIC_PIPELINE=false`、旧接続設定、最後に `INGEST_ENABLED=true`。広告を開始している場合は Hobby の利用条件を再確認し広告を止める。R2の配信外障害・DB停止では現公開データが残るが、Cloudflare配信自体の広域障害には別ホストが必要。

## 将来の広告・アフィリエイトとアクセス解析

- [Cloudflare の契約](https://www.cloudflare.com/terms/)と[開発者向けサービス条件](https://www.cloudflare.com/service-specific-terms-developer-platform/)で広告・アフィリエイトへの一律禁止は確認できなかった。Free Servicesを使うサイト上でのカード情報収集・処理には制限がある。決済は提携先が扱い、本サイトに入力欄を設けない。個別提携先の許可、掲載権、将来のサービス継続を保証するものではない。
- [しょぼいカレンダーの利用説明](https://docs.cal.syoboi.jp/about/)は自動取得を含むコピーを認めている。[bot規則](https://docs.cal.syoboi.jp/rule/bot/)に従い、公式API、差分と保存結果の再利用、識別UA、出典リンクを継続。広告併設、全期間の分割JSONによる再配布、第三者由来の各話名・説明・画像等の再許諾範囲は明記を確認できない。**本公開前に配布範囲を、収益化前に商用条件を運営者へ確認**する。必要なら権利の不明な項目を外して再評価する。取得したXMLや生のレスポンスは配信しない。
- 現在の広告設定は未導入。将来はレビュー対象の `data/` 配下に提携先ID、許可HTTPSホスト、TID、商品・動画・グッズの種別、表示文、URL、有効期間を持つ。提携先とTIDを検証し、未登録・無効・期限切れは出さない。全体スイッチは既定OFF。該当作品の生成入力にだけ有効リンクを加え、ON/OFF・停止・提携先変更は取得不要の `publish` で反映。静的アンカーに `rel="sponsored nofollow noopener"` を設定し、リンク直近に「広告」「PR」などを明示する。閲覧時のAPI、個人識別、動的リダイレクトは不要。
- [消費者庁の表示に関するQ&A](https://www.caa.go.jp/policies/policy/representation/fair_labeling/faq/stealth_marketing/)、[Amazonアソシエイト規約](https://affiliate.amazon.co.jp/help/operating/agreement/)の参加者表示・商品情報・画像の利用条件、各提携先の条件を掲載前に確認する。[Googleの複製コンテンツ方針](https://support.google.com/publisherpolicies/answer/11190248?hl=ja)も踏まえ、独自分析や有用な編集を含むページを優先する。AdSenseの審査・同意管理・ads.txt・CSP・表示速度とレイアウト変動の評価は別途必要。今回は申請・広告挿入・追跡を行っていない。
- 静的版はVercel Analyticsのタグを含めず、Cloudflare配信時の通信記録を `/privacy` に記載した。旧Next経路は従来どおり。[Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/about/) を採用するなら、事業者・送信項目・目的・同意の要否・Cookie等の記述を更新し、実際のビーコンに必要なCSPだけを許可する。自動挿入と手動タグの二重計測を避ける。PV・訪問指標とエッジのリクエスト数を分け、実人数とは解釈しない。データが整うまで集計値を公表しない。

## 公開可否の判定

- ローカルで確認済みの範囲は、通常の作品閲覧でDBとWorkerの実行が0、停止中の閲覧、代表URLの機能・SEO一致、全件生成と部分更新、破損時の停止、バックアップの別DB復元。
- 試算は現在相当・10倍・100倍で月 $0。最新の本番トラフィック、実際のダンプ増加率、クラウド課金とモバイル実機の性能は継続確認が必要。
- 本番移行前に、最新データと利用許諾、専用バケットでの条件書き込み、Actions上のPG・Docker・AWS CLI・権限、配備とロールバック、実サイトのHTML・監視・検索エンジンを順に確認する。秘密情報や公開設定を変更せずに検証できる範囲を超えるため、これらは未合格として扱う。
