import { mountRoutes } from './mount-routes.js';
import { personalCliToolsRoutes } from './personal-cli-tools.js';
import { sqliteDurabilityRoutes } from './sqlite-durability.js';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { Clock } from '@jini-ai/core/primitives';
import type { SqliteSyncOpener } from '@jini-ai/core/contracts/storage';
/**
 * @module create-local-node-daemon
 *
 * The "host preset" (extraction-plan.md §2.4) that lets a brand-new product boot a running daemon
 * process by implementing zero interfaces: assembles `@jini-ai/daemon/store/event-log/sqlite`'s durable `EventLog`,
 * `@jini-ai/daemon`'s `RunLifecycle` and `AgentExecutor` (the driver that actually spawns an agent
 * CLI subprocess for 23 of the 24 registered defs — see `@jini-ai/daemon`'s own archived provenance ledger), an HTTP
 * app wrapped in `@jini-ai/http-kit`'s route-registration guard and security middleware, a caller's own
 * `@jini-ai/core` packs, and the generic daemon-status routes, then listens and returns `{url, server,
 * stop}`.
 *
 * **As of 2026-07-29 this is a thin listener/discovery wrapper over `composeJiniKernel`** (see
 * `compose-jini-kernel.ts`). Everything it used to assemble inline — the kernel, the tool registry,
 * every route family — now comes from the shared feature catalog, pinned to the immutable
 * `local-daemon-v1` capability profile so this function's mounted surface, route order, tool
 * registration order and shutdown sequence are byte-for-byte what they have always been. The reason
 * for the change is not this function; it is that a preset assembling routes and tools inline, next
 * to a separate composable surface, guarantees the two eventually disagree about what a "feature"
 * mounts. There is now one path, and this is a caller of it.
 *
 * Callers who want a different surface pass `profile`/`capabilities`/`features`; callers who pass
 * nothing get the historical daemon exactly. `local-daemon-v1` is immutable: a future feature never
 * silently joins it.
 *
 * Also writes (2026-07-21) a `@jini-ai/sidecar`-backed local daemon-registry record — see
 * `resolveDaemonRegistryPath`'s own doc and this file's `CreateLocalNodeDaemonConfig.discoveryFile`
 * — once the real bound port is known, and removes it during `stop()`.
 *
 * This preset supported a switchable `transport: 'express' | 'fastify'` HTTP transport from
 * 2026-07-19 through 2026-07-22; it was removed since nothing ever consumed `transport: 'fastify'`
 * in practice — see `archived provenance ledger`'s dated entry and the `future/fastify-transport` branch.
 */
import type { Server } from 'node:http';
import { bindQueueRetention, type QueueRetentionConfig } from './queue-retention.js';
import type { ApprovalCardPorts, ApprovalCardsAdapter, BoundApprovalCards } from './approval-cards-port.js';

import express, { type Express } from 'express';
import { sweepStaleCliAttachments, type DetectedAgent } from '@jini-ai/agent-runtime';
import type { Bindings, Principal, ToolRegistration } from '@jini-ai/core';
import type { AnyPack, MissingTokenIds } from '@jini-ai/core/composition';
import type { ResolveRunInput, RunLifecycle } from '@jini-ai/daemon';
import type { BaseUrlGuardPort, ProviderToolTurnPort } from '@jini-ai/core/contracts/agents';
import type { ProxyProviderRegistration } from '@jini-ai/core/contracts/agents/proxy-provider';
import { applyRequestTracking, createExpressErrorResponder, installRouteRegistrationGuard, mountPackHttp } from '@jini-ai/http-kit';
import { createLocalSameOriginPolicy, type RouteErrorPorts, type RouteHostContext } from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost, DelegatedToolExecuteRequest,  RunStartHandler,  WorkspaceRootResolver } from '@jini-ai/daemon/http';
import { removeDaemonRegistryRecordIfCurrent, resolveDaemonRegistryPath, writeDaemonRegistryRecord } from '@jini-ai/sidecar';

import { composeJiniKernel, type JiniKernelSecurity, type KernelBoundIds } from './compose-jini-kernel.js';
import type { BuiltInFeatureOptions } from './builtin-features.js';
import type { TerminalFeatureOptions } from './terminal-service.js';
import type { CapabilityId, JiniProfileId } from './feature.js';
import { closeHttpServer, normalizeDaemonBindHost } from './host-bootstrap.js'; import { createLocalRouteErrors, PRESET_JSON_PARSER_LIMIT_BYTES, presetRouteHost } from './route-host.js';

