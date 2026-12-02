---
name: 1natsu-pr-review-handler
description: GitHubのPRレビューコメントを読み、判断・コード修正・返信・サマリー投稿まで自律的に処理する。「レビューを対応して」「PRの指摘を直して」「レビューコメントを処理して」などのPRレビュー対応タスクで使う。人間レビュワーとAIレビューツール（Devin・Copilot・CodeRabbit・Gemini等）を区別せず処理する。
license: MIT
metadata:
  author: 1natsu
  version: "1.3.0"
---

# PR Review Handler

GitHubのPRレビューコメントを収集・判断・修正・返信・サマリー投稿まで一貫して処理する。人間レビュワーとAIレビューツール（Devin・Copilot・CodeRabbit・Gemini・Qodo等）は区別せず同じ手順で扱う。

## 1. PRの特定

ユーザーがPR番号やURLを指定していればそれを使い、指定がなければ現在のブランチから自動取得する。PR作成者のログイン名は次ステップのフィルタに使うため控えておく。

```bash
gh pr view --json number,url,title,headRefName,baseRefName,author
```

## 2. レビューコメントの収集

GitHub PRの指摘は3か所に分散しているため、**すべてのソース**を確認して見落としを防ぐ。

```bash
PR_NUMBER=<番号>
REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
PR_AUTHOR=<PR作成者のlogin>

# 1. インラインコメント（特定行への指摘とスレッド返信を全ページ取得）
gh api --paginate repos/$REPO/pulls/$PR_NUMBER/comments \
  --jq '.[] | {id, in_reply_to_id, path, line, position, body, user: .user.login}'

# 2. レビュー本文（CHANGES_REQUESTED 等の本文・折りたたみ内の nitpick を全ページ取得）
gh api --paginate repos/$REPO/pulls/$PR_NUMBER/reviews \
  --jq '.[] | select(.state != "APPROVED" and .body != "") | {id, body, state, user: .user.login}'

# 3. PR会話欄の一般コメント（Qodo 等の AI レビューや全体の指摘を全ページ取得）
gh api --paginate repos/$REPO/issues/$PR_NUMBER/comments \
  --jq '.[] | {id, body, user: .user.login}'
```

- いずれのソースも 30 件超で取りこぼさないよう必ず `--paginate` を付ける
- インラインコメントは `in_reply_to_id` で親コメントと返信を紐づけ、スレッド内の返信も文脈（追加の修正要求や既返信の確認）に含めて判断する
- CodeRabbitなどのAIレビューツールは、レビュー本文の `<details>` タグ内にnitpickを折りたたんで書くことが多い。折りたたみの中身も必ず確認する
- Qodoなど一部のAIレビューツールは、インラインではなくPR会話欄（`issues/$PR_NUMBER/comments`）にのみ指摘を投稿する

### 除外するコメント

次に該当するコメントは処理対象から外す。

- PR作成者（`$PR_AUTHOR`）自身のコメント
- outdatedなインラインコメント（`position == null`、コード変更で対象行が消えたもの）。スキップして返信もしない（`issues/$PR_NUMBER/comments` には `position` フィールドがないため適用しない）
- すでにresolved済みのスレッド
- すでに返信済み・対応済みのコメント（このスキルが過去に投稿したサマリーや二重対応を防ぐ）
- レビュー指摘を含まない自動通知（CIステータスやデプロイプレビュー通知など）

## 3. 各コメントの分析と判断

各コメントを次の3分類に振り分ける。

| アクション | 判断基準 |
|---|---|
| **Fix** | 修正箇所と内容が明確（バグ、命名、typo、スタイル統一など） |
| **Skip** | スコープ外、意図的な設計への反論、別PRで対応すべき内容 |
| **AskUser** | アーキテクチャや設計方針の選択、ビジネスコンテキストの判断が必要 |

- **Fixの見極め**: 変更対象のファイルと行が特定でき、既存コードのパターンや慣習に照らして妥当と判断でき、影響範囲が局所的で副作用を読めるものを対象にする。`suggestion` ブロックがある場合は提案コードを参考にしつつプロジェクト慣習に合わせて修正する
- **AskUserの見極め**: 複数の正解がある選択を迫られている、ビジネス要件や優先度の判断が必要、大きなリファクタリングや設計変更を伴う場合は自律判断せず確認に回す
- **重複・矛盾する指摘の扱い**:
  - 複数レビュワーから同じ指摘が来ている場合は、コード修正を1回にまとめ、各コメントへ個別に返信する
  - ある指摘を直すと別の指摘と矛盾する場合は、優先度の高い方を採用し、不採用側の返信に理由を記載する

