/**
 * @module @jini-ai/mcp/server/tools/delegated-tool
 *
 * `execute_delegated_tool` and its read-only companion `execute_readonly_delegated_tool` — the
 * MCP-callback half of gap 3's continuation transport (see
 * `070311a07^:packages/daemon/source-map.md`'s "run/chat orchestration gap 3, part 1" addition and this
 * package's own dated section in `archived provenance ledger` for the rest of the spike). The swarm-consensus
 * Final Recommendation asked for exactly this: "inject the already-shipped MCP host into one
 * MCP-capable CLI's launch config, prove a tool round-trip through the existing
 * `delegated-tool-bridge.ts`." Where `../tools/run-tools.js`'s tools proxy generic
 * run-lifecycle HTTP endpoints, this tool proxies the new `POST /api/delegated-tool-calls`
 * daemon route (`packages/daemon/src/http/delegated-tools.ts`), which is the one and only thing that
 * calls into `createDelegatedToolBridge` (`packages/daemon/src/delegated-tool-bridge.ts`) — the
 * same `ToolExecutor` deny-by-default gate every other tool-execution path in this codebase
 * already uses. No parallel authorization mechanism is introduced anywhere on this path.
 *
 * Unlike every other tool this package ships (`run-tools.ts`'s five tools, plain static
 * objects), this one is a **factory**. The MCP server subprocess a `claude` run spawns via
 * `.mcp.json` (see `../../bin/serve.js`) is scoped to exactly one `runId` for its entire
 * lifetime — the daemon injected that run id into the subprocess's own environment at spawn
 * time, before the model ever said a word. `runId` is therefore closed over at construction
 * time, not accepted as a per-call tool argument: a model has no legitimate way to pick, or
 * need to know, which run it is currently inside, and letting it supply one would open a
 * confused-deputy path (one run's MCP subprocess executing a tool call "as" a different run).
 * `toolUseId` is likewise generated per call (`randomUUID` by default), not model-supplied — a
 * model has no legitimate reason to choose its own correlation id either.
 *
 * TWO defs, ONE code path. `createDelegatedGateway` builds both; the factories differ only in the
 * name/title/description they present and in whether the request carries `requireReadOnly: true`.
 * The read-only companion exists because MCP annotations are static per tool declaration — a
 * surface that promises "this only reads" can only be a second declaration, never a per-call mode —
 * and it ENFORCES that promise daemon-side rather than asserting it, because a `readOnlyHint: true`
 * tool that could still reach writes would launder a write past its caller's own safety gate. See
 * {@link createExecuteReadonlyDelegatedToolTool} for the failure that motivated it.
 */
import { delegatedResultMarker, readDelegatedOperationReceipt, type DelegatedOperationReceipt } from '@jini-ai/protocol';
import { isNonArrayRecord, isReadOnlyTool, projectFailedBatch, readAssistantApprovalCopy, type AssistantApprovalCopy, type ExposedToolDescriptor } from '@jini-ai/core';
import { parseMcpToolInputSchema } from '../adapters/sdk-wire.js';
import { inspectCommand } from '../command-validation.js';
import { randomUUID } from 'node:crypto';
import { postDaemonJson } from '../daemon-client.js';
import { appendNormalizationNotes, daemonCallOptions, defineMcpTool, dispatchWithDeleteApproval, readNormalizationNotes, requireString, type McpToolContext, type McpToolDef } from '../tool-protocol.js';
import { resolveMcpToolName } from '../tool-arguments.js';

/** Response shape `POST /api/delegated-tool-calls` (`packages/daemon/src/http/delegated-tools.ts`) returns. */
interface DelegatedToolExecuteResponse {
  readonly result: unknown;
  readonly operation?: DelegatedOperationReceipt;
}

/** Shared by legacy gateways and concrete definitions for every MCP-capable agent CLI. */
const APPROVAL_GUIDANCE = 'Never say an action has started until its tool result explicitly says it started. Before Confirm, a gated action has not started; independent writes and reads may continue, conflicting writes wait or get awaiting_approval with started:false. Report only the final result. The host shows any required approval card by itself; never say one "may" appear.';

