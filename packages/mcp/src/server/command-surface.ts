import { buildCommandRecovery } from '@jini-ai/core/tool-command-validation';
import { commandInputIssue, commandInputRecovery, isNonArrayRecord, isReadOnlyTool, normalizeToolInput, projectFailedBatch, ToolInputError } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { toolCallText } from '@jini-ai/core/tool-call-text';
import type { ToolResultContentBlock } from '@jini-ai/core/contracts/tool-result-block';
import { appendNormalizationNotes, buildToolIndex, commandRecoveryResult, handleToolCall, normalizationNotesFor, okResult, renderNormalizationNotes, type McpToolContext, type McpToolDef } from './tool-protocol.js';
import { safeDiagnostic } from './daemon-client.js';
import { createScopedToolCatalogTools, unavailableCommandLogText } from './tools/tool-catalog-tools.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool, type BoundCommandCall } from './tools/delegated-tool.js';
import type { CallToolResult } from './adapters/sdk-wire.js';
import { commandSnapshots, isStaticSource, isStructuralCommand, type CommandSchema } from './command-surface-snapshot.js';
import { CommandRefusal } from './command-refusal.js';
import { createCommandScope, COMMAND_NOT_FOUND } from './command-scope.js';
import { createToolResultPages } from './tool-result-pages.js';
import type { CommandContext, CommandDispatch, CommandInputParser, CommandSurfaceHost, CommandSurfaceRequest, UnavailableTool } from './command-surface-types.js';

export type { CommandSurfaceHost } from './command-surface-types.js';

const ownerLogger = createConsoleLogger({ prefix: 'mcp' });

function reportCommandDiagnostic(id: string, reason: string, source = 'registry'): void {
  const message = safeDiagnostic({ text: unavailableCommandLogText({ id, source, reason }) }, { diagnosticToolIds: [id] });
  orFallbackSync({ work: () => ownerLogger.warn({ message }), fallback: undefined, step: 'Report MCP command diagnostic' });
}

function commandForCall<Ctx>({ call, scope }: {
  call: BoundCommandCall; scope: ReturnType<typeof createCommandScope<Ctx>>;
}) {
  const entry = scope.lookup(call.toolId);
  const descriptor = scope.describe({ id: call.toolId });
  if (!entry || !descriptor) throw new ToolInputError({ message: COMMAND_NOT_FOUND });
  if (call.requireReadOnly && !isReadOnlyTool({ descriptor })) {
    throw new ToolInputError({ message: 'This command requires the standard execution gateway.' });
  }
  const { availability } = entry;
  if ('reason' in availability) throw new ToolInputError({ message: availability.reason });
  return { entry, descriptor, command: availability.command };
}

async function dispatchCommand<Ctx>({ call, scope, host, legacy, parseInput }: {
  call: BoundCommandCall; scope: ReturnType<typeof createCommandScope<Ctx>>; host: CommandSurfaceHost<Ctx>;
  legacy: boolean; parseInput: CommandInputParser | undefined;
}) {
  const { entry, descriptor, command } = commandForCall({ call, scope });
  const bound = scope.commandContext(entry);
  // Authenticated native hosts delegate to ToolExecutor, which owns the one validation pass.
  if (host.commandInvocation) return dispatchGated({ call, host, bound, legacy });
  const normalize = host.normalizeInput;
  const registration = { descriptor, ...(normalize === undefined ? {} : {
    normalizeInput: ({ input }: { input: Readonly<Record<string, unknown>> }) => normalize({ ...bound, input }),
  }) };
  const { input, notes } = await normalizeToolInput({ input: call.input, registration }, { deferUnknownFields: true });
  const checked = { value: input };
  if (!isNonArrayRecord(checked)) return commandRecoveryResult({ recovery: commandInputRecovery({
    descriptor, inputExample: descriptor.inputExample, input,
    issues: [commandInputIssue({ path: [], kind: 'wrong_type', schema: descriptor.inputSchema })],
  }) });
  const issues = command.validate(checked.value);
  if (issues.length) return commandRecoveryResult({ recovery: buildCommandRecovery({ command, issues, input }) });
  const parsed = await parseInput?.({ command: entry.original, input: checked.value, inputSchema: descriptor.inputSchema });
  if (parsed?.ok === false) return commandRecoveryResult({ recovery: commandInputRecovery({
    descriptor, inputExample: descriptor.inputExample, input, issues: [...parsed.issues],
  }) });
  // Model input here has already passed the published schema. Context and commands come from the host.
  // Only the optional schema adapter can return non-record output. Its own dispatch type follows that output.
  const dispatch = { ...call, input: parsed ? parsed.input as Record<string, unknown> : checked.value };
  const output = await invokeHost({ host, bound, dispatch, legacy });
  return appendNormalizationNotes(okResult({ payload: boundCommandResult(output) }), notes);
}

