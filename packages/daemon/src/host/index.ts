import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createPersonalCliToolsRegistrations } from '../core/personal-cli-tools.js';
import { prepareRunCommandSurface } from './command-surface.js';
import type { PeerTurnStore } from '../agent-executor/live-chat/ports.js';
import { applicationPeerTurns } from '../agent-executor/live-chat/storage.js';
import { liveChatBinding } from '../agent-executor/launch.js';
import type { AgentExecutor, createAgentExecutor } from '../agent-executor/index.js';
import { randomUUID } from 'node:crypto';
import { createRunScopedCredentials, type RunScopedCredentials } from '../run-credentials.js';
import { createRunLifecycle } from '../run-lifecycle.js';
import { createDaemonRunServices, type DaemonRunServices } from '../run-services.js';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { createRunToolViews } from './run-tools.js';
import { explainDenial, hasDenialExplanation, liveContract } from '../denial-explanations.js';
import type { ToolDescriptor } from '@jini-ai/core';
import { listenForBridge, validateBridgeUrl, type BridgeHelpers } from './bridge.js';
import type { AssistantBridgeAppPort, AssistantHost, AssistantHostRequired, Pad, ScopeLookup } from './ports.js';
import { bindHostClose, releaseHost } from './shutdown.js';
import { registerToolGapList } from './tool-gaps.js';
import { bindStartTurn, type TurnState } from './turn.js';
import { bindEngineCapabilities } from './engine-capabilities.js';

export type { MountRunCommandSurface, RunCommandSurfaceBinding } from './command-surface.js';
export type { HostToolAttemptAudit } from './tool-attempt-audit.js';
export { describeEngineCapabilities } from './engine-capabilities.js';
export type { EngineCapabilities, EngineCapabilityToolIds, EngineToolCapability } from './engine-capabilities.js';
export { createRunToolViews } from './run-tools.js';
export type { PrepareRunTools, RunToolView, RunToolViews } from './run-tools.js';
export type { RunToolCatalogFor } from './run-tool-catalog.js';
export type { ReviewFederatedToolApproval } from './run-tool-approval.js';
export type { ComponentCatalogQuery } from '../http/component-catalog.js';
export type { PreparedToolView } from '../tool-view.js';
export type { ConversationStorePort, ConversationSummary } from './conversation-store.js';
export type { ApprovedAttachments, AssistantBridgeAppPort, AssistantHost, AssistantHostRequired, ScopeLookup, TurnInput, TurnOptions, TurnPlan } from './ports.js';

type ExecutorOptions = NonNullable<Parameters<typeof createAgentExecutor>[1]>;

function bindExecutor(
  { services, run, launch, daemonUrl, credentials, componentCatalog, helpers, peerTurns, prepareHttp, reporter }: {
    reporter: ErrorReporter;
    peerTurns: PeerTurnStore;
    prepareHttp?: NonNullable<ExecutorOptions['mcpJsonInjection']>['prepareHttp'];
    services: DaemonRunServices;
    run: AssistantHostRequired<unknown, unknown, unknown>['run'];
    launch: AssistantHostRequired<unknown, unknown, unknown>['mcp']['launch'];
    daemonUrl: string;
    credentials: RunScopedCredentials;
    componentCatalog: boolean;
    helpers: BridgeHelpers;
  },
  _optional: Pad = {},
): AgentExecutor {
  const { hostEnv, runtime, agentRuntime, executorOptions, personalCliTools } = run;
  return services.bindAgentExecutor({ hostEnv, runtime, agentRuntime }, {
    reporter,
    ...executorOptions,
    ...(personalCliTools ? { cliIsolation: () => personalCliTools.get().enabled ? 'inherit-user' as const : 'app' as const } : {}),
    ...liveChatBinding(executorOptions, input => credentials.revoke(input), peerTurns),
    mcpJsonInjection: {
      ...launch,
      ...(prepareHttp ? { prepareHttp } : {}),
      daemonUrl, toolApprovalOwner: 'host', componentCatalog, batchToolDescriptors: true,
      // Existing assistant hosts offered these tools before the stdio child required explicit route flags.
      runManagement: launch.runManagement ?? true, agentList: launch.agentList ?? true,
      messageRelay: helpers.agentExecutor !== undefined, activeContext: helpers.readActiveContext !== undefined,
      credential: ({ runId }) => credentials.mint({ runId }),
    },
  });
}

