---
"@jini-ai/agent-harness": minor
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/mcp": patch
"@jini-ai/agent-runtime": minor
---

Agent harness turns can keep one engine session per chat, carry images and text files, take step
and cost limits, send the agent's questions to the host, ask before tools delete or pay, and set a
reasoning effort. `listModels` and `getModelInfo` describe models before an agent exists. The BYOK
turn accepts the new fields. `AskChoiceQuestion` now lives in `@jini-ai/core` and is still exported
by `@jini-ai/mcp`.

`@jini-ai/agent-runtime/harness-hooks` also exports `listProviderModels`.
