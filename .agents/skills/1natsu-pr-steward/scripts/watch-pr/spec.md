# `watch-pr` 仕様書

`watch-pr` は、単一の Pull Request を監視して直交する 5 トラックと評価判定を構造化出力（`schemaVersion: 2`）で返すゼロ依存 Native TypeScript CLI の仕様正本です。

## 1. 実行環境と 3 層アーキテクチャ

- **ランタイム**: Node.js 22.18+（Native TypeScript）および Bun で追加依存なしに動作する。Node 標準モジュール（`node:child_process`、`node:util`）のみを使う。
- **ESM 固定と消去可能構文**: 全モジュールを `.mts` とし、利用先が `"type": "commonjs"` でも独立実行できる。`enum`・`namespace`・コンストラクタ引数プロパティを使わず、`import type` を明示する。
- **厳格な 3 層分離**:
  1. **ドメイン / プロトコル / スキーマ層（`types.mts`）**: 特定プロバイダへ依存しない純粋な型定義を置く。`PrContext`、`PrRepoRef`、`PrTarget`、`PullRequestFacts`、`ChecksSnapshot`、`ReviewThread`、`PrProvider`、`PrTracks`、`ReadyTracks`、`PrReason`、`ExitCode`、イベント型を定義する。
  2. **プロバイダアダプタ層（`adapters/github.mts`）**: `PrProvider` を `gh` CLI 経由で実装する `GhPrProvider`。外部コマンド実行、境界パース、ページネーション、エラー分類を担う。
  3. **ポリシー / 描画 / CLI 層（`policy.mts`、`render.mts`、`cli.mts`、`watch-pr.mts`）**: 評価・ポーリング・描画・CLI 制御を担う。`policy.mts` は GitHub アダプタを import しない。

## 2. CLI 引数契約

```text
watch-pr.mts [--once | --watch] [--pr <number>] [-R|--repo <[HOST/]OWNER/REPO>]
                    [--interval <seconds>] [--timeout <seconds>]
                    [--max-query-errors <count>] [--allow-draft] [--pretty] [-h|--help]
```

| オプション                       | 既定値                       | 制約・挙動                                                                                                                 |
| -------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `--once`                         | `false`                      | 1 回だけ評価し、全モード共通の終端イベントと終了コード（待機時は `WAITING` / `6`）を出して終了する。`--watch` と併用不可。 |
| `--watch`                        | `true`（省略時）             | 終端イベントまで監視ループを実行する。`--once` と併用不可。                                                                |
| `--pr <number>`                  | 省略（現在ブランチから推論） | 正の整数（先頭 `#` 許容）。                                                                                                |
| `-R, --repo <[HOST/]OWNER/REPO>` | 省略                         | 2 または 3 セグメント、先頭 `-`・空白・`.`/`..` セグメント不可。指定時は `--pr` 必須。                                     |
| `--interval <seconds>`           | `120`                        | 正の有限数（`> 0`、上限 `MAX_DURATION_SECONDS`）。ポーリング間隔。                                                         |
| `--timeout <seconds>`            | `0`                          | 0 以上の有限数（`>= 0`、上限 `MAX_DURATION_SECONDS`）。`0` は無制限。                                                      |
| `--max-query-errors <count>`     | `5`                          | 正の整数（`>= 1`）。`--watch` での連続一時エラー上限。                                                                     |
| `--allow-draft`                  | `false`                      | `--once` と `--watch` の両方で `Draft PR` を `eligibility:draft` 停止の対象外にする。                                      |
| `--pretty`                       | `false`                      | JSON ではなく人間向け要約を出力する（詳細項目を省くためエージェント実行では指定しない）。                                  |
| `-h, --help`                     | `false`                      | ヘルプを標準出力へ出して接続せず終了コード `0` で終了する。                                                                |

不正な引数、未知オプション、位置引数、`--once` と `--watch` の併用、`--repo` の `--pr` なし指定は標準出力へ何も書かず、標準エラーへ `error: <message>` を出して終了コード `64` で終了する。

## 3. GitHub プロバイダアダプタ契約（`adapters/github.mts`）

全外部呼び出しは `spawn` のストリーミング受信で実行する。タイムアウトは既定 30,000 ms（共有デッドライン残余で短縮、`MAX_TIMEOUT_MS = 2_147_483_647` 上限）で `SIGTERM` を送り、2,000 ms 後に `SIGKILL` で終了させる。

