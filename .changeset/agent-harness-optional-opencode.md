---
"@jini-ai/agent-harness": minor
---

The OpenCode packages are now optional peers. To use OpenCode, add `@opencode-ai/sdk`,
`@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) to the app and import
`createAgentHarness` from `@jini-ai/agent-harness/opencode`. The package root no longer loads
an engine: its `createAgentHarness` throws with the subpath to import.

The previous entry-point contract was documented this way.

> The root installs and loads only the default engine. Use the Pi subpath for its opt-in peers.

Both engines now follow that opt-in model, so importing the shared entry point never requires either engine.
