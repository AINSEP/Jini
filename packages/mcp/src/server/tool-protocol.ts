/**
 * @module @jini-ai/mcp/server/tool-protocol
 *
 * The pure, SDK-connection-free half of the MCP tool-hosting mechanism: the
 * `McpToolDef` contract a caller registers tools against, `tools/list`
 * projection, and `tools/call` dispatch (look up a tool by name, run its
 * handler, wrap the result). None of this touches `@modelcontextprotocol/sdk`'s
 * `Server`/transport classes or the network — a tool `handler` is just
 * `({ args, ctx }) => value | Promise<value>` that either returns a
 * JSON-serializable payload (wrapped as a successful MCP result) or throws
 * (wrapped as an `{isError:true}` MCP result). `./tool-server.js` is the thin
 * layer that wires this to a real `Server` + `StdioServerTransport`.
 *
 * ## The one exception to "wrapped as a successful MCP result"
 *
 * {@link okResult} used to JSON.stringify every non-string payload unconditionally, which is exactly
 * right for the overwhelming majority of handlers (plain JSON — an id, a list, a count) but wrong
 * for a handler whose payload IS already a well-formed MCP content envelope (`{content: [...]}` of
 * recognized block types). Stringifying that flattens a typed `image` block into an inert
 * base64-in-quotes string the client can no longer render or hand to a vision model — the exact bug
 * `execute_delegated_tool` (`../tools/delegated-tool.js`) hit: `@jini-ai/daemon`'s
 * `delegated-tool-bridge.ts` already keeps an image block in its returned `ToolExecutionResult.output`
 * (it is model-safe per that package's `tool-result-surfaces.ts`), but this module still turned it
 * back into text on the way out. It is also how a **human-confirmation token reached model-visible
 * text** in a separate, traced incident ( Decision 5): a `resource` block carrying the token
 * fell to the same stringify path because an earlier version of this fix only recognized `text` and
 * `image`, and `resource` was not yet in that hand-rolled allowlist.
 *
 * {@link okResult} now recognizes a `content` array whose every entry validates against the pinned
 * `@modelcontextprotocol/sdk`'s own `ContentBlockSchema` — the same union the SDK itself defines
 * `CallToolResultSchema.content` against — and passes such an envelope through verbatim instead of
 * stringifying it. Deferring to the SDK's schema rather than re-implementing a per-type shape check
 * here means every block type the pinned protocol version defines (`text`, `image`, `audio`,
 * `resource`, `resource_link` as of `@modelcontextprotocol/sdk@^1.29.0`) is recognized automatically,
 * and a future SDK upgrade that adds another block type is picked up the same way, without another
 * hand-edit to this module. Whitelist, not blacklist: a `content` array holding even one entry that
 * does not validate falls back to the stringify path, so a malformed block is never forwarded as if it
 * were valid protocol output. What this does **not** guarantee: a block type the pinned SDK does not
 * yet know about (a real future MCP protocol addition ahead of this dependency) still falls back to
 * stringify until the SDK dependency itself is upgraded — this fix converts "remember to update this
 * allowlist" into "remember to bump the SDK", not into an unconditional guarantee. It also does not
 * (and cannot) judge intent: a handler that puts a secret inside an otherwise well-formed `text` block
 * will still have it pass through as designed — withholding a value from the model is the handler's
 * responsibility ( Decision 4), not this generic wrapper's.
 * See docs/decisions/DR-002-protocol-resource-boundary.md.
 */
