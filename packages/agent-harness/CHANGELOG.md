## 0.7.71

- Apply the permission rules of the person's OpenCode configuration to every session.

  - A tool, command or edit the configuration denies is refused in the main agent too, as it already was in subagents. This covers global rules, rules for the `build` agent, patterns, and chats saved by an earlier release.
  - A one-word `permission` such as `"deny"` in one configuration file is kept when another file adds rules.
  - Nothing new is asked. Deletes still reach `deleteApproval`, also when the configuration allows them.

- Install OpenCode with the harness.

  - `@opencode-ai/sdk`, `@opencode-ai/plugin` and `opencode-ai` (all 1.19.6) are regular dependencies. Installing `@jini-ai/agent-harness` and importing `@jini-ai/agent-harness/opencode` is enough; remove them from the app unless it uses them itself. No install script has to run. Pi stays an optional peer.
  - `createBundledOpenCode` is exported from `@jini-ai/agent-harness/opencode`. It takes `mcpServers`, `tools`, `approvalPolicy`, `env` and `openCodeBinaryPath`.
  - Removed `@jini-ai/agent-harness/opencode/host` and its `createOpenCodeHarness`. Use `createAgentHarness` from `@jini-ai/agent-harness/opencode`, which loads the SDK itself.
  - An OpenCode turn ends at the first provider error that a retry cannot fix, with the provider's message. Before, it retried for minutes when the account had no credit, or when the message of another refusal read like a busy provider.
  - A turn whose last reply reached the model's output limit returns `{ reason: 'done', limit: 'maxOutputTokens' }`, in both engines.

- Settings routes: HTTP Kit and CMS now share one resume rule, error table, stream header set and protected-namespace check from `@jini-ai/core/settings`. HTTP Kit's live stream accepts `afterRevision`, sends `settings-resume`, treats an empty `Last-Event-ID` as no position, survives a brief poll failure, and takes an optional `writeFence`. CMS settings routes answer 503 while settings cannot start, and fixed sentences instead of an error's own text. Chat stores: every chat store now prepares messages the same way, through `@jini-ai/core/chat-storage`. The legacy SQLite store gains `createMessageEventAppender` for streamed replies, and the daemon's JSON and SQL conversation stores take the same preparation options as the chat stores. Stored schemas are unchanged and old rows still read. Markdown: chat and UI share one link rule from `@jini-ai/core/text` (UI still accepts `./` and `../`), and saved-memory previews open links in a new tab and keep table cells with backticked pipes whole. PDF and Word text: CMS and the file processor use the same PDF.js options and missing-package check. CMS reads Word files in the same worker, with the same size, time and memory limits, as the file processor. An app that bundles CMS must ship the `mammoth-text-worker.js` file beside the adapter. Spreadsheets: saving and exporting an XLSX file run the same checks as opening it. Validation rules over very large ranges are kept as ranges instead of being expanded cell by cell. Images: slide pictures, generated images and theme pictures take their type from the shared signature check, so GIF, WebP and AVIF are no longer labelled JPEG or PNG. Widgets: admin and CMS share the media editor rules from `@jini-ai/core/media-content-rules`. Agent harness: effort checks, model details and OpenCode setup share one cached model catalog. A run still continues when the catalog cannot be loaded.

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
