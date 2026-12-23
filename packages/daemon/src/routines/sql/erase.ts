import type { SqliteDb, SqliteSyncStatement } from '@jini-ai/core/contracts/storage';
import { assertRoutineEraseAllowed, type RoutineEraseRequest, type RoutineEraseResult } from '../erase.js';

/** A pending delivery checkpoint holds a copy of the routine and notification text, and rewrites the outcome. */
const ACTIVE_RUN = "(status IN ('queued','running') OR json_type(refs_json,'$.routineDeliveryPending')='text')";

function prepareEraseStatements({ db }: { db: SqliteDb }) {
  return {
    live: db.prepare<[string, string], { id: string }>(
      'SELECT id FROM jini_routines WHERE scope=? AND id=? AND deleted_at IS NULL'),
    runsOf: db.prepare<[string, string], { id: string }>('SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=?'),
    active: db.prepare<[string, string], { id: string }>(
      `SELECT id FROM jini_routine_runs WHERE scope=? AND id=? AND ${ACTIVE_RUN}`),
    entries: db.prepare<[string, string]>('DELETE FROM jini_routine_run_entries WHERE scope=? AND run_id=?'),
    run: db.prepare<[string, string]>(`UPDATE jini_routine_runs SET summary=NULL,error=NULL
      WHERE scope=? AND id=? AND (summary IS NOT NULL OR error IS NOT NULL)`),
    // Job input, grants, delivery metadata, anchors and warnings are host text too; a deleted routine never reads them.
    routine: db.prepare<[string, string]>(`UPDATE jini_routines SET name='',prompt='',job_json=NULL,delivery_json=NULL,grants_json=NULL,
      anchor_json=NULL,import_issue=NULL,context=json_remove(context,'$.routineWarnings') WHERE scope=? AND id=?
      AND deleted_at IS NOT NULL AND (name<>'' OR prompt<>'' OR job_json IS NOT NULL OR delivery_json IS NOT NULL
      OR grants_json IS NOT NULL OR anchor_json IS NOT NULL OR import_issue IS NOT NULL
      OR json_type(context,'$.routineWarnings') IS NOT NULL)`),
    notices: db.prepare<[string, string]>('DELETE FROM jini_routine_ahead WHERE scope=? AND routine_id=?'),
  };
}

/** Erases in one immediate transaction, so no run can start or finish between the check and the writes. */
export function prepareRoutineErase({ db, scope }: { db: SqliteDb; scope: string }): (required: RoutineEraseRequest) => RoutineEraseResult {
  const sql = prepareEraseStatements({ db });
  const erase = db.transaction(({ routineIds = [], runIds = [] }: RoutineEraseRequest): RoutineEraseResult => {
    const targets = [...new Set([...runIds, ...routineIds.flatMap((id) => sql.runsOf.all(scope, id).map((row) => row.id))])];
    assertRoutineEraseAllowed({
      liveRoutineIds: routineIds.filter((id) => sql.live.get(scope, id)),
      activeRunIds: targets.filter((id) => sql.active.get(scope, id)),
    });
    const changed = (statement: SqliteSyncStatement<[string, string]>, ids: readonly string[]) =>
      ids.reduce((total, id) => total + Number(statement.run(scope, id).changes), 0);
    return {
      routines: changed(sql.routine, routineIds),
      runs: changed(sql.run, targets),
      runEntries: changed(sql.entries, targets),
      upcomingNotices: changed(sql.notices, routineIds),
    };
  });
  return (required) => erase.immediate(required);
}
