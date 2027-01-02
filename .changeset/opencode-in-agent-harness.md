---
"@jini-ai/agent-harness": minor
---

Install OpenCode with the harness.

- `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) are regular dependencies. Installing `@jini-ai/agent-harness` and importing `@jini-ai/agent-harness/opencode` is enough; remove them from the app unless it uses them itself. No install script has to run. Pi stays an optional peer.
- `createBundledOpenCode` is exported from `@jini-ai/agent-harness/opencode`. It takes `mcpServers`, `tools`, `approvalPolicy`, `env` and `openCodeBinaryPath`.
- Removed `@jini-ai/agent-harness/opencode/host` and its `createOpenCodeHarness`. Use `createAgentHarness` from `@jini-ai/agent-harness/opencode`, which loads the SDK itself.
- An OpenCode turn ends at the first provider error that a retry cannot fix, with the provider's message. Before, it retried for minutes when the account had no credit, or when the message of another refusal read like a busy provider.
- A turn whose last reply reached the model's output limit returns `{ reason: 'done', limit: 'maxOutputTokens' }`, in both engines.
