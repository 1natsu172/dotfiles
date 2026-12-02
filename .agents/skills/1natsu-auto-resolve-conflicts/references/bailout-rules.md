# bail-out 判定ルール

`1natsu-auto-resolve-conflicts` の Phase 0 / Phase 1 / Phase 2 で使う 4 分類の判定基準・閾値・検出方法の正本。

判定は **Auto-No → Auto-Risky → Auto-Regenerate → Auto-OK** の優先順位で適用する。Auto-No に 1 つでも該当すれば、他の特徴があっても bail-out を優先する。

## Auto-No（1 つでも該当で bail-out 確定）

### 1. 公開 API・関数シグネチャ変更と呼び出し側の不整合

- **条件**: 片側が関数のシグネチャ（引数・戻り値・例外型）を変更し、もう片方の変更がその新シグネチャに追従していない。
- **検出**: 片側の diff から変更された関数シグネチャ（`function` / `def` / `func` / `fn` / `interface` 等）を抽出し、他方の diff で呼び出し箇所を検索して整合を目視確認する。
- **理由**: 片側採用でもう一方の実装が確実に壊れる。

### 2. 両側が固有の変更をしており安全に統合できない（相互機能保持の破れ）

- **条件**: ours と theirs がそれぞれ別の機能や意味的変更を加えており、片側採用すると他方の変更が失われる。かつ安全に統合・移植できない（例: 同期化と非同期化の論理矛盾、別々の分岐・バリデーション・副作用の追加、結合順序や状態共有の副作用が読み切れない）。
- **検出**: 追加されたシンボル（関数・分岐・テスト・設定キー）だけでなく、**既存行の意味変更（定数・演算子・戻り値・条件式・エラーハンドリング・副作用）も含めて変更ハンク全体を比較**する。`return x * 3` を `return x * 2` に変えるようなシンボル追加を伴わない変更を取りこぼさない。片側採用で消える変更を列挙し、意図的な廃止と履歴から言えるか確認する。
- **厳格な例外運用**: 片側採用が許されるのは、捨てる側が「純粋なリネーム / フォーマット / 空白・コメントのみ / 採用側の完全な部分集合」で固有変更がないと**積極的に証明できる**場合のみに限る（Auto-OK パターン 2・3）。証明には、変更ハンク全体の diff 突き合わせで「捨てる側の各変更が 1 つ残らず採用側にも存在する」ことを確認する。「採用側の方が大きいから上位互換だろう」という規模ベースの推測は禁止する。1 つでも採用側にない固有変更があるか、網羅確認に確信が持てなければ本ルール（Auto-No）に戻して bail-out する。

### 3. security-critical なファイル

- **条件**: パスやファイル名に次のキーワードを含むファイルの両側変更。
  - `auth` / `authn` / `authz` / `oauth` / `jwt` / `session`
  - `crypto` / `cipher` / `hash` / `password`
  - `secret` / `credential` / `token` / `apikey` / `api_key`
  - `rbac` / `iam` / `permission` / `role`
  - `.env` / `.env.*` / `secrets/` / `vault/`
  - `cors` / `csrf` / `csp`
- **検出**: `git diff --name-only --diff-filter=U` の出力を上記キーワードで grep する。
- **理由**: 誤った自動解消は本番のセキュリティ事故に直結する。

### 4. DB マイグレーション系

- **条件**: 次のパスやファイルの両側変更。
  - `migrations/` / `db/migrations/` / `prisma/migrations/` / `alembic/versions/` / `db/migrate/`
  - `schema.rb` / `schema.prisma` / `schema.sql`
  - 日付プレフィックスを持つ `*.sql`
- **理由**: 適用順序や副作用を静的に判定できない。

### 5. 依存関係 manifest の両側変更

- **対象（manifest のみ）**:
  - JS/TS: `package.json`（`dependencies` / `devDependencies` / `peerDependencies`）
  - Python: `pyproject.toml`（`[project] dependencies` / `[tool.poetry] dependencies`）・`requirements*.txt`・`Pipfile`
  - Rust: `Cargo.toml`（`[dependencies]` / `[dev-dependencies]`）
  - Go: `go.mod` / Ruby: `Gemfile` / PHP: `composer.json` / Elixir: `mix.exs`
- **条件**: 同一ライブラリの異バージョン指定、片側削除と他方更新・利用追加の競合、または依存セクション重複領域の両側変更。
- **例外（Auto-OK）**: 両側がそれぞれ独立した別ライブラリを追加しただけの純粋な行追加は Auto-OK として統合し、対応する lockfile は Auto-Regenerate で再生成する。
- **注意**: lockfile 自体の両側変更は本ルールに含めず、Auto-Regenerate で扱う。

### 6. 生成物・バイナリ・1MB 超のファイル

- **条件**: 次のいずれかの両側変更。
  - ビルド成果物: `dist/` / `build/` / `out/` / `target/` / `.next/` / `coverage/`
  - スナップショット: `*.snap` / `__snapshots__/` / `*.golden`
  - バイナリ: `*.png` / `*.jpg` / `*.pdf` / `*.zip` / `*.tar.gz` / `*.so` / `*.dll` / `*.dylib` / `*.exe`
  - ファイルサイズ 1MB 超
- **検出**: パス名マッチと `git diff --stat` のサイズ確認。
- **理由**: 手動マージの対象外であり、元ソースを直して再生成すべき対象にあたる。

### 7. submodule の競合

