import type { AgentExecutor, createAgentExecutor } from '../agent-executor/index.js';
import { randomUUID } from 'node:crypto';
import { createRunScopedCredentials, type RunScopedCredentials } from '../run-credentials.js';
import { createRunLifecycle } from '../run-lifecycle.js';
import { withAiTracing } from '../ai-trace-lifecycle.js';
import { createDaemonRunServices, type DaemonRunServices } from '../run-services.js';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { createRunToolViews } from './run-tools.js';
import { listenForBridge, validateBridgeUrl, type BridgeHelpers } from './bridge.js';
import type { AssistantBridgeAppPort, AssistantHost, AssistantHostRequired, Pad, ScopeLookup } from './ports.js';
import { bindHostClose, releaseHost } from './shutdown.js';
import { registerToolGapList } from './tool-gaps.js';
import { bindStartTurn, type TurnState } from './turn.js';
import { bindEngineCapabilities } from './engine-capabilities.js';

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

function bindExecutor(
  { services, run, launch, daemonUrl, credentials, componentCatalog, helpers }: {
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
  const { hostEnv, runtime, agentRuntime, executorOptions } = run;
  return services.bindAgentExecutor({ hostEnv, runtime, agentRuntime }, {
    ...executorOptions,
    mcpJsonInjection: {
      ...launch,
      daemonUrl, toolApprovalOwner: 'host', componentCatalog, batchToolDescriptors: true,
      // Existing assistant hosts offered these tools before the stdio child required explicit route flags.
      runManagement: launch.runManagement ?? true, agentList: launch.agentList ?? true,
      messageRelay: helpers.agentExecutor !== undefined, activeContext: helpers.readActiveContext !== undefined,
      credential: ({ runId }) => credentials.mint({ runId }),
    },
  });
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
  { state, required, reporter }: { state: TurnState<Scope>; required: AssistantHostRequired<Scope, Signals, Message>; reporter: Parameters<typeof listenForBridge>[0]['reporter'] },
  { makeAgentExecutor }: { makeAgentExecutor?: typeof createAgentExecutor } = {},
) {
  const { tools, identity, conversations } = required;
  const { runs, lifecycle } = state;
  const scopeOf: ScopeLookup<Scope> = ({ runId }, _optional = {}) => {
    const current = runs.get(runId);
    return state.accepting && current?.visible ? current.scope : null;
  };
  const services = createDaemonRunServices({ lifecycle }, {
    toolExecutorOptions: tools.executorOptions,
    ...(required.diagnostics.toolCallObservability === undefined ? {} : {
      toolFailureReporter: reporter, toolCallObservability: required.diagnostics.toolCallObservability,
    }),
    routeToolExecutor: ({ local, registry }) => {
      state.toolViews = createRunToolViews<Scope>({ localRegistry: registry, localExecutor: local, catalog: tools.catalog,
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
  for (const tool of tools.build({ scopeOf })) registry.register(tool);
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
  const base = createRunLifecycle({ eventLog: run.eventLog }, {
    onInternalError: ({ error, source }) => { reporter.record({ error, step: source, operation: 'assistant-host.lifecycle' }); },
    ...run.lifecycleOptions,
  });
  const traced = run.aiTrace && withAiTracing({ lifecycle: base, sink: run.aiTrace.sink }, run.aiTrace);
  const lifecycle = traced ?? base;
  await lifecycle.rehydrate({});
  const state = createTurnState<Scope>({ lifecycle, identity, crypto: required.credentials });
  state.reportToolReleaseError = error => { reporter.record({ error, step: 'Release assistant tools', operation: 'assistant-host.tools' }); };
  const { credentials } = state;
  const { services, scopeOf, toolViews, catalogFor } = prepareToolServices({ state, required, reporter },
    makeAgentExecutor === undefined ? {} : { makeAgentExecutor });
  let executor: AgentExecutor | undefined;
  const helpers = bindBridgeHelpers({ app, state, getExecutor: () => executor });
  const listener = await listenForBridge({ app, reporter, principal: identity.principal, lifecycle, services, credentials, catalogFor, toolViews,
    correlation: run.executorOptions.delegatedResultCorrelation, helpers,
    ...(required.componentCatalog === undefined ? {} : { componentCatalog: required.componentCatalog }) });
  const resources = { state, listener, shutdown, reporter, disposeTracing: traced?.dispose };
  try {
    const daemonUrl = validateBridgeUrl(listener);
    executor = bindExecutor({ services, run, launch: mcp.launch, daemonUrl, credentials, helpers, componentCatalog: required.componentCatalog !== undefined });
    return {
      daemonUrl, scopeOf,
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
