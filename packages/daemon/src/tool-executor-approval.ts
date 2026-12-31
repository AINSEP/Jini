import type { createToolCallOrder } from './tool-executor-order.js';
import { describeToolApprovalAsync, type ToolApprovalDescriber, APPROVAL_WAIT_TIMEOUT_MS, type RunRef, type ToolDescriptor, isReadOnlyTool } from '@jini-ai/core';
import type { createExecutionAppendEvent } from './tool-executor-audit.js';
import type { CreateToolExecutorOptions, ToolExecutionResult, ExecutionDelegate, ConfirmationDecision, ToolConfirmationRequest } from './tool-executor-types.js';
import type { createExecutionOperationalFailure, createExecutionTerminal } from './tool-executor-output.js';
import type { RunApprovalEvidence } from '@jini-ai/protocol';
import { recordRunApprovalEvidence, recordRunApprovalTiming } from './run-approval-timing.js';


export const APPROVAL_TIMEOUT_MESSAGE = `The approval expired. The action was not done because nobody approved it within ${APPROVAL_WAIT_TIMEOUT_MS / 60_000} minutes. Ask again and approve it in the chat, or do it in the admin.`;

export function createExecutionApprovalStateChange({ approvalWaits, onApprovalWait }: {
  approvalWaits: Map<string, Map<string, string>>;
  onApprovalWait?: ((args: { runId: string; id: string; pending: boolean }) => void) | undefined;
}) {
  function observeWait(args: { runId: string; id: string; pending: boolean }): void {
    try { onApprovalWait?.(args); } catch { /* Timing never decides an approval. */ }
  }
  /** Records only actual human waits; terminal decisions and aborts release the run's write block.
   * @complexity O(1) time/space per pending execution; empty run entries are removed. */
  function approvalStateChange(
    { run, executionId, toolId, pending }: { run: RunRef; executionId: string; toolId: string; pending: boolean },
    _optional = {},
  ): void {
    observeWait({ runId: run.id, id: executionId, pending });
    if (pending) {
      const waits = approvalWaits.get(run.id) ?? new Map<string, string>();
      const alreadyWaiting = waits.has(executionId);
      waits.set(executionId, toolId);
      approvalWaits.set(run.id, waits);
      if (!alreadyWaiting) recordRunApprovalTiming(run, { id: executionId, pending });
      return;
    }
    const waits = approvalWaits.get(run.id);
    if (waits?.delete(executionId)) recordRunApprovalTiming(run, { id: executionId, pending });
    if (waits?.size === 0) approvalWaits.delete(run.id);
  }
  return approvalStateChange;
}

export function createExecutionApprovalRefusal({ order, approvalWaits, appendEvent }: { order: ReturnType<typeof createToolCallOrder>; approvalWaits: Map<string, Map<string, string>>; appendEvent: ReturnType<typeof createExecutionAppendEvent> }) {
  /** Refuses writes using the registered read-only contract, never a model's claim.
   * The validation result reaches every delegated transport as an actionable error, without
   * resolving or approving the original call. @complexity O(1) time/space. */
  function approvalRefusal(
    { executionId, run, descriptor }: { executionId: string; run: RunRef; descriptor: ToolDescriptor },
    _optional = {},
  ): ToolExecutionResult | undefined {
    const waiting = approvalWaits.get(run.id);
    const pendingToolId = waiting && order.conflict(run.id, executionId, waiting);
    if (pendingToolId === undefined || isReadOnlyTool({ descriptor })) return undefined;
    const error = JSON.stringify({
      status: 'awaiting_approval', started: false, toolId: descriptor.id, pendingToolId,
      message: 'Another action is waiting for human confirmation and has not started. This write was refused. Reads may continue. Never say an action has started until its tool result explicitly says it started.',
    });
    appendEvent(executionId, 'failed', error);
    return { executionId, status: 'failed', errorKind: 'validation', error };
  }
  return approvalRefusal;
}

