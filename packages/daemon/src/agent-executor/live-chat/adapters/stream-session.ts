import { randomUUID } from 'node:crypto';
import { legacyWarmLaunchSlot } from '@jini-ai/core/contracts/agents/live-chat-session';
import { createControlScanner } from '../../child-input.js';
import { bindChildIoReporter, observeChildIo, terminateChildTreeBestEffort } from '../../event-cleanup.js';
import type { ExecutorScope, StagedLaunch } from '../../launch.js';
import { defaultReadMcpJsonFile, JINI_MCP_SERVER_KEY } from '../../mcp-json-file.js';
import { LiveChatLaunchError } from '../errors.js';
import { chatPeerIdentity } from '../identity.js';
import { policyDigest } from '../policy-digest.js';
import type { Frame, LiveChatAdapter as Adapter, LiveChatWire, LiveLaunch, LiveSessionPorts as SessionPorts, LiveWirePorts } from '../session-contracts.js';

type LiveChatAdapter = Adapter<ExecutorScope, StagedLaunch>;
type LiveSessionPorts = SessionPorts<ExecutorScope>;

type StreamLaunchInput = Parameters<LiveChatAdapter['launch']>[0] & { refuse: (cause: string) => void };

const ONE_SHOT_ONLY = 'this launch needs its own one-time process (a run lock, continuation driver, private configuration folder or command wrapper is in use)';
const FORMAT_UNSUPPORTED = 'this agent has no live session for this output format';

/** Whether the host's tools reach a kept process: through a config file, or through its environment. */
function deliversToLiveProcess(mcpBridge: StagedLaunch['prepared']['mcpBridge'], wire: LiveChatWire) {
  if (!mcpBridge || 'mcpJsonPath' in mcpBridge) return true;
  return wire.hostToolsInEnvironment === true && mcpBridge.kind === 'env-content';
}

function canReuseProcess({ scope, staged, needsToolGate, wire }: { scope: ExecutorScope; staged: StagedLaunch; needsToolGate: boolean; wire: LiveChatWire }) {
  const { prepared: { resources, admitted: { input }, lock, mcpBridge }, invocation } = staged;
  // A Windows `.cmd` shim takes a live process only where the delete approval card depends on one.
  return (!invocation.windowsVerbatimArguments || wire.nativeDeleteApproval === 'supported') && !resources.preparedConfigDir && !resources.preparedRunHome
    && !lock.hold && deliversToLiveProcess(mcpBridge, wire) && !scope.options.continuation
    && (!needsToolGate || !!input.filesystemRuntimeTempBase);
}

function liveMcpPath(staged: StagedLaunch, wire: LiveChatWire): { bridgeRequired: boolean; path: string | undefined } {
  const { resources } = staged.prepared;
  const http = resources.preparedHttpMcp;
  return {
    // Tools carried in the environment are part of `childEnv`, so there is no file to require.
    bridgeRequired: !wire.hostToolsInEnvironment && Boolean(http || staged.prepared.mcpBridge),
    path: http?.mcpJsonPath ?? resources.preparedPersonalMcp?.path ?? resources.writtenMcpJsonPath,
  };
}

/** Run-home sessions rotate staged configuration without the owner-marker directory. */
function runHomeLiveLaunch({ scope, staged, chat, refuse }: StreamLaunchInput): LiveLaunch | undefined {
  const { prepared: { admitted: { input, def, overlay, streamFormat, imageDelivery }, resources, lock }, invocation, childEnv } = staged;
  const { liveChatLaunch, liveChatWire } = scope.agentRuntime.strategies.for({ def });
  // Keep launches with a separate lock or continuation driver on their established path.
  if (lock.hold || scope.options.continuation || invocation.windowsVerbatimArguments) return void refuse(ONE_SHOT_ONLY);
  if (!liveChatWire?.accepts({ format: streamFormat, prompt: def.promptInputFormat })) return void refuse(FORMAT_UNSUPPORTED);
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  const warm = liveChatLaunch?.({ command: invocation.command, argv: invocation.args, name,
    runtimeTemp: undefined, capabilities: undefined, mcpPath: undefined, refuse });
  if (!warm) {
    scope.logger.warn({ message: 'The runtime could not translate the launch arguments for a live session. Using its per-turn command (LIVE_CHAT_ARGUMENTS_UNSUPPORTED).' });
    return;
  }
  const home = resources.preparedRunHome?.path;
  const config = JSON.stringify([invocation.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, imageDelivery.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, overlay.systemPromptOverlay, Boolean(home)]);
  return { key, name, config: policyDigest({ config, paths: [home, input.filesystemRuntimeTempBase, input.filesystemTempDir] }),
    invocation: { ...invocation, args: warm.args }, servers: {}, createSession: liveChatWire.createSession, setOwner: warm.setOwner };
}

function liveDeletePolicy(scope: ExecutorScope, wire: LiveChatWire) {
  return Boolean(wire.nativeDeleteApproval && scope.options.nativeDeleteApproval);
}

/** Compare the actual command and policy, replacing only daemon-owned ephemeral paths.
 * Credentials stay out of both the registry and argv. */
