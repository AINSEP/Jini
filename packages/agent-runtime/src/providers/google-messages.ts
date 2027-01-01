import { redactSecrets } from '@jini-ai/core/redaction';
/**
 * @module providers/google-messages
 *
 * Google Generative Language (Gemini) `streamGenerateContent` wire adapter +
 * tool-loop turn-runner. Sibling of `anthropic-messages.ts`/`openai-chat.ts`
 * — see those modules' headers for the shared design rationale (package
 * placement, `extraHeaders` never carrying a hardcoded product-identity
 * string, the `turn-end-guard.ts` fix for a duplicate-`end`-event class of
 * bug). Reuses this package's existing `providers/google.ts` URL helpers
 * (`googleStreamGenerateContentUrl`) rather than rebuilding URL-building
 * logic — see that module's own doc.
 *
 * **Verified against Google's real, current public API docs** (per this
 * repo's "verify against real API docs, don't guess from memory"
 * convention — see `anthropic-messages.ts`'s header for the precedent).
 * Two things worth flagging for a future maintainer:
 *
 * 1. **Two REST APIs coexist as of this writing.** Google's docs now lead
 *    with a newer `interactions` API (`POST /v1beta/interactions`,
 *    `input`/`previous_interaction_id`/`function_result` shaped) alongside
 *    the classic `generateContent`/`streamGenerateContent` API
 *    (`contents: [{role, parts}]`, `functionCall`/`functionResponse`
 *    parts). This adapter deliberately targets the **classic** API — it is
 *    what `providers/google.ts#googleStreamGenerateContentUrl` already
 *    builds a URL for, and what this task's spec calls for. Confirmed via
 *    `ai.google.dev/api/generate-content` (Content/Part/GenerateContent
 *    Request/Response field names) and a live web search returning a
 *    real-world function-calling exchange showing the exact
 *    `{ functionResponse: { name, response, id } }` shape sent back with
 *    `role: 'user'` (not `role: 'function'` — there is no `function` role
 *    in the classic Content schema; `role` is `'user' | 'model' | 'system'`
 *    only).
 * 2. **No `finishReason` value means "the model wants a tool call."**
 *    Unlike Anthropic (`stop_reason: 'tool_use'`) and OpenAI
 *    (`finish_reason: 'tool_calls'`), Gemini's documented `finishReason`
 *    enum (`STOP`, `MAX_TOKENS`, `SAFETY`, `RECITATION`, `LANGUAGE`,
 *    `OTHER`) has no tool-call-specific member — a function call is simply
 *    a `functionCall` part inside an otherwise normal (often
 *    `finishReason: 'STOP'`) candidate. `runGoogleToolTurn`'s tool-loop
 *    continuation predicate is therefore `toolCalls.length > 0`, not a
 *    `finishReason` comparison — the one structural place this adapter
 *    cannot mirror `anthropic-messages.ts`/`openai-chat.ts` byte-for-byte.
 *
 * **Scope for this pass:** text + function-call parts, `inlineData` image
 * parts, and the tool-execution loop. `fileData` parts (the Files-API
 * reference form, for content too large to inline) and `promptFeedback`'s
 * per-category safety ratings are still out of scope — a blocked prompt
 * (`promptFeedback.blockReason` present, no candidates) is still surfaced as
 * an `error` event rather than silently hanging, but the detailed
 * safety-rating breakdown is not modeled.
 *
 * **Image support**: `inlineData: {mimeType, data}` (base64) — canonical
 * proto3 JSON field names confirmed via `ai.google.dev/api/rest/v1beta/
 * Content` (`inline_data`/`mime_type` also parse, per proto3's JSON mapping,
 * but this module sends the camelCase canonical form to match every other
 * field it already sends: `functionCall`, `functionResponse`,
 * `usageMetadata`, etc.). Supported formats and the 20 MB total-inline-
 * request budget (text + system instructions + inline bytes combined) per
 * `ai.google.dev/gemini-api/docs/image-understanding` — see
 * `MAX_INLINE_IMAGE_BASE64_CHARS`'s doc for how this module applies that
 * budget per-image.
 *
 * **No documented way to attach an image to a `functionResponse` in this
 * (classic) API.** Checked `ai.google.dev/api/rest/v1beta/Content` and
 * `ai.google.dev/gemini-api/docs/image-understanding` directly for a
 * `FunctionResponse.parts` field or similar — neither documents one; images
 * are only documented as ordinary `Content` input. (A "multimodal function
 * response" feature does exist under `ai.google.dev/gemini-api/docs/
 * function-calling`, but confirmed to belong exclusively to the newer
 * `interactions` API this module already deliberately excludes — see the
 * "Two REST APIs coexist" note above; its `result`/`function_result` shape
 * does not apply here.) So a tool result carrying an image keeps
 * `functionResponse.response` as a plain string (same shape as before), and
 * `runGoogleToolTurn` appends the image as ordinary `inlineData` parts in
 * the *same* `role: 'user'` `Content` alongside the `functionResponse` parts
 * — unlike `openai-chat.ts`, which is forced onto a separate follow-up
 * message because OpenAI's wire `tool` role is hard-restricted to text.
 * Gemini's `Content.parts` has no such restriction: it is just an ordered
 * list of `Part` union members, so mixing `functionResponse` and
 * `inlineData` parts in one `Content` is exactly the same pattern this
 * module already uses for `modelParts` (text + `functionCall` together).
 *
 * **This is still a workaround for a real protocol limitation, not this module inventing
 * structure** — Anthropic's `tool_result` content block can carry an image natively and needs no
 * such fold (see `anthropic-messages.ts`). Both `openai-chat.ts`'s separate-message form and this
 * module's same-`Content` form exist for the identical underlying reason: `FunctionResponse`/`tool`
 * has no documented image slot, so the image has to travel some other way. Each `inlineData` part
 * appended this way is preceded by a plain-text label naming the tool call it answers (name + id)
 * — an unlabeled image is otherwise indistinguishable from a human-supplied one, which in a vision
 * self-check loop risks the model treating its own tool's output as a new user turn. When a batch
 * has parallel tool calls, ALL `functionResponse` parts for the batch are assembled first and every
 * labeled image is appended after them, in one `Content` — never one `Content` per tool result —
 * matching this module's existing single-continuation-turn shape (see `runGoogleToolTurn`'s
 * tool-loop body and its test file's multi-tool-call image test).
 */
