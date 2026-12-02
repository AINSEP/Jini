import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { isTerminalRunState } from '@jini-ai/protocol';
import type { AgentExecutor } from '../agent-executor.js';
import type { RunScopedCredentials } from '../run-credentials.js';
import type { RunLifecycle } from '../run-lifecycle.js';
import { assistantHostError, type AssistantHostRequired, type ApprovedAttachments, type Pad, type RunOptions, type TurnInput, type TurnOptions, type TurnPlan } from './ports.js';
import type { RunToolViews } from './run-tools.js';
import { createRunAudit, type RunAudit } from './tool-gaps.js';

export interface HostRun<Scope> {
  id: string;
  agentId: string;
  scope: Scope | null;
  visible: boolean;
  dispatched: boolean;
  retired: boolean;
  audit?: RunAudit;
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
};

function assertOpen({ accepting }: { accepting: boolean }, _optional: Pad = {}): void {
  if (!accepting) throw assistantHostError({ message: 'The assistant host is closed.' });
}

function assertRunOpen<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): void {
  assertOpen(state);
  if (run.retired || state.runs.get(run.id) !== run) throw assistantHostError({ message: 'The assistant run ended before tools were ready.' });
}

async function preflight<Scope, Signals, Message>(
  { state, required, input, scope }: {
    state: TurnState<Scope>; required: AssistantHostRequired<Scope, Signals, Message>; input: TurnInput; scope: Scope | null;
  },
  _optional: Pad = {},
): Promise<TurnPlan> {
  const { turn, mcp, run } = required;
  const signals = await turn.readSignals({ agentId: input.agentId, scope });
  assertOpen(state);
  const plan = await turn.plan({ input, scope, signals, workDir: run.workDir });
  assertOpen(state);
  await mcp.prepare({ agentId: input.agentId, allowed: plan.allowPersonalMcpSetup });
  assertOpen(state);
  return plan;
}

function beginRun<Scope>(
  { state, contextRef, agentId, scope }: { state: TurnState<Scope>; contextRef: string; agentId: string; scope: Scope | null },
  _optional: Pad = {},
): Promise<HostRun<Scope>> {
  // Both sides of the durable start are discoverable by close: either the pending append or
  // the registered run. If close already sealed admission, only its pending drain owns the run.
  const start = () => state.lifecycle.start({ contextRef }, { agentId });
  const pending: Promise<HostRun<Scope>> = Promise.resolve().then(start).then(({ run: { id } }) => {
    state.starting.delete(pending);
    const run = { id, agentId, scope, visible: false, dispatched: false, retired: false };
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
  run.visible = false;
  run.retired = true;
  run.scope = null;
  state.credentials.revoke({ runId: run.id });
  void state.toolViews?.release({ runId: run.id }).catch(error => state.reportToolReleaseError?.(error));
}

export function forgetRun<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): void {
  revokeRun({ state, run });
  run.audit?.stop({});
  state.runs.delete(run.id);
}

async function retireRun<Scope>({ state, run }: { state: TurnState<Scope>; run: HostRun<Scope> }, _optional: Pad = {}): Promise<void> {
  revokeRun({ state, run });
  run.audit?.stop({});
  await run.audit?.flush({});
  state.runs.delete(run.id);
}

async function recoverStart<Scope>(
  { state, run, reporter, message, error }: { state: TurnState<Scope>; run: HostRun<Scope>; reporter: ErrorReporter; message: string; error: unknown },
  _optional: Pad = {},
): Promise<void> {
  revokeRun({ state, run });
  reporter.record({ error, step: 'Start assistant turn', operation: 'assistant-host.start' });
  const { lifecycle } = state;
  const runId = run.id;
  const status = await lifecycle.get({ runId });
  if (status && !isTerminalRunState({ state: status.state })) {
    await lifecycle.emit({ runId, input: { event: 'error', data: { message } } }).catch((error: unknown) => {
      reporter.record({ error, step: 'Publish assistant start failure', operation: 'assistant-host.start' });
    });
    try {
      await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false });
    } catch (error) {
      reporter.record({ error, step: 'Finish failed assistant turn', operation: 'assistant-host.start' });
      // Leave the run discoverable by shutdown, but never leave a callback credential live.
      run.audit?.stop({});
      return;
    }
  }
  void retireRun({ state, run });
}

function approvedFields({ imagePaths, imageContents, extraAllowedDirs, readOnlyExtraDirs, uploadRoot }: ApprovedAttachments, _optional: Pad = {}): ApprovedAttachments {
  return {
    ...(imagePaths === undefined ? {} : { imagePaths }),
    ...(imageContents === undefined ? {} : { imageContents }),
    ...(extraAllowedDirs === undefined ? {} : { extraAllowedDirs }),
    ...(readOnlyExtraDirs === undefined ? {} : { readOnlyExtraDirs }),
    ...(uploadRoot === undefined ? {} : { uploadRoot }),
  };
}

async function dispatchTurn<Scope, Signals, Message>(
  { deps, run, input, plan }: { deps: TurnDependencies<Scope, Signals, Message>; run: HostRun<Scope>; input: TurnInput; plan: TurnPlan },
  { model, reasoning, attachments = {} }: TurnOptions<Scope> = {},
): Promise<void> {
  const options: RunOptions = {
    ...plan.runOptions,
    ...(model === undefined ? {} : { model }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...approvedFields(attachments),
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
    const plan = await preflight({ state, required, input, scope });
    assertOpen(state);
    const run = await beginRun({ state, contextRef: required.identity.contextRef, agentId: input.agentId, scope });
    assertOpen(state);
    const audit = createRunAudit({
      location: { runId: run.id, site: plan.auditLocation, chatId: options.conversationId ?? run.id, provider: input.agentId },
      identity: required.identity, lifecycle: state.lifecycle, conversations: required.conversations,
      reporter, redact: args => required.diagnostics.redact(args),
      onEnd: () => { void retireRun({ state, run }); },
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
      await recoverStart({ state, run, reporter, message, error });
      throw assistantHostError({ message });
    }
    assertOpen(state);
    run.visible = true;
    run.dispatched = true;
    void dispatchTurn({ deps, run, input, plan }, options);
    return { runId: run.id };
  };
}
