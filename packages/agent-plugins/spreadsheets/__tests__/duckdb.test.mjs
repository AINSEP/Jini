import { expect, test } from 'vitest';
import { createDuckDbAnalysis } from '../../dist/spreadsheets/duckdb.mjs';

const table = {
  columns: [{ id: 'c0', name: 'Amount', type: 'number' }],
  data: { c0: [3, 1, 2] },
  rowCount: 3,
};
const input = { table, limit: 1, signal: new AbortController().signal };

test('runs and pages a read-only query on the optional engine', async () => {
  const engine = createDuckDbAnalysis();
  const query = 'SELECT "Amount" FROM sheet ORDER BY "Amount"';
  await expect(engine.query({ ...input, query, offset: 1 })).resolves.toEqual({
    ok: true,
    value: { columns: ['Amount'], rows: [{ Amount: 2 }], truncated: true, nextOffset: 2 },
  });
  await expect(engine.query({ ...input, query, offset: 2 })).resolves.toEqual({
    ok: true,
    value: { columns: ['Amount'], rows: [{ Amount: 3 }], truncated: false },
  });
}, 12_000);

test('rejects multiple statements and a statement that changes the sheet', async () => {
  const engine = createDuckDbAnalysis();
  await expect(engine.query({ ...input, query: 'SELECT * FROM sheet; SELECT 1' }))
    .resolves.toMatchObject({ ok: false, code: 'bad_sql' });
  await expect(engine.query({ ...input, query: 'INSERT INTO sheet VALUES (4)' }))
    .resolves.toMatchObject({ ok: false, code: 'bad_sql' });
}, 12_000);
