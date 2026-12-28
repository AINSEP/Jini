import type { PersonalCliToolsSettings } from '../core/personal-cli-tools.js';
import type { Principal, ToolRegistration, ToolRegistry } from '@jini-ai/core';
import type { ServerRoute } from '@jini-ai/core/contracts/server';
import type { ErrorReporter, ErrorReporterPorts } from '@jini-ai/core/errors/reporter';
import type { AgentExecutor, createAgentExecutor } from '../agent-executor/index.js';
import type { EventLog } from '../event-log.js';
import type { DaemonRouteHost } from '../http/route-host.js';
import type { ToolCatalogQuery } from '../http/tool-catalog.js';
import type { ComponentCatalogQuery } from '../http/component-catalog.js';
import type { RunActiveContextAnswer } from '../http/run-active-context.js';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import type { AgentExecutorRuntimePorts } from '../ports/runtime.js';
import type { BridgeAuthDecision, CredentialCryptoPort } from '../run-credentials.js';
import type { RunLifecycle, createRunLifecycle } from '../run-lifecycle.js';
import type { createToolExecutor } from '../tool-executor.js';
import type { PrepareRunTools } from './run-tools.js';
import type { RunToolCatalogFor } from './run-tool-catalog.js';
import type { ReviewFederatedToolApproval } from './run-tool-approval.js';
import type { HostToolAttemptAudit } from './tool-attempt-audit.js';
import type { ConversationStorePort } from './conversation-store.js';
import type { EngineCapabilities, EngineCapabilityToolIds } from './engine-capabilities.js';

export type Pad = Record<string, never>;
type Awaitable<T> = T | Promise<T>;
type ExecutorOptions = NonNullable<Parameters<typeof createAgentExecutor>[1]>;
export type RunOptions = NonNullable<Parameters<AgentExecutor['run']>[1]>;
type LifecycleOptions = NonNullable<Parameters<typeof createRunLifecycle>[1]>;
type ToolOptions = NonNullable<Parameters<typeof createToolExecutor>[1]>;

export type TurnInput = { prompt: string; agentId: string };
export type ApprovedAttachments = Pick<RunOptions, 'imagePaths' | 'imageContents' | 'extraAllowedDirs' | 'readOnlyExtraDirs' | 'uploadRoot'>;
export type TurnOptions<Scope> = {
  scope?: Scope | null;
  conversationId?: string;
  model?: string;
  reasoning?: string;
  attachments?: ApprovedAttachments;
};
export type ScopeLookup<Scope> = (required: { runId: string }, optional?: Pad) => Scope | null;
export type TurnPlan = {
  prompt: string;
  cwd: string;
  auditLocation: string;
  runOptions: Omit<RunOptions, keyof ApprovedAttachments | 'liveChat' | 'warmChat' | 'model' | 'reasoning'>;
  allowPersonalMcpSetup: boolean;
};

export interface AssistantBridgeAppPort {
  /** Override the bound executor's claim port, or opt out if the host cannot relay messages. */
  readonly agentExecutor?: Pick<AgentExecutor, 'claimUserMessages'> | false;
  /** Return only context for this authenticated run and conversation, never a host-wide pointer. */
  readActiveContext?(required: { runId: string; conversationId?: string }, optional?: Pad): Awaitable<RunActiveContextAnswer>;
  /** Authenticate before parsing the request body. The app owns any partial bind if listen rejects. */
  prepare(required: {
    reporter: ErrorReporter;
    authenticate: (required: { authorization: string | undefined }, optional?: Pad) => BridgeAuthDecision;
  }, optional?: Pad): Awaitable<{
    routeHost: DaemonRouteHost;
    mount(required: { routes: readonly ServerRoute[] }, optional?: Pad): void;
    listen(required: { host: '127.0.0.1'; port: 0 }, optional?: Pad): Promise<{
      url: string;
      /** Start releasing the listener even if the signal is already aborted. */
      close(required: Pad, optional?: { signal?: AbortSignal }): Promise<void>;
    }>;
  }>;
}