## 4. ユーザー確認（AskUserがある場合のみ）

`AskUser` と判断したコメントがある場合は、**ここで作業を止めて**ユーザーに判断を仰ぐ。回答を得てからステップ5へ進む。

```text
以下のコメントは判断が必要です。どう対応しますか？

1. [@reviewer] "コメント内容"
   → A: [選択肢A]
   → B: [選択肢B]
   → スキップ（今回は対応しない）

2. ...
```

## 5. コード修正

`Fix` と判断したコメントとユーザーが指示した対応を順に適用する。同一ファイルに対する複数の指摘はまとめて修正する。

1. 対象ファイルを読む
2. 指摘箇所を特定する
3. 修正を適用する
4. 返信とサマリーに使うため修正内容を控えておく

## 6. コミットとプッシュ

すべての修正が終わったら、変更したファイルだけを個別に指定してコミット・プッシュする（`git add -A` は使わない）。コミットメッセージは `1natsu-commit` のConventional Commitsルールに従う。

```bash
git add <修正したファイル>
git commit -m "fix: address PR review comments

- [修正した指摘の簡潔な説明]
- ..."
git push
```

## 7. 個別コメントへの返信

インラインコメント（`pulls/$PR_NUMBER/comments`）には個別にスレッド返信する。レビュー本文（`pulls/$PR_NUMBER/reviews`）やPR会話欄（`issues/$PR_NUMBER/comments`）の指摘はスレッド返信先がないため、ステップ8のサマリーに集約して回答する。

プッシュ後にコミットSHAを取得する。

```bash
COMMIT_SHA=$(git rev-parse HEAD)
```

返信は1〜2行で簡潔に書き、修正済みコメントには変更箇所へのリンクを添える。リンクから差分を確認できるため詳細な説明は不要。

**Fix（単一箇所の変更）**

```text
対応しました。[何をどう変えたか1〜2行]

https://github.com/$REPO/blob/$COMMIT_SHA/$FILE_PATH#L$LINE
```

**Fix（複数箇所にまたがる変更）**

```text
対応しました。[何をどう変えたか1〜2行]

https://github.com/$REPO/commit/$COMMIT_SHA
```

**Skip**

```text
[理由]のため今回は対応を見送りました。
```

### フッター署名（全返信・サマリー共通）

すべての返信とサマリーの末尾に次の署名を付ける。

```markdown
---
<sub>🤖 by [1natsu-pr-review-handler](https://github.com/1natsu-vacation/agent-skills) | $AI_TOOL ($MODEL_NAME)</sub>
```

`$AI_TOOL` と `$MODEL_NAME` は実行中のエージェント環境に合わせて埋める。正確な値を取得できない場合は推測せず、次のようにフォールバックする。

- モデル識別子が不明な場合: ツール名のみ記載（`| $AI_TOOL`）
- ツール名も不明な場合: `|` 以降を省略（`<sub>🤖 by [1natsu-pr-review-handler](https://github.com/1natsu-vacation/agent-skills)</sub>`）

## 8. サマリーコメントの投稿

PRにサマリーコメントを**1つだけ**投稿する。該当項目がないセクション（「見送り」「要確認」など）は省略する。フッター署名のフォールバック方針はステップ7と同じ。

`'EOF'` の単一引用ヒアドキュメント内ではシェル変数が展開されないため、投稿前に `<REPO>`・`<COMMIT_SHA>`・`<FILE_PATH>`・`<LINE>` などを実値へ置き換えて記述する。本文中のバッククォートがコマンド置換されないよう、`<<'EOF'` の引用自体は外さない。

```bash
COMMIT_SHA=$(git rev-parse HEAD)

gh pr comment $PR_NUMBER --body "$(cat <<'EOF'
## レビュー対応サマリー

### 対応済み
- **[コメントの要約]**: [対応内容] ([`<FILE_PATH>#L<LINE>`](https://github.com/<REPO>/blob/<COMMIT_SHA>/<FILE_PATH>#L<LINE>))
- ...

### 見送り
- **[コメントの要約]**: [見送った理由]
- ...

### 要確認
- **[コメントの要約]**: [理由・質問内容]
- ...

---
<sub>🤖 by [1natsu-pr-review-handler](https://github.com/1natsu-vacation/agent-skills) | <AI_TOOL> (<MODEL_NAME>)</sub>
EOF
)"
```
