import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ExcelJS from 'exceljs';
import * as XLS from '@e965/xlsx';
import manifest from '../plugin.json' with { type: 'json' };
import pluginMcp from '../mcp.json' with { type: 'json' };
import { createToolSearchIndex } from '../../../core/dist/tool-search-ranker.js';
import { pluginAttachmentMetadata } from '../../../mcp/dist/federation/chat-attachments.js';

async function connect(t, { sqlite = false, xls = false, duckdb = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'spreadsheets-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL('../runtime/', import.meta.url), join(root, 'runtime'), { recursive: true });
  // Only the SQL scenario provisions the native peer outside the installed plugin payload.
  // The BIFF scenario provisions its JavaScript peer beside the copied plugin.
  // The DuckDB scenario uses the same native peer layout as SQLite.
  for (const [enabled, peer] of [[sqlite, 'better-sqlite3'], [xls, '@e965/xlsx'], [duckdb, '@duckdb/node-api']]) {
    if (!enabled) continue;
    const scope = join(root, 'node_modules', ...peer.split('/').slice(0, -1));
    await mkdir(scope, { recursive: true });
    await symlink(fileURLToPath(new URL('../../node_modules/' + peer, import.meta.url)), join(root, 'node_modules', peer), 'junction');
  }
  const config = pluginMcp.mcpServers.spreadsheets;
  const client = new Client({ name: 'spreadsheet-tests', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: config.command,
    args: config.args.map(arg => arg.replace('${PLUGIN_ROOT}', root)),
    cwd: root,
    ...(duckdb ? { env: { SPREADSHEET_SQL_ENGINE: 'duckdb' } } : {}),
  }));
  return client;
}

async function call(client, name, args = {}, _meta) {
  const reply = await client.callTool({ name, arguments: args, _meta });
  const data = JSON.parse(reply.content[0].text);
  assert.equal(Boolean(reply.isError), Boolean(data.error));
  return data;
}

function attachment(name, bytes) {
  const id = 'attachment:' + name;
  const args = { jiniAttachmentId: id };
  const ports = {
    grantedRefs: context => context.run.id === 'my-run' ? [id] : [],
    store: { resolveForRun: async request => {
      assert.deepEqual(request, { ref: id, runId: 'my-run' });
      return { path: 'opaque-storage-path', name };
    } },
    readBytes: async input => {
      assert.equal(input.path, 'opaque-storage-path');
      return Buffer.from(bytes);
    },
  };
  const meta = runId => pluginAttachmentMetadata({ args, ports, context: { run: { id: runId }, signal: new AbortController().signal } });
  return { args, meta };
}

async function load(client, name, bytes, table) {
  const file = attachment(name, bytes);
  return call(client, 'spreadsheet_load', { ...file.args, table }, await file.meta('my-run'));
}

async function collectExport(client, first) {
  const chunks = [];
  let page = first;
  for (;;) {
    assert.equal(page.error, undefined);
    chunks.push(page.data);
    if (page.nextOffset === undefined) return chunks;
    page = await call(client, 'spreadsheet_export', { exportId: page.exportId, offset: page.nextOffset });
  }
}

