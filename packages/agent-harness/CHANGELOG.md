## 0.7.70

- Prevent late saves from replacing a chat recreated after deletion.

- Offer an optional OpenCode package for own-key chat and expose the harness's native binary resolver.

- Connect vendor discovery to the execution and CMS model lists and omit declared non-chat outputs.

- Use host-supplied reasoning capabilities for compatible endpoints and let the endpoint decide when support is unknown.

- Explain unsupported reasoning effort before sending a model request in Pi and OpenCode.

- Expose paged vendor model discovery with optional metadata from models.dev. Live CLI pickers use their last successful discovery or the CLI default, preserving saved selections. Chat lists leave out models that are not for chat even when a listing does not say what a model is, and `isOpenAiChatModelId` is exported for that test. Catalog models are listed newest first with `releasedAt`. The shared models.dev copy refreshes after an hour and keeps the last good copy if that fails. `getModelInfo` reports no effort levels for a model that only takes a thinking budget, except Google's.

- Omit adaptive thinking for Anthropic models whose catalog entry lacks native effort levels.

- The OpenCode engine applies the session approval rules to every session.

- Preserve redacted OpenCode SDK retry details and distinguish interrupted streams.

- The shared secret shape covers more `sk-` key types. A new root key file and its folder are flushed to disk. The history secret scan considers every path a file's contents had. OpenCode's personal tool approval applies alongside the person's existing permission rules. An MCP server passed to the agent harness can be marked `hostGated` when the host asks about its tools itself.

- Allow hosts to limit OpenCode subagent tools while keeping the main session and the default tool set unchanged.

## 0.7.68

- Hosts can add approval cards on the direct harness path with `approvalPolicy`, and `hostConfirmation` for federated tools now gets the control names behind element references. Defaults are unchanged.

- A person can save a key for any provider OpenCode supports (the models.dev catalog, shipped as a snapshot), including providers that need several values. New `@jini-ai/core/provider-keys` for provider pickers, `opencodeProviderKeyTables` in `@jini-ai/agent-runtime/provider-env` for a fresher catalog, and a `providerKeys` option on the native runtime.

- Tool schemas sent to a model provider now always have a plain object root, so a tool with `oneOf`, `anyOf`, `allOf`, `enum`, `const` or `not` at the top level no longer fails the whole request. New `@jini-ai/core/provider-tool-schema`.

## 0.7.66

- Agent harness turns can keep one engine session per chat, carry images and text files, take step and cost limits, send the agent's questions to the host, ask before tools delete, pay, or send or post to other people, take the host's system prompt, and set a reasoning effort. Stopping a turn or disposing the agent also ends an OpenCode server that is still starting, and `env` sets that process's environment. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported by `@jini-ai/mcp`. `@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.

## 0.7.65

- Add the Node coding-agent harness, with OpenCode and Pi engines. Both use request-scoped provider credentials, report tool results and usage, and use the existing delete approval flow. The daemon exposes a request-bound adapter for host BYOK handlers.

- The OpenCode packages are optional peers. To use OpenCode, add `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) to the app and import `createAgentHarness` from `@jini-ai/agent-harness/opencode`. The package root loads no engine: its `createAgentHarness` throws with the subpath to import.
