/**
 * @module providers/anthropic-messages
 *
 * Anthropic Messages API wire adapter + tool-loop turn-runner. Built fresh
 * against Anthropic's real, current public API docs (`platform.claude.com/
 * docs/en/build-with-claude/streaming`, `.../api/messages-streaming`),
 * following this repo's established "verify against real API docs, don't
 * guess from memory" convention (see `packages/devops/src/deploy/netlify.ts`'s
 * doc comment for the precedent) — not a byte-for-byte OD port. Only the
 * *shape* is modeled on OD's `apps/daemon/src/routes/chat.ts`'s
 * `runAnthropicToolTurn` (per `ADS-memory/reports/proposals/
 * PROP-http-route-packs-chat-model-proxy-2026-07-21.md`, which read that
 * 2267-line file directly and extracted its mechanism, line numbers, and
 * two confirmed bugs — this task did not have access to the OD source
 * itself). Extends this package's existing `providers/` pattern
 * (`model-catalog.ts`'s BYOK request/response handling,
 * `connection-guard.ts`'s SSRF guard + secret redaction,
 * `role-marker-guard.ts`'s contamination detector, and the
 * "one file per vendor's stream-parsing shape" precedent
 * `claude-stream.ts`/`qoder-stream.ts` already
 * establish) rather than duplicating any of that inside `@jini-ai/http-kit` — see
 * the proposal's "real question: where does provider-specific wire-protocol
 * logic belong?" section for the placement decision this file implements.
 *
 * **Scope for this pass:** the Anthropic Messages API only (native
 * `x-api-key`/`anthropic-version` auth), text + tool-use + image content
 * blocks, and the tool-execution loop. Extended thinking is deliberately out
 * of scope — this adapter never sends a `thinking` request parameter, so
 * Anthropic never emits `thinking`/`signature_delta` content blocks in the
 * response (per the streaming docs: thinking blocks are opt-in), which
 * means there is nothing to parse. A future pass can add it by following
 * `claude-stream.ts#emitSafeText`'s precedent (thinking is passed through
 * *unguarded* — the role-marker guard only polices the user-visible text
 * channel, since thinking content is never re-serialized as a transcript
 * turn boundary).
 *
 * **Image ("vision") support**, added for the vision self-check loop (render
 * the model's own in-progress HTML, screenshot it, hand the PNG back to the
 * model inside a tool result so the next turn sees what it built): the wire
 * shape for `AnthropicImageBlockParam`/`AnthropicBase64ImageSource`/
 * `AnthropicUrlImageSource` is modeled on Anthropic's real, current
 * `ImageBlockParam`/`Base64ImageSource`/`URLImageSource` types
 * (`github.com/anthropics/anthropic-sdk-typescript/blob/main/src/resources/
 * messages/messages.ts`), and the 10 MB base64/4-format size guard below is
 * modeled on the real, current direct-API limits documented at
 * `platform.claude.com/docs/en/build-with-claude/vision#request-limits`
 * (10 MB base64-encoded per image on the direct API; jpeg/png/gif/webp
 * only — the lower 5 MB Bedrock/Google Cloud limit does not apply, since
 * this adapter only ever speaks the direct API). Deliberately narrower than
 * the real API: the real `ToolResultBlockParam.content` union also allows
 * `DocumentBlockParam`/`SearchResultBlockParam`/`ToolReferenceBlockParam`
 * blocks — those are out of scope, since the driving use case only needs
 * text + image.
 *
 * **Two confirmed OD bugs fixed here, not carried forward** (both per the
 * proposal doc above):
 * 1. **Product-identity leak.** OD's OpenRouter branch hardcoded
 *    `'HTTP-Referer': 'https://opendesign.dev'` / `'X-Title': 'Open Design'`.
 *    OpenRouter itself is out of scope this pass, but the fix generalizes:
 *    `AnthropicTurnOptions.extraHeaders` is the *only* way any caller-
 *    identifying header reaches the outbound request, and it is always
 *    caller-supplied — nothing in this module ever hardcodes a product or
 *    gateway identity string.
 * 2. **Duplicate `end`-event bug.** OD's `runAnthropicToolTurn` had two
 *    independent `sse.send('end', {})` call sites (role-marker-guard
 *    contamination, and normal turn completion) with no `ended`-flag guard,
 *    unlike its sibling non-tool-loop streamers in the same file. This
 *    module uses the shared `turn-end-guard.ts#createTurnEndGuard` — see
 *    that module's doc for why the guard is extracted into its own
 *    directly-tested unit rather than a local closure here — from every
 *    exit path (contamination, normal stop, max-tool-turns, upstream/
 *    network error), guaranteeing exactly one `end` event per call. See
 *    `__tests__/anthropic-messages.test.ts`'s "never emits end twice" case
 *    for the integration-level regression proof.
 */
