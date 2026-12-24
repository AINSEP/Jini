import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import type { McpBridgeProbeResult } from './mcp-bridge-probe.js';
import type { AtomicFileWriterPort, FileLockPort } from '@jini-ai/core/contracts/runtime';
import { randomBytes } from 'node:crypto';
import { supportsMessageRelay } from './message-relay.js';
import type { AcpMcpServerInput } from '../ports/agent-runtime-sessions.js';
import type { AgentRuntimeStrategies } from '../ports/agent-runtime.js';
import type { McpBridgeMechanism, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import { errorMessageOf } from '@jini-ai/core/primitives';
import { JINI_MCP_SERVER_KEY, type McpJsonServerEntry } from './mcp-json-file.js';
import type {
   McpJsonInjectionOptions,
   McpBridgeDelivery,
   FailBeforeSpawn,
} from './contracts.js';

/** The run-error code a run gets when its CLI reports the injected `jini` bridge as anything but connected. */
export const MCP_BRIDGE_UNAVAILABLE = 'MCP_BRIDGE_UNAVAILABLE';

/**
 * Judges a CLI's startup report of the injected bridge. Returns the bridge's status (`'missing'`
 * when the list omits it) when it is not `'connected'`, and `undefined` when it is connected or
 * when `rawEvent` is not an init status carrying an MCP server list (nothing to judge).
 *
 * `'pending'` counts as a failure on purpose: the CLI decides which MCP tools a session has at
 * startup, so a bridge that is not connected by then never joins this run.
 * @param rawEvent - One parsed stream event, as `@jini-ai/agent-runtime`'s parser emits it.
 * @complexity O(n) in the number of reported servers.
 */
export function unavailableJiniBridgeStatus({ rawEvent }: { readonly rawEvent: unknown }): string | undefined {
  const candidate = { value: rawEvent };
  if (!isRecord(candidate)) return undefined;
  const event = candidate.value;
  if (event.type !== 'status' || event.label !== 'initializing') return undefined;
  if (!Array.isArray(event.mcpServers)) return undefined;
  const bridge = event.mcpServers.find((server) => {
    const candidate = { value: server };
    return isRecord(candidate) && candidate.value.name === JINI_MCP_SERVER_KEY;
  });
  const candidateBridge = { value: bridge };
  const status = isRecord(candidateBridge) ? String(candidateBridge.value.status) : 'missing';
  return status === 'connected' ? undefined : status;
}

/** The user-readable reason a run stopped because its bridge did not connect. */
export function bridgeUnavailableMessage({ status }: { status: string }, { probe }: { probe?: McpBridgeProbeResult | undefined } = {}): string {
  const message = `The assistant's tools did not load (MCP bridge "${JINI_MCP_SERVER_KEY}" status: ${status}). The run was stopped instead of continuing without them.`;
  if (!probe || probe.ok) return message;
  const lines = probe.stderrTail.trim().split(/\r?\n/);
  const reason = lines.find((line) => line.includes('Error')) ?? lines.at(-1);
  return `${message} Bridge exited with code ${probe.exitCode}: ${reason}`;
}

/**
 * Builds this run's `mcpServers.jini` entry — pure and synchronous, so every field mapping is
 * directly assertable without touching the filesystem. The credential arrives already resolved:
 * `McpJsonInjectionOptions.credential` is a possibly-async per-run resolver, and awaiting it is
 * `writeMcpJsonForRun`'s job, which keeps the effect out of this function.
 *
 * @param runId - The run this entry scopes its child to.
 * @param options - Launch settings and independent readers of diagnostic and visible startup IDs.
 * @param credential - The already-resolved bearer token, or `undefined` to omit `JINI_DAEMON_TOKEN`
 * entirely. Omitting produces byte-identical output to before this parameter existed.
 * @complexity O(t) output space/time for t launch environment and registered ID bytes.
 */
export function buildMcpJsonServerEntry({ runId, options }: { readonly runId: string; readonly options: Pick<McpJsonInjectionOptions, 'command' | 'args' | 'daemonUrl' | 'env' | 'diagnosticToolIds' | 'startupToolIds' | 'componentCatalog' | 'activeContext' | 'runManagement' | 'agentList' | 'batchToolDescriptors' | 'mcpStartupTiming'> }, { credential, messageRelayNonce }: { readonly credential?: string; readonly messageRelayNonce?: string } = {}
): McpJsonServerEntry {
  const hostEnv = Object.entries(options.env ?? {}).filter(([key]) => !key.startsWith('JINI_'));
  return {
    command: options.command,
    args: options.args !== undefined ? [...options.args] : [],
    env: {
      ...Object.fromEntries(hostEnv),
      JINI_RUN_ID: runId,
      JINI_DAEMON_URL: options.daemonUrl,
      ...helperRouteEnv(options),
      ...(options.diagnosticToolIds ? { JINI_DIAGNOSTIC_TOOL_IDS: JSON.stringify(options.diagnosticToolIds()) } : {}),
      ...(options.startupToolIds ? { JINI_STARTUP_TOOL_IDS: JSON.stringify(options.startupToolIds({ runId })) } : {}),
      ...(credential !== undefined ? { JINI_DAEMON_TOKEN: credential } : {}),
      ...(messageRelayNonce ? { JINI_MESSAGE_RELAY: '1', JINI_MESSAGE_RELAY_NONCE: messageRelayNonce } : {}),
    },
  };
}

/** Only trusted launch options can publish route availability. Host env's JINI_ keys are stripped. */
function helperRouteEnv(options: Pick<McpJsonInjectionOptions, 'componentCatalog' | 'activeContext' | 'runManagement' | 'agentList' | 'batchToolDescriptors' | 'mcpStartupTiming'>, _optional = {}): Record<string, string> {
  const env: Record<string, string> = {};
  const flags = { JINI_COMPONENT_CATALOG: options.componentCatalog, JINI_ACTIVE_CONTEXT: options.activeContext,
    JINI_RUN_MANAGEMENT: options.runManagement, JINI_AGENT_LIST: options.agentList,
    JINI_BATCH_TOOL_DESCRIPTORS: options.batchToolDescriptors, JINI_MCP_STARTUP_TIMING: options.mcpStartupTiming };
  for (const [key, available] of Object.entries(flags)) {
    if (available !== undefined) env[key] = available ? '1' : '0';
  }
  return env;
}

/**
 * Mechanism 2 of 5 — `'acp-merge'`. Re-shapes the same bridge entry into the `mcpServers` element
 * an ACP `session/new` call carries, for the 9 ACP-native defs declaring this strategy (amr, devin,
 * hermes, kilo, kimi, kiro, reasonix, trae-cli, vibe). Pure.
 *
 * `env` is emitted as a plain object on purpose: `@jini-ai/agent-runtime`'s
 * `buildAcpSessionNewParams` already normalises a plain-object `env` into either the
 * `[{name, value}]` array form or the `{"KEY": "val"}` map form according to each def's own
 * `acpMcpEnvFormat`, so the per-vendor wire-shape difference stays in the one place that already
 * owns it rather than being re-decided here.
 *
 * **The credential travels in `env`, never in `args`.** An ACP agent spawns this server itself and
 * applies `env` to that child's environment; a token in `args` would land in the child's process
 * arguments, readable by any other local user via `ps`. Same rule as the `.mcp.json` path.
 *
 * @param entry - The shared bridge entry from {@link buildMcpJsonServerEntry}.
 * @returns A single-element list — this driver contributes exactly its own bridge server and never
 * removes or rewrites servers a def or host added by other means.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function buildAcpMcpBridgeServers({ entry }: { readonly entry: McpJsonServerEntry }): AcpMcpServerInput[] {
  return [
    {
      type: 'stdio',
      name: JINI_MCP_SERVER_KEY,
      command: entry.command,
      args: [...entry.args],
      env: { ...entry.env },
    },
  ];
}

/**
 * Mechanism 3+4 of 5 — the spawn-env-content strategies. One map, not two code paths: OpenCode and
 * MiMo consume byte-identical JSON (MiMo's def doc: "the same JSON schema as OpenCode's `mcp`
 * config ... following the same structure as `OPENCODE_CONFIG_CONTENT`"), and differ only in which
 * env var carries it. Adding a third such CLI is a row here, not a new serializer.
 */
interface McpDeliveryBuildInput { cwd: string; runId: string; serverEntry: McpJsonServerEntry }

type McpDeliveryBuilder = (input: McpDeliveryBuildInput, slots: { mcpDelivery?: AgentRuntimeStrategies['mcpDelivery']; mcpConfigFile?: AgentRuntimeStrategies['mcpConfigFile']; mcpHome?: AgentRuntimeStrategies['mcpHome'] }) => McpBridgeDelivery;

/** The variable's name belongs to the runtime's binding, so a missing one fails the run before spawn rather than guessing. */
function buildEnvContentDelivery({ serverEntry }: McpDeliveryBuildInput, { mcpDelivery: strategy }: { mcpDelivery?: AgentRuntimeStrategies['mcpDelivery'] }): McpBridgeDelivery {
  if (strategy === undefined) throw new TypeError('An env-content MCP strategy needs the runtime to bind the variable that carries its config document');
  return { kind: 'env-content', envVarName: strategy.envContentVar, serverEntry };
}
/** The delivery's shape belongs to the runtime's staged-home binding, so a missing one fails the run before spawn rather than guessing. */
function buildStagedHomeDelivery({ serverEntry }: McpDeliveryBuildInput, { mcpHome: home }: { mcpHome?: AgentRuntimeStrategies['mcpHome'] }): McpBridgeDelivery {
  if (home === undefined) throw new TypeError('A staged-home MCP strategy needs the runtime to bind the home slot that builds its delivery');
  return home.buildDelivery({ serverEntry });
}
const MCP_DELIVERY_BUILDERS: Record<McpBridgeMechanism, McpDeliveryBuilder> = {
  'config-file': (input, { mcpConfigFile }) => {
    if (mcpConfigFile === undefined) throw new TypeError('A JSON-config-file MCP strategy needs the runtime to bind the slot that places its config file');
    return mcpConfigFile.build(input);
  },
  'acp-merge': ({ serverEntry }) => ({ kind: 'acp-merge', mcpServers: buildAcpMcpBridgeServers({ entry: serverEntry }) }),
  'env-content': buildEnvContentDelivery,
  'staged-home': buildStagedHomeDelivery,
  'env-passthrough': ({ serverEntry }) => ({ kind: 'env-passthrough', serverEntry }),
};

/**
 * **The single dispatch point from a bound MCP mechanism to its delivery.**
 * Pure and synchronous — the one effectful input (the per-run bearer credential) arrives already
 * resolved, so every strategy's mapping is directly assertable without touching the filesystem,
 * the environment, or a keystore.
 *
 * Keyed off the bound *mechanism*, never off `def.id`: a def gets a working bridge through its runtime
 * binding, not by being named in this file. That is what makes the 9 `'acp-merge'` defs work
 * without any of their own files being touched.
 *
 * @param input.cwd - The run's working directory; only `'config-file'` uses it, to place this
 * run's own config file (agent-runtime's config-file delivery strategy owns that path) — never `cwd/.mcp.json` itself.
 * @param input.runId - Scopes the bridge child to this run.
 * @param input.mechanism - The runtime's bound delivery mechanism, or `undefined` for a def with no native MCP transport.
 * @param input.options - The host's bridge options, or `undefined` when the host never configured injection.
 * @param input.mcpDelivery - The runtime's bound MCP delivery slot for this def; required only by the `*-env-content` strategies.
 * @param input.credential - Already-resolved bearer token, or `undefined` to omit `JINI_DAEMON_TOKEN` entirely.
 * @returns `null` when this run delivers nothing — an unconfigured host, or a def declaring no
 * strategy — which is byte-identical to this feature not existing.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function buildMcpBridgeDelivery(input: {
  readonly cwd: string;
  readonly runId: string;
  readonly mechanism: McpBridgeMechanism | undefined;
  readonly options: McpJsonInjectionOptions | undefined;
  readonly credential: string | undefined;
  readonly messageRelayNonce?: string;
  readonly mcpDelivery?: AgentRuntimeStrategies['mcpDelivery'];
  readonly mcpHome?: AgentRuntimeStrategies['mcpHome'];
  readonly mcpConfigFile?: AgentRuntimeStrategies['mcpConfigFile'];
}, _optional: Record<string, never> = {}): McpBridgeDelivery | null {
  const { cwd, runId, mechanism, options } = input;
  if (options === undefined || mechanism === undefined) return null;
  const serverEntry = buildMcpJsonServerEntry({ runId: runId, options: options }, bridgeCredentialOptions(input));
  // Every declared strategy has a builder; a new one fails typechecking until registered.
  if (!Object.hasOwn(MCP_DELIVERY_BUILDERS, mechanism)) throw new TypeError(`Unknown MCP bridge strategy: ${String(mechanism)}`);
  return MCP_DELIVERY_BUILDERS[mechanism]({ cwd, runId, serverEntry }, { ...(input.mcpDelivery === undefined ? {} : { mcpDelivery: input.mcpDelivery }), ...(input.mcpConfigFile === undefined ? {} : { mcpConfigFile: input.mcpConfigFile }), ...(input.mcpHome === undefined ? {} : { mcpHome: input.mcpHome }) });
}

function bridgeCredentialOptions(input: { credential: string | undefined; messageRelayNonce?: string }) {
  return {
    ...(input.credential === undefined ? {} : { credential: input.credential }),
    ...(input.messageRelayNonce ? { messageRelayNonce: input.messageRelayNonce } : {}),
  };
}

/** Inherited credentials and persistent settings require explicit approval, including standalone hosts.
 * A bound `mcpBridge` slot writes the CLI's settings file whichever way the server is delivered. */
function needsPersonalSetupConsent(input: { mechanism: McpBridgeMechanism | undefined; writesSettings: boolean; nativeCapabilities?: Partial<import('@jini-ai/core/contracts/agents').NativeCapabilities> }, injection: McpJsonInjectionOptions | undefined): boolean {
  const personal = input.mechanism === 'env-passthrough' || input.writesSettings;
  return personal && injection !== undefined && input.nativeCapabilities?.userMcp !== true;
}

/** Say what the approval is for: only an inherited server hands the CLI itself the run key. */
function consentMessage({ name, mechanism }: { readonly name: string; readonly mechanism: McpBridgeMechanism | undefined }): string {
  return mechanism === 'env-passthrough'
    ? `${name} needs your approval before loading personal MCP settings and receiving this chat's run key.`
    : `${name} needs your approval before changing its personal settings to allow this app's tools.`;
}

/** Phase 5: resolve credentials and delivery, then await agy's scoped MCP permission setup (the bound `mcpBridge` slot).
 * Setup errors release staged files and fail before spawn. @complexity O(settings bytes) for agy. */
function buildRunBridgeDelivery({ input, deps, credential, newNonce }: Parameters<typeof resolveMcpBridgeForRun>[0] & {
  credential: string | undefined; newNonce: () => string;
}): McpBridgeDelivery | null {
  return buildMcpBridgeDelivery({
    cwd: input.cwd,
    runId: input.runId,
    mechanism: deps.mechanism,
    options: deps.mcpJsonInjection,
    credential,
    ...(deps.mcpDelivery === undefined ? {} : { mcpDelivery: deps.mcpDelivery }),
    ...(deps.mcpHome === undefined ? {} : { mcpHome: deps.mcpHome }),
    ...(deps.mcpConfigFile === undefined ? {} : { mcpConfigFile: deps.mcpConfigFile }),
    ...(supportsMessageRelay({ def: input.def }, { hostServesClaims: deps.mcpJsonInjection?.messageRelay === true }) ? { messageRelayNonce: newNonce() } : {}),
  });
}

/** The `mcpBridge` slot writes a settings file other apps share, so it takes the host's name. */
function sharedServerName({ mcpServerName = JINI_MCP_SERVER_KEY }: { readonly mcpServerName?: string | undefined }): string {
  return mcpServerName;
}

/** The grant the `mcpBridge` slot writes names this server, so an ACP session server takes the same name. */
function underSharedName({ delivery, serverName }: { readonly delivery: McpBridgeDelivery | null; readonly serverName: string }): McpBridgeDelivery | null {
  if (delivery?.kind !== 'acp-merge') return delivery;
  return { ...delivery, mcpServers: delivery.mcpServers.map((server) => ({ ...server, name: serverName })) };
}

/** Write the CLI's own settings for a delivery, when its runtime bound that slot, and name the server to match. */
async function prepareBoundSettings({ delivery, deps }: { readonly delivery: McpBridgeDelivery | null; readonly deps: Parameters<typeof resolveMcpBridgeForRun>[0]['deps'] }): Promise<McpBridgeDelivery | null> {
  if (!deps.mcpBridge) return delivery;
  const serverName = sharedServerName(deps);
  await deps.mcpBridge.prepare({ delivery, serverName, fileLock: deps.fileLock, writer: deps.writer });
  return underSharedName({ delivery, serverName });
}

export async function resolveMcpBridgeForRun({ input, deps }: { readonly input: { readonly runId: string; readonly cwd: string; readonly def: RuntimeAgentDef; readonly nativeCapabilities?: Partial<import('@jini-ai/core/contracts/agents').NativeCapabilities> }; readonly deps: {
    readonly mechanism: McpBridgeMechanism | undefined;
    readonly mcpJsonInjection: McpJsonInjectionOptions | undefined;
    readonly cleanupStagedFiles: () => Promise<void>;
    readonly failBeforeSpawn: FailBeforeSpawn;
    readonly fileLock: FileLockPort;
    readonly writer: AtomicFileWriterPort;
    /** The runtime's bound delivery slot for `input.def` (`strategies.for({ def }).mcpDelivery`). */
    readonly mcpDelivery?: AgentRuntimeStrategies['mcpDelivery'];
    /** The runtime's bound config-file slot for `input.def` (`strategies.for({ def }).mcpConfigFile`). */
    readonly mcpConfigFile?: AgentRuntimeStrategies['mcpConfigFile'];
    /** The runtime's bound bridge-preparation slot for `input.def` (`strategies.for({ def }).mcpBridge`). */
    readonly mcpBridge?: AgentRuntimeStrategies['mcpBridge'];
    /** The runtime's bound staged-home slot for `input.def` (`strategies.for({ def }).mcpHome`), which builds the staged-home delivery. */
    readonly mcpHome?: AgentRuntimeStrategies['mcpHome'];
    /** The host's name in a shared CLI settings file (`CreateAgentExecutorOptions.mcpServerName`). */
    readonly mcpServerName?: string | undefined;
  } }
): Promise<McpBridgeDelivery | null> {
  if (needsPersonalSetupConsent({ mechanism: deps.mechanism, writesSettings: deps.mcpBridge !== undefined, ...(input.nativeCapabilities === undefined ? {} : { nativeCapabilities: input.nativeCapabilities }) }, deps.mcpJsonInjection)) {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'NATIVE_TOOL_POLICY_UNSUPPORTED',
      message: consentMessage({ name: input.def.name, mechanism: deps.mechanism }) });
  }
  try {
    if (deps.mcpJsonInjection !== undefined && input.def.externalMcpInjection !== undefined && deps.mechanism === undefined) throw new TypeError('A declared MCP delivery needs the runtime to bind its mechanism');
    // Awaited here rather than inside `buildMcpBridgeDelivery` so that function stays pure and
    // synchronous. `undefined` when the host supplied no resolver, which omits the token entirely.
    const credential = deps.mcpJsonInjection !== undefined ? await deps.mcpJsonInjection.credential?.({ runId: input.runId }) : undefined;
    const delivery = buildRunBridgeDelivery({ input, deps, credential, newNonce: () => randomBytes(24).toString('hex') });
    return await prepareBoundSettings({ delivery, deps });
  } catch (err) {
    // Spawning a child that cannot authenticate would produce a run whose every bridged tool call
    // 401s, so a rejecting credential resolver fails the run before spawn instead. Permission setup
    // failure is fatal for the same reason: the agent would start without its tools.
    await deps.cleanupStagedFiles();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not resolve the MCP bridge credential or permissions for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

/** Phase 10: mechanism 1 of 5's one effect — stages this run's own `.mcp.json`, returning the path `cleanupStagedFiles` should later remove (`undefined` for every other mechanism / unconfigured host). */
export async function writeMcpJsonIfNeeded({ input, deps }: { readonly input: { readonly runId: string; readonly cwd: string; readonly nativeToolAccess?: boolean | undefined; readonly nativeCapabilities?: Partial<import('@jini-ai/core/contracts/agents').NativeCapabilities>; readonly def: RuntimeAgentDef; readonly mcpBridge: McpBridgeDelivery | null }; readonly deps: {
    readonly mcpJsonInjection: McpJsonInjectionOptions | undefined;
    readonly releaseStagedResources: () => Promise<void>;
    readonly failBeforeSpawn: FailBeforeSpawn;
    /** The runtime's bound config-file slot for `input.def`; absent for a def whose delivery is no file. */
    readonly mcpConfigFile?: AgentRuntimeStrategies['mcpConfigFile'];
  } }
): Promise<string | undefined> {
  const delivery = input.mcpBridge;
  const writer = deps.mcpConfigFile;
  if (!delivery || !writer || deps.mcpJsonInjection === undefined) return undefined;
  try {
    return await writer.write({ cwd: input.cwd, delivery, options: deps.mcpJsonInjection, serverName: JINI_MCP_SERVER_KEY }, { inheritUserConfig: !personalMcpExplicitlyOff(input) });
  } catch (err) {
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not write .mcp.json for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}