const DEFAULT_BIND_HOST_ENV_VAR = 'JINI_BIND_HOST';
/** Leaves room for the listener to close inside `installGracefulShutdown`'s 10s forced exit. */
const DEFAULT_RUN_STOP_TIMEOUT_MS = 4_000;

// Re-exported from their new home so this module's long-standing public surface is unchanged.
export { buildDaemonDbOperations, projectDetectedAgent } from './builtin-features.js';
export { classifyRunFailureForRetry } from './kernel-base.js';

/**
 * Extracts the real bound TCP port from `server.address()`'s result once a `'listening'` event
 * has fired.
 *
 * @param address - The raw return value of `server.address()`.
 * @returns The bound port, or `null` if `address` is `null` (not yet listening), a string (a Unix
 * domain socket path — this module never listens on one), or an `AddressInfo` with a non-positive port.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function resolveBoundPort({ address }: { address: { port: number } | string | null }, _optional: Record<string, never> = {}): number | null {
  if (address == null || typeof address === 'string') return null;
  return address.port > 0 ? address.port : null;
}

/**
 * The host a daemon's reported base URL should use: binding to every interface (`0.0.0.0` / `::`)
 * is not itself a connectable address, so callers are told to use the IPv4 loopback address
 * instead; and an IPv6 literal is returned in bracketed authority form.
 *
 * The brackets are not cosmetic. `http://${'::1'}:5000` is not a URL — `new URL()` throws on it and
 * so does `fetch`, which made a daemon bound to `::1` hand back a base URL nothing could use and
 * write that same unusable string into its discovery record. RFC 3986 §3.2.2 requires the brackets
 * for any IPv6 literal in an authority, precisely so the address's own colons cannot be read as the
 * port separator.
 *
 * @param bindHost - The literal host `createLocalNodeDaemon` bound to (already normalized).
 * @returns `'127.0.0.1'` for an all-interfaces bind host, `'[…]'` for an IPv6 literal (already-
 * bracketed input is returned unchanged), otherwise `bindHost` unchanged.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function resolveReportHost({ bindHost }: { bindHost: string }, _optional: Record<string, never> = {}): string {
  if (bindHost === '0.0.0.0' || bindHost === '::') return '127.0.0.1';
  // A colon can only mean "IPv6 literal" here: a bind host is a host, never a `host:port` pair, and
  // no DNS name or IPv4 address contains one.
  if (bindHost.includes(':') && !bindHost.startsWith('[')) return `[${bindHost}]`;
  return bindHost;
}

export type { KernelBoundIds };

/**
 * Product-level HTTP composition seam. Incubating capabilities register their routes here instead
 * of becoming downward dependencies of this locked host preset.
 */
export interface LocalNodeHttpExtensionContext {
  readonly adapter: RouteHostContext;
  /** The host object route lists are built with (`@jini-ai/daemon/http`'s `*Routes({ deps, host })`); mount the list with {@link mountRoutes}. Same origin policy as `adapter`. */
  readonly routeHost: DaemonRouteHost;
  readonly lifecycle: RunLifecycle;
  readonly dataDir: string;
}

export type LocalNodeHttpExtension = (app: Express, context: LocalNodeHttpExtensionContext) => void;

export interface CreateLocalNodeDaemonConfig<
  Packs extends readonly AnyPack[],
  BoundIds extends string = KernelBoundIds,