function bindPersonalCliTools({ settings, services, getExecutor }: {
  settings: AssistantHostRequired<unknown, unknown, unknown>['run']['personalCliTools'];
  services: DaemonRunServices;
  getExecutor: () => AgentExecutor | undefined;
}): Pick<AssistantHost<unknown>, 'personalCliTools'> {
  // Embedded hosts own persistence and can expose the same service through their settings UI.
  if (!settings) return {};
  const personalCliTools: NonNullable<AssistantHost<unknown>['personalCliTools']> = {
    get: () => settings.get(),
    async set(input) {
      const before = settings.get().enabled;
      const saved = await settings.set(input);
      // A no-op write must not interrupt an existing chat.
      if (before !== saved.enabled) await getExecutor()?.closeLiveChats?.({ afterTurn: true });
      return saved;
    },
  };
  for (const registration of createPersonalCliToolsRegistrations(personalCliTools)) services.registry.register(registration);
  return { personalCliTools };
}

function bindBridgeHelpers<Scope>({ app, state, getExecutor }: {
  app: AssistantBridgeAppPort; state: TurnState<Scope>; getExecutor: () => AgentExecutor | undefined;
}, _optional: Pad = {}): BridgeHelpers {
  const readActiveContext = app.readActiveContext?.bind(app);
  return {
    // The listener supplies the URL for executor construction. No live credential exists until both are ready.
    agentExecutor: app.agentExecutor === false ? undefined : app.agentExecutor ?? {
      claimUserMessages: input => getExecutor()?.claimUserMessages(input) ?? [],
    },
    readActiveContext: readActiveContext === undefined ? undefined : ({ runId }) => {
      const run = state.runs.get(runId);
      if (!state.accepting || !run?.visible) return { active: false };
      const conversationId = run.conversationId;
      return readActiveContext({ runId, ...(conversationId === undefined ? {} : { conversationId }) });
    },
  };
}

function createTurnState<Scope>(
  { lifecycle, identity, crypto }: {
    lifecycle: TurnState<Scope>['lifecycle'];
    identity: AssistantHostRequired<unknown, unknown, unknown>['identity'];
    crypto: AssistantHostRequired<unknown, unknown, unknown>['credentials'];
  },
  _optional: Pad = {},
): TurnState<Scope> {
  const runs: TurnState<Scope>['runs'] = new Map();
  const credentials = createRunScopedCredentials({
    crypto,
    principalOfLiveRun: ({ runId }) => state.accepting && runs.get(runId)?.visible ? identity.principal.id : undefined,
  });
  const state: TurnState<Scope> = { accepting: true, lifecycle, credentials, runs, starting: new Set() };
  return state;
}

function prepareToolServices<Scope, Signals, Message>(
  { state, required }: { state: TurnState<Scope>; required: AssistantHostRequired<Scope, Signals, Message> },
  { makeAgentExecutor }: { makeAgentExecutor?: typeof createAgentExecutor } = {},
) {
  const { tools, identity, conversations } = required;
  const { runs, lifecycle } = state;
  const scopeOf: ScopeLookup<Scope> = ({ runId }, _optional = {}) => {
    const current = runs.get(runId);
    return state.accepting && current?.visible ? current.scope : null;
  };
  const liveFrontendTools = new Map<string, ToolDescriptor>();
  const services = createDaemonRunServices({ lifecycle }, {
    toolExecutorOptions: tools.executorOptions,
    routeToolExecutor: ({ local, registry }) => {
      state.toolViews = createRunToolViews<Scope>({ localRegistry: registry, localExecutor: local, catalog: tools.catalog,
        liveFrontend: ({ runId, toolId }) => {
          const descriptor = liveFrontendTools.get(toolId);
          return descriptor && explainDenial({ descriptor, run: { id: runId } }) === undefined;
        },
        liveContract: ({ runId, toolId }) => {
          const descriptor = liveFrontendTools.get(toolId);
          return descriptor && liveContract({ descriptor, run: { id: runId } });
        },
        ...(tools.attemptAudit ? { attemptAudit: { ...tools.attemptAudit, workspaceId: identity.auditWorkspaceId } } : {}),
        ...(tools.prepareRun ? { prepareRun: tools.prepareRun } : {}),
        ...(tools.catalogFor ? { catalogFor: tools.catalogFor } : {}),
        ...(tools.reviewFederatedApproval ? { reviewFederatedApproval: tools.reviewFederatedApproval } : {}),
      });
      return state.toolViews.executor;
    },
    ...(makeAgentExecutor === undefined ? {} : { makeAgentExecutor }),
  });
  const { registry } = services;
  for (const tool of tools.build({ scopeOf })) {
    registry.register(tool);
    if (hasDenialExplanation({ descriptor: tool.descriptor })) liveFrontendTools.set(tool.descriptor.id, tool.descriptor);
  }
  registerToolGapList({ registry, identity, conversations, description: tools.auditListDescription });
  const toolViews = state.toolViews!;
  const catalogFor = ({ runId }: { runId: string }) => {
    const view = toolViews.get({ runId });
    if (!view) throw new ClientFacingError({ apiError: { code: 'NOT_FOUND', message: 'run tool view is unavailable' } });
    return view.catalog!;
  };
  return { services, scopeOf, toolViews, catalogFor };
}

