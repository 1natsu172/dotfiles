---
trigger: always_on
description: Report missing parent .git read_file permission to the user when a worktree sandbox git error or [worktree-sandbox] hint appears.
---

# Worktree Sandbox の `.git` 読み取り権限漏れ通知

`run_command` の出力やサブエージェント（`research` 等）からの報告に `[worktree-sandbox]` の案内、または `fatal: gitfile does not point to a valid repository` が現れた場合、黙って `BypassSandbox` で回避して終わらせないこと。

- **最初に見つけた時点で**、Project Permissions（Allow）の設定漏れである旨と提示された `read_file(/path/to/repo/.git)` パスをユーザーへ 1 行で知らせる。
- 同じセッション内で一度知らせたあとは、重複して繰り返さない。
