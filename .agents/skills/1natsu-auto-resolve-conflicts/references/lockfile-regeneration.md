# Lockfile 再生成ガイド

`1natsu-auto-resolve-conflicts` で lockfile などの機械生成による依存解決ファイルが衝突したときに参照する手順書。

## 手動マージを禁止する理由

lockfile は依存グラフ全体の整合性を表す機械生成ファイルであり、行単位のテキストマージはハッシュ値・依存ツリー順序・解決済みバージョンの整合を壊す。マーカーだけ消すと「ローカルでは通るように見えても CI の `--frozen-lockfile` 検証で落ちる、あるいは実行時に依存不整合で破綻する」状態を招く。

したがって、lockfile 衝突時は必ず **manifest の確定 → パッケージマネージャによる再生成 → frozen 検証** の手順を踏み、直接編集は一切試みない。

## 性質による一次判定と前提条件

末尾の対応表は既知例のスナップショットにすぎない。新興ツールや既存ツールの形式移行（例: `bun.lockb` → `bun.lock`）に対応するため、ファイル名の一致ではなく**次の 5 つの性質**を一次基準にする。

1. **機械生成の構造**: ハッシュ値・解決済みバージョン・決定論的な依存ツリーなど、手書きしない構造化データである。
2. **対応 manifest の同居**: 依存を宣言する人間可読な manifest がリポジトリ内に存在する。
3. **ツールの足跡**: README・docs・CI・`scripts/`・Dockerfile・`mise.toml` 等から生成元ツールを特定できる。
4. **再生成コマンドの特定**: ツール名から `--help` や公式 docs で lockfile 再生成コマンドを確認できる。
5. **frozen / immutable 検証手段**: 再生成後に manifest との整合性を非破壊で検証するコマンドがある。

あわせて、次の実行前提をすべて満たす必要がある。性質または前提を 1 つでも欠く場合は **Auto-No に降格して bail-out** する（対応表に載っていてもツール不可やオフライン不能なら降格する）。

- 対応 manifest が両側変更で Auto-No に該当しない（変更なし、片側のみ変更、または Auto-OK 解消済み）
- パッケージマネージャをリポジトリ内で実行できる
- ネットワークアクセスまたは既存キャッシュで依存解決が完結する

### 未知の lockfile 候補に出会ったときの手順

1. 先頭〜中盤の 50 行ほどを読み、ハッシュや resolved URL などの機械生成特徴を確かめる。
2. README / docs / CI / `scripts/` を grep し、該当ファイルを生成・参照しているコマンドを特定する。
3. `<tool> --help` や公式ドキュメントで、再生成コマンドと frozen 検証コマンドを確認する。
4. `--dry-run` 相当があれば先に試して影響範囲を確認し、問題なければ本実行と frozen 検証を進める。
5. ツール特定・再生成コマンド確認・frozen 検証のいずれかが不可なら、Auto-No で bail-out する（理由に「未知の lockfile 形式」を明記する）。

## エコシステム別対応表（参考スナップショット）

対応表にないファイルでも性質判定を通過すれば Auto-Regenerate として扱える。ツールの仕様変更が疑われるときは公式 docs を優先する。

| Lockfile | 対応 manifest | 再生成コマンド | frozen 検証 |
|----------|--------------|---------------|------------|
| `bun.lock`（テキスト、v1.2+）<br>`bun.lockb`（バイナリ、legacy） | `package.json` | `bun install` | `bun install --frozen-lockfile` |
| `pnpm-lock.yaml` | `package.json`（`packageManager` / `pnpm-workspace.yaml`） | `pnpm install` | `pnpm install --frozen-lockfile` |
| `yarn.lock` (v1) | `package.json` | `yarn install` | `yarn install --frozen-lockfile` |
| `yarn.lock` (v2+ / berry) | `package.json`, `.yarnrc.yml` | `yarn install` | `yarn install --immutable` |
| `package-lock.json` | `package.json` | `npm install`（または `npm install --package-lock-only`） | `npm ci`（または `npm install --package-lock-only` 再実行で差分なし確認） |
| `Cargo.lock` | `Cargo.toml`（必要なら workspace 全体） | `cargo generate-lockfile`（最小） / `cargo update --workspace` | `cargo build --locked` |
| `go.sum` | `go.mod` | `go mod tidy` | `go mod verify` + `go build` |
| `poetry.lock` | `pyproject.toml` | `poetry lock --no-update` | `poetry install --no-root --sync`（CI では `--no-update` 後の差分なし確認） |
| `uv.lock` | `pyproject.toml` | `uv lock` | `uv sync --frozen` |
| `Pipfile.lock` | `Pipfile` | `pipenv lock` | `pipenv install --deploy --ignore-pipfile` |
| `Gemfile.lock` | `Gemfile` | `bundle install` | `bundle install --frozen` |
| `composer.lock` | `composer.json` | `composer update --lock`（既存ロックを削除せず競合解消後に実行） | `composer validate --strict` + `composer install` |
| `mix.lock` (Elixir) | `mix.exs` | `mix deps.get` | `mix deps.get --check-locked` |
| `flake.lock` (Nix flakes) | `flake.nix` | `nix flake lock` | `nix flake check` |