test('the installed launcher advertises tools and requires the generic granted attachment metadata', async t => {
  const client = await connect(t);
  assert.deepEqual(client.getServerVersion(), { name: 'spreadsheets', version: manifest.version });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['spreadsheet_load', 'spreadsheet_tables', 'spreadsheet_describe', 'spreadsheet_query', 'spreadsheet_signals', 'spreadsheet_export']);
  for (const tool of tools) {
    assert.match(tool.description, /^.{1,120}\nUse when: [^\n]+\nDon't use when: [^\n]+\nArguments: [^\n]+\nReturns: [^\n]+\nSide effects: [^\n]+\nFails when: /);
    assert.equal(tool._meta['jini.ai/search'].queries.length, 3);
    assert.ok(tool._meta['jini.ai/search'].keywords.length >= 8);
  }
  const index = createToolSearchIndex({ rows: tools.map(({ name, description }) => ({ id: name, description })) });
  for (const [query, name] of Object.entries({
    'analyze my csv': 'spreadsheet_load', 'group by': 'spreadsheet_query', 'pivot': 'spreadsheet_query',
    'conversion rate by month': 'spreadsheet_query', 'summarize spreadsheet': 'spreadsheet_describe',
  })) {
    assert.equal(tools[index.search({ query }, { limit: 1 })[0].index].name, name, query);
  }
  const file = attachment('sales.csv', 'ID;Revenue\r\n001;12\r\n002;24\r\n');
  await assert.rejects(file.meta('other-run'), { code: 'PLUGIN_ATTACHMENT_NOT_FOUND' });
  assert.deepEqual(await call(client, 'spreadsheet_load', file.args), {
    error: { code: 'attachment_unavailable', message: 'Select a chat attachment granted to the current run.' },
  });
  assert.deepEqual(await call(client, 'spreadsheet_load', file.args, await file.meta('my-run')), {
    table: 'sales', rowCount: 2, columns: [{ name: 'ID', type: 'text' }, { name: 'Revenue', type: 'number' }],
  });
  const pipe = await load(client, 'pipe.csv', 'Label|Value\n"North|East"|3\n', 'pipe');
  assert.deepEqual(pipe.columns, [{ name: 'Label', type: 'text' }, { name: 'Value', type: 'number' }]);
  const utf16 = Buffer.from('\uFEFFCampaign\tClicks\r\nCafé\t12\r\n', 'utf16le');
  assert.deepEqual(await load(client, 'ads.csv', utf16, 'ads'), {
    table: 'ads', rowCount: 1, columns: [{ name: 'Campaign', type: 'text' }, { name: 'Clicks', type: 'number' }],
  });
  assert.deepEqual((await call(client, 'spreadsheet_describe', { table: 'ads' })).sample, [{ Campaign: 'Café', Clicks: 12 }]);
  const profile = await call(client, 'spreadsheet_describe', { table: 'sales' });
  assert.deepEqual(profile.sample, [{ ID: '001', Revenue: 12 }, { ID: '002', Revenue: 24 }]);
  assert.equal(profile.columns[1].mean, 18);
  assert.deepEqual(await call(client, 'spreadsheet_tables'), { tables: [{ name: 'sales', rowCount: 2 }, { name: 'pipe', rowCount: 1 }, { name: 'ads', rowCount: 1 }] });
});

test('the installed spreadsheet tool accepts a granted 100 MiB CSV and refuses one byte over the limit', async t => {
  const client = await connect(t);
  const limit = 100 * 1024 * 1024;
  const csv = Buffer.allocUnsafe(limit);
  const headerLength = csv.write('Value\n');
  const record = 'a'.repeat(1023) + '\n';
  csv.fill(record, headerLength);
  const rowCount = Math.ceil((limit - headerLength) / record.length);
  assert.deepEqual(await load(client, 'large.csv', csv, 'large'), {
    table: 'large', rowCount, columns: [{ name: 'Value', type: 'text' }],
  });
  const oversized = attachment('oversized.csv', Buffer.alloc(limit + 1));
  await assert.rejects(oversized.meta('my-run'), {
    message: '[PLUGIN_ATTACHMENT_TOO_LARGE] The requested chat attachment exceeds the 104857600-byte federation limit.',
  });
});