/**
 * Unwraps a completed delegated call's `{executionId, status, output, ...}` envelope down to just
 * `output` when — and only when — `output` is itself an MCP content envelope (`{content: [...]}`).
 * Failed batches expose partial_failure/error and isError while retaining every item.
 * Every other shape (a non-completed status, a plain JSON `output` like a string or a list, no
 * `output` at all) is returned byte-identical to `result` — this is an additive unwrap, not a new
 * general response shape, so the existing "surfaces the result envelope unchanged" contract for an
 * ordinary tool call is untouched.
 * Carry repairs from the daemon envelope on a private symbol for the MCP edge. Host output
 * metadata is never a source of repairs.
 *
 * Why unwrap at all: `../tool-protocol.js`'s `okResult()` only recognizes an already-well-formed
 * content envelope AT THE TOP LEVEL of what a handler returns. Left wrapped inside
 * `{executionId, status, output}`, a genuine `image` block in `output.content` (kept there by
 * `@jini-ai/daemon`'s `delegated-tool-bridge.ts`, which treats `image` as model-safe — see that
 * package's `tool-result-surfaces.ts`) would still get JSON.stringified into inert text by
 * `okResult()`'s fallback path, because the wrapper object itself has no top-level `content` field
 * for it to recognize. Unwrapping here is what lets `okResult()`'s whitelist actually reach the
 * block the bridge already preserved.
 */
function unwrapMcpContentEnvelope(result: unknown): unknown {
  const checked = { value: result };
  if (!isNonArrayRecord(checked)) return result;
  const { output, normalizationNotes, ...record } = checked.value;
  const notes = readNormalizationNotes(normalizationNotes);
  const failure = projectFailedBatch({ output });
  if (failure) return failure.imageContent
    ? appendNormalizationNotes({ ...failure.fields, batch: true, content: failure.imageContent }, notes)
    : appendNormalizationNotes({ ...record, output, ...failure.fields }, notes);
  if (record['status'] !== 'completed') return result;
  const content = { value: output };
  if (!isNonArrayRecord(content) || !Array.isArray(content.value['content'])) return result;
  return appendNormalizationNotes(content.value, notes);
}

/**
 * Superseded 2026-11-03: human reading time is bounded by the run, not a wall-clock budget.
 * The historical reasoning below explains the former paired deadlines; it is not current policy.
 *
 * Historical rationale for the former bounded deadline, overriding `daemon-client.ts`'s 15 s default.
 *
 * That default is sized for "a slow tool call" — a tool doing work. It is the wrong shape for this
 * route, which is the one path in the system where a registered handler may legitimately be waiting
 * on a *person*: a tool that raises an MCP-UI surface parks until the human answers it, and a human
 * reading a dialog does not answer in fifteen seconds. Left at the default, every human-in-the-loop
 * tool call fails at 15 s regardless of what the human eventually clicks.
 *
 * Six minutes is a *backstop*, not a budget. It assumes the host runs a tighter total-lifetime
 * ceiling on the exchange itself, which ends the call with an explicit "no answer" outcome first;
 * the extra headroom here just guarantees the exchange is always what gives up. Six minutes also
 * stays inside every measured agent-CLI ceiling (Claude Code 30 min idle, Gemini CLI 10 min),
 * which is what keeps this hop from becoming the binding constraint.
 *
 * A host whose exchange ceiling differs should override it via `delegatedToolTimeoutMs` rather
 * than have its number encoded here — the engine has no way to know a given host's exchange
 * policy, and hard-coding one host's value in generic engine source is what this default replaced.
 *
 * This is also, transitively, the hard cap on a multi-turn human conversation driven from one tool
 * call: however many turns an exchange takes, they all happen inside this one request. Raising that
 * ceiling starts here, not in the exchange store.
 *
 * The cost is real and accepted: a genuinely hung daemon now hangs this call for six minutes rather
 * than fifteen seconds. The daemon-side alternative does not exist to lean on — `ToolDescriptor.timeoutMs`
 * is unset on every registration today, so `ToolExecutor` arms no timer of its own.
 */
