import { FEDERATED_TOOL_ID_PREFIX } from '../federation/trust.js';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { ToolInputError } from '@jini-ai/core';
/**
 * @module @jini-ai/mcp/server/tool-server
 * Transport-neutral hosting for an explicit tool list, with an optional stdio lifecycle.
 * Construction validates unique names without I/O; run resolves the daemon URL and connects.
 * An embedding owns its explicit transport; a stdio run serves until closure.
 * Tools capability is always advertised; resources only when nonempty resources are supplied.
 * Narrow object-shaped server/transport ports permit DI fakes without requiring SDK class instances
 * with nominal private fields; default adapters translate those contracts to the real SDK.
 */
import type { Readable, Writable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { createToolExposure, type ToolDescriptor, type ToolExposurePromotion } from '@jini-ai/core';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import type { McpTransportLike } from './ports.js';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
export type { McpTransportLike } from './ports.js';
import { defaultCreateServer, defaultCreateTransport, bindSdkToolHandlers, bindSdkResourceHandlers, type McpServerLike, type SdkServerInfo, type SdkServerOptions } from './adapters/sdk-server.js';
import { parseMcpToolInputSchema } from './adapters/sdk-wire.js';
import { createMcpIdleExitController } from '../client/client.js';
import { startCallProgress, type CallProgressExtra, type CallProgressScheduler } from './call-progress.js';
import { buildResourceIndex, handleResourceRead, resourcesToList, type McpResourceDef } from './resource-protocol.js';
import { buildToolIndex, daemonCallOptions, handleToolCall, mcpFailureReference, renderNormalizationNotes, toolsToList, type McpToolContext, type McpToolDef, type ToolPublication } from './tool-protocol.js';
import { createTypedDelegatedToolTool, type CreateExecuteDelegatedToolToolOptions } from './tools/delegated-tool.js';
import { commandSource, unavailableCommandDescription, unavailableCommandLogText } from './tools/tool-catalog-tools.js';
import { META_TOOLS } from './command-meta.js';
import { inspectCommand } from './command-validation.js';
import { safeDiagnostic } from './daemon-client.js';
import { resolveMcpToolName } from './tool-arguments.js';
import { createToolResultPages } from './tool-result-pages.js';
import { prependRunUserMessages, type McpMessageRelay } from './message-relay.js';
import { createStdioHosting, validateFrameLimit, wantsStdioHosting, type StdioHosting, type StdioHostingOptions } from './stdio-hosting.js';

/** Auto-exit an idle server after this long without tool activity. */
const DEFAULT_IDLE_MS = 30 * 60 * 1000;

/** Required identity, tool surface, and daemon URL resolver. */
export interface McpToolServerRequiredArgs {
  /** Identity advertised to the MCP client during initialization. */
  readonly name: string;
  readonly version: string;
  /** Duplicate tool names throw at construction. */
  readonly tools: readonly McpToolDef[];
  /** The owning surface may observe unknown names without assigning them to an arbitrary tool. */
  readonly observeUnknownCall?: McpToolDef['observeCall'];
  /** Resolves once when the returned handle runs. */
  readonly resolveBaseUrl: () => Promise<string> | string;
}

/** Opt-in stdio guards; omitting all three keeps SDK limits, concurrency and immediate EOF closure. */
export interface McpToolServerOptions extends StdioHostingOptions {
  readonly deleteApproval?: NonNullable<McpToolContext['deleteApproval']>;
  /** Observe the SDK stdio initialize and first list requests without sending anything on stdout. */
  readonly startupTrace?: StartupTrace;
  readonly reporter?: Pick<ErrorReporter, 'record'>;
  /** Set only by relay-enabled spawns; native input engines incur no extra request or tool. */
  readonly messageRelay?: McpMessageRelay;
  /** Keep oversized text in this run and advertise read_tool_result instead of CLI spill files. */
  readonly resultPaging?: boolean;
  /** Opt in to bounded, per-run typed publication after describe_tool. */
  readonly delegatedTools?: McpDelegatedToolsOptions;
  /** Trusted daemon registration IDs carried into every error sanitizer. */
  readonly diagnosticToolIds?: readonly string[];
  /** The bounded, explicit read-only resource list this server hosts. Duplicate uris throw at construction time. Omit (or pass an empty array) for a tools-only server — `capabilities.resources` is only advertised when this is non-empty. */
  readonly resources?: readonly McpResourceDef[];
  /** Free-text guidance surfaced to the MCP client alongside the tool list. Optional — omit for a caller with nothing to add beyond each tool's own `description`. */
  readonly instructions?: string;
  /** Progress keepalive of a slow `tools/call`: its timer (default real timers) and the log for a failed send (default stderr console). */
  readonly progressScheduler?: CallProgressScheduler;
  readonly logger?: Logger;
  /** Idle-exit window in ms. Defaults to {@link DEFAULT_IDLE_MS}. */
  readonly idleMs?: number;
  /** Defaults to the global `fetch`; threaded into every tool call's {@link McpToolContext}. */
  readonly fetchImpl?: typeof fetch;
  /**
   * Headers attached to every daemon call this server's tools and resources make — in practice the
   * bearer credential the spawning daemon issued for this run. Omit for a daemon whose `/api` surface
   * does not require one; omitting is the pre-existing behavior.
   */
  readonly authHeaders?: Readonly<Record<string, string>>;
  /** Defaults to `process.stdin`; inject for tests (or an alternate stdio pair). */
  readonly stdin?: Readable;
  /** Defaults to `process.stdout`; inject for tests. */
  readonly stdout?: Writable;
  /** Test/embedding seam: builds the underlying `Server`. Defaults to the real `@modelcontextprotocol/sdk` `Server`. */
  readonly createServer?: (args: { info: SdkServerInfo; options: SdkServerOptions }) => McpServerLike;
  /** Test/embedding seam: builds the underlying transport. Defaults to the real `StdioServerTransport`. */
  readonly createTransport?: (requiredArgs: Record<string, never>, optionalArgs?: { stdin?: Readable; stdout?: Writable }) => McpTransportLike;
}

/** The admitted host descriptors supplied here must come from the existing registry/catalog.
 * Publication never connects to a federated server or admits its upstream list changes.
 */
export interface McpDelegatedToolsOptions extends CreateExecuteDelegatedToolToolOptions {
  readonly runId: string;
  /** Resolve these through the authenticated daemon before running a client without refresh. */
  readonly initialTools?: readonly ToolDescriptor[];
  /** Bound by the run host to authenticated discovery. Supply a full admitted snapshot. */
  readonly subscribeFederatedDescriptors?: (install: (descriptors: readonly ToolDescriptor[], options?: { keepAdmitted: ReadonlySet<string> }) => Promise<void>, signal: AbortSignal) => void;
  /** Defaults to F0's 64 tools and 256 KiB of schemas; new entries are skipped at the cap. */
  readonly maxTools?: number;
  readonly maxSchemaBytes?: number;
}

export interface McpToolServerHandle {
  /**
   * Resolves the daemon base URL, connects the MCP server to its transport, and holds the process
   * open until the client disconnects (stdin EOF) or the idle-exit window elapses. Resolves once
   * the transport has closed. With an explicit transport, connects and returns immediately;
   * the embedding owns closure, without stdin or an idle-exit timer.
   */
  run(required: { transport?: McpTransportLike }): Promise<void>;
}

/**
 * The tool context shared by every call in one run: the resolved daemon URL without its trailing
 * slash (coerced to a string for JS hosts that ignore the contract), the configured or global
 * `fetch`, and the auth headers and diagnostic IDs only when configured.
 */
function buildToolContext({ resolvedBaseUrl }: { resolvedBaseUrl: string }, options: McpToolServerOptions): McpToolContext {
  return {
    ...(options.diagnosticToolIds !== undefined ? { diagnosticToolIds: options.diagnosticToolIds } : {}),
    ...(options.reporter ? { reporter: options.reporter } : {}),
    baseUrl: String(resolvedBaseUrl).replace(/\/$/, ''),
    fetchImpl: options.fetchImpl ?? fetch,
    ...(options.authHeaders !== undefined ? { authHeaders: options.authHeaders } : {}),
  };
}

/** The stdio pair handed to `createTransport`, carrying only the streams the caller configured. */
function stdioOptions(options: McpToolServerOptions): { stdin?: Readable; stdout?: Writable } {
  return {
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.stdout === undefined ? {} : { stdout: options.stdout }),
  };
}