import { withSafeToolRoots } from '@jini-ai/core/provider-tool-schema';
import { createRoleMarkerGuard, flushGuardedText, emitGuardedTextDelta } from '../role-marker-guard.js';
import { extractParsedProviderErrorDetail, providerErrorDetail } from './response-text.js';
import { defaultDnsLookup, pinnedFetch, validateBaseUrlResolved, type PinnedFetch } from './connection-guard.js';
import { type DnsLookupFn } from '@jini-ai/core/contracts/agents';
import { googleCredentialHeaders, googleStreamGenerateContentUrl } from './google.js';
import { parseSseJsonRecord } from './sse-decode.js';
import { decodeSseStream } from '@jini-ai/core/primitives';
import { createTurnEndGuard, providerEndEvent, type TurnEndReason } from './turn-end-guard.js';
import { createStrictToolRetry } from './openai-chat.js';
import { type StrictToolRetryState } from './openai-chat-types.js';
import type { ProviderToolSnapshotOptions, ProviderSchemaFallback } from './provider-tool-policy.js';
import { emitPendingToolUseEvents, toolLoopVerdict, providerToolLoopExitReason } from './tool-loop-verdict.js';
import { watchStreamBreak, streamBreakMessage } from './stream-break.js';
import { recordedToolContent } from './recorded-tool-content.js';

export interface GoogleTextPart {
  readonly text: string;
}

/** Base64 inline image (or other binary) data. Canonical camelCase field names — see module doc's "Image support" section for the verified proto3 JSON mapping. */
export interface GoogleInlineDataPart {
  readonly inlineData: {
    readonly mimeType: string;
    readonly data: string;
  };
}

export interface GoogleFunctionCallPart {
  readonly functionCall: {
    readonly name: string;
    readonly args: unknown;
    readonly id?: string;
  };
  /**
   * An opaque, encrypted handle on the model's reasoning for this call. A SIBLING of `functionCall`
   * on the same `Part`, not a field inside it — verified against a live response, not inferred:
   *
   * ```json
   * { "functionCall": { "name": "render_preview", "args": {}, "id": "UgFzM3QW" },
   *   "thoughtSignature": "EukCCuYCARFNMg+HEX+iufpVJfgG..." }
   * ```
   *
   * **Required on the continuation request.** Omitting it makes every currently-served Gemini model
   * reject the follow-up with HTTP 400:
   *
   * > Function call is missing a thought_signature in functionCall parts. This is required for
   * > tools to work correctly … Additional data, function call `default_api:<name>`, position 2.
   *
   * so the whole tool loop fails before the model evaluates anything. Note the wire key is
   * camelCase `thoughtSignature` even though the error message spells it `thought_signature`.
   *
   * Treated as **opaque and echoed back verbatim** — never parsed, normalized, or synthesized. It
   * is encrypted model state; a value we invent is not a weaker signature, it is an invalid one.
   * Optional because a model may return a `functionCall` without one (older models, and non-thinking
   * paths), and in that case the correct continuation omits the field rather than sending an empty
   * string.
   */
  readonly thoughtSignature?: string;
}

export interface GoogleFunctionResponsePart {
  readonly functionResponse: {
    readonly name: string;
    readonly response: unknown;
    readonly id?: string;
  };
}

export type GooglePart = GoogleTextPart | GoogleInlineDataPart | GoogleFunctionCallPart | GoogleFunctionResponsePart;

/** The subset of `GooglePart` a tool result may legally carry — no `functionCall`/`functionResponse` part makes sense as a tool's own output. */
export type GoogleToolResultPart = GoogleTextPart | GoogleInlineDataPart;

export interface GoogleContent {
  readonly role: 'user' | 'model';
  readonly parts: readonly GooglePart[];
}

export interface GoogleFunctionDeclaration {
  readonly name: string;
  readonly description?: string;
  readonly parameters: Record<string, unknown>;
}

export interface GoogleToolDef {
  readonly functionDeclarations: readonly GoogleFunctionDeclaration[];
}

export interface GoogleToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** Carried from the response `Part` to the continuation `Part` untouched — see
   *  `GoogleFunctionCallPart.thoughtSignature` for why omitting it breaks the whole tool loop. */
  readonly thoughtSignature?: string;
}

