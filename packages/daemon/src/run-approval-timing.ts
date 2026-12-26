import type { RunRef } from '@jini-ai/core';
import type { RunApprovalWaitPayload } from '@jini-ai/protocol';
import type { RunLifecycle } from './run-lifecycle.js';

const reportApproval = Symbol('reportApproval');
type TimedRun = RunRef & { [reportApproval]?: (data: RunApprovalWaitPayload) => void };

/** Keep the observer on local run references, including copies made by executor wrappers. */
export function withRunApprovalTiming(lifecycle: RunLifecycle, run: RunRef): RunRef {
  const timed: TimedRun = { ...run, [reportApproval]: data => emitApprovalTiming(lifecycle, run.id, data) };
  return timed;
}

export function recordRunApprovalTiming(run: TimedRun, data: RunApprovalWaitPayload): void {
  run[reportApproval]?.(data);
}

export function emitApprovalTiming(lifecycle: RunLifecycle, runId: string, data: RunApprovalWaitPayload): void {
  // Timing is observational. A run can close before its outstanding approvals unwind.
  try { void lifecycle.emit({ runId, input: { event: 'approval-wait', data } }).catch(() => {}); }
  catch { /* Custom lifecycles can throw before returning a promise. */ }
}