test('a real XLSX and JSON join supports filters, derive, grouped rollup, pivot, sort and export', async t => {
  const client = await connect(t, { sqlite: true });
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Sales');
  sheet.addRows([
    ['SKU', 'Month', 'Visits', 'Orders'],
    ['A', 'Jan', 10, 3], ['A', 'Feb', 20, 4], ['B', 'Jan', 0, 0], ['C', 'Feb', 10, 5],
  ]);
  book.addWorksheet('Ignored').addRows([['Different worksheet'], ['Second']]);
  const workbook = await book.xlsx.writeBuffer();
  assert.equal((await load(client, 'sales.xlsx', workbook, 'sales')).rowCount, 4);
  const file = attachment('sales.xlsx', workbook);
  const meta = await file.meta('my-run');
  const inspect = await call(client, 'spreadsheet_describe', { ...file.args, sheet: 'Ignored' }, meta);
  assert.deepEqual({ sheet: inspect.sheet, sheets: inspect.sheets, sample: inspect.sample }, {
    sheet: 'Ignored', sheets: ['Sales', 'Ignored'], sample: [{ 'Different worksheet': 'Second' }],
  });
  const sql = 'SELECT "Month", SUM("Orders") AS total FROM sheet GROUP BY "Month" ORDER BY "Month"';
  const sqlArgs = { ...file.args, sheet: 'Sales', sql };
  assert.deepEqual(await call(client, 'spreadsheet_query', sqlArgs, meta), {
    table: 'sales', columns: ['Month', 'total'], rows: [{ Month: 'Feb', total: 9 }, { Month: 'Jan', total: 3 }], truncated: false,
  });
  assert.deepEqual(await call(client, 'spreadsheet_export', { ...sqlArgs, format: 'csv', fileName: 'monthly.csv' }, meta), {
    fileName: 'monthly.csv', mediaType: 'text/csv', data: 'Month,total\nFeb,9\nJan,3\n', rowCount: 2,
  });
  const sequence = { table: 'sales', sql: 'WITH RECURSIVE seq(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM seq WHERE i < 202) SELECT i FROM seq ORDER BY i' };
  const firstSqlPage = await call(client, 'spreadsheet_query', sequence);
  const secondSqlPage = await call(client, 'spreadsheet_query', { ...sequence, offset: firstSqlPage.nextOffset });
  const thirdSqlPage = await call(client, 'spreadsheet_query', { ...sequence, offset: secondSqlPage.nextOffset });
  assert.deepEqual([firstSqlPage.nextOffset, secondSqlPage.nextOffset, thirdSqlPage.nextOffset], [100, 200, undefined]);
  assert.deepEqual([...firstSqlPage.rows, ...secondSqlPage.rows, ...thirdSqlPage.rows], Array.from({ length: 203 }, (_, i) => ({ i })));
  assert.equal((await load(client, 'products.json', '[{"SKU":"A","Group":"Email"},{"SKU":"C","Group":"Search"}]', 'products')).rowCount, 2);

  const steps = [
    { filter: [{ column: 'Visits', op: 'gt', value: 0 }] },
    { derive: [{ name: 'Rate', expr: { op: 'pct', args: [{ col: 'Orders' }, { col: 'Visits' }] } }] },
    { join: { table: 'products', left: 'SKU', right: 'SKU', kind: 'left' } },
    { aggregate: { by: ['Group', 'Month'], measures: [{ name: 'Rate', op: 'mean', column: 'Rate' }] } },
    { pivot: { index: ['Group'], columns: 'Month', value: 'Rate' } },
    { orderby: [{ column: 'Feb', desc: true }] },
  ];
  const result = await call(client, 'spreadsheet_query', { table: 'sales', steps });
  assert.deepEqual(result, {
    table: 'sales', columns: ['Group', 'Jan', 'Feb'],
    rows: [{ Group: 'Search', Jan: null, Feb: 50 }, { Group: 'Email', Jan: 30, Feb: 20 }],
    rowCount: 2, truncated: false,
  });
  const json = await call(client, 'spreadsheet_export', { table: 'sales', steps, format: 'json' });
  assert.deepEqual(json, { fileName: 'sales.json', mediaType: 'application/json', data: JSON.stringify(result.rows), rowCount: 2 });
  const csv = await call(client, 'spreadsheet_export', { table: 'sales', steps, format: 'csv' });
  assert.deepEqual(csv, { fileName: 'sales.csv', mediaType: 'text/csv', data: 'Group,Jan,Feb\nSearch,,50\nEmail,30,20\n', rowCount: 2 });
  assert.equal((await call(client, 'spreadsheet_describe', { table: 'sales' })).rowCount, 4);
});

test('ranks the column that predicts the target first and names a wrong argument', async t => {
  const client = await connect(t);
  const rows = Array.from({ length: 40 }, (_, index) => {
    const plan = index % 4 < 2 ? 'free' : 'paid';
    return `${plan},${index % 3},${plan === 'free' ? 'yes' : 'no'}`;
  });
  await load(client, 'users.csv', ['plan,noise,churned', ...rows].join('\n'), 'users');
  const ranked = await call(client, 'spreadsheet_signals', { table: 'users', target: 'churned', positive: 'yes' });
  assert.equal(ranked.measure, 'auc');
  assert.equal(ranked.average, 0.5);
  assert.deepEqual(ranked.columns[0], { column: 'plan', heldOut: 1, levels: [
    { value: 'free', rows: 20, average: 1, lift: 2 }, { value: 'paid', rows: 20, average: 0, lift: 0 },
  ] });
  const wrong = await call(client, 'spreadsheet_signals', { table: 'users' });
  assert.match(wrong.error.message, /target/);
});

test('scores a column when the outcome alternates row by row', async t => {
  const client = await connect(t);
  const rows = Array.from({ length: 40 }, (_, index) => (index % 2 ? 'paid,no' : 'free,yes'));
  await load(client, 'pairs.csv', ['plan,churned', ...rows].join('\n'), 'pairs');
  const ranked = await call(client, 'spreadsheet_signals', { table: 'pairs', target: 'churned', positive: 'yes' });
  assert.equal(ranked.columns[0].heldOut, 1);
});

