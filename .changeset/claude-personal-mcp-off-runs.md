---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Claude Code runs again when personal MCP is turned off. Its definition now claims per-run MCP isolation (verified on Claude Code 2.1.341), and the planner, the argument builder and the daemon's MCP config stagers all read one shared predicate, `personalMcpExplicitlyOff`. Unset personal MCP still inherits and asks for consent.
