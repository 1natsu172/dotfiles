# Phase 4: コミット手順・メッセージ規約・監査（履歴優先の 2 段コミット）

`1natsu-auto-resolve-conflicts` の Phase 4 でコミットまたは `--continue` を実行する際の正本。履歴優先の 2 段コミット手順、操作種別ごとの規定、コミットメッセージ規約、フットプリント規約、監査クエリを集約する。

## なぜ merge を 2 段にするか

マーカーを消した最終結果だけを 1 コミットに積むと、git ログには解消後の姿しか残らず、**どのマーカーをどう解消したか（解消の diff）**が履歴から消える。後で不具合が出たとき、レビュワーは解消判断の誤りを切り出して追えない。

merge を次の 2 段に分けることで、`git diff <①>..<②>` が解消内容そのものになる。

1. **①スナップショットコミット**: git が吐いた生の衝突状態（マーカー入り）。2 親を持つマージコミット。
2. **②解消コミット**: ①を親に持つ 1 親の通常コミット。マーカー除去・検証済みのコード。

## 操作種別ごとの方針

- **merge（全ファイル自動解消時）**: 2 段コミット（①スナップショット → ②解消コミット）。
- **混合 bail-out（一部のみ自動解消）**: 2 段コミットを行わず、解消済みファイルを残したまま未コミットで handoff する。
- **stash pop**: コミットを作らない操作のため 2 段は適用せず、解消済みファイルを `git add` するに留める。フットプリントは完了報告テキストにのみ記載する。
- **rebase / cherry-pick**: 2 段にせず **1 段**で畳む。

### rebase / cherry-pick を 2 段にしない理由

replay 中のコミットにマーカーを焼き込むと、次の 5 つの問題が生じる。

1. マーカー入りの壊れたコミットが元の機能コミットのメッセージを名乗ったまま履歴に残り、意味が壊れる。
2. `git bisect` が壊れたコミットを踏んで誤判定する。
3. 競合コミット数だけ「壊れ＋解消」のペアが増殖する。
4. force-push が前提となり、壊れた履歴を強制プッシュして既存レビューコメントが剥がれる。
5. pre-commit や CI が各コミットで落ちる。

rebase / cherry-pick の監査性は、解消サマリと必要に応じた `git range-diff` / reflog で担保する。

## merge の 2 段コミット手順

前提として、Phase 2 を通して `git add` は一切しておらず、index に unmerged stages（ベース・ours・theirs の 3 版）が残っている。Phase 3 の検証もすでに通過している。

衝突原文を自前の固定パスへ退避してはならない（並列実行で衝突するため）。原文は常に `git checkout --merge` で index から復元し、退避するのは検証済みの解消後ファイルのみとする。退避先には `mktemp -d` の一意ディレクトリを使い、最後に削除する。

bash 3.2 / zsh / sh での移植性を保つため、配列ではなく一時ファイルと `while IFS= read -r` を使う。

```bash
# 0) Phase 4 開始時点で未ステージの unmerged ファイル集合を一度だけ確定する。
#    テキスト解消ファイルも Auto-Regenerate で再生成した lockfile もここに含まれる。
#    save / checkout --merge / restore の 3 ステップすべてで同一の LIST を使う。
LIST="$(mktemp "${TMPDIR:-/tmp}/conflict-list-XXXXXX")"
git diff --name-only --diff-filter=U > "$LIST"
SAVE="$(mktemp -d "${TMPDIR:-/tmp}/resolved-XXXXXX")"

# 1) 検証済みの解消後内容を一意ディレクトリへ退避（先頭ハイフン対策に `--` を付ける）
while IFS= read -r f; do
  mkdir -p -- "$SAVE/$(dirname "$f")"
  cp -- "$f" "$SAVE/$f"
done < "$LIST"

# 2) ①スナップショットコミット: index からマーカー入り原文を復元してマージコミットを作成
while IFS= read -r f; do
  git checkout --merge -- "$f"
  git add -- "$f"
done < "$LIST"
git commit --no-verify -F - <<'MSG'
Merge branch '<source>' into <target> [conflict snapshot]

Raw conflict state before resolution. The next commit resolves the markers.

conflict-snapshot by 1natsu-auto-resolve-conflicts
MSG

# 3) ②解消コミット: 退避した解消後内容を全件復元して通常コミットを作成
while IFS= read -r f; do
  cp -- "$SAVE/$f" "$f"
  git add -- "$f"
done < "$LIST"
git commit -F - <<'MSG'
Resolve merge conflicts

- <path1> — <ours|integrated|theirs>: <一行根拠>
- <path2> — regenerated via `<command>` (<frozen-verification> verified)

auto-resolved by 1natsu-auto-resolve-conflicts
MSG

# 4) 一時ファイルの削除（機密を含みうるソースを残さない）
rm -rf "$SAVE" "$LIST"
```

### 手順の要点

- **`--no-verify` は①のみ**: マーカー入りコードは pre-commit hook に弾かれるため①のみ `--no-verify` を付ける。②は解消後コードに対して通常どおりフックを通す。
- **lockfile 等も同じ `LIST` に含める**: lockfile を手順 2 から外すと unmerged のまま残り、①の `git commit` が失敗する。同一の `LIST` で退避・復元することで、②解消コミットに再生成済み lockfile が正しく入る。
- **bail-out との関係**: ①スナップショットは Phase 3 検証通過後の Phase 4 冒頭で初めて作るため、Phase 0〜3 のどこで bail-out しても履歴は汚染されない。

## rebase / cherry-pick の 1 段手順（破壊的 amend 禁止）

解消済みファイルをステージングし、`--continue` で元コミットメッセージを保持したまま継続する。

