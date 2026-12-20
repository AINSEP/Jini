import type { RoutineRun } from './types.js';

export function anchorCancellationRun({ id, routineId, note, now }: {
  id: string; routineId: string; note: string; now: number;
}): RoutineRun {
  return { id, routineId, trigger: 'scheduled', status: 'canceled', startedAt: now, completedAt: now,
    summary: note, error: null, errorCode: null };
}
