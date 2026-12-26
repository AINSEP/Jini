import { randomUUID } from 'node:crypto';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import type {
  MemoryAccess, MemoryRecord, MemoryRef, MemoryType, SaveMemory, SaveNote,
} from './index.js';
import { migrateMemory } from './schema.js';
import { buildFieldStore } from './field-store.js';
import { buildRecordQueries } from './record-query.js';
import { updateTrust } from './trust.js';
import { ACCESS_SQL, accessValues, visibilityOf } from './access.js';
import {
  authorId, invalid, memoryType, nonblank, parseSave,
} from './validation.js';

export { migrateMemory } from './schema.js';

export type MemorySqliteDb = Pick<SqliteSyncClient, 'exec' | 'prepare' | 'transaction'>;

type ReadAccess = MemoryAccess & { includeDeleted?: boolean };
type WriteAccess = MemoryAccess & { createdBy: string };

function writeApp(requested: string | null | undefined, current: string | null): string | null {
  if (requested == null) return requested === undefined ? current : null;
  if (current !== null && current !== requested) return invalid('Memory cannot be written to another app.');
  return requested;
}

type SqlValue = string | number | null;
type RecordRow<T extends MemoryRecord = MemoryRecord> = T extends MemoryRecord ? Omit<T, 'tags' | 'fields' | 'aliases' | 'pinned' | 'replacedBy'>
  & { tags: string; aliases: string; pinned: number; replacedBy: string | null } : never;

function projection(type: MemoryType): string {
  const common = `'${type}' AS type, id, title, tags, aliases, app_id AS appId, user_id AS userId, visibility, created_by AS createdBy,
    created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt,
    source, last_confirmed_at AS lastConfirmedAt, replaced_by AS replacedBy,
    times_used AS timesUsed, last_used_at AS lastUsedAt, pinned`;
  const content = type === 'note' ? 'body, kind' :
    'when_to_use AS whenToUse, steps, watch_for AS watchFor';
  return `${common}, ${content}`;
}

function decode(row: RecordRow | undefined, message: string): MemoryRecord {
  if (!row) return invalid(message);
  return { ...row, fields: [], pinned: Boolean(row.pinned),
    replacedBy: row.replacedBy ? JSON.parse(row.replacedBy) as MemoryRef : null, tags: JSON.parse(row.tags) as string[], aliases: JSON.parse(row.aliases) as string[] };
}

const CONTENT_COLUMNS = {
  note: ['body', 'kind'],
  procedure: ['when_to_use', 'steps', 'watch_for'],
} as const;

function contentValues(input: SaveMemory, creating: boolean): SqlValue[] {
  if (input.type === 'note') return [input.body ?? (creating ? '' : null), input.kind ?? (creating ? 'note' : null)];
  return [
    procedureField(input.whenToUse, 'whenToUse', creating),
    procedureField(input.steps, 'steps', creating),
    input.watchFor ?? (creating ? '' : null),
  ];
}

function procedureField(value: string | undefined, field: string, creating: boolean): string | null {
  if (value === undefined) {
    if (creating) return invalid(`${field} must be a string.`);
    return null;
  }
  // Keep the original Markdown spacing after ensuring the field has content.
  nonblank(value, field, 32_000);
  return value;
}

function insertRecord(db: MemorySqliteDb, input: SaveMemory, id: string, access: WriteAccess, skipDuplicate: boolean) {
  const type = input.type;
  const fields = CONTENT_COLUMNS[type];
  const now = Date.now();
  const title = nonblank(input.title, 'title', 200);
  const [userId, app] = accessValues(access);
  const visibility = visibilityOf(input.visibility, userId, true);
  const values = [type, id, title, JSON.stringify(input.tags ?? []), JSON.stringify(input.aliases ?? []), writeApp(input.appId, app), userId, visibility, authorId(access.createdBy), now, now, ...contentValues(input, true)];
  return db.prepare<SqlValue[], RecordRow>(`
    INSERT INTO mem_records(type, id, title, tags, aliases, app_id, user_id, visibility, created_by, created_at, updated_at, ${fields.join(', ')})
    VALUES (${values.map(() => '?').join(', ')})
    ${skipDuplicate ? 'ON CONFLICT(type, id) DO NOTHING' : ''}
    RETURNING ${projection(type)}
  `).get(...values);
}

function updateRecord(db: MemorySqliteDb, input: SaveMemory, id: string, access: WriteAccess): MemoryRecord {
  const fields = CONTENT_COLUMNS[input.type];
  const [userId, app] = accessValues(access);
  const visibility = visibilityOf(input.visibility, userId, false);
  const assignments = fields.map(field => `${field} = COALESCE(?, ${field})`).join(', ');
  return decode(db.prepare<SqlValue[], RecordRow>(`
    UPDATE mem_records SET title = COALESCE(?, title), tags = COALESCE(?, tags), aliases = COALESCE(?, aliases),
      app_id = CASE WHEN ? THEN ? ELSE app_id END,
      visibility = COALESCE(?, visibility), user_id = CASE WHEN ? = 'private' THEN ? ELSE user_id END,
      updated_at = ?, ${assignments}
    WHERE type = ? AND id = ? AND deleted_at IS NULL AND ${ACCESS_SQL} RETURNING ${projection(input.type)}
  `).get(input.title ?? null, input.tags ? JSON.stringify(input.tags) : null,
    input.aliases ? JSON.stringify(input.aliases) : null, Number(input.appId !== undefined), writeApp(input.appId, app), visibility, visibility, userId, Date.now(),
    ...contentValues(input, false), input.type, id, ...accessValues(access)),
  'Active memory record not found. Restore a deleted record before editing it.');
}

