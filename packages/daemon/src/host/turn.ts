import { fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
import { resolveAlwaysOn } from '../agent-executor/live-chat/setting.js';
import { observed, orFallback } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { pickDefined } from '@jini-ai/core/contracts/agents/proxy-provider-kit';
import { isTerminalRunState } from '@jini-ai/protocol';
import { AgentExecutorError, type AgentExecutor } from '../agent-executor/index.js';
import type { RunScopedCredentials } from '../run-credentials.js';
import type { RunLifecycle } from '../run-lifecycle.js';
import { assistantHostError, type AssistantHostRequired, type Pad, type RunOptions, type TurnInput, type TurnOptions, type TurnPlan } from './ports.js';
import type { RunToolViews } from './run-tools.js';
import { createRunAudit, type RunAudit } from './tool-gaps.js';

export interface HostRun<Scope> {
  id: string;
  agentId: string;
  conversationId?: string;
  scope: Scope | null;
  visible: boolean;
  dispatched: boolean;
  retired: boolean;
  audit?: RunAudit;
  retirement?: Promise<void>;
}

export interface TurnState<Scope> {
  accepting: boolean;
  toolViews?: RunToolViews<Scope>;
  reportToolReleaseError?: (error: unknown) => void;
  lifecycle: RunLifecycle;
  credentials: RunScopedCredentials;
  runs: Map<string, HostRun<Scope>>;
  starting: Set<Promise<HostRun<Scope>>>;
}

type TurnDependencies<Scope, Signals, Message> = {
  state: TurnState<Scope>;
  required: AssistantHostRequired<Scope, Signals, Message>;
  executor: Pick<AgentExecutor, 'run'>;
  reporter: ErrorReporter;
  newRunId: () => string;
};

function assertOpen({ accepting }: { accepting: boolean }, _optional: Pad = {}): void {
  if (!accepting) throw assistantHostError({ message: 'The assistant host is closed.' });
}

function assertRunOpen<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): void {
  assertOpen(state);
  if (run.retired || state.runs.get(run.id) !== run) throw assistantHostError({ message: 'The assistant run ended before tools were ready.' });
}

async function preflight<Scope, Signals, Message>(
  { state, required, input, scope, runId }: {
    state: TurnState<Scope>; required: AssistantHostRequired<Scope, Signals, Message>; input: TurnInput; scope: Scope | null; runId: string;
  },
  _optional: Pad = {},
): Promise<TurnPlan> {
  const { turn, mcp, run } = required;
  const signals = await turn.readSignals({ agentId: input.agentId, scope });
  assertOpen(state);
  const plan = await turn.plan({ input, scope, signals, workDir: run.workDir, runId });
  assertOpen(state);
  // An app preference can disable personal MCP preparation while preserving the host's plan.
  const allowed = plan.allowPersonalMcpSetup && run.personalCliTools?.get().enabled !== false;
  await mcp.prepare({ agentId: input.agentId, allowed });
  assertOpen(state);
  return plan;
}

function beginRun<Scope>(
  { state, contextRef, agentId, scope, runId }: { state: TurnState<Scope>; contextRef: string; agentId: string; scope: Scope | null; runId: string },
  { conversationId }: { conversationId?: string } = {},
): Promise<HostRun<Scope>> {
  // Both sides of the durable start are discoverable by close: either the pending append or
  // the registered run. If close already sealed admission, only its pending drain owns the run.
  const start = () => state.lifecycle.start({ contextRef }, { agentId, runId });
  const pending: Promise<HostRun<Scope>> = Promise.resolve().then(start).then(({ run: { id } }) => {
    state.starting.delete(pending);
    const run = { id, agentId, scope, visible: false, dispatched: false, retired: false,
      ...(conversationId === undefined ? {} : { conversationId }) };
    if (state.accepting) state.runs.set(id, run);
    return run;
  }, (error: unknown) => {
    state.starting.delete(pending);
    throw error;
  });
  state.starting.add(pending);
  return pending;
}

