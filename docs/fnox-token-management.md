# fnox による秘匿情報管理

秘匿情報は 1Password を正本とし、[fnox](https://fnox.jdx.dev/) で取得する。

## 解決の流れ

`~/.config/fnox/config.toml`（平文の値は書かない）に名前と provider を定義する。

1. `keychain` provider が macOS Keychain（service `fnox`）から 1Password の service account トークンを取得する
2. `1password` provider がそのトークンで `op://VAULT/ITEM/FIELD` を取得する
3. `fnox get` で指定したキーの値を取得する。`fnox exec` では `[secrets]` のキー名が環境変数名になる。

- provider 名の規約: `op_<vault の範囲>_<環境>`（例: `op_personal_develop`）

### `env = false` と profile の分離

`[secrets]` のエントリは既定で `fnox exec` の子プロセスへ注入される。`env = false` を付けると注入を止め、`fnox get` と provider 認証からのみ参照できる。

- `OP_SA_...` は default の `[secrets]` に `env = false` で 1 度だけ置く（`1password` provider の `token` は `[secrets]` 参照しか受け付けないため。注入すると `postinstall` 等から vault 全体を引ける）
- `env = false` は注入を止めるだけで取得は止めない。`fnox exec` のたびに不要な `op` 通信が走らないよう、MCP など用途別のトークンは専用 profile（`[profiles.mcp.secrets]`）に隔離する

### age provider

1Password を使わず暗号文を config にコミットしたい場合の基盤（現在利用している secret は無い）。復号鍵は Keychain（`AGE_IDENTITY`）に置き平文ファイルを持たない。登録は `awk '/^AGE-SECRET-KEY/' <keyfile> | fnox set AGE_IDENTITY --provider keychain --global`、暗号化は `fnox set <NAME> "<値>" --provider age`。

## npm レジストリの認証

[Takumi Guard](./supply-chain-defenses.md#層-3-proxy-registrytakumi-guard) の個人用トークンは `~/.npmrc`（`0600`）に平文で保存する。非対話シェルや Git hook からも、毎回 1Password にアクセスせずに使える。プロキシは読み取り専用で、漏えい時に第三者の利用が履歴や通知に混ざるリスクは許容する。

初回認証とローテーション時は、各マシンのターミナルで `bin/sync-npmrc --refresh-token` を実行する。

- **fnox が `FLATT_NPM_TOKEN` を取得できない場合**は既存ファイルが残る。Keychain と 1Password へのアクセスを復旧して再実行する。
- **レジストリが `401 Unauthorized` を返す場合**は、1Password の値を確認して再取得する。匿名で使う場合は `~/.npmrc` の `//npm.flatt.tech/:_authToken` 行だけを削除する。

テンプレートの反映、個別設定の扱い、旧設定からの移行は [sync-npmrc](../bin/README.md#sync-npmrc) を参照。

### バージョンの解決

ツールのバージョンは mise がプロジェクトごとに選択する。

- `idiomatic_version_file_enable_tools = ["node", "pnpm", "yarn", "npm"]` で `package.json` の `packageManager` や `.nvmrc` を読む（corepack は使わない）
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

npm・pnpm・Bun の実行には `~/.npmrc` の読み取りを許可する。

- **Claude Code** は `~/.npmrc` への書き込みを sandbox で禁止する。`fnox *` は `excludedCommands` で sandbox 外に出し、値を表示する `fnox get` と `fnox export` は deny する（[Claude Code の設定](./claude-code-security.md)）。
- **Antigravity 2.0** は Unsandbox 実行時にも値を直接出力できないよう、Global Permissions で `command(fnox get)` と `command(fnox export)` を deny する（[Antigravity の設定](../README.md#antigravity-20)）。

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