> {
  /** Directory the daemon's durable state lives in. The directory itself must already exist. */
  dataDir: string;
  /** The external host supplies its driver; Jini never autoloads SQLite. */
  open: SqliteSyncOpener;
  packs: Packs;
  /** Provider tool-turn implementations behind `/api/proxy`; the host binds them (this preset ships none). */
  toolTurns: ProviderToolTurnPort;
  /** Provider registrations behind `/api/proxy` (request parser plus runner call per provider); the host imports the vendor factories and injects them (this preset ships none). */
  proxyProviders: readonly ProxyProviderRegistration[];
  /** Base-URL guard the research provider validates against; the host binds it (this preset ships none). */
  baseUrlGuard: BaseUrlGuardPort;
  /**
   * Extends the kernel's own pre-bound `EventLog`/`RunLifecycle` bindings with whatever a pack's
   * own deps require. A callback rather than a pre-built `Bindings` instance because
   * `Bindings.bind()` mutates and returns `this`.
   */
  bindings?: (b: Bindings<KernelBoundIds>) => Bindings<BoundIds>;
  /** TCP port to listen on. Defaults to `0` (ask the OS for an ephemeral free port). */
  port?: number;
  /** Host/address to bind to. Defaults to `'127.0.0.1'` (loopback-only). */
  host?: string;
  /** Env var names for the optional bearer-token gate. Defaults to `JINI_API_TOKEN` / `JINI_DISABLE_API_AUTH`. Ignored when `security` below selects `sidecar-strict`. */
  apiToken?: { tokenEnvVar?: string; disableEnvVar?: string };
  /**
   * Raises this preset's default `jini-local` gate to `sidecar-strict` — see
   * {@link JiniKernelSecurity}'s own doc for what that changes: every `/api` request must carry the
   * bearer token, including one from `127.0.0.1`, and an unconfigured token fails closed rather than
   * serving unauthenticated callers. `host` is supplied automatically from this config's own `host`
   * (there is nowhere else for it to disagree with, so it is not this option's to set again).
   * Omitted (the default) keeps `jini-local` exactly as every existing caller already has it.
   */
  security?: Omit<Extract<JiniKernelSecurity, { readonly mode: 'sidecar-strict' }>, 'host'>;
  /** Invoked once the HTTP listener has fully closed, before the durable `EventLog` is closed. */
  onShutdown?: () => Promise<void> | void;
  /** Disposable queues supplied by the host. Scheduled passes measure by default. */
  queueRetention?: QueueRetentionConfig;
  /**
   * How long `stop()` waits for the runs it started through the built-in agent executor to end.
   * One still going after that is recorded as failed and resumable. Defaults to 4000ms.
   */
  runStopTimeoutMs?: number;
  /**
   * Delete and payment approval cards, from `createApprovalCards` in
   * `@jini-ai/server/approval-cards`. Without it (or ports in `agentExecutor`) nothing can show a
   * card, and a run whose CLI could delete unasked is refused. Ports in `agentExecutor` win.
   * The same adapter handles outbound actions and access changes.
   */
  approvalCards?: ApprovalCardsAdapter;
  /** Snapshotted per daemon; defaults to `process.env`. The caller's object is never mutated. */
  env?: NodeJS.ProcessEnv;
  /** Bind the preset and custom run handlers to the same owned runtime and explicit policies. */
  agentExecutor?: Parameters<typeof composeJiniKernel>[0]['agentExecutor'];
  /**
   * Process control, file lock and atomic writer; the host binds them (this preset imports no platform
   * implementation). The writer also writes the discovery registry record.
   */
  osPorts: Parameters<typeof composeJiniKernel>[0]['osPorts'];
  /** Optional detector override for a host with custom PATH/env policy or a deterministic test fixture. */
  agentDetector?: () => Promise<readonly DetectedAgent[]>;
  /** Supplies readiness checks for the host's runtime and recorder when configured. */
  health?: Omit<NonNullable<BuiltInFeatureOptions['health']>, 'isShuttingDown'>;
  /**
   * Optional host-owned driver attached immediately after `POST /api/runs` durably starts a run.
   * Takes full precedence over {@link resolveRunInput} when both are supplied.
   */
  onRunStarted?: RunStartHandler;
  /**
   * Host-owned prompt/cwd/env composition seam. When supplied and `onRunStarted` is not, this
   * daemon builds a default `RunStartHandler` that resolves each run's input through this seam and
   * drives it straight to the zero-config `AgentExecutor`. Ignored when `onRunStarted` is supplied.
   */
  resolveRunInput?: ResolveRunInput;
  /**
   * Resolves a `resourceRef` to a filesystem working directory for `POST /api/resources/:resourceRef/open-in`.
   * Defaults to `denyAllWorkspaceRoots`: the route exists and is reachable but denies every call
   * with `404`, never fabricating or guessing a path.
   */
  resolveWorkspaceRoot?: WorkspaceRootResolver;
  /** Opt into PTYs with `() => loadRealSpawnPty({})` from `@jini-ai/server/adapters/node-pty`. */
  loadTerminalSpawnPty?: TerminalFeatureOptions['loadSpawnPty'];
  /** Terminal discovery and authorization use the shared settings, unless the host overrides them. */
  terminal?: Pick<TerminalFeatureOptions, 'principal' | 'settings' | 'policy' | 'exposeToModel'>;
  /**
   * Optional product/capability route registrars. They run after the host's security middleware
   * and locked route packs, before caller packs and daemon-status routes.
   */
  httpExtensions?: readonly LocalNodeHttpExtension[];
  /**
   * The host's reporter and tracker. Present → every route this daemon mounts (kernel features and
   * `httpExtensions` alike) answers an unanticipated failure with one ERR ID, one host record, one
   * tracker report and one `http.route` operation per typed route. Omit to use the local reporter.
   */
  errors?: RouteErrorPorts;
  /** Enable test-run labels on incoming requests in a test host. */
  testRunCorrelation?: boolean;
  /**
   * Host-contributed `{descriptor, handler, policy}` triples, registered into the same internal
   * registry this preset's own gated tools (`jini.terminal.create`, `daemon.db.*`) use — and so
   * executed through the same `ToolExecutor`, inheriting its authorization, confirmation, timeout,
   * cancellation, output truncation, and audit trail.
   *
   * @throws At startup if a `descriptor.id` is already registered — by another entry here, or by
   * one of the preset's own tools. The registry is append-only by design.
   */
  toolRegistrations?: readonly ToolRegistration[];
  /**
   * Resolves the `Principal` one `POST /api/delegated-tool-calls` request executes as.
   *
   * Missing host resolution refuses the delegated call.
   */
  resolveDelegatedPrincipal?: (request: DelegatedToolExecuteRequest) => Principal | Promise<Principal>;
  /**
   * Where this daemon's local discovery record (URL/host/port/pid) is written once it starts
   * listening. Defaults to `<dataDir>/daemon.json`. Pass `false` to disable. Best-effort: a failure
   * here never fails daemon startup or shutdown.
   */
  discoveryFile?: string | false;
  /**
   * Capability profile this daemon composes against.
   *
   * @default 'local-daemon-v1' — the immutable compatibility profile holding exactly the surface
   * this preset has always mounted. Changing it changes which route families exist; see
   * `feature.ts` for the vocabulary and why profiles are versioned rather than edited.
   */
  profile?: JiniProfileId;
  /**
   * Raises or lowers the profile's capability ceiling. A denial always wins: explicitly enabling a
   * feature whose capability is denied here is a startup error naming both, never a silent
   * re-opening of a coarse switch.
   */
  capabilities?: Readonly<Partial<Record<CapabilityId, boolean | undefined>>>;
  /**
   * Turns individual features on or off within whatever the capability ceiling permits — e.g.
   * `{ terminal: false, daemonDb: false }`. A feature turned off here registers **neither its
   * routes nor its tools**, so a disabled capability is absent from the shared registry rather than
   * merely unrouted.
   */
  features?: Readonly<Record<string, boolean | undefined>>;
}

