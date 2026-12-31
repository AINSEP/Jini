import type { RuntimeAgentDef, RuntimeContext } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import type { Logger } from '@jini-ai/core/primitives';
import type { AgentRuntimePort, AgentRuntimeStrategies } from '../ports/agent-runtime.js';
import type { AgentExecutorRuntimePorts } from '../ports/runtime.js';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { AgentExecutorRunInput, FailBeforeSpawn, McpBridgeDelivery, McpJsonInjectionOptions } from './contracts.js';
import { prepareHttpMcpForRun, type PreparedHttpMcp } from './http-mcp.js';
import { resolveMcpBridgeForRun } from './mcp-bridge.js';
import { JINI_MCP_SERVER_KEY } from './mcp-json-file.js';

type PersonalMcpSlot = NonNullable<NonNullable<AgentRuntimeStrategies['mcpConfigFile']>['personal']>;
type PreparedPersonalMcp = Awaited<ReturnType<PersonalMcpSlot['stage']>>;

export interface LaunchMcpResources {
  preparedHttpMcp: PreparedHttpMcp | null;
  preparedPersonalMcp: PreparedPersonalMcp | null;
}

interface LaunchMcpDeps extends Pick<AgentExecutorRuntimePorts, 'fileLock' | 'writer'> {
  readonly agentRuntime: Pick<AgentRuntimePort, 'strategies'>;
  readonly lifecycle: RunLifecycle;
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly logger: Pick<Logger, 'warn'>;
  readonly observability?: Parameters<typeof prepareHttpMcpForRun>[0]['observability'];
  readonly mcpJsonInjection: McpJsonInjectionOptions | undefined;
  /** `CreateAgentExecutorOptions.mcpServerName`. */
  readonly mcpServerName?: string | undefined;
  readonly cleanupStagedFiles: () => Promise<void>;
  readonly failBeforeSpawn: FailBeforeSpawn;
}

/** The runtime's bound MCP delivery slot for `def`, as the optional dep `resolveMcpBridgeForRun` reads.
 * Also carries the bound bridge-preparation slot (`mcpBridge`) the same function reads. */
export function mcpDeliveryDep({ agentRuntime, def }: { agentRuntime: Pick<AgentRuntimePort, 'strategies'>; def: RuntimeAgentDef }): {
  mechanism?: NonNullable<AgentRuntimeStrategies['mcpBridgeMechanism']>;
  mcpDelivery?: NonNullable<AgentRuntimeStrategies['mcpDelivery']>;
  mcpBridge?: NonNullable<AgentRuntimeStrategies['mcpBridge']>;
  mcpHome?: NonNullable<AgentRuntimeStrategies['mcpHome']>;
  mcpConfigFile?: NonNullable<AgentRuntimeStrategies['mcpConfigFile']>;
} {
  const { mcpBridgeMechanism, mcpDelivery, mcpBridge, mcpHome, mcpConfigFile } = agentRuntime.strategies.for({ def });
  return {
    ...(mcpBridgeMechanism === undefined ? {} : { mechanism: mcpBridgeMechanism }),
    ...(mcpDelivery === undefined ? {} : { mcpDelivery }),
    ...(mcpBridge === undefined ? {} : { mcpBridge }),
    ...(mcpHome === undefined ? {} : { mcpHome }),
    ...(mcpConfigFile === undefined ? {} : { mcpConfigFile }),
  };
}

/** A required transport refusal is actionable without exposing listener/configuration details. */
function httpMcpPreparationMessage(injection: McpJsonInjectionOptions | undefined): string {
  return injection?.httpPolicy === 'required'
    ? 'AgentExecutor: this chat requires an HTTP tool connection, but it could not be prepared for this agent. Try again or choose an agent supporting HTTP MCP.'
    : 'AgentExecutor: could not stage private HTTP MCP configuration';
}

/** Mint this run's HTTP MCP delivery; a failure removes what was staged and fails the run before spawn. */
async function prepareRunHttpMcp({ input, def, deps }: { input: AgentExecutorRunInput; def: RuntimeAgentDef; deps: LaunchMcpDeps }, options: Parameters<typeof prepareHttpMcpForRun>[1] = {}): Promise<PreparedHttpMcp | null> {
  try {
    return await prepareHttpMcpForRun({
      runId: input.runId, cwd: input.cwd, def, lifecycle: deps.lifecycle, observability: deps.observability,
      mcpConfigFile: deps.agentRuntime.strategies.for({ def }).mcpConfigFile,
      injection: deps.mcpJsonInjection, inheritUserMcp: !personalMcpExplicitlyOff(input),
    }, options);
  } catch (cause) {
    await deps.cleanupStagedFiles();
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause, message: httpMcpPreparationMessage(deps.mcpJsonInjection) });
  }
}

