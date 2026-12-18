# 静的配信の選定・検証と移行手順

**2026年12月18日に[本番サイト](https://anime-airtime-tracker.marckono2825-033.workers.dev)をCloudflareへ移行。** Workers Static Assets、非公開R2、更新時だけのPostgreSQL 18を使用する。取得はGitHub Actions。旧Neonと旧デプロイは復旧用に保全する。以下の月額試算は実測時の仮定に基づく。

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
  P --> V[別DBに復元して全表と履歴を照合]
  V -->|暗号化・世代保存・条件付きPUT| B
  P -->|復元検証済みの当月初回を別鍵で暗号化| M[GitHub Artifact]
  B -->|保存成功後| G[公開列の抽出・差分レンダリング・検査]
  G --> W[Workers Static Assets 一括配備]
  W -->|成功後| S2[(非公開R2 site.v1)]
  U[閲覧者・検索Bot] -->|HTMLと必要なファイル| W
  W -->|該当ファイルなし| H[Worker 404 または health]
```

- `src/server/static-data.ts` が公開対象を読み取り専用カーソルで1万行ずつ処理。削除済み・出典から消えた放送を番組表・集計から除外する。作品履歴には従来どおり変更や取り消しを残す。作品数・放送件数・局数・枠数を別々に検算し、週別件数と集約件数も突き合わせる。生XML、運用用エラー、内部の取得記録、認証情報は公開しない。
- `scripts/static/generate.tsx` が作品、放送枠、局、クール、統計、分析、比較、固定ページの標準条件とサイトマップを生成。SSRの一時表示を排除し、本文、canonical、JSON-LD、OGP、広告なしのプライバシー表示をHTMLで返す。クローラーも同じHTMLを受け取る。検索条件には標準URLをcanonicalにし、従来のクエリURL・APIと配信用データを robots で除外。Applebot 全面停止は静的版には適用しない。
- `src/static/reader.ts` は週別JSONを必要な週だけ開き、チャンネルIDから地域・系列を絞る。地域別の重複ファイルは作らない。作品検索は読み順・表記順・各放送位置の件数などを保持する索引、放送検索は集約件数から該当ページのクールだけを特定する。統計・比較には版を固定した週別データと事前集計を使う。サブタイトルは放送固有→話数別の順。クールの新作は地域別に事前集計。既存と同じ GET パラメーターを使い、条件適用にはJavaScriptが必要。ページ遷移は通常のリンクを使う。
- JST 05時切替、24〜28時台、再放送判定、集計の単位は既存のドメイン規則に従う。PostgreSQL接続はUTC固定。作品の次回は端末時刻から再計算し、`/api/live` は生成日のアニメ日から3日分の重複放送を含む静的JSON。トップの新作は別途関東・再放送除外。48時間超で警告とヘルス503。収録窓を超えたトップでは更新待ちを表示し、予定変更の保証はしない。長く開いた番組表は再読込で日付と最新世代を取り直す。
- 更新は現行の `LastUpdate`、安全マージン、直近再取得、字幕補完、履歴、推定枠を使う。データ形式は `FORMAT`、保存形式は `AAT2` のDB正本 `current.v1` と再生成可能な `site.v1`。未公開のAAT1試作は旧コミットで隔離復元し、新規バケットへ再投入する。非互換変更では形式番号を上げ、移行読取と旧版復元試験を先に用意。日付、ビルド、全対象表の行数と行ハッシュ集計、公開状況が一致すれば既存ファイルのSHA-256だけを確認。更新時も詳細データの読み出しと集約はローカルで全件行い、ページ別の入力ハッシュが一致するHTMLをハードリンクで再利用する。取得だけ成功しても更新日時や履歴を表示するページは更新対象。コード・スタイル変更は安全側で全件無効化する。
- 新規ディレクトリに現存URLだけを書き、前世代のハッシュ付き依存ファイルを1世代保持する。リンク、ファイル数、単体容量、欠落・エラー画面を検査し、成功時だけ `out/current` を同一ファイルシステムのrenameで交換。`out/current/public` だけが配信対象。WranglerはWorkerと資産を[単一バージョンで100%に配備](https://developers.cloudflare.com/workers/versions-and-deployments/)。拠点間の伝播は瞬時とは限らない。版別URLにより旧JSONを新HTMLと混ぜず、古すぎるリンクは再読込を促す。緊急の取り下げでは旧世代の依存ファイルも含まないクリーンな再生成とキャッシュ処理が必要。

## 課金の境界と費用試算

料金はアカウントの他の利用がない想定。下記リンクの公式資料は2026年12月18日に確認した。利用枠と実測値は別で、実アカウントの制限到達試験や請求確認はしていない。

| サービス | 条件と超過時の扱い |
| --- | --- |
| [Workers 料金](https://developers.cloudflare.com/workers/platform/pricing/)・[制限](https://developers.cloudflare.com/workers/platform/limits/) | [資産優先](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)で一致する静的資産は無料・回数無制限。**Workers Caching を有効にすると静的資産も課金対象になり得るため無効のままにする**。Free 動的10万回/日、CPU 10 ms/回、メモリ128 MB、資産2万ファイル/版、単体25 MiB。Paid は月最低 $5、資産10万、月1千万回・CPU 3千万 ms込み、以後100万回ごと $0.30、CPU 100万 msごと $0.02。Free 上限超過で失敗し得る |
| [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/)・[Pages](https://developers.cloudflare.com/pages/platform/limits/)・[API制限](https://developers.cloudflare.com/fundamentals/api/reference/limits/) | 前者 Free 月3,000分、1回20分、後者 Free 月500ビルド。今回使うのは Actions からの Wrangler 直接配備。直接配備の固定月間回数上限は上記 Workers 制限表で確認できず。一般APIはユーザー等ごと1,200件/5分。通常150回/月、31日で155回に手動分が加わる。1回の配備に複数API操作が伴うため429とアップロード所要時間を初回に確認 |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | 月10 GB-month、Class A 100万回、B 1千万回まで無料、外向き転送無料。超過は A $4.50/100万、B $0.36/100万と保存 $0.015/GB-month。2027年1月1日以後の新規・再契約は $0.0185、既存の従量契約は3月15日から、個別契約は更新時から新単価。課金単位の切り上げに注意。Infrequent Access は使わない |
| [D1](https://developers.cloudflare.com/d1/platform/limits/)・[行課金](https://developers.cloudflare.com/d1/platform/pricing/) | Free 1 DB 500 MB、合計5 GB、読取500万行/日、書込10万行/日。Paid 1 DB 10 GB。全履歴約32万行を毎回走査するなら十数回で日次読取枠。SQLite化後の実容量と索引の行課金は未測定 |
| [Neon](https://neon.com/docs/introduction/plans)・[料金](https://neon.com/pricing) | Free 1 GB/プロジェクト、100 CU時間/月、公開転送5 GB/月。Launch では $0.106/CU時間ほか。例として0.25 CU常時稼働で730時間なら計算分だけで約 $19.35/月。停止やスケールで変動 |
| [Vercel Hobby](https://vercel.com/docs/plans/hobby)・[Pro](https://vercel.com/docs/plans/pro-plan) | Hobby の CDN リクエスト・関数呼び出し各月100万、Active CPU 月4時間。[Hobby規約](https://vercel.com/legal/terms)の個人・非商用条件から広告運用の前提には置かない。Pro は月 $20のプラットフォーム料金、利用クレジット $20、追加従量あり |
| [GitHub Actions 課金](https://docs.github.com/en/billing/concepts/product-billing/github-actions)・[実行上限](https://docs.github.com/en/actions/reference/limits)・[利用条件](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions) | 公開リポジトリの標準ホストランナーの計算時間は無料。1ジョブ上限6時間、静的ジョブは全体105分、取得45分、追加補完15分。仮に平均10分なら月1,500分。非公開化、追加ストレージ、大型ランナー、Actions料金改定時は再計算。リポジトリのサイト生成・検証・配備に限定。永続DBや公開ファイルを Actions のキャッシュに依存させない |

### 月間アクセスの感度

30日、1日平均は旧観測の2倍、日内集中なし、資産不一致率を仮に1%、監視1回/日とする。リクエスト数はPVとは異なる。外向き転送の参考として全件を今回の巡回の平均 gzip HTML 5,689バイトとみなした値も示す。JS・字体・JSONを含む実際の転送量にはブラウザ比率とキャッシュが必要。

| 条件 | 全リクエスト/月 | 動的/日 | HTML換算/月 | 閲覧のDB・R2操作 | G の月額試算 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1倍 | 372,000 | 125 | 2.12 GB | 0 | $0 |
| 10倍 | 3,720,000 | 1,241 | 21.16 GB | 0 | $0 |
| 100倍 | 37,200,000 | 12,401 | 211.63 GB | 0 | $0 |

1% は仮定。動的率を 1% → 5% → 10% → 100% とすると監視込みの日平均は、1倍で125 → 621 → 1,241 → 12,401回、10倍で1,241 → 6,201 → 12,401 → 124,001回、100倍で12,401 → 62,001 → 124,001 → 1,240,001回。100倍なら約8.06%で10万回を超える。カレンダー日ごとの集中、404や他Workerの利用でも余裕は減る。認証付き検証は全件動的のため本番比率の推定には使えない。

**停止と請求は別に監視する。** Workers Freeの超過は自動課金されず動的処理が1027等で失敗する。資産優先なら一致する静的配信は独立し、404・healthが影響を受ける想定。全件Worker先行の検証環境は全体が影響を受ける。上限試験は実施していない。R2超過は従量課金。請求通知は支出上限にならない。移行初期14日は毎日、以後月次で実行率、CPU、404上位、取得回数・失敗率、保存世代と使用量、旧VercelのCDN件数を点検する。

### 保存量とファイルの増加

12月1日復元DB 355.81 MB、暗号化DB 63.80 MB、サイトキャッシュ46.30 MBが実測。通常の成功1回は正本・サイトのGET、履歴・月次のHEAD、履歴・正本・サイトのPUTと予算確認のLIST。月150回なら再試行なしで概ねA 1,100回、B 800回、R2読み出し約16.5 GB（一覧・ヘッダー等を除く）。閲覧由来はゼロ。月次・失敗・補完が増えても操作数より容量を先に見る。

12月18日の補完版の暗号化DB（実測64.79 MB）と公開ファイル数を起点にする。サイトキャッシュは本番の実測で約92 MB。12月18日の定期update後のR2合計350,748,504バイトから、正本・履歴2・月次の暗号化DB 4個分を引いた値で、12月1日の46.30 MBの約2倍。DB年100 MB増と仮定し、12月1日の比率から暗号化DBは年17.93 MB、サイトキャッシュは年13.01 MB増として試算した。平常時は履歴40個（1日5回、7日と削除猶予1日）、正本1個、月次最大4個、サイト1個。最悪時は、失敗退避の上限10個と検証バケット（実測0.43 GB）を加える。移行中の二重保管、他サービスの同一アカウント利用は別枠で加算する。ファイルは年400作品、100枠、53週、クール分8件を加算した。

| 時点 | DBの増加仮定 | 暗号化DB 1世代 | サイトキャッシュ | R2合計（平常時） | 失敗退避10個を含む | さらに検証バケットを含む | 公開ファイル概算 | 現行枠なら月額 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 12月18日 | 基準 | 64.79 MB | 92 MB | 3.01 GB | 3.66 GB | 4.09 GB | 9,259 | $0 |
| 3年後 | +300 MB | 118.58 MB | 131 MB | 5.47 GB | 6.65 GB | 7.08 GB | 10,942 | $0 |
| 5年後 | +500 MB | 154.44 MB | 157 MB | 7.11 GB | 8.65 GB | 9.08 GB | 12,064 | $0 |

無料枠10 GB-monthはアカウント単位の日次ピーク平均。5年後の最悪時（失敗退避が上限まで溜まり、検証バケットも残る）は約9.1 GBで、余裕が小さい。検証バケットはロック期限の後に削除する（[期日のある作業](#期日のある作業)）。平常時でも約5年で下記の見直し基準8 GBに近づく。検査の9 GB上限は単一バケットの書込制限であり、請求上限ではない。

GitHub月次CMSは90日保持。現状4個なら約259 MB、5年後4個なら約618 MB。公開リポジトリの標準ランナー無料とArtifact保存の契約枠は別にBillingで確認する。[GitHubの利用制限](https://docs.github.com/en/actions/reference/limits)と保持期間の変更も見る。静的ジョブは105分。通常取得45分、追加補完15分、分散待機4分弱を除いた41分を、起動・復元、最大2回のダンプと復元検査、月次暗号化、転送、生成と日付変更時の再試行、配備・疎通再試行、通知に見込む。実運転で各工程の所要時間を再確認する。新しいArtifactを作れない場合も直前の公開版を維持できる。

容量の監視は2段階。Monitorの `policy.mjs monitor` は、本番バケットの合計が8 GB以上になるとActionsに警告（`::warning::R2 usage reached 8 GB`）を出す。これは実行結果の注記だけでメールは届かないので、月次点検でMonitorの実行結果を見る。書込前の予測が9 GBを超えると `checkCapacity` が書込を止め、ジョブが失敗してメールとHealthchecksの `/fail` が届く（公開版は直前のまま）。

R2は8 GB、動的7万回/日、単体20 MiB、16,000資産で見直す。保持期間を変える前に外部復元を確認し、ロック、失効、監視を同時に見直す。12 GB-monthなら現単価で保存超過約 $0.030、新単価で $0.037。サイト生成は2万ファイル超で停止する。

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

### 隔離したCloudflareでの追加実測

2026年12月18日、12月1日退避の全収録期間・全対象局・再放送込み。取得元への新規通信なし。過去データのため公開用の鮮度検査は意図どおり失敗した。古いデータの試験だけ検証構成とした。

| 検査 | 実測・判定 |
| --- | --- |
| 全件 | 14表。保存326,446放送、変更履歴326,618件、取得履歴129件。公開321,792放送、6,502作品、20局、867枠、1,423週。HTML 7,515、JSON 1,539、計9,211ファイル、337,969,118バイト。内部リンク280,797件に欠落なし。秘密値、内部テーブル名やダンプ等の検出0。 |
| 生成・配備 | 全件36.4秒、初回実データ配備56.6秒。隔離DBでderive後、868ページ更新、6,647ページ再利用、生成21.3秒、869ファイル転送、配備32.1秒。更新対象のstatusとliveは新版、変更のない作品とJSONは双方のSHA-256に一致。 |
| 非公開の確認 | 先に技術確認用ファイルで資産優先を検証。静的200にWorker印なし、欠落404と鮮度503に印あり。2版を配備し実際に旧版へrollbackした。存在しないエントリによる配備前失敗でも旧版は200。実データは認証先行。未認証401、robotsは全面拒否、noindexとprivate, no-store。再配備後も版別URL無効。 |
| 機能 | 認証付きGET・HEADで作品、検索、統計、番組表、status、sitemap、live、faviconは200、欠落404、古いhealthは503。代表作品でcanonicalとJSON-LDを確認。Chromiumの1366pxライトと390pxダークで上記5画面、statusは両幅両テーマ。ブラウザエラー・横あふれ0件。隔離DB停止後にも再確認。 |
| 通信 | 認証を含む検証時点のGraphQL集計は実行575回、エラー0、CPU中央値0.421 ms、p99 2.081 ms。キャッシュなしPCの作品詳細34リクエスト・圧縮応答本文計約0.80 MB、検索57件・約2.50 MB。実利用者のWorker率・請求量や上限到達は未測定。 |
| 復旧 | R2初回26.1秒、読出復元17.0秒、再ダンプ・検証18.2秒、履歴と正本の保存12.4秒。重複seedと競合PUTは412。旧世代の再保存、異なる親、誤鍵、破損を拒否。pack後にpushを保留して正本不変を確認。確定後の生成拒否でも新正本130件、旧履歴と所有者CMSは129件の取得履歴。月次の二重実行でも1個。サイトキャッシュ復元後の台帳一致。3世代目まで実施し、R2計301,480,223バイト。暗号文の送信を64 KiBで中断し、部分オブジェクトは存在せず。正本の受信中断後に再取得し全63,795,977バイトのSHA-256が一致。 |
| 照合順序 | PG18のen_US.utf8とbuiltin C.UTF-8で作品名の部分一致「アニメ」は各65作品、英字「a」は各999作品。全6,502作品の読み順で6,493件の位置が異なる。Neon照合前に同一の並び順とは判断しない。 |
| 回帰試験 | 単体239、DB50、Nextと静的で各144件成功、各2件を端末条件でスキップ。静的のモバイル地域変更は一度タイムアウトし、通信は正しいURLで200。単独4回と並列数2の全件再試験に成功した。 |
| 未検証 | 初回はR2公開設定・ロック・期限設定の参照が403。追加トークンでの再検証は下記。実際の保持、削除拒否、ランナーの強制終了、配備途中の障害、全拠点のキャッシュ伝播、実機、本番認証とActionsでの月次生成・通知は未確認。 |

### 12月18日の退避を基にした再検証

[退避と補完の結果](archive/pr75-audit.md#12月18日の退避と補完結果)の隔離コピーを使用。本番用の48時間の鮮度制限を適用し、配備先は認証必須の検証Workerに限定した。

- 2027年春の放送がすでに存在し、2027年冬から未公開の春ページへのリンクを全件検査が検出した。新作一覧、隣接クールのリンク、統計の選択肢、サイトマップを公開範囲（2000年冬から次のクールまで）に合わせた。年が変わる05:00 JSTの境界と、次々クールの予告が先に届く場合を試験した。
- 補完版は全期間・全20局で再放送を含む公開対象323,343放送、6,546作品、868枠、1,426週。HTML 7,560件、JSON 1,542件、計9,259ファイル、340,191,065バイト。リンク282,620件の欠落と秘密値・内部データの検出は0件。全件生成28.3秒、同じ入力で再生成0件・2.9秒。
- 新旧比較は12月14日週と2027年冬の新作、BS絞り込み、統計を含む47組。更新状況の注記は各経路の想定文言を個別検証し、その他の本文・表・リンク・SEO情報に差分なし。資産優先のローカル巡回280件は全て200、Worker経由0件。
- 検証Workerの配備52.2秒。再配備後も認証なしでは401、版別URL無効。認証付きのhealth・live・サイトマップはGETとHEADで200、未知URLは404。ChromiumのPC幅とスマホ幅、ライトとダークの計24画面でエラーと横あふれは0件。実機での回線・端末性能は別途確認する。
- R2の補完版は暗号化後64,788,047バイト。検証バケット全体の保存量は366,268,270バイト。参照権限を追加して確認した設定と実効性は次節のとおり。

### 追加のR2・無人運用試験

- 12月18日、検証バケットの設定参照は全てHTTP 200。Standard、管理ドメイン無効、カスタムドメイン0。オブジェクトの読取用URLを公開するWorker等の有無は別途運用者が確認する。履歴3、月次1、失敗0。設定参照用トークンの一覧とS3の合計はともに366,268,270バイト。
- 初回のロックは0件、自動削除は未完了の分割アップロードを7日後に破棄する規則のみ。設定検査は5件の不足で失敗。各プレフィックスに新規作成した小さな試験ファイルは上書き200、削除204、再読込404。保護が働かないことを確認し、前後の保存数・容量に変化なし。既存の退避データは操作していない。
- 保護設定後は `node scripts/static/policy.mjs check` と `monitor` が実環境で成功。管理ドメイン無効、カスタムドメインなし、Standard。履歴と月次は試験ファイルのETag指定上書き・削除の4操作全てで409 `ObjectLockedByBucketPolicy`。再読込は200で内容一致。対照のfailedは上書き200・削除204・再読込404。
- 検証正本のDB内容を変えず第3世代から第4世代へ条件付き更新し、旧正本の暗号文を履歴から再取得。親ハッシュ、14表、11シーケンス、同期位置・履歴を照合した。既存の履歴3件、月次1件、サイトキャッシュ1件はSHA-256とETagが不変。月次の再保存で既存世代を上書きせず、月次と12月18日補完版の別DB復元にも成功した。検証の第4世代は本番投入元にしない。
- 検証バケットは430,064,359バイト。正本・サイト各1、履歴4、月次1、失敗0、試験ファイル2。試験ファイルは世代数に含めず、容量と年齢は検査する。正本とサイトに失効予定はなく、保護対象には期限ヘッダーあり。**後日確認**として履歴の試験ファイルは2026年12月25日、月次は2027年3月18日の各15:14:40 JST以降、削除の反映を待って一覧からの消滅を確認する。failedは試験で明示削除したため自動失効は未実測。
- R2への再接続をせず、復元検査済みの検証用コピーから月次CMSを作成。所有者鍵で空のPG18に2回復元・照合した。認証付き検証Workerは生成物と同じ取得時刻を返し、違う時刻との比較は失敗した。新しい配信経路による本番Artifactの取得・外部への障害通知は有効化後の受入項目。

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
4. 比較用Nextと自分で作ったローカルDBだけを停止。DB接続変数を外し、`npm run static:verify` を実行する。結果は `.artifacts/static/offline/`。復元や再公開の後はWranglerも起動し直す。`CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false AAT_WRANGLER_MODE=preview WORKER_NAME=anime-airtime-tracker-preview npx wrangler deploy --config wrangler.preview.jsonc --name anime-airtime-tracker-preview --dry-run` で配備形式を確認する。

## 移行準備と日常運用

### アカウントと設定

本番環境を用意するオーナー向けの入力表。検証環境の設定は本番に継承されない。契約の追加、正本投入、公開、マージ、旧経路停止は各操作の承認後に行う。秘密値をPR、ログ、画面共有、チャットに載せない。

#### Cloudflareの画面別設定

| 画面 | 操作・値 | 権限と注意点 |
| --- | --- | --- |
| Workers & Pages → Overview | 現在のアカウントIDと共有サブドメインを確認。Worker名は `anime-airtime-tracker` | IDは下記のSecret。既存名と衝突したら停止。共有サブドメインや他Workerは変更しない |
| Workers & Pages → 利用プランと配備先 | Workers Free。初回の承認済みWrangler配備で作成 | 仮サイトを公開しない。Workers Cache、R2バインド、独自ドメイン、DNS設定は不要 |
| 対象Worker → Settings → Domains & Routes | [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) 有効、Preview URLs 無効 | 初回配備後に確認。`wrangler.jsonc` は `workers_dev: true`、`preview_urls: false` |
| R2 Object Storage → Overview → Create bucket | `anime-airtime-tracker-production`、Standard、通常の自動配置 | 新しい空バケットを使う。検証用正本や鍵を引き継がない |
| 対象バケット → Settings | Public Development URL 無効、Custom Domains 空。[ロック2件と失効3件](#r2設定と復旧鍵)を登録 | 保持規則の編集は管理者の初期設定。Actionsに編集権限を渡さない |
| R2 Object Storage → Manage API tokens → Create Account API token | 例 `aat-production-objects`。Object Read & Write → Apply to specific buckets only → 上記1バケット | [S3用の鍵ペア](https://developers.cloudflare.com/r2/api/tokens/)を発行。Admin権限は付けない |
| Manage account → Account API tokens → Create token | 例 `aat-production-deploy`。Account → Workers Scripts → Edit | 対象アカウントだけ。Zone、DNS、R2の編集権限は不要。配備ステップ専用 |
| 同じ画面で別トークン | 例 `aat-production-policy`。Account → Workers R2 Storage → Read | 対象アカウントだけ。設定と一覧を読む。書き込み用とは分離 |
| Billing → 利用状況・通知 | 現プランとアカウント合算の使用量、受信先を確認 | 追加契約は行わない。通知は支出上限ではない。無料で設定可能な通知だけを利用 |

[トークン作成画面](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)が新しい表示なら Settings → Account settings → Account API tokens を使用する。[Account権限](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)は同一アカウントの他リソースにも及び得る。Actionsは対象名・URL・バケット名を照合する。トークンの有効期限と更新担当を記録し、無人運用中の期限切れを避ける。

#### GitHubの画面別設定

[Settings → Environments](https://github.com/marc2825/AnimeAirtimeTracker/settings/environments) → `production` → Deployment branches and tags は [Selected branches and tags](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) で branch `main` だけを許可する。12月18日に確認済み。毎回承認待ちになる設定は無人化前に確認し、mainへの変更をレビューする。既存の旧経路用Secretsは維持する。

**同じ画面の Environment secrets → Add environment secret** で以下を1件ずつ登録する。既存のRepository Secretと同名ならEnvironment側が優先される。

| Secret名 | 入力する値 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | 上記のCloudflareアカウントID。ゾーンIDとは異なる |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts Editの配備用APIトークン |
| `R2_POLICY_READ_TOKEN` | Workers R2 Storage Readの設定監視用APIトークン |
| `R2_ACCESS_KEY_ID` | バケット限定キーのAccess Key ID |
| `R2_SECRET_ACCESS_KEY` | 同じペアのSecret Access Key。ActionsのR2処理だけでAWS形式の変数名に変換 |
| `SNAPSHOT_KEY` | 本番専用の暗号学的乱数32バイトを16進64桁で保存。初回seedにも同一値を使用 |
| `SYOBOI_USER_AGENT` | 既存の識別用UA。Repository Secretが有効なら移行時の二重登録は不要 |
| `INGEST_HEARTBEAT_URL` | Healthchecks.ioの更新用チェックのUUID形式のPing URL |
| `MONITOR_HEARTBEAT_URL` | 日次用チェックの別のPing URL。[設定方法と受入試験](#外部監視と通知)を参照 |

**[Settings → Secrets and variables → Actions → Variables](https://github.com/marc2825/AnimeAirtimeTracker/settings/variables/actions) → New repository variable** で設定する。ジョブ開始条件に使用するためリポジトリ変数に置く。スイッチ類は承認時に順番に変更し、一括投入しない。

| Variable名 | 値・変更時期 |
| --- | --- |
| `STATIC_WORKER_NAME` | `anime-airtime-tracker` |
| `STATIC_SITE_URL` | `https://anime-airtime-tracker.marckono2825-033.workers.dev`。末尾スラッシュなし |
| `SNAPSHOT_BUCKET` | `anime-airtime-tracker-production` |
| `STATIC_PIPELINE` | `true`。初回投入と復元確認を完了した環境のみ |
| `INGEST_ENABLED` | `true`。取得の緊急停止時は `false` |
| `MIGRATE_ON_PUSH` | `false`。旧経路用 |
| `SITE_URL` | 旧系の監視先は復旧用に控える。静的ジョブは `STATIC_SITE_URL` を直接利用 |
| `SUBTITLE_BACKFILL_PER_RUN`、`WEB_DB_ROLE` | 既存値を維持。静的配信には旧DB用ロール不要 |
| `GOOGLE_SITE_VERIFICATION`、`BING_SITE_VERIFICATION` | 任意。所有権確認用metaタグのcontent値があるときのみ |

**ローカル専用**のCMS秘密鍵はGitHubへ渡さない。Actionsの `DATABASE_URL`、`DIRECT_DATABASE_URL`、`VERIFY_DATABASE_URL` は一時PG用にジョブ内で設定済み。本番移行作業でもPrismaの実行前に前二者を同じ空のローカルDBに明示し、検査用は別の空DBにする。既存のVercel・Neonの権限と復帰手順を控える。

Node 24、tar、OpenSSL、PostgreSQL 18のクライアントを用意する。R2への通信は固定版aws4fetchでSigV4署名し、Content-MD5を添える。S3互換の環境名へ変換するのはR2処理だけ。配備にはWorker用のトークンだけを渡す。Gitへの追加、画面への鍵の出力、環境変数一括転送を避ける。スクラッチ領域は0700、ファイルは0600で通常終了と例外時に平文を除去する。強制終了に備えて暗号化ディスクか使い捨てランナーを用いる。

#### R2設定と復旧鍵

1. 管理者が `node scripts/static/policy.mjs plan` で[期限](https://developers.cloudflare.com/api/r2/buckets/lifecycle/methods/get/)と[ロック](https://developers.cloudflare.com/api/r2/buckets/locks/methods/get/)のJSONを生成し、既存ルールと突き合わせて専用バケットに反映する。既存ルールを一括置換しない。非公開のStandardを使用し、r2.dev・独自ホスト・公開Workerへのバインドを無効にする。
2. [Bucket Lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/) は `history/` 604800秒、`monthly/` 7776000秒だけ。上書き・削除を防ぎ、期間満了後に同じ期限のライフサイクルで削除させる。失敗調査用 `failed/` は7日失効だけ。ロック管理権限を実行キーに与えない。設定管理者の侵害に備えCMSを独立保管する。
3. 設定は対象バケットの Settings で行う。Public Development URL を無効にし、Custom Domainsは空にする。Bucket lock rules → Add rule で下表の2件を期間指定で追加し、Object lifecycle rules → Add rule で下表の削除3件を追加する。各prefixの末尾の `/` を含める。既定の未完了アップロード破棄は残す。無期限・バケット全体の規則や低頻度ストレージ移行は使用しない。既存オブジェクトにも適用されるため、古い世代は別媒体に保全してから設定する。[ロック規則の変更](https://developers.cloudflare.com/r2/buckets/bucket-locks/)には管理者操作が必要。読取トークンは変更不要。

   | prefix | Bucket lock rules | Object lifecycle rules の Delete objects |
   | --- | --- | --- |
   | `history/` | `protect-history` 7日 | `expire-history` 7日 |
   | `monthly/` | `protect-monthly` 90日 | `expire-monthly` 90日 |
   | `failed/` | なし | `expire-failed` 7日 |

   `CLOUDFLARE_ACCOUNT_ID`、`SNAPSHOT_BUCKET`、`R2_POLICY_READ_TOKEN` だけを渡し、`node scripts/static/policy.mjs check` を実行。管理ドメイン・独自ホスト・Standard・有効な規則・容量を検査する。初回投入前と毎回の静的ジョブで合格が必要。日次の `node scripts/static/policy.mjs monitor` はさらに正本48時間、月次35日以内を確認する。検証専用の拒否試験はアカウントID・検証バケット名・S3の2変数だけを渡し `npx tsx scripts/static/probe.ts` を実行。試験ファイルの新規作成だけを許可し、保護対象の上書きと削除がともに409 `ObjectLockedByBucketPolicy`、内容不変、対照のfailedが削除可で合格。認証エラーや412では不合格。ロック中の小さい試験ファイルは期限まで残す。期限ヘッダーは参考値。[失効](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)後通常24時間以内に削除される。7日・90日後に残存を確認し、10日・93日を超えた場合は自動検査が失敗する。

4. `npx tsx scripts/static/state.ts inventory` で容量と件数を確認する。履歴48個、月次5個、失敗10個以上はActionsに警告する。失敗10個以上なら追加の失敗保存だけを省略し、失効して枠が空けば自動で再開。現在のサイズで10個は約648 MB。正本や履歴を削除しない。検査時8 GB以上で警告。書込前の保守的な見積もりが9 GB超、履歴か失敗が10日超、月次が93日超、一覧が不完全なら保存を止める。失効や重複ジョブを調べ、正本と保護世代を削除せず対処する。バケット外の容量は集計対象外。
5. 復旧鍵は原本に加えて独立した場所にも保管する。今回の個人運用では、所有者の承認により、WSL上の原本とGoogle Driveに保管した暗号化コピーを使う。オフライン媒体2か所の用意は切り替え条件から外す。スナップショット鍵だけのアーカイブと、CMS秘密鍵・公開証明書のアーカイブを分け、7z形式で内容をAES-256で暗号化し、ファイル名も暗号化する。異なる強いパスワードを保管先とは独立して管理し、再ダウンロードした両方を復号して原本と照合する。環境設定ファイルやトークンを含めず、CMS秘密鍵はActionsに置かない。
6. アカウントの利用停止、乗っ取りや誤削除、端末の侵害、パスワードの紛失で復元できなくなるリスクが残る。将来、別の場所に暗号化したオフラインコピーを追加し、別端末で復元を試す。スナップショット鍵の紛失時は最終CMSまで、CMS鍵紛失時はR2の正本または保護世代まで戻せる。鍵の更新時は旧世代の失効まで対応する旧鍵を保持する。

### 切り替え前の確認と初回投入

1. 本番の取得は現状維持のまま、使い捨てバケットと検証用Workerを分けて用意する。検証URLにはアクセス制御を付け、誤インデックスを防ぐ。プレビューの確認は保存コピーのみで行い、取得元のAPIを重複して呼ばない。検証専用の `wrangler.preview.jsonc` は全リクエストに認証を要求し、robotsだけ巡回禁止を返す。256ビット乱数のBearer値を手元だけに置き、WorkerにはそのSHA-256を `PREVIEW_SHA256` として渡す。未設定時も拒否する。両設定とも `workers_dev: true`、`preview_urls: false`。名前の自動推定を避け、配備時はモード、WORKER_NAME、同名の --name を指定する。独自ドメインへ変更する場合は別承認後に workers_dev も無効にする。
2. 配布範囲とマージの承認を得て、旧経路のまま（`STATIC_PIPELINE` 未設定または `false`）でマージする。新経路を先に有効化しない。旧Vercelの版と復帰手順を控え、補完版を別に復元する。本番設定と復旧鍵、監視、Freeの残量を先に点検する。
3. 切り替え承認後、`MIGRATE_ON_PUSH=false`、`INGEST_ENABLED=false`。待機・実行中のIngest、Backup、Migrateの終了を待つ。[最終退避、両履歴の照合と採用条件](static-recovery.md)に従う。最終退避と12:31の補完版を保持し、照合済みの候補だけを使う。検証用の正本を本番にコピーしない。
4. 初回投入前に本番の `WORKER_NAME`、`SITE_URL`（STATIC_SITE_URLの値）、`SNAPSHOT_BUCKET` で `node scripts/static/operations.ts target` を実行。別プロセスで `node scripts/static/policy.mjs check` を通し、`npx tsx scripts/static/state.ts inventory` で空を確認。**DATABASE_URLを採用候補、VERIFY_DATABASE_URLを新しい空DBに設定**、本番用S3キー、アカウントID、バケット名、新規の本番用SNAPSHOT_KEYで `npx tsx scripts/static/state.ts seed` を1回実行する。重複投入（412）は停止して調査する。さらに別の空DBで `npx tsx scripts/static/state.ts pull` による復元と照合を行う。
5. 本番公開の承認後に `STATIC_PIPELINE=true` → `INGEST_ENABLED=true` の順に変更する。false中は手動の `publish` も動かない。定期実行が始まっていなければActions → Ingest → Run workflow → main で `update` を1回実行する。**最初の成功でworkers.devに一般公開される**。完了後に `recent`、`season` を順に実行。同じ対象の定期取得・追加補完が成功済みなら重ねて実行しない。長期欠測時は[取得規則](data-pipeline.md)に従い `backfill` を1クールずつに分割する。鮮度48時間の検査を緩めない。公開URL、canonical、検索・統計、番組表、作品、共有URL、`/api/live`、`/api/health`、404・HEAD、robots、サイトマップ4子、構造化データを確認する。静的応答には `X-Airtime-Worker` がなく、healthと404では `1` になる。Monitorをmainで手動実行し、少なくとも定期差分2回と日次再取得1回、月次CMS復元、通知受信を確認する。
6. 新サイトの公開確認と主要画面の試験を終えてから、旧ホストだけを[301転送](https://vercel.com/docs/project-configuration/vercel-json)にする。本番の設定は [vercel.json](../vercel.json) を参照。フレームワークの自動検出を無効化し、DBを使う関数をビルドしない。旧デプロイ固有URLの保護を維持する。トップ、個別作品、日本語の放送枠、同名クエリを複数含む比較、API、サイトマップ、存在しないパスについて一段のLocationと転送先の応答を確認。301はキャッシュされるため、転送設定だけを戻しても訪問者全員がすぐ旧サイトに戻るわけではない。広告開始前にVercel Hobbyで転送を継続できるかを確認する。
7. Search Console で旧・新のURLプレフィックスをそれぞれHTMLタグで確認する。所有するドメインのプロパティならDNS確認も可能。新しい `/sitemap.xml` を登録。利用可能ならアドレス変更ツールを使い、Bingも再登録。
   - 新サイトの確認タグは、リポジトリ変数 `GOOGLE_SITE_VERIFICATION`・`BING_SITE_VERIFICATION` の値を静的生成で全ページに埋め込む。値はビルドハッシュに含まれるため、設定・変更の後に Ingest → `publish` を1回実行して全HTMLを再生成する（Googleは12月18日 19:19 JSTに実施済み）。
   - Bing Webmaster Tools は Search Console からのインポートを優先する（タグ不要）。インポートできない場合だけタグ方式にし、上と同じく `publish` で反映する。旧サイトも登録済みなら Site Move を使う。
   - 旧ホストは全パスを301するため、旧プロパティはHTMLタグ・HTMLファイルで確認し直せない（vercel.appなのでDNSも不可）。旧プロパティが確認済みのうちにアドレス変更を実行する。失効していた場合は、確認ファイルの1パスだけを301から外す変更が必要になる。
   - 被リンク、README、監視先を更新し、クロール・正規URL・404を1週間は毎日、その後は月次に監視する。[Google の移転ガイド](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes)は転送を原則1年以上維持するよう推奨している。301はブラウザにも残るため、最終判断前は検証ホストでテストする。

### 更新と障害対応

本番は `STATIC_PIPELINE=true`、`INGEST_ENABLED=true`、`MIGRATE_ON_PUSH=false`。取得を止めるときは `INGEST_ENABLED` だけを false にする。`STATIC_PIPELINE` を解除すると旧系の定期処理に戻るため、緊急停止には使わない。手動の旧Backup・Migrate・DB roleは引き続きNeonを対象とする。

定期実行の確認は Actions → Ingest で event が schedule、ブランチが main の実行を開く。旧 ingest がスキップ、static が成功し、取得・条件付き保存・公開確認がすべて成功した回だけを数える。通常更新では日次欠落の判定と更新用の通知が実行される。日次 recent ではその両方がスキップされる。手動実行と追加補完は定期実行の回数に含めない。初回は通常2回、日次1回、当月の独立CMS復元を記録する。

- UTC 00・06・12・18時23分の `update`、19時41分の `recent`（JST 09・15・21・翌03時23分、翌04時41分）を継続。0〜239秒のランダム待機、既存の直列UA付き通信と応答後3秒以上、429・再試行処理を維持する。CLIは `scripts/run-ingest.sh` を共有。GitHubの同時実行制限とPGのadvisory lockを使用。変更がない手動検証も行える。取得を伴わない公開再試行は `publish` を使う。
- [同時実行](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)は `queue: max`。IngestとBackupで直列化し、待機中の実行の置き換えを防ぐ。GitHub側で起動されない実行はキューでも保証できない。混雑しやすい毎正時を外したまま、定期取得の回数は増やさず、前回カーソルから差分を再開する。
- 定期updateで通常版の確定・配備・疎通確認・変更時のサイト保存をすべて終えてから、直近30時間にrecent成功がない場合だけ追加補完する。正本と一致することを確認し、字幕の追加取得なしで1回実行。成功なら別の空DBで検証し、正本を更新して次の公開で反映する。失敗時はその作業DBから再生成しない。Actionsに通常版の公開成功と補完失敗を併記し、ジョブは失敗、更新用チェックに `/fail` を送る。次の定期updateで正本から再判定し、日次recentが先に成功すれば追加取得を省く。独立した日次recentの成功時はその回に公開する。
- `pull` はAES-256-GCM認証後、空のPG18に復元して全表の件数と行ハッシュ集計を検査。ローカルだけに移行を適用する。取得成功時に `pack` で別DBへの再復元と履歴の連続性を照合する。`push` は認証済みETagと親SHA-256の組、世代、取得履歴・変更履歴の既存部分、カーソル後退を検査する。訂正・論理削除・再解析による現行行数の増減は許容する。履歴を `history/日付/SHA256.bin` に初回限定で退避し、[If-Match](https://developers.cloudflare.com/r2/api/s3/api/)で正本を交換。412は空の作業先で最新版からやり直す。取得失敗時は可能な限り `failed/` に隔離する。強制中断では確定前の変更が失われ得る。
- 正本確定後にサイトキャッシュを読み、生成、鮮度・リンク・エラー画面・予算検査、配備を行う。日付境界だけ再生成1回。配備後、公開先のhealthが200、Worker経由、48時間以内、生成した `api/live` と取得時刻一致であることを最大4回確認してから `site.v1` を交換する。生成や配備確定前の失敗なら直前版が残る。取得なしで `publish` を実行できる。配備確定後の異常では自動で元に戻らないため、下記手順で旧版へ戻す。キャッシュ破損時は正本を保持し、隔離環境でキャッシュを使わず再生成して照合する。公開前の失敗は `/status` に出ない。Actions通知とMonitorを併用する。
- 毎回の正常復元後にUTC当月の `static-monthly-YYYY-MM` を照会する。欠損時は復元・照合済みの暗号文と親を照合してR2に再接続せずに所有者証明書でCMS暗号化し、90日間GitHub Artifactに保管する。main由来のIngestの手動・定期実行、期限、サイズ、実行ID、成果物IDとSHA-256を照合する。失敗はジョブ末尾で通知し、次回も試行。R2側は月別キーをHEADし、404の場合だけpullで復元済みの暗号文を `If-None-Match: *` で保存する。正本の再ダウンロードは不要。毎月ダウンロードして保全し、四半期ごとに別端末で復元する。
- Monitorは毎日03:17 UTCに48時間超の鮮度異常、35日超の月次欠損、R2の設定・容量異常を検出する。[定期実行](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)は遅延や欠落があり、公開リポジトリは60日間の無活動で停止し得る。手動で無効にしたワークフローは自動復帰させない。停止時はActionsの対象画面で有効化し、最後に成功した位置から再実行する。

### 外部監視と通知

GitHub自体の停止は、外部に届く定期信号が途絶えたことで検知する。監視先の登録と動作確認が終わるまで無人運用を開始しない。以下の名前は推奨値。2つのSecret名はコードと一致させる。

| 画面 | 入力または確認する内容 |
| --- | --- |
| Healthchecks.io → [Sign Up](https://healthchecks.io/pricing/) | オーナーが旅行中も使えるメールアドレスを登録・確認。Hobbyist（月額0ドル、20チェックまで）の2枠を使う。支払い設定は不要 |
| Projects | `AnimeAirtimeTracker` を選択または作成する。管理APIキーは不要 |
| Checks → Add Check | 以下の2件を別々に作成する。[Simple](https://healthchecks.io/docs/configuring_checks/) を選び、PeriodとGrace Timeを入力。両方ともHTTP POSTを許可し、可能ならOnly POSTにする。本文フィルターなし |
| [Integrations](https://healthchecks.io/docs/configuring_notifications/) → Email | オーナー本人がスマホで受信できるメールアドレスを確認。必要なら追加して認証する。障害と復旧の通知を両方受信する。予備は本人の別メール等 |
| Checks → 各チェック詳細 → Integrations | 作成したメール連携を2件ともON。Ping URLはそれぞれGitHubの `production` のSecretへ格納 |
| GitHub → 個人のSettings → Notifications → Actions | 実行失敗のメール通知を有効化。定期実行者が受信できることを確認 |

| チェック名 | Period | Grace Time | 最終成功からの無通信判定 | Secretと成功条件 |
| --- | ---: | ---: | ---: | --- |
| `aat-production-update` | 6時間 | 24時間 | 30時間 | `INGEST_HEARTBEAT_URL`。定期差分または手動updateの成功。recentやpublishだけでは更新しない |
| `aat-production-monitor` | 24時間 | 24時間 | 48時間 | `MONITOR_HEARTBEAT_URL`。鮮度・R2・GitHub月次退避・定期実行維持の全検査成功 |

11月21日〜12月18日の定期Ingest 73回で、起動間隔が14時間を超えたのは11回、最大23.65時間。定期Monitor 25回の開始遅延は中央値10.4時間、最大23.0時間。Graceは両方24時間とし、公開データの48時間の鮮度判定は維持する。無通信判定は起動予定時刻とは別に、最後の成功信号を基準にする。追加補完の失敗は通常版公開済みでもジョブの失敗として通知する。

[UUID方式のURL](https://healthchecks.io/docs/http_api/) は `https://hc-ping.com/<UUID>` の形式だけを使う。末尾の `/fail`、`/start`、空白、引用符を付けない。Secret値は非公開。ジョブは成功時に本文なしでPOSTし、明示的な失敗では無通信の猶予を待たず `/fail` を送る。取得失敗の隔離処理より通知を優先する。リダイレクトは拒否し、ログ、DB、例外情報を送信しない。未設定時は警告のみで信号は送られない。ジョブ開始前の失敗、キャンセル、通知処理そのものの失敗も無通信で検知する。

**受入試験**

1. 通知先のテスト送信を本人が受信する。短いPeriodの使い捨てチェックで初回成功、失敗、復旧、無通信、再復旧の順に確認する。本番チェックへ模擬成功を送らない。
2. 公開承認後はmainでIngestのupdateとMonitorを手動実行し、各チェックに該当する成功信号と直近時刻が表示されることを確認。定期差分2回と日次再取得1回、初回月次Artifactのダウンロード、照合、別環境での復元を確認する。
3. Healthchecks.ioはサイト自体のHTTP巡回を行わない。外形監視は Better Stack（無料プラン、オーナーのアカウント）で行い、次の値で設定する。検証Workerの認証情報を渡さない。監視アカウントの作成・通知受信はオーナーが行う。実際の設定値が下表と異なる場合は、この表を直す。

   | 項目 | 設定値 |
   | --- | --- |
   | 監視の種類 | HTTP(S)の死活監視 |
   | URL・方式 | `https://anime-airtime-tracker.marckono2825-033.workers.dev/api/health`、GET |
   | 間隔 | 15分 |
   | 失敗判定 | 200以外、またはタイムアウト（任意で本文に `"ok":true` を含むこと） |
   | 通知先 | オーナー本人のメールまたはプッシュ通知。公開チャンネルは使わない。アドレスはリポジトリに書かない |
   | 検知できること | サイトの停止、48時間を超えるデータの古さ（healthが503）、GitHub Actions自体の停止の結果としての古さ |
4. 障害時は最終成功時刻・Actionsの実行履歴・R2容量と保持規則を確認する。スケジュール欠落ならmainのupdateを1回実行し、必要時にrecentを追加。データ確定済みで配信のみ失敗ならpublishを使う。配備後の異常では下記の復旧手順を使う。

### 復旧とロールバック

1. `INGEST_ENABLED=false` で停止し、配備中の処理が終わるのを待つ。表示だけに問題があるときは、Cloudflare の Deployments で前の正常版を選ぶか `AAT_WRANGLER_MODE=production WORKER_NAME=anime-airtime-tracker npx wrangler rollback <version-id> --name anime-airtime-tracker` を使う。[直近100版は保持](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)されるが、古い版は期限がある。公開ファイルとWorkerを同時に戻してもR2のDBは自動では戻らない。
2. DB側も損傷している場合、最新の無傷な `history/` を読み取り専用で別ディスクに取得し、名前のSHA-256を照合。空の作業先、`out/current` なし、空のローカルDBを用意し `npx tsx scripts/static/state.ts unpack /absolute/path/to/archive.bin`。認証、14テーブル等の全件数、移行履歴、カーソル、直近変更・枠を照合。`npm run static:build` と配信試験を行う。現正本が無事なら `pull` が同じ復元を行う。R2または鍵を喪失した場合は、別途保管した月次CMSを[既存手順](operations.md#backup-and-restore)で復号し、新規DBに復元する。
3. 過去の版を復元するとその後の履歴は戻らない。現正本・失敗退避を残し、差異を調査・回収してから**別の空バケット**（`anime-airtime-tracker-production-recovery-YYYYMMDD`、同じ保持規則・新しいバケット限定キー）に `npx tsx scripts/static/state.ts recover --allow-rollback` で投入し、設定をそちらに変更する。必要な期間のみ再取得・派生再計算を行い、検証後に公開。次回の復旧可能時点は通常直近の成功、R2全損では最後の外部退避時点。実測時間は[退避記録](archive/pr75-audit.md)を参照。
4. Cloudflare全体の障害や旧構成へ戻す場合は、最新の正本を新しい互換PGへ復元し、旧版コードのスキーマ互換性と読み取りロール、Vercelの接続、正規URL、転送解除を確認する。古いNeonへ無条件で再接続しない。Vercelの301を解除し、旧URLの応答と監視先を確認してから `STATIC_PIPELINE=false`、旧接続設定、最後に `INGEST_ENABLED=true`。広告を開始している場合は Hobby の利用条件を再確認し広告を止める。R2の配信外障害・DB停止では現公開データが残るが、Cloudflare配信自体の広域障害には別ホストが必要。

### 期日のある作業

| 日時（JST） | 作業 | 担当 |
| --- | --- | --- |
| 2026-12-25 15:15以降 | 検証バケットの `history/` の試験ファイルが自動削除されたことを一覧で確認する | 運用者 |
| 2027-03-18 15:15以降 | 検証バケットの `monthly/` の試験ファイルが自動削除されたことを確認し、その後に検証バケットを削除する（ロック期限まで削除できない） | オーナー |
| 2027-03-18 18:06まで | 旧構成の最終Neonバックアップ（Backup run 50262954742 のArtifact `anime-airtime-tracker-2026-12-18.dump.cms`）が失効する。それまでにダウンロードし、ダイジェストを照合して別に保管する。[旧構成の後片付け](static-recovery.md#旧構成の停止と後片付け)の前提 | オーナー |
| 毎月 | 当月の `static-monthly-YYYY-MM` Artifact（90日で失効）をダウンロードして保全し、Monitorの実行結果でR2容量の警告がないことを見る | 運用者 |

## 公開HTMLと分割JSONの配布範囲

2026年12月18日に[利用説明](https://docs.cal.syoboi.jp/about/)、[bot規則](https://docs.cal.syoboi.jp/rule/bot/)、[db.php仕様](https://docs.cal.syoboi.jp/spec/db.php/)を確認。自動取得を含むコピーが許され、共通の公開データを開発者側で取得・保存して利用者へ配信する設計が推奨されている。取得は公式APIから必要な項目・期間に限定し、識別UA、連絡先、直列通信、応答後3秒以上の待機、差分取得、キャッシュと再試行制限を維持する。ページを開いても取得元に問い合わせない。

| 対象 | 既存サイトと静的版の差 |
| --- | --- |
| HTML | 各話名、放送時刻、注記の有無、過去の変更・取り消し、放送枠の判定、出典リンクを表示。静的版では作品履歴の放送コメントと、作品・放送枠ページの備考の引用を省く。生XML、原文の保管領域、取得ログ、非公開の履歴テーブルは配信しない |
| `/api/live` | 旧版は現在から2時間先までに重なる放送。静的版は生成時のアニメ日から3日間。局・作品と開始終了時刻、再放送判定等を含む |
| `/data/*.json` | 旧版では主に検索条件や個別ページごとに提示。静的版は索引から各週のパスを取得できる。作品名、読み、英題、分類、局の出典ID、放送・作品・局の結合用ID、時刻、長さ、フラグ、話数、各話名、集計値などを機械的にまとめて再構成できる。ハッシュ名やrobotsの除外は非公開設定ではない |

12:31の補完版（全収録期間・20局・再放送込み）で、週別1,426本に323,343放送。各話名が入るのは307,615放送で、同じ回の別局放送もそれぞれ数える。形式2で番組表に不要な放送コメント30,342件を週別JSONから除外し、トップ用も表示用11項目に限定。変更前と全放送の残る11列を照合した。全1,542本のJSONは合計47,527,264バイトから44,695,308バイトになった。初回は `out/current` と `site.v1` のない環境で生成し、旧形式の配信資産を混ぜない。

**公開範囲**　索引から全期間の放送明細と各話名を再構成できる。公式説明にはこの規模・形式、第三者の文章の権利、商用利用の範囲について個別の明記を確認できなかった。サイト側の判断で表示・検索・統計に必要な項目と独自集計に限定し、出典とリンクを明記する。運営者の個別回答は一律の公開条件にしない。明確な禁止や重大な権利上の懸念が見つかれば対象を除外するか、公開前に所有者へ報告する。広告とアフィリエイトの判断は別途行う。

## 将来の広告・アフィリエイトとアクセス解析

- [Cloudflare の契約](https://www.cloudflare.com/terms/)と[開発者向けサービス条件](https://www.cloudflare.com/service-specific-terms-developer-platform/)で広告・アフィリエイトへの一律禁止は確認できなかった。Free Servicesを使うサイト上でのカード情報収集・処理には制限がある。決済は提携先が扱い、本サイトに入力欄を設けない。個別提携先の許可、掲載権、将来のサービス継続を保証するものではない。
- 現在の広告設定は未導入。将来はレビュー対象の `data/` 配下に提携先ID、許可HTTPSホスト、TID、商品・動画・グッズの種別、表示文、URL、有効期間を持つ。提携先とTIDを検証し、未登録・無効・期限切れは出さない。全体スイッチは既定OFF。該当作品の生成入力にだけ有効リンクを加え、ON/OFF・停止・提携先変更は取得不要の `publish` で反映。静的アンカーに `rel="sponsored nofollow noopener"` を設定し、リンク直近に「広告」「PR」などを明示する。閲覧時のAPI、個人識別、動的リダイレクトは不要。
- [消費者庁の表示に関するQ&A](https://www.caa.go.jp/policies/policy/representation/fair_labeling/faq/stealth_marketing/)、[Amazonアソシエイト規約](https://affiliate.amazon.co.jp/help/operating/agreement/)の参加者表示・商品情報・画像の利用条件、各提携先の条件を掲載前に確認する。[Googleの複製コンテンツ方針](https://support.google.com/publisherpolicies/answer/11190248?hl=ja)も踏まえ、独自分析や有用な編集を含むページを優先する。AdSenseの審査・同意管理・ads.txt・CSP・表示速度とレイアウト変動の評価は別途必要。今回は申請・広告挿入・追跡を行っていない。
- 静的版はVercel Analyticsのタグを含めず、Cloudflare配信時の通信記録を `/privacy` に記載した。旧Next経路は従来どおり。[Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/about/) を採用するなら、事業者・送信項目・目的・同意の要否・Cookie等の記述を更新し、実際のビーコンに必要なCSPだけを許可する。自動挿入と手動タグの二重計測を避ける。PV・訪問指標とエッジのリクエスト数を分け、実人数とは解釈しない。データが整うまで集計値を公表しない。

## 公開可否の判定

- ローカルで確認済みの範囲は、通常の作品閲覧でDBとWorkerの実行が0、停止中の閲覧、代表URLの機能・SEO一致、全件生成と部分更新、破損時の停止、バックアップの別DB復元。
- 試算は現在相当・10倍・100倍で月 $0。最新の本番トラフィック、実際のダンプ増加率、クラウド課金とモバイル実機の性能は継続確認が必要。
- 移行時の三者照合と初回投入の記録は[最終退避と照合手順](static-recovery.md)を参照。