/**
 * Compose one app-wide assistant over injected runtime, persistence, and listener ports.
 * @param required - The owning app's bindings. The app retains ownership of its runtime and storage.
 * @param optional - An explicit executor construction seam for tests.
 * @returns The running host after its IPv4 loopback bridge binds.
 */
export async function createAssistantHost<Scope, Signals, Message>(
  required: AssistantHostRequired<Scope, Signals, Message>,
  { makeAgentExecutor }: { makeAgentExecutor?: typeof createAgentExecutor } = {},
): Promise<AssistantHost<Scope>> {
  const { run, identity, diagnostics, app, shutdown, mcp } = required;
  await run.ensureDirectory({ path: run.workDir });
  const reporter = diagnostics.createReporter({ versions: diagnostics.versions });
  const lifecycle = createRunLifecycle({ eventLog: run.eventLog }, {
    onInternalError: ({ error, source }) => { reporter.record({ error, step: source, operation: 'assistant-host.lifecycle' }); },
    ...run.lifecycleOptions,
  });
  await lifecycle.rehydrate({}, { reporter });
  const state = createTurnState<Scope>({ lifecycle, identity, crypto: required.credentials });
  state.reportToolReleaseError = error => { reporter.record({ error, step: 'Release assistant tools', operation: 'assistant-host.tools' }); };
  const { credentials } = state;
  const { services, scopeOf, toolViews, catalogFor } = prepareToolServices({ state, required },
    makeAgentExecutor === undefined ? {} : { makeAgentExecutor });
  let executor: AgentExecutor | undefined;
  const hostSettings = bindPersonalCliTools({ settings: run.personalCliTools, services, getExecutor: () => executor });
  const helpers = bindBridgeHelpers({ app, state, getExecutor: () => executor });
  const listener = await listenForBridge({ app, reporter, principal: identity.principal, lifecycle, services, credentials, catalogFor, toolViews,
    correlation: run.executorOptions.delegatedResultCorrelation, helpers,
    ...(required.componentCatalog === undefined ? {} : { componentCatalog: required.componentCatalog }) });
  const ownedStore = applicationPeerTurns({ workDir: run.workDir });
  const peerTurns = run.executorOptions.liveChats?.peerTurns ?? ownedStore;
  let unsubscribe: (() => void) | undefined;
  const resources = { state, listener, shutdown, reporter, closeChats: async () => {
    try {
      unsubscribe?.();
    } finally {
      // A failed stop leaves a possible writer. A late successful stop can still release the store.
      const stop = executor?.closeLiveChats ?? executor?.closeWarmSessions;
      await stop?.call(executor, { shutdown: true });
      ownedStore.close();
    }
  } };
  try {
    const daemonUrl = validateBridgeUrl(listener);
    // Install the native surface only when the host exposes a per-run HTTP mount.
    const prepareHttp = mcp.mountCommandSurface && prepareRunCommandSurface({
      mount: mcp.mountCommandSurface, credentials, lifecycle, toolViews,
      principal: identity.principal, scope: identity.auditWorkspaceId,
      reporter, correlation: run.executorOptions.delegatedResultCorrelation,
    });
    executor = bindExecutor({ services, run, peerTurns, launch: mcp.launch, daemonUrl, credentials, helpers,
      prepareHttp, reporter, componentCatalog: required.componentCatalog !== undefined });
    const closeConversation = async ({ id }: { id: string }) => {
      const chat = { chatId: id, principalId: identity.principal.id };
      try { await executor?.closeLiveChats?.(chat); }
      finally { await peerTurns.remove?.({ ...chat, workspaceId: identity.auditWorkspaceId }); }
    };
    unsubscribe = required.conversations.onRemoved?.(closeConversation);
    return {
      daemonUrl, scopeOf, ...hostSettings,
      async deleteConversation(input) {
        await required.conversations.remove(input);
        if (!unsubscribe) await closeConversation(input);
      },
      lifecycle: { get: lifecycle.get, cancel: lifecycle.cancel, stream: lifecycle.stream, waitForTerminal: lifecycle.waitForTerminal },
      toolIds: (_required, _optional = {}) => services.registry.list({}).map(({ id }) => id),
      capabilities: bindEngineCapabilities({ state, runtime: run.agentRuntime, toolViews,
        ...(required.tools.capabilityToolIds === undefined ? {} : { toolIds: required.tools.capabilityToolIds }) }),
      startTurn: bindStartTurn({ state, required, executor, reporter, newRunId: randomUUID }),
      close: bindHostClose(resources),
    };
  } catch (error) {
    state.accepting = false;
    await releaseHost({ ...resources, starting: [] });
    throw error;
  }
}
export * from './review-queue.js';
export { createComputerProviderKeyStore, type ComputerProviderKeyOptions } from './store/computer-provider-keys.js';