/** `content` may include `GoogleInlineDataPart`s (e.g. a vision self-check's screenshot) — `runGoogleToolTurn` folds them into the continuation `Content`'s `parts` alongside the `functionResponse`; see module doc's "No documented way to attach an image to a functionResponse" section. */
export interface GoogleToolResult {
  readonly content: string | readonly GoogleToolResultPart[];
  readonly isError?: boolean;
}

/** Host-owned tool execution — same "the collaborator is always supplied" convention as `anthropic-messages.ts#AnthropicToolExecutor`. */
export type GoogleToolExecutor = ((call: GoogleToolCall) => Promise<GoogleToolResult>) & { prepareMessage?: (calls: readonly GoogleToolCall[]) => Promise<void> };

/** Why a `runGoogleToolTurn` call ended its event stream. */
export type GoogleTurnEndReason = TurnEndReason;

export type GoogleTurnEvent =
  | { readonly type: 'status'; readonly label: string }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly type: 'tool_result'; readonly toolUseId: string; readonly content: string | readonly GoogleToolResultPart[]; readonly isError: boolean }
  | { readonly type: 'usage'; readonly usage: Record<string, unknown> | null }
  | { readonly type: 'fabricated_role_marker'; readonly marker: string; readonly messageId: string }
  | { readonly type: 'error'; readonly message: string; readonly messageIsOutput?: true; readonly code?: string }
  | { readonly type: 'end'; readonly reason: GoogleTurnEndReason; readonly status?: 'succeeded' };

export interface GoogleTurnOptions {
  readonly apiKey: string;
  /** Defaults to `https://generativelanguage.googleapis.com`. Overridable for BYOK-compatible gateways. */
  readonly baseUrl?: string;
  readonly model: string;
  readonly system?: string;
  readonly contents: readonly GoogleContent[];
  readonly tools?: readonly GoogleToolDef[];
  /** Refresh the run's projection immediately before each HTTP request. */
  readonly getTools?: (options?: ProviderToolSnapshotOptions) => readonly GoogleToolDef[];
  readonly onSchemaFallback?: (event: ProviderSchemaFallback) => void;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  /** Same bound and rationale as `AnthropicTurnOptions.maxToolTurns`. Defaults to 100. */
  readonly maxToolTurns?: number;
  readonly executeTool?: GoogleToolExecutor;
  readonly onEvent: (event: GoogleTurnEvent) => void;
  readonly signal?: AbortSignal;
  /** Caller-supplied extra headers — see `anthropic-messages.ts#AnthropicTurnOptions.extraHeaders`'s doc for why this exists and what it fixes. */
  readonly extraHeaders?: Record<string, string>;
  /** Injectable HTTP transport, defaulting to {@link pinnedFetch} (SSRF-guarded, DNS-pinned). See `anthropic-messages.ts#AnthropicTurnOptions.fetchImpl`'s doc for the seam this exists for and why production wiring must never override it. */
  readonly fetchImpl?: PinnedFetch;
  /** Injectable DNS resolver for {@link validateBaseUrlResolved}'s DNS-pinning check, defaulting to {@link defaultDnsLookup}. Same test-only override rationale as `fetchImpl`. */
  readonly dnsLookup?: DnsLookupFn;
}

export interface GoogleTurnResult {
  readonly finishReason: string | null;
  readonly toolTurns: number;
}

const DEFAULT_GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_MAX_TOOL_TURNS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the streaming request URL with no credential attached — auth travels via the
 * `x-goog-api-key` header (see `googleHeaders`), not a `?key=` query param.
 *
 * **Corrected to match Open Design's real behavior**: an earlier version of this function
 * attached `apiKey` as a `?key=` query-string parameter, modeled on `google.ts#googleProviderModelsUrl`'s
 * model-*listing* endpoint (a different, read-only surface). A live side-by-side comparison
 * against a running OD daemon found its actual `/api/proxy/google/stream` chat handler
 * (`apps/daemon/src/routes/chat.ts:1251`) uses `headers: { 'x-goog-api-key': apiKey }` instead —
 * query-string credentials are also worse practice generically (they land in server access logs,
 * proxy logs, and browser history far more readily than headers do), so this fix is both a real
 * parity correction and a real hardening.
 */

function googleHeaders(options: GoogleTurnOptions): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...googleCredentialHeaders({ apiKey: options.apiKey }),
    ...(options.extraHeaders ?? {}),
  };
}

/** Build a request-local body; VALIDATED permits both calls and ordinary language responses.
 * @complexity O(1) local time/space; JSON serialization later traverses the history and schemas.
 */
function googleRequestBody(options: GoogleTurnOptions, contents: readonly GoogleContent[], { validated = false } = {}): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
  };
  return {
    contents,
    ...(options.system !== undefined ? { systemInstruction: { parts: [{ text: options.system }] } } : {}),
    ...(options.tools && options.tools.length > 0 ? { tools: withSafeToolRoots({ protocol: 'google', tools: options.tools }) } : {}),
    ...(validated ? { toolConfig: { functionCallingConfig: { mode: 'VALIDATED' } } } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  };
}

interface SingleRequestOutcome {
  readonly finishReason: string | null;
  readonly toolCalls: readonly GoogleToolCall[];
  readonly text: string;
}

