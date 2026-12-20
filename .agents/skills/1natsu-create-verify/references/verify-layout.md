# Verify スキルのレイアウト例

プロジェクト規模に応じて、単一 `SKILL.md` 型と `features/` 分割型を使い分ける。いずれも 7 つのユニバーサル Verify 契約（Launch / Doctor / Drive / Evidence / Cleanup / Targets / Sync commit）を備える。構成ファイルは `.agents/skills/verify/`（または `verify-<app>/`）配下に自己完結させる。

## 単一 `SKILL.md` 型（小規模 CLI・単一 API・ライブラリ向け）

```text
.agents/skills/verify/
├── SKILL.md
└── scripts/          # 必要時のみ（実行権限を付け、SKILL.md に呼び出し方を書く）
```

```markdown
---
name: verify
description: <アプリ名>（<表面>）の実動作を検証するときに使う。
---

# Verify <アプリ名>

## Launch

## Doctor

## Drive

## Evidence

## Cleanup

## Targets

## Sync commit
```

## `features/` 分割型（複数ユーザージャーニーを持つ Web UI・GUI・複合アプリ向け）

```text
.agents/skills/verify/
├── SKILL.md
├── features/
│   ├── README.md
│   ├── <feature-a>.md
│   └── <feature-b>.md
└── scripts/          # 必要時のみ
```

`SKILL.md` の `## Targets` から `features/README.md` を参照し、各機能ファイルは次の 4 見出しで構成する。

```markdown
# <機能名>

## Sub-features

- この機能に含まれる主要操作

## How to get to it (user POV)

- ユーザー視点の到達手順と前提条件

## Driving it with <harness>

- 実在コマンド・安定したハンドルによる駆動手順と観測すべき結果・副作用

## Gotchas

- 前提不足や既知の注意点（通せない経路を緩めて隠さない）
```