/** Opt-in stdio guards for this run, or undefined to keep the legacy lifecycle. */
type IdleExitController = ReturnType<typeof createMcpIdleExitController>;

/** Wraps request handlers so idle exit counts them as activity: from acceptance through the
 *  response write under stdio hosting, else for the handler's own duration. */
function createActivityTracker({ idleExit, hosting }: { idleExit: IdleExitController; hosting: StdioHosting | undefined }) {
  return <Args extends unknown[], Result>(handler: (...args: Args) => Result | Promise<Result>) =>
    (...args: Args) => {
      if (!hosting) return idleExit.trackRequest({ fn: () => handler(...args) });
      const result = hosting.track({ task: async () => handler(...args), signal: (args[1] as { extra?: { signal?: AbortSignal } } | undefined)?.extra?.signal });
      // Active from acceptance through the response write, not just the handler: a serial
      // request queued behind a slow write must not let idle exit close the transport.
      void idleExit.trackRequest({ fn: () => hosting.responseWritten({ result }) });
      return result;
    };
}

/** Resolves once the connected transport closes (rejecting if hosting fails to dispose). Holds
 *  the process open until the client disconnects (stdin EOF) — `connect()` only starts the
 *  transport, it doesn't wait for the stream to close. */
function waitForTransportClose({ transport, idleExit, hosting, stdin }: {
  transport: ReturnType<typeof createHostedTransport>; idleExit: IdleExitController; hosting: StdioHosting | undefined; stdin: NonNullable<McpToolServerOptions['stdin']>;
}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const sdkOnClose = transport.onclose;
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      idleExit.dispose({});
      if (!hosting) {
        resolve();
        return;
      }
      void hosting.dispose().then(failure => (failure ? reject(failure.error) : resolve()));
    };
    transport.onclose = () => {
      sdkOnClose?.();
      done();
    };
    const closeTransportForStdin = () => {
      void transport.close({}).catch(() => done());
    };
    if (hosting) {
      hosting.watch({ close: closeTransportForStdin });
      return;
    }
    stdin.once('end', closeTransportForStdin);
    stdin.once('close', closeTransportForStdin);
  });
}