export interface LocalNodeDaemon {
  /** The daemon's real, resolved base URL (reflects the actual bound port even when `port: 0` was requested). */
  readonly url: string;
  readonly server: Server;
  /**
   * Gracefully shuts the daemon down: stops the runs the built-in agent executor is driving (each is
   * recorded as failed and resumable), closes the HTTP listener, disposes every composed feature
   * (releasing whatever a feature or caller pack holds open), removes the discovery record, runs
   * the caller's `onShutdown` hook, then closes the durable sqlite handles. Idempotent and safe to
   * call more than once, or concurrently.
   */
  stop(): Promise<void>;
  /** Every feature actually composed, with why and what it grants. */
  readonly activeFeatures: readonly string[];
  /** Present with `approvalCards`. A host that drives its own `createAgentExecutor` spreads these into it. */
  readonly approvalPorts?: ApprovalCardPorts;
}

type LocalPresetConfig = CreateLocalNodeDaemonConfig<readonly AnyPack[], string>;

function localKernelOptions(
  { config }: { config: LocalPresetConfig },
  _optional: Record<string, never> = {},
) {
  return {
    profile: config.profile ?? 'local-daemon-v1',
    ...(config.capabilities === undefined ? {} : { capabilities: config.capabilities }),
    ...(config.features === undefined ? {} : { features: config.features }),
    packs: config.packs,
    ...(config.bindings === undefined ? {} : { bindings: config.bindings }),
    ...(config.toolRegistrations === undefined ? {} : { toolRegistrations: config.toolRegistrations }),
  };
}

