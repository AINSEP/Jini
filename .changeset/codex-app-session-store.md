---
'@jini-ai/agent-runtime': patch
'@jini-ai/daemon': patch
'@jini-ai/server': patch
---

Use an app-owned Codex session store by default in persistent server hosts. Keep native auth and per-run MCP config, but scope rollouts and SQLite to the app and preserve indexed rollout paths across runs. Prune only old, unreferenced aliases within the app store. Respect the host's `CODEX_HOME` during staging, including in Full CLI mode. Set `NODE_DEBUG=jini-codex` to log time from spawn to the first parsed Codex event per run.

The store survives host binding decoration. Without a private store, staged runs use scratch rollouts and SQLite and do not expose or accept resume references.

If a profile inherits malformed TOML, startup fails with a message asking the user to fix `config.toml` without exposing its contents. Profiles with a separate native login select file-based credentials in the staged config only, with no duplicate command-line override.