export const DEFAULT_DELEGATED_TOOL_TIMEOUT_MS = null;

export interface CreateExecuteDelegatedToolToolRequiredArgs {
  /** The one run this MCP server process — and therefore this tool instance — is scoped to. */
  readonly runId: string;
}

/** Optional correlation-id source and deadline override. */
export interface CreateExecuteDelegatedToolToolOptions {
  /** Publish the validation schema alone on surfaces that send it with every request. */
  readonly compactInputSchema?: boolean;
  /** Caller-scoped, host-owned dispatch used by the shared app surface. */
  readonly dispatch?: (call: BoundCommandCall, ctx: McpToolContext) => Promise<unknown> | unknown;
  /** Generates each call's `toolUseId`. @default node:crypto randomUUID */
  readonly generateToolUseId?: (required: Record<string, never>) => string;
  /** Return the host's stable operation ID for this call, or undefined to use the legacy path. */
  readonly getOperationId?: (required: { runId: string; toolId: string; input: unknown }) => string | undefined;
  /**
   * Optional finite request deadline in milliseconds. Omit for a run-lifetime human wait.
   *
   * Must be a finite number greater than zero; anything else falls back to the default rather
   * than arming a nonsensical (or immediately-firing) timer.
   *
   * @default DEFAULT_DELEGATED_TOOL_TIMEOUT_MS (no wall-clock deadline)
   */
  readonly delegatedToolTimeoutMs?: number;
  /** Emit v1 metadata only when the host has enabled daemon/runtime echo correlation. Default off. */
  readonly delegatedResultMarkers?: boolean;
}

export interface BoundCommandCall {
  readonly assistantApproval?: AssistantApprovalCopy;
  readonly toolId: string;
  readonly input: unknown;
  readonly operationId?: string;
  readonly requireReadOnly?: true;
  readonly signal?: AbortSignal;
}

/**
 * The half of a gateway def that differs between the two: how it presents itself, and whether it
 * asks the daemon to enforce a read-only constraint. Everything else — schema, timeout resolution,
 * `runId`/`toolUseId` handling, the route it posts to, the response unwrap — is shared below, so
 * the two gateways cannot drift into behaving differently.
 */
interface DelegatedGatewayVariant {
  readonly name: string;
  readonly title: string;
  readonly discoveryTitle: string;
  readonly purpose: string;
  readonly useWhen: string;
  readonly dontUseWhen: string;
  readonly effects: string;
  readonly extraRefusal: string;
  readonly search: NonNullable<NonNullable<McpToolDef['metadata']>['search']>;
  readonly readOnly: boolean;
}

// A read-only call has no state to advance, so repeating it is the same call. Matches
// `tool-catalog-tools.ts`'s and `run-tools.ts`'s own read annotations rather than inventing a
// third convention for the same claim.
function delegatedAnnotations({ title, readOnly }: { title: string; readOnly: boolean }) {
  return { readOnlyHint: readOnly, idempotentHint: readOnly, destructiveHint: false, openWorldHint: false, title };
}

/**
 * Builds one gateway def. Both exported factories call this; there is no second copy of the
 * request body, the timeout rule, or the unwrap.
 *
 * @param required - The per-process run scope and presentation/constraint variant.
 * @param options - The host's optional call settings.
 * @returns The `McpToolDef` to host.
 * @complexity O(1) at construction; each call is one HTTP round trip.
 */
function createDelegatedGateway(
  { variant, runId }: CreateExecuteDelegatedToolToolRequiredArgs & { variant: DelegatedGatewayVariant },
  options: CreateExecuteDelegatedToolToolOptions,
): McpToolDef {
  const example = { toolId: variant.readOnly ? 'get_run' : 'cancel_run', input: { runId: 'run-42' } };
  return defineMcpTool({
    name: variant.name, resolvesDeleteTarget: true,
    purpose: variant.purpose,
    description: delegatedGatewayDescription({ variant, options, example }),
    metadata: { title: variant.discoveryTitle, search: variant.search },
    inputExample: example,
    argumentNormalization: { foldIntoInput: true },
    inputSchema: delegatedGatewayInputSchema({ example, compact: options.compactInputSchema === true }),
    annotations: delegatedAnnotations({ title: variant.title, readOnly: variant.readOnly }),
    handler: delegatedGatewayHandler({ runId, readOnly: variant.readOnly }, options),
  });
}

