---
"@jini-ai/agent-harness": minor
"@jini-ai/agent-runtime": patch
"@jini-ai/core": patch
"@jini-ai/daemon": patch
"@jini-ai/platform": patch
---

Add the Node coding-agent harness with OpenCode as the default engine and Pi as an optional engine. Both use
request-scoped provider credentials, report tool results and usage, and use the existing delete approval flow. The daemon exposes a
request-bound adapter for host BYOK handlers.
