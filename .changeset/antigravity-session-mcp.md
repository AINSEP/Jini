---
"@jini-ai/core": patch
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
---

Antigravity (`agy`) now gets the host's tool server with each ACP session (`externalMcpInjection: 'acp-merge'`), so each run gets its own tool server settings and `agy`'s own environment no longer carries them.

- No global connector entry is needed. An entry left by an earlier `mcp install antigravity` starts without a run id and exits.
- A run still needs personal-setup approval (`nativeCapabilities.userMcp`), because the permission rule `mcp(<server name>/*)` is still written to `agy`'s settings file. `hostTools.requiresPersonalSetup` stays `true`; `hostTools.delivery` is now `'acp-merge'`.
- The session server takes the host's `mcpServerName`, matching that rule.
- The server is started with the command, arguments and environment in `mcpJsonInjection`. A host that put a switch only in the global entry's launch (for example `ELECTRON_RUN_AS_NODE`) must put it in `mcpJsonInjection.env`.

Adds the optional definition field `mcpPersonalSettings`.