import { defineTool, type AssistantApprovalCopy } from '@jini-ai/core';
import { ClientFacingError, statusForError } from '@jini-ai/core/contracts/server';
import { ToolInputError, batchOutcomeFor, isNonArrayRecord, isReadOnlyTool, normalizeToolInput, projectToolRegistration, type ToolDescriptor, type ToolProjectionInput } from '@jini-ai/core';
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import { clampDeclaredBounds, formatNormalizationNotes } from '@jini-ai/core/tool-input-repairs';
import { unknownToolSentence } from '@jini-ai/core/tool-call-text';
import { commandRecoveryText, type CommandInputRecovery } from '@jini-ai/core';
import { buildCommandRecovery, scopeNestedSchemaRefs, type OutputUnit } from '@jini-ai/core/tool-command-validation';
import { compileToolSchema, inspectCommand } from './command-validation.js';
import { isCommandRefusal } from './command-refusal.js';
import { isPassthroughContentBlock, parseMcpToolInputSchema, type CallToolResult, type Tool } from './adapters/sdk-wire.js';
import { argumentShapeMessage, normalizeToolArguments, resolveMcpToolName, withArgumentContract, type McpToolArgumentContract } from './tool-arguments.js';
import { DaemonHttpError, DaemonRequestTimeout, readDaemonIncident, readDaemonRefusalCopy, safeDiagnostic, type DaemonRequestOptions } from './daemon-client.js';
import { bestEffort, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { formatIncidentCopy, UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { withSupportReference } from './support-reference.js';
import { reclassifyToolError, type ModelFacingErrorRule } from '@jini-ai/core/model-facing-tool-errors';

const observerLogger = createConsoleLogger({ prefix: 'mcp' });

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Why a described tool was not published as its own tool: a full list, a full schema budget, or no such descriptor. */
type ToolPublicationSkipReason = 'tool-limit' | 'schema-byte-limit' | 'not-found';

/** The outcome of publishing one described tool. */
export type ToolPublication = { readonly wireName: string } | { readonly skipped: ToolPublicationSkipReason };

/** What every tool handler receives alongside its parsed arguments. */
export interface McpToolContext {
  readonly assistantApproval?: AssistantApprovalCopy;
  /** Only explicit null delegates to normal dispatch. The hook owns single-target execution. */
  readonly deleteApproval?: (
    call: { name: string; input: unknown; signal?: AbortSignal },
    execute: (input: Record<string, unknown>) => Promise<void>,
  ) => Promise<readonly { status: string; path: string }[] | null>;
  readonly reporter?: Pick<ErrorReporter, 'record'>;

  /** Resolve MCP-local names through the hosting server; undefined leaves daemon dispatch intact. */
  readonly callLocalTool?: (required: {
    name: string; input: Record<string, unknown>; requireReadOnly: boolean; assistantApproval?: AssistantApprovalCopy;
  }, optional?: Record<string, never>) => Promise<CallToolResult | undefined>;
  /**
   * Publishes a successfully described, host-owned descriptor in this server run only, and says what happened:
   * the wire name it is now called by (an already published tool answers with its existing name), or why it was
   * not published, so the caller can tell the model to use the gateway instead of promising a tool that is not there.
   */
  readonly publishTool?: (required: { descriptor: ToolDescriptor }, optional?: Record<string, never>) => Promise<ToolPublication>;
  /** Report ignored discovery metadata to the host, without blocking publication. */
  readonly reportIgnoredExample?: (required: { descriptor: ToolDescriptor; reason: string }) => void;
  /** Host registration metadata, supplied outside model-controlled arguments. */
  readonly diagnosticToolIds?: readonly string[];
  /** The resolved daemon HTTP base URL (no trailing slash), fixed for the lifetime of one server run. */
  readonly baseUrl: string;
  /** Defaults to the global `fetch`; threaded through so a host can inject its own (e.g. for tests). */
  readonly fetchImpl: typeof fetch;
  /**
   * Headers every daemon call must carry — in practice `{ Authorization: 'Bearer <token>' }` when the
   * spawning daemon gave this process a credential (`JINI_DAEMON_TOKEN`). Empty/absent when it did
   * not, which is the pre-existing behavior for a daemon whose `/api` surface trusts loopback.
   *
   * Read it via {@link daemonCallOptions} rather than by hand — see that function's doc.
   */
  readonly authHeaders?: Readonly<Record<string, string>>;
  /**
   * The MCP request's cancellation signal (the SDK's `extra.signal`), set per tool call. It fires
   * when the client cancels the call (`notifications/cancelled`, including its own per-tool
   * timeout). Forwarded to every daemon request by {@link daemonCallOptions}, so an abandoned call
   * drops its HTTP request and the daemon aborts the tool, which expires any dialog it holds open.
   * Without it, a human could answer that dialog after the model was told the call failed.
   */
  readonly signal?: AbortSignal;
}

/**
 * Maps a tool context onto the `DaemonRequestOptions` every daemon call needs.
 *
 * **Use this instead of writing `{ fetchImpl: ctx.fetchImpl }` inline.** Both fields have to travel
 * together on every call, and the failure mode when one is forgotten is not a compile error but a
 * silent 401 from that one tool while every other tool keeps working — the kind of bug that reaches
 * a user as "some of these tools just don't do anything". Routing every call site through one
 * mapping means a newly added tool is authenticated by construction.
 *
 * @param ctx - The context handed to a tool or resource handler.
 * @returns Options carrying the injected `fetch` and, when present, the auth headers.
 * @complexity O(h) to copy h configured headers; no I/O.
 * @overallScore 100/100
 */
export function daemonCallOptions({ ctx }: { ctx: McpToolContext }, _options = {}): DaemonRequestOptions & { fetchImpl: typeof fetch } {
  return {
    fetchImpl: ctx.fetchImpl,
    ...(ctx.diagnosticToolIds !== undefined ? { diagnosticToolIds: ctx.diagnosticToolIds } : {}),
    ...(ctx.authHeaders !== undefined ? { headers: { ...ctx.authHeaders } } : {}),
    ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
  };
}

/**
 * One MCP tool a `createMcpToolServer` caller registers. `name` must be unique within a given
 * tool list (`buildToolIndex` throws otherwise — a caller bug, not something to silently drop).
 * `handler` returns a JSON-serializable payload on success or throws an `Error` (or any value —
 * non-`Error` throws are stringified) on failure; both are converted to the matching MCP
 * `CallToolResult` shape by {@link handleToolCall}, so individual tools never construct MCP
 * protocol objects themselves.
 */
export interface McpToolDef<Args extends Record<string, unknown> = Record<string, unknown>> extends McpToolArgumentContract {
  /** Server-side input recovery metadata for a published concrete command, not a wire tool field. */
  readonly commandDescriptor?: ToolDescriptor;
  readonly unavailableReason?: string;
  /** Domain refusals whose words have been reviewed for model-facing output. */
  readonly modelFacingErrors?: readonly ModelFacingErrorRule[];
  /** Local diagnostics only. The SDK never publishes this callback. */
  readonly observeCall?: (event: {
    name: string; ctx: McpToolContext; input: unknown; result: CallToolResult; durationMs: number;
  }) => void | Promise<void>;

  readonly purpose?: string;
  readonly metadata?: NonNullable<ToolDescriptor['metadata']>;
  readonly inputExample?: NonNullable<ToolDescriptor['inputExample']>;
  readonly name: string;
  readonly description: string;
  readonly annotations?: Tool['annotations'];
  /** URI of a registered MCP Apps HTML resource accompanying the normal tool result. */
  readonly uiResourceUri?: string;
  /** A delegated gateway resolves its canonical name at dispatch, after any local routing. */
  readonly resolvesDeleteTarget?: true;
  readonly handler: (requiredArgs: { args: Args; ctx: McpToolContext }) => Promise<unknown> | unknown;
}

/** Apply the registry's description checks to the MCP tool's wire name. */
export function defineMcpTool(tool: McpToolDef & { purpose: string }) {
  defineTool({ ...tool, id: tool.name, purpose: tool.purpose });
  return tool;
}

/** Expose an admitted registered tool through the host's existing gated dispatcher. */
export function projectMcpRegistration(required: ToolProjectionInput): McpToolDef | undefined {
  const projected = projectToolRegistration(required);
  if (!projected) return undefined;
  const { descriptor } = required.registration;
  const { id, description } = descriptor;
  const inspection = inspectCommand(descriptor);
  const schema = inspection.descriptor.inputSchema;
  const inputSchema = parseMcpToolInputSchema({ toolId: id, inputSchema: schema });
  return {
    name: id,
    description: description ?? id,
    // Keep the registered schema intact after validating its MCP shape.
    // Command inspection has already separated discovery metadata from the input contract.
    inputSchema: schema as typeof inputSchema,
    commandDescriptor: inspection.descriptor,
    ...('reason' in inspection ? { unavailableReason: inspection.reason } : {}),
    argumentNormalization: { schemaInput: true },
    annotations: { readOnlyHint: isReadOnlyTool({ descriptor }) },
    handler: ({ args }) => projected.execute(args),
  };
}

/**
 * True when `payload` is already a well-formed MCP content envelope safe to hand back to the client
 * unchanged: a record whose `content` field is an array, and every entry in it is a recognized,
 * well-formed block (see {@link isPassthroughContentBlock}). A payload that merely has an array
 * FIELD named `content` for unrelated reasons (an ordinary JSON object happening to use that name)
 * will not match unless every entry also happens to look like a content block — the same duck-typed
 * convention `@jini-ai/daemon`'s `tool-result-media.ts`/`tool-result-surfaces.ts` already apply to
 * this identical envelope shape one layer up, kept consistent here rather than reinvented.
 */
function isMcpContentEnvelope(payload: unknown): payload is Record<string, unknown> & { content: CallToolResult['content'] } {
  const checked = { value: payload };
  if (!isNonArrayRecord(checked)) return false;
  const content = checked.value['content'];
  return Array.isArray(content) && content.every(block => isPassthroughContentBlock({ block }));
}

/**
 * Preserve sibling fields as text because the wire envelope has no slots for them. Every sibling is
 * kept, as the daemon's BYOK path does; only those with their own slot (`content`, `isError`,
 * `structuredContent`) and client metadata (`_meta`) stay out of the text. A failed batch's own
 * markers (`batch`, `status`, `outcome`) also stay out: `isError` and its evidence block carry them.
 */
function mcpContentWithDiagnostics(payload: Record<string, unknown> & { content: CallToolResult['content'] }): CallToolResult['content'] {
  const { content, isError: _isError, _meta, structuredContent: _structured, untrusted, ...siblings } = payload;
  // The projected envelope has no `results`, so read the outcome marker itself.
  if (siblings['outcome'] === 'partial_failure' || siblings['outcome'] === 'error') {
    delete siblings['batch'];
    delete siblings['status'];
    delete siblings['outcome'];
  }
  const diagnostics = JSON.stringify(siblings);
  const blocks = diagnostics === '{}' ? content : [...content, { type: 'text' as const, text: diagnostics }];
  // A federated result with images carries its text and structured data here, already inside the
  // untrusted-data boundary. Send it verbatim so the boundary's delimiters survive.
  return typeof untrusted === 'string' && untrusted ? [...blocks, { type: 'text', text: untrusted }] : blocks;
}

/** A payload is an error when it flags itself so or reports a failed batch outcome. */
function isErrorPayload({ payload }: { payload: unknown }, _optional = {}): boolean {
  const outcome = batchOutcomeFor({ output: payload });
  const flaggedError = typeof payload === 'object' && payload !== null && 'isError' in payload && payload.isError === true;
  return flaggedError || outcome === 'partial_failure' || outcome === 'error';
}

/**
 * Wraps a tool result as an MCP `CallToolResult`, preserving explicit errors and failed batch outcomes.
 *
 * A payload that is already a well-formed MCP content envelope (see {@link isMcpContentEnvelope}) is
 * returned with its existing `content` blocks, so a typed block inside it — `image`, `resource`, or any
 * other block the pinned SDK's `ContentBlockSchema` recognizes — reaches the client as a real content
 * block rather than flattened text (see this module's own doc for the bug this closes). Every other
 * payload keeps the original behavior: a string passes through as one text block; anything else is
 * JSON-stringified (compact, no indentation) into one.
 *
 * @complexity O(n) in the number of content-array entries, only when `payload` already looks like an
 * envelope or batch; O(1) otherwise.
 */
export function okResult({ payload }: { payload: unknown }): CallToolResult {
  const isError = isErrorPayload({ payload });
  const notes = normalizationNotesFor(payload);
  if (isMcpContentEnvelope(payload)) {
    return appendNormalizationNotes({ content: mcpContentWithDiagnostics(payload),
      ...(isNonArrayRecord({ value: payload.structuredContent }) ? { structuredContent: payload.structuredContent as Record<string, unknown> } : {}),
      ...(isError ? { isError: true } : {}) }, notes);
  }
  // Compact on the wire: indentation made nested results ~2.5x larger for the model to read. A view
  // that shows a result to a person re-indents it at render time (`@jini-ai/chat`'s
  // `formatToolOutputForDisplay`).
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return appendNormalizationNotes({ content: text === undefined ? [] : [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}) }, notes);
}

// Trusted repairs ride on an enumerable private symbol. Paging and marker spreads keep it,
// JSON drops it, and a host's string-keyed wire metadata is never a source of repairs.
const trustedNotes = Symbol('normalization notes');
type WithNormalizationNotes = { [trustedNotes]?: readonly string[] };
const NORMALIZATION_NOTES = 'jini/normalizationNotes';

export function readNormalizationNotes(value: unknown): readonly string[] {
  return Array.isArray(value) && value.every(note => typeof note === 'string') ? value : [];
}

export function normalizationNotesFor(result: unknown): readonly string[] {
  const checked = { value: result };
  return isNonArrayRecord(checked) ? (checked.value as WithNormalizationNotes)[trustedNotes] ?? [] : [];
}

/** Internal carrier for repairs from Jini's argument normalizers or the daemon response. */
export function appendNormalizationNotes<Result extends object>(result: Result, notes: readonly string[]): Result {
  return notes.length ? { ...result, [trustedNotes]: [...normalizationNotesFor(result), ...notes] } : result;
}

function withoutWireNormalizationNotes<Result extends { _meta?: unknown }>(result: Result): Result {
  const meta = { value: result._meta };
  if (!isNonArrayRecord(meta) || !(NORMALIZATION_NOTES in meta.value)) return result;
  const { [NORMALIZATION_NOTES]: _discarded, ...other } = meta.value;
  const { _meta: _original, ...payload } = result;
  return (Object.keys(other).length ? { ...payload, _meta: other } : payload) as Result;
}

/** Materialize wire metadata and render once. Provider callers read the private carrier instead. */
export function renderNormalizationNotes(result: CallToolResult): CallToolResult {
  const { [trustedNotes]: notes = [], ...wire } = result as CallToolResult & WithNormalizationNotes;
  const text = formatNormalizationNotes(notes);
  const clean = withoutWireNormalizationNotes(wire);
  return text === undefined ? clean : { ...clean, _meta: { ...clean._meta, [NORMALIZATION_NOTES]: notes },
    content: [...clean.content, { type: 'text', text }] };
}

/** Wraps a tool failure as an MCP `isError` result. */
export function errorResult({ message }: { message: string }): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** The descriptor is public to the admitted caller. Keep it intact in the text-only client path. */
export function commandRecoveryResult({ recovery }: { recovery: CommandInputRecovery }): CallToolResult {
  return { isError: true, structuredContent: recovery, content: [{ type: 'text',
    text: commandRecoveryText({ recovery }) }] };
}

function argumentErrorResult({ tool, message }: { tool: McpToolDef; message: string }): CallToolResult {
  if (!tool.argumentNormalization?.foldIntoInput) return errorResult({ message });
  // Folding is also available to wrappers without a command ID. Offer this repair only when the schema has it.
  const recovery = Object.hasOwn(tool.inputSchema.properties ?? {}, 'toolId')
    ? '\nSupply the command ID as `toolId` and its arguments in the nested `input` object.'
    : '';
  const result = errorResult({ message: message + recovery });
  return { ...result, structuredContent: { failureStage: 'invalid_envelope', ...(recovery ? { code: 'EXPECTED_TOOL_ID_INPUT_OBJECT' } : {}) },
    content: [...result.content, { type: 'text', text: '[jini:invalid_envelope]' }] };
}

/** Returns a validated non-empty string, or throws the existing caller-facing error. */
export function requireString({ value, name }: { value: unknown; name: string }): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ToolInputError({ message: `${name} is required (string).` });
  }
  return value;
}