function hostingForOptions(options: McpToolServerOptions): StdioHosting | undefined {
  if (!wantsStdioHosting(options)) return undefined;
  return createStdioHosting({ stdin: options.stdin ?? process.stdin, stdout: options.stdout ?? process.stdout, options });
}

/** Hosted runs hand the guarded stream pair to the unchanged transport factory. */
function createHostedTransport({ createTransport, options, hosting }: {
  createTransport: NonNullable<McpToolServerOptions['createTransport']>; options: McpToolServerOptions; hosting: StdioHosting | undefined;
}): McpTransportLike {
  if (!hosting) return createTransport({}, stdioOptions(options));
  const transport = createTransport({}, hosting.streams);
  hosting.guardTransport({ transport });
  return transport;
}

/**
 * What a promotion did for one tool: the wire name it is published under (also when it was already
 * published before this call), or the reason it was skipped. The model is told this, so a full list is
 * never silent.
 * @returns The name from the exposure's own snapshot, never one derived from the id.
 * @complexity O(n) for n published tools; no effects.
 */
function publicationOutcome({ toolId, delta }: { toolId: string; delta: ToolExposurePromotion }): ToolPublication {
  const skipped = delta.skipped.find(entry => entry.toolId === toolId);
  if (skipped !== undefined) return { skipped: skipped.reason };
  const published = delta.snapshot.tools.find(tool => tool.descriptor.id === toolId);
  return published === undefined ? { skipped: 'not-found' } : { wireName: published.wireName };
}

const startupLogger = createConsoleLogger({ prefix: 'mcp' });

type CommandDiagnostic = { descriptor: ToolDescriptor; reason: string };

function createCommandDiagnostics({ ctx, logger = startupLogger }: { ctx: McpToolContext; logger?: Logger | undefined }) {
  const ignored = new Set<string>();
  const report = ({ descriptor, reason }: CommandDiagnostic) => {
    const { id } = descriptor;
    const source = commandSource(descriptor);
    const options = { ...daemonCallOptions({ ctx }), diagnosticToolIds: [id] };
    const message = safeDiagnostic({ text: unavailableCommandLogText({ id, source, reason }) }, options);
    const errorId = mcpFailureReference({ error: new Error(message), step: 'Check MCP command registration', operation: 'mcp.command.admission', ctx });
    if (errorId === UNAVAILABLE_ERROR_ID) orFallbackSync({
      work: () => logger.warn({ message }), fallback: undefined, step: 'Report MCP command diagnostic',
    });
  };
  const reportIgnoredExample = (diagnostic: CommandDiagnostic) => {
    const { id } = diagnostic.descriptor;
    if (ignored.has(id)) return;
    ignored.add(id);
    report(diagnostic);
  };
  return { report, reportIgnoredExample, logger };
}

function reportProjectedExamples(index: ReadonlyMap<string, McpToolDef>, report: NonNullable<McpToolContext['reportIgnoredExample']>): void {
  for (const { commandDescriptor } of index.values()) {
    if (commandDescriptor === undefined) continue;
    const inspection = inspectCommand(commandDescriptor);
    if (!('reason' in inspection) && inspection.exampleDiagnostic !== undefined) {
      report({ descriptor: commandDescriptor, reason: inspection.exampleDiagnostic });
    }
  }
}

