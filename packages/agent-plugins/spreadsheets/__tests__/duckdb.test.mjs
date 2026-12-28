import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
  assert.deepEqual(await engine.query({ ...input, query, offset: 1 }), {
    ok: true,
    value: { columns: ['Amount'], rows: [{ Amount: 2 }], truncated: true, nextOffset: 2 },
  });
  assert.deepEqual(await engine.query({ ...input, query, offset: 2 }), {
    ok: true,
    value: { columns: ['Amount'], rows: [{ Amount: 3 }], truncated: false },
  });
});

test('advances a page offset across native result chunks', async () => {
  const query = 'SELECT i FROM range(10000) AS numbers(i) ORDER BY i';
  const result = await createDuckDbAnalysis().query({ ...input, query, offset: 9998, limit: 2 });
  assert.deepEqual(result, {
    ok: true,
    value: { columns: ['i'], rows: [{ i: 9998 }, { i: 9999 }], truncated: false },
  });
});

test('rejects multiple statements and a statement that changes the sheet', async () => {
  const engine = createDuckDbAnalysis();
  for (const query of ['SELECT * FROM sheet; SELECT 1', 'INSERT INTO sheet VALUES (4)']) {
    const result = await engine.query({ ...input, query });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'bad_sql');
  }
});

test('refuses SQL reads outside the worksheet', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'worksheet-data-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.csv');
  await writeFile(file, 'name\nSample\n');
  const query = "SELECT * FROM read_csv('" + file.replaceAll("'", "''") + "')";
  const result = await createDuckDbAnalysis().query({ ...input, query });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'bad_sql');
});