test('invalid imports preserve the existing table and invalid steps identify their position', async t => {
  const client = await connect(t);
  assert.equal((await load(client, 'one.csv', 'x,y\n1,"a,b"\n', 'saved')).rowCount, 1);
  const bad = await load(client, 'one.csv', 'x,y\n3,"missing\n', 'saved');
  assert.deepEqual(bad.error, { code: 'bad_csv', message: 'The file ends inside a quoted field.' });
  const steps = [{ limit: 1 }, { derive: [{ name: 'unsafe', expr: 'process.exit()' }] }];
  assert.deepEqual((await call(client, 'spreadsheet_query', { table: 'saved', steps })).error,
    { code: 'bad_expr', message: 'Step 2: An expression must be an object such as {"col": "Spend"}.' });
  const ambiguous = [{ derive: [{ name: 'ambiguous', expr: { col: 'x', num: 9 } }] }];
  assert.deepEqual((await call(client, 'spreadsheet_query', { table: 'saved', steps: ambiguous })).error,
    { code: 'bad_expr', message: 'Step 1: Use one col or num key, or exactly op and args.' });
  const current = await call(client, 'spreadsheet_query', { table: 'saved', steps: [{ select: ['y', 'x'] }] });
  assert.deepEqual(current.columns, ['y', 'x']);
  assert.deepEqual(current.rows, [{ y: 'a,b', x: 1 }]);
});

test('row and export limits are explicit and CSV neutralizes text formulas', async t => {
  const client = await connect(t);
  const rows = Array.from({ length: 5001 }, (_, i) => ({ key: 'shared', value: i }));
  assert.equal((await load(client, 'many.json', JSON.stringify(rows), 'many')).rowCount, 5001);
  const preview = await call(client, 'spreadsheet_query', { table: 'many', steps: [{ orderby: [{ column: 'value', desc: true }] }] });
  assert.equal(preview.rowCount, 5001);
  assert.equal(preview.rows.length, 200);
  assert.equal(preview.truncated, true);
  assert.deepEqual(preview.rows.at(-1), { key: 'shared', value: 4801 });
  const exported = await call(client, 'spreadsheet_export', { table: 'many', format: 'json' });
  assert.equal(exported.rowCount, rows.length);
  assert.deepEqual(JSON.parse((await collectExport(client, exported)).join('')), rows);
  const join = [{ join: { table: 'many', left: 'key', right: 'key' } }];
  assert.deepEqual((await call(client, 'spreadsheet_query', { table: 'many', steps: join })).error,
    { code: 'join_too_large', message: 'Step 1: The join exceeds the table limits. Filter or select first.' });
  const longCell = 'x'.repeat(48 * 1024 - 1) + '🌱' + 'x'.repeat(5 * 1024 * 1024);
  await load(client, 'wide.csv', 'text\n' + longCell, 'wide');
  assert.deepEqual(await call(client, 'spreadsheet_query', { table: 'wide', steps: [] }),
    { error: { code: 'output_too_large', message: 'A result row exceeds the query response limit. Select fewer columns or use spreadsheet_export.' } });
  const first = await call(client, 'spreadsheet_export', { table: 'wide', format: 'csv' });
  assert.equal(first.fileName, 'wide.csv');
  assert.equal(first.mediaType, 'text/csv');
  assert.equal(first.rowCount, 1);
  const chunks = await collectExport(client, first);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => Buffer.byteLength(JSON.stringify(JSON.stringify(chunk))) <= 48 * 1024));
  assert.equal(chunks.join(''), 'text\n' + longCell + '\n');
  await load(client, 'formulas.tsv', 'candidate\tamount\n=1+1\t-2\n', 'formulas');
  const csv = await call(client, 'spreadsheet_export', { table: 'formulas', format: 'csv' });
  assert.equal(csv.data, "candidate,amount\n'=1+1,-2\n");
});

