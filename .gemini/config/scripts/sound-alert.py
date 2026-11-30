#!/usr/bin/env python3
"""Antigravity lifecycle hook for playing macOS sounds via afplay.

Plays sounds directly through afplay so they work independently of
macOS Focus / Do Not Disturb mode.
"""

import json
import os
import subprocess
import sys

SOUNDS = {
    "question": "/System/Library/Sounds/Glass.aiff",  # ask_question
    "approval": "/System/Library/Sounds/Ping.aiff",   # likely permission prompt
}

FILE_WRITE_TOOLS = {
    "write_file",
    "edit_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
    "delete_file",
}


def play_sound(kind: str) -> None:
    path = SOUNDS.get(kind)
    if not path or not os.path.exists(path):
        return
    try:
        subprocess.Popen(
            ["afplay", path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        pass


def is_outside_allowed_roots(target_path: str, data: dict) -> bool:
    if not target_path:
        return False
    resolved = os.path.realpath(os.path.expanduser(target_path))

    allowed_roots = list(data.get("workspacePaths") or [])
    allowed_roots.extend(["/tmp", "/private/tmp"])
    artifact_dir = data.get("artifactDirectoryPath")
    if artifact_dir:
        allowed_roots.append(artifact_dir)

    for root in allowed_roots:
        if not root:
            continue
        root_resolved = os.path.realpath(os.path.expanduser(root))
        try:
            if os.path.commonpath([resolved, root_resolved]) == root_resolved:
                return False
        except ValueError:
            continue
    return True


def handle_pre_tool_use(data: dict) -> dict:
    tool_call = data.get("toolCall") or {}
    name = tool_call.get("name") or ""
    args = tool_call.get("args") or {}

    if name == "ask_question":
        play_sound("question")
    elif name == "run_command" and args.get("BypassSandbox") is True:
        play_sound("approval")
    elif name in FILE_WRITE_TOOLS:
        target = (
            args.get("Path")
            or args.get("TargetFile")
            or args.get("AbsolutePath")
            or ""
        )
        if is_outside_allowed_roots(target, data):
            play_sound("approval")

    # "allow" delegates to Antigravity's default permission policy
    return {"decision": "allow"}


def main() -> None:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        data = {}

    if data.get("hookEventName") == "PreToolUse":
        out = handle_pre_tool_use(data)
    else:
        out = {}

    sys.stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()