function revokeRun<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): void {
  if (run.retired) return;
  run.visible = false;
  run.retired = true;
  run.scope = null;
  state.credentials.revoke({ runId: run.id });
  void orFallback({ work: () => state.toolViews?.release({ runId: run.id }), step: 'Release assistant tools', fallback: undefined },
    { observe: ({ error }) => state.reportToolReleaseError?.(error) });
}

export function forgetRun<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): void {
  revokeRun({ state, run });
  run.audit?.stop({});
  state.runs.delete(run.id);
}

function retireRun<Scope>(
  { state, run, reporter }: { state: TurnState<Scope>; run: HostRun<Scope>; reporter: ErrorReporter },
  _optional: Pad = {},
): void {
  revokeRun({ state, run });
  // The terminal event and failed-start recovery can both request retirement.
  run.retirement ??= flushRetiredRun({ state, run, reporter });
  observed({ promise: run.retirement });
}

async function flushRetiredRun<Scope>(
  { state, run, reporter }: { state: TurnState<Scope>; run: HostRun<Scope>; reporter: ErrorReporter },
  _optional: Pad = {},
): Promise<void> {
  run.audit?.stop({});
  try {
    await orFallback({ work: () => run.audit?.flush({}), step: 'Flush tool-gap audit', fallback: undefined },
      { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.audit' }, { reporter }); } });
  } finally {
    state.runs.delete(run.id);
  }
}

async function finishFailedStart(
  { lifecycle, runId, reporter, message, requestId, failure }: {
    failure: FailureRecord;
    lifecycle: RunLifecycle; runId: string; reporter: ErrorReporter; message: string; requestId: string;
  },
  _optional: Pad = {},
): Promise<boolean> {
  return orFallback({ step: 'Finish failed assistant turn', fallback: false, work: async () => {
    await orFallback({ step: 'Publish assistant start failure', fallback: undefined, work: () => lifecycle.emit({
      runId, input: { event: 'error', data: { message, failure, error: { code: failure.code, message, requestId } } },
    }) }, { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.start' }, { reporter }); } });
    await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false });
    return true;
  } }, { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.start' }, { reporter }); } });
}

async function recoverStart<Scope>(
  { state, run, reporter, message, error }: { state: TurnState<Scope>; run: HostRun<Scope>; reporter: ErrorReporter; message: string; error: unknown },
  _optional: Pad = {},
): Promise<string> {
  revokeRun({ state, run });
  // A pre-spawn rejection can already carry the incident published on the run stream.
  const recorded = error instanceof AgentExecutorError ? error.requestId : undefined;
  const requestId = recorded ?? recordFailureReference({ error, step: 'Start assistant turn', operation: 'assistant-host.start' }, { reporter });
  const { lifecycle } = state;
  const runId = run.id;
  const settled = await orFallback({ step: 'Read failed assistant turn status', fallback: false, work: async () => {
    const status = await lifecycle.get({ runId });
    if (!status || isTerminalRunState({ state: status.state })) return true;
    const diagnostic = fromThrown({ error }, { runId });
    // A bare internal exception has no public contract. Keep the incident reference for that case.
    const failure = diagnostic.code === 'UNKNOWN_ERROR'
      ? fromThrown({ error: message }, { runId, code: 'INTERNAL_ERROR' }) : diagnostic;
    return finishFailedStart({ lifecycle, runId, reporter, message, requestId, failure });
  } }, { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.start' }, { reporter }); } });
  // If durable settlement could not be confirmed, leave the run discoverable by shutdown,
  // but never leave a callback credential live.
  if (settled) retireRun({ state, run, reporter });
  else run.audit?.stop({});
  return requestId;
}

/**
 * Bind the conversation or host-planned native session to the host principal.
 * Original reason for binding here, before the executor stopped synthesizing identities:
 * The turn's live chat, always under the host's own principal. Left unsaid for a turn without a
 * conversation, the executor would derive `local-owner` from its session id: a second principal.
 */
function liveChatFor(
  { principalId, auditWorkspaceId, conversationId, plan, hostAllow }: {
    principalId: string; auditWorkspaceId: string; conversationId: string | undefined; plan: TurnPlan; hostAllow: boolean;
  },
  _optional: Pad = {},
): Pick<RunOptions, 'liveChat'> {
  if (conversationId) {
    return { liveChat: { workspaceId: auditWorkspaceId, principalId, chatId: conversationId, alwaysOn: resolveAlwaysOn({ hostAllow }).value } };
  }
  // Same workspace and chat ids the executor would derive, and only where it would derive them.
  // The host supplies the same id as newSessionId on creation and resumeSessionId on continuation.
  const chatId = plan.runOptions.resumeSessionId || plan.runOptions.newSessionId;
  return hostAllow && chatId ? { liveChat: { workspaceId: plan.cwd, principalId, chatId } } : {};
}

async function dispatchTurn<Scope, Signals, Message>(
  { deps, run, input, plan }: { deps: TurnDependencies<Scope, Signals, Message>; run: HostRun<Scope>; input: TurnInput; plan: TurnPlan },
  { model, reasoning, attachments = {} }: TurnOptions<Scope> = {},
): Promise<void> {
  const { identity, run: { executorOptions: { liveChats } } } = deps.required;
  const hostAllow = liveChats?.allow !== false && !liveChats?.multiPrincipal;
  const options: RunOptions = {
    ...plan.runOptions,
    ...liveChatFor({ principalId: identity.principal.id, auditWorkspaceId: identity.auditWorkspaceId, conversationId: run.conversationId, plan, hostAllow }),
    ...(model === undefined ? {} : { model }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...pickDefined({ source: attachments, keys: ['imagePaths', 'imageContents', 'extraAllowedDirs', 'readOnlyExtraDirs', 'uploadRoot'] }),
  };
  try {
    await deps.executor.run({ runId: run.id, agentId: input.agentId, prompt: plan.prompt, cwd: plan.cwd }, options);
  } catch (error) {
    await recoverStart({ state: deps.state, run, reporter: deps.reporter, message: deps.required.diagnostics.startFailureMessage, error });
  }
}

export function bindStartTurn<Scope, Signals, Message>(
  deps: TurnDependencies<Scope, Signals, Message>,
  _optional: Pad = {},
): (input: TurnInput, options?: TurnOptions<Scope>) => Promise<{ runId: string }> {
  const { state, required, reporter } = deps;
  return async (input, options = {}) => {
    assertOpen(state);
    const scope = required.turn.snapshotScope({ scope: options.scope ?? null });
    const conversation = options.conversationId === undefined ? {} : { conversationId: options.conversationId };
    const runId = deps.newRunId(); // Reserve identity without admitting work that preflight or shutdown can still refuse.
    const plan = await preflight({ state, required, input, scope, runId });
    assertOpen(state);
    const run = await beginRun({ state, contextRef: required.identity.contextRef, agentId: input.agentId, scope, runId }, conversation);
    assertOpen(state);
    const runtime = required.run.agentRuntime;
    const def = runtime.defs.get({ id: input.agentId });
    const audit = createRunAudit({
      catalogNamesRequireEvidence: def ? runtime.strategies.for({ def }).catalogNamesRequireEvidence : undefined,
      location: { runId: run.id, site: plan.auditLocation, chatId: run.conversationId ?? run.id, provider: input.agentId },
      identity: required.identity, lifecycle: state.lifecycle, conversations: required.conversations,
      reporter, redact: args => required.diagnostics.redact(args),
      onEnd: () => retireRun({ state, run, reporter }),
    });
    run.audit = audit;
    try {
      await audit.subscribe({});
      assertRunOpen({ state, run });
      await state.toolViews?.prepare({ runId: run.id, scope, principal: required.identity.principal });
      assertRunOpen({ state, run });
    } catch (error) {
      assertOpen(state);
      const message = required.diagnostics.startFailureMessage;
      const requestId = await recoverStart({ state, run, reporter, message, error });
      throw Object.assign(assistantHostError({ message }), { requestId });
    }
    assertOpen(state);
    run.visible = true;
    run.dispatched = true;
    void orFallback({ work: () => dispatchTurn({ deps, run, input, plan }, options), step: 'Dispatch assistant turn', fallback: undefined },
      { observe: failure => { recordFailureReference({ ...failure, operation: 'assistant-host.start' }, { reporter }); } });
    return { runId: run.id };
  };
}
