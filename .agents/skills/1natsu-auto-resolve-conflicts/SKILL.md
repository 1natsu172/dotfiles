---
name: 1natsu-auto-resolve-conflicts
description: Git コンフリクト解消を AI 単独で自動化する自走スキル。merge / rebase / cherry-pick / stash pop の衝突時に、履歴と意図を読んで両側の機能を壊さず統合し、検証とコミット（--continue）まで完了する。stale な PR（mergeable:false）の未衝突状態からも base 追従で解消でき、merge は2段コミットで残す。「自動でコンフリクト解消」「コンフリクト解消お任せ」「auto resolve conflicts」「stale な PR を base 追従して解消」「mergeable false を直して」などの自走依頼で使う。デグレ防止を最優先し、安全に判断できなければ 1natsu-pair-resolve-conflicts へ引き継ぐ。1ファイルずつ承認して進めたい場合は本スキルではなく 1natsu-pair-resolve-conflicts を使う。
license: MIT
metadata:
  author: 1natsu
  version: "1.3.0"
---

# Auto Resolve Conflicts（自動コンフリクト解消）

コミット履歴・diff・検証結果という観測事実だけを根拠に、コンフリクトの解消・検証・コミット（または `--continue`）までを AI 単独で完了させる自走モード。

姉妹スキル `1natsu-pair-resolve-conflicts`（人間と 1 つずつ承認を取りながら進める協調モード）と対をなす。本スキルは安全に判断できる範囲を一気にやり切り、デグレ懸念があれば潔く pair モードへ引き渡す。

## 解消の定義（相互機能保持）

コンフリクトマーカー（`<<<<<<<` / `=======` / `>>>>>>>`）を消すこと自体はゴールではない。**マーカーの除去と、両側の機能を壊さない整合した統合**が揃って初めて「解消」と呼ぶ。

ours と theirs がそれぞれ別の機能を実装しているのに片側を丸ごと捨てるのは、解消ではなくデグレにあたる。履歴から両側の意図を読み取り、両方の機能が解消後コードに生き残ることを担保する。

## 起点と対話ルール

本スキルは次の 2 パターンから開始する。

1. **すでにコンフリクト状態**: `git status` に unmerged paths がある（merge / rebase / cherry-pick / stash pop 進行中）。Phase 0 から開始する。
2. **未コンフリクトで追従が必要**: stale な PR（`mergeable:false`）など、ローカルは未衝突のまま base 追従すると衝突が起きる状態。Phase A で base 追従して衝突を発生させ、Phase 0 に合流する。

基本は人間に承認を求めず、出力のみで自走する。確認を取る例外は、意図不明時のモード選択（pair と本スキルの選択）、Phase A で base 統合意図が不明または base ブランチを特定できない場合、および Phase 3 で検証コマンドが見つからない場合に限る。ユーザーに選択肢を提示する場面では、プラットフォームが提供する対話型の選択 UI を使う。

## モードの開始

### 明示的な起動

次のような依頼を受けたら、即座に自動モードへ入る。

- 「自動でコンフリクト解消して」「コンフリクト解消お任せ」「auto resolve」
- 「黙って解消して」「コミットまで自動でやって」「--continue まで一気に」「自走で解消」
- 「stale な PR を base 追従して解消して」「mergeable false を直して」「base へ追従してコンフリクト直して」（未衝突なら Phase A から）
- 「この PR を base へマージできる状態にして」「最新の base を追従して」（目標のみの依頼。未衝突でも base より遅れていれば Phase A から）

### AI からの提案

コンフリクトを検知し、ユーザーが「自動で」「お任せ」「自走」を示唆している場合は本スキルへの移行を提案する（勝手に入らない）。明確な意思表示がなければ、`1natsu-pair-resolve-conflicts` と本スキルのどちらで進めるかを 1 回だけ確認する。

