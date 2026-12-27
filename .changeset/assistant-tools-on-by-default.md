---
"@jini-ai/daemon": minor
---

Runs that say nothing about permissions now get all their tools: `AgentExecutor` defaults to
`permissionMode: 'bypass'` with full CLI access. Pass `permissionMode: 'restricted'` or
`cliParity: false` to limit a run. Turning built-in tools off still applies, and approval cards
still ask.