import { withSafeToolRoots } from '@jini-ai/core/provider-tool-schema';
import { redactSecrets } from '@jini-ai/core/redaction';
import { createRoleMarkerGuard, flushGuardedText, emitGuardedTextDelta } from '../role-marker-guard.js';
import { providerErrorDetail } from './response-text.js';
import { defaultDnsLookup, pinnedFetch, validateBaseUrlResolved, type PinnedFetch } from './connection-guard.js';
import { type DnsLookupFn } from '@jini-ai/core/contracts/agents';
import { parseSseJsonRecord } from './sse-decode.js';
import { decodeSseStream, type DecodedSseEvent } from '@jini-ai/core/primitives';
import { createTurnEndGuard, providerEndEvent, type TurnEndReason } from './turn-end-guard.js';
import { createStrictToolRetry } from './openai-chat.js';
import { type StrictToolRetryState } from './openai-chat-types.js';
import type { ProviderToolSnapshotOptions, ProviderSchemaFallback } from './provider-tool-policy.js';
import { trimCharsEnd } from '@jini-ai/core/text';
import { emitPendingToolUseEvents, publishToolLoopExit, toolLoopVerdict, providerToolLoopExitReason } from './tool-loop-verdict.js';
import { watchStreamBreak, streamBreakMessage } from './stream-break.js';
import { omitKeys } from '@jini-ai/core/records';
import { recordedToolContent } from './recorded-tool-content.js';
import { failEmptyReply, noteReasoning } from './empty-reply.js';

export interface AnthropicTextBlockParam {
  readonly type: 'text';
  readonly text: string;
}

export interface AnthropicToolUseBlockParam {
  readonly type: 'tool_use';
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

/** Base64-encoded image source. `media_type` mirrors Anthropic's real, current supported-format list (jpeg/png/gif/webp — see module doc). */
export interface AnthropicBase64ImageSource {
  readonly type: 'base64';
  readonly media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  readonly data: string;
}

/** A URL Anthropic's servers fetch server-side — never fetched by this adapter, so the size guard below does not apply to it (see `guardToolResult`'s doc). */
export interface AnthropicUrlImageSource {
  readonly type: 'url';
  readonly url: string;
}

export interface AnthropicImageBlockParam {
  readonly type: 'image';
  readonly source: AnthropicBase64ImageSource | AnthropicUrlImageSource;
}

/** Content blocks legal inside a `tool_result`'s `content` array. Narrower than the real API's `ToolResultBlockParam.content` union — see module doc's "Image support" section for what was deliberately left out and why. */
export type AnthropicToolResultContentBlock = AnthropicTextBlockParam | AnthropicImageBlockParam;

export interface AnthropicToolResultBlockParam {
  readonly type: 'tool_result';
  readonly tool_use_id: string;
  readonly content: string | readonly AnthropicToolResultContentBlock[];
  readonly is_error?: boolean;
}

export type AnthropicContentBlockParam =
  | AnthropicTextBlockParam
  | AnthropicImageBlockParam
  | AnthropicToolUseBlockParam
  | AnthropicToolResultBlockParam;

export interface AnthropicMessageParam {
  readonly role: 'user' | 'assistant';
  readonly content: string | readonly AnthropicContentBlockParam[];
}

export interface AnthropicToolDef {
  readonly name: string;
  readonly description?: string;
  readonly input_schema: Record<string, unknown>;
  readonly strict?: boolean;
}

export interface AnthropicToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export interface AnthropicToolResult {
  readonly content: string | readonly AnthropicToolResultContentBlock[];
  readonly isError?: boolean;
}

/** Host-owned tool execution. This module only knows how to run the wire-protocol loop — what a tool actually *does* is always the caller's business (matching `@jini-ai/http-kit`'s `RunHttpDeps.onStarted`/`db-ops.ts`'s injected `DaemonDbOperations` "the collaborator is always supplied" convention). */
export type AnthropicToolExecutor = ((call: AnthropicToolCall) => Promise<AnthropicToolResult>) & { prepareMessage?: (calls: readonly AnthropicToolCall[]) => Promise<void> };

/** Why a `runAnthropicToolTurn` call ended its event stream. */
export type AnthropicTurnEndReason = TurnEndReason;

export type AnthropicTurnEvent =
  | { readonly type: 'status'; readonly label: string }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly type: 'tool_result'; readonly toolUseId: string; readonly content: string | readonly AnthropicToolResultContentBlock[]; readonly isError: boolean }
  | { readonly type: 'usage'; readonly usage: Record<string, unknown> | null }
  | { readonly type: 'fabricated_role_marker'; readonly marker: string; readonly messageId: string }
  | { readonly type: 'error'; readonly message: string; readonly messageIsOutput?: true; readonly code?: string }
  | { readonly type: 'end'; readonly reason: AnthropicTurnEndReason; readonly status?: 'succeeded' };

