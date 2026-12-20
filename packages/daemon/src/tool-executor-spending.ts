import type { ToolSpendApproval, ToolSpendAuthorization, ToolSpendQuote } from '@jini-ai/core';
import { createRoutineSpendGate } from './routines/spending.js';
import type { createExecutionConfirmGate } from './tool-executor-approval.js';
import type { AdmittedCall, ToolExecutionResult } from './tool-executor-types.js';
import type { createExecutionAppendEvent } from './tool-executor-audit.js';
import type { createExecutionFailureResult } from './tool-executor-output.js';

type GateResult = { call: AdmittedCall } | { failure: ToolExecutionResult };

export function needsSpendApproval({ run, descriptor }: AdmittedCall): boolean {
  const unattended = run.scheduled === true || run.spendGate !== undefined;
  return unattended && (descriptor.sideEffects === 'spends-money' || descriptor.scheduledSpendApproval === true);
}

async function quoteFor(call: AdmittedCall): Promise<ToolSpendQuote | undefined> {
  if (!call.quote) return undefined;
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
  const gate = run.spendGate ?? createRoutineSpendGate({
    routine: { id: run.id, schedule: { timezone: 'UTC' } }, runId: run.id,
    signal: controller.signal, now: Date.now, onLimit: () => {}, entry: () => {},
  });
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
    return { failure: shown ?? failureResult({ executionId, err, timedOut: false, aborted: controller.signal.aborted }) };
  }
}