async function dispatchGated<Ctx>({ call, host, bound, legacy }: {
  call: BoundCommandCall; host: CommandSurfaceHost<Ctx>; bound: CommandContext<Ctx>; legacy: boolean;
}) {
  // The command envelope accepts object arguments. The registered schema lives at the executor.
  if (!isNonArrayRecord({ value: call.input })) throw new ToolInputError({ message: 'Command arguments must be an object.' });
  const dispatch = { ...call, input: call.input as Record<string, unknown> };
  const output = await invokeHost({ host, bound, dispatch, legacy });
  return okResult({ payload: boundCommandResult(output) });
}

async function invokeHost<Ctx>({ host, bound, dispatch, legacy }: {
  host: CommandSurfaceHost<Ctx>;
  bound: CommandContext<Ctx>;
  dispatch: Omit<BoundCommandCall, 'input'> & { input: Record<string, unknown> };
  legacy: boolean;
}): Promise<unknown> {
  // The bound context is the sole source of replay identity for journal-backed commands.
  if (host.commandInvocation) {
    const invocation = host.commandInvocation(bound.context);
    if (!invocation) throw new CommandRefusal({
      code: 'COMMAND_AUTH_REQUIRED', message: 'An authenticated command session is required to execute this command.',
    });
    const { input, requireReadOnly, assistantApproval } = dispatch;
    return host.dispatch({ ...bound, input, invocation,
      ...(assistantApproval && { assistantApproval }),
      ...(requireReadOnly === undefined ? {} : { requireReadOnly }),
    }, bound.context);
  }
  // Old descriptor arrays bound to a catalog retain their operation-ID contract while migrating.
  if (legacy && bound.context === undefined) {
    return (host.dispatch as (call: CommandDispatch<Ctx>) => unknown).call(host, dispatch as CommandDispatch<Ctx>);
  }
  return host.dispatch({ ...dispatch, ...bound }, bound.context);
}

function resultScopeFor<Ctx>(host: CommandSurfaceHost<Ctx>, context: Ctx, bound: object | undefined) {
  const legacyScope = host.resultScope?.(context);
  // Retain any host liveness check, then bind durable pages to all authenticated actor fields.
  // Resolve the run and quota owner from the same authenticated identity.
  if (host.commandInvocation) {
    const actor = host.commandInvocation(context)?.actor;
    if (!actor) return undefined;
    return { scope: JSON.stringify([actor.scope, actor.principal, actor.run, legacyScope]),
      owner: JSON.stringify([actor.scope, actor.principal]) };
  }
  const owner = host.resultOwner?.(context);
  if (legacyScope !== undefined) return owner === undefined ? { scope: legacyScope }
    : { scope: JSON.stringify([owner, legacyScope]), owner };
  return bound === undefined ? undefined : { scope: bound, ...(owner === undefined ? {} : { owner }) };
}

type ContextOptions<Ctx> = { readonly context: Ctx };
type ContextArgs<Ctx> = undefined extends Ctx ? [options?: ContextOptions<Ctx>] : [options: ContextOptions<Ctx>];

/** The same scoped meta-tool definitions and call path work with MCP or a provider tool loop. */
export function createCommandSurface<Ctx = undefined>(host: CommandSurfaceHost<Ctx>) {
  return createCommandSurfaceWithSchema(host, input => input);
}

