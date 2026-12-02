# Conventional Commits リファレンス

コミットメッセージやPRタイトルを作成するとき、また変更履歴を分類するときに [Conventional Commits 1.0.0](https://www.conventionalcommits.org/) の細部を確認するためのリファレンス。

## 基本フォーマット

```text
<type>(<scope>): <description>

[任意の本文]

[任意のフッター]
```

## タイプ一覧

| タイプ | 用途 | 例 |
|---|---|---|
| `feat` | 新機能 | `feat(auth): add OAuth2 login` |
| `fix` | バグ修正 | `fix(api): resolve timeout error` |
| `docs` | ドキュメント | `docs(api): add endpoint examples` |
| `style` | フォーマット変更（ロジック変更なし） | `style(components): fix indentation` |
| `refactor` | コード再構成（動作変更なし） | `refactor(utils): simplify validation` |
| `perf` | パフォーマンス改善 | `perf(queries): optimize database calls` |
| `test` | テストの追加・更新 | `test(auth): add login flow tests` |
| `build` | ビルドシステムや依存関係 | `build(webpack): update config` |
| `ci` | CI/CD設定 | `ci(actions): add test workflow` |
| `chore` | メンテナンスタスク | `chore(deps): update dependencies` |
| `revert` | 以前のコミットの取り消し | `revert: feat(auth): add OAuth2` |

## description のルール

- 絵文字を使わない
- 命令形を使う（`"added"` や `"adds"` ではなく `"add"`）
- 先頭を大文字にしない
- 末尾にピリオドを付けない
- 可能なら50文字以内に収める

## スコープ

スコープは任意で、影響範囲を示す。粒度に応じてモジュール・コンポーネント・レイヤーを指定し、全体に関わる変更では省略する。

- モジュール別: `feat(auth):`, `fix(payment):`, `docs(api):`
- コンポーネント別: `feat(button):`, `fix(modal):`, `style(navbar):`
- レイヤー別: `feat(frontend):`, `fix(backend):`, `refactor(database):`
- スコープなし（グローバルな変更）: `chore: update all dependencies`

## 破壊的変更

後方互換性のない変更は、タイプまたはスコープの直後に `!` を付けて示す。具体的な影響や移行内容は `BREAKING CHANGE:` フッターで補足する（フッター単独でも指定できる）。

```text
feat(api)!: change endpoint response format

BREAKING CHANGE: API responses now use camelCase instead of snake_case
```

## 本文

description だけで文脈が足りない場合に、空行を1行挟んで補足する。

- **どうやって**ではなく、**何を**・**なぜ**変更したかを書く
- 1行72文字を目安に折り返す

```text
fix(parser): handle nested quotes in CSV fields

パーサーがクォート文字列内のカンマを含むすべてのカンマで分割していた。
クォートの深さを追跡するステートを追加し、フィールド境界を
正しく識別できるようにした。
```

## フッター

破壊的変更の説明や Issue 参照に使う。本文または description から空行を挟んで記述する。

```text
feat(api): change authentication endpoint

BREAKING CHANGE: /auth/login now requires email instead of username

Refs: #123
```