1. **`pullRequest(target, options)`**:
   - `gh pr view [pr] [-R repo]` で取得する。対象フィールド（`PR_VIEW_FIELDS`）は `number`〜`mergedAt` と `headRepository`・`headRepositoryOwner` の計 14 項目とする。
   - `url` を `parsePrUrl` で厳密検証（`https://<host>/<owner>/<repo>/pull/<number>`）して `PrContext` を抽出する。`github.com` を含むすべての `gh api` 呼び出しへ `--hostname <host>` を付ける。継続の `gh pr view` には `-R <repoSlug(context)>` を自動付与する。
   - `headRepository` と `headRepositoryOwner` から `headRepo`（`PrRepoRef | null`）を構築する（削除済みフォーク等で `null` の場合は `null`）。`headRepo` は出力メタデータ専用とし、以降の監視や API 取得には常に `context`（PR 側リポジトリ）を使う。
   - `mergeStateStatus` を PR コンテキスト単位で内部保持し、後続の `checks` 正規化へ渡す。
   - `mergeability` は `CONFLICTING` / `DIRTY` → `"conflicts"`、`BEHIND` → `"behind"`、`UNKNOWN` → `"computing"`、`BLOCKED` → `"blocked"` へ変換する。`CLEAN` / `DRAFT` / `HAS_HOOKS` / `UNSTABLE` は `"clean"` とする。
   - `approvalState` は `APPROVED` → `"approved"`、`REVIEW_REQUIRED` → `"review-required"`、`CHANGES_REQUESTED` → `"changes-requested"` とする。`null` または `""` は `"none"` へ正規化する。
   - `lifecycle` は `state === "MERGED"` または `mergedAt !== null` → `"merged"`、`state === "CLOSED"` → `"closed"`、それ以外 → `"open"` とする。
2. **`reviewThreads(context, prAuthorLogin, options)`**:
   - `reviews.totalCount`・`comments.totalCount`・`reviewThreads(first: 100, after: $after)` を終端まで取得する（`REVIEW_THREADS_QUERY`、重複カーソルは `missing-key`）。
   - `!isResolved` のスレッドだけを残し、先頭コメント（`comments(first: 1)`）から `isBot` を判定する。`author.__typename === "Bot"`、または `User` 以外かつ `login` 末尾が `[bot]`（大文字と小文字を区別しない）なら `true` とする。
   - `awaitingResolution` は次の全条件を満たすときだけ `true` とする。`prAuthorLogin !== null`、`lastComment !== null`、`!lastComment.isBot`、および `lastComment.authorLogin` と `prAuthorLogin` の一致（大文字と小文字を区別しない）。
3. **`checks(context, headRefOid, options)`**:
   - `CHECK_ROLLUP_QUERY` で `repository.object(oid: $oid)` に `headRefOid` を固定し、`statusCheckRollup.state` と `contexts(first: 100, after: $after)` を終端まで取得する。
   - `statusCheckRollup === null` は 1 ページ目（`after === null`）のみチェック 0 件（`rollupState: null`, `checks: []`）として扱う。継続ページや `object === null` は一時エラー（`missing-key`）にする。
   - `CheckRun` は `status !== "COMPLETED"` → `pending`、`conclusion === "SUCCESS"` → `passed`、`NEUTRAL` / `SKIPPED` → `skipped`、その他 → `failed` へ fail-closed 分類する。
   - `StatusContext` は `PENDING` / `EXPECTED` → `pending`、`SUCCESS` → `passed`、その他 → `failed` とし、未知 `__typename` は無視する。
   - `normalizeChecksSnapshot` は `mergeStateStatus === "BLOCKED"` かつ `headRollupState` が `ERROR` / `FAILURE` のとき `"rejected"` を返す。その他の `ERROR` / `FAILURE` は `"failed"`、`PENDING` / `EXPECTED` は `"pending"`、`SUCCESS` は `"clean"` とする。
4. **`viewerLogin(host, options)`**:
   - `gh api user --hostname <host>`（`github.com` 含む）で実行ユーザーを取得し、ホスト単位でインスタンス内にキャッシュする。
   - `401` / `403` などの非リトライエラー時は `null` を返してキャッシュし、一時エラーは上位へ伝播させる。

### エラー分類（`QueryFailure`）