/** Internal schema port used by the optional Zod entry. */
export function createCommandSurfaceWithSchema<Ctx>(host: CommandSurfaceHost<Ctx>, schema: CommandSchema, parseInput?: CommandInputParser) {
  const legacy = host.catalog !== undefined && isStaticSource(host.commands) && host.commands.length > 0 && !host.commands.some(isStructuralCommand);
  // A private symbol carries middleware context through the MCP handler without adding a model field.
  const contextKey: unique symbol = Symbol('command surface context');
  const boundScopeKey: unique symbol = Symbol('command surface bound paging scope');
  type HostContext = McpToolContext & { [contextKey]?: Ctx; [boundScopeKey]?: object | undefined };
  const contextOf = (ctx: HostContext) => ctx[contextKey] as Ctx;
  const observer = commandObserver(host.observe, contextOf);
  const pages = createToolResultPages({}, {
    callerOf: (ctx: HostContext) => resultScopeFor(host, contextOf(ctx), ctx[boundScopeKey]),
    delegated: true,
  });
  const snapshot = commandSnapshots(
    { source: host.commands, schema, report: reportCommandDiagnostic, reservedId: pages.tool.name },
    { engine: host.searchEngine },
  );
  const scopeOf = (ctx: HostContext) => createCommandScope({
    snapshot: snapshot(),
    host, context: contextOf(ctx), signal: ctx.signal, reservedId: pages.tool.name,
  });
  const pageTools = buildToolIndex({ tools: [pages.tool] });
  const options = { dispatch: async (call: BoundCommandCall, ctx: HostContext) => {
    const canPage = host.resultScope !== undefined || host.commandInvocation !== undefined || ctx[boundScopeKey] !== undefined;
    if (canPage && call.toolId === pages.tool.name) {
      return handleToolCall({ name: pages.tool.name, tools: pageTools, ctx }, { rawArgs: call.input as Record<string, unknown>, renderNotes: false });
    }
    const result = await dispatchCommand({ call, scope: scopeOf(ctx), host, legacy, parseInput });
    return pages.project({ result, ctx });
  } };
  const tools = [
    ...createScopedToolCatalogTools(ctx => {
      const { describeForCatalog, search } = scopeOf(ctx);
      return { describe: describeForCatalog, search };
    }, { unavailableReason: COMMAND_NOT_FOUND,
      executeInstruction: ({ descriptor }) => toolCallText({ toolId: descriptor.id }, { readOnly: isReadOnlyTool({ descriptor }) }),
    }).map(tool => pagedCatalogTool(tool, pages)),
    commandGateway(createExecuteDelegatedToolTool({ runId: '' }, options), { legacy, readOnly: false }),
    commandGateway(createExecuteReadonlyDelegatedToolTool({ runId: '' }, options), { legacy, readOnly: true }),
  ].map(tool => observer === undefined ? tool : { ...tool, observeCall: observer });
  const index = buildToolIndex({ tools });
  const callResult = (request: CommandSurfaceRequest, ...[chosen]: ContextArgs<Ctx>): Promise<CallToolResult> => {
    const { name, input, signal } = request;
    const ctx = { baseUrl: '', fetchImpl: fetch, [contextKey]: chosen?.context, ...(signal === undefined ? {} : { signal }) };
    return handleToolCall({ name, tools: index, ctx }, { rawArgs: input as Record<string, unknown>, observeUnknownCall: observer, renderNotes: false });
  };
  const call = async (request: CommandSurfaceRequest, ...context: ContextArgs<Ctx>) => renderNormalizationNotes(await callResult(request, ...context));
  const providerTools = tools.map(({ name, description, inputSchema }) => ({ id: name, description, inputSchema }));
  const executeTool = async (request: CommandSurfaceRequest, ...context: ContextArgs<Ctx>) => providerResult(await callResult(request, ...context));
  const bindCaller = ({ context }: ContextOptions<Ctx>, scope?: object) =>
    (ctx: McpToolContext): HostContext => ({ ...ctx, [contextKey]: context, [boundScopeKey]: scope });
  const toolsFor = (caller: ContextOptions<Ctx>) => tools.map(tool => bindContext(tool, bindCaller(caller)));
  const stdioFor = (caller: ContextOptions<Ctx>) => {
    const bind = bindCaller(caller, {});
    return { tools: tools.map(tool => bindContext(tool, bind)),
      ...(observer === undefined ? {} : { observeUnknownCall: bindObserver(observer, bind) }) };
  };
  const listUnavailableTools = (): readonly UnavailableTool[] => snapshot().unavailable;
  return { tools: tools.map(toolMetadata), toolsFor, stdioFor, call, providerTools, executeTool, listUnavailableTools };
}

export type CommandSurface<Ctx = undefined> = ReturnType<typeof createCommandSurface<Ctx>>;

