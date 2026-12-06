---
'@jini-ai/agent-runtime': patch
'@jini-ai/daemon': patch
---

Add an opt-in, app-owned Codex session store to native runtime bindings. Keep native auth and per-run MCP config, but scope rollouts and SQLite to the app and preserve indexed rollout paths across runs. Respect the host's `CODEX_HOME` during staging, including in Full CLI mode. Set `NODE_DEBUG=jini-codex` to log time from spawn to the first parsed Codex event per run.
