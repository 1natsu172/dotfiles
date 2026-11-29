# fnox による秘匿情報管理

[fnox](https://fnox.jdx.dev/) を使い、秘匿情報を平文でディスクに置かない。1Password の vault を保管場所とし、実行時に取得して対象プロセスの環境変数または通信ヘッダにだけ渡す。

## 解決の流れ

`~/.config/fnox/config.toml`（平文の値は書かない）に名前と provider を定義する。

1. `keychain` provider が macOS Keychain（service `fnox`）から 1Password の service account トークンを取得する
2. `1password` provider がそのトークンで `op://VAULT/ITEM/FIELD` を取得する
3. `[secrets]` のキー名がそのまま環境変数名になり、参照側（`.npmrc` の `_authToken=${FLATT_NPM_TOKEN}` など）で展開される

- provider 名の規約: `op_<vault の範囲>_<環境>`（例: `op_personal_develop`）

### `env = false` と profile の分離

`[secrets]` のエントリは既定で `fnox exec` の子プロセスへ注入される。`env = false` を付けると注入を止め、`fnox get` と provider 認証からのみ参照できる。

- `OP_SA_...` は default の `[secrets]` に `env = false` で 1 度だけ置く（`1password` provider の `token` は `[secrets]` 参照しか受け付けないため。注入すると `postinstall` 等から vault 全体を引ける）
- `env = false` は注入を止めるだけで取得は止めない。`fnox exec` のたびに不要な `op` 通信が走らないよう、MCP など用途別のトークンは専用 profile（`[profiles.mcp.secrets]`）に隔離する

### age provider

1Password を使わず暗号文を config にコミットしたい場合の基盤（現在利用している secret は無い）。復号鍵は Keychain（`AGE_IDENTITY`）に置き平文ファイルを持たない。登録は `awk '/^AGE-SECRET-KEY/' <keyfile> | fnox set AGE_IDENTITY --provider keychain --global`、暗号化は `fnox set <NAME> "<値>" --provider age`。

## パッケージマネージャへの注入（`fnox exec`）

親シェルの環境変数にトークンを出さず、PM 実行時だけ `fnox exec -- <tool> "$@"` を通す。`bin/install-fnox-shell-wrappers` が `TOOLS`（`npm` `npx` `yarn` `bun` `bunx` `pnpm` `pnpx`）から各シェル用の関数を生成する。

| シェル / 環境 | 生成物 | 読み込み箇所 |
|---|---|---|
| zsh / bash | `bin/fnox-wrappers.sh` | `~/.zshrc` / `~/.bashrc`（手で 1 度だけ `source` を追記） |
| Antigravity 2.0（非対話 zsh） | `bin/fnox-wrappers.sh` | `~/.zshenv` の `ANTIGRAVITY_AGENT` ブロック（`-r ~/.config/fnox/config.toml` ガード付き） |
| fish | `~/.config/fish/conf.d/fnox-wrappers.fish` | `conf.d` として自動読み込み |

- **Claude Code と zsh**: ログインシェルが fish でも Bash tool は起動時に `~/.zshrc` の関数をスナップショットするため、zsh の `source` 行は消さない
- **PATH shim にしない理由**: シェル関数なら PATH に載らず、`mise` のサブプロセスに継承されない（shim では `mise` の bootstrap が再入して無限再帰した）
- **適用範囲とバイパス**: 関数を持つシェルからの直接実行だけを通る（`make` や Node の `child_process` は通らないが、`npm` の `postinstall` は親の環境変数を継承する）。1 回あたり約 1.5 秒かかるため、トークン不要時は `command <tool>` で関数を飛ばす
- **残余リスク**: `npm` が `${VAR}` を展開する都合上、`FLATT_NPM_TOKEN` は `postinstall` を含む子プロセスの環境変数に載る。ローテーション可能な 1 件に絞り、`postinstall` 自体は [supply-chain-defenses.md](./supply-chain-defenses.md) の層 2 で抑える
- **`fnox proxy run` ではなく `fnox exec` を使う理由**: PM は `install` 以外に `run dev` / `test` / `deploy` も担う汎用ランナーであり、`fnox proxy run` では次の問題が出るため採用しない
  - `AWS_*` や `GOOGLE_APPLICATION_CREDENTIALS` などのクラウド認証変数が子環境から自動削除される
  - `sandbox = false` では `[audit] enabled = true` でも毎コマンドの stderr に警告が出る（`sandbox = true` は開発用途やエージェントの Seatbelt と衝突する）
  - 非 loopback のプライベートネットワークやプロジェクト直下の `fnox.toml` と干渉する

### バージョンの解決

ラッパーはバージョンを解決せず、`mise activate` が切り替えた PATH 上のツールへ委譲する。

- `idiomatic_version_file_enable_tools = ["node", "pnpm", "yarn", "npm"]` で `package.json` の `packageManager` や `.nvmrc` を読む（corepack は使わない）
- バージョン固定済みで未インストールのツールは `fnox exec` 経由だと自動導入されないため、`mise install` を手で実行する（`npm` だけは node 同梱版が使われる）
- `npm` 本体は mise 既定の `aqua:npm/cli` で npmjs から直接取得される（Takumi Guard は通らないが、公式 CLI のバージョン固定取得のため許容）

## remote(HTTP) MCP へのトークン注入

remote(HTTP) MCP は起動コマンドが無く `fnox exec` で包めないため、クライアントの対応機能に応じて 2 方式を使い分ける。

| クライアント | 方式 | 特徴 |
|---|---|---|
| Claude Code（動的ヘッダ対応） | `headersHelper`（`bin/claude-utils/mcp-auth-header.sh`） | 接続時に JSON ヘッダを返す。常駐プロセス無し |
| Antigravity / Codex 等（動的ヘッダ非対応） | `fnox proxy` + stdio ブリッジ（`bin/fnox-mcp-bridge`） | `stdio` 起動口から `fnox proxy run --sandbox` を挟む回避策 |

将来 Antigravity / Codex に動的ヘッダ機能が追加されたら置き換えられるよう、ブリッジは薄い 1:1 構成に留めている。

### Claude Code（`headersHelper`）

- 呼び出し: `bin/claude-utils/mcp-auth-header.sh <SECRET_NAME> [header] [scheme]`（`.mcp.json` に引数で併記）
- `fnox get <secret> --profile mcp` で 1 件だけ取得し、失敗時は非 0 終了して空の `Bearer ` 送信による 401 を防ぐ（`--no-defaults` は付けず default の `OP_SA` を継承）
- 接続のたびに実行されるためキャッシュされない。Dock 起動時の最小 PATH でも動くようスクリプト内で mise shims と Homebrew を PATH に補う

### Antigravity / Codex 等（`fnox proxy` + stdio ブリッジ）

動的ヘッダ機能を持たないクライアントでは remote(HTTP) MCP の設定にトークンを平文で書くしかなくなるため、全クライアント共通の `stdio` 起動口（`command` + `args`）から `fnox proxy run` を挟んで回避する。

```text
[Antigravity / Codex]
   │  stdio（JSON-RPC）
   ▼
[bin/fnox-mcp-bridge] → exec fnox -c ~/.config/fnox/proxy/<name>.toml -P mcp proxy run
   │  └─ [node-scripts/src/mcp-stdio-http-bridge.ts]（外部依存ゼロ・Bun 実行・Seatbelt 内）
   │
   │  HTTPS（許可ドメイン宛の送信時のみ fnox proxy がダミー→実トークンへ差し替え）
   ▼
[Remote Streamable HTTP MCP]
```

- **実トークンを子プロセスに渡さない**: ブリッジが環境変数で受け取るのは `fnox_proxy_...` 形式のダミー値のみで、`[[proxy.rules]]` に一致するドメイン・パス・メソッドの送信時だけ `fnox proxy` が実値へ差し替える
- **設定のサービス単位分離（`~/.config/fnox/proxy/*.toml`）**: `fnox` の `[proxy]` はトップレベル専用で profile 内に書けない。`fnox -c <file>` でグローバル `config.toml` を継承しつつ `[proxy]` だけ差し替えることで、必要な 1 トークンだけを取得し Egress も 1 ドメインに固定する（`egress = "strict"`, `sandbox = true`, `[audit] enabled = true` で stderr 無出力）
- **最小 PATH と終了処理**: `bin/fnox-mcp-bridge` で最小 PATH を補い、`mise which bun` で実体バイナリを解決してから `exec fnox ...` を起動する（Seatbelt 内で mise shim を動かさない・`SIGTERM` を `fnox` へ直通させて孤児プロセスを残さない）
- **トグル運用と `[daemon]` 不使用**: 接続中は 1 サーバあたり約 50 MB（`fnox` 約 30 MB + `bun` 約 19 MB）を消費するため、`gh` CLI で足りる GitHub MCP 等は既定で無効（`disabled: true` / `enabled = false`）にし、必要時だけ有効化する。`[daemon]` は同一ユーザーの別プロセスからも Unix ソケット経由で値を読めるため使わない

## sandbox との関係

macOS Seatbelt の中では `op` の TLS 検証と Keychain 読み取りが失敗するため、トークン取得は sandbox 外で行う。

- **Claude Code**: `excludedCommands` で `fnox *` を sandbox 外に出し、`fnox get` / `fnox export` は deny する。トークンが必要な PM 操作は `fnox exec -- <pm> ...` で打つ（詳細: [claude-code-security.md](./claude-code-security.md)）
- **Antigravity 2.0**: レジストリ通信を伴う PM 操作は Unsandbox へエスカレーションされる。`.zshenv` が `~/.config/fnox/config.toml` の読み取り可否（`-r`）をガードにすることで、Sandbox 内のローカルコマンド（`bun test` 等）はラッパーを通さず、Unsandbox 時だけ自動で `fnox exec` が効く。Global Permissions の `deny` に `command(fnox get)` / `command(fnox export)` を設定する（[README.md](../README.md#antigravity-20)）

## 新しい秘匿情報・MCP を足す

### 一般の秘匿情報（`fnox exec` 経由）

1. 1Password に値を登録し、`op://<vault>/<item>/<field>` を控える
2. `~/.config/fnox/config.toml` の `[secrets]` に `<NAME> = { provider = "op_personal_develop", value = "op://..." }` を追加し、参照側で `${<NAME>}` を使う
3. 新規 service account が要る場合は `echo "<token>" | fnox set <NAME> --provider keychain --global` で Keychain へ登録する（default `[secrets]` に自動追記されるエントリに `env = false` を付けるか削除する）

### remote(HTTP) MCP とトークン

1. **トークン登録**（既存トークンを流用する場合は省略）: 1Password に値を置き、`~/.config/fnox/config.toml` の `[profiles.mcp.secrets]` に `env = false` で追記する
   ```toml
   EXAMPLE_MCP_TOKEN = { provider = "op_personal_develop", value = "op://personal-develop/<item>/<field>", env = false }
   ```
2. **プロキシ設定**（既存サービスの `paths` に収まる場合は流用）: `dotfiles/.config/fnox/proxy/mcp-<service>.toml` を作成する
   ```toml
   [audit]
   enabled = true

   [proxy]
   egress = "strict"
   sandbox = true

   [[proxy.rules]]
   secret = "EXAMPLE_MCP_TOKEN"
   domain = "api.example.com"
   header = "authorization" # X-API-Key 等なら小文字ヘッダ名
   methods = ["GET", "POST", "DELETE"]
   paths = ["/mcp/**"]
   ```
3. **クライアント登録**: `bin/fnox-mcp-bridge <proxy_name> <url> <secret_env> [header] [scheme]` を使う（`header` 既定は `Authorization`、`scheme` 既定は `'Bearer '`。生トークンなら第 4・第 5 引数に `"X-API-Key", ""` のように渡す）
   - **Antigravity**（`~/.gemini/config/mcp_config.json`）:
     ```json
     "example": {
       "command": "/Users/1natsu/dotfiles/bin/fnox-mcp-bridge",
       "args": ["mcp-example", "https://api.example.com/mcp", "EXAMPLE_MCP_TOKEN"],
       "disabled": true
     }
     ```
   - **Codex**（`~/.codex/config.toml`）:
     ```toml
     [mcp_servers.example]
     command = "/Users/1natsu/dotfiles/bin/fnox-mcp-bridge"
     args = ["mcp-example", "https://api.example.com/mcp", "EXAMPLE_MCP_TOKEN"]
     enabled = false
     ```
   - **Claude Code**（`dotfiles/.mcp.json`）: `headersHelper` に `$HOME/dotfiles/bin/claude-utils/mcp-auth-header.sh EXAMPLE_MCP_TOKEN` を設定する
4. **確認**: `fnox -c ~/.config/fnox/proxy/mcp-<service>.toml -P mcp proxy rules` でルールを確認し、対象クライアントで一時有効化してツール一覧を取得できるか確かめる

## 障害時の回避

| 障害箇所 | 回避策 |
|---|---|
| `fnox` / `op` | `command npm` でラッパーを飛ばす（認証が必要な操作は失敗する） |
| ラッパー関数 | rc の `source` 行をコメントアウトし、fish は `conf.d/fnox-wrappers.fish` を退避する（復旧は `bin/install-fnox-shell-wrappers`） |
| 注入方式全体 | 最終手段として `fnox activate` で親シェルの環境変数に展開する |

`fnox activate` は配下の全プロセスからトークンが読めるようになるため平常時は使わないが、平文をディスクに置かない原則は維持できる。
