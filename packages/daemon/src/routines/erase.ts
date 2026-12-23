import { ClientFacingError } from '@jini-ai/core/contracts/server';

/** Ids the host wants erased. A routine id covers the routine's own text and the text of all its runs. */
export interface RoutineEraseRequest {
  readonly routineIds?: readonly string[];
  readonly runIds?: readonly string[];
}

/** Rows this call changed. Erasing the same ids again reports zeros. */
export interface RoutineEraseResult {
  readonly routines: number;
  readonly runs: number;
  readonly runEntries: number;
  readonly upcomingNotices: number;
}

/** Why an erasure was refused. A live routine or unfinished run would write the text again. */
export interface RoutineEraseBlockers {
  readonly liveRoutineIds: readonly string[];
  readonly activeRunIds: readonly string[];
}

/** Refuses the whole request, so a caller is never left believing text is gone when some remains. */
export function assertRoutineEraseAllowed({ liveRoutineIds, activeRunIds }: RoutineEraseBlockers): void {
  if (!liveRoutineIds.length && !activeRunIds.length) return;
  const reasons = [
    ...(liveRoutineIds.length ? [`routines not deleted yet: ${liveRoutineIds.join(', ')}`] : []),
    ...(activeRunIds.length ? [`runs still running or awaiting delivery: ${activeRunIds.join(', ')}`] : []),
  ];
  throw new ClientFacingError({ apiError: {
    code: 'CONFLICT',
    message: `Nothing was erased (${reasons.join('; ')}). Delete the routines, wait for their runs to finish, then erase again.`,
    details: { reason: 'ROUTINE_ERASE_BLOCKED', liveRoutineIds: [...liveRoutineIds], activeRunIds: [...activeRunIds] },
  } });
}