/** Mutable reduction state threaded through one streaming request's frame handlers (below). Grouped into one object so each handler takes a single parameter instead of several — same convention as `anthropic-messages.ts#AnthropicStreamState`/`openai-chat.ts#OpenAiStreamState`. Exported so a unit test can construct one directly without going through a full `runGoogleToolTurn` call. */
export interface GoogleStreamState {
  readonly guard: ReturnType<typeof createRoleMarkerGuard>;
  readonly toolCalls: GoogleToolCall[];
  fullText: string;
  finishReason: string | null;
  usage: Record<string, unknown> | null;
}

/** Adds the shared `input_tokens`/`output_tokens` fields (the only ones the chat usage reducers read) to raw Gemini `usageMetadata`. */
function normalizeGoogleUsage(usage: Record<string, unknown>): Record<string, unknown> {
  const input = typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : undefined;
  const candidate = typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined;
  const thoughts = typeof usage.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : undefined;
  return {
    ...usage,
    ...(input === undefined ? {} : { input_tokens: input }),
    // Thoughts are reported separately from candidates; they count as output, as thinking/reasoning
    // tokens already do inside Anthropic's `output_tokens` and OpenAI's `completion_tokens`.
    ...(candidate !== undefined || thoughts !== undefined ? { output_tokens: (candidate ?? 0) + (thoughts ?? 0) } : {}),
  };
}

/** Normalizes raw Gemini `usageMetadata` and emits usage. When deferred, stores frame usage so the request can report a single snapshot when it ends. */
export function applyGoogleUsage({ state, data, onEvent }: { state: GoogleStreamState; data: Record<string, unknown>; onEvent: (event: GoogleTurnEvent) => void }, { deferUsage = false }: { deferUsage?: boolean } = {}): void {
  if (!isRecord(data.usageMetadata)) return;
  // A later snapshot can omit fields it did not report again.
  const usage = deferUsage ? { ...state.usage, ...data.usageMetadata } : data.usageMetadata;
  state.usage = normalizeGoogleUsage(usage);
  if (!deferUsage) onEvent({ type: 'usage', usage: state.usage });
}

/** The frame's first candidate, unnarrowed — `processGoogleFrame` distinguishes "no candidate at all" (checks `promptFeedback` for a blocked-prompt error) from "a candidate that isn't a record" (silently skipped), so this deliberately does not collapse both into one `null`. */
function firstGoogleCandidate(data: Record<string, unknown>): unknown {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  return candidates[0];
}

/** Checks `data.promptFeedback` for a documented block reason and, if present, emits the `error` event for it (the caller emits `end` — see `processGoogleFrame`). Returns whether the frame loop should stop. */
export function handleGoogleBlockedPrompt({ data, onEvent }: { data: Record<string, unknown>; onEvent: (event: GoogleTurnEvent) => void }, _optional: Record<string, never> = {}): boolean {
  if (!isRecord(data.promptFeedback) || typeof data.promptFeedback.blockReason !== 'string') return false;
  onEvent({ type: 'error', message: `prompt blocked: ${data.promptFeedback.blockReason}`, code: data.promptFeedback.blockReason });
  return true;
}

function googleCandidateParts(candidate: Record<string, unknown>): readonly unknown[] {
  const content = isRecord(candidate.content) ? candidate.content : null;
  return content && Array.isArray(content.parts) ? content.parts : [];
}