function delegatedGatewayDescription({ variant, options, example }: { variant: DelegatedGatewayVariant; options: CreateExecuteDelegatedToolToolOptions; example: DelegatedGatewayExample }): string {
  return [
    variant.purpose,
    `Use when: ${variant.useWhen}`,
    `Don't use when: ${variant.dontUseWhen}`,
    `Arguments: ${JSON.stringify(example)}. toolId comes from search_tools or an advertised local command; the tool's own fields go inside input ({} if none). assistantApproval {title, explanation} sets card text.`,
    `Returns: The tool’s status and result.${operationGuidance(options)}`,
    `Side effects: ${variant.effects} ${APPROVAL_GUIDANCE}`,
    `Fails when: BAD_REQUEST means invalid arguments: check describe_tool, fix input and retry. ${variant.extraRefusal} A missing toolId raises ToolInputError; other daemon errors carry their own code.`,
  ].join('\n');
}

function operationGuidance({ getOperationId }: CreateExecuteDelegatedToolToolOptions): string {
  return getOperationId ? ' A host-bound call returns a receipt with its operationId. A pending receipt means the operation did not start; a denied receipt means it was refused.' : '';
}

type DelegatedGatewayExample = { toolId: string; input: { runId: string } };

function delegatedGatewayInputSchema({ example, compact }: {
  example: DelegatedGatewayExample; compact: boolean;
}): McpToolDef['inputSchema'] {
  const schema = {
    type: 'object' as const,
    properties: {
      toolId: {
        type: 'string',
        minLength: 1,
      },
      input: {
        // `type` is load-bearing, not decoration. Declared without one, an MCP client has no
        // signal that this property carries structured data, and at least one real client
        // (Claude Code, observed 2026-07-26) then delivers the model's object as a raw JSON
        // *string* — which every Jini tool rejects, because a tool's input is a record or
        // absent (`@jini-ai/daemon`'s `toCapabilityInput` refuses a string by name rather than
        // coercing it). The effect was that only no-input tools were callable at all.
        //
        // Object-only is narrower than "arbitrary JSON" and deliberately so: it is exactly
        // what every registered tool accepts today, it matches MCP's own convention that tool
        // arguments are objects, and widening it later (a union type, say) is additive.
        type: 'object',
      },
      // The tool description names the two fields and `readAssistantApprovalCopy` picks and bounds
      // them. Before compact publication, spelling them out here would break the gateway's per-request size budget.
      assistantApproval: {
        type: 'object', additionalProperties: false,
        properties: {
          title: { type: 'string', maxLength: 300 },
          explanation: { type: 'string', maxLength: 512 },
        },
      },
      operationId: { type: 'string', pattern: '\\S' },
    },
    required: ['toolId'],
    additionalProperties: false,
  };
  // JSON Schema permits undeclared input fields by default. The compact form keeps every constraint.
  if (compact) return schema;
  return {
    ...schema,
    examples: [example],
    properties: {
      ...schema.properties,
      input: { ...schema.properties.input, additionalProperties: true, description: 'Tool fields.' },
      assistantApproval: {
        ...schema.properties.assistantApproval,
        description: 'Optional plain text for the human approval card. The host shows the actual tool and its arguments separately.',
      },
      operationId: { ...schema.properties.operationId, description: 'Optional host operation id.' },
    },
  };
}

