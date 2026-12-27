import type { MemoryFieldDefinition, MemoryFilter, MemorySort } from './field-types.js';
import { fieldName, fieldValue, scalarValue, type FieldKey } from './field-values.js';
import { invalid } from './validation.js';

const TIMESTAMPS = new Map(Object.entries({
  createdAt: 'n.created_at', updatedAt: 'n.updated_at', deletedAt: 'n.deleted_at',
}));
const OPERATORS = new Map(Object.entries({ eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }));

export interface SqlFragment {
  readonly sql: string;
  readonly bindings: readonly FieldKey[];
}

type Lookup = (field: string) => MemoryFieldDefinition | undefined;

interface FilterTarget {
  readonly field: string;
  readonly timestamp?: string;
  readonly definition: MemoryFieldDefinition;
}

function target(name: unknown, lookup: Lookup): FilterTarget {
  const field = fieldName(name);
  const timestamp = TIMESTAMPS.get(field);
  if (timestamp) return { field, timestamp, definition: { name: field, type: 'date-time' } };
  const definition = lookup(field);
  if (!definition) return invalid(`Unknown memory field "${field}".`);
  return { field, definition };
}

function keyFor(target: FilterTarget, value: unknown, zone: string): FieldKey {
  if (target.timestamp && typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return fieldValue(target.definition, value, zone).key;
}

function criterion(target: FilterTarget, predicate: string, bindings: readonly FieldKey[] = []): SqlFragment {
  if (target.timestamp) return { sql: predicate.replaceAll('value', target.timestamp), bindings };
  const sql = predicate.replaceAll('value', 'sort_value');
  return {
    sql: `n.record_key IN (SELECT record_key FROM mem_field_values WHERE name = ? AND ${sql})`,
    bindings: [target.field, ...bindings],
  };
}

function presence(target: FilterTarget, present: boolean): SqlFragment {
  if (target.timestamp) return { sql: `${target.timestamp} IS ${present ? 'NOT ' : ''}NULL`, bindings: [] };
  return {
    sql: `n.record_key ${present ? '' : 'NOT '}IN (SELECT record_key FROM mem_field_values WHERE name = ?)`,
    bindings: [target.field],
  };
}

function contains(target: FilterTarget, value: unknown, zone: string): SqlFragment {
  const def = target.definition;
  if (def.type === 'text') return criterion(target, 'instr(value, ?) > 0', [keyFor(target, value, zone)]);
  if (def.type !== 'list' || !def.itemType) return invalid(`Field "${def.name}" supports contains only for text and lists.`);
  const key = scalarValue(def.itemType, value, zone, `List item for "${def.name}"`).key;
  return {
    sql: 'n.record_key IN (SELECT record_key FROM mem_field_members WHERE name = ? AND value = ?)',
    bindings: [def.name, key],
  };
}

function compareKeys(a: FieldKey, b: FieldKey): number {
  if (typeof a === 'number' && typeof b === 'number') return Math.sign(a - b);
  return Buffer.compare(Buffer.from(a as string | Uint8Array), Buffer.from(b as string | Uint8Array));
}

function comparisonList(target: FilterTarget, input: unknown, zone: string, between: boolean): SqlFragment {
  if (!Array.isArray(input) || input.length < 1 || input.length > 32) {
    return invalid(`Filter on "${target.field}" needs an array of 1 to 32 comparison values.`);
  }
  const keys = input.map(value => keyFor(target, value, zone));
  if (between) {
    if (keys.length !== 2) return invalid(`Between on "${target.field}" requires two bounds.`);
    if (compareKeys(keys[0]!, keys[1]!) > 0) return invalid(`Between on "${target.field}" requires the lower bound first.`);
    return criterion(target, 'value BETWEEN ? AND ?', keys);
  }
  return criterion(target, `value IN (${keys.map(() => '?').join(', ')})`, keys);
}

function checkUnit(target: FilterTarget, requested: unknown): void {
  if (target.definition.unit === requested) return;
  const unit = target.definition.unit === undefined ? 'no unit' : `unit "${target.definition.unit}"`;
  invalid(`Field "${target.field}" expects ${unit}.`);
}

function comparison(filter: MemoryFilter, found: FilterTarget, zone: string): SqlFragment {
  if (filter.op === 'set' || filter.op === 'notSet') return presence(found, filter.op === 'set');
  checkUnit(found, filter.unit);
  switch (filter.op) {
    case 'contains': return contains(found, filter.value, zone);
    case 'between': return comparisonList(found, filter.value, zone, true);
    case 'in': return comparisonList(found, filter.value, zone, false);
    default: {
      const op = OPERATORS.get(filter.op);
      if (!op) return invalid('op must be eq, ne, lt, lte, gt, gte, between, contains, in, set or notSet.');
      return criterion(found, `value ${op} ?`, [keyFor(found, filter.value, zone)]);
    }
  }
}

export function fieldFilters(filters: readonly MemoryFilter[] | undefined, lookup: Lookup, zone: string): SqlFragment {
  if (filters === undefined) return { sql: '', bindings: [] };
  if (!Array.isArray(filters) || filters.length > 16) return invalid('filters must be an array of up to 16 filters.');
  const fragments = filters.map(filter => {
    if (!filter || typeof filter !== 'object') return invalid('Each filter needs a field and op.');
    return comparison(filter, target(filter.field, lookup), zone);
  });
  return { sql: fragments.map(where => ` AND (${where.sql})`).join(''), bindings: fragments.flatMap(where => where.bindings) };
}

export function fieldSort(sort: MemorySort, lookup: Lookup): { join: SqlFragment; order: string } {
  if (!sort || typeof sort !== 'object') return invalid('sort must contain a field and an optional direction.');
  const found = target(sort.field, lookup);
  const direction = sort.direction ?? 'asc';
  if (direction !== 'asc' && direction !== 'desc') return invalid('Sort direction must be asc or desc.');
  const column = found.timestamp ?? 'ordered.sort_value';
  return {
    join: found.timestamp ? { sql: '', bindings: [] } : {
      sql: 'LEFT JOIN mem_field_values ordered ON ordered.record_key = n.record_key AND ordered.name = ?',
      bindings: [found.field],
    },
    order: `(${column} IS NULL), ${column} ${direction.toUpperCase()}, n.type, n.id`,
  };
}
