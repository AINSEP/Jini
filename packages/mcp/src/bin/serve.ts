#!/usr/bin/env node
/**
 * @module @jini-ai/mcp/bin/serve
 *
 * The bootable `jini-mcp` binary (`package.json`'s `"bin": { "jini-mcp": "./dist/bin/serve.js" }`)
 * — the real executable entry point gap 3's MCP-callback continuation-transport spike needed and
 * did not have (see `070311a07^:packages/daemon/source-map.md`'s "run/chat orchestration gap 3, part 1"
 * addition, and this package's own dated section in `archived provenance ledger`). `../server/tool-server.js`'s
 * `createMcpToolServer` was always designed to run as *this process's own* stdio — meant to be a
 * script a client (Claude Code) spawns as its own child subprocess and talks to over that child's
 * stdin/stdout — but until this file, nothing in this package actually was that script.
 *
 * Follows the CLI entry point's established shape for a bootable, side-effect-guarded, `#!/usr/bin/env
 * node` entry point: a named, fully-dependency-injected `serve()` export (importable for tests, or
 * for a consumer building its own bin wrapper around it) plus a bottom-of-file guard that only
 * calls it for real when this module is the actual process entrypoint — mirrors that file's own
 * `isMainModule` check (Node's ESM equivalent of the CommonJS `require.main === module` idiom).
 * Deliberately **not** re-exported from `../index.ts`: that barrel is a plain library dependency, and
 * this file's whole purpose is a `process.env`-reading, stdio-serving, potentially `process.exit`-
 * calling side effect — bundling it into the library barrel would mean `import '@jini-ai/mcp'` could
 * start behaving like a spawned MCP server.
 *
 * **Default mode.** One `jini-mcp` process serves exactly one run for
 * its entire lifetime — the spawning daemon injects {@link RUN_ID_ENV_VAR} into the child's own
 * environment before Claude Code (which in turn spawns *this* as its own MCP server child, per its
 * `.mcp.json`) ever starts talking to it. That is what lets `execute_delegated_tool`
 * (`../server/tools/delegated-tool.js`) close over a fixed `runId` at construction time instead of
 * trusting a model-supplied one — see that module's own doc for why that boundary matters. Every
 * other tool this server hosts (`RUN_TOOLS`, `../server/tools/run-tools.js`) is run-agnostic and
 * needed no such scoping.
 *
 * **Daemon-URL resolution** follows the spawning host's environment: no baked-in default, just
 * `resolveDaemonUrl` (the CLI transport) wired to a `--daemon-url`-shaped precedence chain — except this
 * default mode has no argv to parse (an MCP client launches it with a fixed `command`/`args`/`env`, not
 * interactive flags), so only the env-var step applies: {@link DAEMON_URL_ENV_VAR}. When unset,
 * `resolveDaemonUrl` throws, and this file's own top-level error boundary turns that into a clean
 * stderr message + non-zero exit rather than an unhandled rejection.
 */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { existsSync, realpathSync, writeSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createStartupTrace, type StartupSpanSink, type StartupTrace } from '@jini-ai/core/contracts/runtime';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { isLoopbackHostname } from '@jini-ai/core/net';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createErrorReporter, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { withoutUndefined } from '@jini-ai/core/records';
import type { createMcpToolServer as createMcpToolServerDefault } from '../server/tool-server.js';
import type { RunToolHostOptions } from '../server/run-tool-host.js';
import type { McpMessageRelay } from '../server/message-relay.js';

/** The one run this process is scoped to for its entire lifetime. Set by the spawning daemon, never by the MCP client. */
export const RUN_ID_ENV_VAR = 'JINI_RUN_ID';
/** Checked (only) when resolving the daemon HTTP base URL — see `resolveDaemonUrl`'s own docs; matches the CLI entry point's identically-named constant. */
export const DAEMON_URL_ENV_VAR = 'JINI_DAEMON_URL';
/**
 * Bearer credential for this process's daemon callbacks, set by the spawning daemon when it issued
 * one (see `@jini-ai/daemon`'s `McpJsonInjectionOptions.credential`).
 *
 * **Optional, unlike {@link RUN_ID_ENV_VAR}.** A daemon whose `/api` surface trusts loopback issues
 * no credential, and this process must keep working against one exactly as before — so an unset
 * value means "send no `Authorization` header", never a startup failure. When a daemon *does*
 * require a credential and none was delivered, that daemon's own gate answers 401; refusing to boot
 * here instead would be guessing at a policy this process cannot observe.
 */