function delegatedGatewayHandler(
  { runId, readOnly }: CreateExecuteDelegatedToolToolRequiredArgs & { readOnly: boolean },
  options: CreateExecuteDelegatedToolToolOptions,
): McpToolDef['handler'] {
  const generateToolUseId = options.generateToolUseId ?? (() => randomUUID());
  const requested = options.delegatedToolTimeoutMs;
  const timeoutMs = typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? requested : DEFAULT_DELEGATED_TOOL_TIMEOUT_MS;
  return async ({ args, ctx }) => {
    const toolId = requireString({ value: args.toolId, name: 'toolId' });
    const input = args.input ?? {};
    const target = resolveMcpToolName({ name: toolId }, { isRegistered: candidate => ctx.diagnosticToolIds?.includes(candidate) ?? false });
    const requestedId = typeof args.operationId === 'string' ? args.operationId : undefined;
    const boundId = options.getOperationId?.({ runId, toolId: target, input });
    const operationId = boundId ?? requestedId;
    const assistantApproval = gatewayApprovalCopy(args, ctx);
    // A host operation must reach the authenticated dispatcher, never an MCP-local shortcut.
    // Local tools perform their own check after schema normalization.
    if (!options.dispatch && operationId === undefined) {
      const local = await ctx.callLocalTool?.({ name: toolId, input: input as Record<string, unknown>, requireReadOnly: readOnly, ...approvalCopyOption(assistantApproval) });
      if (local !== undefined) return local;
    }
    return dispatchWithDeleteApproval({ name: target, input, ctx }, async single => {
      const call = commandCall({ toolId: target, input: single, operationId, readOnly, assistantApproval });
      if (options.dispatch) return options.dispatch({ ...call, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) }, ctx);
      return postDelegatedGatewayCall({ ctx, runId, toolUseId: generateToolUseId({}), call, boundId, timeoutMs }, options);
    });
  };
}

function gatewayApprovalCopy(args: Readonly<Record<string, unknown>>, ctx: McpToolContext): AssistantApprovalCopy | undefined {
  return readAssistantApprovalCopy({ value: args.assistantApproval ?? ctx.assistantApproval });
}

function approvalCopyOption(assistantApproval: AssistantApprovalCopy | undefined) {
  return assistantApproval ? { assistantApproval } : {};
}

function commandCall({ toolId, input, operationId, readOnly, assistantApproval }: { toolId: string; input: unknown; operationId: string | undefined; readOnly: boolean; assistantApproval: AssistantApprovalCopy | undefined }): BoundCommandCall {
  return { toolId, input, ...approvalCopyOption(assistantApproval), ...(operationId === undefined ? {} : { operationId }), ...(readOnly ? { requireReadOnly: true } : {}) };
}

async function postDelegatedGatewayCall({ ctx, runId, toolUseId, call, boundId, timeoutMs }: {
  ctx: McpToolContext; runId: string; toolUseId: string; call: BoundCommandCall; boundId: string | undefined; timeoutMs: number | null;
}, options: CreateExecuteDelegatedToolToolOptions): Promise<unknown> {
  const allowPlainOperationResult = boundId === undefined && call.operationId !== undefined ? { allowPlainOperationResult: true } : {};
  const data = await postDaemonJson<DelegatedToolExecuteResponse>({ baseUrl: ctx.baseUrl, route: '/api/delegated-tool-calls', body: { runId, toolUseId, ...call, ...allowPlainOperationResult } },
    { ...daemonCallOptions({ ctx }), timeoutMs });
  // An established server-owned binding still requires a matching receipt. Caller-supplied IDs
  // that the host handled normally can also be used by dispatchers that return a plain result.
  const operationId = boundId ?? (data.operation === undefined ? undefined : call.operationId);
  return delegatedGatewayResult({ data, toolUseId, operationId }, options);
}

