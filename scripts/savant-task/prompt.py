#!/usr/bin/env python3
"""Build the OpenCode prompt for a savant-task run. Stdlib only.

Reads TASK_B64 (task spec, base64 UTF-8), TASK_TITLE and TASK_MODE (new|fix) from the
environment and writes the prompt to the path given as argv[1] (default: stdout).
"""
import base64
import os
import sys

RULES = """Hard rules:
- Work only inside the current directory (a checkout of the repo). Read the repo's AGENTS.md / CLAUDE.md first and follow them.
- You are running in a cloud CI runner. Bash is allowed: run only the test files you touch (one or a few), never the whole suite or a whole-repo build. A typecheck of the ONE package you changed is fine.
- Fix the root cause in the owning layer. Add or update tests in the repo's existing style that would fail without the fix.
- No test cheating: never delete, skip or loosen a test or assertion, never add ignore/eslint-disable/ts-ignore comments, never lower thresholds or widen excludes, never drop a real feature to make something pass.
- No re-export shims or compatibility aliases. Keep functions small (complexity <= 11) and match local style.
- Never edit anything under .github/ (the workflow token cannot push workflow files).
- Never commit secrets, tokens or .env files. Never print environment variables.
- Do NOT run git commit, git push or change branches: the workflow commits and pushes your working-tree changes.
- Stay within the scope of the task. Do not refactor unrelated code.
- If the evidence in the task turns out to be wrong, or the fix needs an owner decision, change nothing and explain in your summary.
- End with a short final message: a first line title (<= 70 chars), what you changed and why, a `Root: <structural cause>` line, the tests you added or ran, and anything you could not verify."""

FIX_INTRO = (
    "Cloud CI failed on a previous draft of this branch. The task below is the CI failure log. "
    "Fix exactly those failures, caused by the change already on this branch. If a failure is "
    "unrelated to the branch's change (pre-existing), do not touch it and say so."
)


def build(task: str, title: str, mode: str) -> str:
    head = f"You are working on one task titled: {title}\n\n"
    if mode == "fix":
        return f"{head}{FIX_INTRO}\n\nCI failure log:\n{task}\n\n{RULES}\n"
    return f"{head}The task:\n{task}\n\n{RULES}\n"


def main() -> int:
    task = base64.b64decode(os.environ["TASK_B64"]).decode("utf-8")
    text = build(task, os.environ.get("TASK_TITLE", "savant task"), os.environ.get("TASK_MODE", "new"))
    if len(sys.argv) > 1:
        with open(sys.argv[1], "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