/** A rejected descriptor consumes neither a tool slot nor a schema byte. Keep only its safe reason. */
function createUnavailableCommands({ ctx, report }: { ctx: McpToolContext; report: (diagnostic: CommandDiagnostic) => void }) {
  const reasons = new Map<string, string>();
  const remember = ({ descriptor, reason }: CommandDiagnostic): string => {
    const { id } = descriptor;
    const recorded = reasons.get(id);
    if (recorded !== undefined) return recorded;
    const options = { ...daemonCallOptions({ ctx }), diagnosticToolIds: [id] };
    const text = safeDiagnostic({ text: reason }, options);
    reasons.set(id, text);
    report({ descriptor, reason });
    return text;
  };
  return { reasons, remember };
}

function startupDescriptor({ descriptor, remember, reportIgnoredExample }: {
  descriptor: ToolDescriptor; remember: ReturnType<typeof createUnavailableCommands>['remember'];
  reportIgnoredExample: NonNullable<McpToolContext['reportIgnoredExample']>;
}): readonly ToolDescriptor[] {
  // Frontend-private tools belong to the live frontend roster, even when preloaded by a host.
  const availability = inspectCommand(descriptor);
  if ('reason' in availability) {
    remember({ descriptor, reason: availability.reason });
    return [];
  }
  const parsed = orFallbackSync({
    work: () => parseMcpToolInputSchema({ inputSchema: availability.descriptor.inputSchema, toolId: descriptor.id }),
    fallback: undefined, step: 'check MCP command input schema',
  });
  if (parsed !== undefined) {
    if (availability.exampleDiagnostic !== undefined) reportIgnoredExample({ descriptor, reason: availability.exampleDiagnostic });
    return [availability.descriptor];
  }
  remember({ descriptor, reason: invalidSchemaReason({ id: descriptor.id }) });
  return [];
}

function invalidSchemaReason({ id }: { id: string }): string {
  return `Command ${id} is unavailable because its input schema is invalid.`;
}

function validatePublication({ descriptor, remember }: {
  descriptor: ToolDescriptor; remember: ReturnType<typeof createUnavailableCommands>['remember'];
}): ToolDescriptor {
  const { id } = descriptor;
  const availability = inspectCommand(descriptor);
  const parsed = orFallbackSync({
    work: () => parseMcpToolInputSchema({ inputSchema: availability.descriptor.inputSchema, toolId: id }),
    fallback: undefined, step: 'check MCP command input schema',
  });
  if (parsed === undefined) throw new ToolInputError({ message: remember({ descriptor, reason: invalidSchemaReason({ id }) }) });
  if ('reason' in availability) throw new ToolInputError({ message: remember({ descriptor, reason: availability.reason }) });
  return availability.descriptor;
}

type CommandIdField = 'id' | 'toolId';

/** Wrap the normalized handlers so an operation ID cannot bypass the startup quarantine.
 * Only unavailable contracts are recorded here, never a bad example. */
function withUnavailableCommandGuard({ tool, field, reasons }: { tool: McpToolDef; field: CommandIdField; reasons: ReadonlyMap<string, string> }): McpToolDef {
  return { ...tool, handler: (request) => {
    const name = request.args[field];
    if (typeof name !== 'string') return tool.handler(request);
    const id = field === 'id' ? name : resolveMcpToolName({ name }, {
      isRegistered: candidate => reasons.has(candidate) || request.ctx.diagnosticToolIds?.includes(candidate) === true,
    });
    const reason = reasons.get(id);
    if (reason === undefined) return tool.handler(request);
    if (field === 'id') return unavailableCommandDescription({ id, reason, ctx: request.ctx });
    throw new ToolInputError({ message: reason });
  } };
}

function guardUnavailableCommandTools({ index, startupReasons, reasons }: {
  index: Map<string, McpToolDef>; startupReasons: ReadonlyMap<string, string>; reasons: ReadonlyMap<string, string>;
}): void {
  const fields = [['describe_tool', 'id'], ['execute_delegated_tool', 'toolId'], ['execute_readonly_delegated_tool', 'toolId']] as const;
  for (const [name, field] of fields) {
    const tool = index.get(name);
    // Lazy admission can recover when the daemon next describes a corrected contract.
    if (tool) index.set(name, withUnavailableCommandGuard({ tool, field, reasons: field === 'id' ? startupReasons : reasons }));
  }
}