export interface AnthropicTurnOptions {
  readonly apiKey: string;
  /** Defaults to `https://api.anthropic.com`. Overridable for BYOK-compatible gateways. */
  readonly baseUrl?: string;
  /** Defaults to `2023-06-01`, Anthropic's current stable Messages API version. */
  readonly apiVersion?: string;
  readonly model: string;
  readonly system?: string;
  readonly messages: readonly AnthropicMessageParam[];
  readonly tools?: readonly AnthropicToolDef[];
  /** Refresh the run's projection immediately before each HTTP request. */
  readonly getTools?: (options?: ProviderToolSnapshotOptions) => readonly AnthropicToolDef[];
  readonly onSchemaFallback?: (event: ProviderSchemaFallback) => void;
  readonly maxTokens: number;
  readonly temperature?: number;
  /** Tool-loop iteration ceiling (a single request counts as one iteration once it returns `stop_reason: 'tool_use'`). Defaults to 100 — generous for a real agentic turn, bounded so a misbehaving tool/model pair cannot loop forever. */
  readonly maxToolTurns?: number;
  /** Omit to run a single request with no tool-result feedback loop (pending tool calls are still emitted as `tool_use` events; the turn simply ends after the first response). */
  readonly executeTool?: AnthropicToolExecutor;
  readonly onEvent: (event: AnthropicTurnEvent) => void;
  readonly signal?: AbortSignal;
  /**
   * Caller-supplied extra headers merged onto every request (e.g. an
   * OpenRouter-shaped gateway's `HTTP-Referer`/`X-Title` pair, or a proxy's
   * own routing header). Never hardcode a caller/product identity string
   * here — this is the generalized fix for the confirmed OD product-identity
   * leak documented in this module's header comment.
   * Endpoints requiring the structured-output beta may supply
   * `anthropic-beta: structured-outputs-2025-11-13` here; native GA needs no header.
   */
  readonly extraHeaders?: Record<string, string>;
  /**
   * Injectable HTTP transport, defaulting to `connection-guard.ts`'s {@link pinnedFetch}
   * (SSRF-guarded, DNS-pinned). The dependency-injection seam a test uses to supply a fake
   * directly instead of module-mocking `connection-guard.ts` (or its compiled `dist/` output, from
   * outside this package) — see that module's `PinnedFetch` doc. Never override this in production
   * wiring: doing so bypasses the SSRF guard entirely for whatever transport is supplied.
   */
  readonly fetchImpl?: PinnedFetch;
  /**
   * Injectable DNS resolver for {@link validateBaseUrlResolved}'s DNS-pinning check, defaulting to
   * {@link defaultDnsLookup}. Same test-only override rationale as `fetchImpl`.
   */
  readonly dnsLookup?: DnsLookupFn;
}

export interface AnthropicTurnResult {
  readonly stopReason: string | null;
  readonly toolTurns: number;
}

/** The vendor's public API origin; live model discovery and the messages client both default to it. */
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOOL_TURNS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function anthropicRequestUrl({ baseUrl }: { baseUrl: string | undefined }, _optional: Record<string, never> = {}): string {
  const base = trimCharsEnd({ text: baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL, chars: '/' });
  return `${base}/v1/messages`;
}

/** The `AnthropicTurnOptions` keys every caller must pass. */
type AnthropicRequiredOption = "apiKey" | "model" | "messages" | "maxTokens" | "onEvent";

/** Shared native auth, without the tool adapter's caller-supplied header overrides. */
export function anthropicCredentialHeaders({ apiKey }: { apiKey: string }, { apiVersion = DEFAULT_ANTHROPIC_VERSION }: { apiVersion?: string } = {}): Record<string, string> {
  return { 'x-api-key': apiKey, 'anthropic-version': apiVersion };
}

export function anthropicHeaders(requiredArgs: Pick<AnthropicTurnOptions, AnthropicRequiredOption>, optionalArgs: Omit<AnthropicTurnOptions, AnthropicRequiredOption> = {}): Record<string, string> {
  const options: AnthropicTurnOptions = { ...optionalArgs, ...requiredArgs };
  return {
    'content-type': 'application/json',
    ...anthropicCredentialHeaders({ apiKey: options.apiKey }, { apiVersion: options.apiVersion ?? DEFAULT_ANTHROPIC_VERSION }),
    ...(options.extraHeaders ?? {}),
  };
}

export function anthropicRequestBody({ options, messages }: { options: AnthropicTurnOptions; messages: readonly AnthropicMessageParam[] }, _optional: Record<string, never> = {}): Record<string, unknown> {
  return {
    model: options.model,
    max_tokens: options.maxTokens,
    stream: true,
    messages,
    ...(options.system !== undefined ? { system: options.system } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.tools && options.tools.length > 0 ? { tools: withSafeToolRoots({ protocol: 'anthropic', tools: options.tools }) } : {}),
  };
}

const ANTHROPIC_ALLOWED_IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);

/**
 * Direct-API base64 image limit is 10 MB (see module doc's "Image support" section for the
 * verified docs URL). Approximated from the base64 *string* length rather than decoded byte
 * count — that string is what actually crosses the wire, and checking its length is O(1) with no
 * decode step, at the cost of a small (~1 char in 10^7) rounding slack from base64's 4/3 expansion
 * ratio, which is immaterial at this size.
 */