```text
コンフリクトが発生しています。自動モードで解消からコミットまでやり切りますか？デグレ懸念があれば途中で pair モードに切り替えます。
```

### 起動直後の宣言

モードに入ったら、次の 4 点を 1 メッセージで宣言する。

- 自動モードで進めること
- 起点（既コンフリクト状態か、Phase A で base 追従するか）
- 解消・検証・コミット（または `--continue`）まで自走すること
- デグレ懸念があれば `1natsu-pair-resolve-conflicts` へ切り替えること

## Phase A: 追従の起点作り（未コンフリクト起動時のみ）

`git status` に unmerged paths がなく、かつユーザーの意図が「現在のブランチや PR を base へ統合できる状態にする」であるときに実行する。既コンフリクト状態なら Phase 0 へ進む。

- ユーザーは「base を merge して」と機構を指定せず、症状（「PR が stale」「mergeable=false」）や目標（「base へマージできる状態にして」）だけを伝えることが多い。ローカルに衝突がないからといって「解消対象なし」と即断せず、base との乖離（`git log --oneline <base>..HEAD` と `HEAD..<base>`）を観測する。
- 逆に、base 統合の意図が読み取れない場合は勝手に merge せず、状況を報告するか 1 回確認する。
- 既定の追従戦略は `git merge origin/<base>`（remote がなければローカルの `git merge <base>`）とする。force-push 不要で PR のレビュー履歴が維持され、Phase 4 の 2 段コミットとも整合する。
- 衝突せずに取り込めたら、作成されたマージコミットを報告して終了する。衝突が発生したら Phase 0 へ合流する。

前提確認・base ブランチ検出優先順・remote なし環境・rebase 慣習時の例外は `references/stale-pr-follow.md` を参照する。

## Phase 0: 状況把握と早期 bail-out チェック

まず操作種別と rerere の状態を確認する。

```bash
git status
git config rerere.enabled
git rerere status  # 有効な場合のみ
```

rerere が有効で自動解消が適用済みのファイルは、そのまま鵜呑みせず診断対象に含める。怪しい場合は観測事実を示したうえで `git rerere forget <file>` での取り消しを検討する。rerere が無効でも有効化は提案しない（設定変更はユーザー判断領域）。

続けて、作業ツリーの汚染（対象外の untracked / unstaged 変更）や即 bail-out 対象を確認する。巨大バイナリ・生成物・スナップショット、submodule、DB マイグレーション、依存 manifest の Auto-No、security-critical、deleted × modified 混在があれば即 bail-out する。

**lockfile（機械生成の依存解決ファイル）の両側変更は早期 bail-out しない。** ファイル名一覧ではなく性質で判定し、`Auto-Regenerate` としてパッケージマネージャで再生成する。詳細な判定基準と閾値は `references/bailout-rules.md`、lockfile の性質判定は `references/lockfile-regeneration.md` を参照する。

## Phase 1: 全体俯瞰とトリアージ

コンフリクト対象と両側の変更履歴を取得する。

```bash
git diff --name-only --diff-filter=U

# 操作種別ごとの両側コミット履歴
git log --oneline HEAD...MERGE_HEAD -- <files>          # merge
git log --oneline REBASE_HEAD~1..REBASE_HEAD -- <files> # rebase
git log --oneline CHERRY_PICK_HEAD -- <files>           # cherry-pick
```

ファイルごと（必要に応じてハンクごと）に 4 段階へ分類する。具体的な条件・閾値・判定優先順位は `references/bailout-rules.md` に従う。

- **Auto-OK**: import 文のみの競合、機械的な改名、空白・コメントのみの差分、ドキュメントや設定ファイルの独立追記など、安全に自動解消できるもの
- **Auto-Regenerate**: 性質判定と前提条件を満たす lockfile などの機械生成による依存解決ファイル（手動マージ厳禁、`references/lockfile-regeneration.md` 参照）
- **Auto-Risky**: 1 ファイル内ハンク数 4 以上、5 行以内の隣接変更、テストファイル、公開エクスポート定義、CI/CD 設定など慎重判断が必要なもの（2 つ以上該当で bail-out）
- **Auto-No**: 公開 API・関数シグネチャ不整合、安全に統合できない相互機能変更、security-critical、DB マイグレーション、依存 manifest 競合、規模超過など（1 つでも該当で原則全体 bail-out）