/** Each tool's input schema as published and validated: embedded `$defs` refs scoped (see schema-ref-scope.ts). */
const wireSchemas = new WeakMap<McpToolDef, McpToolDef['inputSchema']>();

function wireInputSchema(tool: McpToolDef): McpToolDef['inputSchema'] {
  let schema = wireSchemas.get(tool);
  if (schema === undefined) {
    schema = scopeNestedSchemaRefs({ schema: tool.inputSchema });
    wireSchemas.set(tool, schema);
  }
  return schema;
}

/** Projects a tool list into the `Tool[]` shape `tools/list` returns. */
export function toolsToList(
  { tools }: { tools: readonly McpToolDef[] },
  { hasDeleteApproval = false, includeAppMetadata = false }: { hasDeleteApproval?: boolean; includeAppMetadata?: boolean } = {},
): Tool[] {
  return tools.map((tool) => ({
    name: tool.name,
    // The hook classifies calls using their arguments, which aren't available during listing.
    description: hasDeleteApproval && tool.annotations?.readOnlyHint !== true
      ? `${tool.description}\nFor a delete tool that accepts multiple paths, pass every path you intend to delete in one call so the approval card can list them together.`
      : tool.description,
    inputSchema: wireInputSchema(tool),
    ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
    // A text-only client still receives the same tool and its normal result.
    ...(includeAppMetadata && tool.uiResourceUri !== undefined ? { _meta: { ui: { resourceUri: tool.uiResourceUri } } } : {}),
  }));
}

