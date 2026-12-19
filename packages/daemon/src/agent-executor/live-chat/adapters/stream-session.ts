import { randomUUID } from 'node:crypto';
import { legacyWarmLaunchSlot, runtimeLiveSessionFor, runtimeLiveStreamMatches, type RuntimeLiveSessionPorts } from '@jini-ai/agent-runtime/live-chat';
import { resolveLiveChatCapability } from '@jini-ai/core/contracts/agents';
import { createControlScanner } from '../../child-input.js';
import { bindChildIoReporter, observeChildIo, terminateChildTreeBestEffort } from '../../event-cleanup.js';
import type { ExecutorScope, StagedLaunch } from '../../launch.js';
import { defaultReadMcpJsonFile, JINI_MCP_SERVER_KEY } from '../../mcp-json-file.js';
import { LiveChatLaunchError } from '../errors.js';
import { chatPeerIdentity, type LiveChatIdentity } from '../identity.js';
import { policyDigest } from '../policy-digest.js';
import type { Frame, LiveChatAdapter, LiveLaunch, LiveSessionPorts } from '../session.js';

function canReuseProcess({ scope, staged }: { scope: ExecutorScope; staged: StagedLaunch }) {
  const { prepared: { resources, admitted: { input, def, streamFormat }, lock, mcpBridge }, invocation } = staged;
  return runtimeLiveStreamMatches({ transport: resolveLiveChatCapability({ def }).transport, format: streamFormat, prompt: def.promptInputFormat })
    && !invocation.windowsVerbatimArguments && !resources.preparedConfigDir && !resources.preparedRunHome
    && !lock.hold && (!mcpBridge || 'mcpJsonPath' in mcpBridge) && !scope.options.continuation
    && !!input.filesystemRuntimeTempBase;
}

function liveMcpPath(staged: StagedLaunch): { bridgeRequired: boolean; path: string | undefined } {
  const { resources } = staged.prepared;
  const http = resources.preparedHttpMcp;
  return {
    bridgeRequired: Boolean(http || staged.prepared.mcpBridge),
    path: http?.mcpJsonPath ?? resources.preparedPersonalMcp?.path ?? resources.writtenMcpJsonPath,
  };
}

/** Compare the actual command and policy, replacing only daemon-owned ephemeral paths.
 * Credentials stay out of both the registry and argv. */
async function streamLiveLaunch({ scope, staged, chat }: { scope: ExecutorScope; staged: StagedLaunch; chat: LiveChatIdentity }): Promise<LiveLaunch | undefined> {
  const { prepared: { admitted: { input, def, overlay } }, invocation, childEnv } = staged;
  const strategies = scope.agentRuntime.strategies.for({ def });
  const prepare = strategies.liveChatLaunch ?? strategies[legacyWarmLaunchSlot];
  const createSession = strategies.createLiveSession ?? runtimeLiveSessionFor(resolveLiveChatCapability({ def }).transport);
  // Older runtime bindings provide a launch strategy but leave session construction to the adapter.
  if (!prepare || !createSession || !canReuseProcess({ scope, staged })) return;
  const { bridgeRequired, path } = liveMcpPath(staged);
  if (bridgeRequired && !path) return;
  const { key, name } = chatPeerIdentity({ cwd: input.cwd, chat, agentId: def.id });
  const warm = prepare({ command: invocation.command, argv: invocation.args, name,
    runtimeTemp: input.filesystemRuntimeTempBase, capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }), mcpPath: path });
  if (!warm) return;
  const { servers, bridge, personal } = await readLiveServers({ path, required: bridgeRequired });
  const config = JSON.stringify([invocation.command, warm.comparable, childEnv, input.cwd, input.nativeCapabilities,
    input.model, input.reasoning, input.extraAllowedDirs, input.readOnlyExtraDirs, input.permissionMode,
    input.filesystemAccess, input.subagentStartContext, overlay.systemPromptOverlay, Boolean(bridge), personal]);
  const paths = [input.filesystemTempDir, input.filesystemRuntimeTempBase, path];
  return { key, name, config: policyDigest({ config, paths }), invocation: { ...invocation, args: warm.args }, servers, setOwner: warm.setOwner, createSession };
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

function sessionPorts({ scope, ...ports }: LiveSessionPorts): RuntimeLiveSessionPorts {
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
  launch: streamLiveLaunch,
  createSession(ports) {
    // Registry callers may supply a different adapter, but this adapter only admits launches with a factory.
    if (!ports.createSession) throw new Error('Live stream launch is missing a session factory.');
    return ports.createSession(sessionPorts(ports));
  },
};
