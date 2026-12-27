import type { MemoryAccess } from './index.js';
import { QUALIFIED_ACCESS_SQL, accessValues } from './access.js';
import type { MemoryField, MemoryFieldDefinition } from './field-types.js';
import { fieldDefinition, fieldValue, type FieldKey } from './field-values.js';
import type { MemorySqliteDb } from './sqlite.js';
import { invalid, safeValue } from './validation.js';

const SQL = `
  CREATE TABLE mem_field_definitions (
    name TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    item_type TEXT,
    unit TEXT
  ) STRICT;
  CREATE TABLE mem_field_values (
    record_key INTEGER NOT NULL REFERENCES mem_records(record_key) ON DELETE CASCADE,
    name TEXT NOT NULL REFERENCES mem_field_definitions(name),
    sort_value ANY NOT NULL,
    display_value TEXT NOT NULL,
    PRIMARY KEY(record_key, name)
  ) STRICT;
  CREATE INDEX mem_field_order ON mem_field_values(name, sort_value, record_key);
  CREATE TABLE mem_field_members (
    record_key INTEGER NOT NULL,
    name TEXT NOT NULL,
    value ANY NOT NULL,
    PRIMARY KEY(record_key, name, value),
    FOREIGN KEY(record_key, name) REFERENCES mem_field_values(record_key, name) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX mem_field_member_order ON mem_field_members(name, value, record_key);
  CREATE INDEX mem_records_created ON mem_records(created_at, record_key);
  CREATE INDEX mem_records_updated ON mem_records(updated_at, record_key);
  CREATE INDEX mem_records_deleted ON mem_records(deleted_at, record_key);
  CREATE TRIGGER mem_fields_remove AFTER DELETE ON mem_records BEGIN
    DELETE FROM mem_field_members WHERE record_key = old.record_key;
    DELETE FROM mem_field_values WHERE record_key = old.record_key;
  END;
`;

type DefinitionRow = { name: string; type: MemoryField['type']; itemType: MemoryField['itemType'] | null; unit: string | null };

export const FIELD_SEARCH_TEXT = `
  COALESCE((SELECT group_concat(v.name || ' ' || COALESCE(d.unit || ' ', '') ||
    COALESCE(CAST(part.value AS TEXT), ''), ' ')
    FROM mem_field_values v JOIN mem_field_definitions d USING(name)
    CROSS JOIN json_each(v.display_value) part WHERE v.record_key = mem_records.record_key), '')
`;

export const FIELD_MIGRATION = { id: 2, run(db: Pick<MemorySqliteDb, 'exec'>) { db.exec(SQL); } };

function asDefinition({ name, type, itemType, unit }: DefinitionRow): MemoryFieldDefinition {
  return { name, type, ...(itemType ? { itemType } : {}), ...(unit === null ? {} : { unit }) };
}

function definitionsMatch(expected: MemoryFieldDefinition, actual: MemoryFieldDefinition): boolean {
  return expected.type === actual.type && expected.itemType === actual.itemType && expected.unit === actual.unit;
}

function expectedType(field: MemoryFieldDefinition): string {
  const type = field.type === 'list' ? `list of ${field.itemType}` : field.type;
  return field.unit ? `${type} in ${field.unit}` : `${type} without a unit`;
}

export function buildFieldStore(db: MemorySqliteDb, zone: string) {
  const addDefinition = db.prepare<[string, string, string | null, string | null]>(`
    INSERT INTO mem_field_definitions(name, type, item_type, unit) VALUES(?, ?, ?, ?) ON CONFLICT(name) DO NOTHING
  `);
  const lookup = db.prepare<[string], DefinitionRow>(`
    SELECT name, type, item_type AS itemType, unit FROM mem_field_definitions WHERE name = ?
  `);
  const read = db.prepare<[number], DefinitionRow & { displayValue: string }>(`
    SELECT d.name, d.type, d.item_type AS itemType, d.unit, v.display_value AS displayValue
    FROM mem_field_values v JOIN mem_field_definitions d USING(name)
    WHERE v.record_key = ? ORDER BY d.name
  `);
  const clearMembers = db.prepare<[number]>('DELETE FROM mem_field_members WHERE record_key = ?');
  const clearValues = db.prepare<[number]>('DELETE FROM mem_field_values WHERE record_key = ?');
  const addValue = db.prepare<[number, string, FieldKey, string]>(
    'INSERT INTO mem_field_values(record_key, name, sort_value, display_value) VALUES(?, ?, ?, ?)',
  );
  const refreshSearch = db.prepare<[number]>(`UPDATE mem_records SET search_fields = ${FIELD_SEARCH_TEXT} WHERE record_key = ?`);
  const addMember = db.prepare<[number, string, string | number]>(
    'INSERT OR IGNORE INTO mem_field_members(record_key, name, value) VALUES(?, ?, ?)',
  );

  function definition(name: string): MemoryFieldDefinition | undefined {
    const found = lookup.get(name);
    return found && asDefinition(found);
  }

  function admit(input: Record<string, unknown>, seen: Set<string>): MemoryFieldDefinition {
    const def = fieldDefinition(input);
    if (seen.has(def.name)) invalid(`Field "${def.name}" occurs more than once.`);
    seen.add(def.name);
    addDefinition.run(def.name, def.type, def.itemType ?? null, def.unit ?? null);
    const known = definition(def.name)!;
    if (!definitionsMatch(known, def)) invalid(`Field "${def.name}" expects ${expectedType(known)}.`);
    return def;
  }

  function put(record: number, candidate: unknown, seen: Set<string>): void {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) invalid('Each field must be an object with name, type and value.');
    const input = candidate as Record<string, unknown>;
    const def = admit(input, seen);
    const parsed = fieldValue(def, input.value, zone);
    const values = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    for (const value of values) if (typeof value === 'string') safeValue(value);
    addValue.run(record, def.name, parsed.key, JSON.stringify(parsed.value));
    for (const member of parsed.members) addMember.run(record, def.name, member);
  }

  return {
    definition,
    listDefinitions: (access?: MemoryAccess) => db.prepare<unknown[], DefinitionRow>(`
      SELECT DISTINCT d.name, d.type, d.item_type AS itemType, d.unit
      FROM mem_field_definitions d JOIN mem_field_values v USING(name)
      JOIN mem_records n USING(record_key)
      WHERE ${QUALIFIED_ACCESS_SQL} ORDER BY d.name
    `).all(...accessValues(access)).map(asDefinition),
    read: (record: number): MemoryField[] => read.all(record).map(row => ({
      ...asDefinition(row), value: JSON.parse(row.displayValue) as MemoryField['value'],
    })),
    replace(record: number, input: unknown): void {
      if (input === undefined) return;
      if (!Array.isArray(input) || input.length > 32) invalid('fields must be an array with up to 32 fields.');
      clearMembers.run(record);
      clearValues.run(record);
      const seen = new Set<string>();
      for (const candidate of input) put(record, candidate, seen);
      refreshSearch.run(record);
    },
  };
}