その他の機械生成ファイルの扱い（参考）を以下に示す。

- IDE・linter・formatter のキャッシュ（`.eslintcache`, `.tsbuildinfo` 等）は通常 `.gitignore` 対象であり、コミットされていれば生成物として Auto-No 寄りとする。
- protobuf 生成コード（`*_pb2.py`, `*.pb.go`）や自動生成 GraphQL / OpenAPI クライアントは、元定義を解消してから明示的スクリプトで再生成できる場合のみ個別判断する。
- スナップショット（`__snapshots__/`, `*.snap`, `*.golden`）は `references/bailout-rules.md` に従い Auto-No とする。

## 再生成フロー

```text
lockfile が衝突
  ├── 対応 manifest が Auto-No（同ライブラリの異バージョン等） → 全体 bail-out
  ├── 対応 manifest が Auto-OK（独立ライブラリの追記等） → manifest を解消 → lockfile 再生成 → frozen 検証
  ├── 対応 manifest が片側のみ変更 / 変更なし → manifest を確定 → lockfile 再生成 → frozen 検証
  └── ツール実行不可 / ネットワーク・キャッシュ不足 → Auto-No で bail-out

frozen 検証失敗 → テンプレート 7 で bail-out
frozen 検証成功 → Phase 3 の通常検証へ進む
```

### 手順

1. **manifest の状態確認**: manifest が未解消なら先に Auto-OK ループで解消する（片側のみ manifest 変更・他方は lockfile のみの場合は、変更側 manifest を採用する）。
2. **削除と再生成**: 既存の競合 lockfile を `rm -f <lockfile>` で消してから再生成コマンド（例: `pnpm install`）を実行する。ただし Composer（`composer update --lock`）は既存ロックを保持してハッシュを更新する仕組みのため、`composer.lock` を削除せず競合解消後に更新する。いずれもこの時点では **`git add` しない**（Phase 4 の 2 段コミット集合に含めるため）。
3. **frozen 検証**: 対応表の frozen / immutable 検証コマンド（Composer では `composer validate --strict` を含む）を実行し、終了コード 0 を確認する。非ゼロなら bail-out する。
4. **記録**: Phase 4 の解消サマリには `references/two-stage-commit.md` の `regenerated` 書式でコマンドと検証結果を残す。

## モノレポ・オフライン環境での注意

- **モノレポ**: pnpm / yarn / npm / Cargo / Go（`go.work`）の workspace ではルート lockfile のみをコミットするのが一般的である。子パッケージの lockfile が衝突している場合は本当に管理対象かを確認する。ルート lockfile を再生成するときは、全 workspace の manifest を確定させてから実行する。
- **オフライン・キャッシュ利用**: pnpm / yarn / bun のローカルキャッシュに依存が揃っていれば `--offline` 等で再生成できる。揃っていなければ Auto-No で bail-out し、ネットワーク不可を理由に明記する。
- **npm キャッシュ権限（EPERM）回避**: サンドボックスや CI で `~/.npm` へ書き込めない場合は、一意かつ書き込み可能な一時パスを `--cache` で指定する。
  ```bash
  npm install --package-lock-only --cache "${TMPDIR:-/tmp}/npm-cache-<unique>"
  ```
- **`node_modules` 不要時の npm 整合チェック**: lockfile と manifest の整合だけを確認したい場合、`npm ci` は重い。`npm install --package-lock-only` を再実行して差分が出ないことで frozen 等価の確認ができる。

## 失敗時の扱い

再生成コマンドまたは frozen 検証が失敗したら、終了コードと stderr 末尾 30 行を添えて `references/handoff-to-pair-resolve.md` の **テンプレート 7** で bail-out する。ロールバックは強制せず、manifest の整合確認後に再試行するかバージョン固定方針を相談するかは pair モードで判断できるようにする。
