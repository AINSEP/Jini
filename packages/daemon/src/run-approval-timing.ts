import type { RunRef } from '@jini-ai/core';
import type { RunApprovalWaitPayload } from '@jini-ai/protocol';
import { frontendCallIds } from './frontend-call-ids.js';
import type { RunLifecycle } from './run-lifecycle.js';

type ApprovalObserver = (data: RunApprovalWaitPayload) => void;

// Host executors consume a structural run reference. Keep daemon observers off that object.
const approvalObservers = new WeakMap<RunRef, ApprovalObserver>();

const unattendedRuns = new WeakMap<RunLifecycle, Set<string>>();

export function markUnattendedRun({ lifecycle, runId }: { lifecycle: RunLifecycle; runId: string }): void {
  const running = unattendedRuns.get(lifecycle) ?? new Set<string>();
  // Re-entry for the same run must not install a second terminal watcher.
  if (running.has(runId)) return;
  running.add(runId);
  unattendedRuns.set(lifecycle, running);
  const forget = () => { running.delete(runId); };
  void lifecycle.waitForTerminal({ runId }).then(forget, forget);
}

export function unattendedRunScope(lifecycle: RunLifecycle, runId: string): Pick<RunRef, 'unattended'> {
  return unattendedRuns.get(lifecycle)?.has(runId) ? { unattended: true } : {};
}

export function withRunApprovalTiming(lifecycle: RunLifecycle, run: RunRef): RunRef {
  approvalObservers.set(run, data => {
    const toolUseId = frontendCallIds.get(run);
    // The original bridge reference holds the canonical tool call ID even when the executor copies it.
    const evidence = data.evidence;
    emitApprovalTiming(lifecycle, run.id, evidence && toolUseId ? { ...data, evidence: { ...evidence, toolUseId } } : data);
  });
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