export const DAEMON_TOKEN_ENV_VAR = 'JINI_DAEMON_TOKEN';
/**
 * Overrides the delegated-tool request deadline (see `DEFAULT_DELEGATED_TOOL_TIMEOUT_MS`).
 *
 * **Optional.** This process is spawned as a subprocess by the daemon, so env is the only channel
 * a host has to reach `CreateExecuteDelegatedToolToolOptions.delegatedToolTimeoutMs`; without this
 * var that option would be unreachable in the real deployment path and the default would be the
 * only value the system could ever run with.
 *
 * A host sets it to its own exchange total-lifetime ceiling plus headroom. An unset, non-numeric,
 * or non-positive value means "use the default" rather than a startup failure — same posture as
 * {@link DAEMON_TOKEN_ENV_VAR}, and for the same reason: this process cannot observe the host
 * policy that would make a given number correct, so it must not refuse to boot over one.
 */
export const DELEGATED_TOOL_TIMEOUT_ENV_VAR = 'JINI_DELEGATED_TOOL_TIMEOUT_MS';
/** JSON array of host-selected visible registry IDs; never sourced from diagnostic IDs. */
export const STARTUP_TOOL_IDS_ENV_VAR = 'JINI_STARTUP_TOOL_IDS';
/** Trusted host capability: 0 omits component discovery, 1 enables it; unset omits discovery. */
// Unset omits discovery too, because a run cannot assume the host mounted it.
export const COMPONENT_CATALOG_ENV_VAR = 'JINI_COMPONENT_CATALOG';

const SERVER_NAME = 'jini-mcp';
export interface ServeDeps {
  /** Payload-free child-process measurements, separate from MCP stdout. */
  readonly startupSpanSink?: StartupSpanSink;
  readonly startupNowMs?: () => number;
  /** @default process.env */
  readonly env?: NodeJS.ProcessEnv;
  /** @default process.stderr.write */
  readonly writeErr?: (args: { text: string }) => void;
  /** @default process.exit; inject for tests (must not return) */
  readonly exit?: (args: { code: number }) => never;
  /** @default the real environment-only daemon URL resolution */
  readonly resolveDaemonUrl?: (required: Record<string, never>, options: McpDaemonUrlOptions) => Promise<string>;
  /** @default the real createMcpToolServer */
  readonly createMcpToolServer?: typeof createMcpToolServerDefault;
  /** Threaded into `execute_delegated_tool`'s per-call correlation id. @default node:crypto randomUUID */
  readonly generateToolUseId?: (required: Record<string, never>) => string;
  // Previous transport contract: Threaded into every tool's daemon call. @default the global fetch
  /** Omit to use the run host's loopback transport, whose header wait can outlast global fetch. */
  readonly fetchImpl?: typeof fetch;
  readonly reporter?: Pick<ErrorReporter, 'record'>;
  /** @default process.stdin */
  readonly stdin?: Readable;
  /** @default process.stdout */
  readonly stdout?: Writable;
  /** Receives unexpected startup faults at the owning executable. */
  readonly onStartFailure?: (fault: { error: unknown; step: string }) => void;
}

/** This executable has no flags or discovery phase: its spawning host supplies the environment. */
export interface McpDaemonUrlOptions {
  env: NodeJS.ProcessEnv;
  warn: (required: { message: string }) => void;
}

