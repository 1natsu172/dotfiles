---
trigger: always_on
description: Keep gh CLI and unsandboxed commands in prefix-matchable, auto-approvable shapes without command substitution or variable expansion.
---

# Auto-Approvable Command Shapes (`gh` CLI & Unsandboxed Commands)

`gh` CLI をはじめサンドボックス外で実行するコマンドでは、プレフィックス一致の自動許可（Always Allow / Auto モード）を無効化して毎回確認プロンプトを出さないよう、次を徹底する。

1. **コマンド置換・変数展開を避ける**: `$(cat <<'EOF' ...)` などのコマンド置換（`$(...)`・バッククォート）、シェル変数展開（`$VAR`・`${VAR}`）、ブレース展開、不要なクォート、複数コマンドの連結（`&&`・`;`・パイプ）を含めない。
2. **本文はファイル経由でリテラルパス渡しする**: 複数行の本文・コメント・PR 説明文は、先に `write_file` で会話の `scratch/` 配下へ書き出し、プレーンな絶対パスで渡す。
   - インライン返信 / API POST: `gh api <endpoint> -F body=@<absolute-path>`（`@file` を展開する `-F` を使う）
   - PR コメント: `gh pr comment <number> --body-file <absolute-path>`
   - PR 作成: `gh pr create --base <base> --body-file <absolute-path> ...`
