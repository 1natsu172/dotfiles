# bin/ - ユーティリティスクリプト集

開発作業を効率化するためのスクリプト群。fnox 関連スクリプト（秘匿情報の注入）は設計の詳細を
[docs/fnox-token-management.md](../docs/fnox-token-management.md) に集約しており、ここでは役割の一覧に留める。

## ディレクトリ構成

```
bin/
├── README.md
├── clean-old-branches             # 古い Git ブランチの安全な削除
├── difiti                         # fzf で commit 範囲を選び difit で差分表示
├── gwte                           # Git Worktree 一括コマンド実行
├── sample-script.sh               # gwte 動作確認用サンプル
├── credential-helper.sh           # git の credential helper（sandbox 下の store を no-op 化）
├── sync-npmrc                     # ~/.npmrc の同期
├── splash                         # Splash.app 同梱 CLI のラッパー
├── fnox-mcp-bridge                # remote(HTTP) MCP を `fnox proxy run` 経由で stdio 起動するランチャー
├── parallel-video-download        # → video-utils/ への symlink
├── setup-scripts/
│   └── subtree-manager.sh         # Git subtree の設定駆動管理
├── agy-utils/
│   └── worktree-sandbox-hint.py   # Antigravity Worktree Sandbox の親 .git 権限漏れ検知（PostToolUse フック）
├── claude-utils/
│   ├── debug-hook.sh              # Claude Code フックのデバッグ
│   ├── mcp-auth-header.sh         # remote(HTTP) MCP の認証ヘッダ生成（headersHelper）
│   ├── model-spin-detector/       # thinking 空転の検出（Stop フック）
│   │   └── stop-hook.sh
│   └── duration-logic-hooks/      # Claude Code セッション時間計測
│       ├── user-prompt-submit-hook.sh
│       ├── agent-in-progress-hook.sh
│       └── finished-responding-hook.sh
└── video-utils/
    ├── parallel-video-download    # yt-dlp + aria2c で動画を並列ダウンロード
    └── urls.txt.example           # ↑の URL リスト雛形
```

サブディレクトリは、直下がフラットで煩雑になるのを避けるためと、スクリプト付属の README や
サンプルファイルを同居させるために切っている。

PATH が通っているのは `bin/` 直下だけで、サブディレクトリは追加しない。コマンドとして直接
叩きたいものは `bin/` 直下に相対 symlink を張る。PATH のエントリを増やさずにコマンド名だけを
増やせる。サブディレクトリ内のスクリプトを設定ファイルから呼ぶ場合は絶対パスを使う
（`.mcp.json` の `headersHelper` 等）。

## bash のバージョン方針

macOS 同梱の `/bin/bash` は 3.2 固定なので、Brewfile で bash 5 を入れている。shebang は
`#!/usr/bin/env bash` に揃えてあり、PATH 先頭が `/opt/homebrew/bin` なので通常はこちらが
使われる。ただし **`env bash` の解決先は呼び出し元の PATH 次第**で、どちらが動くかは
起動経路で変わる。そのため要求バージョンを一律にせず、呼ばれ方で 2 段に分けている。

**bash 4.4+ を要求する（PATH が保証される経路）**

`gwte` / `clean-old-branches` / `setup-scripts/subtree-manager.sh` /
`video-utils/parallel-video-download`。人がシェルから叩くので mise を活性化した PATH を
前提にできる。冒頭に `BASH_VERSINFO` を見るガードを置き、3.2 で起動されたら実行前に終了
させる（途中で壊れると原因が分かりにくいため）。4.4 を下限にしたのは、`set -u` 下での空配列
の展開（`"${arr[@]}"`）が 4.3 以前では unbound variable で落ちるため。

**bash 3.2 互換を維持する（PATH が不定、または bash 5 より前に走る経路）**

