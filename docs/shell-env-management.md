# シェル環境（PATH / 環境変数）の管理

PATH の追加とシェル非依存の環境変数は `.config/mise/config.toml` の `[env]` に集約する。`_.path` が PATH、他のキーが環境変数になり、fish / zsh / bash のすべてで `mise activate` から同じ値を受け取る。キーバインド・色・関数などシェル固有の設定だけ各 rc に残す。

- `fish_add_path` は使わない。追跡対象外の universal variable（`fish_user_paths`）に書かれるため `config.fish` と実態がずれ、fish 以外から起動したプロセスにも伝わらない
- 自分で PATH を出力するツール（Homebrew の `brew shellenv`、mise のツールパス、Ghostty 等）は `_.path` に重ねて書かない
- `JAVA_HOME` / `GOROOT` / `GOBIN` は `mise activate` が設定する（shims だけでは設定されない）。シェル側で上書きせず、Go の CLI は `[tools]` の `go:` backend で入れる

## 順序

- `brew shellenv <shell>` は `mise activate` より前に置く。`brew shellenv fish` は `/opt/homebrew/bin` を PATH 先頭へ移すため、後に置くと Homebrew の `python3` が mise の python を隠す（`command -v python3` で確認）
- `_.path` は mise のツールパスより前に入るため、mise 管理ツールと同名のバイナリを持つディレクトリを置かない（`mise env -s zsh` で確認）

## `brew shellenv`

- 引数にシェル名（`zsh` / `bash` / `fish`）を必ず渡す。省略すると `$SHELL` 基準の構文が出力され、実行中シェルと食い違うと壊れる
- zsh は `.zprofile` と `.zshrc` の両方に置く。非対話ログインシェル（Codex の `/bin/zsh -lc` 等）は `/etc/zprofile` の `path_helper` の後に `.zprofile` だけを読み、非ログインの対話シェルは `.zshrc` だけを読むため

## fish で mise が二重に activate される件

Homebrew の mise は `/opt/homebrew/share/fish/vendor_conf.d/mise-activate.fish` を配置し、`config.fish` より先に `mise activate fish` を実行する。`config.fish` 側では activate せず、IDE 向けに shims を足す場合だけ書く。自動 activate を止める場合はファイル名順で先の `conf.d/` に `MISE_FISH_AUTO_ACTIVATE=0` を置く。

```fish
fish --profile-startup /tmp/p.log -lc true; grep -i mise /tmp/p.log
```

## AI エージェントの非対話シェル

AI エージェントの非対話シェルは `.zshrc` を読まないため、プロジェクトごとのツールバージョンと `[env]` を追従させる設定をエージェントの起動経路に合わせて置く（一次情報: [mise: Coding agents](https://mise.jdx.dev/agents.html)）。

### Antigravity 2.0

コマンド実行は `/bin/zsh` の non-login / non-interactive（`rcs=ON`）で動く。ログインシェルが fish のため、アプリ起動時の環境スナップショットではグローバルの `installs/` が `shims` より前に固定される。`.zprofile` も `.zshrc` も読まれないため、毎コマンドで読まれる `.zshenv` を使う。

- `ANTIGRAVITY_AGENT` かつ非対話（`! -o interactive`）に限定して `mise hook-env -s zsh` を実行し、親 fish 由来の `__MISE_DIFF` を解除して cwd のバージョンと `[env]` へ切り替える（`MISE_SHELL=zsh` に揃える）
- `~/.config/mise/config.toml` の読み取り可否（`-r`）をガードに置く。sandbox で config が遮断された状態で `hook-env` が走ると、継承済みのグローバル環境変数を `unset` してしまうため
- 同様に `-r ~/.config/fnox/config.toml` をガードにして `bin/fnox-wrappers.sh` を読み込む（詳細: [fnox-token-management.md](./fnox-token-management.md)）
- Terminal Sandbox に必要な Global Permissions は [README.md](../README.md#antigravity-20) を参照（`~/.gemini/config/config.json` はアプリが自動書き換えするため追跡対象外、`.gemini/` 配下は `mcp_config.json` のみ追跡）

### Claude Code

起動時に `~/.zshrc` のスナップショットを作るが、`cd` や worktree 移動後の `mise.toml` には追従しない。`.claude/settings.json` の `SessionStart` hook（`matcher: "*"`）から `$CLAUDE_ENV_FILE` に `mise hook-env` を 1 行追記し、Bash tool の実行ごとに cwd を反映する。

- `ZSH_VERSION` / `BASH_VERSION` で `-s zsh` / `-s bash` を切り替え、`/opt/homebrew/bin/mise` を絶対パスで呼ぶ
- `resume` / `compact` 等での重複追記を `grep -qF 'mise hook-env'` で防ぐ
- sandbox 内で `tracked-configs` を更新できるよう `sandbox.filesystem.allowWrite` に `~/.local/state/mise` を許可している（[claude-code-security.md](./claude-code-security.md)）

### Codex

ログインシェルが fish の macOS では `/bin/zsh` へフォールバックし、2 経路で動く。

- **通常経路（`shell_snapshot` 有効、既定）**: スレッド開始時に `~/.zshrc` を読むため `mise activate zsh` がそのまま効く
- **フォールバック経路（`/bin/zsh -lc` 等）**: `.zshrc` が読まれないため、`.zprofile` で `! -o interactive` に限定して `brew shellenv zsh` の直後に `mise activate zsh --shims` を実行する（対話ログインシェルは後続の `.zshrc` に任せる）。shims 経路ではシェル本体に `[env]` が載らず、cwd に設定の無いツールは `No version is set for shim` になりうる（[mise: Shims](https://mise.jdx.dev/dev-tools/shims.html)）

## 診断

環境変数を空にした login shell の出力が現在の設定どおりの PATH になる。ここに無いのに herdr のペインにだけ残っているエントリは、古いセッションから引き継がれた値。

```fish
/usr/bin/env -i HOME=$HOME TERM=xterm USER=$USER fish -l -c 'string join \n $PATH'
string join \n $PATH | sort | uniq -d                    # 重複
for p in $PATH; test -d $p; or echo "missing: $p"; end   # 存在しないエントリ
```

- 設定から消したのに残るなら herdr を疑う（[herdr-session-lifecycle.md](./herdr-session-lifecycle.md)）
- universal variable は `config.fish` から消しても残るため `set -U --erase <name>` で消す
- Claude Code は起動時の `.zshrc` スナップショットを使うため、`.zshrc` や fnox ラッパーを変えたら再起動する
- `/usr/libexec/java_home` は sandbox 内では JVM を検出できないため sandbox 外で確認する