- **条件**: `Subproject commit` 行が両側で異なる commit を指している（`<<<<<<< HEAD` の直後に `Subproject commit` が出現）。
- **理由**: 親リポジトリの意図に依存し、片側採用の安全性を検証できない。

### 8. deleted 系と modified の混在

- **条件**: `git status`（または `git status --porcelain=v2` の `u` レコード）で `deleted by us` / `deleted by them` / `both deleted` と、他ファイルの `both modified` が混在している。
- **理由**: 残すか消すかは機能廃止やリファクタ方針を伴い、観測事実だけで決められない。

### 9. 規模超過

- **条件**: コンフリクトファイル数が **10 以上**、または 1 ファイル内のコンフリクトハンク数が **8 以上**（`<<<<<<<` の出現回数や `git diff --check` で計測）。
- **理由**: 規模が増えるほど見落としリスクが累積するため、人間の確認が必須になる。

### 10. 作業ツリーの汚染

- **条件**: `git status --porcelain` でコンフリクト対象ファイル以外に未追跡（`??`）または未ステージ変更（`M ` / ` M`）がある。
- **理由**: 解消結果と既存変更の責任分離が困難になる。

### 11. 履歴から意図が読み取れない

- **条件**: `git log --oneline` で確認した両側のコミットメッセージが意図を表さない場合。空、単一動詞のみ（`WIP` / `wip` / `tmp` / `temp` / `fix` / `update` / `change` 等）、機械生成メッセージのみ（`Merge branch ...` や自動 PR の `Update X.Y.Z` 等）が該当する。
- **理由**: 意図不明のまま統合すると原作者の意図を損ねる。

### 12. 局所構文チェックの失敗

- **条件**: Phase 2 の局所検証（`tsc --noEmit <file>` / `python -m py_compile <file>` / `go vet <pkg>` / `cargo check -p <pkg>` 等）が非ゼロ終了した。
- **理由**: 構文すら通らない解消は明らかに誤りとなる。

## Auto-Regenerate（パッケージマネージャで再生成）

lockfile などの機械生成による依存解決ファイルは手動マージせず、次の前提条件を**すべて**満たすときに `Auto-Regenerate` へ分類する。1 つでも欠ければ `Auto-No` に降格して bail-out する。

- `references/lockfile-regeneration.md` の性質判定（機械生成性・対応 manifest 同居・ツール特定・再生成コマンド・frozen 検証手段）を満たす
- 対応 manifest が Auto-No に該当しない（変更なし、片側のみ変更、または Auto-OK で統合可能）
- パッケージマネージャが実行でき、ネットワークまたは既存キャッシュで依存解決が完結する

コード生成物・プロトコル定義出力・スナップショットなどその他の自動生成物は原則 `Auto-No` とする。リポジトリ内に明示的な再生成スクリプトがあり現実的なコストで実行できる場合のみ、個別に `Auto-Regenerate` 拡張対象として判断する。

## Auto-Risky（2 つ以上該当で bail-out）

単一該当なら慎重に進め、**2 つ以上該当したら bail-out** に倒す。

1. **1 ファイル内ハンク数 ≥ 4**: `<<<<<<<` の出現回数で計測する。
2. **同一行近傍の両側変更**: ours と theirs のハンクが 5 行以内で隣接している（`git diff --check` で行間隔を確認）。
3. **テストファイル**: パスに `test/` / `tests/` / `__tests__/` / `spec/` / `.test.` / `.spec.` / `_test.go` / `_spec.rb` を含む。
4. **公開エクスポート定義ファイル**: `index.ts` / `index.js` / `mod.rs` / `__init__.py` / `lib.rs` / `main.go`。
5. **CI/CD 設定**: `.github/workflows/` / `.gitlab-ci.yml` / `.circleci/` / `Jenkinsfile` / `Dockerfile` / `docker-compose*.yml` / `kubernetes/` / `helm/` の両側変更。

## Auto-OK（自動解消の典型パターン）

Phase 1 で次に該当し、Auto-No や複数 Auto-Risky に抵触しなければ Phase 2 へ進む。

1. **import / use 文のみ**: `import` / `from ... import` / `use` / `require` / `#include` のみで本体ロジック変更を含まない。両側を統合し、言語慣習に従って整列する。
2. **機械的な改名・フォーマット差分**: 一方がリネームやフォーマッタ由来（インデント・引用符・セミコロン）のみ。フォーマッタを正とする側を採用する。
3. **意味的変更と空白・コメントのみの競合**: 実コード変更側を採用する。
4. **ドキュメントの別セクション追記同士**: `*.md` や `docs/`、CHANGELOG で両側が独立セクションを追記し隣接行で衝突。文書の慣習（時系列・見出しレベル・辞書順）に沿って統合する。
5. **設定ファイルの別キー追加同士**: JSON / YAML / TOML で独立した別キーを追加して隣接衝突。両側を統合する（同一キーの異値は Auto-No）。

## 判定優先順位

1. Auto-No に 1 つでも該当 → 即 bail-out（他のルールは見ない）
2. Auto-Risky に 2 つ以上該当 → bail-out
3. Auto-Risky に 1 つだけ該当 → Auto-OK または Auto-Regenerate パターンに合致するか再確認する
4. Auto-Regenerate に該当し前提条件を満たす → 再生成と frozen 検証へ進む
5. Auto-OK に該当 → 自動解消へ進む

迷ったら一段安全側（bail-out 寄り）に倒す。
