---
"@jini-ai/daemon": patch
---

With `personalToolApproval` set, a Claude Code or Codex run that keeps no chat process (no chat,
Always on off, a full or failed chat process) takes a live session for that one turn, so it can ask
before personal tool calls. The process stops when the turn ends. If the session can not start, the
run goes one-shot and reports `personal_tool_approval_unsupported`. Without the option nothing
changes.
