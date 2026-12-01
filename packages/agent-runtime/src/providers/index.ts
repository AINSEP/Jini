/**
 * @module providers
 *
 * Generic LLM-provider integration material ported from OD's
 * `apps/daemon/src/integrations/` (13 files). See `archived provenance ledger` for the
 * full per-file provenance and the MIXED-classification split: OD's own
 * AMR/vela provider adapter (`vela*.ts`, 4 files) is a specific provider's
 * own daemon-coupled implementation, not generic material, and was left
 * unported.
 *
 * `sse-decode.ts` / `anthropic-messages.ts` / `openai-chat.ts` (2026-07-21),
 * and `google-messages.ts` / `azure-chat.ts` / `ollama-chat.ts`
 * (2026-07-22), are the one exception to "ported": built fresh against
 * each provider's real public API docs rather than lifted from OD's
 * `chat.ts` (this task did not have direct access to that file for the
 * 2026-07-21 pass; the 2026-07-22 pass did read the real OD source for
 * Azure's api-version default — see `azure-chat.ts`'s header) — see each
 * module's own header and `archived provenance ledger`'s dated sections for the full
 * rationale.
 */

// Named exports keep source-level test seams private when provider implementations grow.
export {
  usesMaxCompletionTokens,
  buildOpenAIChatTokenParam,
  buildLegacyMaxTokensParam,
  buildMaxCompletionTokensParam,
  isUnsupportedMaxTokensError,
} from './token-params.js';
export {
  googleGenerativeLanguageBaseUrl,
  normalizeGoogleModelId,
  googleModelPathSegment,
  googleGenerateContentUrl,
  googleStreamGenerateContentUrl,
  googleProviderModelsUrl,
} from './google.js';
export {
  AIHUBMIX_APP_CODE,
  AIHUBMIX_DEFAULT_BASE_URL,
  aihubmixHeaders,
  aihubmixAppCodeHeader,
  classifyAIHubMixModel,
  aihubmixOriginFromBase,
  aihubmixGeminiImageUrl,
  aihubmixGeminiImageBytes,
  aihubmixWireModel,
  aihubmixVideoSeconds,
  aihubmixCatalogUrl,
  parseAIHubMixCatalog,
  AIHUBMIX_IMAGE_ASPECT_TO_SIZE,
} from './aihubmix.js';
export type {
  AIHubMixProtocol,
  AIHubMixGeminiImageRequest,
  AIHubMixCatalogType,
  AIHubMixCatalogModel,
  ParseAIHubMixCatalogOptions,
} from './aihubmix.js';
export {
  validateBaseUrl,
  validateBaseUrlResolved,
  pinnedFetch,
  defaultDnsLookup,
} from './connection-guard.js';
export type {
  BaseUrlValidationResult,
  PinnedFetchInit,
  PinnedFetchResponse,
  PinnedFetch,
} from './connection-guard.js';
export { listProviderModels } from './model-catalog.js';
export type { ProviderModelsInput } from './model-catalog.js';
export { testProviderConnection } from './connection-test.js';
export type {
  SupportedConnectionTestProtocol,
  ProviderConnectionTestRequest,
  ProviderConnectionTestInput,
  ConnectionTestResponse,
} from './connection-test.js';
export {
  parseSseJsonRecord,
  decodeSseFrames,
  decodeSseStream,
  parseSseRecord,
} from './sse-decode.js';
export type {
  DecodedSseEvent,
  DecodedSseFrame,
  SseFramingOptions,
} from './sse-decode.js';
export { runAnthropicToolTurn } from './anthropic-messages.js';
export type {
  AnthropicTextBlockParam,
  AnthropicToolUseBlockParam,
  AnthropicBase64ImageSource,
  AnthropicUrlImageSource,
  AnthropicImageBlockParam,
  AnthropicToolResultContentBlock,
  AnthropicToolResultBlockParam,
  AnthropicContentBlockParam,
  AnthropicMessageParam,
  AnthropicToolDef,
  AnthropicToolCall,
  AnthropicToolResult,
  AnthropicToolExecutor,
  AnthropicTurnEndReason,
  AnthropicTurnEvent,
  AnthropicTurnOptions,
  AnthropicTurnResult,
} from './anthropic-messages.js';
export type {
  OpenAiFunctionToolDef,
  OpenAiToolCallParam,
  OpenAiTextPart,
  OpenAiImageUrlPart,
  OpenAiContentPart,
  OpenAiMessageParam,
  OpenAiToolCall,
  OpenAiToolResult,
  OpenAiToolExecutor,
  OpenAiTurnEndReason,
  OpenAiTurnEvent,
  OpenAiTurnOptions,
  OpenAiTurnResult,
} from './openai-chat-types.js';
export {
  DEFAULT_OPENAI_MAX_TOKENS,
  runOpenAiToolTurn,
} from './openai-chat.js';
// Already-public helpers retained until their compatibility policy is resolved.
export { parseOpenAiSseData } from './openai-chat-stream.js';
export { processOpenAiStreamFrame } from './openai-chat-request.js';
export { runGoogleToolTurn } from './google-messages.js';
export type {
  GoogleTextPart,
  GoogleInlineDataPart,
  GoogleFunctionCallPart,
  GoogleFunctionResponsePart,
  GooglePart,
  GoogleToolResultPart,
  GoogleContent,
  GoogleFunctionDeclaration,
  GoogleToolDef,
  GoogleToolCall,
  GoogleToolResult,
  GoogleToolExecutor,
  GoogleTurnEndReason,
  GoogleTurnEvent,
  GoogleTurnOptions,
  GoogleTurnResult,
} from './google-messages.js';
export { runAzureToolTurn } from './azure-chat.js';
export type {
  AzureFunctionToolDef,
  AzureToolCallParam,
  AzureTextPart,
  AzureImageUrlPart,
  AzureContentPart,
  AzureMessageParam,
  AzureToolCall,
  AzureToolResult,
  AzureToolExecutor,
  AzureTurnEndReason,
  AzureTurnEvent,
  AzureTurnOptions,
  AzureTurnResult,
} from './azure-chat.js';
export { runOllamaToolTurn } from './ollama-chat.js';
export type {
  OllamaFunctionToolDef,
  OllamaToolCallParam,
  OllamaMessageParam,
  OllamaToolCall,
  OllamaToolResult,
  OllamaToolExecutor,
  OllamaTurnEndReason,
  OllamaTurnEvent,
  OllamaTurnOptions,
  OllamaTurnResult,
} from './ollama-chat.js';
export {
  ElevenLabsCredentialMissingError,
  createElevenLabsVoiceClient,
} from './elevenlabs.js';
export type {
  ElevenLabsVoiceOption,
  ElevenLabsCredentials,
  ElevenLabsCredentialResolver,
  ElevenLabsVoiceClientOptions,
  ElevenLabsVoiceListRequired,
  ElevenLabsVoiceListOptions,
  ElevenLabsVoiceClient,
} from './elevenlabs.js';
export {
  generateCodeVerifier,
  deriveCodeChallenge,
  generateState,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  refreshAccessToken,
  PendingAuthCache,
} from './pkce.js';
export type {
  AuthorizationServerMetadata,
  OAuthTokenResponse,
  PendingAuthState,
  AuthorizeUrlInput,
  ExchangeCodeInput,
  RefreshTokenInput,
} from './pkce.js';
export {
  beginOAuthPkce,
  completeOAuthPkce,
  refreshOAuthPkceToken,
} from './oauth-provider.js';
export type {
  OAuthPkceProviderConfig,
  BeginOAuthPkceInput,
  BeginOAuthPkceResult,
  CompleteOAuthPkceInput,
  RefreshOAuthPkceInput,
} from './oauth-provider.js';
export { startOAuthCallbackListener } from './oauth-callback-server.js';
export type {
  OAuthCallbackOutcome,
  StartOAuthCallbackListenerInput,
  OAuthCallbackListener,
} from './oauth-callback-server.js';
export {
  sanitizeOAuthTokenFile,
  readOAuthTokenFile,
  getStoredOAuthToken,
  setStoredOAuthToken,
  clearStoredOAuthToken,
  isOAuthTokenExpired,
} from './oauth-tokens.js';
export type {
  StoredOAuthToken,
  OAuthTokenFile,
} from './oauth-tokens.js';
export { resolveOAuthBearer } from './oauth-credentials.js';
export type { ResolvedOAuthCredential } from './oauth-credentials.js';
export {
  providerTurnAdapters,
  resolveProviderProtocol,
  ProviderToolProjectionError,
  runProviderToolTurn,
  compileOperationSchema,
  googleParametersOf,
  sanitizeGoogleSchema,
  findNumericEnumPaths,
  coerceNumericEnumStringsToNumbers,
} from './tool-turn.js';
export type {
  CompiledOperationSchema,
  OperationSchemaFallbackReason,
  ProviderTurnAdapters,
  ProviderToolDescriptor,
  ProviderChatMessage,
  ProviderTurnEvent,
  ProviderToolCall,
  ProviderToolResult,
  ProviderToolExecutor,
  ProviderUnexposedToolCall,
  ProviderToolRefusal,
  ProviderUnexposedToolCallHandler,
  ProviderToolTurnInput,
  ProviderToolTurnResult,
  ProviderToolTurnOptions,
  ProviderToolSnapshotOptions,
  ProviderSchemaFallback,
  ProviderProtocol,
} from './tool-turn.js';