/** `rawPart.functionCall` must already be confirmed a record by the caller. Reads `thoughtSignature` off `rawPart` (a sibling of `functionCall`, not a member of it) — see `GoogleFunctionCallPart.thoughtSignature`'s doc for why only a non-empty string is carried. */
export function handleGoogleFunctionCallPart({ state, rawPart, onEvent }: { state: GoogleStreamState; rawPart: Record<string, unknown>; onEvent: (event: GoogleTurnEvent) => void }, _optional: Record<string, never> = {}): void {
  const fc = rawPart.functionCall as Record<string, unknown>;
  const name = typeof fc.name === 'string' ? fc.name : null;
  if (!name) return;
  const id = typeof fc.id === 'string' && fc.id.length > 0 ? fc.id : `call_${state.toolCalls.length}`;
  const signature = typeof rawPart.thoughtSignature === 'string' && rawPart.thoughtSignature.length > 0 ? rawPart.thoughtSignature : undefined;
  const call: GoogleToolCall = { id, name, input: fc.args ?? {}, ...(signature ? { thoughtSignature: signature } : {}) };
  state.toolCalls.push(call);
  onEvent({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
}

/** Dispatches one part between the text and function-call handlers above. Returns `'break'` once a text part contaminates the guard, else `'continue'`. */
export function processGoogleRawPart({ state, rawPart, onEvent }: { state: GoogleStreamState; rawPart: unknown; onEvent: (event: GoogleTurnEvent) => void }, _optional: Record<string, never> = {}): 'continue' | 'break' {
  if (!isRecord(rawPart)) return 'continue';
  if (typeof rawPart.text === 'string' && rawPart.text.length > 0) {
    return emitGuardedTextDelta({ state: state, text: rawPart.text, onEvent: onEvent });
  }
  if (isRecord(rawPart.functionCall)) {
    handleGoogleFunctionCallPart({ state: state, rawPart: rawPart, onEvent: onEvent });
  }
  return 'continue';
}

/** Dispatches one candidate's `parts` array, one part at a time, via `processGoogleRawPart`. Returns `'break'` once a text part contaminates the guard. */
function processGoogleParts(state: GoogleStreamState, parts: readonly unknown[], onEvent: (event: GoogleTurnEvent) => void): 'continue' | 'break' {
  for (const rawPart of parts) {
    if (processGoogleRawPart({ state: state, rawPart: rawPart, onEvent: onEvent }) === 'break') return 'break';
  }
  return 'continue';
}

/** One frame's dispatch outcome — `'end'` carries the reason `runSingleGoogleRequest`'s loop passes to `emitEnd`, matching `anthropic-messages.ts#AnthropicFrameOutcome`'s identical split (the low-level handlers below only ever *report* why to stop; only the loop itself calls `emitEnd`, keeping that call in exactly one place). */
export type GoogleFrameOutcome = { readonly action: 'continue' } | { readonly action: 'end'; readonly reason: GoogleTurnEndReason };

/**
 * Reduces one already-parsed SSE frame payload into `state`, reporting whether the caller's frame
 * loop should stop (`'end'`, on either a blocked prompt or guard contamination) or keep going
 * (`'continue'`). Pulling this out of the loop body turns what was five sequential,
 * nesting-penalized top-level `if`s into one function call plus one outcome check — see
 * `runSingleGoogleRequest`'s loop below.
 */
export function processGoogleFrame({ state, data, onEvent }: { state: GoogleStreamState; data: Record<string, unknown>; onEvent: (event: GoogleTurnEvent) => void }, { deferUsage = false }: { deferUsage?: boolean } = {}): GoogleFrameOutcome {
  applyGoogleUsage({ state, data, onEvent }, { deferUsage });

  const rawCandidate = firstGoogleCandidate(data);
  if (!rawCandidate) {
    return handleGoogleBlockedPrompt({ data: data, onEvent: onEvent }) ? { action: 'end', reason: 'error' } : { action: 'continue' };
  }
  if (!isRecord(rawCandidate)) return { action: 'continue' };

  if (typeof rawCandidate.finishReason === 'string') {
    state.finishReason = rawCandidate.finishReason;
  }

  return processGoogleParts(state, googleCandidateParts(rawCandidate), onEvent) === 'break'
    ? { action: 'end', reason: 'contaminated' }
    : { action: 'continue' };
}

/** Refresh the projection once per request and retain the names used by strict retry. */
function refreshGoogleTools(
  { options, retry }: { options: GoogleTurnOptions; retry: StrictToolRetryState },
  _options = {},
): { tools: readonly GoogleToolDef[] | undefined; toolNames: string[]; validated: boolean } {
  const tools = options.getTools?.({ strict: retry.enabled }) ?? options.tools;
  const toolNames = (tools ?? []).flatMap(tool => tool.functionDeclarations.map(declaration => declaration.name));
  const validated = Boolean(options.getTools && retry.enabled && toolNames.length > 0);
  return { tools, toolNames, validated };
}

/** Resolve HTTP failures before inspecting the body; only validated requests may downgrade. */
async function resolveGoogleResponse(
  { response, options, contents, emitEnd, retry, toolNames, validated }: {
    response: Awaited<ReturnType<PinnedFetch>>; options: GoogleTurnOptions; contents: readonly GoogleContent[];
    emitEnd: (reason: GoogleTurnEndReason) => void; retry: StrictToolRetryState;
    toolNames: readonly string[]; validated: boolean;
  },
  _options = {},
): Promise<AsyncIterable<Uint8Array | string> | null> {
  const { onEvent } = options;
  if (!response.ok) {
    const rawText = await response.text();
    if (validated && retry.downgrade({ status: response.status, rawErrorText: rawText, toolNames })) {
      return openGoogleResponseStream({ options, contents, emitEnd, retry });
    }
    const { detail, ...source } = providerErrorDetail({ rawText });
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
    onEvent({ type: 'error', message: 'Google response had no body' });
    emitEnd('error');
    return null;
  }

  return response.body;
}

/**
 * Validates `options.baseUrl` and opens the streaming POST, returning the response's readable body
 * once every pre-stream failure mode (SSRF-guard rejection, network error, non-2xx status, missing
 * body) has been ruled out. Calls `emitEnd('error')` and returns `null` itself on any of those —
 * the caller only has to check for `null` — same split as
 * `anthropic-messages.ts#openAnthropicResponseStream`.
 */
async function openGoogleResponseStream(
  { options, contents, emitEnd, retry }: {
    options: GoogleTurnOptions; contents: readonly GoogleContent[];
    emitEnd: (reason: GoogleTurnEndReason) => void; retry: StrictToolRetryState;
  },
  _options = {},
): Promise<AsyncIterable<Uint8Array | string> | null> {
  const { onEvent } = options;

  const baseUrl = options.baseUrl ?? DEFAULT_GOOGLE_BASE_URL;
  const baseUrlCheck = await validateBaseUrlResolved({ baseUrl, lookup: options.dnsLookup ?? defaultDnsLookup });
  if (baseUrlCheck.error) {
    onEvent({ type: 'error', message: baseUrlCheck.error });
    emitEnd('error');
    return null;
  }

  const { tools, toolNames, validated } = refreshGoogleTools({ options, retry });
  let response: Awaited<ReturnType<PinnedFetch>>;
  try {
    response = await (options.fetchImpl ?? pinnedFetch)({ url: googleStreamGenerateContentUrl({ baseUrl, model: options.model }), init: {
        method: 'POST',
        headers: googleHeaders(options),
        body: JSON.stringify(googleRequestBody({ ...options, ...(tools !== undefined ? { tools } : {}) }, contents, { validated })),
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

  return resolveGoogleResponse({ response, options, contents, emitEnd, retry, toolNames, validated });
}

/** Runs exactly one Gemini `streamGenerateContent` request and reduces its SSE events into a single outcome. Mirrors `anthropic-messages.ts#runSingleAnthropicRequest`'s `emitEnd` contract — see that function's doc. */
async function runSingleGoogleRequest(
  options: GoogleTurnOptions,
  contents: readonly GoogleContent[],
  emitEnd: (reason: GoogleTurnEndReason) => void,
  retry: StrictToolRetryState,
): Promise<SingleRequestOutcome> {
  const { onEvent } = options;

  const body = await openGoogleResponseStream({ options, contents, emitEnd, retry });
  if (!body) {
    return { finishReason: null, toolCalls: [], text: '' };
  }

  onEvent({ type: 'status', label: 'requesting' });

  const state: GoogleStreamState = {
    guard: createRoleMarkerGuard({ messageId: 'google-turn' }),
    toolCalls: [],
    fullText: '',
    finishReason: null,
    usage: null,
  };

  // A later finish frame can invalidate parsed calls, so only forward them after the loop verdict.
  const onFrameEvent = (event: GoogleTurnEvent) => {
    if (event.type !== 'tool_use') onEvent(event);
  };
  let earlyEnd: GoogleTurnEndReason | undefined;
  const watched = watchStreamBreak({ body }, { signal: options.signal });
  try {
    for await (const frame of decodeSseStream({ source: watched.chunks })) {
      const data = parseSseJsonRecord({ raw: frame.data });
      // A malformed/empty keep-alive frame, or a non-object payload, carries nothing to process.
      const outcome = data ? reduceGoogleFrame(state, data, onFrameEvent, options.apiKey) : null;
      if (outcome?.action === 'end') {
        earlyEnd = outcome.reason;
        break;
      }
    }
  } finally {
    // Publish one running total per request, even when the connection ends after a snapshot.
    if (state.usage) onEvent({ type: 'usage', usage: state.usage });
  }
  if (earlyEnd) emitEnd(earlyEnd);
  flushGuardedText({ state, onEvent });
  const cut = watched.failure();
  if (cut && !earlyEnd) {
    onEvent({ type: 'error', message: redactSecrets({ input: streamBreakMessage({ provider: 'Google', error: cut.error }) }, { exactSecrets: [options.apiKey] }) });
    emitEnd('error');
  }
  return { finishReason: state.finishReason, toolCalls: state.toolCalls, text: state.fullText };
}

function reduceGoogleFrame(state: GoogleStreamState, data: Record<string, unknown>,
  onEvent: (event: GoogleTurnEvent) => void, apiKey: string): GoogleFrameOutcome {
  if (!data.error) return processGoogleFrame({ state, data, onEvent }, { deferUsage: true });
  const detail = extractParsedProviderErrorDetail({ data, rawText: 'Google reported a stream error' });
  onEvent({ type: 'error', message: redactSecrets({ input: detail }, { exactSecrets: [apiKey] }).slice(0, 500) });
  return { action: 'end', reason: 'error' };
}

const GOOGLE_ALLOWED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
]);

/**
 * Gemini documents a 20 MB total-inline-request budget — text prompts, system instructions, and
 * inline bytes combined (see module doc's "Image support" section) — not a per-image number. This
 * module applies that 20 MB figure per image as a conservative simplification: a real request
 * always also carries text, so a single inline image already at 20 MB leaves no room for anything
 * else, making per-image enforcement at this bound strictly more permissive than the documented
 * total ever allows in practice. No per-image count cap is enforced here (unlike
 * `openai-chat.ts#MAX_IMAGES_PER_OPENAI_TOOL_RESULT`) because Google does not document one for this
 * API. Approximated from the base64 *string* length, not decoded byte count — see
 * `anthropic-messages.ts#MAX_IMAGE_BASE64_CHARS`'s doc for why that's the right thing to measure.
 */
const MAX_INLINE_IMAGE_BASE64_CHARS = Math.ceil((20 * 1024 * 1024 * 4) / 3);

/**
 * Validates one tool-result part against Gemini's real format/size constraints. Returns the
 * violation reason, or `null` when the part is legal to send. Text parts are always legal — only
 * `inlineData` is format/size-checked.
 *
 * @complexity O(1) — reads `data.length`, never decodes or parses the base64 payload.
 */
function invalidGoogleToolResultPartReason(part: GoogleToolResultPart): string | null {
  if ('text' in part) return null;
  const { mimeType, data } = part.inlineData;
  if (!GOOGLE_ALLOWED_IMAGE_MIME_TYPES.has(mimeType.toLowerCase())) {
    return `unsupported image mimeType ${JSON.stringify(mimeType)} (Gemini supports image/png, image/jpeg, image/webp, image/heic, image/heif)`;
  }
  if (data.length > MAX_INLINE_IMAGE_BASE64_CHARS) {
    return `image exceeds this adapter's 20 MB inline-data base64 size guard (${data.length} base64 chars)`;
  }
  return null;
}

interface SanitizedGoogleToolResult {
  readonly content: string | readonly GoogleToolResultPart[];
  readonly isError: boolean;
}

/**
 * Runtime guard applied to every `GoogleToolExecutor` result before it is wired onto the outbound
 * request or reported via `onEvent` — same rationale and posture as
 * `anthropic-messages.ts`'s/`openai-chat.ts`'s identical guards (`GoogleToolResult` is host-owned;
 * the TS content-part union only constrains a well-behaved host at compile time, not a buggy one at
 * runtime).
 *
 * @complexity O(n) in the number of content parts; O(1) per part (see `invalidGoogleToolResultPartReason`).
 */
function sanitizeGoogleToolResult(result: GoogleToolResult): SanitizedGoogleToolResult {
  const originalIsError = result.isError ?? false;
  if (typeof result.content === 'string') return { content: result.content, isError: originalIsError };
  for (const part of result.content) {
    const reason = invalidGoogleToolResultPartReason(part);
    if (reason) return { content: `tool result rejected: ${reason}`, isError: true };
  }
  return { content: result.content, isError: originalIsError };
}

interface SplitGoogleToolResultContent {
  /** Always a plain string — `functionResponse.response` is a generic JSON object with no documented way to carry a `Part`; see module doc's "No documented way to attach an image to a functionResponse" section. */
  readonly responseContent: string;
  readonly imageParts: readonly GoogleInlineDataPart[];
}

/**
 * Splits one (already-sanitized) tool result's content into the plain-string form
 * `functionResponse.response.content` requires, plus any `inlineData` parts that travel alongside
 * it in the same continuation `Content` — see `runGoogleToolTurn`'s call site.
 *
 * A string `content` is left untouched (`imageParts: []`) — this is the pre-existing, unchanged
 * path every current caller already exercises. For an array, text parts are joined in order; if
 * there is no text at all (an image-only result), a placeholder string is substituted so
 * `functionResponse.response.content` is never empty.
 *
 * @complexity O(n) in the number of content parts.
 */
function splitGoogleToolResultContent(content: string | readonly GoogleToolResultPart[]): SplitGoogleToolResultContent {
  if (typeof content === 'string') return { responseContent: content, imageParts: [] };
  const textParts = content.filter((part): part is GoogleTextPart => 'text' in part);
  const imageParts = content.filter((part): part is GoogleInlineDataPart => 'inlineData' in part);
  const responseContent =
    textParts.length > 0 ? textParts.map((part) => part.text).join('\n') : '(tool result included only non-text content; see the accompanying image parts)';
  return { responseContent, imageParts };
}

/** Builds the `model`-role `Content`'s `parts` recording the pending tool calls — text (if any) followed by one `functionCall` part per call, each with its `thoughtSignature` spread back on as a sibling field, in the same shape the response delivered it and only when the response actually carried one (a `functionCall` part with no signature is legal; one with an empty-string signature is not). */
export function buildGoogleAssistantParts({ text, toolCalls }: { text: string; toolCalls: readonly GoogleToolCall[] }, _optional: Record<string, never> = {}): GooglePart[] {
  return [
    ...(text ? [{ text } as const] : []),
    ...toolCalls.map(
      (call) =>
        ({
          functionCall: { name: call.name, args: call.input, id: call.id },
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
        }) as const,
    ),
  ];
}

export interface GoogleToolExecutionOutcome {
  readonly functionResponseParts: GooglePart[];
  readonly followUpParts: GooglePart[];
}

/**
 * Runs every pending tool call in order, reducing the results into the `functionResponse` parts
 * for the batch plus any labeled `inlineData` image parts that ride alongside them in the same
 * continuation `Content` — see module doc's "No documented way to attach an image to a
 * functionResponse" section for why images travel this way instead of a separate follow-up
 * message (unlike `openai-chat.ts`/`azure-chat.ts`).
 */
export async function executeGoogleToolCalls({ executeTool, calls, onEvent }: { executeTool: GoogleToolExecutor; calls: readonly GoogleToolCall[]; onEvent: (event: GoogleTurnEvent) => void }, _optional: Record<string, never> = {}
): Promise<GoogleToolExecutionOutcome> {
  const functionResponseParts: GooglePart[] = [];
  const followUpParts: GooglePart[] = [];
  await executeTool.prepareMessage?.(calls);
  for (const call of calls) {
    const result = await executeTool(call);
    const sanitized = sanitizeGoogleToolResult(result);
    onEvent({ type: 'tool_result', toolUseId: call.id, content: recordedToolContent({ content: sanitized.content }), isError: sanitized.isError });
    const split = splitGoogleToolResultContent(sanitized.content);
    functionResponseParts.push({
      functionResponse: {
        name: call.name,
        id: call.id,
        response: { content: split.responseContent, isError: sanitized.isError },
      },
    });
    if (split.imageParts.length > 0) {
      // Attribution label — see module doc for why an unlabeled image is unsafe here.
      followUpParts.push({ text: `Image output from tool \`${call.name}\` (tool_call_id: ${call.id}):` });
      followUpParts.push(...split.imageParts);
    }
  }
  return { functionResponseParts, followUpParts };
}

/** A content-free response fails on the first request; after tools, only with a provider reason
 * other than STOP, because a STOP there can be a valid tool-only turn. O(text) for the trim; no effects. */
function isFailedEmptyGoogleTurn(
  { toolTurns, outcome }: { toolTurns: number; outcome: SingleRequestOutcome },
  _options = {},
): boolean {
  if (outcome.toolCalls.length > 0 || outcome.text.trim()) return false;
  return toolTurns === 0 || (outcome.finishReason !== null && outcome.finishReason !== 'STOP');
}

/** Why a settled request cannot be acted on, or `null` when it can. */
function googleTurnFailure({ toolTurns, outcome }: { toolTurns: number; outcome: SingleRequestOutcome }): string | null {
  const reason = outcome.finishReason ?? 'missing finish reason';
  // A function call is only usable once the reply closes normally. Without a finish reason the
  // stream was cut short; any reason but STOP means Gemini refused or rejected the reply.
  if (outcome.toolCalls.length > 0 && outcome.finishReason?.toUpperCase() !== 'STOP') {
    return `Google requested tools without finishing the reply normally (${reason})`;
  }
  if (outcome.finishReason === null && outcome.text.trim()) return 'Google stream ended before a finish reason';
  return isFailedEmptyGoogleTurn({ toolTurns, outcome }) ? `Google returned no text or tool calls (${reason})` : null;
}

/**
 * Runs a full Gemini `streamGenerateContent` turn, including the
 * tool-execution loop when `options.executeTool` is supplied and the model
 * requests a function call. See `anthropic-messages.ts#runAnthropicToolTurn`'s
 * doc for the shared event-stream/`ended`-flag contract this mirrors.
 * An initial response without text or calls emits an error with its provider finish reason,
 * not a successful stop. So does a later empty response with a reason other than STOP. Tool-only
 * turns ending in STOP remain valid: the host may already have acted on them.
 */
export async function runGoogleToolTurn(requiredArgs: Pick<GoogleTurnOptions, "apiKey" | "model" | "contents" | "onEvent">, optionalArgs: Omit<GoogleTurnOptions, "apiKey" | "model" | "contents" | "onEvent"> = {}): Promise<GoogleTurnResult> {
  const options: GoogleTurnOptions = { ...optionalArgs, ...requiredArgs };
  const retry = createStrictToolRetry({ protocol: 'google', onSchemaFallback: options.onSchemaFallback });
  const maxToolTurns = options.maxToolTurns ?? DEFAULT_MAX_TOOL_TURNS;
  const executeTool = options.executeTool;

  const endGuard = createTurnEndGuard<GoogleTurnEvent>({ onEvent: options.onEvent, makeEndEvent: providerEndEvent });
  const emitEnd = endGuard.emitEnd;
  let contents = options.contents.slice();
  let toolTurns = 0;
  let lastFinishReason: string | null = null;

  /** `'error'` (after reporting it) for a failed content-free turn or one that cannot be acted on, else the regular loop exit reason. */
  const turnExitReason = (outcome: SingleRequestOutcome, turns: number) => {
    const reason = providerToolLoopExitReason({ requestsTools: true, toolCallCount: outcome.toolCalls.length, toolTurns: turns, maxToolTurns }, { finishReason: outcome.finishReason });
    // Thinking alone can exhaust the output budget. Treat that as a cutoff even with no visible text.
    if (reason === 'output_limit') return reason;
    // Thinking can consume the entire output budget without producing any answer. Preserve
    // the reason for operator diagnostics rather than turning a content-free response into stop.
    const failure = googleTurnFailure({ toolTurns: turns, outcome });
    if (failure === null) return reason;
    options.onEvent({ type: 'error', message: redactSecrets({ input: failure }, { exactSecrets: [options.apiKey] }) });
    return 'error' as const;
  };
  while (true) {
    const outcome = await runSingleGoogleRequest(options, contents, emitEnd, retry);
    lastFinishReason = outcome.finishReason;

    const verdict = toolLoopVerdict({ ended: endGuard.hasEnded(), hasExecutor: Boolean(executeTool), exitReason: () => turnExitReason(outcome, toolTurns) });
    if (verdict.stop || !executeTool) {
      // A completed provider request still reports its calls at the host tool-step limit.
      // Output truncation can cut the arguments short, so that verdict publishes none.
      if (verdict.emit === 'stop' || verdict.emit === 'max_tool_turns') {
        emitPendingToolUseEvents({ toolCalls: outcome.toolCalls, onEvent: options.onEvent });
      }
      if (verdict.emit) emitEnd(verdict.emit);
      break;
    }
    toolTurns += 1;
    emitPendingToolUseEvents({ toolCalls: outcome.toolCalls, onEvent: options.onEvent });

    const modelParts = buildGoogleAssistantParts({ text: outcome.text, toolCalls: outcome.toolCalls });
    const batch = await endGuard.runTools(options.signal, executeTool, guarded =>
      executeGoogleToolCalls({ executeTool: guarded, calls: outcome.toolCalls, onEvent: options.onEvent }));
    if (!batch) break;
    const { functionResponseParts, followUpParts } = batch;

    contents = [
      ...contents,
      { role: 'model', parts: modelParts },
      // `inlineData` parts ride in the same `Content` as the `functionResponse` parts they belong
      // to — no separate follow-up message needed here, unlike `openai-chat.ts` (see module doc's
      // "No documented way to attach an image to a functionResponse" section for why).
      { role: 'user', parts: [...functionResponseParts, ...followUpParts] },
    ];
  }

  return { finishReason: lastFinishReason, toolTurns };
}
