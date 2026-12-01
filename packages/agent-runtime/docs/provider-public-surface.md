# Provider public surface (0.x migration)

The package root retains the five native turn runners (`runAnthropicToolTurn`,
`runOpenAiToolTurn`, `runAzureToolTurn`, `runGoogleToolTurn`, `runOllamaToolTurn`)
and the provider-neutral `runProviderToolTurn` / `providerTurnAdapters` /
`resolveProviderProtocol` APIs. Native message, content, tool definition, tool
executor, event, turn options and turn result types remain available by name.
`DEFAULT_OPENAI_MAX_TOKENS` remains available too.

Catalog discovery, connection validation and pinned transport, token parameters,
Google URL helpers, AIHubMix, voice clients, OAuth persistence and PKCE retain
all existing public exports. The decoder and provider-neutral tool-turn subpaths
retain their existing APIs, including schema helpers and fallback types.

`parseOpenAiSseData` and `processOpenAiStreamFrame` remain public compatibility
exports until their compatibility policy is resolved. Both are required by the
published tarball contract and the installed consumer contract.

The root no longer exports the following 81 implementation details. They were
exposed by broad provider barrels, including helpers whose source export exists
only so focused tests can construct stream state. Internal source exports and
provider behavior are preserved. No replacement deep-import package paths are
introduced.

Hosts should call a native turn runner or `runProviderToolTurn` and read its
public event union instead of driving individual request/frame/loop stages.
Use the corresponding `*TurnOptions`, `*TurnEvent` and `*TurnResult` types at
that boundary. `OpenAiCompatibleRequestInit` and per-request outcome/state types
have no public replacement: they describe intermediate implementation steps.
Consumers relying on one of these names must migrate before adopting this
0.x minor release.

- `AnthropicBlockState`
- `AnthropicStreamState`
- `AzureToolExecutionOutcome`
- `GoogleFrameOutcome`
- `GoogleStreamState`
- `GoogleToolExecutionOutcome`
- `OllamaStreamState`
- `OpenAiCompatibleRequestInit`
- `OpenAiCompatibleRequestOutcome`
- `OpenAiFrameResult`
- `OpenAiStreamState`
- `OpenAiToolExecutionOutcome`
- `PendingToolCall`
- `SanitizedOpenAiToolResult`
- `SingleRequestOutcome`
- `SplitOpenAiToolResultContent`
- `StrictToolRetryState`
- `accumulateOpenAiToolCallDelta`
- `anthropicFrameKind`
- `anthropicHeaders`
- `anthropicLoopExitReason`
- `anthropicRequestBody`
- `anthropicRequestUrl`
- `applyGoogleUsage`
- `applyOpenAiStreamUsage`
- `azureLoopExitReason`
- `buildAnthropicAssistantContent`
- `buildAzureAssistantToolCalls`
- `buildAzureToolExchangeMessages`
- `buildGoogleAssistantParts`
- `buildOllamaAssistantToolCalls`
- `buildOpenAiAssistantToolCallMessage`
- `buildOpenAiToolExchangeMessages`
- `createStrictToolRetry`
- `executeAnthropicToolCalls`
- `executeAzureToolCalls`
- `executeGoogleToolCalls`
- `executeOllamaToolCalls`
- `executeOpenAiToolCalls`
- `extractAnthropicErrorDetail`
- `extractOpenAiErrorDetail`
- `firstOpenAiChoice`
- `googleLoopExitReason`
- `guardToolResult`
- `handleAnthropicErrorFrame`
- `handleAnthropicInputJsonDelta`
- `handleAnthropicTextDelta`
- `handleContentBlockDelta`
- `handleContentBlockStart`
- `handleContentBlockStop`
- `handleGoogleBlockedPrompt`
- `handleGoogleFunctionCallPart`
- `handleGoogleTextPart`
- `handleMessageDelta`
- `handleOllamaTextContent`
- `handleOllamaToolCallsField`
- `handleOpenAiChoiceDelta`
- `handleOpenAiTextContentDelta`
- `invalidOpenAiContentPartReason`
- `invalidToolResultContentBlockReason`
- `newPendingOpenAiToolCall`
- `ollamaLoopExitReason`
- `openAiHeaders`
- `openAiLoopExitReason`
- `openAiRequestBody`
- `openAiRequestUrl`
- `parseAccumulatedToolInputJson`
- `parseAnthropicSseData`
- `parseNdjsonLine`
- `parseNdjsonLines`
- `parseOllamaToolCallArguments`
- `processGoogleFrame`
- `processGoogleRawPart`
- `processOllamaLine`
- `refreshOpenAiTools`
- `resolveOllamaToolCall`
- `resolveOpenAiToolCalls`
- `runOpenAiCompatibleRequest`
- `sanitizeOpenAiToolResult`
- `splitNdjsonLines`
- `splitOpenAiToolResultContent`

The portable contract in `scripts/testing/provider-public-surface.json` requires
71 runtime exports and 128 types. It forbids all retired names plus the already
private `emitPendingOpenAiToolUseEvents` helper. Source contract tests check both
the provider barrel and package root. `pnpm canary:packed-consumer` repeats the
checks against installed declarations and plain Node JavaScript, then completes
its existing injected-transport tool turn. This prevents stale build output from
passing merely because the source barrel is correct.
