---
"@jini-ai/agent-runtime": minor
---

Close the provider root barrel with explicit consumer exports. Keep all five native
turn runners, provider-neutral turns, message/tool/event/options/result types,
catalogs, connection validation, OAuth, gateway and voice APIs. Remove accidentally
published request builders, frame reducers, mutable stream state, per-request
outcomes and tool-loop helpers from the package root. Their source exports remain
available to internal implementations and tests; no provider behavior is removed.
Keep the already-public `parseOpenAiSseData` and `processOpenAiStreamFrame`
compatibility exports until their policy is resolved, as the tarball contract requires.

This is a breaking surface correction within 0.x. Consumers of the removed names
must call `runAnthropicToolTurn`, `runOpenAiToolTurn`, `runAzureToolTurn`,
`runGoogleToolTurn`, `runOllamaToolTurn` or `runProviderToolTurn` and consume their
public event unions instead. See `packages/agent-runtime/docs/provider-public-surface.md`
for the retained contract and complete retired-symbol list. Existing package
subpaths remain available. No version or API baseline is rewritten by this change.