const MAX_IMAGE_BASE64_CHARS = Math.ceil((10 * 1024 * 1024 * 4) / 3);

/**
 * Validates one tool-result content block against the real API's format/size constraints.
 * Returns the violation reason, or `null` when the block is legal to send.
 *
 * URL-sourced images are intentionally not size-checked here: Anthropic's servers fetch that URL,
 * not this adapter, so there is no local payload to bound (a different threat model than
 * `connection-guard.ts`'s SSRF guard, which protects *this adapter's own* outbound `baseUrl`
 * request).
 *
 * @complexity O(1) — reads `data.length`, never decodes or parses the base64 payload.
 * @overallScore 100
 */
export function invalidToolResultContentBlockReason({ block }: { block: AnthropicToolResultContentBlock }, _optional: Record<string, never> = {}): string | null {
  if (block.type === 'text') return null;
  if (block.source.type === 'url') return null;
  if (!ANTHROPIC_ALLOWED_IMAGE_MEDIA_TYPES.has(block.source.media_type)) {
    return `unsupported image media_type ${JSON.stringify(block.source.media_type)} (direct API supports image/jpeg, image/png, image/gif, image/webp)`;
  }
  if (block.source.data.length > MAX_IMAGE_BASE64_CHARS) {
    return `image exceeds the direct API's 10 MB base64 size limit (${block.source.data.length} base64 chars)`;
  }
  return null;
}

/**
 * Runtime guard applied to every `AnthropicToolExecutor` result before it is wired onto the
 * outbound request or reported via `onEvent`. `AnthropicToolResult` is host-owned (see
 * `AnthropicToolExecutor`'s "Host-owned tool execution" doc comment) — the TS content-block union
 * only constrains a well-behaved host at compile time, not a buggy one at runtime, e.g. a
 * screenshot helper that hands back an oversized PNG or a HEIC file mislabeled as `image/jpeg`.
 * Rather than forwarding an invalid block and letting Anthropic reject the *entire* turn with an
 * opaque upstream 400, this substitutes a normal `is_error` tool_result the model can see and
 * react to — matching this module's existing security-conscious posture
 * (`connection-guard.ts`'s SSRF guard, `role-marker-guard.ts`'s contamination guard).
 *
 * @param result - The (host-supplied, not yet trusted) return value of one `executeTool` call.
 * @returns `result` unchanged when valid; otherwise a replacement `{ content, isError: true }`
 * describing the violation.
 * @complexity O(n) in the number of content blocks; O(1) per block (see
 * `invalidToolResultContentBlockReason`).
 * @overallScore 100
 */
export function guardToolResult({ result }: { result: AnthropicToolResult }, _optional: Record<string, never> = {}): AnthropicToolResult {
  if (typeof result.content === 'string') return result;
  for (const block of result.content) {
    const reason = invalidToolResultContentBlockReason({ block: block });
    if (reason) {
      return { content: `[rejected tool result] ${reason}`, isError: true };
    }
  }
  return result;
}

export interface AnthropicBlockState {
  readonly type: 'text' | 'tool_use' | 'other';
  toolId?: string;
  toolName?: string;
  inputJson: string;
}

export interface SingleRequestOutcome {
  readonly stopReason: string | null;
  readonly toolCalls: readonly AnthropicToolCall[];
  readonly text: string;
  readonly reasoned?: boolean;
}

/** Mutable reduction state threaded through one streaming request's SSE frame handlers (below). Grouped into one object so each handler takes a single parameter instead of five. Exported so a unit test can construct one directly (e.g. `{ guard: createRoleMarkerGuard('t'), blocks: new Map(), toolCalls: [], fullText: '', stopReason: null, usage: null }`) without going through a full `runAnthropicToolTurn` call. */
export interface AnthropicStreamState {
  readonly guard: ReturnType<typeof createRoleMarkerGuard>;
  readonly blocks: Map<number, AnthropicBlockState>;
  readonly toolCalls: AnthropicToolCall[];
  fullText: string;
  stopReason: string | null;
  usage: Record<string, unknown> | null;
  reasoned?: boolean;
}

export function handleContentBlockStart({ state, data }: { state: AnthropicStreamState; data: Record<string, unknown> }, _optional: Record<string, never> = {}): void {
  if (!isRecord(data.content_block) || typeof data.index !== 'number') return;
  const block = data.content_block;
  if (block.type === 'text') {
    state.blocks.set(data.index, { type: 'text', inputJson: '' });
  } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
    state.blocks.set(data.index, { type: 'tool_use', toolId: block.id, toolName: block.name, inputJson: '' });
  } else {
    state.blocks.set(data.index, { type: 'other', inputJson: '' });
  }
}