| `kind`                | `retryable` | 発生条件                                                                                                                            |
| --------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `command-spawn`       | `false`     | `gh` の起動失敗（`ENOENT` / `EACCES` 等）                                                                                           |
| `invalid-context-url` | `false`     | PR URL の形式不正                                                                                                                   |
| `command-timeout`     | `true`      | コマンド実行または共有デッドライン超過                                                                                              |
| `json-parse`          | `true`      | 標準出力の JSON パース失敗                                                                                                          |
| `missing-key`         | `true`      | 必須フィールド欠落・型異常・重複カーソル                                                                                            |
| `graphql-error`       | 条件付き    | GraphQL `errors` が返却（`NOT_FOUND` / `FORBIDDEN` / `INSUFFICIENT_SCOPES` かつレート制限でない場合や恒久 stderr 一致時は `false`） |
| `command-exit`        | 条件付き    | 非 0 終了（未認証・401・403・404・PR/リポジトリ解決不可などの恒久エラー時は `false`、レート制限時は `true`）                        |

## 4. スナップショット取得と 5 つの直交トラック

`readSnapshot` は `provider.pullRequest` 実行後に `onContext` でコンテキストを確定し、`merged` または `closed` なら残りの呼び出しを省略して短絡する。`Open PR` / `Draft PR` では `headRefOid !== null` を検証したうえで `reviewThreads`・`checks`・`viewerLogin` を `Promise.allSettled` で並列取得する。複数失敗時は **予期しない例外 > 恒久 `WatcherQueryError` > 一時 `WatcherQueryError`** の順で代表エラーを送出する。

`evaluatePr` は `Open PR` / `Draft PR` の事実から互いに独立な 5 トラックを構築する。

| トラック      | フィールド / 状態値                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `eligibility` | `ownership: "self" \| "other" \| "unknown"`、`viewerLogin: string \| null`、`draft: "ready" \| "draft" \| "draft-allowed"` |
| `git`         | `status: "clean" \| "conflicts" \| "behind" \| "computing" \| "blocked"`                                                   |
| `checks`      | `status: "clean" \| "pending" \| "failing" \| "rejected"`、`all`、`failed`、`pending`、`skipped`                           |
| `comments`    | `status: "clear" \| "actionable" \| "awaiting-resolution"`、`actionable`、`awaitingResolution`                             |
| `approvals`   | `status: "approved" \| "none" \| "review-required" \| "changes-requested"`                                                 |

- `eligibility.ownership`: `authorLogin` と `viewerLogin` がともに非 `null` で大文字・小文字を区別せず一致すれば `"self"` とする。どちらかが `null` なら `"unknown"`、不一致なら `"other"` とする。
- `checks.status`: `failed.length > 0` なら `"failing"`、`rollupState === "rejected"` なら `"rejected"`、`rollupState === "failed"` なら `"failing"` とする。さらに `pending.length > 0 || rollupState === "pending"` なら `"pending"`、それ以外は `"clean"` とする。
- `comments`: `!awaitingResolution` を `actionable`、`awaitingResolution` を `awaitingResolution` へ分ける。`actionable` 非空なら `actionable`、それ以外で `awaitingResolution` 非空なら `awaiting-resolution`、両方空なら `clear` とする。

## 5. 7 段階評価（`evaluatePr`）と終了コード

`evaluatePr(snapshot, allowDraft)` は次の 7 ステップを上から順に評価する。`Open PR` / `Draft PR` では 5 トラックすべてを評価結果の `tracks` へ保持する。

1. **ライフサイクル短絡**: `merged` → `MERGED`（`reasons: []`）、`closed` → `CLOSED`（`reasons: ["lifecycle:closed"]`）。
2. **適格性ゲート**: `ownership !== "self"` なら `"eligibility:not-pr-author"`、`draft === "draft"` なら `"eligibility:draft"` を収集し、1 つ以上あれば `NEEDS_HUMAN`。
3. **Git 計算待ち**: `git.status === "computing"` → `WAITING`。`checks.status === "pending"` を兼ねるときは `["git:computing", "checks:pending"]`、それ以外は `["git:computing"]`。
4. **要対応ブロッカー（先行失敗優先）**: 他チェックが `pending` でも待たず、`git:conflicts`・`git:behind`・`comments:actionable`・`checks:failing`・`checks:rejected` を収集する。1 つ以上あれば `ACTION_REQUIRED`。
5. **チェック完了待ち**: `checks.status === "pending"` → `WAITING`（`reasons: ["checks:pending"]`）。
6. **チェック後 Human ゲート**: `comments.status === "awaiting-resolution"` で Bot スレッドを含みかつ `checks.skipped` が 1 件以上あるときは `comments:unverified-bot-threads` を積む。人間スレッドがあるか `checks.skipped` が 0 件のときは `comments:awaiting-resolution` を積む。さらに `approvals:review-required`・`approvals:changes-requested`・`git:blocked` を収集し、1 つ以上あれば `NEEDS_HUMAN`。
7. **準備完了**: 全トラックが `ReadyTracks` 条件を満たすことを検証して `READY`（`reasons: []`）を返す。条件は `ownership: "self"`、`draft !== "draft"`、`git: "clean"`、`checks: "clean"`、`comments: "clear"`、`approvals: "approved" | "none"` とする。