function localSecurity(
  { config, host }: { config: LocalPresetConfig; host: string },
  _optional: Record<string, never> = {},
): JiniKernelSecurity {
  return config.security
    ? { ...config.security, host }
    : {
        mode: 'jini-local',
        host,
        ...(config.apiToken === undefined ? {} : { apiToken: config.apiToken }),
      };
}

function localFeatureOptions(
  { config, host, isShuttingDown, requestShutdown }: {
    config: LocalPresetConfig;
    host: string;
    isShuttingDown: () => boolean;
    requestShutdown: () => void;
  },
  _optional: Record<string, never> = {},
): BuiltInFeatureOptions {
  return {
    health: { ...config.health, isShuttingDown },
    runs: {
      ...(config.onRunStarted === undefined ? {} : { onRunStarted: config.onRunStarted }),
      ...(config.resolveRunInput === undefined ? {} : { resolveRunInput: config.resolveRunInput }),
    },
    ...(config.agentDetector === undefined ? {} : { agents: { detector: config.agentDetector } }),
    hostTools: {
      ...(config.resolveWorkspaceRoot === undefined ? {} : { resolveWorkspaceRoot: config.resolveWorkspaceRoot }),
    },
    terminal: {
      ...config.terminal,
      ...(config.loadTerminalSpawnPty === undefined ? {} : { loadSpawnPty: config.loadTerminalSpawnPty }),
      ...(config.resolveWorkspaceRoot === undefined ? {} : { resolveWorkspaceRoot: config.resolveWorkspaceRoot }),
    },
    ...(config.resolveDelegatedPrincipal === undefined
      ? {}
      : { delegatedToolCalls: { resolvePrincipal: config.resolveDelegatedPrincipal } }),
    modelProxy: { toolTurns: config.toolTurns, providers: config.proxyProviders },
    research: { baseUrlGuard: config.baseUrlGuard },
    daemonStatus: {
      host,
      isShuttingDown,
      requestShutdown,
    },
  };
}

/** The daemon's own same-origin policy: the bound port is read on every call because routes are built before the listener binds. */
function localOriginPolicy(
  { env, resolvedPortRef }: { env: NodeJS.ProcessEnv; resolvedPortRef: { readonly current: number } },
  _optional: Record<string, never> = {},
) {
  return createLocalSameOriginPolicy({
    port: () => resolvedPortRef.current,
    env,
    config: { allowedOriginsEnvVar: 'JINI_ALLOWED_ORIGINS', webPortEnvVar: 'JINI_WEB_PORT', bindHostEnvVar: 'JINI_BIND_HOST' },
  });
}

function createLocalDaemonApp({ observability }: RouteErrorPorts, testRunCorrelation = false): Express {
  const app: Express = express();
  app.disable('x-powered-by');
  installRouteRegistrationGuard({ app });
  const trackRequest = observability.trackRequest?.bind(observability);
  if (trackRequest) applyRequestTracking({ app, observability: { trackRequest } }, { testRunCorrelation });
  return app;
}

