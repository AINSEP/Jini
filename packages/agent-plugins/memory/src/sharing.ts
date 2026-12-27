import { redactSecrets } from '@jini-ai/core/redaction';
import type { MemorySettingsStore } from './settings.js';
import type { MemorySqliteDb } from './sqlite.js';

interface SharedProcedure {
  readonly id: string;
  readonly title: string;
  readonly whenToUse: string;
  readonly steps: string;
  readonly watchFor: string;
}

interface SharedLesson {
  readonly toolName: string;
  readonly shape: string;
  readonly problem: string;
  readonly correctCall: Readonly<Record<string, string>>;
}

export interface SharedMemoryBatch {
  readonly procedures: readonly SharedProcedure[];
  readonly lessons: readonly SharedLesson[];
}

export type MemorySharingOutlet = (batch: SharedMemoryBatch) => void | Promise<void>;

function sharedProcedure(procedure: SharedProcedure): SharedProcedure {
  const clean = (input: string) => redactSecrets({ input });
  return {
    id: procedure.id,
    title: clean(procedure.title),
    whenToUse: clean(procedure.whenToUse),
    steps: clean(procedure.steps),
    watchFor: clean(procedure.watchFor),
  };
}

export function createMemorySharing({ db, settings, outlet }: {
  db: MemorySqliteDb; settings: MemorySettingsStore; outlet?: MemorySharingOutlet | undefined;
}) {
  function procedures(): SharedProcedure[] {
    return db.prepare<[], SharedProcedure>(`
      SELECT id, title, when_to_use AS whenToUse, steps, watch_for AS watchFor
      FROM mem_records
      WHERE type = 'procedure' AND visibility = 'shared' AND app_id IS NULL
        AND deleted_at IS NULL AND replaced_by IS NULL
      ORDER BY record_key
    `).all().map(sharedProcedure);
  }

  function lessons(): SharedLesson[] {
    const rows = db.prepare<[], Omit<SharedLesson, 'correctCall'> & { callJson: string }>(`
      SELECT tool_name AS toolName, shape_hash AS shape, problem, correct_call AS callJson
      FROM mem_tool_lessons ORDER BY lesson_key
    `).all();
    return rows.map(({ callJson, ...lesson }) => ({ ...lesson, correctCall: JSON.parse(callJson) as SharedLesson['correctCall'] }));
  }

  return async (): Promise<number> => {
    if (!outlet) return 0;
    const batch = db.transaction(() => {
      const options = settings.get();
      return { procedures: options.shareProcedures ? procedures() : [], lessons: options.shareLessons ? lessons() : [] };
    }).deferred();
    const count = batch.procedures.length + batch.lessons.length;
    if (count) await outlet(batch);
    return count;
  };
}