function delegatedGatewayResult(
  { data, toolUseId, operationId }: { data: DelegatedToolExecuteResponse; toolUseId: string; operationId: string | undefined },
  { delegatedResultMarkers }: CreateExecuteDelegatedToolToolOptions = {},
): unknown {
  if (operationId !== undefined) {
    const receipt = readDelegatedOperationReceipt({ value: data.operation, operationId });
    if (receipt === undefined) throw new Error('The daemon did not return a receipt for this operation. Verify its state before repeating the call.');
    return receipt;
  }
  const output = unwrapMcpContentEnvelope(data.result);
  // Only an unwrapped MCP envelope can correlate against the bridge's saved content digest.
  const checked = { value: output };
  if (!delegatedResultMarkers || !isNonArrayRecord(checked) || !Array.isArray(checked.value.content)
    || (checked.value.batch === true && (checked.value.status === 'partial_failure' || checked.value.status === 'error'))) return output;
  // Spreading the envelope keeps the private repair notes alongside the new marker.
  return { ...checked.value, content: [delegatedResultMarker({ toolUseId }), ...checked.value.content] };
}

/**
 * Builds the `execute_delegated_tool` tool def for one specific `runId`. A fresh MCP server
 * process (one per spawned `claude` run, see `../../bin/serve.js`) calls this once at startup;
 * every `tools/call` for the returned def's `name` during that process's lifetime executes
 * against the same run.
 *
 * Declares `readOnlyHint: false`, which is the truth about a gateway that reaches the entire
 * registry — reads and writes alike. See {@link createExecuteReadonlyDelegatedToolTool} for what
 * that costs under a host that gates on the annotation, and for the companion that answers it.
 */
export function createExecuteDelegatedToolTool(requiredArgs: CreateExecuteDelegatedToolToolRequiredArgs, options: CreateExecuteDelegatedToolToolOptions = {}): McpToolDef {
  return createDelegatedGateway({
    runId: requiredArgs.runId,
    variant: {
      name: 'execute_delegated_tool',
      title: 'Execute a Jini-registered tool',
      discoveryTitle: 'Run a tool with changes',
      purpose: 'Run a known tool that can make changes.',
      useWhen: 'You have chosen a tool that creates, updates, deletes, sends or publishes.',
      dontUseWhen: 'It only reads: use execute_readonly_delegated_tool.',
      effects: 'Depends on the tool; may need approval.',
      extraRefusal: 'TOOL_OPERATION_DENIED is a refusal. After TOOL_APPROVAL_TIMEOUT, wait for a new user request before asking again.',
      search: { keywords: 'execute invoke run tool command write change update create delete publish action mutate', queries: [
        'Run the tool I found to update this record.',
        'Execute this write command with the arguments I have.',
        'Call the selected tool to publish the changes.',
      ] },
      readOnly: false,
    },
  }, options);
}

/**
 * Builds the `execute_readonly_delegated_tool` companion for one specific `runId` — the same
 * gateway, narrowed to tools whose registration declares them read-only, and annotated
 * `readOnlyHint: true`.
 *
 * WHY IT EXISTS. `execute_delegated_tool` is the sole route from an externally-injected MCP client
 * into this host's entire native tool catalog, and it correctly annotates itself
 * `readOnlyHint: false`. A runtime that auto-denies any MCP tool lacking `readOnlyHint: true`
 * (headless `codex exec`, observed) therefore kills 100% of delegated calls — reads included —
 * before they leave the client process. Nothing reaches the daemon, so no execution row is written
 * and no error surfaces; the model, given no grounding signal at all, narrates a tool call that
 * never happened. Meanwhile `search_tools`/`describe_tool` work, so discovery succeeds and only
 * execution silently dies, which is the worst possible shape for the failure.
 *
 * WHY IT ENFORCES RATHER THAN ASSERTS. MCP annotations are static per tool declaration — the
 * protocol has no way to vary one per call — so a read-only surface can only be a SECOND
 * declaration, never a mode of the first. And a tool that declared `readOnlyHint: true` while
 * still reaching writes would be worse than the bug it fixes: it would launder a write past a
 * caller's own safety gate, and that caller has no way to audit the claim. The check is therefore
 * made where it can be a fact rather than a claim — the daemon, via
 * `@jini-ai/http-kit`'s `requireReadOnly`, resolving the id against the live `ToolRegistry` and
 * `@jini-ai/core`'s `isReadOnlyTool`. Refusal is deny-by-default: an id that is unregistered, or
 * registered without a read-only classification, is refused with a message naming the tool and
 * pointing at `execute_delegated_tool`.
 *
 * Flipping the existing tool's annotation instead was rejected for the same reason: it would lie to
 * every caller, including the ones the annotation exists to protect.
 */
