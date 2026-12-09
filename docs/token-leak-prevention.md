# 認証トークンのコミット防止（gitleaks）

pre-commit で gitleaks が staged の差分を検査する（`lefthook.yml` の `secret-scan`）。dotfiles は公開リポジトリなので、追跡対象のファイルへ書き込まれた認証トークンを止める。

## ログイン時の書き込み

`npm login` が認証情報を追記する `~/.npmrc` はホーム直下の通常ファイルで、Git の追跡対象外。リポジトリで管理する [テンプレート](../templates/npmrc) にはプレースホルダーだけを置く。更新手順は [fnox の運用手順](./fnox-token-management.md) を参照。

`pnpm login` などで追跡中の `.config/pnpm/config.yaml` に `_auth` 配下の `authToken` が書き込まれた場合や、テンプレートに誤って npm のトークンを貼り付けた場合は、pre-commit で検査する。

## 既定ルールで足りる

npm の `npm_` 接頭辞付きのトークンは `npm-access-token`、`npm_` 接頭辞のない旧形式は `generic-api-key` で検出し、`${VAR}` の env 参照は検出しない（gitleaks 8.30.1 で確認）。そのため `.gitleaks.toml` は置いていない。

置くときは次の 2 点に注意する。

- `.gitleaks.toml` は既定設定に足されるのではなく、既定設定を置き換える。`[extend] useDefault = true` を書かないと既定ルールがすべて外れ、エラーも出ないまま何も検出しなくなる。
- install.sh が `.??*` を `$HOME` へ symlink するので、除外リストに足す。

誤検知を個別に黙らせるだけなら、`.gitleaks.toml` は要らない。その行に `gitleaks:allow` のコメントを付けるか、`.gitleaksignore` に fingerprint を書く。

## 検出されたとき

追記された行を消して stage し直す。`config.yaml` は `git checkout` で戻すとファイルが作り直されてハードリンクが切れるので、エディタで消す。