export interface AssistantHostRequired<Scope, Signals, Message> {
  app: AssistantBridgeAppPort;
  /** Renderer-owned wire manifests. Omission leaves component routes unmounted and disables
   * component discovery in the run's MCP launch. Schema conversion belongs to the host. */
  componentCatalog?: ComponentCatalogQuery;
  identity: { principal: Principal; contextRef: string; auditWorkspaceId: string };
  run: {
    workDir: string;
    ensureDirectory(required: { path: string }, optional?: Pad): Awaitable<void>;
    eventLog: EventLog;
    lifecycleOptions: LifecycleOptions;
    hostEnv: Readonly<Record<string, string | undefined>>;
    runtime: AgentExecutorRuntimePorts;
    agentRuntime: AgentRuntimePort;
    executorOptions: Omit<ExecutorOptions, 'mcpJsonInjection'>;
    /** App-owned persisted preference. When supplied, it also provides the launch mode. */
    personalCliTools?: PersonalCliToolsSettings;
  };
  tools: {
    /** Semantic feature ids for capability queries, intersected with each run's authoritative view. */
    capabilityToolIds?: EngineCapabilityToolIds;
    build(required: { scopeOf: ScopeLookup<Scope> }, optional?: Pad): readonly ToolRegistration[];
    catalog(required: { registry: Pick<ToolRegistry, 'list'> }, optional?: Pad): ToolCatalogQuery;
    /** Authoritative per-run visibility over local and prepared tools. Null describe hides a tool
     * from discovery and the run view; execution still requires its owning executor's policy.
     * Replaces catalog for this run. A rejection fails preparation closed, without fallback. */
    catalogFor?: RunToolCatalogFor<Scope>;
    executorOptions: ToolOptions;
    auditListDescription: string;
    /** Optional durable attempt sink for execution and run-scoped discovery. The host owns
     * storage and its lifetime; failures are reported but never change tool outcomes. */
    attemptAudit?: HostToolAttemptAudit;
    /** Capture remote descriptors/executor for this run. A rejected preparation owns its partial cleanup. */
    prepareRun?: PrepareRunTools<Scope>;
    /** Classify captured remote tools before catalogFor. When supplied, remote approval metadata
     * is replaced by this host's result and unclassified calls request a local approval before forwarding.
     * Local tools keep their own policy. Omission preserves the existing owning-executor policy. */
    reviewFederatedApproval?: ReviewFederatedToolApproval<Scope>;
  };
  conversations: ConversationStorePort<Message>;
  credentials: Pick<CredentialCryptoPort, 'mintToken' | 'digest'>;
  mcp: {
    /** Opt in to a host mount for the per-run command surface on native HTTP MCP launches. */
    mountCommandSurface?: import('./command-surface.js').MountRunCommandSurface;
    /** Run management and agent discovery default on. Disable either if the app does not serve it. */
    launch: Pick<NonNullable<ExecutorOptions['mcpJsonInjection']>,
      'command' | 'args' | 'env' | 'mcpStartupTiming' | 'startupToolIds' | 'runManagement' | 'agentList'>;
    prepare(required: { agentId: string; allowed: boolean }, optional?: Pad): Awaitable<void>;
  };
  turn: {
    snapshotScope(required: { scope: Scope | null }, optional?: Pad): Scope | null;
    readSignals(required: { agentId: string; scope: Scope | null }, optional?: Pad): Awaitable<Signals>;
    /** The reserved run id is available during planning, before the run is durably admitted. */
    plan(required: { input: TurnInput; scope: Scope | null; signals: Signals; workDir: string; runId: string }, optional?: Pad): Awaitable<TurnPlan>;
  };
  diagnostics: {
    versions: ErrorReporterPorts['versions'];
    createReporter(required: { versions: ErrorReporterPorts['versions'] }, optional?: Pad): ErrorReporter;
    redact(required: { text: string }, optional?: Pad): string;
    startFailureMessage: string;
  };
  shutdown: {
    deadline(required: Pad, optional?: Pad): { signal: AbortSignal; dispose(required: Pad, optional?: Pad): void };
  };
}

export interface AssistantHost<Scope> {
  /** Exposes the supplied app preference with live-process retirement on change. */
  readonly personalCliTools?: PersonalCliToolsSettings;
  readonly daemonUrl: string;
  readonly lifecycle: Pick<RunLifecycle, 'get' | 'stream' | 'cancel' | 'waitForTerminal'>;
  scopeOf: ScopeLookup<Scope>;
  toolIds(required: Pad, optional?: Pad): readonly string[];
  /** Without runId, host features remain unknown until scoped tools are prepared. Null for an
   * unknown engine, closed host, or a run that is missing, retired or belongs to another engine. */
  capabilities(required: { agentId: string }, optional?: { runId?: string }): EngineCapabilities | null;
  startTurn(required: TurnInput, optional?: TurnOptions<Scope>): Promise<{ runId: string }>;
  /** Delete the transcript and retire its processes, including for custom stores. */
  deleteConversation(required: { id: string }, optional?: Pad): Promise<void>;
  close(required: Pad, optional?: Pad): Promise<void>;
}

/** Host failures are plain `Error`s named `AssistantHostError`; the message is safe to show. */
export function assistantHostError({ message }: { message: string }, _optional: Pad = {}): Error {
  return Object.assign(new Error(message), { name: 'AssistantHostError' });
}
