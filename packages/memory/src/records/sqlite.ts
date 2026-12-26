import { randomUUID } from 'node:crypto';
import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import { MEMORY_TYPES } from './index.js';
import type {
  BrowseMemory, MemoryHit, MemoryRecord, MemoryRef, MemorySummary, MemoryType, SaveMemory, SaveNote,
} from './index.js';
import { TABLES, migrateMemory } from './schema.js';
import {
  appScope, authorId, browseOffset, invalid, memoryType, nonblank, parseSave, queryMatch, resultLimit,
} from './validation.js';

export { migrateMemory } from './schema.js';

export type MemorySqliteDb = Pick<SqliteSyncClient, 'exec' | 'prepare' | 'transaction'>;

type SqlValue = string | number | null;
type RecordRow<T extends MemoryRecord = MemoryRecord> = T extends MemoryRecord ? Omit<T, 'tags'> & { tags: string } : never;

function projection(type: MemoryType): string {
  const common = `'${type}' AS type, id, title, tags, app_id AS appId, created_by AS createdBy,
    created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`;
  const content = type === 'note' ? 'body, kind' :
    'when_to_use AS whenToUse, steps, watch_for AS watchFor, last_used_at AS lastUsedAt';
  return `${common}, ${content}`;
}

function decode(row: RecordRow | undefined, message: string): MemoryRecord {
  if (!row) return invalid(message);
  return { ...row, tags: JSON.parse(row.tags) as string[] };
}

function selectHits(type: MemoryType): string {
  const { table, weights } = TABLES[type];
  const fts = `${table}_fts`;
  return `
    SELECT '${type}' AS type, n.id, n.title, n.app_id AS appId,
      substr(snippet(${fts}, -1, '', '', '…', 24), 1, 500) AS snippet,
      CASE WHEN n.app_id IS NULL OR n.app_id = ? THEN 0 ELSE 1 END AS tier,
      bm25(${fts}, ${weights}) AS score, n.updated_at AS updatedAt
    FROM ${fts} JOIN ${table} n ON n.rowid = ${fts}.rowid
    WHERE ${fts} MATCH ? AND n.deleted_at IS NULL
  `;
}

function buildSearch(db: MemorySqliteDb) {
  const statement = db.prepare<[string | null, string, string | null, string, number, number], MemoryHit>(`
    WITH note_hits AS MATERIALIZED (${selectHits('note')}),
         procedure_hits AS MATERIALIZED (${selectHits('procedure')}),
         hits AS (SELECT * FROM note_hits UNION ALL SELECT * FROM procedure_hits)
    SELECT type, id, title, appId, snippet FROM hits
    ORDER BY tier, score, updatedAt DESC, type, id LIMIT ? OFFSET ?
  `);
  return ({ query, appId = null, limit = 20, offset = 0 }: {
    query: string; appId?: string | null; limit?: number; offset?: number;
  }): MemoryHit[] => {
    const match = queryMatch(query);
    const scope = appScope(appId);
    const count = resultLimit(limit);
    const start = browseOffset(offset);
    return match ? statement.all(scope, match, scope, match, count, start) : [];
  };
}

function buildBrowse(db: MemorySqliteDb) {
  function listSql(deleted: boolean): string {
    const filter = deleted ? 'IS NOT NULL' : 'IS NULL';
    return MEMORY_TYPES.map(type =>
      `SELECT '${type}' AS type, id, title, app_id AS appId, updated_at FROM ${TABLES[type].table} WHERE deleted_at ${filter}`
    ).join(' UNION ALL ') + ' ORDER BY updated_at DESC, type, id LIMIT ? OFFSET ?';
  }
  const active = db.prepare<[number, number], MemorySummary & { updated_at: number }>(listSql(false));
  const deleted = db.prepare<[number, number], MemorySummary & { updated_at: number }>(listSql(true));
  return ({ deleted: trash = false, limit = 25, offset = 0 }: BrowseMemory = {}): MemorySummary[] => {
    return (trash ? deleted : active).all(resultLimit(limit), browseOffset(offset))
      .map(({ type, id, title, appId }) => ({ type, id, title, appId }));
  };
}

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
  const { table, fields } = TABLES[type];
  const now = Date.now();
  const title = nonblank(input.title, 'title', 200);
  const values = [id, title, JSON.stringify(input.tags ?? []), input.appId ?? null, createdBy, now, now, ...contentValues(input, true)];
  return db.prepare<SqlValue[], RecordRow>(`
    INSERT INTO ${table}(id, title, tags, app_id, created_by, created_at, updated_at, ${fields.join(', ')})
    VALUES (${values.map(() => '?').join(', ')})
    ${skipDuplicate ? 'ON CONFLICT(id) DO NOTHING' : ''}
    RETURNING ${projection(type)}
  `).get(...values);
}