function reportStartupPublicationSkips({ skipped, logger }: {
  skipped: ToolExposurePromotion['skipped'];
  logger: Pick<Logger, 'warn'>;
}): void {
  const counts = {
    'tool-limit': skipped.filter(({ reason }) => reason === 'tool-limit').length,
    'schema-byte-limit': skipped.filter(({ reason }) => reason === 'schema-byte-limit').length,
    'not-found': skipped.filter(({ reason }) => reason === 'not-found').length,
  };
  const message = `MCP tools/list skipped ${skipped.length} startup tools (${JSON.stringify(counts)}). Use the tool catalog and gateway for unpublished tools.`;
  orFallbackSync({ work: () => logger.warn({ message }), fallback: undefined, step: 'Report MCP publication limits' });
}

/**
 * Own only the MCP projection/dispatch index. F0 owns immutable exposure, and the daemon catalog
 * supplies each descriptor; the temporary source below is not another definition catalog.
 * @returns An install-before-notify publisher and a connection-scoped subscription.
 * @throws On invalid exposure limits or an embedding without notification support. A malformed lazy
 * descriptor returns its recorded reason to the caller instead of publishing.
 * @complexity O(n + s) per promotion for n bounded exposed tools and s schema bytes; no daemon I/O.
 */
function createToolPublisher({ index, server, options, ctx, diagnostics }: {
  index: Map<string, McpToolDef>; server: McpServerLike; options: McpDelegatedToolsOptions | undefined; ctx: McpToolContext;
  diagnostics: ReturnType<typeof createCommandDiagnostics>;
}) {
  if (!options) return { context: {}, subscribe: (_signal: AbortSignal) => {} };
  const notify = server.sendToolListChanged?.bind(server);
  if (!notify) throw new Error('delegated publication requires tools/list_changed support');
  const { report, reportIgnoredExample } = diagnostics;
  const { reasons, remember } = createUnavailableCommands({ ctx, report });
  let descriptors = (options.initialTools ?? []).flatMap(descriptor => startupDescriptor({ descriptor, remember, reportIgnoredExample }));
  guardUnavailableCommandTools({ index, startupReasons: new Map(reasons), reasons });
  const exposure = createToolExposure({ registry: { list: () => descriptors } }, {
    reservedNames: [...index.keys()],
    ...(options.maxTools === undefined ? {} : { maxTools: options.maxTools }),
    ...(options.maxSchemaBytes === undefined ? {} : { maxSchemaBytes: options.maxSchemaBytes }),
  });
  const initial = exposure.promote({ toolIds: descriptors.map(descriptor => descriptor.id) });
  // Startup has no describe_tool response to explain omissions, so report the budget here.
  if (initial.skipped.length > 0) reportStartupPublicationSkips({ skipped: initial.skipped, logger: diagnostics.logger });
  for (const tool of initial.snapshot.tools) index.set(tool.wireName, createTypedDelegatedToolTool({ runId: options.runId, tool }, options));
  descriptors = [];
  const changed = toolListNotifier(notify);
  let admittedFederatedIds: ReadonlySet<string> | undefined;
  const changedContracts = new Set<string>();
  const publishTool: NonNullable<McpToolContext['publishTool']> = async ({ descriptor }, _optional = {}) => {
    // A describe request may have started before the host withdrew this connection.
    if (isWithdrawnFederatedTool(descriptor.id, admittedFederatedIds)) return { skipped: 'not-found' };
    if (descriptor.unavailableReason !== undefined) {
      remember({ descriptor, reason: descriptor.unavailableReason });
      return { skipped: 'not-found' };
    }
    // Validate before promotion: malformed descriptors must not consume a pinned name or budget.
    descriptors = [validatePublication({ descriptor, remember })];
    reasons.delete(descriptor.id);
    const delta = exposure.promote({ toolIds: [descriptor.id] });
    descriptors = [];
    const published = delta.snapshot.tools.find(tool => tool.descriptor.id === descriptor.id);
    // A lazy describe of another tool must not reinstall withdrawn entries from the pinned snapshot.
    if (published && !index.has(published.wireName)) {
      index.set(published.wireName, createTypedDelegatedToolTool({ runId: options.runId, tool: published }, options));
      await changed(true);
    } else await changed(false);
    return publicationOutcome({ toolId: descriptor.id, delta });
  };
  const install = async (snapshot: readonly ToolDescriptor[], { keepAdmitted }: { keepAdmitted?: ReadonlySet<string> } = {}) => {
    const pinned = exposure.getSnapshot({});
    // A failed refresh can withdraw tools but has no new definitions to publish.
    const available = keepAdmitted ? pinned.tools.filter(tool =>
      keepAdmitted.has(tool.descriptor.id) && index.has(tool.wireName)).map(tool => tool.descriptor) : snapshot;
    descriptors = available.filter(item => item.id.startsWith(FEDERATED_TOOL_ID_PREFIX))
      .flatMap(descriptor => startupDescriptor({ descriptor, remember, reportIgnoredExample }));
    const ids = compatibleFederatedIds({ descriptors, pinned, changedContracts });
    const delta = exposure.promote({ toolIds: ids });
    descriptors = [];
    for (const id of ids) reasons.delete(id);
    if (delta.skipped.length) reportStartupPublicationSkips({ skipped: delta.skipped, logger: diagnostics.logger });
    admittedFederatedIds = new Set(ids);
    await changed(syncFederatedTools({ index, options, delta, visible: admittedFederatedIds }));
  };
  return { context: { publishTool }, subscribe: (signal: AbortSignal) => options.subscribeFederatedDescriptors?.(install, signal) };
}