### 全 15 種 `PrReason` と終了コード一覧

- **Lifecycle（1）**: `lifecycle:closed`
- **WaitingReason（2）**: `git:computing`、`checks:pending`
- **ActionReason（5）**: `git:conflicts`、`git:behind`、`comments:actionable`、`checks:failing`、`checks:rejected`
- **HumanReason（7）**:
  - 適格性・コメント: `eligibility:not-pr-author`・`eligibility:draft`・`comments:awaiting-resolution`・`comments:unverified-bot-threads`
  - 承認・Git: `approvals:review-required`・`approvals:changes-requested`・`git:blocked`

| 終了コード | 終端イベント `kind` | 意味                                                                  |
| ---------- | ------------------- | --------------------------------------------------------------------- |
| `0`        | `READY` / `MERGED`  | `--help`、または両モードでマージ準備完了・`Merged PR`                 |
| `2`        | `ACTION_REQUIRED`   | 両モードで自律対応可能なブロッカーを検出                              |
| `3`        | `NEEDS_HUMAN`       | 両モードで適格性ゲートまたは人手判断ゲートにより停止                  |
| `4`        | `CLOSED`            | 両モードで未マージの `Closed PR` を確認                               |
| `5`        | `TIMEOUT`           | `--watch` で `--timeout` 超過（待機中または一時エラー継続中）         |
| `6`        | `WAITING`           | `--once` で計算中またはチェック進行中                                 |
| `7`        | `ERROR`             | `--once` 取得失敗、`--watch` 恒久エラー、または連続一時エラー上限到達 |
| `64`       | なし（stderr のみ） | CLI 引数不正                                                          |

## 6. ポーリング・タイムアウト・リトライ契約

- **単調時計と共有デッドライン**: 時刻計測は `performance.now()` を使う。`--timeout > 0` 時は開始時刻から単一の `deadlineMs` を算出し、プロバイダ呼び出し（`min(30_000, remainingMs)` 制限）と待機スリープで共有する。
- **32-bit `setTimeout` 分割**: `sleepMs` は `MAX_TIMEOUT_MS`（`2_147_483_647` ms）単位で分割待機し、長時間指定時の即発火を防ぐ。
- **コンテキスト固定とキャッシュ**: `--watch` では初回 `pullRequest` 成功時にターゲットを `{ kind: "context", context }` へ固定し、別 PR への乗り移りを防ぐ。`viewerLogin` もホスト単位でウォッチループ内にキャッシュする。
- **監視間隔**: 初回はすぐに取得し、待機判定のたびに `interval` 秒待つ。重複出力を省いた回も期限を確認し、期限内なら監視を続ける。
- **失敗時の挙動**:
  - `--once`: 一時エラーでもリトライせず即座に `ERROR`（終了コード `7`, `failures: 1`）を返す。
  - `--watch` 恒久エラー（`!failure.retryable`）: 即座に `ERROR`（終了コード `7`）を返す。
  - `--watch` 一時エラー: 期限超過なら `TIMEOUT`（終了コード `5`, `failure` 付き）、`failures >= maxQueryErrors` なら `RETRY` を出さず `ERROR`（終了コード `7`）を返す。それ以外は `RETRY` を出力し、`min(max(interval, 60) * 2^(failures - 1), 300)` 秒（残りデッドラインで上限切り詰め）待機後に再試行する。既定の再試行間隔は 120、240、300、300 秒。成功で `failures` を `0` へ戻す。

## 7. `schemaVersion: 2` JSON / NDJSON 出力契約

既定出力は 1 イベント 1 行のコンパクト JSON（`--watch` は NDJSON ストリーム）で、次の共通エンベロープを持つ。`--pretty` 指定時は `renderPretty` により 4 トラック表・`Eligibility`・`Outcome`・`Reasons` と制御文字エスケープ済みサマリーを出力する（一部情報を省略するためエージェントは使わない）。