/** Builds a name -> def lookup, throwing if two tools in `tools` share a name (a caller-configuration bug, surfaced eagerly at server-construction time rather than silently letting the second registration shadow the first). */
export function buildToolIndex({ tools }: { tools: readonly McpToolDef[] }): Map<string, McpToolDef> {
  const index = new Map<string, McpToolDef>();
  for (const tool of tools) {
    if (index.has(tool.name)) {
      throw new Error(`createMcpToolServer: duplicate tool name "${tool.name}"`);
    }
    index.set(tool.name, tool);
  }
  return index;
}

/** Normalize registry-tool input through its existing owner before strict transport validation.
 * MCP-local wrapper tools retain their own alias/folding contract. Domain hooks and permission
 * checks remain in the daemon; this pass reads only the published schema.
 * @returns A detached argument object and value-free normalization notes.
 * @throws Input errors before any handler or daemon request.
 * @complexity Core's bounded schema walks plus O(k) wrapper keys; no I/O.
 */
async function normalizeCallArguments(
  { tool, rawArgs }: { tool: McpToolDef; rawArgs: unknown }, _options: Record<string, never> = {},
): Promise<{ args: Record<string, unknown>; notes: readonly string[] }> {
  const args = normalizeToolArguments({ tool, rawArgs });
  if (tool.argumentNormalization?.clamp) {
    // Local tools opt in to the clamp alone: the rest of their refusal texts stay as they are.
    const clamped = clampDeclaredBounds({ input: args, inputSchema: tool.inputSchema });
    return { args: clamped.input as Record<string, unknown>, notes: clamped.notes };
  }
  if (!tool.argumentNormalization?.schemaInput) return { args, notes: [] };
  const normalized = await normalizeToolInput({ input: args, registration: { descriptor: { id: tool.name, inputSchema: tool.inputSchema } } },
    { deferUnknownFields: tool.commandDescriptor !== undefined });
  const input = { value: normalized.input };
  if (!isNonArrayRecord(input)) throw new Error('normalization must produce one input object');
  return { args: input.value, notes: normalized.notes };
}