export function createExecutionResumeConfirmation({ pendingConfirmations }: { pendingConfirmations: Map<string, (decision: ConfirmationDecision) => void> }) {
  function resumeConfirmation({ executionId, decision }: { readonly executionId: string; readonly decision: ConfirmationDecision }): void {
    const resolve = pendingConfirmations.get(executionId);
    if (!resolve) {
      throw new Error(`ToolExecutor: no pending confirmation for execution "${executionId}"`);
    }
    pendingConfirmations.delete(executionId);
    resolve(decision);
  }
  return resumeConfirmation;
}

export function createExecutionCancel({ activeControllers }: { activeControllers: Map<string, AbortController> }) {
  return function cancel({ executionId }: { readonly executionId: string }): void {
    // The controller also exists while confirmation is pending; aborting must still unblock it.
    activeControllers.get(executionId)?.abort();
  };
}

export function createExecutionWatchTransportAbort({ cancel }: { cancel: ReturnType<typeof createExecutionCancel> }) {
  /**
   * Routes a transport `signal` firing into `cancel(executionId)` and returns the function that
   * detaches it again. A no-op pair when the transport supplied no signal.
   */
  function watchTransportAbort({ executionId, signal }: { executionId: string; signal: AbortSignal | undefined }): () => void {
    if (!signal) return () => undefined;
    const onTransportAbort = () => cancel({ executionId: executionId });
    signal.addEventListener('abort', onTransportAbort, { once: true });
    return () => signal.removeEventListener('abort', onTransportAbort);
  }
  return watchTransportAbort;
}

function approvalOutcome({ expired, signal, confirmation }: { expired: boolean; signal: AbortSignal; confirmation: ConfirmationDecision }) {
  // The deadline also aborts the controller, so it takes precedence over a transport disconnect.
  if (expired) return 'expired';
  if (signal.aborted) return 'abandoned';
  return confirmation === 'confirm' ? 'approved' : 'declined';
}

function confirmationRecord(store: CreateToolExecutorOptions['confirmations'], request: ToolConfirmationRequest) {
  const { executionId } = request;
  let saved = false;
  return {
    save() {
      if (!store) return;
      store.save({ executionId, toolId: request.tool.id, runId: request.run.id, principalId: request.principal.id });
      saved = true;
    },
    consume(controller: AbortController) {
      saved = false;
      if (store && store.take({ executionId }) !== true) controller.abort();
    },
    discard(cause: unknown) {
      if (!saved) return cause;
      try { store?.take({ executionId }); }
      catch (cleanupError) {
        /* Startup recovery closes the remaining wait. */
        return new AggregateError([cause, cleanupError], 'Confirmation and record cleanup both failed.', { cause });
      }
      return cause;
    },
  };
}