分類後、1 メッセージで次を宣言する。

- 全 N 件の内訳（Auto-OK / Auto-Regenerate / Auto-Risky / Auto-No の各件数）
- 選択する進路（全自動 / 再生成併用 / 混合 bail-out / 全体 bail-out）とその根拠
- 各カテゴリのファイル一覧

`Auto-No` が 1 件でもあれば**全体 bail-out**を原則とする。`Auto-OK` や `Auto-Regenerate` と依存関係がなく独立に解消できると明確に言える場合のみ、安全な部分だけを適用する**混合 bail-out**を選んでよい。迷えば全体 bail-out を選ぶ。

## Phase 2: 自動解消ループ

各ファイルは**直列**で処理する（並列化は依存関係の見落としを生むため禁止）。ループ内の推奨処理順は、**Auto-OK の manifest → Auto-Regenerate → 残りの Auto-OK** とし、最新 manifest の状態で lockfile を再生成する。

### 鉄則: Phase 2 では `git add` しない

Phase 2 を通して `git add` を一切実行しない。index に unmerged stages（ベース・ours・theirs の 3 版）を残すことで、Phase 4 の 2 段コミット時に `git checkout --merge` で衝突原文を復元でき、bail-out 時にも再衝突状態へ安全に戻せる。衝突原文を自前の固定パスへ退避する方式は並列実行で壊れるため採らない。

### Auto-OK ファイルの処理ステップ

1. **履歴調査**: `git log -p HEAD -- <file>` と相手側リビジョン（`MERGE_HEAD` 等）で両側の変更履歴と周辺コードを読む。
2. **意図推定**: 各ハンクについて「ours の意図」「theirs の意図」を 1 行ずつ言語化する。意図が読み取れないハンクは `Auto-No` に再分類して bail-out する。
3. **解消方針決定（片側採用の妥当性チェック）**: `ours 採用` / `theirs 採用` / `統合` / `一方を基準にしたセマンティック移植` から選ぶ。片側を丸ごと捨てる採用が許されるのは、捨てる側が「純粋なリネーム・フォーマット・空白やコメントのみ・採用側の完全な部分集合」で固有の変更がないと観測事実で証明できる場合に限る。両側が別の機能・分岐・意味的変更を加えているなら統合か移植を選び、安全に行えなければ `Auto-No` として bail-out する。
4. **解消適用**: コンフリクトマーカーを除去してコードを書き込む（`git add` しない）。
5. **機能保持チェック（相互機能保持ゲート）**: 両側 diff から抽出した追加シンボル（関数・メソッド・エクスポート・分岐・設定キー・テストケース）および既存行の意味変更を 1 件ずつ照合し、両側の固有機能が解消後コードに残っているか grep 等で実測確認する。理由なく欠落していれば `Auto-No` に再分類して bail-out する。
6. **局所検証**: 言語に応じた軽い構文チェックを実行する（例: `tsc --noEmit <file>`, `python -m py_compile <file>`, `go vet <pkg>`, `cargo check -p <pkg>`）。失敗時は即 bail-out する。
7. **進捗ログ**: `<file>: ours採用 / 統合 / theirs採用 — <一行根拠>` を出力する。片側採用の場合は、捨てた側に固有機能がない根拠を含める。

### Auto-Regenerate ファイルの処理ステップ

lockfile などの機械生成ファイルは手動マージせず、次の順で再生成する（詳細・対応表・オフライン対応は `references/lockfile-regeneration.md` 参照）。