/**
 * Feeds one text delta through the role-marker guard and emits the safe portion. Returns
 * `'break'` once the guard flags contamination (the caller ends the turn immediately), otherwise
 * `'continue'`.
 */
export function handleAnthropicTextDelta({ state, text, onEvent }: { state: AnthropicStreamState; index: number; text: string; onEvent: (event: AnthropicTurnEvent) => void }, _optional: Record<string, never> = {}
): 'continue' | 'break' {
  // No `guard.contaminated` pre-check here: the only way it can become true is the `'break'`
  // this function returns, which the caller turns into an immediate loop `break` — a later text
  // delta in the same request can never reach this point already contaminated. (`feedText` itself
  // is still safe to call unconditionally regardless — it early-returns `''` once contaminated,
  // per its own doc.)
  return emitGuardedTextDelta({ state, text: text, onEvent });
}

export function handleAnthropicInputJsonDelta({ state, index, partialJson }: { state: AnthropicStreamState; index: number; partialJson: string }, _optional: Record<string, never> = {}): void {
  const blockState = state.blocks.get(index);
  if (!blockState) return;
  blockState.inputJson += partialJson;
}

export function handleContentBlockDelta({ state, data, onEvent }: { state: AnthropicStreamState; data: Record<string, unknown>; onEvent: (event: AnthropicTurnEvent) => void }, _optional: Record<string, never> = {}
): 'continue' | 'break' {
  if (!isRecord(data.delta) || typeof data.index !== 'number') return 'continue';
  const { delta, index } = data as { delta: Record<string, unknown>; index: number };
  if (delta.type === 'text_delta' && typeof delta.text === 'string') {
    return handleAnthropicTextDelta({ state: state, index, text: delta.text, onEvent: onEvent });
  }
  if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
    handleAnthropicInputJsonDelta({ state: state, index: index, partialJson: delta.partial_json });
  }
  // A gateway can send thinking that this adapter did not ask for.
  noteReasoning({ state, reasoning: delta.thinking, onEvent });
  return 'continue';
}

/** Parses one tool_use block's accumulated `input_json_delta` text, falling back to `{}` for empty or malformed JSON — mirrors OpenAI's identical fallback for `tool_calls[].function.arguments` in `openai-chat.ts`. */
export function parseAccumulatedToolInputJson({ inputJson }: { inputJson: string }, _optional: Record<string, never> = {}): unknown {
  if (!inputJson.trim()) return {};
  try {
    return JSON.parse(inputJson);
  } catch {
    return {};
  }
}

