import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import type { RoutineRun } from '../types.js';

export interface RoutineHistoryRetention {
  historyLimit?: number | null;
  historyMaxAgeMs?: number;
  keep?: (run: RoutineRun) => boolean;
}

export function prepareHistoryRetention({ db, scope, listRuns, now, retention }: {
  db: SqliteDb;
  scope: string;
  listRuns: (routineId: string) => RoutineRun[];
  now: () => number;
  retention: RoutineHistoryRetention;
}): (routineId: string) => void {
  const { historyLimit = 100, historyMaxAgeMs = Infinity, keep } = retention;
  const highWater = db.prepare<[string], { sequence: number | null }>(
    'SELECT MAX(sequence) AS sequence FROM jini_routine_runs WHERE scope=?');
  const deleteRun = db.prepare('DELETE FROM jini_routine_runs WHERE scope=? AND id=?');
  return (routineId) => {
    if (historyLimit === null && !Number.isFinite(historyMaxAgeMs)) return;
    const newestSequence = highWater.get(scope)?.sequence;
    const cutoff = now() - historyMaxAgeMs;
    const runs = listRuns(routineId);
    const lastTerminal = runs.find(isTerminal);
    for (const [index, run] of runs.entries()) {
      if (isProtectedRun(run, lastTerminal, newestSequence)) continue;
      if (shouldRemove(run, index, historyLimit, cutoff) && !keep?.(run)) deleteRun.run(scope, run.id);
    }
  };
}

function isProtectedRun(run: RoutineRun, lastTerminal: RoutineRun | undefined, newestSequence: number | null | undefined): boolean {
  // The high-water row prevents sequence reuse even if a clock change backdated its start time.
  const isHighWater = run.sequence !== undefined && run.sequence === newestSequence;
  return isHighWater || !isTerminal(run) || run === lastTerminal || run.refs?.routineDeliveryPending !== undefined;
}

function isTerminal(run: RoutineRun): boolean {
  return run.status !== 'queued' && run.status !== 'running';
}

function shouldRemove(run: RoutineRun, index: number, limit: number | null, cutoff: number): boolean {
  return (limit !== null && index >= limit) || (run.completedAt ?? run.startedAt) < cutoff;
}
