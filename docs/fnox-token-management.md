# fnox による秘匿情報管理

[fnox](https://fnox.jdx.dev/) を使い、秘匿情報を平文で disk に置かない。1Password の vault を保管場所とし、実行時に取得して、使うプロセスの env にだけ注入する。

## 解決の流れ

`~/.config/fnox/config.toml`（追跡対象。平文の秘匿値は無い）に、秘匿情報ごとの名前と取得元の provider を書く。

1. keychain provider が macOS Keychain（service `fnox`）から 1Password の service account token を取り出す
2. 1password provider がその token で `op://VAULT/ITEM/FIELD` を取得する
3. `[secrets]` のキー名がそのまま環境変数名になり、消費プロセスの env に入る
4. 消費側の設定が `${NAME}` で参照する（例: `.npmrc` の `_authToken=${FLATT_NPM_TOKEN}`）

- 名前は config と消費側の 2 箇所で一致させる。片方を改名したら両方直す
- provider は `op_<vault の範囲>_<環境>` と名付ける（例: `op_personal_develop`）

### `env = false`

`[secrets]` の各エントリは既定で `fnox exec` の子プロセスに注入される。`env = false` を付けると注入されず、`fnox get` と provider の認証からだけ参照できる。

- op provider の service account token（`OP_SA_...`）は `env = false` で default の `[secrets]` に 1 度だけ置く。注入すると npm の postinstall などが vault 全体を引ける token を読める。op provider の `token` は `[secrets]` の参照しか受け付けないので、keychain を直接引く書き方はできない
- `env = false` は注入を止めるだけで、取得は止めない。`fnox exec` は profile の全 secret を取得してから除外するので、`fnox get` でしか使わない secret を default に置くと、npm を打つたびに op への問い合わせが走る。そういう secret は専用の profile に置く

### age provider

op を通さず、暗号文を config に commit して持つ secret 用の provider。現在これを使う secret は無い。

- `recipients` は公開鍵（commit してよい）、`identity = { provider = "keychain", value = "AGE_IDENTITY" }` が復号鍵を Keychain から取る。復号鍵を平文でファイルに置かない
- 復号鍵の登録: `awk '/^AGE-SECRET-KEY/' <keyfile> | fnox set AGE_IDENTITY --provider keychain --global`
- 使い方: `fnox set <NAME> "<値>" --provider age` で暗号文が `[secrets]` に書かれる
- age は保管時の保護で、env に載るかどうかは `env` フラグで別に決まる。`OP_SA` は Keychain 直結のままで足りているので age にしていない

## 注入機構

token を親シェルの env に出さず、パッケージマネージャの子プロセスにだけ注入する。各シェルが読むファイルにシェル関数を置き、`npm` などを `fnox exec -- npm "$@"` に置き換える。

`bin/install-fnox-shell-wrappers` が `TOOLS`（npm npx yarn bun bunx pnpm pnpx）から生成物を書く。手で管理している rc は触らない。

| シェル | 生成物 | 読み込み |
|---|---|---|
| zsh / bash | `bin/fnox-wrappers.sh` | `~/.zshrc` / `~/.bashrc` に手で足した `source` 行。sandbox は rc への書き込みを禁じているので、ここは人が 1 度だけ書く。Antigravity 2.0 の非対話 zsh 向けには `~/.zshenv` からも `-r ~/.config/fnox/config.toml` ガード付きで読む |
| fish | `~/.config/fish/conf.d/fnox-wrappers.fish` | conf.d として自動で読まれる |

- Claude Code の Bash tool は、ログインシェルが fish でも zsh で動き、起動時に `~/.zshrc` の関数を snapshot する。AI が打つ `npm` に token を通すのは zsh の `source` 行なので、fish しか使わなくても消さない
- Antigravity 2.0 は non-login / non-interactive zsh で動き `.zshrc` を読まないため、`.zshenv` の `ANTIGRAVITY_AGENT` ブロックで `-r "$HOME/.config/fnox/config.toml"` をガードに `bin/fnox-wrappers.sh` を `source` する。Terminal Sandbox 内では `config.toml` が遮断されてラッパーが発火せず（`bun test` 等を壊さない）、Unsandbox 実行時だけ自動で `fnox exec` が噛み `npm.flatt.tech` への 401 を防ぐ
- **PM ラッパーに `fnox proxy run` ではなく `fnox exec` を使い続ける理由**: PM は `install` だけでなく `run dev` / `test` / `deploy` 等の汎用ランナーでもあるため、`fnox proxy run` で包むと (1) 子 env から `AWS_*`・`GOOGLE_APPLICATION_CREDENTIALS` 等のクラウド認証変数が自動削除される、(2) `sandbox = false` では `[audit] enabled = true` でも毎コマンドの stderr に非 sandbox 警告が出る（`sandbox = true` は開発用途やエージェントの Seatbelt と衝突する）、(3) 非 loopback プライベートネットワークやプロジェクト直下の `fnox.toml` と干渉する。単一ドメイン通信だけの MCP ブリッジとは性質が異なるため、PM は `fnox exec` を維持する
- `command npm` で関数を飛ばして実体を直接起動できる
- PATH の shim にしないのは、関数なら PATH に載らず mise などが起動する subprocess に継承されないため。shim だと mise の bootstrap が shim に再入して無限再帰したことがある
- 関数を通るのは関数を持つシェルから打った場合だけ。`make` や Node の `child_process` などが直接起動する npm には注入されない。npm の postinstall は親の env を継承するので注入される

### 版の解決

ラッパーは版を解決しない。`fnox exec -- <tool>` は PATH で `<tool>` を探し、PATH は `mise activate` が cd のたびに project の版へ切り替える。

- mise の `idiomatic_version_file_enable_tools = ["node", "pnpm", "yarn", "npm"]` で、`package.json` の `packageManager` と `.nvmrc` / `.node-version` を読ませている。corepack は使わない
- pin されていて未インストールのツールは自動で入らない。`fnox exec` は mise の command-not-found を通らないので、手で `mise install` する。npm だけは node 同梱版が黙って使われる
- npm の版は mise 既定の `aqua:npm/cli` で入るので、`mise install` に token は要らない。npm 本体は npmjs から取るので Takumi Guard を通らないが、公式の CLI を版固定で取るだけなので許容している

## remote(HTTP) MCP への token 注入

remote(HTTP) MCP サーバは起動するコマンドが無いため `fnox exec` では包めず、親環境の env に載せるとエージェント本体に token が露出する。クライアントの対応機能に応じて 2 方式を使い分ける。

| 対象クライアント | 方式 | 特徴 |
|---|---|---|
| Claude Code | `headersHelper`（`bin/claude-utils/mcp-auth-header.sh`） | 接続時にスクリプトが JSON ヘッダを返す。常駐プロセス無し |
| Antigravity / Codex 等（動的ヘッダ非対応） | `fnox proxy` + stdio ブリッジ（`bin/fnox-mcp-bridge`） | ローカル stdio 経由で `fnox proxy run --sandbox` を噛ませる。クライアント非依存 |

将来 Antigravity や Codex に動的ヘッダ機能が追加されたら、そちらへ置き換えられるようブリッジは薄い 1:1 構成に留めている。

### 方式 1: Claude Code（headersHelper）

Claude Code の `headersHelper` は接続時にスクリプトを実行し、stdout の JSON をヘッダに使う。起動経路（CLI / IDE / Dock）によらず動き、token は env に載らない。

- スクリプトは `bin/claude-utils/mcp-auth-header.sh <SECRET_NAME> [header] [scheme]`。どのサーバがどの secret を使うかは `.mcp.json` の引数に書く
- `fnox get <secret> --profile mcp` で 1 つだけ取得し、失敗したら非 0 で終わる。空の `Bearer ` を送って 401 になるのを避けるため
- MCP の token は `mcp` profile に `env = false` で置く。default に置くと npm を打つたびに取得が走る
- helper は `--no-defaults` を付けず、default の `OP_SA` を認証に使う。profile ごとに `OP_SA` を書き直さずに済む
- helper は接続のたびに実行され、キャッシュされない。Dock から起動した claude の最小の PATH でも動くよう、スクリプト内で mise の shims と Homebrew を PATH に足している

### 方式 2: Antigravity / Codex 等（`fnox proxy` + stdio ブリッジ）

動的ヘッダ機能が無いクライアントでも、全クライアント共通の `stdio` 起動口（`command` + `args`）を使えば `fnox proxy run` を経由させられる。

```text
[Antigravity / Codex]
   │  stdio（JSON-RPC）
   ▼
[bin/fnox-mcp-bridge] → exec fnox -c ~/.config/fnox/proxy/<name>.toml -P mcp proxy run
   │  └─ [node-scripts/src/mcp-stdio-http-bridge.ts]（外部依存ゼロ・Bun 実行・Seatbelt 内）
   │
   │  HTTPS（許可ドメイン宛の送信時のみ fnox proxy がダミー→実 token へ差し替え）
   ▼
[Remote Streamable HTTP MCP]
```

- **実トークンが子プロセスの env にすら載らない**: ブリッジプロセスが受け取るのは `fnox_proxy_...` 形式の使い捨てプレースホルダだけ。`[[proxy.rules]]` に一致するドメイン・パス・メソッドの送信時にだけ `fnox proxy` が実値へ差し替える
- **プロキシ設定をサービス単位で分離（`~/.config/fnox/proxy/*.toml`）**: `fnox` の `[proxy]` テーブルはトップレベル専用で `[profiles.mcp]` の中には書けない。`fnox -c <file>` はグローバルの `~/.config/fnox/config.toml`（provider / secrets 定義）を継承しつつ `[proxy]` だけを差し替えるため、サービスごとにファイルを分けることで「必要な 1 token だけを取得」「Egress を 1 ドメインに厳格固定（`egress = "strict"` + `sandbox = true`）」を両立する
- **stderr の静粛化**: `[audit] enabled = true` + `sandbox = true` を設定することで、stdio MCP の通信中に余計なログが出ない
- **最小 PATH と Seatbelt 対策**: `bin/fnox-mcp-bridge` 内で最小 PATH を補完し、`mise which bun` で実体バイナリを解決してから `exec fnox ...` を起動する（Seatbelt 内で mise shim を走らせない・`exec` でプロセス段数を増やさずクライアント終了時の `SIGTERM` を `fnox` へ直通させて孤児プロセスを防ぐ）
- **常駐メモリとトグル運用**: 接続中は 1 サーバあたり約 50 MB（`fnox` ~30 MB + `bun` ~19 MB）を消費する。普段 `gh` CLI で足りる GitHub MCP などは既定で無効（Antigravity: `"disabled": true`、Codex: `enabled = false`）にしておき、必要なときだけ有効化する
- **`[daemon]` は使わない**: fnox のインメモリキャッシュ daemon は同一ユーザーの別プロセスからも Unix ソケット経由でキャッシュ済みの値を取得でき、裏で常駐し続けるリスクもあるため無効のまま運用する

## 新しい秘匿情報を足す

### 一般の秘匿情報（`fnox exec` 経由）

1. 1Password の vault に値を置き、`op://<vault>/<item>/<field>` を控える
2. `~/.config/fnox/config.toml` の `[secrets]` に `<NAME> = { provider = "op_personal_develop", value = "op://..." }` を足す
3. 消費側で `${<NAME>}` を参照する。ラッパー経由のツールなら追加の設定は要らない。read を開けているファイルに平文を書かない
4. 別の vault や service account が要るなら provider を足す。token の Keychain 登録は `echo "<token>" | fnox set <NAME> --provider keychain --global`

`fnox set <NAME> --provider <p>` は Keychain への格納と同時に default の `[secrets]` にも `env = true` のエントリを書く。provider の認証鍵を入れるつもりで実行すると、その鍵が以後すべての `fnox exec` で注入される。不要ならその行を消すか `env = false` を付ける。

### 新しい remote(HTTP) MCP とトークンを足す

1. **トークンを登録する**（既存トークンを流用する別エンドポイントならスキップ）
   - 1Password に値を置き、`op://<vault>/<item>/<field>` を控える
   - `~/.config/fnox/config.toml` の `[profiles.mcp.secrets]` に `env = false` 付きで追加する（default `[secrets]` に置かない）:
     ```toml
     EXAMPLE_MCP_TOKEN = { provider = "op_personal_develop", value = "op://personal-develop/<item>/<field>", env = false }
     ```
2. **プロキシ設定ファイルを作る**（既存サービスの別パスで `paths` に収まるなら既存ファイルを流用）
   - `dotfiles/.config/fnox/proxy/mcp-<service>.toml` を作成する（`.gitignore` で allowlist 済み）:
     ```toml
     [audit]
     enabled = true

     [proxy]
     egress = "strict"
     sandbox = true

     [[proxy.rules]]
     secret = "EXAMPLE_MCP_TOKEN"
     domain = "api.example.com"
     header = "authorization" # X-API-Key 等ならその小文字ヘッダ名
     methods = ["GET", "POST", "DELETE"]
     paths = ["/mcp/**"]
     ```
3. **クライアントへ登録する**
   - 引数形式: `bin/fnox-mcp-bridge <proxy_name> <url> <secret_env> [header] [scheme]`
   - `header` 既定は `Authorization`、`scheme` 既定は `'Bearer '`。生トークンを送るヘッダ（例: `X-API-Key`）なら第 4・第 5 引数に `"X-API-Key", ""` を渡す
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
   - **Claude Code**（`dotfiles/.mcp.json`）: `headersHelper` に `$HOME/dotfiles/bin/claude-utils/mcp-auth-header.sh EXAMPLE_MCP_TOKEN` を設定する（必要なら `[header] [scheme]` を後ろに足す）
4. **疎通確認**: `fnox -c ~/.config/fnox/proxy/mcp-<service>.toml -P mcp proxy rules` でルールを確認し、対象クライアントで一時有効化してツール一覧が取れることを確かめる

## sandbox との関係

- **Claude Code**: sandbox の中では op が TLS 検証に失敗するので、`fnox *` を `excludedCommands` で sandbox 外に出し、値を出力する `fnox get` / `fnox export` は deny している。token の要る操作は AI も `fnox exec -- <pm> ...` の形で打つ。詳細は [claude-code-security.md](./claude-code-security.md) の「fnox」節
- **Antigravity 2.0**: 同じく macOS Seatbelt の中では Keychain / op / ネットワークが動かないため、レジストリ通信を伴う PM 操作は Unsandbox へエスカレーションされる。`.zshenv` の `-r ~/.config/fnox/config.toml` ガードにより、Unsandbox 実行時だけ自動で `fnox-wrappers.sh` が効き、素の `npm` / `bun` / `pnpm` でも `FLATT_NPM_TOKEN` が注入される。Global Permissions の Deny で `command(fnox get)` / `command(fnox export)` を塞ぐ（[README.md](../README.md#antigravity-20)）

## 障害時の回避

| 壊れたもの | 回避策 |
|---|---|
| fnox や op | `command npm` で関数を飛ばす。token は注入されないので認証が要る操作は失敗する |
| ラッパー関数 | rc の `source` 行をコメントアウトし、fish は `conf.d/fnox-wrappers.fish` を退避する。戻すときは `bin/install-fnox-shell-wrappers` を実行する |
| 注入方式そのもの | `fnox activate` で親シェルの env に展開する |

`fnox activate` は平常時には使わない。シェル配下のどのプロセスからも token が読めるようになり、postinstall やプロンプトインジェクションで漏れる範囲が広がる。それでも平文を disk に置かないという利点は残るので、最後の手段としては妥当。緩めるときも平文を disk に置かない線は守る。

## token が要らない呼び出しの遅延

ラッパーは `fnox exec` の取得で 1 回あたり約 1.5 秒かかる。token の要らない呼び出しでは無駄で、timeout のある呼び出し元では失敗の原因になる。関数は PATH に載らないので、statusline や hook が直接起動する `bun` は関数を通らず遅延しない。関数を持つシェルから token の要らないコマンドを打ち、遅延が問題になるときは `command bun` と書く。

## 既知の制約

- registry token は npm の子孫（postinstall を含む）の env に載る。npm が `${VAR}` を展開する以上避けられないので、注入するのは rotate できる `FLATT_NPM_TOKEN` 1 件に絞っている。postinstall への対策は [supply-chain-defenses.md](./supply-chain-defenses.md) の層 2
