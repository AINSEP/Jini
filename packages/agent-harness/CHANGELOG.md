## 0.7.65

- Add the Node coding-agent harness, with OpenCode and Pi engines. Both use request-scoped provider credentials, report tool results and usage, and use the existing delete approval flow. The daemon exposes a request-bound adapter for host BYOK handlers.

- The OpenCode packages are optional peers. To use OpenCode, add `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) to the app and import `createAgentHarness` from `@jini-ai/agent-harness/opencode`. The package root loads no engine: its `createAgentHarness` throws with the subpath to import.
