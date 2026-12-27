import { afterEach, beforeEach, expect, it } from 'vitest';
import { openTestSqlite, type TestSqlite } from './test-sqlite.js';
import type { MemoryField, MemoryScalar } from './index.js';
import { createSqliteMemoryStore, type SqliteMemoryStore } from './sqlite.js';

let db: TestSqlite;
let store: SqliteMemoryStore;
const actor = { createdBy: 'owner' };

beforeEach(() => {
  db = openTestSqlite(':memory:');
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

it.each(scalars)('filters %s with comparisons and inclusive bounds, even without words', (type, first, second) => {
  const earlier = save('Earlier', { name: 'Value', type, value: first });
  const later = save('Later', { name: 'Value', type, value: second });
  const missing = store.save({ type: 'procedure', title: 'Missing', whenToUse: 'Rarely', steps: 'Check first' }, actor);
  const ids = (records: readonly { id: string }[]) => records.map(record => record.id);
  expect(ids(store.search({ filters: [{ field: 'Value', op: 'lt', value: second }] }))).toEqual([earlier.id]);
  expect(ids(store.list({ filters: [{ field: 'Value', op: 'gte', value: second }] }))).toEqual([later.id]);
  expect(ids(store.search({
    filters: [{ field: 'Value', op: 'between', value: [first, second] }],
    sort: { field: 'Value', direction: 'asc' },
  }))).toEqual([earlier.id, later.id]);
  expect(ids(store.list({ sort: { field: 'Value', direction: 'desc' } }))).toEqual([later.id, earlier.id, missing.id]);
  expect(ids(store.list({ sort: { field: 'Value' }, limit: 1, offset: 2 }))).toEqual([missing.id]);
});

it('supports containment, membership, presence and inequality with literal bound field names', () => {
  const field = "Cost'); SELECT 1; --";
  const first = save('First', { name: field, type: 'number', unit: 'USD', value: 2 });
  const second = save('Second', { name: field, type: 'number', unit: 'USD', value: 10.5 });
  const empty = save('Empty', { name: 'Batch', type: 'list', itemType: 'number', value: [] });
  const batch = save('Batch', { name: 'Batch', type: 'list', itemType: 'number', value: [1, 2] });
  expect(store.search({ filters: [{ field, op: 'in', unit: 'USD', value: [10.5] }] }).map(row => row.id)).toEqual([second.id]);
  expect(store.search({ filters: [{ field, op: 'ne', unit: 'USD', value: 10.5 }] }).map(row => row.id)).toEqual([first.id]);
  expect(store.list({ filters: [{ field: 'Batch', op: 'contains', value: 2 }] }).map(row => row.id)).toEqual([batch.id]);
  expect(store.list({ filters: [{ field: 'Batch', op: 'set' }], sort: { field: 'Batch' } }).map(row => row.id)).toEqual([empty.id, batch.id]);
  expect(store.list({ filters: [{ field: field, op: 'notSet' }], sort: { field: 'Batch' } }).map(row => row.id)).toEqual([empty.id, batch.id]);
  expect(() => store.search({ filters: [{ field, op: 'gt', value: 2 }] })).toThrow('expects unit "USD"');
  expect(() => store.search({ filters: [{ field, op: 'between', unit: 'USD', value: [10.5, 2] }] })).toThrow('lower bound first');
  expect(() => store.list({ sort: { field: 'other' } })).toThrow('Unknown memory field');
});

it('filters record timestamps and sorts tied rows deterministically', () => {
  const first = store.save({ type: 'note', title: 'First' }, actor);
  const second = store.save({ type: 'note', title: 'Second' }, actor);
  const setTime = db.prepare('UPDATE mem_records SET created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?');
  setTime.run(10, 20, null, first.id);
  setTime.run(10, 20, 30, second.id);
  expect(store.list({ deleted: 'all', sort: { field: 'createdAt', direction: 'desc' } }).map(row => row.id))
    .toEqual([first.id, second.id].sort());
  expect(store.list({ deleted: 'all', filters: [{ field: 'deletedAt', op: 'between', value: [20, 35] }] }).map(row => row.id))
    .toEqual([second.id]);
});

it('prefers all words and searches aliases and complete identifiers', () => {
  store.save({ type: 'note', title: 'Manual', aliases: ['plan-042', 'Grove lantern'] }, actor);
  store.save({ type: 'note', title: 'Lantern' }, actor);
  store.save({ type: 'note', title: 'Grove' }, actor);
  store.save({ type: 'note', title: 'The unrelated task' }, actor);
  expect(store.search({ query: 'the grove lantern' }).map(hit => hit.title).sort()).toEqual(['Grove', 'Lantern', 'Manual']);
  expect(store.search({ query: 'grove lantern' })[0]?.title).toBe('Manual');
  expect(store.search({ query: 'plan-042' }).map(hit => hit.title)).toEqual(['Manual']);
  expect(store.search({ query: 'plan-043' })).toEqual([]);
});

it('updates keyword matches when typed field values change or are removed', () => {
  const note = save('Delivery', { name: 'Carrier', type: 'text', value: 'Snowy Owl' });
  expect(store.search({ query: 'snowy owl' }).map(hit => hit.id)).toEqual([note.id]);
  store.save({ type: 'note', id: note.id, fields: [{ name: 'Carrier', type: 'text', value: 'Silver Pine' }] }, actor);
  expect(store.search({ query: 'snowy owl' })).toEqual([]);
  expect(store.search({ query: 'silver pine' }).map(hit => hit.id)).toEqual([note.id]);
  store.save({ type: 'note', id: note.id, fields: [] }, actor);
  expect(store.search({ query: 'silver pine' })).toEqual([]);
});