function selectRecord(db: MemorySqliteDb, ref: MemoryRef, options: ReadAccess): MemoryRecord {
  const type = memoryType(ref.type);
  const filter = options.includeDeleted ? '' : ' AND deleted_at IS NULL';
  return decode(db.prepare<SqlValue[], RecordRow>(`
    SELECT ${projection(type)} FROM mem_records WHERE type = ? AND id = ? AND ${ACCESS_SQL}${filter}
  `).get(type, nonblank(ref.id, 'id', 200), ...accessValues(options)), 'Memory record not found.');
}

function setDeleted(db: MemorySqliteDb, ref: MemoryRef, deleting: boolean, access: MemoryAccess): MemoryRecord {
  const type = memoryType(ref.type);
  const now = Date.now();
  const filter = deleting ? 'IS NULL' : 'IS NOT NULL';
  return decode(db.prepare<SqlValue[], RecordRow>(`
    UPDATE mem_records SET deleted_at = ?, updated_at = ?
    WHERE type = ? AND id = ? AND ${ACCESS_SQL} AND deleted_at ${filter} RETURNING ${projection(type)}
  `).get(deleting ? now : null, now, type, nonblank(ref.id, 'id', 200), ...accessValues(access)),
  deleting ? 'Active memory record not found.' : 'Deleted memory record not found.');
}

/** Borrow one host-owned local connection. All writes and their index updates are atomic. */
export function createSqliteMemoryStore({ db, timeZone = 'UTC' }: { db: MemorySqliteDb; timeZone?: string }) {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    return invalid('timeZone must identify a valid host time zone.');
  }
  migrateMemory(db);
  const fields = buildFieldStore(db, timeZone);
  const recordKey = db.prepare<[MemoryType, string], { key: number }>('SELECT record_key AS key FROM mem_records WHERE type = ? AND id = ?');
  const hydrate = (record: MemoryRecord): MemoryRecord => ({
    ...record, fields: fields.read(recordKey.get(record.type, record.id)!.key),
  });
  function markUsed(ref: MemoryRef, access: MemoryAccess = {}): MemoryRecord {
    const type = memoryType(ref.type);
    return db.transaction(() => hydrate(decode(db.prepare<SqlValue[], RecordRow>(`
      UPDATE mem_records SET last_used_at = max(COALESCE(last_used_at, 0), ?), times_used = times_used + 1
      WHERE type = ? AND id = ? AND deleted_at IS NULL AND ${ACCESS_SQL} RETURNING ${projection(type)}
    `).get(Date.now(), type, nonblank(ref.id, 'id', 200), ...accessValues(access)), 'Active memory record not found.'))).immediate();
  }

  return {
    ...buildRecordQueries(db, fields.definition, timeZone),
    listFields: fields.listDefinitions,
    read: (ref: MemoryRef, access: ReadAccess = {}) => db.transaction(() => hydrate(selectRecord(db, ref, access))).deferred(),
    save(input: SaveMemory, access: WriteAccess): MemoryRecord {
      const validated = { ...parseSave({ ...input }), visibility: input.visibility };
      return db.transaction(() => {
        const record = validated.id === undefined
          ? decode(insertRecord(db, validated, randomUUID(), access, false), 'Memory record could not be created.')
          : updateRecord(db, validated, validated.id, access);
        fields.replace(recordKey.get(record.type, record.id)!.key, input.fields);
        updateTrust(db, record, input, access);
        return hydrate(selectRecord(db, record, access));
      }).immediate();
    },
    delete: (ref: MemoryRef, access: MemoryAccess = {}) => db.transaction(() => hydrate(setDeleted(db, ref, true, access))).immediate(),
    restore: (ref: MemoryRef, access: MemoryAccess = {}) => db.transaction(() => hydrate(setDeleted(db, ref, false, access))).immediate(),
    markUsed,
    useProcedure: (id: string, access?: MemoryAccess) => markUsed({ type: 'procedure', id }, access),
    importTransaction: (work: () => void) => db.transaction(work).immediate(),
    importNote(input: Omit<SaveNote, 'id'>, { id, createdBy }: { id: string; createdBy: string }): boolean {
      return db.transaction(() => {
        const record = insertRecord(db, parseSave({ ...input }), nonblank(id, 'id', 200), { createdBy }, true);
        if (!record) return false;
        fields.replace(recordKey.get('note', record.id)!.key, input.fields);
        return true;
      }).immediate();
    },
  };
}

export type SqliteMemoryStore = ReturnType<typeof createSqliteMemoryStore>;