function toolMetadata({ name, description, annotations, inputSchema }: McpToolDef) {
  return { name, description, inputSchema, ...(annotations === undefined ? {} : { annotations }) };
}

/** A catalog read answers the caller's own question, so an oversized answer goes through the same
 * saved-result pages as a delegated result instead of reaching the agent as one huge text block.
 * Small answers are unchanged: `project` returns them as they were. */
function pagedCatalogTool(tool: McpToolDef, pages: ReturnType<typeof createToolResultPages>): McpToolDef {
  return { ...tool, handler: async request =>
    pages.project({ result: okResult({ payload: await tool.handler(request) }), ctx: request.ctx, oversize: 'catalog' }) };
}

function bindContext(tool: McpToolDef, bind: (ctx: McpToolContext) => McpToolContext): McpToolDef {
  const { observeCall } = tool;
  return { ...tool, handler: request => tool.handler({ ...request, ctx: bind(request.ctx) }),
    ...(observeCall === undefined ? {} : { observeCall: bindObserver(observeCall, bind) }) };
}

function bindObserver(observer: NonNullable<McpToolDef['observeCall']>, bind: (ctx: McpToolContext) => McpToolContext): NonNullable<McpToolDef['observeCall']> {
  return event => observer({ ...event, ctx: bind(event.ctx) });
}

function commandObserver<Ctx>(observe: CommandSurfaceHost<Ctx>['observe'], contextOf: (ctx: McpToolContext) => Ctx): McpToolDef['observeCall'] {
  if (!observe) return undefined;
  return ({ name, ctx, input, result, durationMs }) => observe({
    call: { name, input, context: contextOf(ctx), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) },
    result, ok: result.isError !== true, durationMs,
  });
}

function commandGateway(tool: McpToolDef, { legacy, readOnly }: { legacy: boolean; readOnly: boolean }): McpToolDef {
  if (legacy) return tool;
  const { operationId: _operation, ...properties } = tool.inputSchema.properties ?? {};
  const description = readOnly
    ? 'Run a read-only command by toolId.\n' +
      'Use when: You found it with search_tools or describe_tool.\n' +
      'Don\'t use when: It can make changes: use execute_delegated_tool. No toolId yet: search_tools first.\n' +
      'Arguments: toolId, plus its arguments under input (omit if none).\n' +
      'Returns: Command output. If arguments are invalid, fix input from the returned issues and retry.\n' +
      'Side effects: None; a command that can change state is refused.\n' +
      'Fails when: Unknown toolId or schema, non-object input, a command needing the standard gateway, or a host error.'
    : 'Run a command by toolId.\n' +
      'Use when: The command you found may make changes.\n' +
      'Don\'t use when: It only reads: use execute_readonly_delegated_tool. No toolId yet: search_tools first.\n' +
      'Arguments: toolId, plus its arguments under input (omit if none).\n' +
      'Returns: Command output. If arguments are invalid, fix input from the returned issues and retry.\n' +
      'Side effects: May change state or need confirmation.\n' +
      'Fails when: Unknown toolId or schema, non-object input, or a host error.';
  const { examples: _example, ...inputSchema } = tool.inputSchema;
  return { ...tool, description, inputSchema: { ...inputSchema, properties } };
}

function boundCommandResult(output: unknown): unknown {
  const failed = projectFailedBatch({ output });
  if (!failed) return output;
  return appendNormalizationNotes({
    ...failed.fields, content: failed.imageContent ?? [{ type: 'text', text: JSON.stringify(failed.output) }],
  }, normalizationNotesFor(output));
}

function providerResult(result: CallToolResult): {
  content: string | ToolResultContentBlock[]; isError?: boolean; structuredContent?: Record<string, unknown>; notes?: readonly string[];
} {
  const { content, isError, structuredContent } = result;
  const notes = normalizationNotesFor(result);
  const blocks = content.filter(block => block.type === 'text' || block.type === 'image');
  return { content: providerContent(blocks), ...(notes.length ? { notes } : {}),
    ...(isError === undefined ? {} : { isError }), ...(structuredContent === undefined ? {} : { structuredContent }) };
}

function providerContent(blocks: ToolResultContentBlock[]): string | ToolResultContentBlock[] {
  return blocks.some(block => block.type === 'image') ? blocks : blocks.map(block => block.type === 'text' ? block.text : '').join('\n');
}
