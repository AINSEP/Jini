import { afterEach, beforeEach, expect, it } from 'vitest';
import { openNodeSqliteClient, type NodeSqliteClient } from '@jini-ai/db/kernel/sqlite';
import type { MemoryField, MemoryScalar } from './index.js';
import { createSqliteMemoryStore, type SqliteMemoryStore } from './sqlite.js';

let db: NodeSqliteClient;
let store: SqliteMemoryStore;
const actor = { createdBy: 'owner' };

beforeEach(() => {
  db = openNodeSqliteClient(':memory:');
  store = createSqliteMemoryStore({ db, timeZone: 'America/New_York' });
});
afterEach(() => db.close());

function save(title: string, field: MemoryField) {
  return store.save({ type: 'note', title, fields: [field] }, actor);
}

const scalars: [MemoryField['type'], MemoryScalar, MemoryScalar][] = [
  ['text', 'alpha', 'beta'],
  ['number', 9, 10.5],
  ['boolean', false, true],
  ['date', '2025-12-31', '2026-01-01'],
  ['time', '09:00', '10:00'],
  ['date-time', '2026-01-15T11:00:00+03:00', '2026-01-15T08:30:00Z'],
  ['duration', 'PT9M', 'PT10M'],
];

it.each(scalars)('stores %s with a native comparable key', (type, first, second) => {
  const b = save('Later', { name: 'Value', type, value: second });
  const a = save('Earlier', { name: 'Value', type, value: first });
  expect(store.read(a).fields).toEqual([{ name: 'Value', type, value: first }]);
  expect(db.prepare(`SELECT r.id FROM mem_field_values v JOIN mem_records r USING(record_key)
    WHERE v.name = ? ORDER BY v.sort_value`).all('Value')).toEqual([{ id: a.id }, { id: b.id }]);
});

it('compares homogeneous lists by element order, with a shorter equal prefix first', () => {
  const title = (value: number[]) => value.join(',');
  for (const value of [[10], [9, 10], [9], [-1], []]) save(title(value) || 'Empty', { name: 'Values', type: 'list', itemType: 'number', value });
  expect(db.prepare(`SELECT r.title FROM mem_field_values v JOIN mem_records r USING(record_key)
    WHERE v.name = ? ORDER BY v.sort_value`).all('Values').map(row => (row as { title: string }).title))
    .toEqual(['Empty', '-1', '9', '9,10', '10']);
});

it('uses the host wall time for offset-free values and rejects DST overlaps and gaps', () => {
  const stored = save('Appointment', { name: 'When', type: 'date-time', value: '2026-01-15T09:30' });
  expect(stored.fields[0]?.value).toBe('2026-01-15T09:30-05:00');
  expect(db.prepare('SELECT sort_value FROM mem_field_values').get()).toEqual({ sort_value: Date.parse('2026-01-15T14:30:00Z') });
  for (const value of ['2026-03-08T02:15', '2026-11-01T01:15']) {
    expect(() => save('Ambiguous', { name: 'When', type: 'date-time', value })).toThrow('needs an explicit offset');
  }
});

it('protects field definitions and rolls back both records and fields on error', () => {
  const stored = save('Price', { name: 'Price', type: 'number', unit: 'USD', value: 9.5 });
  expect(() => store.save({ ...stored, title: 'Changed', fields: [{ name: 'Price', type: 'number', unit: 'EUR', value: 1 }] }, actor))
    .toThrow('Field "Price" expects number in USD.');
  expect(() => save('Other', { name: 'Price', type: 'text', value: 'Nine' })).toThrow('expects number in USD');
  expect(() => save('Invalid date', { name: 'Date', type: 'date', value: '2026-02-29' })).toThrow('valid calendar date');
  expect(store.listFields()).toEqual([{ name: 'Price', type: 'number', unit: 'USD' }]);
  expect(store.read(stored)).toEqual(stored);
  expect(store.list().map(record => record.title)).toEqual(['Price']);
});