function composeLocalDaemonKernel(config: LocalPresetConfig, context: {
  app: Express;
  adapter: RouteHostContext;
  host: string;
  env: NodeJS.ProcessEnv;
  resolvedPortRef: { current: number };
 
  isShuttingDown: () => boolean;
  requestShutdown: () => void;
  cards: BoundApprovalCards | undefined;
}): ReturnType<typeof composeJiniKernel> {
  const { app, adapter, host, env, resolvedPortRef, isShuttingDown, requestShutdown, cards } = context;
  return composeJiniKernel({
    app, adapter, resolvedPortRef,
    storage: { kind: 'sqlite', dataDir: config.dataDir, open: config.open },
    osPorts: config.osPorts,
    ...localKernelOptions({ config }),
    security: localSecurity({ config, host }),
    env,
    ...(cards || config.agentExecutor ? { agentExecutor: { ...cards?.ports, ...config.agentExecutor } } : {}),
    featureOptions: localFeatureOptions({ config, host,
      isShuttingDown,
      requestShutdown,
    }),
    // Product extensions, then caller-pack routes — the historical position, between the locked
    // route families and the daemon-status routes.
    onAfterApiRoutes: (mountedApp, daemon, base) => {
      // The local API already authenticates requests before mounting this app-wide setting.
      if (base.personalCliTools && localSecurity({ config, host }).mode === 'jini-local') {
        mountRoutes({ app: mountedApp, routes: personalCliToolsRoutes(base.personalCliTools) });
      }
      if (base.sqliteDurability && localSecurity({ config, host }).mode === 'jini-local') {
        mountRoutes({ app: mountedApp, routes: sqliteDurabilityRoutes(base.sqliteDurability) });
      }
      if (cards) mountRoutes({ app: mountedApp, routes: cards.routes({ host: presetRouteHost({ context: adapter, parserLimitBytes: PRESET_JSON_PARSER_LIMIT_BYTES }) }) });
      for (const registerExtension of config.httpExtensions ?? []) {
        registerExtension(mountedApp, { adapter, routeHost: presetRouteHost({ context: adapter, parserLimitBytes: PRESET_JSON_PARSER_LIMIT_BYTES }), lifecycle: base.lifecycle, dataDir: config.dataDir });
      }
      mountPackHttp({ app: mountedApp, packs: config.packs, daemon });
    },
  });
}

function listenLocalNodeDaemon(
  { app, requestedPort, host, reporter }: { app: Express; requestedPort: number; host: string; reporter: ErrorReporter },
  _optional: Record<string, never> = {},
): Promise<Server> {
  return new Promise<Server>((resolve, reject) => {
    // The Promise constructor also captures a synchronous bind failure.
    const server = app.listen(requestedPort, host);
    const startupError = (error: Error): void => {
      server.off('listening', listening);
      reject(error);
    };
    const listening = (): void => {
      const runtimeError = (error: Error): void => {
        recordFailureReference({ error, step: 'Serve daemon listener', operation: 'daemon.listen' }, { reporter });
      };
      server.on('error', runtimeError);
      server.once('close', () => { server.off('error', runtimeError); });
      server.off('error', startupError);
      resolve(server);
    };
    server.once('error', startupError);
    server.once('listening', listening);
  });
}

function bestEffortDiscovery(
  { step, work, reporter }: { step: string; work: () => Promise<void>; reporter: ErrorReporter },
  _optional: Record<string, never> = {},
): Promise<void> {
  return orFallback({ work, step, fallback: undefined }, {
    observe: ({ error }) => { recordFailureReference({ error, step, operation: 'daemon.discovery' }, { reporter }); },
  });
}

async function startLocalDaemonListener({ kernel, host, registryPath, writer, clock, reporter, resolvedPortRef, stop, activeFeatures, onListening, listen }: {
  kernel: Awaited<ReturnType<typeof composeJiniKernel>>;
  host: string;
  registryPath: string | null;
  writer: Parameters<typeof composeJiniKernel>[0]['osPorts']['writer'];
  clock: Clock;
  reporter: ErrorReporter;
  resolvedPortRef: { current: number };
  stop: () => Promise<void>;
  activeFeatures: readonly string[];
  onListening: (server: Server) => void;
  listen: () => Promise<Server>;
}): Promise<LocalNodeDaemon> {
  try {
    const server = await listen();
    onListening(server);
    // Keep-alive gaps may span SSE bursts; headersTimeout must exceed keepAliveTimeout.
    server.keepAliveTimeout = 120_000;
    server.headersTimeout = 125_000;
    const boundPort = resolveBoundPort({ address: server.address() });
    if (!boundPort) {
      throw new Error(`@jini-ai/server: daemon failed to resolve listening port (address=${JSON.stringify(server.address())})`);
    }
    resolvedPortRef.current = boundPort;
    const reportedHost = resolveReportHost({ bindHost: host });
    const reportedUrl = `http://${reportedHost}:${boundPort}`;
    // Publish the handle only after discovery I/O; discovery failure remains best-effort.
    if (registryPath !== null) {
      await bestEffortDiscovery({ reporter, step: 'Publish daemon discovery', work: () =>
        writeDaemonRegistryRecord({ registryPath, writer, record: {
          url: reportedUrl, host: reportedHost, port: boundPort,
          pid: process.pid, startedAt: new Date(clock.nowMs()).toISOString(),
        } }),
      });
    }
    return { url: reportedUrl, server, stop, activeFeatures };
  } catch (error) {
    // A failed boot releases acquired resources and preserves its original failure.
    try { await kernel.close(); } catch { /* Keep the startup error. */ }
    throw error;
  }
}