// A concrete contract is pinned for the connection. Once it changes, a fresh connection
// is needed to publish it, even if subsequent refreshes describe the same replacement.
function compatibleFederatedIds({ descriptors, pinned, changedContracts }: {
  descriptors: readonly ToolDescriptor[];
  pinned: ToolExposurePromotion['snapshot'];
  changedContracts: Set<string>;
}): string[] {
  const previous = new Map(pinned.tools.map(tool => [tool.descriptor.id, tool.descriptor]));
  const ids: string[] = [];
  for (const descriptor of descriptors) {
    const prior = previous.get(descriptor.id);
    if (prior && !isDeepStrictEqual(federatedContract(prior), federatedContract(descriptor))) {
      changedContracts.add(descriptor.id);
    }
    if (!changedContracts.has(descriptor.id)) ids.push(descriptor.id);
  }
  return ids;
}

function federatedContract(descriptor: ToolDescriptor) {
  const { inputSchema, outputSchema, inputExample, description, readOnly, sideEffects, requiresConfirmation, scheduledSpendApproval } = descriptor;
  return { inputSchema, outputSchema, inputExample, description, readOnly, sideEffects, requiresConfirmation, scheduledSpendApproval };
}

function isWithdrawnFederatedTool(id: string, admitted: ReadonlySet<string> | undefined): boolean {
  return admitted !== undefined && id.startsWith(FEDERATED_TOOL_ID_PREFIX) && !admitted.has(id);
}

// Wire names and budgets remain pinned for the session. Only visibility changes, and all
// additions go through the run's normal delegated executor, including its approval checks.
function syncFederatedTools({ index, options, delta, visible }: {
  index: Map<string, McpToolDef>; options: McpDelegatedToolsOptions; delta: ToolExposurePromotion; visible: ReadonlySet<string>;
}): boolean {
  let changed = false;
  for (const tool of delta.snapshot.tools) {
    const { id } = tool.descriptor;
    if (!id.startsWith(FEDERATED_TOOL_ID_PREFIX) || visible.has(id) === index.has(tool.wireName)) continue;
    if (visible.has(id)) index.set(tool.wireName, createTypedDelegatedToolTool({ runId: options.runId, tool }, options));
    else index.delete(tool.wireName);
    changed = true;
  }
  return changed;
}

function toolListNotifier(notify: NonNullable<McpServerLike['sendToolListChanged']>) {
  let notificationPending = false;
  return async (changed: boolean) => {
    if (!changed && !notificationPending) return;
    // Clear before awaiting: a concurrent promotion must retain its own unsent notification.
    notificationPending = false;
    try { await notify({}); } catch (error) { notificationPending = true; throw error; }
  };
}

type HostConfig = {
  readonly requiredArgs: McpToolServerRequiredArgs;
  readonly options: McpToolServerOptions;
  readonly resources: readonly McpResourceDef[];
  readonly resourceIndex: ReturnType<typeof buildResourceIndex>;
  readonly createServer: NonNullable<McpToolServerOptions['createServer']>;
  readonly createTransport: NonNullable<McpToolServerOptions['createTransport']>;
};
type ActivityTracker = ReturnType<typeof createActivityTracker>;

/** Per-connection pieces the tool-call handler reads: the tool table, base context and optional result pages. */
type ToolCallScope = {
  readonly toolIndex: ReturnType<typeof buildToolIndex>;
  readonly ctx: McpToolContext;
  readonly resultPages: ReturnType<typeof createToolResultPages> | undefined;
};

