# 切り替え直前の最終退避と観測履歴の照合

[初回監査・再監査と12月18日の退避記録](archive/pr75-audit.md) ｜ [本番設定・公開・復旧](static-delivery.md#移行準備と日常運用)

2026年12月18日12:31 JSTの補完後、[旧経路の14:39の取得](https://github.com/marc2825/AnimeAirtimeTracker/actions/runs/50233587520)が成功した。新規277放送・更新9放送のうち、補完版との重複は最終退避時に確定する。どちらもそのまま初回投入しない。切り替え、マージ、旧経路停止は別途承認後に限る。

## 取得を止める前に

1. Neonの対象とFreeの残量、接続可否、直近の旧Ingestの成功を確認する。転送制限中は延期し、契約を変更しない。配布範囲の確認、本番用の鍵、独立媒体、対象名とR2規則の検査、旧Vercelの版番号と復帰手順、監視設定を先に済ませる。
2. 別途マージが承認されたら `STATIC_PIPELINE` は未設定か `false` でマージする。このPRに本番DBのマイグレーションはない。旧系が引き続き動くことと、Vercel自動配備の影響を確認する。
3. 手元で `sha256sum -c SHA256SUMS` を実行。暗号化したディスクに所有者専用の作業先と空のPG18を用意する。builtin C.UTF-8、UTF8、UTC、接続先はループバックに限定し、復元前にマイグレーションを適用しない。PG18クライアント、Node 24、OpenSSLと証明書に対応する手元の秘密鍵を使う。接続先や秘密鍵はログや引数に書かない。
4. `DATABASE_URL` と `VERIFY_DATABASE_URL` を別々の空DBに設定し、`npx tsx scripts/static/recovery.ts verify /absolute/path/to/migration-filled.dump.cms` で補完版を2回復元する。最初のDBをBとして保持。12:26の共通祖先も別途保全する。照合と生成の予行を先に済ませる。

## 承認後の停止と最終退避

- 旧系の成功直後、次の定期取得まで余裕がある時に `MIGRATE_ON_PUSH=false`、`INGEST_ENABLED=false` にする。mainへの変更、手動取得・移行を止め、待機中・実行中のIngest、Migrate、Backup、他の書き手がなくなるまで待つ。最後の実行ID、成功時刻、退避開始時刻をUTCで記録する。静的側でも取得しない。
- Freeで読み出せることを確認し、Actions → Backup → Run workflow → main を1回だけ実行する。`backup.yml` は本番を読み、空のPG18に復元して全表の件数を比較し、所有者証明書でCMS暗号化する。実行元、成功、ArtifactのID・期限を確認。該当ZIPをダウンロードし、GitHubのArtifact digestと `sha256sum` の一致、`unzip -t` の成功を確認する。ZIPと中のCMSのハッシュを混同しない。自動失効前にCMSとチェックサムを独立した媒体にも保管する。
- 新しい空DB2個に接続先を入れ替え、`npx tsx scripts/static/recovery.ts verify /absolute/path/to/final.dump.cms` で実ファイルを検証する。再暗号化・再復号後のダンプSHA-256、全表の件数・行ハッシュ集計、カーソル、移行履歴を照合。最初の復元をAとする。旧系で最後に成功した実行がAに無い場合は停止。これ以降は隔離コピーだけを使う。

## 分岐の照合と採用条件

`DATABASE_URL` にA、`SUPPLEMENT_DATABASE_URL` にBの復元先を設定し、`npx tsx scripts/static/reconcile.ts` を実行する。両方とも読取専用トランザクション。終了コード0は比較処理の完了を示す。採用には以下の確認も必要。

- `.artifacts/reconciliation/diff-*/` の表別JSONは各DB内の参照用IDだけを持つ。`onlyA` と `onlyB` は片方だけの行、`repeatsA/B` は同じ内容の余剰行、`brokenA/B` は変更前後の連鎖または参照異常。途中終了時の結果は使わない。原本のSHA-256、比較の向き、結果と採否を非公開で保管する。
- `BroadcastIdentity` は出典と外部放送ID、`Broadcast` はその現行ハッシュ・論理削除・欠落判定・出典の更新情報、`BroadcastSeen` は初回・最終観測時刻。片側だけの放送を除いて両側に差のあるIDは変更候補。時刻や作品名だけで放送をまとめない。
- `BroadcastRevision` は作品・局の内部IDを出典と外部IDに戻し、放送、観測時刻、種別、変更前後、取得コマンドと開始時刻を比較する。同じ訂正の別時刻の観測も残す。`ImportRun`、`FetchLog`、`RawPayload` のハッシュとサイズ、`CoverageWindow`、`SyncCursor` を突き合わせ、未完了実行、照合範囲外の欠損、再取得による削除判定、カーソルの飛びを確認。元応答の再ハッシュや全列の等価性はこの差分検査の対象外。
- Aを作業用の別DBへ複製し、両方にある観測は一度だけ採用する。B固有の観測に対しては放送別に取得元、出典の改訂番号・更新時刻、前後の値と取得範囲を確認する。必要なら隔離コピーだけでトランザクションを使い、作品・局・放送を外部IDで対応付け、取得実行、原文、取得ログ、範囲、変更履歴の参照を再構成する。既存IDの衝突、二重のCREATED、過去への巻き戻し、最も進んだカーソルの一律採用を避ける。同一状態の別観測を架空の変更にしない。DBに重複登録できない証拠は両原本と対応表で復元可能に保つ。
- 統合の自動実行はしない。候補をA・B双方と再照合し、全差分の説明、重複・履歴断絶・未解決欠損ゼロ、外部キー・シーケンス、字幕、取得時刻と同期位置を確認する。候補だけにローカルの `DATABASE_URL` と `DIRECT_DATABASE_URL` を設定し、`npm run db:deploy` と `npx prisma migrate status` を実行。必要時のみ `npm run ingest -- derive`、全件生成・検査を行う。候補も `SOURCE_DATABASE_URL` と空DB2個を使い `recovery.ts rehearse` で暗号化・復元し、採用した原本とハッシュを記録する。
- 判定完了後に[空の本番R2へのseedとpull](static-delivery.md#切り替え前の確認と初回投入)へ進む。最終退避後に旧系の書き込みがあれば選定をやり直す。観測できなかった途中経過は不明のままにする。

## 延期と復帰

新経路で取得する前に退避・照合が長引く場合は作業を延期する。旧DBの健全性・接続を確かめ、`STATIC_PIPELINE=false`、旧設定の復帰、最後に `INGEST_ENABLED=true` として旧系の成功を確認する。再開後は改めて最終退避する。投入済みの正本を無条件に上書きしない。

新経路で取得した後は、まず取得を止め、実行の終了を待つ。新しいR2の正本を保全し、[復旧とロールバック](static-delivery.md#復旧とロールバック)に従う。旧DBへの復帰前に両方の観測を照合する。表示だけの障害ならWorkerの版だけを戻す。