```json
{
  "schemaVersion": 2,
  "sequence": 1,
  "observedAt": "2026-12-08T00:00:00.000Z",
  "mode": "once | watch",
  "kind": "READY | MERGED | ACTION_REQUIRED | NEEDS_HUMAN | CLOSED | TIMEOUT | WAITING | ERROR | RETRY",
  "terminal": true,
  "exitCode": 0
}
```

同一の `--watch` 実行内で `pr` と `reasons` が同じ `WAITING` が連続した場合、NDJSON と `--pretty` の両方で最初の 1 件だけを出力する。`RETRY` は毎回出力し、復旧直後の `WAITING` も出力する。終端イベントは省略しない。`sequence` は出力イベントに対して 1 から連番を振る。

- **進捗イベント（`terminal: false`, `mode: "watch"`, `exitCode` なし）**:
  - `WAITING`: `pr`（`PrContext`）, `reasons`（非空 `WaitingReason[]`）
  - `RETRY`: `failure`（`QueryFailure`）, `consecutiveFailures`, `retryInSeconds`
- **終端イベント（`terminal: true`）**:
  - `READY`（`mode: "once" | "watch"`, `exitCode: 0`）: `pr: OpenPrMetadata`, `tracks: ReadyTracks`, `reasons: []`
  - `MERGED`（`mode: "once" | "watch"`, `exitCode: 0`）: `pr: ClosedPrMetadata`, `reasons: []`
  - `ACTION_REQUIRED`（`mode: "once" | "watch"`, `exitCode: 2`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<ActionReason>`
  - `NEEDS_HUMAN`（`mode: "once" | "watch"`, `exitCode: 3`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<HumanReason>`
  - `CLOSED`（`mode: "once" | "watch"`, `exitCode: 4`）: `pr: ClosedPrMetadata`, `reasons: ["lifecycle:closed"]`
  - `TIMEOUT`（`mode: "watch"`, `exitCode: 5`）: 待機時は `pr: PrContext` と `reasons: NonEmpty<WaitingReason>`。エラー継続時は `pr?: PrContext`・`reasons: []`・`failure: QueryFailure`。
  - `WAITING`（`mode: "once"`, `exitCode: 6`）: `pr: OpenPrMetadata`, `tracks: PrTracks`, `reasons: NonEmpty<WaitingReason>`
  - `ERROR`（`mode: "once" | "watch"`, `exitCode: 7`）: `failures`, `failure: QueryFailure`

## 8. 型レベル不変条件（`tests/1natsu-pr-steward/types.compile.ts`）

`@ts-expect-error` により次の不正状態がコンパイル不能であることを検証する。

- ブランド型 `PrNumber` への素の `number` 代入
- `ownership: "other"` / `"unknown"` または `draft: "draft"` を含む `ReadyTracks`
- `git.status` が `"conflicts"` / `"behind"` / `"computing"` / `"blocked"` の `ReadyTracks`
- `checks.status` が `"pending"` / `"failing"` / `"rejected"` の `ReadyTracks`
- `comments.actionable` または `comments.awaitingResolution` が非空の `ReadyTracks`
- `approvals.status` が `"review-required"` / `"changes-requested"` の `ReadyTracks`
- 非 `0` の `exitCode` または `schemaVersion: 1` を持つ `READY` 終端イベント
- `exitCode: 0` を持つ `--once` の `WAITING` 終端イベント、および `terminal: true` を持つ `--watch` の `WAITING` 進捗イベント

## 9. 設計判断メモ（ADR）

- **他人の PR に対する書き込み停止と全トラック読み取りの両立**: `evaluatePr` のステップ 2 で `eligibility.ownership !== "self"` を `NEEDS_HUMAN`（`eligibility:not-pr-author`）として停止する。これにより他者 PR や実行ユーザー未特定（`"unknown"`）の PR に対する書き込み系の自律ループを防ぐ。一方で `readSnapshot` と `evaluatePr` は `tracks` 全体を組み立てて出力に含めるため、`--once` による状態確認や概況報告は妨げない。
- **プロバイダ非依存コアとアダプタの分離**: GitHub 固有の `gh` 呼び出し、GraphQL クエリ、`mergeStateStatus` や `[bot]` 判定は `adapters/github.mts` に閉じ込める。これにより `policy.mts` と `types.mts` を純粋関数と固定フェイクで高速かつ決定論的に検証できる。
- **`--settle` 待機バッファの不採用**: 判定直後に固定秒数を待つ `--settle` バッファは、実運用でレースが観測されるまで導入しない。`git:computing`（`UNKNOWN`）と `checks:pending` のポーリングで `READY` 誤報を防ぐ方針を維持する。
