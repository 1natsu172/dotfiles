---
name: 1natsu-commit
description: Gitコミットの作成、コミットメッセージの記述・レビュー、変更の分割やステージング判断に使う。Conventional Commitsに沿ったメッセージ規約とアトミックコミットの運用方針を提供する。
license: MIT
metadata:
  author: 1natsu
  version: "1.4.0"
---

# Gitコミット規約

変更履歴を追いやすく保つためのGitコミット指針。コミット作成、メッセージ記述・レビュー、変更の分割やステージング判断に使う。

## 変更の分割とステージング

各コミットには1つの論理的な変更だけを収める。

- リファクタリングと機能追加を分ける
- フォーマット変更とロジック変更を分ける
- 依存関係の更新とコード変更を分ける
- 各コミット時点でコードベースが動作する状態を保つ
- 多数のファイルにまたがる数百行規模の巨大なコミットを避ける
- 不要なマージコミット（例: `Merge branch 'main' into feature`）を作らない

ステージング時は対象を明示して意図しない混入を防ぐ。

- `git add .` や `git add -A` を使わず、`git add <具体的なファイル>` で対象を絞る
- コミット前に `git diff --staged` でステージ済みの差分を確認する
- ビルド成果物などの不要な生成ファイル、`.env` などの環境ファイル、APIキーや認証情報はコミットしない（リポジトリで管理する lockfile や必要な生成コードは除く）

## コミットメッセージ

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/) に従う。仕様を把握していれば追加の読み込みは不要。タイプ・スコープ・破壊的変更・本文・フッターのルールに迷った場合のみ [references/conventional-commits.md](references/conventional-commits.md) を参照する。

```text
<type>(<scope>): <description>

[任意の本文]

[任意のフッター]
```

- 変更内容を具体的に書く。`"fix bug"` や `"update code"`、`"WIP"` のような曖昧な文言は避ける
- 英語の description は過去形（`"fixed"`、`"added"`）ではなく命令形（`"fix"`、`"add"`）を使う

## 例

良い例は変更の種類・範囲・内容が1行で伝わる。

```text
feat(auth): add two-factor authentication support
fix(cart): prevent duplicate items on rapid click
refactor(db): extract query builder into separate module
test(auth): add integration tests for password reset
docs(api): document rate limiting headers
chore(deps): update typescript to 5.4
```

次のようなメッセージは変更意図が伝わらないため避ける。

```text
update stuff
fix
WIP
asdf
```
