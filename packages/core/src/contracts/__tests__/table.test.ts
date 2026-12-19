import { expect, test } from 'vitest';
import { toTableData } from '../table.js';

test('uses first-seen keys, pads missing cells, preserves nested JSON and infers column types', () => {
  const input = Object.freeze([
    Object.freeze({ id: 1, meta: { nested: [1, '=data'] }, empty: null }),
    Object.freeze({ active: true, id: '2', meta: [false, null] }),
  ]);
  expect(toTableData(input, { sourceRef: 'tool/123' })).toEqual({
    schemaVersion: 1, columns: [
      { name: 'id', type: 'mixed' }, { name: 'meta', type: 'string' },
      { name: 'empty', type: 'null' }, { name: 'active', type: 'boolean' },
    ],
    rows: [[1, '{"nested":[1,"=data"]}', null, null], ['2', '[false,null]', null, true]],
    sourceRef: 'tool/123', truncated: false,
  });
});

test('normalizes scalar arrays, objects and single values without losing zero, false or null', () => {
  expect(toTableData([0, -1, null])).toEqual({
    schemaVersion: 1, columns: [{ name: 'value', type: 'number' }], rows: [[0], [-1], [null]], truncated: false,
  });
  expect(toTableData({ ready: false })).toEqual({
    schemaVersion: 1, columns: [{ name: 'ready', type: 'boolean' }], rows: [[false]], truncated: false,
  });
  expect(toTableData('text').rows).toEqual([['text']]);
  expect(toTableData(null).rows).toEqual([[null]]);
  expect(toTableData([])).toEqual({ schemaVersion: 1, columns: [], rows: [], truncated: false });
});

test('neutralizes formula prefixes in headers and cells including after whitespace, preserving numeric negatives', () => {
  const table = toTableData({ '=header': '=1', b: '+2', c: '-3', d: '@call', e: '\t =4', f: -5, g: 'x+y' });
  expect(table.columns[0]?.name).toBe("'=header");
  expect(table.rows).toEqual([["'=1", "'+2", "'-3", "'@call", "'\t =4", -5, 'x+y']]);
});

test('honors both budgets including backfill and does not read discarded cells', () => {
  const input = [{ a: 1 }, { b: 2 }, { c: 3 }];
  expect(toTableData(input, { maxRows: 1 })).toEqual({
    schemaVersion: 1, columns: [{ name: 'a', type: 'number' }], rows: [[1]], truncated: true,
  });
  expect(toTableData(input, { maxCells: 4 })).toEqual({
    schemaVersion: 1, columns: [{ name: 'a', type: 'number' }, { name: 'b', type: 'number' }], rows: [[1, null], [null, 2]], truncated: true,
  });
  expect(toTableData(input, { maxRows: 3, maxCells: 9 }).truncated).toBe(false);
  expect(toTableData({ a: 1, get b() { throw new Error('outside budget'); } }, { maxCells: 1 })).toEqual({
    schemaVersion: 1, columns: [{ name: 'a', type: 'number' }], rows: [[1]], truncated: true,
  });
  for (const limits of [{ maxRows: 0 }, { maxCells: 0 }]) {
    expect(toTableData(input, limits)).toEqual({ schemaVersion: 1, columns: [], rows: [], truncated: true });
  }
  for (const maxCells of [-1, NaN, Infinity, 1.5]) expect(() => toTableData(input, { maxCells })).toThrow(RangeError);
});

test('stops before accessing rows beyond either budget', () => {
  const input = [{ a: 1 }];
  Object.defineProperty(input, 1, { get() { throw new Error('outside budget'); } });
  for (const limits of [{ maxRows: 1 }, { maxCells: 1 }]) {
    expect(toTableData(input, limits)).toEqual({
      schemaVersion: 1, columns: [{ name: 'a', type: 'number' }], rows: [[1]], truncated: true,
    });
  }
});

test('ignores inherited columns and stops when existing columns cannot fit another row', () => {
  const first = Object.assign(Object.create({ inherited: 'ignored' }), { a: 1, b: 2 });
  const input = [first];
  Object.defineProperty(input, 1, { get() { throw new Error('outside budget'); } });

  expect(toTableData(input, { maxCells: 3 })).toEqual({
    schemaVersion: 1, columns: [{ name: 'a', type: 'number' }, { name: 'b', type: 'number' }],
    rows: [[1, 2]], truncated: true,
  });
});