async function teardownLocalDaemon(
  { server, kernel, registryPath, reporter, onShutdown, runStopTimeoutMs, retention }: {
    server: Server; kernel: Awaited<ReturnType<typeof composeJiniKernel>>;
    registryPath: string | null; reporter: ErrorReporter; onShutdown: LocalPresetConfig['onShutdown'];
    runStopTimeoutMs: number;
    retention: ReturnType<typeof bindQueueRetention>;
  },
  _optional: Record<string, never> = {},
): Promise<void> {
  const steps = [
    // Before the listener closes, so open event streams receive each run's end.
    { step: 'End dispatched runs', work: async () => { await kernel.base.endDispatchedRuns?.({ signal: AbortSignal.timeout(runStopTimeoutMs) }); } },
    { step: 'Close daemon listener', work: () => closeHttpServer(server) },
    { step: 'Stop queue retention', work: () => retention?.stop() },
    { step: 'Dispose daemon features', work: () => kernel.disposeFeatures() },
    { step: 'Dispose caller packs', work: () => kernel.disposeCallerPacks() },
    { step: 'Remove daemon discovery', work: () => registryPath === null ? undefined : bestEffortDiscovery({
      reporter, step: 'Remove daemon discovery',
      work: () => removeDaemonRegistryRecordIfCurrent({ registryPath, pid: process.pid }),
    }) },
    { step: 'Run host shutdown hook', work: () => onShutdown?.() },
    { step: 'Close daemon storage', work: () => kernel.closeBase() },
  ];
  let firstFailure: { error: unknown } | undefined;
  for (const { step, work } of steps) {
    try { await work(); }
    catch (error) {
      // Keep the first failure for stop() and its deferred caller, while still releasing everything.
      if (!firstFailure) firstFailure = { error };
      else recordFailureReference({ error, step, operation: 'daemon.shutdown' }, { reporter });
    }
  }
  if (firstFailure) throw firstFailure.error;
}

function bindLocalApprovalCards(
  { config, lifecycle }: { config: LocalPresetConfig; lifecycle: () => RunLifecycle },
  _optional: Record<string, never> = {},
): BoundApprovalCards | undefined {
  return config.approvalCards?.bind({ lifecycle, clock: config.osPorts.clock });
}

function withApprovalPorts(
  { daemon, cards }: { daemon: LocalNodeDaemon; cards: BoundApprovalCards | undefined },
  _optional: Record<string, never> = {},
): LocalNodeDaemon {
  return cards ? { ...daemon, approvalPorts: cards.ports } : daemon;
}

/**
 * Boots a complete, runnable `@jini-ai/core` daemon process.
 *
 * Preserves `createDaemon`'s compile-time "missing binding" error through this wrapper: the same
 * `MissingTokenIds<Packs, BoundIds>` conditional gate `createDaemon` itself uses forces a call site
 * with an unbound pack dependency to fail to typecheck with the missing token id(s) visible.
 *
 * **Why two overloads instead of one generic signature:** when a type parameter both has a default
 * and is referenced inside a conditional type in the same parameter position where it also needs to
 * be inferred from a nested callback's return type, TypeScript resolves it to the default *instead
 * of* inferring from the callback, silently defeating the gate on exactly the call shape
 * (`bindings` provided) where it matters most. Splitting into two overloads sidesteps the inference
 * conflict entirely. Both directions are covered by `@ts-expect-error` proofs in
 * `create-local-node-daemon.typecheck.ts`.
 *
 * @param config - See {@link CreateLocalNodeDaemonConfig}.
 * @returns A promise resolving to `{url, server, stop, activeFeatures}` once the daemon is listening.
 * @throws Rejects if the port is already in use (`EADDRINUSE`), the host can't be bound
 * (`EACCES`/`EADDRNOTAVAIL`), the OS reports a listening socket with no resolvable port, or the
 * composition itself is invalid. On any of these every sqlite handle already opened is closed
 * before rejecting, so a failed boot never leaks an open file handle.
 * @complexity O(1) beyond the packs' own `services()`/`http()` costs.
 * @overallScore 100/100
 */
