import type { MemoryLessons } from './lessons.js';
import type { MemorySettings, MemorySettingsStore } from './settings.js';
import { enforceMemoryCaps } from './size.js';
import type { MemorySqliteDb } from './sqlite.js';

const DAY = 86_400_000;

export interface RemovedMemory {
  readonly id: string;
  readonly title: string;
  readonly reason: 'unused' | 'trash-expired' | 'replaced' | 'duplicate' | 'stale-lesson' | 'table-cap';
}

type OldRecords = { readonly sql: string; readonly days: keyof MemorySettings; readonly reason: RemovedMemory['reason'] };

const RETENTION = {
  emptyTrash: { sql: 'deleted_at <= ?', days: 'trashRetentionDays', reason: 'trash-expired' },
  purgeReplaced: { sql: 'replaced_at <= ?', days: 'replacedRetentionDays', reason: 'replaced' },
  pruneInferred: { sql: 'deleted_at IS NULL AND replaced_by IS NULL AND COALESCE(last_used_at, updated_at) <= ?', days: 'inferredRetentionDays', reason: 'unused' },
} satisfies Record<string, OldRecords>;

const ELIGIBLE = "source = 'inferred' AND pinned = 0";

function expire(db: MemorySqliteDb, settings: MemorySettings, now: number, removed: RemovedMemory[]): void {
  for (const option of ['emptyTrash', 'purgeReplaced', 'pruneInferred'] as const) {
    if (!settings[option]) continue;
    const rule = RETENTION[option];
    const age = now - settings[rule.days] * DAY;
    const change = option === 'pruneInferred' ? 'UPDATE mem_records SET deleted_at = ?, updated_at = ?' : 'DELETE FROM mem_records';
    const bindings = option === 'pruneInferred' ? [now, now, age] : [age];
    const rows = db.prepare<number[], Pick<RemovedMemory, 'id' | 'title'>>(`
      ${change} WHERE ${ELIGIBLE} AND ${rule.sql} RETURNING id, title
    `).all(...bindings);
    removed.push(...rows.map(row => ({ ...row, reason: rule.reason })));
  }
}

function mergeDuplicates(db: MemorySqliteDb, removed: RemovedMemory[]): void {
  const rows = db.prepare<[], { id: string; title: string; key: number; keeper: number; uses: number; used: number | null }>(`
    WITH copies AS (
      SELECT n.*, (
        SELECT json_group_array(json_array(name, display_value)) FROM (
          SELECT name, display_value FROM mem_field_values WHERE record_key = n.record_key ORDER BY name
        )
      ) AS fields FROM mem_records n
      WHERE n.type <> 'chat' AND n.deleted_at IS NULL AND n.replaced_by IS NULL
    ), grouped AS (
      SELECT *, first_value(record_key) OVER (
        PARTITION BY type, title, body, kind, tags, aliases, app_id, user_id, visibility, when_to_use, steps, watch_for, fields
        ORDER BY pinned DESC, source = 'user' DESC, times_used DESC, record_key
      ) AS keeper FROM copies
    )
    SELECT id, title, record_key AS key, keeper, times_used AS uses, last_used_at AS used
    FROM grouped WHERE record_key <> keeper AND ${ELIGIBLE}
  `).all();
  const remove = db.prepare<[number]>(`DELETE FROM mem_records WHERE record_key = ? AND ${ELIGIBLE}`);
  const combine = db.prepare<[number, number | null, number | null, number]>(`
    UPDATE mem_records SET times_used = times_used + ?,
      last_used_at = CASE WHEN ? > COALESCE(last_used_at, 0) THEN ? ELSE last_used_at END
    WHERE record_key = ?
  `);
  for (const row of rows) {
    if (!remove.run(row.key).changes) continue;
    combine.run(row.uses, row.used, row.used, row.keeper);
    removed.push({ id: row.id, title: row.title, reason: 'duplicate' });
  }
}

function expireLessons(db: MemorySqliteDb, lessons: MemoryLessons, catalog: ((name: string) => unknown) | undefined, settings: MemorySettings,
  removed: RemovedMemory[]): void {
  const read = db.prepare<[], { key: number; id: string; title: string }>(
    'SELECT lesson_key AS key, tool_name AS id, problem AS title FROM mem_tool_lessons',
  );
  const prior = read.all();
  lessons.tidy(catalog, settings.lessonRetentionDays, settings.missingToolDays);
  const current = new Set(read.all().map(row => row.key));
  for (const { key, id, title } of prior) if (!current.has(key)) removed.push({ id, title, reason: 'stale-lesson' });
}

export interface MemoryTidyReport {
  readonly removed: readonly RemovedMemory[];
  readonly capped: readonly { readonly table: string; readonly rows: number; readonly bytes: number }[];
}

export function createMemoryTidy({ db, settings, lessons, toolSchema, now = Date.now }: {
  db: MemorySqliteDb; settings: MemorySettingsStore; lessons: MemoryLessons;
  toolSchema?: (toolId: string) => unknown; now?: () => number;
}) {
  let last: MemoryTidyReport = { removed: [], capped: [] };
  return {
    lastReport: () => last,
    run(): MemoryTidyReport {
      last = db.transaction(() => {
        const current = settings.get();
        if (!current.pruneEnabled) return { removed: [], capped: [] };
        const removed: RemovedMemory[] = [];
        expire(db, current, now(), removed);
        if (current.mergeDuplicates) mergeDuplicates(db, removed);
        if (current.pruneLessons) expireLessons(db, lessons, toolSchema, current, removed);
        const capped = current.enforceCaps ? enforceMemoryCaps(db, current, removed) : [];
        return { removed, capped };
      }).immediate();
      return last;
    },
  };
}
