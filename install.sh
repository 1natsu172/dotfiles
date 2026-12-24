#!/usr/bin/env bash
set -eo pipefail
shopt -s nullglob

SCRIPT_DIR="$(CDPATH="" cd "$(dirname "$0")" && pwd -P)"
DOT_DIRECTORY="${DOT_DIRECTORY:-${SCRIPT_DIR}}"
LINKS_ONLY=0
HAS_CONFLICT=0
HAS_ERROR=0

HOME_DIR="${HOME}"
while [[ "${HOME_DIR}" != "/" && "${HOME_DIR}" == */ ]]; do
	HOME_DIR="${HOME_DIR%/}"
done
if [[ -z "${HOME_DIR}" ]]; then
	echo "ERROR: HOME が設定されていません。" >&2
	exit 1
fi
HOME_PREFIX="${HOME_DIR%/}"

# ==============================================================================
# リンク構成の定義（管理対象の追加・削除はここだけ触る）
# ==============================================================================

# 1. ルート直下の丸ごと symlink から除外するもの
#    - リポジトリ管理用ファイル
#    - 実ディレクトリ運用（下の NESTED_LINKS で個別リンク）へ移行済みのディレクトリ
EXCLUDE_ROOT_LINKS=(
	".git"
	".github"
	".gitignore"
	".gitmodules"
	".DS_Store"
	".travis.yml"
	".direnv"
	".envrc"
	".mise"
	".vscode"
	# 実ディレクトリ運用へ移行済み（個別リンクは NESTED_LINKS に定義）
	".codex"
	# Phase 2 で追加予定: ".gemini"
	# Phase 3 で追加予定: ".claude"
)

# 2. ドットで始まらないがホーム直下へリンクするもの（存在する場合のみリンク）
EXTRA_ROOT_LINKS=(
	"Brewfile"
	"Brewfile.lock.json"
)

# 3. ホーム配下の「実ディレクトリ」の中に個別 symlink を張る対象（dotfiles からの相対パス）
#    設定と state/cache が同居するツールは、ディレクトリ丸ごとリンクせずここに書く。
#    親ディレクトリが存在しない場合は自動作成される。
NESTED_LINKS=(
	# Codex (Phase 1)
	".codex/AGENTS.md"
	# Antigravity (Phase 2 で有効化予定)
	# ".gemini/AGENTS.md"
	# ".gemini/config/hooks.json"
	# ".gemini/config/mcp_config.json"
	# ".gemini/config/rules"
	# Claude Code (Phase 3 で有効化予定)
	# ".claude/CLAUDE.md"
	# ".claude/settings.json"
	# ".claude/rules"
)

# ==============================================================================
# ヘルパー関数（bash 3.2 互換）
# ==============================================================================

usage() {
	cat <<'EOF'
Usage: install.sh [--links-only] [-h|--help]

Options:
  --links-only  symlink の作成・検証のみ実行（bin/ への chmod +x や sync-npmrc を実行しない）
  -h, --help    このヘルプを表示
EOF
}

color_echo() {
	local code="$1"
	local msg="$2"
	if [[ -t 1 ]] && command -v tput >/dev/null 2>&1; then
		echo "$(tput setaf "${code}")${msg}$(tput sgr0)"
	else
		echo "${msg}"
	fi
}

