import type { RunRef, ToolSpendApproval, ToolSpendAuthorization, ToolSpendGate, ToolSpendQuote } from '@jini-ai/core';
import { createRoutineSpendGate } from './routines/spending.js';
import type { RunLifecycle } from './run-lifecycle.js';
import type { createExecutionConfirmGate } from './tool-executor-approval.js';
import type { AdmittedCall, ToolExecutionResult } from './tool-executor-types.js';
import type { createExecutionAppendEvent } from './tool-executor-audit.js';
import type { createExecutionFailureResult } from './tool-executor-output.js';

type GateResult = { call: AdmittedCall } | { failure: ToolExecutionResult };

function uncappedGate(runId: string, signal: AbortSignal): ToolSpendGate {
  return createRoutineSpendGate({
    routine: { id: runId, schedule: { timezone: 'UTC' } }, runId,
    signal, now: Date.now, onLimit: () => {}, entry: () => {},
  });
}

const directGates = new WeakMap<RunRef, ToolSpendGate>();

function directGate(run: RunRef): ToolSpendGate {
  const current = directGates.get(run);
  if (current) return current;
  // A RunRef's lifetime owns this fallback. Invocation cancellation is passed separately.
  const fallback = uncappedGate(run.id, new AbortController().signal);
  directGates.set(run, fallback);
  return fallback;
}

const delegatedGates = new WeakMap<RunLifecycle, Map<string, ToolSpendGate>>();

function delegatedGate(lifecycle: RunLifecycle, runId: string): ToolSpendGate {
  const active = delegatedGates.get(lifecycle) ?? new Map<string, ToolSpendGate>();
  const current = active.get(runId);
  if (current) return current;
  const controller = new AbortController();
  const fallback = uncappedGate(runId, controller.signal);
  delegatedGates.set(lifecycle, active);
  active.set(runId, fallback);
  // Each HTTP call constructs a bridge. The lifecycle keeps the gate across bridge instances
  // and frees it when this authenticated run finishes, even if it never invokes another tool.
  const finish = () => {
    active.delete(runId);
    controller.abort();
  };
  void lifecycle.waitForTerminal({ runId }).then(finish, finish);
  return fallback;
}

export function withDelegatedSpendGate(lifecycle: RunLifecycle, run: RunRef): RunRef {
  if (!run.scheduled || run.spendGate) return run;
  return { ...run, spendGate: delegatedGate(lifecycle, run.id) };
}

export function needsSpendApproval({ run, descriptor }: AdmittedCall): boolean {
  const unattended = run.scheduled === true || run.spendGate !== undefined;
  return unattended && (descriptor.sideEffects === 'spends-money' || descriptor.scheduledSpendApproval === true);
}

async function quoteFor(call: AdmittedCall): Promise<ToolSpendQuote | undefined> {
  // Unclassified connector writes always need a human decision. They cannot provide a trusted quote.
  if (!call.quote || call.descriptor.sideEffects !== 'spends-money') return undefined;
  const { executionId, principal, run, input, controller } = call;
  // The implementation quotes the same normalized input the handler will see. Clone so the
  // quote function cannot accidentally mutate the approved handler arguments.
  const quote = await call.quote({ executionId, principal, run, input: structuredClone(input), signal: controller.signal });
  return Object.freeze({ ...quote });
}

function declinedResult(executionId: string, shown: ToolExecutionResult | undefined, message: string, code: string): ToolExecutionResult {
  // Preserve the executor's cancellation and timeout states when an open card was interrupted.
  if (shown && shown.status !== 'confirmation-denied') return shown;
  return { executionId, status: 'confirmation-denied', error: message, errorCode: code };
}

function approvalRequest(call: AdmittedCall, summary: string, quote: ToolSpendQuote | undefined) {
  const { executionId, principal, run, descriptor, input } = call;
  return {
    executionId, principal, run, tool: descriptor, input: structuredClone(input),
    ...(call.assistantApproval && { assistantApproval: call.assistantApproval }),
    presentation: { toolId: descriptor.id, title: 'Approve scheduled payment', summary },
    // Binding the card deadline to the provider's deadline avoids stale approvals.
    ...(quote && { expiresInMs: Math.max(0, quote.expiresAt - Date.now()) }),
  };
}

export async function authorizeScheduledSpend({ call, confirmGate, appendEvent, failureResult }: {
  call: AdmittedCall;
  confirmGate: ReturnType<typeof createExecutionConfirmGate>;
  appendEvent: ReturnType<typeof createExecutionAppendEvent>;
  failureResult: ReturnType<typeof createExecutionFailureResult>;
}): Promise<GateResult> {
  const { executionId, controller, run, descriptor } = call;
  const gate = run.spendGate ?? directGate(run);
  let shown: ToolExecutionResult | undefined;
  const approve: ToolSpendApproval = async ({ summary, quote, signal }) => {
    const stop = () => controller.abort(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    try {
      shown = await confirmGate({ controller, request: approvalRequest(call, summary, quote) });
      return shown === undefined;
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
  try {
    const quote = await quoteFor(call);
    controller.signal.throwIfAborted();
    const result = await gate.request({
      toolId: descriptor.id, ...(quote && { quote }), summary: descriptor.purpose ?? descriptor.description ?? descriptor.id,
    }, { approve, signal: controller.signal });
    if ('code' in result) {
      // The confirmation gate records its own terminal decision when it displayed a card.
      if (!shown) appendEvent(executionId, 'confirmation-denied', result.code);
      return { failure: declinedResult(executionId, shown, result.message, result.code) };
    }
    controller.signal.throwIfAborted();
    const spend: ToolSpendAuthorization = {
      ...(quote && { quote }),
      settle: amountMicros => gate.settle({ spendId: result.spendId, amountMicros }),
      release: () => gate.release({ spendId: result.spendId }),
    };
    return { call: { ...call, spend } };
  } catch (err) {
    // Preserve a terminal status already recorded by the confirmation path.
    return { failure: shown ?? failureResult({ executionId, err, timedOut: false, aborted: controller.signal.aborted, abortReason: controller.signal.reason }) };
  }
}