- `claude-utils/` 配下・`fnox-mcp-bridge`: AI エージェント（Claude Code / Antigravity / Codex）の hooks・`headersHelper`・MCP ランチャー。設定ファイルから絶対パスで起動されるため、PATH は呼び出し元プロセス次第になる。GUI から起動された場合は `/usr/bin:/bin` だけになり `/bin/bash` に落ちる
- `credential-helper.sh`: git が呼ぶ。`#!/bin/sh` で POSIX の範囲に留める
- `splash`: Splash.app 同梱の Python / `launcher.py` を `exec` する薄いラッパー。`#!/bin/sh` で POSIX の範囲に留める
- `sync-npmrc` と repo ルートの `install.sh`: README のセットアップ手順で
  `brew bundle` より前に走る。新規マシンではまだ bash 5 が存在しない
- `sample-script.sh` と `difiti`: bash 4 以降の機能を使わないので、要求を上げる理由がない

**shellcheck は zsh を扱えない**（`SC1071` で拒否）。zsh で書くと静的検査が効かなくなるので、
**zsh 固有の機能が要らないなら bash で書く**。禁止はしておらず必要なら置ける（lint は shebang
を見て理由付きで対象外にする）。shfmt は zsh を扱えるので、zsh のスクリプトに整形だけ掛けたく
なったら `mise-tasks/lint/shell` の振り分けを shellcheck 用と shfmt 用に分ける。

整形は shfmt のデフォルト（タブ）に揃える。shfmt はコマンドラインに整形フラグを 1 つでも
渡すと EditorConfig の設定を全て無視する仕様なので、フラグは意図的に渡さない。

この方針は `mise run lint:shell`（実体は `mise-tasks/lint/shell`）が検査し、`lefthook.yml` から
pre-commit で走る。整形のずれは不一致のファイルと修正コマンドを出して落ちる。3.2 互換の検査は
静的解析なので実行時にしか現れない差は取りこぼす。3.2 で動くことの保証ではない。

## Git 管理ツール

### clean-old-branches - 古いブランチの削除

指定日数より古いローカルブランチを安全に削除する。

```bash
clean-old-branches [days] [--force]
```

```bash
clean-old-branches        # 30 日より古いブランチを対話的に削除
clean-old-branches 60     # 60 日より古いブランチを対話的に削除
clean-old-branches 30 --force  # 確認なしで強制削除
```

- `main`/`master`/`develop`/`dev`/`staging`/`production` は保護される
- マージされていないブランチ・worktree でチェックアウト中のブランチは削除されない（安全機能）

### difiti - commit 範囲のインタラクティブ差分

`git log` から fzf で from / to の 2 commit を選び、外部ビューア `difit` で `<to>..<from>~1` の差分を開く。

```bash
difiti
```

- `difit` コマンドが PATH 上に必要

### gwte - Git WorkTree Executor

複数の Git worktree に対して同じコマンドを一括実行する。

```bash
gwte [OPTIONS]
```

| オプション | 用途 |
| --- | --- |
| `-c, --command COMMAND` | 実行するコマンドを指定 |
| `-a, --all` | 全てのワークツリーを対象にする |
| `-i, --interactive` | 対話的にワークツリーを選択する |
| `-d, --dry-run` | 実行せず、何が実行されるかを表示する |
| `-h, --help` | ヘルプを表示 |

```bash
gwte -c "git status" -a -d            # 全 worktree のステータス（ドライラン）
gwte -c "git pull" -i                 # 対話的に選択して実行
gwte -c "npm test" -i                 # 選択した worktree でテスト
gwte -c "./scripts/build.sh" -a       # 全 worktree でシェルスクリプトを実行
```

- `--all` または `--interactive` のいずれかが必須
- `--dry-run` で事前確認を推奨

### subtree-manager.sh - Git Subtree 管理

Git subtree を設定ファイル駆動で管理する。

```bash
./setup-scripts/subtree-manager.sh <command> [arguments]
```