/** Format a refused normalization with the same bounded contract used by schema validation.
 * Registry tools need the full contract to repair aliases; MCP-local wrapper diagnostics keep
 * their established messages. No supplied argument values are added to the diagnostic.
 * @returns An MCP error result; never executes a handler.
 * @complexity O(s) for s schema bytes plus bounded text sanitization.
 */
function normalizationErrorResult(
  { tool, error, diagnosticToolIds }: { tool: McpToolDef; error: unknown; diagnosticToolIds: readonly string[] },
  _options: Record<string, never> = {},
): CallToolResult {
  const message = error instanceof ToolInputError ? error.message : 'Supply a valid JSON object.';
  const diagnostic = tool.argumentNormalization?.schemaInput ? withArgumentContract({ message, inputSchema: wireInputSchema(tool) }) : message;
  return argumentErrorResult({ tool, message: `invalid arguments for ${tool.name}: ${sanitizeUntrustedText({ text: diagnostic }, { diagnosticToolIds, maxLength: 4608 })}` });
}

function validationErrorResult({ tool, errors, diagnosticToolIds, args }: {
  tool: McpToolDef; errors: readonly OutputUnit[]; diagnosticToolIds: readonly string[]; args: Record<string, unknown>;
}): CallToolResult {
  if (tool.commandDescriptor) {
    const inspected = inspectCommand(tool.commandDescriptor);
    if ('reason' in inspected) return errorResult({ message: inspected.reason });
    return commandRecoveryResult({ recovery: buildCommandRecovery({ command: inspected.command, issues: errors, input: args }) });
  }
  const message = argumentShapeMessage({ errors, inputSchema: wireInputSchema(tool) }, {
    includeContract: tool.argumentNormalization?.schemaInput === true, isKnownTool: id => diagnosticToolIds.includes(id),
  });
  return argumentErrorResult({ tool, message: `invalid arguments for ${tool.name}: ${sanitizeUntrustedText({ text: message }, { diagnosticToolIds, maxLength: 4608 })}` });
}

