import type { RunRef } from '@jini-ai/core';
import type { RunApprovalWaitPayload } from '@jini-ai/protocol';
import type { RunLifecycle } from './run-lifecycle.js';

type ApprovalObserver = (data: RunApprovalWaitPayload) => void;

// Host executors consume a structural run reference. Keep daemon observers off that object.
const approvalObservers = new WeakMap<RunRef, ApprovalObserver>();

export function withRunApprovalTiming(lifecycle: RunLifecycle, run: RunRef): RunRef {
  approvalObservers.set(run, data => emitApprovalTiming(lifecycle, run.id, data));
  return run;
}

/** A retry snapshot keeps its local timing observer through the executor's copy. */
export function copyRunWithApprovalTiming(run: RunRef): RunRef {
  const copy = { ...run };
  const observer = approvalObservers.get(run);
  if (observer) approvalObservers.set(copy, observer);
  return copy;
}

export function recordRunApprovalTiming(run: RunRef, data: RunApprovalWaitPayload): void {
  approvalObservers.get(run)?.(data);
}

export function emitApprovalTiming(lifecycle: RunLifecycle, runId: string, data: RunApprovalWaitPayload): void {
  // Timing is observational. A run can close before its outstanding approvals unwind.
  try { void lifecycle.emit({ runId, input: { event: 'approval-wait', data } }).catch(() => {}); }
  catch { /* Custom lifecycles can throw before returning a promise. */ }
}
