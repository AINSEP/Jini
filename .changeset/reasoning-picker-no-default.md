---
"@jini-ai/core": minor
"@jini-ai/agent-runtime": minor
"@jini-ai/chat": patch
"@jini-ai/ui": patch
"@jini-ai/daemon": patch
"@jini-ai/server": patch
"@jini-ai/cms": patch
"@jini-ai/admin": patch
---

The reasoning picker no longer offers "Default" or "Max" for local CLI agents (claude, codex, pi, codebuddy, grok-build). It offers Low, Medium, High and XHigh. The level the CLI uses when no flag is passed is preselected: Medium for Claude Code (the per-model default where Claude Code documents one, such as XHigh for Opus 4.7), the model's catalog default for Codex (Medium for most models), Medium for pi and CodeBuddy, and High for grok-build. Agent and model contracts carry the level in a new `defaultReasoning` field, which the daemon, server, CMS and admin projections forward. Arg builders now always pass an explicit level. A saved `default`, `max` or other legacy value maps to the preselected level instead of failing. The BYOK/API picker still shows "Default", because there it means the API provider's own default.