function updateRecord(db: MemorySqliteDb, input: SaveMemory, id: string): MemoryRecord {
  const { table, fields } = TABLES[input.type];
  const assignments = fields.map(field => `${field} = COALESCE(?, ${field})`).join(', ');
  return decode(db.prepare<SqlValue[], RecordRow>(`
    UPDATE ${table} SET title = COALESCE(?, title), tags = COALESCE(?, tags),
      app_id = CASE WHEN ? THEN ? ELSE app_id END, updated_at = ?, ${assignments}
    WHERE id = ? AND deleted_at IS NULL RETURNING ${projection(input.type)}
  `).get(input.title ?? null, input.tags ? JSON.stringify(input.tags) : null,
    Number(input.appId !== undefined), input.appId ?? null, Date.now(), ...contentValues(input, false), id),
  'Active memory record not found. Restore a deleted record before editing it.');
}

function selectRecord(db: MemorySqliteDb, ref: MemoryRef, includeDeleted: boolean): MemoryRecord {
  const type = memoryType(ref.type);
  const filter = includeDeleted ? '' : ' AND deleted_at IS NULL';
  return decode(db.prepare<[string], RecordRow>(`
    SELECT ${projection(type)} FROM ${TABLES[type].table} WHERE id = ?${filter}
  `).get(nonblank(ref.id, 'id', 200)), 'Memory record not found.');
}

function setDeleted(db: MemorySqliteDb, ref: MemoryRef, deleting: boolean): MemoryRecord {
  const type = memoryType(ref.type);
  const now = Date.now();
  const filter = deleting ? 'IS NULL' : 'IS NOT NULL';
  return decode(db.prepare<[number | null, number, string], RecordRow>(`
    UPDATE ${TABLES[type].table} SET deleted_at = ?, updated_at = ?
    WHERE id = ? AND deleted_at ${filter} RETURNING ${projection(type)}
  `).get(deleting ? now : null, now, nonblank(ref.id, 'id', 200)),
  deleting ? 'Active memory record not found.' : 'Deleted memory record not found.');
}

/** Borrow one host-owned local connection. All writes and their index updates are atomic. */
export function createSqliteMemoryStore({ db }: { db: MemorySqliteDb }) {
  migrateMemory(db);
  return {
    search: buildSearch(db),
    list: buildBrowse(db),
    read: (ref: MemoryRef, { includeDeleted = false } = {}) => selectRecord(db, ref, includeDeleted),
    save(input: SaveMemory, { createdBy }: { createdBy: string }): MemoryRecord {
      const validated = parseSave({ ...input });
      return validated.id === undefined
        ? decode(insertRecord(db, validated, randomUUID(), authorId(createdBy), false), 'Memory record could not be created.')
        : updateRecord(db, validated, validated.id);
    },
    delete: (ref: MemoryRef) => setDeleted(db, ref, true),
    restore: (ref: MemoryRef) => setDeleted(db, ref, false),
    useProcedure(id: string): MemoryRecord {
      return decode(db.prepare<[number, string], RecordRow>(`
        UPDATE procedures SET last_used_at = max(COALESCE(last_used_at, 0), ?)
        WHERE id = ? AND deleted_at IS NULL RETURNING ${projection('procedure')}
      `).get(Date.now(), nonblank(id, 'id', 200)), 'Active procedure not found.');
    },
    importNote(input: Omit<SaveNote, 'id'>, { id, createdBy }: { id: string; createdBy: string }): boolean {
      return insertRecord(db, parseSave({ ...input }), nonblank(id, 'id', 200), authorId(createdBy), true) !== undefined;
    },
  };
}

export type SqliteMemoryStore = ReturnType<typeof createSqliteMemoryStore>;
