## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

## 0.7.65

- Add the Node coding-agent harness, with OpenCode and Pi engines. Both use request-scoped provider credentials, report tool results and usage, and use the existing delete approval flow. The daemon exposes a request-bound adapter for host BYOK handlers.

- The OpenCode packages are optional peers. To use OpenCode, add `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) to the app and import `createAgentHarness` from `@jini-ai/agent-harness/opencode`. The package root loads no engine: its `createAgentHarness` throws with the subpath to import.