is_excluded_root() {
	local target="$1"
	local item
	if [[ ${#EXCLUDE_ROOT_LINKS[@]} -gt 0 ]]; then
		for item in "${EXCLUDE_ROOT_LINKS[@]}"; do
			if [[ "${item}" == "${target}" ]]; then
				return 0
			fi
		done
	fi
	return 1
}

# 配置先の親〜先祖ディレクトリ（$HOME 未満）に symlink や通常ファイルが残っていないか確認する。
# 旧「ディレクトリ丸ごと symlink」のまま個別リンクを張ると循環 symlink で本体を壊すため必須。
check_parent_ancestors() {
	local dir="$1"
	while [[ "${dir}" != "${HOME_DIR}" && "${dir}" != "/" && "${dir}" != "." ]]; do
		if [[ -L "${dir}" ]]; then
			echo "ERROR: 親ディレクトリが symlink のままです: ${dir}" >&2
			echo "       先に実ディレクトリへ移行してから再実行してください（循環 symlink 防止）" >&2
			HAS_ERROR=1
			return 1
		fi
		if [[ -e "${dir}" && ! -d "${dir}" ]]; then
			echo "WARN: 親パスにディレクトリ以外の実体が存在するためスキップしました: ${dir}" >&2
			echo "      確認後に退避/削除してから install.sh を再実行してください" >&2
			HAS_CONFLICT=1
			return 1
		fi
		dir="$(dirname "${dir}")"
	done
	return 0
}

link_safe() {
	local src="$1"
	local dest="$2"
	local check_ancestors="$3"

	if [[ ! -e "${src}" && ! -L "${src}" ]]; then
		echo "ERROR: リンク元が存在しません: ${src}" >&2
		HAS_ERROR=1
		return 0
	fi

	local parent
	parent="$(dirname "${dest}")"

	if [[ "${check_ancestors}" == "yes" ]]; then
		if ! check_parent_ancestors "${parent}"; then
			return 0
		fi
	fi

	if [[ -L "${dest}" ]]; then
		local current
		current="$(readlink "${dest}")"
		if [[ "${current}" == "${src}" ]]; then
			return 0
		fi
		ln -snfv "${src}" "${dest}"
		return 0
	fi

	if [[ -e "${dest}" ]]; then
		echo "WARN: 実体ファイル/ディレクトリが既に存在するためスキップしました: ${dest}" >&2
		echo "      確認後に退避/削除してから install.sh を再実行してください" >&2
		HAS_CONFLICT=1
		return 0
	fi

	mkdir -p "${parent}"
	ln -snv "${src}" "${dest}"
}

# ==============================================================================
# 引数解析
# ==============================================================================

while [[ $# -gt 0 ]]; do
	case "$1" in
	--links-only)
		LINKS_ONLY=1
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "ERROR: 不明なオプションです: $1" >&2
		usage >&2
		exit 2
		;;
	esac
	shift
done

# ==============================================================================
# メイン処理
# ==============================================================================

CDPATH="" cd "${DOT_DIRECTORY}"
DOT_DIRECTORY="$(pwd -P)"

# 1. ルート直下のドットファイル（除外対象を除く）
for f in .??*; do
	if is_excluded_root "${f}"; then
		continue
	fi
	link_safe "${DOT_DIRECTORY}/${f}" "${HOME_PREFIX}/${f}" "no"
done

# 2. ドットで始まらないルート直下のリンク対象（存在する場合のみ）
if [[ ${#EXTRA_ROOT_LINKS[@]} -gt 0 ]]; then
	for f in "${EXTRA_ROOT_LINKS[@]}"; do
		if [[ -e "${DOT_DIRECTORY}/${f}" || -L "${DOT_DIRECTORY}/${f}" ]]; then
			link_safe "${DOT_DIRECTORY}/${f}" "${HOME_PREFIX}/${f}" "no"
		fi
	done
fi

# 3. 実ディレクトリ配下の個別 symlink
if [[ ${#NESTED_LINKS[@]} -gt 0 ]]; then
	for rel in "${NESTED_LINKS[@]}"; do
		link_safe "${DOT_DIRECTORY}/${rel}" "${HOME_PREFIX}/${rel}" "yes"
	done
fi

if [[ "${HAS_ERROR}" -ne 0 || "${HAS_CONFLICT}" -ne 0 ]]; then
	echo "ERROR: リンク展開でエラーまたは競合が発生しました。上記の出力を確認してください。" >&2
	exit 1
fi

if [[ "${LINKS_ONLY}" -eq 1 ]]; then
	color_echo 2 "Deploy dotfiles links complete!. ✔︎"
	exit 0
fi

# Make bin scripts (files starting with a shebang) executable
if [[ -d "${DOT_DIRECTORY}/bin" ]]; then
	while IFS= read -r -d '' f; do
		if [[ "$(head -c 2 -- "${f}")" == "#!" ]]; then
			chmod +x "${f}"
		fi
	done < <(find "${DOT_DIRECTORY}/bin" -type f -print0)
	color_echo 3 "Made bin scripts executable"
fi

# Reuse existing credentials. A fresh machine can use the anonymous registry.
if "${DOT_DIRECTORY}/bin/sync-npmrc"; then
	color_echo 3 "Synced ~/.npmrc"
else
	echo "Failed to sync ~/.npmrc" >&2
	exit 1
fi

color_echo 2 "Deploy dotfiles complete!. ✔︎"
