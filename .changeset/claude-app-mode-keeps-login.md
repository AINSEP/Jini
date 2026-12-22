---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Keep Claude signed in and its saved sessions resumable when personal settings are off. App mode now relies on strict MCP configuration and `--setting-sources project,local` instead of a temporary `CLAUDE_CONFIG_DIR`, and warns when an older CLI lacks that flag. Claude's personal auto memory stays off in this mode.