/**
 * `tools/call` dispatch: looks up `name` in `tools`, normalizes aliases/wrapper input, then
 * validates the canonical arguments against the tool's
 * declared `inputSchema`, runs its handler, and converts the outcome to a `CallToolResult` — an
 * unknown tool name, a schema violation, or a thrown error all produce an `{isError:true}` result
 * rather than rejecting, matching MCP's convention that tool failures are protocol-level results,
 * not JSON-RPC errors. Schema validation runs before every handler. Declared refusals retain
 * bounded guidance. Unexpected handler errors carry fixed copy and an incident reference.
 * Set `renderNotes: false` when the result still has to pass through another tool or a renderer.
 */
export async function handleToolCall(
  { name, tools, ctx }: { name: string; tools: ReadonlyMap<string, McpToolDef>; ctx: McpToolContext },
  { rawArgs, observeUnknownCall, renderNotes = true }: {
    rawArgs?: Record<string, unknown> | undefined; observeUnknownCall?: McpToolDef['observeCall']; renderNotes?: boolean;
  } = {},
): Promise<CallToolResult> {
  const diagnosticToolIds = [...tools.keys(), ...(ctx.diagnosticToolIds ?? [])];
  ctx = { ...ctx, diagnosticToolIds };
  const tool = tools.get(resolveMcpToolName({ name }, { isRegistered: candidate => tools.has(candidate) }));
  const observer = tool ? tool.observeCall : observeUnknownCall;
  const started = performance.now();
  const result = tool ? await callKnownTool({ tool, ctx, rawArgs, diagnosticToolIds })
    : errorResult({ message: unknownToolSentence({ toolId: name, candidates: [...tools.keys()] }) });
  if (observer) {
    void bestEffort({ work: () => observer({ name: tool?.name ?? name, ctx, input: rawArgs, result, durationMs: performance.now() - started }),
      step: 'Observe command call', logger: observerLogger });
  }
  return renderNotes ? renderNormalizationNotes(result) : result;
}

