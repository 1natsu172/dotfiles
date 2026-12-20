#!/usr/bin/env python3
"""Antigravity PostToolUse hook for missing parent .git read_file grants in worktrees.

When a sandboxed `run_command` fails with git's invalid-gitfile error, resolves the
parent repository's common `.git` directory on the host and appends a copy-pasteable
`read_file(...)` permission hint to the tool output without mutating any config file.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys

ERROR_MARKER = "fatal: gitfile does not point to a valid repository"
HINT_TAG = "[worktree-sandbox]"
GITFILE_PATH_RE = re.compile(
    r"fatal: gitfile does not point to a valid repository:\s*(.+)"
)


def extract_candidate_dirs(result: str, error: str, cwd: str) -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()

    def add(path: str) -> None:
        if path and path not in seen:
            seen.add(path)
            candidates.append(path)

    for text in (result, error):
        for match in GITFILE_PATH_RE.finditer(text):
            raw_path = match.group(1).strip().rstrip("\r").strip("\"'")
            if not raw_path:
                continue
            if not os.path.isabs(raw_path):
                if not cwd:
                    continue
                raw_path = os.path.normpath(os.path.join(cwd, raw_path))
            if os.path.basename(raw_path) == ".git" or os.path.isfile(raw_path):
                add(os.path.dirname(raw_path))
            else:
                add(raw_path)

    if cwd:
        add(cwd)

    return candidates


def resolve_parent_git_dir(candidate_dir: str) -> str | None:
    if not candidate_dir or not os.path.isdir(candidate_dir):
        return None

    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"

    proc = subprocess.run(
        [
            "git",
            "-C",
            candidate_dir,
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=3,
        env=env,
    )
    if proc.returncode != 0:
        return None

    lines = proc.stdout.splitlines()
    if len(lines) < 2:
        return None

    toplevel = lines[0].strip()
    common_dir = lines[1].strip()
    if not toplevel or not common_dir:
        return None

    if not os.path.isfile(os.path.join(toplevel, ".git")):
        return None

    real_common_dir = os.path.realpath(common_dir)
    if not os.path.isdir(real_common_dir):
        return None

    return real_common_dir


def handle_post_tool_use(data: dict) -> dict:
    event = data.get("hookEventName")
    if event and event != "PostToolUse":
        return {}

    raw_result = data.get("result")
    raw_error = data.get("error")
    result = raw_result if isinstance(raw_result, str) else ""
    error = raw_error if isinstance(raw_error, str) else ""

    if HINT_TAG in result:
        return {}

    if ERROR_MARKER not in result and ERROR_MARKER not in error:
        return {}

    raw_cwd = data.get("cwd")
    cwd = raw_cwd if isinstance(raw_cwd, str) else ""

    common_dir: str | None = None
    for candidate in extract_candidate_dirs(result, error, cwd):
        common_dir = resolve_parent_git_dir(candidate)
        if common_dir:
            break

    if not common_dir:
        return {}

    notice = (
        f"{HINT_TAG} Project Permissions (Allow) に以下を追加すると "
        "Sandbox 内（research サブエージェント含む）で read-only git が通ります:\n"
        f"read_file({common_dir})"
    )

    base = result if result else error
    if base.endswith("\n"):
        overwritten = f"{base}\n{notice}"
    elif base:
        overwritten = f"{base}\n\n{notice}"
    else:
        overwritten = notice

    return {"overwriteResult": overwritten}


def main() -> None:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
        out = handle_post_tool_use(data) if isinstance(data, dict) else {}
    except Exception:
        out = {}

    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
