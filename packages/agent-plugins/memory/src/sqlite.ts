import { randomUUID } from 'node:crypto';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import type {
  BrowseMemory, MemoryHit, MemoryRecord, MemoryRef, MemorySummary, MemoryType, SaveMemory, SaveNote,
} from './index.js';
import { migrateMemory } from './schema.js';
import { buildFieldStore } from './field-store.js';
import {
  appScope, authorId, browseOffset, invalid, memoryType, nonblank, parseSave, queryMatch, resultLimit,
} from './validation.js';

export { migrateMemory } from './schema.js';

export type MemorySqliteDb = Pick<SqliteSyncClient, 'exec' | 'prepare' | 'transaction'>;

type SqlValue = string | number | null;
type RecordRow<T extends MemoryRecord = MemoryRecord> = T extends MemoryRecord ? Omit<T, 'tags' | 'fields'> & { tags: string } : never;

function projection(type: MemoryType): string {
  const common = `'${type}' AS type, id, title, tags, app_id AS appId, created_by AS createdBy,
    created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`;
  const content = type === 'note' ? 'body, kind' :
    'when_to_use AS whenToUse, steps, watch_for AS watchFor, last_used_at AS lastUsedAt';
  return `${common}, ${content}`;
}

function decode(row: RecordRow | undefined, message: string): MemoryRecord {
  if (!row) return invalid(message);
  return { ...row, fields: [], tags: JSON.parse(row.tags) as string[] };
}

function buildSearch(db: MemorySqliteDb) {
  const statement = db.prepare<[string, string | null, number, number], MemoryHit>(`
    SELECT n.type, n.id, n.title, n.app_id AS appId,
      substr(snippet(mem_search, -1, '', '', '…', 24), 1, 500) AS snippet
    FROM mem_search JOIN mem_records n ON n.record_key = mem_search.rowid
    WHERE mem_search MATCH ?
    ORDER BY CASE WHEN n.app_id IS NULL OR n.app_id = ? THEN 0 ELSE 1 END,
      bm25(mem_search, 0, 8, 1, 4, 6), n.updated_at DESC, n.type, n.id LIMIT ? OFFSET ?
  `);
  return ({ query, appId = null, limit = 20, offset = 0 }: {
    query: string; appId?: string | null; limit?: number; offset?: number;
  }): MemoryHit[] => {
    const match = queryMatch(query);
    const scope = appScope(appId);
    const count = resultLimit(limit);
    const start = browseOffset(offset);
    return match ? statement.all(match, scope, count, start) : [];
  };
}

