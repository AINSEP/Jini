import type { FinishedOperation } from '../observability-module/finished-operation.js';
import { readTrackerValue, settleTracker } from '../../errors/idioms.js';
import { redactSecrets } from '../../redact.js';

export type ProcessSnapshot = {
  command: string;
  pid: number;
  ppid: number;
};

export type StopProcessesResult = {
  alreadyStopped: boolean;
  forcedPids: number[];
  matchedPids: number[];
  remainingPids: number[];
  stoppedPids: number[];
  signalFailures?: Array<{ pid: number; signal: "SIGTERM" | "SIGKILL"; error: unknown }>;
};

/**
 * Collect the transitive set of descendant PIDs (including the roots) from a
 * process snapshot list, returned sorted by numeric PID descending for deterministic ordering.
 * PID reuse and wraparound mean this does not guarantee children precede parents.
 *
 * @param processes - The full process snapshot list to walk.
 * @param rootPids - The root PIDs whose subtrees to collect (non-numbers ignored).
 * @returns The unique PIDs of the roots and all their descendants, descending.
 */
export function collectProcessTreePids(
  { processes, rootPids }: { processes: ProcessSnapshot[]; rootPids: Array<number | null | undefined> },
  _optional: Record<string, never> = {},
): number[] {
  const queue = [...new Set(rootPids.filter((pid): pid is number => typeof pid === "number"))];
  const visited = new Set<number>();
  const childrenByParent = new Map<number, number[]>();
  for (const processInfo of processes) {
    const children = childrenByParent.get(processInfo.ppid) ?? [];
    children.push(processInfo.pid);
    childrenByParent.set(processInfo.ppid, children);
  }
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid == null || visited.has(pid)) continue;
    visited.add(pid);
    for (const childPid of childrenByParent.get(pid) ?? []) {
      if (!visited.has(childPid)) queue.push(childPid);
    }
  }
  return [...visited].sort((left, right) => right - left);
}

export interface ProcessControlPort {
  listProcessSnapshots(required?: Record<string, never>, optional?: { timeoutMs?: number; commandLines?: boolean }): Promise<ProcessSnapshot[]>;
  stopProcesses(required: { readonly pids: ReadonlyArray<number | null | undefined> }, optional?: { gracePeriodMs?: number }): Promise<StopProcessesResult>;
  waitForProcessExit(required: { readonly pid: number | null | undefined }, optional?: { timeoutMs?: number }): Promise<boolean>;
}

const TRACEPARENT = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}$/;
/** The ids of a version-00 W3C `traceparent`, which is untrusted input. Undefined for anything else,
 * including the all-zero ids the standard forbids. */
export function traceIdsFromTraceparent({ traceparent }: { traceparent: string | undefined }): { traceId: string; spanId: string } | undefined {
 const match = TRACEPARENT.exec(traceparent ?? '');
 return match ? { traceId: match[1]!, spanId: match[2]! } : undefined;
}

interface Recorder {
  activeTraceparent?(): string | undefined;
  recordFinished?(operation: FinishedOperation): void;
}

function current(port: Recorder): string | undefined {
  return readTrackerValue({ read: () => {
    const traceparent = port.activeTraceparent?.();
    return traceIdsFromTraceparent({ traceparent }) ? traceparent : undefined;
  } });
}

function diagnosticTail(stderr: string | undefined, secrets: readonly (string | undefined)[] = []) {
  return stderr && redactSecrets({ input: stderr.slice(-8192) }, { exactSecrets: secrets, redactCards: true }).slice(-512);
}

function exitOutcome(stoppedBy: 'host' | 'timeout' | 'self', failed: boolean) {
  if (stoppedBy === 'timeout') return 'limited';
  if (stoppedBy === 'host') return 'cancelled';
  return failed ? 'failed' : 'succeeded';
}

/** Use around a spawn that already owns its streams. Pass its bounded stderr at close.
 * A reusable child must receive context with each request instead of inheriting this parent. */
export function startProcessTrace({ port, label }: { port: Recorder | undefined; label: 'helper' | 'agent' | 'mcp' },
  { reusable = false }: { reusable?: boolean } = {}) {
  if (!port) return undefined;
  const name = label === 'agent' || label === 'mcp' ? label : 'helper';
  const startedAt = Date.now();
  const traceparent = reusable ? undefined : current(port);
  let ended = false;
  return {
    traceparent,
    finish({ started, code, signal, stoppedBy, stderr, secrets }: {
      started: boolean; code: number | null; signal: string | null; stoppedBy: 'host' | 'timeout' | 'self';
      stderr?: string; secrets?: readonly (string | undefined)[];
    }) {
      if (ended) return;
      ended = true;
      /* The child owns its result. */
      settleTracker({ end: () => {
        const failed = !started || code !== 0 || stoppedBy !== 'self';
        const tail = diagnosticTail(stderr, secrets);
        const outcome = exitOutcome(stoppedBy, failed);
        return port.recordFinished?.({
          kind: 'process', name, startedAt, durationMs: Math.max(0, Date.now() - startedAt), outcome, failed,
          ...(traceparent && { traceparent }), attributes: {
            started: Number(started), stoppedBy, ...(code !== null && { exitCode: code }),
            ...(signal && { signal }), ...(tail && { stderr: tail }),
          },
        });
      } });
    },
  };
}