```bash
./setup-scripts/subtree-manager.sh list                          # 設定済み subtree の一覧
./setup-scripts/subtree-manager.sh add claude-agents-wshobson     # 特定の subtree を追加
./setup-scripts/subtree-manager.sh add-all                        # 全 subtree を追加（既存は無視）
./setup-scripts/subtree-manager.sh update claude-agents-wshobson  # 特定の subtree を更新
./setup-scripts/subtree-manager.sh update-all                     # 全 subtree を更新
```

- スクリプト内の `SUBTREE_CONFIGS` 配列での事前設定が必要（設定済みのみ操作可能）
- repo ルートの `.subtree-testing/` は、このスクリプトの動作確認用に置いてある取り込み先のサンプル

### credential-helper.sh - git の credential helper

Claude Code 配下でのみ osxkeychain の `store`/`erase` を no-op にし、`get`（認証）は常に委譲する。sandbox が
keychain 書き込みを拒否して `fatal: failed to store:` を毎回吐くのを黙らせるためのもので、通常ターミナルでは
全操作を委譲するので資格情報キャッシュは壊れない。`~/.gitconfig` の `[credential]` から `!` 形式で呼ばれる。

- **実行権が必須**。`!` 形式は `sh -c` で exec するため、非実行権だと `get` が資格情報を返せず git が対話
  プロンプトにフォールバックして**ハングする**
- 判断の背景は [docs/claude-code-security.md](../docs/claude-code-security.md) の「git」節（`D7`）

## sync-npmrc

`install.sh` は [テンプレート](../templates/npmrc) から `~/.npmrc` を生成する。テンプレートの編集後や `git pull` で変更を取り込んだ後は `bin/sync-npmrc` で反映する。pre-commit はテンプレートをステージしたときに同期手順を表示する。