export function createExecutionConfirmGate({ confirmations, missingDelegate, approvalStateChange, delegate, pendingConfirmations, operationalFailure, appendEvent, terminal }: {
  confirmations: CreateToolExecutorOptions["confirmations"];
  missingDelegate?: boolean;
  approvalStateChange: ReturnType<typeof createExecutionApprovalStateChange>;
  delegate: ExecutionDelegate;
  pendingConfirmations: Map<string, (decision: ConfirmationDecision) => void>;
  operationalFailure: ReturnType<typeof createExecutionOperationalFailure>;
  appendEvent: ReturnType<typeof createExecutionAppendEvent>;
  terminal: ReturnType<typeof createExecutionTerminal>;
}) {
  /**
   * Runs the confirmation gate: `undefined` once confirmed (recorded), otherwise the terminal result.
   *
   * Only ever awaited on the confirmation path. It was once kept inline in `execute()` because
   * hoisting it into an `async` function that every call awaited added microtask ticks to the
   * *un*-confirmed path too, and callers observe that timing — a test cancels an in-flight
   * execution after a fixed number of ticks and needs the handler to have already started by then.
   * `confirmAndRun()` awaits this only inside its `needsConfirmation` branch, so the un-confirmed path
   * keeps its tick count, and the delegate still runs synchronously on entry.
   * Both inline promises and resumable prompts must end even if the delegate never answers.
   */
  async function confirmGate({ request, controller, description }: {
    request: ToolConfirmationRequest; controller: AbortController;
    description?: { describe: ToolApprovalDescriber; input: unknown };
  }): Promise<ToolExecutionResult | undefined> {
    const { executionId } = request;
    const { signal } = controller;
    if (signal.aborted) return terminal({ executionId, status: 'cancelled' });
    if (missingDelegate) return terminal({ executionId, status: 'denied', explanation: {
      errorCode: 'CONFIRMATION_UNAVAILABLE',
      error: 'This tool needs your confirmation, but confirmation is unavailable in this host. The tool did not run.',
    } });
    const state = { run: request.run, executionId, toolId: request.tool.id };
    const coordinates = { executionId, toolId: request.tool.id };
    const observe = (evidence: RunApprovalEvidence) => recordRunApprovalEvidence(request.run, { id: executionId, evidence });
    let expired = false;
    const timer = setTimeout(() => { expired = true; controller.abort(); }, Math.min(APPROVAL_WAIT_TIMEOUT_MS, request.expiresInMs ?? APPROVAL_WAIT_TIMEOUT_MS));
    timer.unref?.();
    let abandon = () => {};
    const record = confirmationRecord(confirmations, request);
    try {
      // Reserve the wait before queuing evidence so the open wait is visible at handoff.
      approvalStateChange({ ...state, pending: true });
      record.save();
      observe({ ...coordinates, phase: 'policy', outcome: 'required' });
      const confirmation = await new Promise<ConfirmationDecision>((resolve, reject) => {
        abandon = () => {
          pendingConfirmations.delete(executionId);
          resolve('deny');
        };
        if (signal.aborted) return abandon();
        signal.addEventListener('abort', abandon, { once: true });
        const show = (card: ToolConfirmationRequest) => {
          if (signal.aborted) return;
          const decision = delegate.onConfirm?.({ ...card, signal });
          // Invoking the host delegate establishes a handoff. Rendering belongs to the host.
          if (delegate.onConfirm) observe({ ...coordinates, phase: 'card', outcome: 'handed-off' });
          if (decision !== undefined) Promise.resolve(decision).then(resolve, reject);
          else if (!signal.aborted) pendingConfirmations.set(executionId, resolve);
        };
        // Reserve the approval wait before looking up names. A second write must
        // not slip through while the card is being prepared.
        if (!description || !request.presentation) return show(request);
        void describeToolApprovalAsync({
          ...description, principalId: request.principal.id, fallback: request.presentation,
        }, { signal }).then(presentation => show({ ...request, presentation })).catch(reject);
      });
      // `cancel(executionId)` (called directly, or via the transport-abort listener) resolves a
      // pending confirmation the same way a human `deny` does, but the two are not the same OUTCOME:
      // `confirmation-denied` asserts a decision was made, which is false when the requester vanished
      // before answering. The abort signal distinguishes them so the audit trail never
      // reports a decision nobody made.
      // The deadline also aborts this controller, so expiry takes precedence.
      record.consume(controller);
      const outcome = approvalOutcome({ expired, signal, confirmation });
      observe({ ...coordinates, phase: 'decision', outcome });
      if (outcome === 'expired') return terminal({ executionId, status: 'timed-out', approvalTimedOut: true });
      if (outcome === 'abandoned') return terminal({ executionId, status: 'cancelled' });
      if (outcome === 'declined') return terminal({ executionId, status: 'confirmation-denied' });
      appendEvent(executionId, 'confirmed');
      return undefined;
    } catch (cause) {
      const failure = record.discard(cause);
      // Same reasoning as the authorization gate: terminal, recorded, and generic.
      return operationalFailure({ executionId, error: 'confirmation failed', cause: failure });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abandon);
      approvalStateChange({ ...state, pending: false });
    }
  }
  return confirmGate;
}