async function callKnownTool({ tool, ctx, rawArgs, diagnosticToolIds }: {
  tool: McpToolDef; ctx: McpToolContext; rawArgs: Record<string, unknown> | undefined; diagnosticToolIds: readonly string[];
}): Promise<CallToolResult> {
  if (tool.unavailableReason !== undefined) return errorResult({ message: tool.unavailableReason });
  // Normalization and schema validation share an error boundary; handlers run only afterward.
  // See docs/decisions/DR-005-proxy-argument-shapes.md.
  let validatedArgs: Record<string, unknown>;
  let normalizationNotes: readonly string[];
  try {
    const { args, notes } = await normalizeCallArguments({ tool, rawArgs: rawArgs ?? {} });
    const validation = compileToolSchema({ schema: tool.inputSchema }).validate(args);
    if (!validation.valid) return validationErrorResult({ tool, errors: validation.errors, diagnosticToolIds, args });
    validatedArgs = args;
    normalizationNotes = notes;
  } catch (err) {
    return normalizationErrorResult({ tool, error: err, diagnosticToolIds });
  }
  try {
    const result = await dispatchValidated(tool, ctx, validatedArgs);
    const wrapped = okResult({ payload: result });
    // callLocalTool can return an already-normalized result. Keep its inner repairs before ours.
    return appendNormalizationNotes(wrapped, normalizationNotes);
  } catch (err) {
    return toolCallFailure({ error: reclassifyToolError({ err, rules: tool.modelFacingErrors ?? [] }), ctx });
  }
}

async function dispatchValidated(tool: McpToolDef, ctx: McpToolContext, args: Record<string, unknown>) {
  // The gateway applies the same check at its final canonical destination.
  if (tool.resolvesDeleteTarget) return tool.handler({ args, ctx });
  return dispatchWithDeleteApproval({ name: tool.name, input: args, ctx }, async single => {
    // A split batch must still satisfy the original tool's schema.
    if (single !== args && !compileToolSchema({ schema: tool.inputSchema }).validate(single).valid) {
      throw new Error('Invalid single-target arguments');
    }
    return tool.handler({ args: single as Record<string, unknown>, ctx });
  });
}

export async function dispatchWithDeleteApproval(
  { name, input, ctx }: { name: string; input: unknown; ctx: McpToolContext },
  dispatch: (args: unknown) => Promise<unknown>,
) {
  if (!ctx.deleteApproval) return dispatch(input);
  const outcomes = await ctx.deleteApproval({ name, input, ...(ctx.signal ? { signal: ctx.signal } : {}) }, async single => {
    if (ctx.signal?.aborted) throw new Error('Cancelled delete');
    const payload = await dispatch(single);
    if (isErrorPayload({ payload })) throw new Error('Delete failed');
  });
  if (outcomes === null) return dispatch(input);
  const isError = !outcomes.length || outcomes.some(item => item.status !== 'deleted' && item.status !== 'missing');
  return { outcomes, isError };
}