function buildBrowse(db: MemorySqliteDb) {
  function listSql(deleted: boolean): string {
    const filter = deleted ? 'IS NOT NULL' : 'IS NULL';
    return `SELECT type, id, title, app_id AS appId FROM mem_records
      WHERE type IN ('note', 'procedure') AND deleted_at ${filter}
      ORDER BY updated_at DESC, type, id LIMIT ? OFFSET ?`;
  }
  const active = db.prepare<[number, number], MemorySummary>(listSql(false));
  const deleted = db.prepare<[number, number], MemorySummary>(listSql(true));
  return ({ deleted: trash = false, limit = 25, offset = 0 }: BrowseMemory = {}): MemorySummary[] =>
    (trash ? deleted : active).all(resultLimit(limit), browseOffset(offset));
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

function insertRecord(db: MemorySqliteDb, input: SaveMemory, id: string, createdBy: string, skipDuplicate: boolean) {
  const type = input.type;
  const fields = CONTENT_COLUMNS[type];
  const now = Date.now();
  const title = nonblank(input.title, 'title', 200);
  const values = [type, id, title, JSON.stringify(input.tags ?? []), input.appId ?? null, createdBy, now, now, ...contentValues(input, true)];
  return db.prepare<SqlValue[], RecordRow>(`
    INSERT INTO mem_records(type, id, title, tags, app_id, created_by, created_at, updated_at, ${fields.join(', ')})
    VALUES (${values.map(() => '?').join(', ')})
    ${skipDuplicate ? 'ON CONFLICT(type, id) DO NOTHING' : ''}
    RETURNING ${projection(type)}
  `).get(...values);
}

function updateRecord(db: MemorySqliteDb, input: SaveMemory, id: string): MemoryRecord {
  const fields = CONTENT_COLUMNS[input.type];
  const assignments = fields.map(field => `${field} = COALESCE(?, ${field})`).join(', ');
  return decode(db.prepare<SqlValue[], RecordRow>(`
    UPDATE mem_records SET title = COALESCE(?, title), tags = COALESCE(?, tags),
      app_id = CASE WHEN ? THEN ? ELSE app_id END, updated_at = ?, ${assignments}
    WHERE type = ? AND id = ? AND deleted_at IS NULL RETURNING ${projection(input.type)}
  `).get(input.title ?? null, input.tags ? JSON.stringify(input.tags) : null,
    Number(input.appId !== undefined), input.appId ?? null, Date.now(), ...contentValues(input, false), input.type, id),
  'Active memory record not found. Restore a deleted record before editing it.');
}

function selectRecord(db: MemorySqliteDb, ref: MemoryRef, includeDeleted: boolean): MemoryRecord {
  const type = memoryType(ref.type);
  const filter = includeDeleted ? '' : ' AND deleted_at IS NULL';
  return decode(db.prepare<[MemoryType, string], RecordRow>(`
    SELECT ${projection(type)} FROM mem_records WHERE type = ? AND id = ?${filter}
  `).get(type, nonblank(ref.id, 'id', 200)), 'Memory record not found.');
}

function setDeleted(db: MemorySqliteDb, ref: MemoryRef, deleting: boolean): MemoryRecord {
  const type = memoryType(ref.type);
  const now = Date.now();
  const filter = deleting ? 'IS NULL' : 'IS NOT NULL';
  return decode(db.prepare<[number | null, number, MemoryType, string], RecordRow>(`
    UPDATE mem_records SET deleted_at = ?, updated_at = ?
    WHERE type = ? AND id = ? AND deleted_at ${filter} RETURNING ${projection(type)}
  `).get(deleting ? now : null, now, type, nonblank(ref.id, 'id', 200)),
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
  return {
    search: buildSearch(db),
    list: buildBrowse(db),
    listFields: fields.listDefinitions,
    read: (ref: MemoryRef, { includeDeleted = false } = {}) => db.transaction(() => hydrate(selectRecord(db, ref, includeDeleted))).deferred(),
    save(input: SaveMemory, { createdBy }: { createdBy: string }): MemoryRecord {
      const validated = parseSave({ ...input });
      return db.transaction(() => {
        const record = validated.id === undefined
          ? decode(insertRecord(db, validated, randomUUID(), authorId(createdBy), false), 'Memory record could not be created.')
          : updateRecord(db, validated, validated.id);
        fields.replace(recordKey.get(record.type, record.id)!.key, input.fields);
        return hydrate(record);
      }).immediate();
    },
    delete: (ref: MemoryRef) => db.transaction(() => hydrate(setDeleted(db, ref, true))).immediate(),
    restore: (ref: MemoryRef) => db.transaction(() => hydrate(setDeleted(db, ref, false))).immediate(),
    useProcedure(id: string): MemoryRecord {
      return hydrate(decode(db.prepare<[number, string], RecordRow>(`
        UPDATE mem_records SET last_used_at = max(COALESCE(last_used_at, 0), ?)
        WHERE type = 'procedure' AND id = ? AND deleted_at IS NULL RETURNING ${projection('procedure')}
      `).get(Date.now(), nonblank(id, 'id', 200)), 'Active procedure not found.'));
    },
    importNote(input: Omit<SaveNote, 'id'>, { id, createdBy }: { id: string; createdBy: string }): boolean {
      return db.transaction(() => {
        const record = insertRecord(db, parseSave({ ...input }), nonblank(id, 'id', 200), authorId(createdBy), true);
        if (!record) return false;
        fields.replace(recordKey.get('note', record.id)!.key, input.fields);
        return true;
      }).immediate();
    },
  };
}

export type SqliteMemoryStore = ReturnType<typeof createSqliteMemoryStore>;
