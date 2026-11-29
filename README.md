# dotfiles

## Memo

*ルートにシンボリックリンク張りたくないファイル*は`install.sh`で除外指定します。

*git で管理したくないファイル*は`.gitignore`で指定します。

## Usage

### シンボリックリンクをルートに張る

`dotfiles`の中にある`.hoge`類のファイルをもとにルートにシンボリックリンクを張る。

```
cd ~/
git clone https://github.com/1natsu172/dotfiles.git
cd dotfiles
sh install.sh
```

### Homebrew

1. まずインストールする

- [https://brew.sh/index_ja.html](https://brew.sh/index_ja.html)

2. masを使うときにログイン状態でないといけないのでMac App Storeに手動でログインしておく

3. Homebrew bundle で Brewfile から dependencies のインストール

- [Homebrew-bundle](https://github.com/Homebrew/homebrew-bundle)

`cask`も`Homebrew bundle`も今はデフォルトで Homebrew に含まれてるはず

`Brewfile`がある場所で以下コマンド(大抵ルートディレクトリなはず)

```
brew bundle
```

なお Brewfile 再生成やメンテナンスは[Homebrewのメンテナンスオペレーション](./docs/homebrew-maintenance-ops.md)に記載がある。

### git hooks (lefthook)

`.git/hooks/` は追跡できないので、clone 後に一度だけ有効化する。commit 時に
`mise run lint:shell`（shellcheck・shfmt・bash 3.2 互換チェック）が走るようになる。

```
mise install        # lefthook を入れる
lefthook install    # .git/hooks/pre-commit を生成
```

`lefthook.yml` の `no_auto_install: true` で hook の自動同期は切ってある。生成される hook は
`lefthook run pre-commit` を呼ぶだけのランチャで設定は実行時に読まれるので、**`lefthook install`
を叩き直すのは `pre-push` など新しい hook 種別を足したときだけ**でよい。

### MacOSXの設定

**まあまあコマンド構成が古くなっているので、次の初期化時はdefaultsコマンドを使わずにセットアップする**

数年運用してきた感想としては便利だけど、問題が起こったときの不快感と不安定さデメリットがメリットを上回るという感触がある。

https://memo.yammer.jp/posts/pdef を使って再構成するのもいいかもしれない。
隠しpref系でどうしても使用感が悪いものだけピックアップするのもよいと思う。

~~1. 設定 > セキュリティとプライバシー > プライバシー > フルディスクアクセス > ターミナルを許可する~~
~~2. `sh ./.setup_osx_defaults` スクリプトを走らせる~~
~~3. 再起動する~~

※ https://macos-defaults.com/ に多少のリファレンスがある

### 手動でやるリスト

#### MacOSの設定

* デスクトップとDock > デフォルトのWebブラウザ
* デスクトップとDock > ウィンドウ > `タイル表示されたウィンドウを隙間を入れて表示` をオフにする
* デスクトップとDock > Mission Control > ショートカット（最下部）> キーボードショートカットとマウスショートカット => `Mission Control` と `アプリケーションウィンドウ` の割り当てを "なし" にする
* ロック画面
  * 使用していない場合はスクリーンセーバーを開始 => 任意に設定する（最近は "しない" ）
  * 使用していない場合はディスプレイをオフにする => 任意の時間に設定する（推奨は5分後、最近は "しない"）
  * スクリーンセーバの開始後またはディスプレイがオフになったあとにパスワードを要求 => 任意の時間に設定する（推奨は5秒後、最近は "1時間後"）
* プライバシーとセキュリティ => FileVault有効化
* ネットワーク => ファイアウォール有効化
* Spotlight > 検索のプライバシー => 除外項目に外付けHDDとTimeMachine指定
* ディスプレイ
  * 解像度 => `スペースを拡大` にする
* エネルギー > `ディスプレイがオフのときに自動でスリープさせない` => checked
* キーボード
  * キーボードショートカット…
    * 修飾キー => `Caps Lock` を `^Control` に
    * Spotlight => Spotlight検索を表示をオフ
    * Spotlight => Finderの検索ウィンドウを表示をオフ
    * アプリのショートカット => ウィンドウ統合系を1個1個足す
      * [![Image from Gyazo](https://i.gyazo.com/27d17f4fc32736638df5ae1e08b2a99b.png)](https://gyazo.com/27d17f4fc32736638df5ae1e08b2a99b)
  * キーボード > 入力ソース > すべての入力ソース > `スマート引用符とスマートダッシュを使用` をオフ
  * キーボード > 入力ソース > 日本語-ローマ字入力 > `数字を全角入力` をオフにする
  * キーボード > 入力ソース > 日本語-ローマ字入力 > `Windows風のキー操作` をオンにする
  * キーボード > 音声入力をオンにする
    * 音声入力 > ショートカット > `右のCommandを2回押す`にする
* アクセシビリティ
  * ズーム機能
    * スクロールジェスチャと修飾キーを使ってズーム => checked
    * スクロースジェスチャの修飾キー => `⌥ Option` キーにする
* 壁紙を変える

**一部設定は再起動しないと反映されないため、設定変更後は要再起動**

##### メモ

* Mission ControlとアプリExposeはOSのトラックパッドの設定ではオフにしておく
  * デフォルトでは速度遅い問題があり、BTTのジェスチャ経由にしないと解決できない
  * 

#### アプリケーションの設定

* ブラウザ
  * 検索エンジンクエリにen検索ショートカットを追加する
    * ショートカットは `e`
    * クエリは `{google:baseURL}search?q=%s&lr=lang_en&hl=ja`
* BTT
  * バックアップファイルを手動インポートしてライセンスファイルを読み込む
* Raycast
  * バックアップファイルを手動インポートする
    * インポートに際して保管しているパスフレーズが別途必要
* Warp
  * `BlexMono Nerd Font Mono` fontsize:`28` lineheight:`1.2`
* Sikarugir
  * 必要なWindowsアプリのインストーラーを用意してインストールする
* claude code
  * 公式ネイティブインストーラでインストールする
* tailscale
  * 公式ネイティブインストーラでインストールする

##### Antigravity 2.0

Terminal Sandbox 内で mise 管理のツールと `.zshenv` を読むための `allow` と、Unsandbox 実行時のシークレット直接出力を防ぐ `deny` を `~/.gemini/config/config.json`（追跡対象外）の `userSettings.globalPermissionGrants` にマージする（GUI からは **Settings > General > Global Permissions** に相当）。

```json
{
  "userSettings": {
    "globalPermissionGrants": {
      "allow": [
        "read_file(/Users/1natsu/.local/share/mise)",
        "read_file(/Users/1natsu/.config/mise)",
        "read_file(/Users/1natsu/dotfiles/.config/mise)",
        "read_file(/Users/1natsu/.zshenv)",
        "read_file(/Users/1natsu/dotfiles/.zshenv)",
        "write_file(/Users/1natsu/.local/state/mise)",
        "write_file(/Users/1natsu/Library/Caches/mise)"
      ],
      "deny": [
        "command(fnox get)",
        "command(fnox export)",
        "command(gh auth token)",
        "command(gh secret)"
      ]
    }
  }
}
```

将来 `agy-cli`（Antigravity CLI）を導入する場合、CLI 固有の設定先は `~/.gemini/antigravity-cli/settings.json` だが、`~/.gemini/config/config.json` のルールは Shared スコープとして引き継がれる。


### シェルのデフォルトを変更する

#### fish にするなら

```
# /etc/shells の末尾に /usr/local/bin/fish を追記します。
sudo sh -c 'echo $(which fish) >> /etc/shells'

# ユーザのデフォルトシェルをfishに変更
chsh -s $(which fish)

# fish-ssh-agentに`.ssh/environment`を求められるがないのでつくる
cd ~; mkdir .ssh; touch .ssh/environment; ssh-agent > .ssh/environment;
```

### Homebrew の対象ディレクトリが Path 優先順位負けするので最優先にする

[Homebrew コマンドが優先的に実行されるようにデフォルトパスを追加する](https://qiita.com/n-oshiro/items/3c571a4fcdb023b1fe77)

- `/etc/paths`の内容を変える
  - `$(brew --prefix)/bin` して出るパスが Homebrew のアプリケーションディレクトリ、なのでこれを一番上へ追記

```
sudo vi /etc/paths
```

```/etc/paths
# $(brew --prefix)/binの出力結果を書く
/usr/local/bin
/usr/bin
/bin
/usr/sbin
/sbin
```

```
# 反映(シェル再起動)
exec $SHELL
``` 

### fishのセットアップ

#### rustup のセットアップを先にしておく

fish configがrustupの生成するenvで詰まるので先にしておく方が二度手間にならない

ref: https://www.rust-lang.org/ja/tools/install

あるいはmise経由でrustup通す方がいいかも

```sh
mise use -g rust
cargo build
```

#### fisher のセットアップ

ref: https://github.com/jorgebucaran/fisher#using-your-fish_plugins-file

```
# .config/fish/fish_plugins を利用して fisher install を回してくれる
fisher update
```

### mise で 各種ランタイム類の用意をする

[mise](https://mise.jdx.dev/getting-started.html)

### Git アカウントの設定

#### メインアカウント設定

リポジトリは https 形式で clone するようにして、認証キーは`credential-osxkeychain`で管理するようにする。また全てのコミットに署名をつけるためにGPGの設定をする。

- [Caching your GitHub password in Git](https://help.github.com/articles/caching-your-github-password-in-git/)
- GPG署名鍵の設定をする
  - 鍵保管場所に別途ドキュメント

#### [Deprecated] 複数アカウント運用

**今ならmiseでやるのがいいが、やっていない**

マルチアカウントのために global の`.gitconfig`の`[user]`欄を空けているので、direnv でホームディレクトリに`.envrc`を作ってそこへメインアカウントの情報を入れる。

- [direnv を使って複数の git コミッタ名を切り替える](http://blog.manaten.net/entry/direnv_git_account)

```
# 環境変数切り替えたいディレクトリに移動
cd ~

# .envrcを作成
direnv edit .
```

`.envrc`に以下のようにユーザー情報を書く

```
export GIT_COMMITTER_NAME="YOUR NAME"
export GIT_COMMITTER_EMAIL="mail@example.com"
export GIT_AUTHOR_NAME="YOUR NAME"
export GIT_AUTHOR_EMAIL="mail@example.com"
```

これで OS ログインユーザーのメインアカウントの設定が完了

#### サブアカウント設定

サブアカウント用のディレクトリを切って、そこ以下での git の環境変数を direnv で制御することでサブアカウント実現をする。

例：

```
mkdir ~/dev_folder/sub_account
cd ~/dev_folder/sub_account
direnv edit .
```

メインアカウントと同じく`.envrc`に以下のようにユーザー情報を書く

```
export GIT_COMMITTER_NAME="YOUR NAME"
export GIT_COMMITTER_EMAIL="mail@example.com"
export GIT_AUTHOR_NAME="YOUR NAME"
export GIT_AUTHOR_EMAIL="mail@example.com"
```

これで`~/dev_folder/sub_ccount`以下での作業はサブアカウントでの作業になる

### moshi

tailscaleのsetup後に必要

```sh
moshi-hook host setup
```

## 構成情報のメモ

### fnox（秘匿情報の live fetch 管理）

`.npmrc` の registry token をはじめ、秘匿情報を [fnox](https://fnox.jdx.dev/) 経由で op vault から
実行時に取得する（disk に平文を置かない）。解決チェーン（keychain→1Password SA→op）・各シェル rc の
ラッパー関数（`fnox exec`、`bin/install-fnox-shell-wrappers` が配布）・新しい秘匿情報の足し方・設計判断は
[docs/fnox-token-management.md](./docs/fnox-token-management.md) に集約している。remote(HTTP) MCP の
Authorization ヘッダへの注入（Claude Code の headersHelper 経由）も同書を参照。

### AI tools

#### コンテキストファイル（CLAUDE.md / AGENTS.md）

ツールごとに読むファイル名と探索場所が違うので、global（全プロジェクト共通の作業ルール）と repo（dotfiles 固有の index）を分けて配置している。

| ツール | global | dotfiles repo 用 |
|---|---|---|
| Claude Code | `~/.claude/CLAUDE.md` | `dotfiles/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md` | `dotfiles/AGENTS.md`（実態はsymlink） |

- 作業ルールの本体は `.claude/CLAUDE.md` の1箇所だけ。Codex の global はそこを参照するだけの薄いファイルにしてある
- Claude Code は `AGENTS.md` を読まず、AGENTS.md 系のツールは `CLAUDE.md` を読まない。そのため `AGENTS.md` を `CLAUDE.md` への symlink にして、どちらのツールにも同じ index が渡るようにしている

#### Agent Skills

個人のエージェントスキルは別リポジトリ（[`1natsu-vacation/agent-skills`](https://github.com/1natsu-vacation/agent-skills)）で管理している。
vercel/skillsで管理されており、`.agents/.skill-lock.json` でグローバル管理している。

#### mcp

`dotfiles/.mcp.json` がグローバルのmcpサーバーのリスト兼テンプレートリストになっている。（`~/.claude.json`のmcpServersに書き込まれることがあるが、秘匿情報がありうるためコミットしない）。

`dotfiles/.claude/settings.json` の `enabledMcpjsonServers` で `dotfiles/.mcp.json` 定義の中からマシンWidenに有効にするMCPを定義している。
`enabledMcpjsonServers` に定義していないが `dotfiles/.mcp.json` にリストされているMCPは、claude code初回起動時に個別有効するかをTUIで聞かれる。

プロジェクト固有のMCPは、プロジェクトごとに `.mcp.json` を用意して、プロジェクトの `.claude/settings.json` で管理する。またプロジェクトの都合でマシンWidenなMCPをdisableにしたい場合は、個別に `~/.claude.json` のリポジトリスコープの設定でコントロールする（ `/mcp` で操作すると自動で記述される）。

#### plugins

marketplaceからuser scopeでグローバル有効にしたものは、 `~/.claude/settings.json` に書き込まれる。
プロジェクトごとにproject scopeで有効にしたものは `<project_dir>/.claude/settings.json` に書き込まれる。
プロジェクトごとにlocal scopeで有効にしたものは `<project_dir>/.claude/settings.local.json` に書き込まれる。

marketplace 自体の**宣言の source of truth は `settings.json` の `extraKnownMarketplaces`**（`source` だけを持つマシン非依存の記述）。これがあれば手動の `/plugin marketplace add` なしで起動時に自動登録される。対して `~/.claude/plugins/known_marketplaces.json` は `installLocation` の絶対パスと `lastUpdated` を持つ per-user のランタイム state で、Claude Code が起動時に再生成するため**追跡しない**（`installed_plugins.json` 等 plugins 配下の他の state も同様）。

#### セキュリティ運用（Sandbox / Permission の二層モデル）

`~/.claude/settings.json` の Sandbox / Permission によるセキュリティ設計（脅威モデル＝プロンプトインジェクションとサプライチェーン攻撃）は、ファイル別の保護方針・設計判断・検証済み挙動を [docs/claude-code-security.md](./docs/claude-code-security.md) に集約している（仕様の一次情報は公式 Docs。同 doc 参照）。設定変更時の鉄則は [.claude/rules/claude-code-settings.md](./.claude/rules/claude-code-settings.md)。

> ここに仕様の詳細を再掲しない（ドリフトの温床になるため）。保護方針・delta は上記 doc を参照。

## Trouble shooting

### huskyやsimple-git-hooks実行時にコマンドが見つからない

特殊なケースではPATHを別途通したりshimの再生成をする必要がある。例えばmiseで管理しているランタイムのshimの先にバイナリがあるようなケースが該当する。

例: miseのshimにPATHは通っているのに `pnpm: command not found` エラーになる場合は `mise reshim` を実行する