/** The bridge still participates in lifecycle wiring even when its config path is replaced. */
async function stagePrivatePersonalMcp({ input, mcpBridge, personal, personalServers, deps }: {
  input: AgentExecutorRunInput; mcpBridge: McpBridgeDelivery | null; personal: PersonalMcpSlot;
  personalServers: Readonly<Record<string, unknown>>; deps: Pick<LaunchMcpDeps, 'cleanupStagedFiles' | 'failBeforeSpawn'>;
}, io: Parameters<PersonalMcpSlot['stage']>[1] = {}): Promise<PreparedPersonalMcp> {
  const bridge = mcpBridge && 'mcpJsonPath' in mcpBridge ? { serverName: JINI_MCP_SERVER_KEY, serverEntry: mcpBridge.serverEntry } : undefined;
  // Preserve the runtime slot's default for inherited config. Strict launches must positively opt out.
  const staging = personalMcpExplicitlyOff(input) ? { ...io, inheritUserMcp: false } : io;
  try {
    return await personal.stage({ cwd: input.cwd, personalServers, ...(bridge ? { bridge } : {}) }, staging);
  } catch (cause) {
    await deps.cleanupStagedFiles();
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause, message: 'AgentExecutor: could not create a private MCP file for the selected personal servers.' });
  }
}

/** Reuse the bound personal MCP slot and read override when reading and staging selected servers. */
function launchMcpDeliveryInputs({ def, deps }: {
  def: RuntimeAgentDef; deps: Pick<LaunchMcpDeps, 'agentRuntime' | 'mcpJsonInjection'>;
}, _optional = {}) {
  const bound = mcpDeliveryDep({ agentRuntime: deps.agentRuntime, def });
  const personal = bound.mcpConfigFile?.personal;
  const injection = deps.mcpJsonInjection;
  const io = injection?.readFile ? { readFile: injection.readFile } : {};
  return { bound, personal, injection, io };
}

type LaunchMcpDelivery = ReturnType<typeof launchMcpDeliveryInputs>;

function readPersonalServers({ input, personal, io, deps }: {
  input: AgentExecutorRunInput; personal: LaunchMcpDelivery['personal']; io: LaunchMcpDelivery['io']; deps: LaunchMcpDeps;
}) {
  return personalMcpExplicitlyOff(input) ? undefined
    : personal?.read({ cwd: input.cwd, hostEnv: deps.hostEnv, options: input }, { ...io, logger: deps.logger });
}

function bridgeResolutionInput({ input, def }: { input: AgentExecutorRunInput; def: RuntimeAgentDef }) {
  return { runId: input.runId, cwd: input.cwd, def, ...(input.nativeCapabilities === undefined ? {} : { nativeCapabilities: input.nativeCapabilities }) };
}

/** Route personal servers through the private MCP file regardless of which host transport wins. */
export async function prepareLaunchMcp({ input, def, resources, deps }: {
  input: AgentExecutorRunInput; def: RuntimeAgentDef; resources: LaunchMcpResources; deps: LaunchMcpDeps;
}): Promise<McpBridgeDelivery | null> {
  const { bound, personal, injection, io } = launchMcpDeliveryInputs({ def, deps });
  // Personal MCP off is enforced here too, not only inside each runtime's reader.
  const personalServers = await readPersonalServers({ input, personal, io, deps });
  resources.preparedHttpMcp = await prepareRunHttpMcp({ input, def, deps }, personalServers ? { personalServers } : {});
  if (resources.preparedHttpMcp) return null;
  const mcpBridge = await resolveMcpBridgeForRun({
    input: bridgeResolutionInput({ input, def }),
    deps: { mechanism: undefined, mcpJsonInjection: injection, cleanupStagedFiles: deps.cleanupStagedFiles,
      failBeforeSpawn: deps.failBeforeSpawn, fileLock: deps.fileLock, writer: deps.writer, mcpServerName: deps.mcpServerName, ...bound },
  });
  // Keep live stdio credentials out of the workspace even with personal servers disabled.
  const privateBridge = input.liveChat && mcpBridge && 'mcpJsonPath' in mcpBridge;
  if (personal && (personalServers || privateBridge)) {
    resources.preparedPersonalMcp = await stagePrivatePersonalMcp({ input, mcpBridge, personal, personalServers: personalServers ?? {}, deps }, io);
  }
  return mcpBridge;
}

/** A staged `.mcp.json` from the HTTP MCP delivery joins the runtime context the def's argv reads. */
export function withPrivateMcpJsonPath({ runtimeContext, resources }: {
  runtimeContext: RuntimeContext | undefined; resources: LaunchMcpResources;
}): RuntimeContext | undefined {
  // A private file can also replace the project-local stdio config or carry personal MCP alone.
  const mcpJsonPath = resources.preparedHttpMcp?.mcpJsonPath ?? resources.preparedPersonalMcp?.path;
  return mcpJsonPath ? { ...runtimeContext, mcpJsonPath } : runtimeContext;
}

/** A personal-only config must not make lifecycle handling expect a host bridge. */
export function privateBridgeConfigPath({ resources, mcpBridge }: {
  resources: LaunchMcpResources; mcpBridge: McpBridgeDelivery | null;
}): string | undefined {
  return mcpBridge && 'mcpJsonPath' in mcpBridge ? resources.preparedPersonalMcp?.path : undefined;
}