1. 性質判定と前提条件を確認する（欠ければ `Auto-No` として bail-out）。
2. 対応 manifest が解消・確定済みであることを確認する。
3. lockfile を削除したうえで、エコシステム対応の再生成コマンドを実行する。
4. frozen / immutable 検証コマンドで manifest との整合を確認する（失敗時は bail-out）。
5. 進捗ログ `<lockfile>: regenerated via <command> (<frozen-verification> verified)` を出力する。

### ループ中の bail-out

局所検証の失敗、意図不明、機能保持チェック違反、または解消過程での不整合発覚が起きたら、解消を書き込み済みのファイルは `git checkout --merge -- <file>` で再衝突状態に戻す。それ以前に完了した他ファイルはワーキングツリーに残したまま混合 bail-out へ切り替える。

## Phase 3: 検証の自動検出と実行

リポジトリ直下の設定ファイルやタスク定義から、`typecheck` / `lint` / `test` / `build` のコマンドを抽出して実行する。対象は `package.json` / lockfile / `pyproject.toml` / `Cargo.toml` / `go.mod` / `Makefile` / `Justfile` / `mise.toml` / `.pre-commit-config.yaml` 等。

### 検出ポリシー

- **JS/TS パッケージマネージャ優先順**: `package.json` の `packageManager` フィールドを最優先する。未指定で複数 lockfile が混在する場合は **`bun.lock` / `bun.lockb` > `pnpm-lock.yaml` > `yarn.lock` > `package-lock.json`** の順で確定する。
- **pre-commit**: `.pre-commit-config.yaml` がある場合、変更ファイルに対する `pre-commit run --files <files>` を `lint` カテゴリに含める。
- **モノレポの絞り込み**: `pnpm-workspace.yaml` / `turbo.json` / `nx.json` / `lerna.json` / `workspaces` / `[workspace]` / `go.work` があればモノレポとみなす。変更ファイルが属する workspace（横断依存があれば依存元を含む）に絞って検証する。

### 実行ポリシー

- **順序（stop-the-line）**: `typecheck → lint → test → build` の順で実行し、いずれかが失敗したら後続を止める。
- **タイムアウト**: 各カテゴリ 5 分。超過したら停止して bail-out する。
- **失敗時の扱い**: 自動修正は試みず、失敗ログ（カテゴリ・コマンド・終了コード・出力末尾 30 行）を添えて即 bail-out する。
- **flaky・環境依存の疑い**: テスト名やファイル名に `docker` / `db` / `database` / `network` / `e2e` / `integration` を含む場合、または過去ログに失敗履歴がある場合は環境依存を疑う。失敗時は人間判断のため即 bail-out する。
- **デグレ切り分け**: 解消ミスか既存不具合かの切り分け（`git stash` で退避し変更前の片側コミットで再実行）は時間がかかるため既定では行わず、ユーザーが明示的に指示した場合のみ実施する。

### 検証コマンドが見つからない場合

検証コマンドを検出できなかった場合のみ、例外としてユーザーに 3 択を提示する。

1. 検証なしで Phase 4 に進む（自己責任）
2. `1natsu-pair-resolve-conflicts` に渡す
3. 検証コマンドを教える（受け取って実行）

これ以外の Phase 3 場面ではユーザー確認を取らない。

## Phase 4: コミット / `--continue` と完了報告

全ファイルが解消済み・検証通過済み・ステージング前（index は unmerged stages のまま）の状態で、操作種別に応じて完了処理を行う。手順・メッセージテンプレート・フットプリント規約・監査クエリは `references/two-stage-commit.md` を参照する。

