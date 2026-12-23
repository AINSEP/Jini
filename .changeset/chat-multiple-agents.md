---
"@jini-ai/chat": minor
"@jini-ai/agent-runtime": minor
---

Chat settings can show "Use multiple agents", with an info tip, under "Agent behavior": pass
`ChatSettingsDialog` the optional `multipleAgents` port (`ChatMultipleAgentsPort`). The host saves the
value and applies it to a run with `resolveMultipleAgents({ on, supportsSubagents })`, which returns the
run's `nativeCapabilities.subagents` value and the guidance text to add.
