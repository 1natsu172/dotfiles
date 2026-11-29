# シェル環境（PATH / 環境変数）の管理

PATH の追加とシェルに依存しない環境変数は `.config/mise/config.toml` の `[env]` に書く。`_.path` が PATH、他のキーが環境変数になり、fish / zsh / bash のどれも `mise activate` で同じ値を受け取る。キーバインド・色・関数などシェル固有の設定は各シェルの rc に残す。

- `fish_add_path` は使わない。universal variable `fish_user_paths`（`fish_variables` に保存され、追跡対象外）に書くので config.fish と実際の値がずれ、fish から起動していないプロセスには伝わらない。存在しないディレクトリは黙って無視する
- 自分で PATH を出力する仕組みを持つツールはそれに任せ、`_.path` に並べない。Homebrew は `brew shellenv`、mise は自身の tool パス、Ghostty は自分で PATH に入れる
- `JAVA_HOME` `GOROOT` `GOBIN` は mise が設定するので、シェル側で上書きしない。shims だけでは設定されず `mise activate` が要る。`GOBIN` は mise の go の配下を指すので、Go の CLI は `[tools]` の `go:` backend で入れる

## 順序

- `brew shellenv <shell>` は `mise activate` より前に置く。`brew shellenv fish` は `/opt/homebrew/bin` を PATH の先頭へ移すので、後に置くと Homebrew の python3 が mise の python を隠す。`command -v python3` で確かめる
- `_.path` のエントリは mise の tool パスより前に入る。mise で管理しているツールと同名のバイナリを持つディレクトリを `_.path` に置かない。`mise env -s zsh` で確かめる

## brew shellenv

- シェル名（`zsh` / `bash` / `fish`）を必ず渡す。引数が無いと `$SHELL` で構文を決めるので、実行中のシェルと違えば別の構文が流れ込む
- zsh では `.zprofile` と `.zshrc` の両方に置く。non-interactive の login shell（Codex の `/bin/zsh -lc` 等）は `/etc/zprofile` の `path_helper` で `PATH` が再整列されたあと `.zprofile` だけを読み、非ログインの対話シェルは `.zshrc` だけを読むため

## fish の mise は二重に activate されうる

Homebrew の mise は `/opt/homebrew/share/fish/vendor_conf.d/mise-activate.fish` を置き、config.fish より先に `mise activate fish` を実行する。config.fish 側で activate する必要は無く、IDE 向けに shims を足すときだけ書く。止めるなら `MISE_FISH_AUTO_ACTIVATE=0` を、ファイル名順で先に読まれる `conf.d/` のファイルに置く。

```fish
fish --profile-startup /tmp/p.log -lc true; grep -i mise /tmp/p.log
```

## AI エージェントの非対話シェル