- **merge（2 段コミット）**: 解消の diff を履歴から辿れるようにするため、2 段でコミットを積む。①マーカー入りスナップショットコミット（2 親、`--no-verify`、フットプリント `conflict-snapshot by 1natsu-auto-resolve-conflicts`）を先に作成する。次に②解消コミット（1 親、フットプリント `auto-resolved by 1natsu-auto-resolve-conflicts`）を積む。混合 bail-out では 2 段コミットを行わず未コミットのまま引き継ぐ。
- **stash pop**: コミットを作らない操作のため 2 段コミットは適用せず、解消済みファイルを `git add` するに留める。フットプリントは完了報告テキストにのみ記載する。
- **rebase / cherry-pick（1 段）**: 2 段にすると replay 中のコミットにマーカーが焼き込まれ、元コミットの意味や `git bisect` を壊すため、解消済みファイルを `git add` して `--continue` で 1 コミットに畳む。**`--continue` の前に `git commit --amend` を実行してはならない**（直前の無関係な既存コミットを上書きし履歴を破壊するため）。フットプリントは既定で完了報告テキストに記す。rebase で次の衝突が発生したら、Phase 0 から再帰的に処理する。

### 完了報告

次の 3 点をまとめて出力する。

1. **解消サマリ**: 各ファイルでどう解消したかの 1 行リスト
2. **検証結果**: 実行した検証コマンドと結果（pass / fail / skip）
3. **完了アクション**: 実行したコマンドと結果（merge の 2 段コミットではスナップショットと解消の両ハッシュ、rebase では完了状態）

## bail-out プロトコル

bail-out が発動したら、次の 3 点を行う。

1. 適用済みファイルはワーキングツリーにそのまま残す（ロールバックを強制しない）。
2. 未解消ファイルと具体的な bail-out 理由を構造化して出力する。
3. `references/handoff-to-pair-resolve.md` から該当テンプレート（1〜7）を選び、`1natsu-pair-resolve-conflicts` への引き継ぎプロンプトを提示する。

Phase 3 検証失敗での bail-out 時点では、全ファイル解消済み・ステージング前（merge の①スナップショットも未作成）の状態にとどまる。ユーザーが pair での見直し・`git checkout --merge` リセット・既存問題切り分けを選べるよう、状態説明をプロンプトに含める。

bail-out は失敗ではない。デグレを起こす自動コミットより、安全に人間に渡す判断が常に優先される。

## 核心ルール

- **デグレ防止最優先**: 速度や完了率より安全な確信を優先し、迷ったら bail-out する。
- **相互機能保持**: 片側採用は「捨てる側に固有機能がない」と観測できる場合のみ許される。
- **観測根拠主義**: コミット履歴・diff・検証結果だけを根拠にし、「たぶん」「おそらく」で進めない。
- **不確実性の正直な報告**: 確信のない判断を自動解消済みと報告せず、曖昧さは bail-out 理由に明示する。
- **履歴優先と監査性**: merge は 2 段コミット、rebase / cherry-pick は 1 段とし、規定のフットプリントで後から監査できるようにする。
- **検証なしコミット禁止**: Phase 3 の検証コマンド未検出時にユーザーが明示選択した場合を除き、検証を飛ばしてコミットしない。
- **rerere の尊重**: 既存の自動解消は根拠なく破棄せず、無効な rerere を AI が勝手に有効化しない。

## 参考ドキュメント

読むタイミングに応じて参照する。

- `references/stale-pr-follow.md`: Phase A（未コンフリクト起動時の base 検出・追従）
- `references/bailout-rules.md`: Phase 0 / 1 / 2 の分類基準・閾値・判定優先順位
- `references/lockfile-regeneration.md`: lockfile 衝突時の性質判定・再生成手順・対応表
- `references/two-stage-commit.md`: Phase 4 のコミット手順・メッセージ規約・フットプリント・監査クエリ
- `references/handoff-to-pair-resolve.md`: bail-out 時の引き継ぎプロンプト集（テンプレート 1〜7）

## 関連スキル

- `1natsu-pair-resolve-conflicts`: 人間と 1 つずつ承認を取りながら解消する協調モード（bail-out 時の引き継ぎ先）
