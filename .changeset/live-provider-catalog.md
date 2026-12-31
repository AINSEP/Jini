---
"@jini-ai/agent-runtime": minor
"@jini-ai/agent-harness": minor
---

Expose paged vendor model discovery with optional metadata from models.dev.
Live CLI pickers use their last successful discovery or the CLI default, preserving saved selections.
Chat lists leave out models that are not for chat even when a listing does not say what a model is, and
`isOpenAiChatModelId` is exported for that test. Catalog models are listed newest first with `releasedAt`.
The shared models.dev copy refreshes after an hour and keeps the last good copy if that fails.
`getModelInfo` reports no effort levels for a model that only takes a thinking budget, except Google's.
