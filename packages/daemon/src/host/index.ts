import type { AgentExecutor, createAgentExecutor } from '../agent-executor.js';
import { createRunScopedCredentials, type RunScopedCredentials } from '../run-credentials.js';
import { createRunLifecycle } from '../run-lifecycle.js';
import { createDaemonRunServices, type DaemonRunServices } from '../run-services.js';
import { listenForBridge, validateBridgeUrl } from './bridge.js';
import type { AssistantHost, AssistantHostRequired, Pad, ScopeLookup } from './ports.js';
import { bindHostClose, releaseHost } from './shutdown.js';
import { registerToolGapList } from './tool-gaps.js';
import { bindStartTurn, type TurnState } from './turn.js';

export type { ConversationStorePort, ConversationSummary } from './conversation-store.js';
export { AssistantHostError } from './ports.js';
export type { ApprovedAttachments, AssistantBridgeAppPort, AssistantHost, AssistantHostRequired, ScopeLookup, TurnInput, TurnOptions, TurnPlan } from './ports.js';

function bindExecutor(
  { services, run, launch, daemonUrl, credentials }: {
    services: DaemonRunServices;
    run: AssistantHostRequired<unknown, unknown, unknown>['run'];
    launch: AssistantHostRequired<unknown, unknown, unknown>['mcp']['launch'];
    daemonUrl: string;
    credentials: RunScopedCredentials;
  },
  _optional: Pad = {},
): AgentExecutor {
  const { hostEnv, runtime, agentRuntime, executorOptions } = run;
  return services.bindAgentExecutor({ hostEnv, runtime, agentRuntime }, {
    ...executorOptions,
    mcpJsonInjection: {
      command: launch.command,
      ...(launch.args === undefined ? {} : { args: launch.args }),
      ...(launch.env === undefined ? {} : { env: launch.env }),
      daemonUrl, toolApprovalOwner: 'host',
      credential: ({ runId }) => credentials.mint({ runId }),
    },
  });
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
  const { run, identity, tools, diagnostics, app, shutdown, mcp, conversations } = required;
  await run.ensureDirectory({ path: run.workDir });
  const reporter = diagnostics.createReporter({ versions: diagnostics.versions });
  const lifecycle = createRunLifecycle({ eventLog: run.eventLog }, {
    onInternalError: ({ error, source }) => { reporter.record({ error, step: source, operation: 'assistant-host.lifecycle' }); },
    ...run.lifecycleOptions,
  });
  await lifecycle.rehydrate({});
  const state = createTurnState<Scope>({ lifecycle, identity, crypto: required.credentials });
  const { credentials, runs } = state;
  const scopeOf: ScopeLookup<Scope> = ({ runId }, _optional = {}) => {
    const current = runs.get(runId);
    return state.accepting && current?.visible ? current.scope : null;
  };
  const services = createDaemonRunServices({ lifecycle }, {
    toolExecutorOptions: tools.executorOptions,
    ...(makeAgentExecutor === undefined ? {} : { makeAgentExecutor }),
  });
  const { registry } = services;
  for (const tool of tools.build({ scopeOf })) registry.register(tool);
  registerToolGapList({ registry, identity, conversations, description: tools.auditListDescription });
  const catalog = tools.catalog({ registry });
  const listener = await listenForBridge({ app, reporter, principal: identity.principal, lifecycle, services, credentials, catalog,
    correlation: run.executorOptions.delegatedResultCorrelation });
  const resources = { state, listener, shutdown, reporter };
  try {
    const daemonUrl = validateBridgeUrl(listener);
    const executor = bindExecutor({ services, run, launch: mcp.launch, daemonUrl, credentials });
    return {
      daemonUrl, scopeOf,
      lifecycle: { get: lifecycle.get, cancel: lifecycle.cancel, stream: lifecycle.stream, waitForTerminal: lifecycle.waitForTerminal },
      toolIds: (_required, _optional = {}) => registry.list({}).map(({ id }) => id),
      startTurn: bindStartTurn({ state, required, executor, reporter }),
      close: bindHostClose(resources),
    };
  } catch (error) {
    state.accepting = false;
    await releaseHost({ ...resources, starting: [] });
    throw error;
  }
}