function createCallToolHandler(cfg: HostConfig, { toolIndex, ctx, resultPages }: ToolCallScope) {
  const { options } = cfg;
  const { observeUnknownCall } = cfg.requiredArgs;
  return async ({ request }: { request: { params: { name: string; arguments?: Record<string, unknown> } } }, { extra }: { extra?: CallProgressExtra } = {}) => {
    const callContext = extra?.signal !== undefined ? { ...ctx, signal: extra.signal } : ctx;
    const resolvedName = resolveMcpToolName({ name: request.params.name }, { isRegistered: candidate => toolIndex.has(candidate) });
    let effectiveName = resolvedName;
    const callLocalTool: NonNullable<McpToolContext['callLocalTool']> = async ({ name, input, requireReadOnly }, _optional = {}) => {
      const tool = toolIndex.get(resolveMcpToolName({ name }, { isRegistered: candidate => toolIndex.has(candidate) }));
      if (!tool) return undefined;
      if (requireReadOnly && tool.annotations?.readOnlyHint !== true) {
        throw new ToolInputError({ message: `Tool "${name}" is not declared read-only; use execute_delegated_tool.` });
      }
      // The local destination owns the delivery policy and message claims for this call.
      effectiveName = tool.name;
      // Keep nesting bounded: a local gateway's own handler receives the base context.
      return handleToolCall({ name, tools: toolIndex, ctx: callContext }, { rawArgs: input, renderNotes: false });
    };
    // One keepalive per CLI call: the nested `callLocalTool` await above is deliberately not wrapped.
    const progress = startCallProgress({ extra }, { scheduler: options.progressScheduler, logger: options.logger });
    const result = await handleToolCall({ name: request.params.name, tools: toolIndex,
      ctx: { ...callContext, callLocalTool } }, { rawArgs: request.params.arguments, observeUnknownCall, renderNotes: false }).finally(progress.stop);
    const checkedMessages = effectiveName === 'check_messages';
    // A delegated check must keep its trusted nonce and claim only once, just like a direct check.
    const readableResult = renderNormalizationNotes(checkedMessages ? result : (resultPages?.project({
      result, ctx: callContext, oversize: isCatalogRead(effectiveName) ? 'catalog' : 'refuse',
    }) ?? result));
    if (!options.messageRelay || checkedMessages) return readableResult;
    return prependRunUserMessages({ result: readableResult, relay: options.messageRelay, ctx: callContext });
  };
}

/** Catalog discovery can retain a continuation beyond the in-memory page store. */
function isCatalogRead(name: string): boolean {
  return name === META_TOOLS.search || name === META_TOOLS.describe;
}

function registerResourceHandlers({ cfg, server, ctx, withActivity }: {
  cfg: HostConfig;
  server: ReturnType<HostConfig['createServer']>;
  ctx: McpToolContext;
  withActivity: ActivityTracker;
}): void {
  const { resources, resourceIndex } = cfg;
  bindSdkResourceHandlers({ server,
    listResources: withActivity(async () => ({ resources: resourcesToList({ resources }) })),
    readResource: () => withActivity(async ({ request }: { request: { params: { uri: string } } }) => handleResourceRead({ uri: request.params.uri, resources: resourceIndex, ctx })),
  });
}

function bindDeleteLifetime(ctx: McpToolContext, hook: McpToolContext['deleteApproval'], lifetime: AbortSignal): McpToolContext {
  if (!hook) return ctx;
  return { ...ctx, deleteApproval: (call, execute) => {
    // SDK cancellation covers one request. Transport closure withdraws all open cards.
    const signal = call.signal ? AbortSignal.any([call.signal, lifetime]) : lifetime;
    return hook({ ...call, signal }, async args => {
      // A late callback from a disconnected client cannot consume a stale decision.
      signal.throwIfAborted();
      await execute(args);
    });
  } };
}

/** Install the shared tool/resource dispatch for either hosting lifecycle. O(tools + resources).
 * Transport closure clears result pages; the returned cleanup also covers failed stdio closure.
 */