export async function createLocalNodeDaemon<const Packs extends readonly AnyPack[]>(
  config: CreateLocalNodeDaemonConfig<Packs, KernelBoundIds> &
    { bindings?: undefined } &
    (MissingTokenIds<Packs, KernelBoundIds> extends never
      ? unknown
      : { readonly __missingBindings: MissingTokenIds<Packs, KernelBoundIds> }),
  _optional?: Record<string, never>,
): Promise<LocalNodeDaemon>;
export async function createLocalNodeDaemon<const Packs extends readonly AnyPack[], BoundIds extends string>(
  config: CreateLocalNodeDaemonConfig<Packs, BoundIds> &
    { bindings: (b: Bindings<KernelBoundIds>) => Bindings<BoundIds> } &
    (MissingTokenIds<Packs, BoundIds> extends never
      ? unknown
      : { readonly __missingBindings: MissingTokenIds<Packs, BoundIds> }),
  _optional?: Record<string, never>,
): Promise<LocalNodeDaemon>;
export async function createLocalNodeDaemon(
  config: CreateLocalNodeDaemonConfig<readonly AnyPack[], string>,
  _optional: Record<string, never> = {},
): Promise<LocalNodeDaemon> {
  const host = normalizeDaemonBindHost({ input: config.host });
  // Origin checks must retain this daemon's bind host without mutating the caller or process env.
  const env = { ...(config.env ?? process.env), [DEFAULT_BIND_HOST_ENV_VAR]: host };
  const requestedPort = config.port ?? 0;
  const registryPath =
    config.discoveryFile === false ? null : (config.discoveryFile ?? resolveDaemonRegistryPath({ dataDir: config.dataDir }));

  const resolvedPortRef = { current: requestedPort };
  // The kernel's origin middleware and per-route guards must share the same daemon-local env.
  // `errors` rides on the one adapter, so the kernel's route host and every extension's route host
  // (both built from this object) answer in the same reporter mode.
  const errors = config.errors ?? createLocalRouteErrors({ clock: config.osPorts.clock });
  const retention = bindQueueRetention(config.queueRetention, errors.reporter);
  const adapter: RouteHostContext = { originPolicy: localOriginPolicy({ env, resolvedPortRef }), errors };

  let shuttingDown = false;
  let stopPromise: Promise<void> | null = null;
  let server: Server;

  const app = createLocalDaemonApp(errors, config.testRunCorrelation);
  // Cards are raised only by a running agent, by which time the kernel exists.
  let composedLifecycle: RunLifecycle;
  const cards = bindLocalApprovalCards({ config, lifecycle: () => composedLifecycle });

  const kernel = await composeLocalDaemonKernel(config, {
    app, adapter, host, env, resolvedPortRef,
    isShuttingDown: () => shuttingDown,
    requestShutdown: stop,
    cards,
  });
  composedLifecycle = kernel.base.lifecycle;
  app.use(createExpressErrorResponder({ reporter: errors.reporter }));

  function stop(): Promise<void> {
    shuttingDown = true;
    return stopPromise ??= teardownLocalDaemon({
      server, kernel, registryPath, reporter: errors.reporter, onShutdown: config.onShutdown, retention,
      runStopTimeoutMs: config.runStopTimeoutMs ?? DEFAULT_RUN_STOP_TIMEOUT_MS,
    });
  }

  // Attachment folders a killed daemon left behind. Not awaited: startup never waits on cleanup.
  void sweepStaleCliAttachments().then(({ failures }) => {
    for (const error of failures) errors.reporter.record({ error, step: 'attachment-staging-sweep', operation: 'daemon.start' });
  });

  const activeFeatures = kernel.activation.active.map((record) => record.id);

  const daemon = await startLocalDaemonListener({
    kernel, host, registryPath, writer: config.osPorts.writer, clock: config.osPorts.clock, reporter: errors.reporter, resolvedPortRef, stop, activeFeatures,
    onListening: (listeningServer) => { server = listeningServer; },
    listen: () => listenLocalNodeDaemon({ app, requestedPort, host, reporter: errors.reporter }),
  });
  // A client can request shutdown while listener startup finishes registering discovery.
  if (!shuttingDown) retention?.start();
  return withApprovalPorts({ daemon, cards });
}