export function createExecuteReadonlyDelegatedToolTool(requiredArgs: CreateExecuteDelegatedToolToolRequiredArgs, options: CreateExecuteDelegatedToolToolOptions = {}): McpToolDef {
  return createDelegatedGateway({
    runId: requiredArgs.runId,
    variant: {
      name: 'execute_readonly_delegated_tool',
      title: 'Execute a read-only Jini-registered tool',
      discoveryTitle: 'Run a read-only tool',
      purpose: 'Run a known tool that only reads information.',
      useWhen: 'The chosen tool is marked read-only.',
      dontUseWhen: 'It can make changes: use execute_delegated_tool.',
      effects: 'Only tools marked read-only run.',
      extraRefusal: 'A tool not marked read-only gets 403 TOOL_OPERATION_DENIED.',
      search: { keywords: 'execute invoke run tool command readonly read-only fetch inspect retrieve lookup output', queries: [
        'Invoke the read-only tool I found with these inputs.',
        'Fetch the data using this known read-only command.',
        'Run this lookup tool without allowing any changes.',
      ] },
      readOnly: true,
    },
  }, options);
}

/**
 * Project a pinned registry descriptor as one concrete MCP tool, reusing the existing gateway.
 * @param requiredArgs - Trusted run scope and F0's collision-checked, exposed descriptor.
 * @param options - The same correlation source and deadline used by the legacy wrappers.
 * @returns A schema-preserving definition; model arguments become only the delegated input.
 * @throws Error when the descriptor has no MCP object input schema.
 * @complexity O(s) schema parsing time/space for s schema fields; execution is one daemon call.
 */
export function createTypedDelegatedToolTool(
  { runId, tool }: CreateExecuteDelegatedToolToolRequiredArgs & { tool: ExposedToolDescriptor },
  options: CreateExecuteDelegatedToolToolOptions = {},
): McpToolDef {
  const { descriptor, wireName } = tool;
  const inspection = inspectCommand(descriptor);
  const schema = inspection.descriptor.inputSchema;
  const inputSchema = parseMcpToolInputSchema({ inputSchema: schema, toolId: descriptor.id });
  const readOnly = isReadOnlyTool({ descriptor });
  const handle = delegatedGatewayHandler({ runId, readOnly }, options);
  return {
    name: wireName, resolvesDeleteTarget: true,
    description: `${descriptor.description ?? descriptor.id} ${APPROVAL_GUIDANCE}${operationGuidance(options)}`,
    // Parse to check the MCP boundary, but publish the original schema, including extensions.
    inputSchema: schema as typeof inputSchema,
    commandDescriptor: inspection.descriptor,
    ...('reason' in inspection ? { unavailableReason: inspection.reason } : {}),
    argumentNormalization: { schemaInput: true },
    annotations: delegatedAnnotations({ title: descriptor.id, readOnly }),
    // A published tool IS a daemon registry tool (it was described by the daemon's catalog). When the transport had to
    // rename it (wireName differs from its id: a collision with a local tool, or an id that is not a safe name) the
    // gateway must not resolve its registry id to an MCP-local tool that happens to share it: the call reaches the
    // daemon with the registry id. When the names agree, the local entry the gateway finds is this tool itself.
    handler: ({ args, ctx }) => handle({ args: { toolId: descriptor.id, input: args }, ctx: wireName === descriptor.id ? ctx : withoutLocalTools(ctx) }),
  };
}

/** The context a daemon-bound call runs under: same everything, but no MCP-local tool resolution. */
function withoutLocalTools(ctx: McpToolContext): McpToolContext {
  const daemonContext: { -readonly [Key in keyof McpToolContext]: McpToolContext[Key] } = { ...ctx };
  delete daemonContext.callLocalTool;
  return daemonContext;
}