export function mcpFailureReference(
  { error, step, operation, ctx }: { error: unknown; step: string; operation: string; ctx: McpToolContext },
): string {
  const upstream = readDaemonIncident({ error });
  if (upstream) return upstream;
  const options = daemonCallOptions({ ctx });
  const secrets = Object.values(options.headers ?? {});
  const exactSecrets = secrets.flatMap(value => [value, value.replace(/^(?:Bearer|Basic)\s+/i, '')]);
  const report = orFallbackSync({
    work: () => ctx.reporter?.record({ error, step, operation }, { exactSecrets }),
    fallback: undefined, step,
  });
  return report?.errorId ?? UNAVAILABLE_ERROR_ID;
}

function isDaemonRefusal(error: unknown): error is DaemonHttpError {
  return error instanceof DaemonHttpError && error.status >= 400 && error.status < 500 && error.code !== 'TOOL_EXECUTION_FAILED';
}

/** Only an approval timeout without an authenticated daemon receipt needs a local incident. */
function daemonRefusalResult({ error, ctx }: { error: DaemonHttpError; ctx: McpToolContext }): CallToolResult {
  if (error.conflict) {
    const { message, action } = error.conflict;
    return includeRefusalRecordIds({ ...errorResult({ message: `${message} ${action}` }), structuredContent: error.conflict }, error.recordIds);
  }
  if (error.status === 408 && error.code === 'TOOL_APPROVAL_TIMEOUT' && !readDaemonIncident({ error })) {
    const id = mcpFailureReference({ error, step: 'Wait for tool approval', operation: 'mcp.tool.call', ctx });
    const message = safeDiagnostic({ text: error.message }, daemonCallOptions({ ctx }));
    return errorResult({ message: formatIncidentCopy({ message, reference: id === UNAVAILABLE_ERROR_ID ? undefined : id }) });
  }
  const refusal = readDaemonRefusalCopy({ error });
  const result = refusal === undefined
    ? errorResult({ message: safeDiagnostic({ text: error.message }, daemonCallOptions({ ctx })) })
    : commandRefusalResult({ refusal, ctx });
  return includeRefusalRecordIds(result, error.recordIds);
}

function includeRefusalRecordIds(result: CallToolResult, recordIds: readonly string[] | undefined): CallToolResult {
  if (!recordIds) return result;
  // Many clients show the model only the text of an error, so the ids go there too.
  return { ...result, structuredContent: { ...result.structuredContent, recordIds },
    content: [...result.content, { type: 'text', text: `Record ids: ${recordIds.join(', ')}` }] };
}

function toolCallFailure({ error, ctx }: { error: unknown; ctx: McpToolContext }): CallToolResult {
  if (isCommandRefusal(error)) return commandRefusalResult({ refusal: error, ctx });
  if (error instanceof DaemonHttpError && error.commandRecovery) {
    return includeRefusalRecordIds(commandRecoveryResult({ recovery: error.commandRecovery }), error.recordIds);
  }
  if (error instanceof ClientFacingError && statusForError({ error: error.apiError }) < 500) {
    return commandRefusalResult({ refusal: error.apiError, ctx });
  }
  if (isDaemonRefusal(error)) return daemonRefusalResult({ error, ctx });
  if (error instanceof ToolInputError) {
    return errorResult({ message: safeDiagnostic({ text: error.message }, daemonCallOptions({ ctx })) });
  }
  const errorId = mcpFailureReference({ error, step: 'Run MCP tool', operation: 'mcp.tool.call', ctx });
  if (error instanceof DaemonRequestTimeout) {
    return errorResult({ message: formatIncidentCopy({
      message: "The wait for the tool's reply timed out. Check the chat or admin to see what happened before trying again.",
      reference: errorId === UNAVAILABLE_ERROR_ID ? undefined : errorId,
    }) });
  }
  return errorResult({ message: withSupportReference({ message: 'The tool could not finish.', errorId }) });
}

function commandRefusalResult({ refusal, ctx }: { refusal: { code: string; message: string; userAction?: string | undefined }; ctx: McpToolContext }): CallToolResult {
  const options = daemonCallOptions({ ctx });
  const safe = (text: string) => safeDiagnostic({ text }, options);
  const { code, message, userAction } = refusal;
  const details = { code: safe(code), message: safe(message), ...(userAction === undefined ? {} : { userAction: safe(userAction) }) };
  const text = details.userAction === undefined ? details.message : `${details.message}\n${details.userAction}`;
  return { ...errorResult({ message: text }), structuredContent: details };
}
