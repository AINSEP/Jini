import type { AheadNotice } from '@jini-ai/core/contracts/site/notification-channel';
import type { SqliteDb } from '@jini-ai/core/contracts/storage';

type ArmedNotice = AheadNotice & { routineId: string };

export function createSqliteRoutineAheadLedger({ db, scope }: { db: SqliteDb; scope: string }, { now = Date.now } = {}) {
  const select = db.prepare<[string, string], { notice_json: string }>(
    'SELECT notice_json FROM jini_routine_ahead WHERE scope=? AND channel_id=? ORDER BY slot_at,key');
  const clear = db.prepare('DELETE FROM jini_routine_ahead WHERE scope=? AND channel_id=?');
  const insert = db.prepare(`INSERT INTO jini_routine_ahead
    (scope, channel_id, key, routine_id, slot_at, handed_at, notice_json) VALUES (?,?,?,?,?,?,?)`);
  return {
    list(channel: string): ArmedNotice[] {
      return select.all(scope, channel).map(row => JSON.parse(row.notice_json) as ArmedNotice);
    },
    replace(channel: string, entries: readonly ArmedNotice[]): void {
      db.transaction(() => {
        clear.run(scope, channel);
        const handed = now();
        for (const entry of entries) insert.run(scope, channel, entry.key, entry.routineId, entry.at, handed, JSON.stringify(entry));
      }).immediate();
    },
  };
}
