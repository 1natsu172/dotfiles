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


def main() -> None:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        data = {}

    if data.get("hookEventName") == "PreToolUse":
        tool_name = (data.get("toolCall") or {}).get("name") or ""
        if tool_name == "ask_question":
            play_sound("question")
        sys.stdout.write(json.dumps({"decision": "allow"}))
    else:
        sys.stdout.write("{}")


if __name__ == "__main__":
    main()