AI エージェントがコマンドを実行する非対話シェルは `.zshrc` を読まないため、対話シェル向けの `mise activate` だけでは project ごとのツール版や `[env]` が追従しない。エージェントごとの起動経路に合わせて解決する（一次情報: [mise: Coding agents](https://mise.jdx.dev/agents.html)）。

### Antigravity 2.0

Antigravity 2.0（デスクトップアプリ）のコマンド実行は `/bin/zsh` の non-login・non-interactive（`rcs=ON`）で動く。ログインシェルが fish のためアプリ起動時の環境スナップショットは fish 由来になり、グローバル版の `installs/` が `shims` より前方に固定される。`.zprofile` は login shell でしか読まれず、`.zshrc` は対話シェルでしか読まれないため、毎コマンドで読まれる `.zshenv` を使う。

- `ANTIGRAVITY_AGENT` と非対話シェル（`! -o interactive`）に限定して `mise hook-env -s zsh` を実行する。通常の `zsh` スクリプトや対話シェル、ログイン時の `/etc/zprofile`（`path_helper`）には干渉しない
- 親 fish 由来の `__MISE_DIFF` を剥がして cwd のツール版と `[env]`（`JAVA_HOME`・`GOROOT`・`GOBIN`・`_.path`）に差し替え、`MISE_SHELL=zsh` に揃える
- `~/.config/mise/config.toml` の読み取り可否（`-r`）をガードに置く。sandbox で config が遮断されたまま `hook-env` が走ると、継承済みのグローバル環境変数を `unset` してしまうため
- 同じく `~/.config/fnox/config.toml` の読み取り可否（`-r`）をガードにして `bin/fnox-wrappers.sh` を `source` する。Terminal Sandbox 内では `fnox` / `op` が Keychain と外部通信を使えないためローカル PM コマンド（`bun test` 等）を素のまま通し、Unsandbox 実行時（`bun add` / `npm install` 等）だけ自動で `fnox exec` 経由にして registry の 401 を防ぐ（背景: [fnox-token-management.md](./fnox-token-management.md)）
- Antigravity 2.0 の Terminal Sandbox は workspace とシステム領域以外を遮断する。必要な Global Permissions の一覧は [README.md の「Antigravity 2.0」](../README.md#antigravity-20) を参照（設定先の `~/.gemini/config/config.json` はアプリが自動書き換えするため追跡対象外。`.gemini/` 配下は `mcp_config.json` のみ allowlist で追跡している）
- `agy-cli`（Antigravity CLI）は現在未導入。導入する場合、CLI 固有設定は `~/.gemini/antigravity-cli/settings.json` に分かれるが、`~/.gemini/config/config.json` は Shared スコープとして読み込まれる

### Claude Code

Claude Code は起動時に `~/.zshrc` の shell snapshot を作るが、そのままでは `cd` や worktree 移動後に project の `mise.toml` と `[env]` へ追従しない。`.claude/settings.json` の `SessionStart` hook（`matcher: "*"`）から `$CLAUDE_ENV_FILE` に `mise hook-env` を 1 行追記し、Bash tool の実行ごとに cwd のツール版と `[env]` を更新する。

- 追記するコマンドは `ZSH_VERSION` / `BASH_VERSION` で `-s zsh` / `-s bash` を自動判別し、`/opt/homebrew/bin/mise` を絶対パスで呼ぶ
- 同一セッション内の再発火（`resume` / `compact` 等）で重複追記しないよう `grep -qF 'mise hook-env'` で冪等化している
- sandbox 内で `hook-env` が `tracked-configs` を更新できるよう、`.claude/settings.json` の `sandbox.filesystem.allowWrite` に `~/.local/state/mise` を許可している（[claude-code-security.md](./claude-code-security.md)）

### Codex

macOS でログインシェルが fish の環境では、Codex は fish をコマンド実行シェルとして扱わず `/bin/zsh` へフォールバックする。通常経路とフォールバック経路の 2 段で動く。

- 通常経路（`shell_snapshot` 有効、既定）: スレッド開始時に `~/.zshrc` を読み込んでスナップショットを作るため、`mise activate zsh` により `_.path`・`installs/` 実体パス・`[env]` がそのまま効く
- フォールバック経路（`--disable shell_snapshot` やスナップショット非経由の `/bin/zsh -lc`）: `/etc/zprofile` の `path_helper` で `PATH` が再整列され `.zshrc` が読まれないため、`.zprofile` で `brew shellenv zsh` の直後に `mise activate zsh --shims` を実行する
- `.zprofile` の `mise activate zsh --shims` は `! -o interactive` に限定している。対話ログインシェルでは後続の `.zshrc` が `mise activate zsh` で実体パスを展開するため
- フォールバック経路（shims）ではシェル本体（`echo "$FOO"` 等）に project の `[env]` が載らず、cwd に設定の無いツールは `No version is set for shim` になりうる（[mise: Shims](https://mise.jdx.dev/dev-tools/shims.html)）

## 診断

環境変数を落とした login shell の PATH が、いまの設定が出力する PATH になる。ここに無いのにペインにだけあるものは、herdr などが引き継いだ古い値。

```fish
/usr/bin/env -i HOME=$HOME TERM=xterm USER=$USER fish -l -c 'string join \n $PATH'
string join \n $PATH | sort | uniq -d                    # 重複
for p in $PATH; test -d $p; or echo "missing: $p"; end   # 存在しないエントリ
```

- 設定から消したのに残るなら herdr を疑う（[herdr-session-lifecycle.md](./herdr-session-lifecycle.md)）
- universal variable は config.fish から消しても残る。`set -U --erase <name>` で消す
- Claude Code は起動時に `~/.zshrc` の shell snapshot を作るため、`.zshrc` や fnox ラッパーを変えたら再起動する（`mise.toml` と `[env]` の変化は `SessionStart` hook の `mise hook-env` でコマンドごとに追従する）
- `/usr/libexec/java_home` は sandbox 内では JVM を検出できず `Unable to locate a Java Runtime` を返す。sandbox 外で確かめる