test('loads a marketing-sized CSV and pages through every row in order', async t => {
  const client = await connect(t);
  const count = 64_000;
  const text = 'id,channel\n' + Array.from({ length: count }, (_, id) => id + ',email').join('\n');
  assert.equal((await load(client, 'campaign.csv', text, 'campaign')).rowCount, count);
  const all = [];
  let offset = 0;
  do {
    const page = await call(client, 'spreadsheet_query', { table: 'campaign', steps: [], offset });
    assert.equal(page.rowCount, count);
    assert.equal(page.rows.length, 200);
    all.push(...page.rows);
    assert.equal(page.truncated, all.length < count);
    assert.equal(page.nextOffset, page.truncated ? all.length : undefined);
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.deepEqual(all, Array.from({ length: count }, (_, id) => ({ id, channel: 'email' })));
});

test('loads and queries more than 200 columns', async t => {
  const client = await connect(t);
  const columns = Array.from({ length: 240 }, (_, i) => 'value_' + i);
  const result = await load(client, 'wide.csv', columns.join(',') + '\n' + columns.map((_, i) => i).join(','), 'wide');
  assert.deepEqual(result.columns, columns.map(name => ({ name, type: 'number' })));
  const page = await call(client, 'spreadsheet_query', { table: 'wide', steps: [] });
  assert.deepEqual(page.columns, columns);
  assert.deepEqual(page.rows, [Object.fromEntries(columns.map((name, i) => [name, i]))]);
});

test('imports a generated BIFF8 workbook and supports named worksheets', async t => {
  const client = await connect(t, { xls: true });
  const book = XLS.utils.book_new();
  XLS.utils.book_append_sheet(book, XLS.utils.aoa_to_sheet([['Ignore'], [42]]), 'Other');
  XLS.utils.book_append_sheet(book, XLS.utils.aoa_to_sheet([['Channel', 'Orders'], ['Email', 21]]), 'Campaign');
  const bytes = XLS.write(book, { type: 'buffer', bookType: 'biff8' });
  assert.deepEqual([...bytes.subarray(0, 4)], [0xd0, 0xcf, 0x11, 0xe0]);
  const file = attachment('campaign.xls', bytes);
  const meta = await file.meta('my-run');
  const result = await call(client, 'spreadsheet_describe', { ...file.args, sheet: 'Campaign' }, meta);
  assert.deepEqual(result.sheets, ['Other', 'Campaign']);
  assert.equal(result.sheet, 'Campaign');
  assert.deepEqual(result.sample, [{ Channel: 'Email', Orders: 21 }]);
  assert.deepEqual((await call(client, 'spreadsheet_describe', { ...file.args, sheet: 'Missing' }, meta)).error,
    { code: 'no_sheet', message: 'Choose an available worksheet from this workbook.' });
  assert.deepEqual((await load(client, 'renamed.xls', 'Col,Value\nx,1', 'renamed')).error,
    { code: 'bad_file', message: 'The XLS attachment is missing its workbook signature.' });
});

test('keeps quoted fields and multibyte text across CSV chunks', async t => {
  const client = await connect(t);
  const padding = 'x'.repeat(65_536 - Buffer.byteLength('id,text\r\n001,"') - 1);
  const csv = 'id,text\r\n001,"' + padding + 'é""quoted\r\nfield"\r\n002,done';
  assert.equal((await load(client, 'chunks.csv', csv, 'chunks')).rowCount, 2);
  const result = await call(client, 'spreadsheet_export', { table: 'chunks', format: 'json' });
  const chunks = await collectExport(client, result);
  assert.deepEqual(JSON.parse(chunks.join('')), [{ id: '001', text: padding + 'é"quoted\r\nfield' }, { id: '002', text: 'done' }]);
});

test('loads one million data rows and returns the final page at a large offset', async t => {
  const client = await connect(t);
  const count = 1_000_000;
  const csv = 'value\n' + '1\n'.repeat(count - 1) + '2';
  assert.equal((await load(client, 'million.csv', csv, 'million')).rowCount, count);
  const page = await call(client, 'spreadsheet_query', { table: 'million', steps: [], offset: count - 2 });
  assert.deepEqual(page, { table: 'million', columns: ['value'], rowCount: count, truncated: false, rows: [{ value: 1 }, { value: 2 }] });
});

test('selects the optional SQL engine in the installed connector', async t => {
  const client = await connect(t, { duckdb: true });
  const loaded = await load(client, 'amounts.csv', 'Amount\n3\n2\n', 'sales');
  assert.equal(loaded.rowCount, 2);
  const result = await call(client, 'spreadsheet_query', {
    table: 'sales',
    sql: 'SELECT SUM("Amount") AS total FROM sheet',
  });
  assert.deepEqual(result.rows, [{ total: 5 }]);
});

test('one-column CSV exports retain separators inside region labels on reload', async t => {
  const client = await connect(t);
  const rows = ['North|West', 'East;South', 'North\tEast'].map(region => ({ region }));
  await load(client, 'regions.json', JSON.stringify(rows), 'regions');
  const file = await call(client, 'spreadsheet_export', { table: 'regions', format: 'csv' });
  const csv = (await collectExport(client, file)).join('');
  await load(client, 'copy.csv', csv, 'copy');
  const result = await call(client, 'spreadsheet_query', { table: 'copy', steps: [] });
  assert.deepEqual(result.rows, rows);
});
