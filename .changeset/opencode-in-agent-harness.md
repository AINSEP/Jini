---
"@jini-ai/agent-harness": minor
---

Install OpenCode with the harness.

- `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) are regular dependencies. Installing `@jini-ai/agent-harness` and importing `@jini-ai/agent-harness/opencode` is enough; remove them from the app unless it uses them itself. No install script has to run. Pi stays an optional peer.
- `createBundledOpenCode` is exported from `@jini-ai/agent-harness/opencode`. It takes `mcpServers`, `tools`, `approvalPolicy`, `env` and `openCodeBinaryPath`.
- Removed `@jini-ai/agent-harness/opencode/host` and its `createOpenCodeHarness`. Use `createAgentHarness` from `@jini-ai/agent-harness/opencode`, which loads the SDK itself.