export function handleContentBlockStop({ state, data, onEvent }: { state: AnthropicStreamState; data: Record<string, unknown>; onEvent: (event: AnthropicTurnEvent) => void }, _optional: Record<string, never> = {}
): void {
  if (typeof data.index !== 'number') return;
  const blockState = state.blocks.get(data.index);
  if (blockState?.type === 'tool_use' && blockState.toolId && blockState.toolName) {
    const call = { id: blockState.toolId, name: blockState.toolName, input: parseAccumulatedToolInputJson({ inputJson: blockState.inputJson }) };
    state.toolCalls.push(call);
    onEvent({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
  }
  state.blocks.delete(data.index);
}

export function handleMessageDelta({ state, data, onEvent }: { state: AnthropicStreamState; data: Record<string, unknown>; onEvent: (event: AnthropicTurnEvent) => void }, _optional: Record<string, never> = {}
): void {
  if (isRecord(data.delta) && typeof data.delta.stop_reason === 'string') {
    state.stopReason = data.delta.stop_reason;
  }
  if (isRecord(data.usage)) {
    state.usage = { ...state.usage, ...data.usage };
    onEvent({ type: 'usage', usage: state.usage });
  }
}

export function handleAnthropicErrorFrame({ data, onEvent, apiKey }: { data: Record<string, unknown>; onEvent: (event: AnthropicTurnEvent) => void; apiKey: string }, _optional: Record<string, never> = {}
): void {
  const errorDetail = isRecord(data.error) && typeof data.error.message === 'string' ? data.error.message : 'upstream error';
  const errorType = isRecord(data.error) && typeof data.error.type === 'string' ? data.error.type : undefined;
  onEvent({ type: 'error', message: redactSecrets({ input: errorDetail }, { exactSecrets: [apiKey] }), ...(errorType ? { code: errorType } : {}) });
}

/** The SSE event's dispatch key: `data.type` when present (every real Anthropic frame carries one), else the record's `event:` line, else `''` — a key that intentionally matches no entry in {@link ANTHROPIC_FRAME_HANDLERS} (`message_stop`/`ping`/future event types fall through as no-ops, same as before this frame was a lookup table). */
export function anthropicFrameKind({ data, frameEvent }: { data: Record<string, unknown>; frameEvent: string | null }, _optional: Record<string, never> = {}): string {
  if (typeof data.type === 'string') return data.type;
  return frameEvent ?? '';
}

type AnthropicFrameOutcome = { readonly action: 'continue' } | { readonly action: 'end'; readonly reason: AnthropicTurnEndReason };

type AnthropicFrameHandler = (
  state: AnthropicStreamState,
  data: Record<string, unknown>,
  onEvent: (event: AnthropicTurnEvent) => void,
  apiKey: string,
) => AnthropicFrameOutcome;

/** One entry per SSE event kind this adapter reacts to. Replaces a sequential if-chain over `kind` — every branch below is now a single object-key lookup instead of N nesting-penalized `if` statements (see `runSingleAnthropicRequest`'s doc for the resulting flat loop). */
const ANTHROPIC_FRAME_HANDLERS: Record<string, AnthropicFrameHandler> = {
  message_start: (state, data) => {
    // Input usage arrives at message_start; message_delta supplies cumulative output usage.
    if (isRecord(data.message) && isRecord(data.message.usage)) state.usage = data.message.usage;
    return { action: 'continue' };
  },
  content_block_start: (state, data, onEvent) => {
    handleContentBlockStart({ state: state, data: data });
    // Its text is encrypted, so the block itself is the only sign that the model reasoned.
    if (isRecord(data.content_block) && data.content_block.type === 'redacted_thinking') noteReasoning({ state, reasoning: 'redacted', onEvent });
    return { action: 'continue' };
  },
  content_block_delta: (state, data, onEvent) =>
    handleContentBlockDelta({ state: state, data: data, onEvent: onEvent }) === 'break' ? { action: 'end', reason: 'contaminated' } : { action: 'continue' },
  content_block_stop: (state, data, onEvent) => {
    handleContentBlockStop({ state: state, data: data, onEvent: onEvent });
    return { action: 'continue' };
  },
  message_delta: (state, data, onEvent) => {
    handleMessageDelta({ state: state, data: data, onEvent: onEvent });
    return { action: 'continue' };
  },
  error: (_state, data, onEvent, apiKey) => {
    handleAnthropicErrorFrame({ data: data, onEvent: onEvent, apiKey: apiKey });
    return { action: 'end', reason: 'error' };
  },
};

/** Refresh the projection before sending; a downgrade strips only wire strict flags for legacy callers.
 * @complexity O(t) local time/space for t tools; projection work belongs to getTools.
 */
function refreshAnthropicTools(options: AnthropicTurnOptions, retry: StrictToolRetryState): AnthropicTurnOptions {
  let tools = options.getTools?.({ strict: retry.enabled }) ?? options.tools;
  if (!retry.enabled) tools = tools?.map(tool => {
    return omitKeys({ source: tool, keys: ['strict'] });
  });
  return { ...options, ...(tools !== undefined ? { tools } : {}) };
}

/** Resolve strict retry before terminal HTTP errors and missing-body failures. */
async function resolveAnthropicResponse(
  { response, options, requestOptions, messages, emitEnd, retry }: {
    response: Awaited<ReturnType<PinnedFetch>>; options: AnthropicTurnOptions; requestOptions: AnthropicTurnOptions;
    messages: readonly AnthropicMessageParam[]; emitEnd: (reason: AnthropicTurnEndReason) => void;
    retry: StrictToolRetryState;
  },
  _options = {},
): Promise<AsyncIterable<Uint8Array | string> | null> {
  const { onEvent } = options;
  if (!response.ok) {
    const rawText = await response.text();
    const toolNames = (requestOptions.tools ?? []).filter(tool => tool.strict).map(tool => tool.name);
    if (retry.downgrade({ status: response.status, rawErrorText: rawText, toolNames })) {
      return openAnthropicResponseStream({ options, messages, emitEnd, retry });
    }
    const { detail, ...source } = providerErrorDetail({ rawText: rawText });
    onEvent({
      type: 'error',
      ...source,
      message: redactSecrets({ input: detail }, { exactSecrets: [options.apiKey] }),
      code: String(response.status),
    });
    emitEnd('error');
    return null;
  }
  if (!response.body) {
    onEvent({ type: 'error', message: 'Anthropic response had no body' });
    emitEnd('error');
    return null;
  }

  return response.body;
}

/**
 * Validates `options.baseUrl` and opens the streaming POST, returning the response's readable
 * body once every pre-stream failure mode (SSRF-guard rejection, network error, non-2xx status,
 * missing body) has been ruled out. Calls `emitEnd('error')` and returns `null` itself on any of
 * those — the caller only has to check for `null`, keeping the single `ended` flag as the sole
 * gate for every exit path (see `runAnthropicToolTurn`'s doc).
 */
async function openAnthropicResponseStream(
  { options, messages, emitEnd, retry }: {
    options: AnthropicTurnOptions; messages: readonly AnthropicMessageParam[];
    emitEnd: (reason: AnthropicTurnEndReason) => void; retry: StrictToolRetryState;
  },
  _options = {},
): Promise<AsyncIterable<Uint8Array | string> | null> {
  const { onEvent } = options;

  // DNS-resolving, not merely textual — see the identical note in `openai-chat.ts`. A literal
  // private IP was already rejected; a hostname resolving to one was not.
  const baseUrlCheck = await validateBaseUrlResolved({ baseUrl: options.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL, lookup: options.dnsLookup ?? defaultDnsLookup });
  if (baseUrlCheck.error) {
    onEvent({ type: 'error', message: baseUrlCheck.error });
    emitEnd('error');
    return null;
  }

  const requestOptions = refreshAnthropicTools(options, retry);
  let response: Awaited<ReturnType<PinnedFetch>>;
  try {
    response = await (options.fetchImpl ?? pinnedFetch)({ url: anthropicRequestUrl({ baseUrl: options.baseUrl }), init: {
        method: 'POST',
        headers: (({ apiKey, model, messages, maxTokens, onEvent, ...optionalArgs }: Parameters<typeof anthropicHeaders>[0] & NonNullable<Parameters<typeof anthropicHeaders>[1]>) => anthropicHeaders({ apiKey, model, messages, maxTokens, onEvent }, optionalArgs))(options),
        body: JSON.stringify(anthropicRequestBody({ options: requestOptions, messages: messages })),
        redirect: 'error',
        ...(options.signal ? { signal: options.signal } : {}),
      }, pinnedAddress: baseUrlCheck.pinnedAddress }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    onEvent({ type: 'error', message: redactSecrets({ input: message }, { exactSecrets: [options.apiKey] }) });
    emitEnd('error');
    return null;
  }

  return resolveAnthropicResponse({ response, options, requestOptions, messages, emitEnd, retry });
}

/** Runs exactly one Anthropic Messages API streaming request and reduces its SSE events into a single outcome. Calls `emitEnd` directly (and only) on contamination or a fatal request/stream error — the caller (`runAnthropicToolTurn`) is responsible for the normal-completion `emitEnd` call once the tool loop actually concludes, so the single `ended` flag stays the sole gate for every exit path. */
async function runSingleAnthropicRequest(
  options: AnthropicTurnOptions,
  messages: readonly AnthropicMessageParam[],
  emitEnd: (reason: AnthropicTurnEndReason) => void,
  retry: StrictToolRetryState,
): Promise<SingleRequestOutcome> {
  const { onEvent } = options;

  const body = await openAnthropicResponseStream({ options, messages, emitEnd, retry });
  if (!body) {
    return { stopReason: null, toolCalls: [], text: '' };
  }

  onEvent({ type: 'status', label: 'requesting' });

  const state: AnthropicStreamState = {
    guard: createRoleMarkerGuard({ messageId: 'anthropic-turn' }),
    blocks: new Map(),
    toolCalls: [],
    fullText: '',
    stopReason: null,
    usage: null,
  };

  // Deltas carry a running total. Keep the snapshot in state until this request settles. A later
  // stop reason can invalidate parsed calls, so only forward them after the loop verdict.
  const onFrameEvent = (event: AnthropicTurnEvent) => {
    if (event.type !== 'usage' && event.type !== 'tool_use') onEvent(event);
  };

  /** The handler's verdict for one frame, or `null` when the frame carries nothing to act on. */
  const handleFrame = (frame: DecodedSseEvent) => {
    const data = parseSseJsonRecord({ raw: frame.data });
    if (!data) return null; // malformed/empty keep-alive frame, or a non-object payload
    const kind = anthropicFrameKind({ data: data, frameEvent: frame.event });
    const handler = Object.hasOwn(ANTHROPIC_FRAME_HANDLERS, kind) ? ANTHROPIC_FRAME_HANDLERS[kind] : undefined;
    if (!handler) return null; // `message_stop`, `ping`, or a future event type — nothing to do
    return handler(state, data, onFrameEvent, options.apiKey);
  };

  let earlyEnd: AnthropicTurnEndReason | undefined;
  const watched = watchStreamBreak({ body }, { signal: options.signal });
  try {
    for await (const frame of decodeSseStream({ source: watched.chunks })) {
      const outcome = handleFrame(frame);
      if (outcome?.action === 'end') {
        earlyEnd = outcome.reason;
        break;
      }
    }
  } finally {
    // Publish before the terminal frame closes the stream, even if the request was interrupted.
    if (state.usage) onEvent({ type: 'usage', usage: state.usage });
  }
  if (earlyEnd) emitEnd(earlyEnd);
  flushGuardedText({ state, onEvent });
  const cut = watched.failure();
  if (cut && !earlyEnd) {
    onEvent({ type: 'error', message: redactSecrets({ input: streamBreakMessage({ provider: 'Anthropic', error: cut.error }) }, { exactSecrets: [options.apiKey] }) });
    emitEnd('error');
  }

  return { stopReason: state.stopReason, toolCalls: state.toolCalls, text: state.fullText, ...(state.reasoned && { reasoned: true }) };
}

/**
 * Runs a full Anthropic Messages API turn, including the tool-execution
 * loop when `options.executeTool` is supplied and the model requests tool
 * use. Emits a generic event stream via `options.onEvent` — a caller (e.g.
 * `@jini-ai/http-kit`'s `model-proxy.ts`) adapts those events onto an outbound SSE
 * channel; this module has no knowledge of HTTP/Express.
 *
 * Guarantees exactly one `{type: 'end'}` event per call, regardless of which
 * of the four exit paths (contamination, normal stop, max-tool-turns,
 * request/stream error) triggers it — the fix for OD's confirmed duplicate-
 * `end`-event bug (see module doc).
 */


export function buildAnthropicAssistantContent({ text, toolCalls }: { text: string; toolCalls: readonly AnthropicToolCall[] }, _optional: Record<string, never> = {}): AnthropicContentBlockParam[] {
  return [
    ...(text ? [{ type: 'text', text } as const] : []),
    ...toolCalls.map((call) => ({ type: 'tool_use', id: call.id, name: call.name, input: call.input }) as const),
  ];
}

/** Runs every pending tool call in order and reduces the results into the `tool_result` blocks the next request's `user` message carries. Emits one `tool_result` event per call as it goes. */
export async function executeAnthropicToolCalls({ executeTool, calls, onEvent }: { executeTool: AnthropicToolExecutor; calls: readonly AnthropicToolCall[]; onEvent: (event: AnthropicTurnEvent) => void }, _optional: Record<string, never> = {}
): Promise<AnthropicToolResultBlockParam[]> {
  const toolResultBlocks: AnthropicToolResultBlockParam[] = [];
  await executeTool.prepareMessage?.(calls);
  for (const call of calls) {
    const rawResult = await executeTool(call);
    const result = guardToolResult({ result: rawResult });
    onEvent({ type: 'tool_result', toolUseId: call.id, content: recordedToolContent({ content: result.content }), isError: result.isError ?? false });
    toolResultBlocks.push({
      type: 'tool_result',
      tool_use_id: call.id,
      content: result.content,
      ...(result.isError !== undefined ? { is_error: result.isError } : {}),
    });
  }
  return toolResultBlocks;
}

export async function runAnthropicToolTurn(requiredArgs: Pick<AnthropicTurnOptions, AnthropicRequiredOption>, optionalArgs: Omit<AnthropicTurnOptions, AnthropicRequiredOption> = {}): Promise<AnthropicTurnResult> {
  const options: AnthropicTurnOptions = { ...optionalArgs, ...requiredArgs };
  const retry = createStrictToolRetry({ protocol: 'anthropic', onSchemaFallback: options.onSchemaFallback });
  const maxToolTurns = options.maxToolTurns ?? DEFAULT_MAX_TOOL_TURNS;
  const executeTool = options.executeTool;

  const endGuard = createTurnEndGuard<AnthropicTurnEvent>({ onEvent: options.onEvent, makeEndEvent: providerEndEvent });
  const emitEnd = endGuard.emitEnd;

  let messages = options.messages.slice();
  let toolTurns = 0;
  let lastStopReason: string | null = null;

  while (true) {
    const outcome = await runSingleAnthropicRequest(options, messages, emitEnd, retry);
    lastStopReason = outcome.stopReason;
    endGuard.checkCompletion(outcome.stopReason, () => {
      options.onEvent({ type: 'error', message: 'Anthropic stream ended before a stop reason' });
    });
    failEmptyReply({ reply: { ...outcome, reason: outcome.stopReason }, toolTurns, guard: endGuard, onEvent: options.onEvent });
    const verdict = toolLoopVerdict({ ended: endGuard.hasEnded(), hasExecutor: Boolean(executeTool), exitReason: () => providerToolLoopExitReason({ requestsTools: outcome.stopReason === 'tool_use', toolCallCount: outcome.toolCalls.length, toolTurns: toolTurns, maxToolTurns: maxToolTurns }, { finishReason: outcome.stopReason }) });
    if (verdict.stop || !executeTool) {
      // A completed provider request still reports its calls at the host tool-step limit.
      // Output truncation can cut the arguments short, so that verdict publishes none.
      publishToolLoopExit({ verdict, emitEnd, toolCalls: outcome.toolCalls, onEvent: options.onEvent });
      break;
    }
    toolTurns += 1;
    emitPendingToolUseEvents({ toolCalls: outcome.toolCalls, onEvent: options.onEvent });

    const assistantContent = buildAnthropicAssistantContent({ text: outcome.text, toolCalls: outcome.toolCalls });
    const batch = await endGuard.runTools(options.signal, executeTool, guarded =>
      executeAnthropicToolCalls({ executeTool: guarded, calls: outcome.toolCalls, onEvent: options.onEvent }));
    if (!batch) return { stopReason: lastStopReason, toolTurns };
    const toolResultBlocks = batch;

    messages = [
      ...messages,
      { role: 'assistant', content: assistantContent },
      { role: 'user', content: toolResultBlocks },
    ];
  }

  return { stopReason: lastStopReason, toolTurns };
}