async function streamLiveLaunch({ scope, staged, chat, refuse }: StreamLaunchInput): Promise<LiveLaunch | undefined> {
  const { prepared: { admitted: { input, def, overlay, streamFormat } }, cli, childEnv } = staged;
  const strategies = scope.agentRuntime.strategies.for({ def });
  const prepare = strategies.liveChatLaunch ?? strategies[legacyWarmLaunchSlot];
  const wire = strategies.liveChatWire;
  // A definition can use a different resolved format for a particular run; the adapter must accept it.
  if (!prepare || !wire?.accepts({ format: streamFormat, prompt: def.promptInputFormat })) return void refuse(FORMAT_UNSUPPORTED);
  if (!canReuseProcess({ scope, staged, needsToolGate: def.liveChat?.peerTurns !== 'record-only', wire })) return void refuse(ONE_SHOT_ONLY);
  const { bridgeRequired, path } = liveMcpPath(staged, wire);
  if (bridgeRequired && !path) return void refuse('the private tool configuration for this answer is missing');
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  // The unwrapped CLI: behind a `.cmd` shim the flags to rewrite sit inside one `cmd.exe` string.
  const warm = prepare({ command: cli.command, argv: [...cli.args], name,
    runtimeTemp: input.filesystemRuntimeTempBase, capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }), mcpPath: path, refuse });
  if (!warm) return;
  const { servers, bridge, personal } = await readLiveServers({ path, required: bridgeRequired });
  // Bind the isolation mode even when a partial adapter has identical argv in both modes.
  const config = JSON.stringify([input.cliIsolation, cli.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, input.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, input.subagentStartContext, overlay.systemPromptOverlay, Boolean(bridge), personal,
    liveDeletePolicy(scope, wire)]);
  const paths = [input.filesystemTempDir, input.filesystemRuntimeTempBase, path];
  return { key, name, config: policyDigest({ config, paths }), invocation: { command: cli.command, args: warm.args }, servers, setOwner: warm.setOwner, createSession: wire.createSession };
}

/** The run's MCP servers, split into the jini bridge and the owner's own. `required`: the bridge must be there. */
async function readLiveServers({ path, required }: { path: string | undefined; required: boolean }) {
  const servers: Frame = path ? JSON.parse(await defaultReadMcpJsonFile({ path })).mcpServers : {};
  const { [JINI_MCP_SERVER_KEY]: bridge, ...personal } = servers;
  if (required && !bridge) throw new LiveChatLaunchError('The private tool configuration is missing. Reopen the chat and try again.', 'LIVE_CHAT_CONFIG_MISSING');
  return { servers, bridge, personal };
}

function adoptScratch({ scope, runId }: { scope: LiveSessionPorts['scope']; runId: string }): string | undefined {
  const temps = scope.filesystemTemps.get(runId);
  // A live process can outlast the run that created its scratch directory.
  if (!temps) return undefined;
  const scratchKey = randomUUID();
  scope.filesystemTemps.set(scratchKey, temps);
  scope.filesystemTemps.delete(runId);
  return scratchKey;
}

function sessionPorts({ scope, ...ports }: LiveSessionPorts): LiveWirePorts {
  return {
    ...ports,
    requiredServerName: JINI_MCP_SERVER_KEY,
    streams: scope.agentRuntime.streams,
    launchError: (message, code) => new LiveChatLaunchError(message, code),
    warn: input => scope.logger.warn(input),
    observeChild: input => observeChildIo({ ...input, reportIo: bindChildIoReporter({ logger: scope.logger, reporter: scope.options.reporter }) }),
    terminateChild: input => terminateChildTreeBestEffort({ ...input, deps: scope.processTree, phase: 'cancel', onCleanupFailure: scope.onCleanupFailure }),
    adoptScratch: ({ runId }) => adoptScratch({ scope, runId }),
    cleanupScratch: input => scope.cleanupFilesystemTemp(input),
    clearRun: ({ runId }) => {
      scope.liveRunInputs.delete(runId);
      scope.liveRunRelays.delete(runId);
    },
    onCancelRequested: input => scope.lifecycle.onCancelRequested(input),
    reportUnavailableServer: async ({ runId, detail }) => {
      await scope.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'status', label: 'mcp_server_unavailable', detail } } });
    },
    scanControl: createControlScanner,
  };
}

export const streamSessionAdapter: LiveChatAdapter = {
  launch(input) {
    const { def } = input.staged.prepared.admitted;
    const wire = input.scope.agentRuntime.strategies.for({ def }).liveChatWire;
    const launch = { ...input, refuse: input.refuse ?? (() => {}) };
    return wire?.launchStaging === 'run-home'
      ? Promise.resolve(runHomeLiveLaunch(launch)) : streamLiveLaunch(launch);
  },
  createSession(ports) {
    // Registry callers may supply a different adapter, but this adapter only admits launches with a factory.
    if (!ports.createSession) throw new Error('Live stream launch is missing a session factory.');
    return ports.createSession(sessionPorts(ports));
  },
};