通常の同期は既存の Flatt トークンを再利用し、未設定なら認証行を省く。初回認証と更新には [`--refresh-token` を使う](../docs/fnox-token-management.md#npm-レジストリの認証)。

- **個別設定**は `~/.npmrc` に直接追記できる。先頭の `; dotfiles keys:` 一覧にないキーは、別レジストリへの `npm login` で追加された認証情報も含め、同期後も残る。
- **管理対象の設定**はテンプレートに 1 行 1 件の `key=value` で書く。認証行は `//npm.flatt.tech/:_authToken=${FLATT_NPM_TOKEN}` とし、実トークンは書かない。後から追加したキーも同期時にテンプレートの値が優先される。
- **自動生成された `; dotfiles keys:` 行は編集・削除しない。** 前回の一覧と照合して、テンプレートから削除したキーを `~/.npmrc` からも取り除く。`npm config set` や `npm login` でコメントが消えた場合、次の同期で一覧は再生成されるが、すでにテンプレートから消えたキーは判別できない。廃止した設定が残っていないか確認する。

旧設定の `~/dotfiles/.npmrc` を指す symlink は、リンク切れでも同期時に通常ファイルに置き換わる。古い関数が残るシェルやエージェントは起動し直す。

強制終了で `~/.npmrc.sync.lock` が残った場合は、同期プロセスの終了を確認してから中の一時ファイルとディレクトリを削除し、再実行する。

## fnox（秘匿情報の注入）

### fnox-mcp-bridge

Streamable HTTP な remote MCP を `fnox proxy run --sandbox` 経由で stdio 起動するランチャー（Antigravity / Codex 向け）。本体は `node-scripts/src/mcp-stdio-http-bridge.ts`。

設計判断・追加手順・障害時の回避は [docs/fnox-token-management.md](../docs/fnox-token-management.md) を参照。

## Antigravity 関連ツール

### agy-utils/worktree-sandbox-hint.py - Worktree Sandbox の `.git` 権限漏れ検知

`.gemini/config/hooks.json` の `PostToolUse`（`matcher: "run_command"`）から呼ばれる。Worktree Mode + Terminal Sandbox で親リポジトリの `.git` が未許可のまま `git` が失敗したとき、ホスト側で親 `.git` の実体パスを解決し、コピペ用の `read_file(...)` 案内をツール出力末尾へ追記する。

## Claude Code 関連ツール

これらのフックスクリプトは `dotfiles/.claude/settings.json` の `hooks` に**正規のイベント名**で配線する
（フックは CLAUDE.md ではなく settings.json に書く。`command` type の command hook として登録）。

### duration-logic-hooks/ - セッション時間計測

Claude Code セッションの開始〜終了の時間を計測・記録し、statusline 表示用データ（`${TMPDIR}/claude-code-duration-{sessionId}.json`）を生成する。3 スクリプトをセットで配線する:

| スクリプト | 配線するイベント（settings.json `hooks`） |
|-----------|------------------------------------------|
| `user-prompt-submit-hook.sh` | `UserPromptSubmit` |
| `agent-in-progress-hook.sh` | `PreToolUse` / `PostToolUse` / `SubagentStop` |
| `finished-responding-hook.sh` | `Stop` |

- 基本的にフック経由でのみ動き、手動実行はほぼしない
- 中断されたセッション（interrupt）も正しく処理される。時間は UTC・ミリ秒で計測

### debug-hook.sh - フックのデバッグ

フック実行時の入力データを JSON（`debug-claude-hook-{sessionId}.json`）に出力してデバッグする。
確認したいイベント（例 `UserPromptSubmit`）の下に `settings.json` の `hooks` で command hook として
一時登録して使う。実行ディレクトリにセッションごとの履歴が配列で蓄積される。

### model-spin-detector/ - thinking 空転の検出

`Stop` フックに配線する薄いアダプタ（`stop-hook.sh`）。検出ロジックの本体は
`node-scripts/src/claude-code-spin-detector.ts` にあり、transcript から reasoning 非収束のターンを見つけて
`~/.claude/spin-incidents.jsonl` に追記し、stderr で警告する。検出シグネチャと赤旗が出たときの対処フローは
本体スクリプト冒頭のコメントにある。

### mcp-auth-header.sh - remote MCP 認証ヘッダ生成

remote(HTTP) MCP の認証ヘッダを接続時に動的生成する汎用 helper（Claude Code の `headersHelper`）。
fnox の `mcp` profile から secret を 1 本だけ live fetch し `{"<header>":"<scheme><token>"}` を stdout に出す。
どのサーバがどの secret を使うかは `.mcp.json` 側に引数で併記する。背景・profile 分離の理由は
[docs/fnox-token-management.md](../docs/fnox-token-management.md)「remote(HTTP) MCP へのトークン注入」を参照。

### splash - Splash.app 同梱 CLI のラッパー

DMG や `splash-app` Cask で導入した `/Applications/Splash.app` に同梱される `splash` CLI を呼び出すラッパー。Homebrew Formula（`incoai/tap/splash`）を別途入れるとランタイム一式が重複する（App 側だけで約 386MB）ため、`libexec` を持つ Formula のラッパーと同じ形で App 内を参照する。

```bash
splash --version
splash --help
```

- `PYTHONDONTWRITEBYTECODE=1` を付けて起動し、署名済み `.app` バンドル内に `__pycache__` を作らない
- `/Applications/Splash.app` が未導入の環境ではエラーを出して終了する

## 動画ツール

### video-utils/parallel-video-download - 並列動画ダウンロード

`urls.txt`（雛形: `urls.txt.example`）の URL を yt-dlp + aria2c で並列ダウンロードする。
進捗トラッキングと失敗 URL のリカバリ付き。依存: `yt-dlp`, `aria2c`。

## テスト・サンプル

### sample-script.sh - gwte の動作確認用

現在のパス・日時・Git ブランチ・ディレクトリ内容を表示するだけのサンプル。
gwte が正しく動くかのテストや、worktree での動作確認に使う。

```bash
./sample-script.sh
```

## 関連ドキュメント

- Claude Code フック: <https://code.claude.com/docs/en/hooks>
- Git subtree: <https://git-scm.com/docs/git-subtree>
- Git worktree: <https://git-scm.com/docs/git-worktree>