async function connectHost(cfg: HostConfig, { transport, withActivity }: {
  transport: McpTransportLike;
  withActivity: ActivityTracker;
}): Promise<() => void> {
  const { requiredArgs, options, resources } = cfg;
  const resultPages = options.resultPaging ? createToolResultPages({}) : undefined;
  const toolIndex = buildToolIndex({ tools: [...requiredArgs.tools, ...(resultPages ? [resultPages.tool] : [])] });
  let ctx = buildToolContext({ resolvedBaseUrl: await requiredArgs.resolveBaseUrl() }, options);

  const lifetime = new AbortController();
  ctx = bindDeleteLifetime(ctx, options.deleteApproval, lifetime.signal);
  const server = cfg.createServer({
    info: { name: requiredArgs.name, version: requiredArgs.version },
    options: {
      capabilities: { tools: options.delegatedTools ? { listChanged: true } : {}, ...(resources.length > 0 ? { resources: {} } : {}) },
      ...(options.instructions !== undefined ? { instructions: options.instructions } : {}),
    },
  });

  const diagnostics = createCommandDiagnostics({ ctx, logger: options.logger });
  reportProjectedExamples(toolIndex, diagnostics.reportIgnoredExample);
  const publisher = createToolPublisher({ index: toolIndex, server, options: options.delegatedTools, ctx, diagnostics });
  ctx = { ...ctx, reportIgnoredExample: diagnostics.reportIgnoredExample, ...publisher.context };

  bindSdkToolHandlers({ server,
    listTools: withActivity(async () => ({ tools: toolsToList({ tools: [...toolIndex.values()] }) })),
    callTool: () => withActivity(createCallToolHandler(cfg, { toolIndex, ctx, resultPages })),
  });
  if (resources.length > 0) registerResourceHandlers({ cfg, server, ctx, withActivity });

  try {
    await server.connect({ transport });
    const onclose = transport.onclose;
    const dispose = () => { lifetime.abort(); resultPages?.clear({}); };
    transport.onclose = () => { dispose(); onclose?.(); };
    publisher.subscribe(lifetime.signal);
    return dispose;
  } catch (error) {
    lifetime.abort();
    resultPages?.clear({});
    throw error;
  }
}

/** Own the stdio lifecycle: idle exit, optional hosting guards and teardown. */
async function runOwnedTransport(cfg: HostConfig): Promise<void> {
  const { options } = cfg;
  let closeTransportForIdle: (() => void) | null = null;
  const idleExit = createMcpIdleExitController({
    idleMs: options.idleMs ?? DEFAULT_IDLE_MS,
    onIdle: () => closeTransportForIdle?.(),
  });
  const hosting = hostingForOptions(options);
  const withActivity = createActivityTracker({ idleExit, hosting });
  const transport = createHostedTransport({ createTransport: cfg.createTransport, options, hosting });
  let disposeHost: (() => void) | undefined;
  try {
    closeTransportForIdle = () => {
      void transport.close({}).catch(() => {});
    };
    disposeHost = await connectHost(cfg, { transport, withActivity });

    // `connect()` sets `transport.onmessage` to its own protocol-dispatch handler; wrap it so
    // every inbound message also counts as activity for the idle-exit timer, without losing
    // the SDK's own routing.
    const sdkOnMessage = transport.onmessage;
    transport.onmessage = ({ message }) => {
      idleExit.noteActivity({});
      sdkOnMessage?.({ message });
    };

    await waitForTransportClose({ transport, idleExit, hosting, stdin: options.stdin ?? process.stdin });
  } finally {
    disposeHost?.();
    idleExit.dispose({});
    if (hosting) void hosting.dispose();
    closeTransportForIdle = null;
  }
}

/**
 * Builds an MCP tool host with a stdio lifecycle unless run() receives an explicit transport.
 * Construction is synchronous and cheap (validates tool-name uniqueness via
 * {@link buildToolIndex} and resource-uri uniqueness via {@link buildResourceIndex}); all I/O —
 * resolving the daemon URL, connecting the transport, serving requests — happens in the returned
 * handle's `run()`.
 */
export function createMcpToolServer(requiredArgs: McpToolServerRequiredArgs, options: McpToolServerOptions = {}): McpToolServerHandle {
  validateFrameLimit(options);
  // Validate eagerly, but keep the mutable dispatch index inside run() so re-runs are isolated.
  buildToolIndex({ tools: requiredArgs.tools });
  const resources = options.resources ?? [];
  const cfg: HostConfig = {
    requiredArgs, options, resources, resourceIndex: buildResourceIndex({ resources }),
    createServer: options.createServer ?? defaultCreateServer,
    createTransport: options.createTransport ?? ((required, optional) =>
      defaultCreateTransport(required, { ...optional, startupTrace: options.startupTrace })),
  };

  return {
    async run({ transport: externalTransport }: { transport?: McpTransportLike }): Promise<void> {
      if (externalTransport) {
        await connectHost(cfg, { transport: externalTransport, withActivity: handler => async (...args) => handler(...args) });
        return;
      }
      await runOwnedTransport(cfg);
    },
  };
}
