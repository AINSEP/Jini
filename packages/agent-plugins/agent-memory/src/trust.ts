import type { MemoryAccess, MemoryRecord, MemoryRef, MemorySource, SaveMemory } from './index.js';
import { ACCESS_SQL, accessValues } from './access.js';
import type { MemorySqliteDb } from './sqlite.js';
import { invalid, memoryType, nonblank } from './validation.js';

export const TRUST_MIGRATION = {
  id: 6,
  run(db: Pick<MemorySqliteDb, 'exec'>) {
    db.exec(`
      ALTER TABLE mem_records ADD COLUMN source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'inferred'));
      ALTER TABLE mem_records ADD COLUMN last_confirmed_at INTEGER;
      ALTER TABLE mem_records ADD COLUMN replaced_by TEXT;
      ALTER TABLE mem_records ADD COLUMN replaced_at INTEGER;
      ALTER TABLE mem_records ADD COLUMN times_used INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE mem_records ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
      CREATE INDEX mem_records_retention ON mem_records(source, pinned, last_used_at, updated_at);
    `);
  },
};

function sourceValue(input: unknown): MemorySource | null {
  if (input === undefined) return null;
  if (input === 'user' || input === 'inferred') return input;
  return invalid('source must be user or inferred.');
}

function flag(value: unknown, label: string): number | null {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return Number(value);
  return invalid(`${label} must be true or false.`);
}

function replacement(db: MemorySqliteDb, raw: unknown, record: MemoryRecord, access: MemoryAccess): MemoryRef | null {
  if (raw == null) return null;
  if (typeof raw !== 'object') return invalid('replacedBy must be a record reference.');
  const input = raw as Record<string, unknown>;
  const ref = { type: memoryType(input.type), id: nonblank(input.id, 'replacement ID', 200) };
  if (ref.id === record.id && ref.type === record.type) return invalid('A record cannot replace itself.');
  const target = db.prepare<unknown[], { visibility: string }>(`
    SELECT visibility FROM mem_records WHERE type = ? AND id = ? AND deleted_at IS NULL
    AND replaced_by IS NULL AND ${ACCESS_SQL}
  `).get(ref.type, ref.id, ...accessValues(access));
  if (!target) return invalid('The replacement must be an active, visible record.');
  if (record.visibility === 'shared' && target.visibility !== 'shared') return invalid('A shared record needs a shared replacement.');
  return ref;
}

export function updateTrust(db: MemorySqliteDb, record: MemoryRecord, changes: SaveMemory, access: MemoryAccess): void {
  const source = sourceValue(changes.source);
  const pin = flag(changes.pinned, 'pinned');
  const confirm = flag(changes.confirmed, 'confirmed');
  const next = replacement(db, changes.replacedBy, record, access);
  const changeReplacement = Number(changes.replacedBy !== undefined);
  const now = Date.now();
  db.prepare(`
    UPDATE mem_records SET source = COALESCE(?, source), pinned = COALESCE(?, pinned),
      last_confirmed_at = CASE WHEN ? THEN ? ELSE last_confirmed_at END,
      replaced_by = CASE WHEN ? THEN ? ELSE replaced_by END,
      replaced_at = CASE WHEN ? THEN ? ELSE replaced_at END
    WHERE type = ? AND id = ?
  `).run(source, pin, confirm, now, changeReplacement, next && JSON.stringify(next),
    changeReplacement, next && now, record.type, record.id);
}
