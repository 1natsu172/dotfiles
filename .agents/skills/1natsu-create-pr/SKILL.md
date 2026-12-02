---
name: 1natsu-create-pr
description: GitHub PRの作成、PRタイトルやdescriptionの記述時に使う。ベースブランチの自動解決、Conventional Commits形式のタイトル、構造化されたdescription、英日（en/ja）対応を一貫して扱う。
license: MIT
metadata:
  author: 1natsu
  version: "1.6.0"
---

# Pull Requestの作成

Conventional Commits形式のタイトルと構造化されたdescriptionでGitHub PRを作成する。

## 1. ベースブランチの解決と変更分析

PRのマージ先（ベースブランチ）を自動で解決し、最新コミットだけでなくマージベースからの**すべてのコミット**を分析する。

### ベースブランチの解決順序

Epicブランチ（機能集積ブランチ）へ合流する運用に対応するため、常に `main` や `develop` へ向けず次の優先順位で決定する。

1. **スラッシュネストによる親ブランチ推論（優先）**: 現在のブランチ名に `/` が2つ以上含まれる場合、末尾セグメントを1つずつ削りながら `origin` に存在する最初の親ブランチを採用する。たとえば `epic/hoge-1234/feat/auth` なら `epic/hoge-1234/feat`（不在）を経て `epic/hoge-1234`（存在）をベースブランチにする。
2. **Git設定へのフォールバック**: スラッシュが1つ以下、または親ブランチが見つからない場合は追跡ブランチ（`branch.<current>.merge`、自ブランチと異なる場合のみ）を使う。それもなければリポジトリのデフォルトブランチ（`origin/HEAD`）にフォールバックする。

```bash
CURRENT_BRANCH=$(git branch --show-current)
BASE_BRANCH=""

# 1. スラッシュが2つ以上あれば親ブランチを探索
SLASH_COUNT=$(echo "$CURRENT_BRANCH" | tr -cd '/' | wc -c | tr -d ' ')
if [ "$SLASH_COUNT" -ge 2 ]; then
  CANDIDATE="$CURRENT_BRANCH"
  while [ "$SLASH_COUNT" -ge 1 ]; do
    CANDIDATE=$(echo "$CANDIDATE" | sed 's|/[^/]*$||')
    if git show-ref --verify --quiet "refs/remotes/origin/$CANDIDATE"; then
      BASE_BRANCH="$CANDIDATE"
      break
    fi
    SLASH_COUNT=$(echo "$CANDIDATE" | tr -cd '/' | wc -c | tr -d ' ')
  done
fi

# 2. 見つからなければ追跡ブランチまたはデフォルトブランチへフォールバック
if [ -z "$BASE_BRANCH" ]; then
  TRACKING=$(git config "branch.$CURRENT_BRANCH.merge" 2>/dev/null | sed 's|^refs/heads/||')
  if [ -n "$TRACKING" ] && [ "$TRACKING" != "$CURRENT_BRANCH" ]; then
    BASE_BRANCH="$TRACKING"
  else
    BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD | sed 's@^refs/remotes/origin/@@')
  fi
fi
```

### 変更の収集

解決した `BASE_BRANCH` を起点に、作業ツリーとマージベースからの全差分を並列に確認する。`BASE_BRANCH` はステップ5の `--base` オプションにそのまま渡す。

```bash
MERGE_BASE=$(git merge-base "origin/$BASE_BRANCH" HEAD)

git status &
git diff --cached &
git log --oneline "$MERGE_BASE..HEAD" &
git diff --stat "$MERGE_BASE..HEAD" &
wait
```

## 2. 言語の決定

対応言語は `en`（英語）と `ja`（日本語）で、次の優先順位で決める。1つのPR内で言語を混在させない。

1. ユーザー依頼で明示された言語（例: 「日本語でPRを作って」「`ja`」「英語で作成して」「`en`」）
2. デフォルトは `en`

## 3. PRタイトルの作成

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/) に従い `<type>(<scope>): <description>` で書く。

- タイプ（`feat` / `fix` / `docs` / `refactor` / `test` / `chore` 等）を省略しない（例: `Add new feature` ではなく `feat: add new feature`）
- 絵文字なし・命令形・先頭小文字・末尾ピリオドなしを守る

```text
feat(auth): add OAuth2 authentication
fix(api): resolve timeout on large requests
docs(readme): update installation instructions
refactor(db): extract query builder into module
```

## 4. PR descriptionの作成

### リポジトリテンプレートがある場合

`.github/pull_request_template.md` が存在する場合は、その構成に厳密に従う。見出しの変更や独自セクションの追加はせず、全セクションを埋める（該当しない項目は `N/A` と書く）。

### テンプレートがない場合

基本は `Summary`（`概要`）と `Test plan`（`テスト計画`）の2セクションで構成する。

- **Summary / 概要**: 1〜3項目の箇条書き、現在形で「何を・なぜ」変えたかを具体的に書く。コードを見ればわかる実装の詳細は省く
- **Test plan / テスト計画**: チェックボックス形式で、実行可能な具体的検証シナリオを書く

変更の性質に応じて、次のセクションを追加する。

- **複雑な変更**: `Background`（変更のコンテキストや動機）と `Implementation Details`（採用したアプローチや主要な設計判断）を加える
- **破壊的変更**: `Breaking Changes`（変更点と利用者への影響）と `Migration Guide`（番号付きの移行手順）を加える

| English | Japanese |
|---|---|
| Summary | 概要 |
| Test plan | テスト計画 |
| Background | 背景 |
| Implementation Details | 実装の詳細 |
| Breaking Changes | 破壊的変更 |
| Migration Guide | マイグレーションガイド |

**English の例**

```markdown
## Summary
- Add user authentication with OAuth2
- Implement token refresh mechanism

## Test plan
- [ ] Test OAuth2 login flow
- [ ] Test token refresh
- [ ] Verify error handling
```

**Japanese の例**

```markdown
## 概要
- OAuth2によるユーザー認証を追加
- トークンリフレッシュ機能を実装

## テスト計画
- [ ] OAuth2ログインフローのテスト
- [ ] トークンリフレッシュのテスト
- [ ] エラーハンドリングの確認
```

## 5. プッシュとPRの作成

リモートにブランチが存在しない場合は、先に `git push -u origin <branch>` でプッシュする。その後、`gh pr create` でドラフトPRを作成してURLを返す。

- デフォルトで `--draft` を付ける
- ステップ1で解決した `BASE_BRANCH` を必ず `--base` に指定する
- 複数行のbodyにはHEREDOC（`cat <<'EOF'`）を使う

```bash
gh pr create --draft --base "$BASE_BRANCH" --title "feat(scope): description" --body "$(cat <<'EOF'
## Summary
- Changes

## Test plan
- [ ] Tests
EOF
)"
```