// Keep the bin's environment-only assembly here; a general CLI resolver would introduce a
// runtime dependency on another shell. No discovery/default URL is selected for a run child.
async function resolveDaemonUrlDefault(_required: Record<string, never>, options: McpDaemonUrlOptions): Promise<string> {
  const url = options.env[DAEMON_URL_ENV_VAR];
  if (!url) {
    throw new LaunchConfigurationError(`no daemon URL resolved: ${DAEMON_URL_ENV_VAR} is unset or empty; ` +
      'the spawning Jini daemon must set it to its HTTP base URL.');
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch { return url; }
  if (parsed.protocol !== 'https:' && !isLoopbackHostname({ hostname: parsed.hostname })) {
    options.warn({ message: `daemon URL ${redactUserinfo(url, parsed)} is neither loopback nor HTTPS; traffic to a remote, non-HTTPS daemon is not encrypted.` });
  }
  return url;
}

// Keeps credentials out of the warning; a URL without userinfo is shown exactly as given.
function redactUserinfo(url: string, parsed: URL): string {
  if (!parsed.username && !parsed.password) return url;
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
}

function defaultWriteErr({ text }: { text: string }): void {
  process.stderr.write(text);
}

function reportStartFailure(
  { error, writeErr }: { error: unknown; writeErr: typeof defaultWriteErr },
  deps: Pick<ServeDeps, 'onStartFailure'>,
): void {
  if (error instanceof LaunchConfigurationError) {
    writeErr({ text: `${SERVER_NAME}: ${error.copy}\n` });
    return;
  }
  if (deps.onStartFailure) {
    deps.onStartFailure({ error, step: 'Start the MCP server' });
    return;
  }
  writeErr({ text: `${SERVER_NAME}: The MCP server could not start. Check the daemon connection and restart the MCP server.\n` });
}

/**
 * Assembles and runs the `jini-mcp` stdio MCP server: `RUN_ID_ENV_VAR` (required — this process
 * has no meaningful default run to serve) plus `DAEMON_URL_ENV_VAR` resolution, then hosts
 * `RUN_TOOLS` (run-agnostic) alongside a fresh `execute_delegated_tool` def scoped to the resolved
 * `runId`, and the active-context resource. Resolves once the client disconnects (stdin EOF) or the
 * idle-exit window elapses (`createMcpToolServer`'s own default). Enables describe publication and
 * resolves startup descriptors before connecting stdio. Never bare-throws: every error
 * path reports the failure and requests exit code 1.
 * The host now opts in to each optional route, including the active-context tool and resource.
 */
export async function serve(_requiredArgs: Record<string, never>, deps: ServeDeps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  const writeErr = deps.writeErr ?? defaultWriteErr;
  const exit = deps.exit ?? (({ code }: { code: number }): never => process.exit(code));
  const resolveDaemonUrlFn = deps.resolveDaemonUrl ?? resolveDaemonUrlDefault;

  const runId = env[RUN_ID_ENV_VAR];
  if (typeof runId !== 'string' || runId.length === 0) {
    writeErr({ text: `${SERVER_NAME}: missing required ${RUN_ID_ENV_VAR} environment variable (this process must be spawned by a Jini daemon, which sets it)\n` });
    exit({ code: 1 });
    return;
  }

  const startupTrace = stdioStartupTrace({ env, runId, writeErr }, deps);
  const resolveBaseUrl = () => resolveDaemonUrlFn({}, { env, warn: ({ message }) => writeErr({ text: message }) });

  const delegatedGatewayOptions = buildDelegatedGatewayOptions({ env }, deps);
  const messageRelay = resolveMessageRelay({ env, runId, writeErr, exit });
  try {
    // Door and mailbox use this executable too. Load the run server only for a run child.
    const createMcpToolServerFn = deps.createMcpToolServer ?? (await import('../server/tool-server.js')).createMcpToolServer;
    await startStdioHost({ env, runId, resolveBaseUrl, createMcpToolServer: createMcpToolServerFn,
      delegatedGatewayOptions, messageRelay, startupTrace }, deps);
  } catch (error) {
    reportStartFailure({ error, writeErr }, deps);
    exit({ code: 1 });
  }
}

function stdioStartupTrace({ env, runId, writeErr }: { env: NodeJS.ProcessEnv; runId: string; writeErr: typeof defaultWriteErr },
  { startupSpanSink, startupNowMs = () => performance.now() }: ServeDeps = {},
): StartupTrace | undefined {
  const sink: StartupSpanSink | undefined = startupSpanSink ?? (env.JINI_MCP_STARTUP_TIMING === '1'
    ? span => writeErr({ text: `jini-mcp startup ${JSON.stringify(span)}\n` }) : undefined);
  if (!sink) return undefined;
  const trace = createStartupTrace({ runId, nowMs: startupNowMs, sink });
  trace({ name: 'mcp.stdio', phase: 'point' });
  return trace;
}

/** Keep transport assembly separate so process defaults and the exit boundary stay readable. */
async function startStdioHost({ env, runId, resolveBaseUrl, createMcpToolServer, delegatedGatewayOptions, messageRelay, startupTrace }: {
  env: NodeJS.ProcessEnv; runId: string; resolveBaseUrl: () => Promise<string>;
  createMcpToolServer: typeof createMcpToolServerDefault; delegatedGatewayOptions: DelegatedGatewayOptions;
  messageRelay: McpMessageRelay | undefined;
  startupTrace: StartupTrace | undefined;
}, deps: ServeDeps = {}): Promise<void> {
  const diagnosticToolIds = parseLaunchToolIds({ env, key: 'JINI_DIAGNOSTIC_TOOL_IDS' });
  // The daemon call has no header wait of its own (global fetch gives up after 300 s); the caller's signal and each route's deadline still end it.
  // Absent credential => no `authHeaders` at all => byte-identical request headers to before this
  // env var existed. See DAEMON_TOKEN_ENV_VAR's doc for why an unset value is not a startup failure.
  const { assembleRunToolHost } = await import('../server/run-tool-host.js');
  const assembled = await assembleRunToolHost({ runId, resolveBaseUrl }, {
    ...delegatedGatewayOptions,
    ...helperRouteOptions({ env }),
    ...withoutUndefined({ source: { credential: env[DAEMON_TOKEN_ENV_VAR], fetchImpl: deps.fetchImpl,
      messageRelayNonce: messageRelay?.nonce, startupTrace } }),
    startupToolIds: parseLaunchToolIds({ env, key: STARTUP_TOOL_IDS_ENV_VAR }),
    ...(diagnosticToolIds.length ? { diagnosticToolIds } : {}),
  });
  await createMcpToolServer(assembled.required, { ...assembled.options,
    ...withoutUndefined({ source: { stdin: deps.stdin, stdout: deps.stdout, reporter: deps.reporter } }),
  }).run({});
}

function helperRouteOptions({ env }: { env: NodeJS.ProcessEnv }, _optional = {}): Pick<RunToolHostOptions, 'componentCatalog' | 'activeContext' | 'runManagement' | 'agentList' | 'batchToolDescriptors' | 'federationRefresh'> {
  return {
    componentCatalog: routeEnabled({ env, key: COMPONENT_CATALOG_ENV_VAR }),
    activeContext: routeEnabled({ env, key: 'JINI_ACTIVE_CONTEXT' }),
    runManagement: routeEnabled({ env, key: 'JINI_RUN_MANAGEMENT' }),
    agentList: routeEnabled({ env, key: 'JINI_AGENT_LIST' }),
    batchToolDescriptors: routeEnabled({ env, key: 'JINI_BATCH_TOOL_DESCRIPTORS' }),
    federationRefresh: routeEnabled({ env, key: 'JINI_FEDERATION_REFRESH' }),
  };
}

/** A malformed trusted capability must not silently enable unusable discovery tools. */
function routeEnabled({ env, key }: { env: NodeJS.ProcessEnv; key: string }, _optional = {}): boolean {
  const flag = env[key];
  if (flag === '1') return true;
  if (flag === undefined || flag === '0') return false;
  throw new LaunchConfigurationError(`${key} must be 0 or 1`);
}

/** Enable both relay surfaces only for a trusted spawn flag with its per-run nonce.
 * Invalid enabled configuration fails startup through the existing stderr/exit boundary. */
function resolveMessageRelay({ env, runId, writeErr, exit }: {
  env: NodeJS.ProcessEnv; runId: string;
  writeErr: NonNullable<ServeDeps['writeErr']>; exit: NonNullable<ServeDeps['exit']>;
}, _options = {}): McpMessageRelay | undefined {
  if (env.JINI_MESSAGE_RELAY !== '1') return undefined;
  const nonce = env.JINI_MESSAGE_RELAY_NONCE ?? '';
  if (!/^[a-f0-9]{48}$/u.test(nonce)) {
    writeErr({ text: `${SERVER_NAME}: relay spawn requires a 48-hex-character JINI_MESSAGE_RELAY_NONCE\n` });
    return exit({ code: 1 });
  }
  return { runId, nonce };
}

type DelegatedGatewayOptions = Pick<RunToolHostOptions, 'generateToolUseId' | 'delegatedToolTimeoutMs' | 'delegatedResultMarkers'>;

// Shared by both gateways so their run scope, correlation-id source, and deadline cannot diverge
// — the only difference between the two defs is the read-only constraint each declares.
function buildDelegatedGatewayOptions({ env }: { env: NodeJS.ProcessEnv }, deps: ServeDeps = {}): DelegatedGatewayOptions {
  const rawTimeout = env[DELEGATED_TOOL_TIMEOUT_ENV_VAR];
  return withoutUndefined({ source: {
    generateToolUseId: deps.generateToolUseId,
    delegatedResultMarkers: env.JINI_DELEGATED_RESULT_MARKERS === '1' ? true : undefined,
    // Parsed, not validated: `createExecuteDelegatedToolTool` already rejects a non-finite or
    // non-positive value back to the default, so `NaN` from a malformed env var lands there too.
    delegatedToolTimeoutMs: rawTimeout === undefined ? undefined : Number(rawTimeout),
  } });
}

class LaunchConfigurationError extends Error {
  constructor(readonly copy: string) { super(copy); }
}

// Only the spawning host supplies registration metadata. Never learn exceptions from an
// error body or model arguments: either would turn a secret into its own redaction exemption.
function parseLaunchToolIds({ env, key }: { env: NodeJS.ProcessEnv; key: string }): string[] {
  const toolIds: unknown = orFallbackSync({ work: () => JSON.parse(env[key] ?? '[]') as unknown, fallback: null, step: 'Read configured MCP startup tool IDs' });
  if (!Array.isArray(toolIds) || !toolIds.every(id => typeof id === 'string')) {
    throw new LaunchConfigurationError(`${key} must be a JSON array of registered tool IDs`);
  }
  return toolIds;
}

async function runMcpExecutable(): Promise<void> {
  // Write only the incident summary, synchronously, before the process exits.
  const write = ({ message }: { message: string }): void => {
    writeSync(process.stderr.fd, `${SERVER_NAME}: ${message}\n`);
  };
  const randomHex = ({ bytes }: { bytes: number }): string => randomBytes(bytes).toString('hex');
  const reporter = createErrorReporter({
    logger: { error: write, warn: write },
    ids: { newId: () => mintToolErrorId({ randomHex }) },
    clock: { nowMs: () => Date.now() },
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    versions: { app: 'unknown', jini: 'unknown' },
    observability: createNoopObservabilityPort({}),
  }, { randomHex });
  let exiting = false;
  function fatal(fault: { error: unknown; step: string }): void {
    if (exiting) return;
    exiting = true;
    uninstall();
    try {
      reporter.record({ ...fault, operation: 'process.fatal' });
    } finally {
      process.exit(1);
    }
  }
  const uncaught = (error: unknown): void => fatal({ error, step: 'Uncaught exception' });
  const rejected = (error: unknown): void => fatal({ error, step: 'Unhandled rejection' });
  function uninstall(): void {
    process.removeListener('uncaughtException', uncaught);
    process.removeListener('unhandledRejection', rejected);
  }
  process.on('uncaughtException', uncaught);
  process.on('unhandledRejection', rejected);
  try {
    await serve({}, { onStartFailure: fatal, reporter });
  } catch (error) {
    fatal({ error, step: 'Start the MCP server' });
  } finally {
    uninstall();
  }
}

// Only run for real when this module is the actual process entrypoint (`node dist/bin/serve.js`,
// or the `jini-mcp` bin shim pnpm/npm links to it) — not merely imported, e.g. by this file's own
// tests importing the named `serve` export above. Mirrors the CLI entry point's identical guard.
// Canonical paths recognize npm bin symlinks; a missing argv path is an unrelated import.
const isMainModule = process.argv[1] !== undefined && existsSync(process.argv[1])
  && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
if (isMainModule) {
  if (process.argv[2] === 'door') {
    try {
      const { runDoor } = await import('./door.adapter.js');
      await runDoor(process.argv.slice(3));
    } catch {
      process.stderr.write('Cannot discover a running door. Usage: jini-mcp door --app <id>\n');
      process.exitCode = 1;
    }
  } else if (process.argv[2] === 'mailbox') {
    try {
      const { runMailbox } = await import('./mailbox.js');
      await runMailbox({ client: process.argv[3] ?? 'cli' });
    } catch (error) {
      // Without the daemon the Node and directory advice would mislead, so name what to install instead.
      const missingDaemon = (error as { code?: unknown }).code === 'MCP_MAILBOX_DAEMON_UNAVAILABLE';
      process.stderr.write(missingDaemon
        ? `Local peer mailbox could not load @jini-ai/daemon. Install @jini-ai/daemon and retry. ${describeErrorForLog({ err: error })}\n`
        : `Mailbox startup failed. Use Node 22.13+ and check access to ~/.jini-mailbox. ${describeErrorForLog({ err: error })}\n`);
      process.exitCode = 1;
    }
  } else await runMcpExecutable();
}