```bash
git add <resolved-file-1> <resolved-file-2> ...
git rebase --continue      # rebase の場合
git cherry-pick --continue # cherry-pick の場合
```

> [!CAUTION]
> **`--continue` の前に `git commit --amend` を実行してはならない。**
> コンフリクト停止時点では replay 対象コミットはまだ作成されておらず、HEAD はひとつ前の既存コミットを指している。ここで amend すると無関係な既存コミットを上書きし、履歴を破壊する。

フットプリントは操作種別に応じて次のように扱う。

- **rebase（既定）**: コミットへ無理に注入せず、**完了報告テキスト**に解消サマリと `auto-resolved by 1natsu-auto-resolve-conflicts` を記す。コミットにも残す場合は、`git rebase --continue` が当該 replay コミットを作成し、**それが HEAD であるときに限り** `git commit --amend` で追記してよい。後続コミットまで完了して HEAD が別コミットへ移った場合は amend しない。迷えば既定（報告テキストのみ）に倒す。
- **cherry-pick**: 単一コミットの適用であり、`--continue` が作成したコミットがそのまま HEAD になる。フットプリントをコミットへ残す場合は、`--continue` の**後**に `git commit --amend` で追記してよい。

## コミットメッセージ規約

### merge（2 段）

①スナップショットコミットには、Git の自動生成タイトルを活かし `[conflict snapshot]` を付与する。

```text
Merge branch '<source>' into <target> [conflict snapshot]

Raw conflict state before resolution. The next commit resolves the markers.

conflict-snapshot by 1natsu-auto-resolve-conflicts
```

②解消コミットでは、本文へ解消サマリを置き末尾にフットプリントを付与する。

```text
Resolve merge conflicts

- <path1> — <ours|integrated|theirs>
- <path2> — <ours|integrated|theirs>

auto-resolved by 1natsu-auto-resolve-conflicts
```

### rebase / cherry-pick（安全に amend 追記する場合）

元コミットメッセージ（cherry-pick で自動付与される `(cherry picked from commit <hash>)` を含む）の末尾に追記する。

```text
<元のコミットメッセージ>

[Conflict resolution]
- <path1> — <ours|integrated|theirs>

auto-resolved by 1natsu-auto-resolve-conflicts
```

### 解消サマリの書式

各ファイルを 1 行で記す。採用方針（`ours` / `integrated` / `theirs`）は小文字を推奨し、統合など複雑な判断には一行根拠を添える。

```text
- <relative-path> — <ours|integrated|theirs>: <一行根拠>
```

Auto-Regenerate で lockfile を再生成した場合は `regenerated` を使い、再生成コマンドと frozen 検証結果を 1 行に含める。

```text
- package.json — integrated: 両側で別ライブラリを追加、dependencies を統合
- pnpm-lock.yaml — regenerated via `pnpm install` (frozen-lockfile verified)
- Cargo.lock — regenerated via `cargo generate-lockfile` (`cargo build --locked` verified)
- go.sum — regenerated via `go mod tidy` (`go mod verify` verified)
```

### Conventional Commits との整合

`git log --oneline -10` で直近のマージコミット慣習を確認する。`Merge branch '...'` が慣習ならそのまま使い、`chore(merge): ...` 等の独自規則があれば追従する。rebase / cherry-pick は元メッセージを維持する。

## フットプリント規約と不要記述の禁止

次の 2 つの文字列は**完全一致**で最終行に記す。

- 解消コミット: `auto-resolved by 1natsu-auto-resolve-conflicts`
- スナップショットコミット: `conflict-snapshot by 1natsu-auto-resolve-conflicts`

trailer 形式（例: `Auto-Resolved-By: ...`）にしない理由は 3 つある。`git log --grep` で確実に抽出できる点、CI に trailer を削除されるリスクを避けられる点、そして 2 文字列を使い分けて解消コミットとスナップショットを明確に区別できる点による。

次の内容はコミットメッセージに含めない。

- `Co-Authored-By` 行（人間との協働ではないため）
- 絵文字（リポジトリ慣習に依存させないため）
- 「自動で」「お任せで」といった口語表現
- フットプリント以外の AI に関する記述（バージョン番号や日時も含めない）

## 監査クエリと検証コマンド

merge の 2 段構成では、解消コミットは 1 親の通常コミットであり、`--merges` では拾えない。また、スナップショットコミット（2 親）は意図的にマーカーを含むため、CI のマーカー検査は `conflict-snapshot by 1natsu-auto-resolve-conflicts` を持つマージコミットを除外するか、`HEAD` ツリーを対象にする必要がある。

コミット後の検証・監査には次のコマンドを使う。

```bash
# トポロジー確認: 最新（解消コミット）は 1 親、その親（スナップショット）は 2 親
git log --pretty='%h %p %s' -3

# 解消内容そのものの diff を確認
git diff HEAD^..HEAD

# 解消コミット末尾のフットプリント確認
git log -1 --format=%B | tail -1
# -> "auto-resolved by 1natsu-auto-resolve-conflicts"

# 本スキル経由の解消コミット抽出（通常コミットなので --merges は付けない）
git log --grep="auto-resolved by 1natsu-auto-resolve-conflicts" --oneline

# 2 段 merge のスナップショット特定（その子が解消コミット）
git log --grep="conflict-snapshot by 1natsu-auto-resolve-conflicts" --oneline

# ツリー内容でのマーカー有無確認（git show HEAD は diff の削除行を拾うため :file を使う）
git show HEAD:<file>  | grep -c '<<<<<<<'   # 解消コミット: 0
git show HEAD^:<file> | grep -c '<<<<<<<'   # スナップショット: >0
```
