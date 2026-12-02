# Phase A: stale PR の base 追従

`1natsu-auto-resolve-conflicts` の Phase A で参照する手順書。ローカルではまだ衝突していないが、PR が stale（`mergeable:false`）になっていて base へ追従するとコンフリクトが起きるケースで、意図的に衝突を発生させてから Phase 0 へ合流する。

## 適用条件と意図の汲み取り

次の 2 つを満たすときに Phase A を実行する。すでにコンフリクト状態であれば Phase A を飛ばして Phase 0 へ進む。

- `git status` に unmerged paths がなく、merge / rebase / cherry-pick / stash pop のいずれも進行中でない
- ユーザーの意図が「現在のブランチまたは PR を base へ統合できる状態にする」こと

ユーザーは「base を merge して」と手段を指定しない場合が多い。次のどちらの形でも Phase A のトリガーとする。

- **症状の提示**: 「PR が stale」「`mergeable=false`」「base とコンフリクトしてマージできない」
- **目標の提示**: 「この PR を base へマージできる状態にして」「最新の base を追従して」「base へ取り込めるようにして」

ローカルに衝突がないからといって「解消対象なし」と即断してはならない。base を取り込む前の遅れた状態（behind）である可能性を観測で確かめる。反対に、base 統合の意図が読み取れない場合は勝手に merge せず、状況を報告するか 1 回確認する。

## 着手前の前提確認

追従を始める前に、次の 3 点を確かめる。

1. **進行中の git 操作がない**: `git status` に `merging` や `rebasing` 等が出ていない。
2. **ワーキングツリーが clean**: 未コミットの変更（untracked / unstaged）がない。汚染があれば責任分離できないため着手前に bail-out し、先に commit か stash するよう伝える。
3. **現在ブランチが PR の head である**: `git rev-parse --abbrev-ref HEAD` で detached HEAD やリリースブランチ上でないことを確認する。

## base ブランチの決定（優先順）

### 1. gh CLI と紐づく PR（最優先）

```bash
gh pr view --json baseRefName,mergeable,mergeStateStatus,headRefName
```

`baseRefName` を base に採用する。あわせて `mergeable` と `mergeStateStatus` を取得し、`CONFLICTING` や `BEHIND` といった追従根拠を報告に含める。`MERGEABLE` であれば衝突せず取り込める可能性が高い旨を添える。gh 未導入・未認証・PR 非紐づけなら次へ進む。

### 2. 上流追跡ブランチとリポジトリの default

```bash
git rev-parse --abbrev-ref --symbolic-full-name @{upstream}  # 例: origin/main
git symbolic-ref refs/remotes/origin/HEAD                     # 例: refs/remotes/origin/main
```

上流が `origin/<base>` を指していれば候補とし、なければ default ブランチ（典型的には `main` や `master`）を候補にする。ただし上流が同名 feature ブランチの追跡になっているだけのこともあるため、default ブランチと食い違う場合はユーザーに確認する。

### 3. いずれも不明な場合

ユーザーに 1 回だけ確認する。

```text
追従先の base ブランチを特定できませんでした。どのブランチに追従しますか？（例: `origin/main`）
```

## 乖離の観測（追従要否の裏取り）

base が決まったら、思い込みから merge せず観測事実で追従の要否を確かめる。

```bash
git fetch origin <base>         # remote が無ければ省略
git log --oneline <base>..HEAD  # PR 側にしかないコミット
git log --oneline HEAD..<base>  # base 側にしかない未取り込みコミット
```

- `HEAD..<base>` に未取り込みコミットがある（HEAD が base より遅れている）なら追従が必要と確定する。
- 遅れていない（すでに base を含んでいる）なら「統合済み・追従不要」と報告して終了する。

## 追従の実行と分岐

既定の追従戦略は **base を現在ブランチへマージする** 方式とする。

```bash
git fetch origin <base>
git merge origin/<base>
```

既定を merge にする理由は 3 つある。

- **force-push 不要**: 履歴を書き換えないため、PR の既存レビューコメントが行に紐づいたまま残る。
- **追記型で監査しやすい**: GitHub の「Update branch」と同じ挙動になる。
- **Phase 4 の 2 段コミットと整合する**: 発生した merge コンフリクトを `references/two-stage-commit.md` の手順で記録できる。

### remote や origin がない環境

`git fetch origin` が使えない環境では fetch を省き、ローカルの base ブランチを直接取り込む（`git merge <base>`）。ローカル `<base>` も存在しなければユーザーに確認する。リモート追従を要する状況でローカル base の古さが疑われるときは、`git log` で確認してユーザーへ伝える。

### 実行後の分岐

- **コンフリクトなしで完了**: 解消対象はない。作成されたマージコミット（または fast-forward の結果）を報告して終了し、2 段コミットは行わない。`mergeable:false` だったが最新 base ではテキスト衝突しなかった旨を添える。
- **コンフリクト発生**: 想定どおりの起点ができた。**Phase 0 に合流**し、通常の merge コンフリクトとして Phase 0〜4 を進める。

## 例外と姉妹スキルとの差異

- **rebase 慣習が明確な場合**: リポジトリや PR が明確に rebase 運用を採用しており、かつユーザーが force-push を許容している場合に限り、`git rebase origin/<base>` を選んでよい。この場合 Phase 4 は 1 段コミットになる。迷えば安全な merge を選ぶ。
- **`1natsu-pair-resolve-conflicts` での Phase A**: 基本の流れは同じだが、pair モードでは **fetch / merge を実行する前に必ず人間の承認を取る** 点が異なる。
