import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSpreadsheetTools } from '@jini-ai/office/spreadsheets/tools';
import { createWorkbookPort } from '@jini-ai/office/spreadsheets';
import { createMemoryUnitOfWork } from '@jini-ai/office/testing';
import { officeSheetDeclarations } from '../../../../scripts/build-office-sheet-tools.mjs';
import { bindSpreadsheetTools } from '../tools/spreadsheet.mjs';
import manifest from '../jini-agent-tools.json' with { type: 'json' };
import plugin from '../plugin.json' with { type: 'json' };

const declarations = officeSheetDeclarations();
const plain = value => JSON.parse(JSON.stringify(value));

test('declares every sheet command Office ships, exactly as it ships it', async () => {
  const declared = new Map(manifest.tools.map(tool => [tool.name, tool]));
  for (const { id, declaration } of declarations) {
    assert.deepEqual(declared.get(declaration.name), plain(declaration), `run node scripts/build-office-sheet-tools.mjs (${id})`);
    const { default: module } = await import(`../${declaration.module}`);
    assert.equal(typeof module.withWorkspace, 'function');
  }
  const names = declarations.map(entry => entry.declaration.name);
  assert.deepEqual(plugin.extensions.jini.page.subpages.spreadsheets.tools, ['sheet_list', ...names]);
  assert.deepEqual(manifest.tools.filter(tool => tool.name.startsWith('sheet_')).map(tool => tool.name).sort(), ['sheet_list', ...names].sort());
});

test('asks for approval before every command that deletes', () => {
  const destructive = declarations.filter(entry => entry.declaration.effect === 'destructive').map(entry => entry.id).sort();
  assert.deepEqual(destructive, ['sheet.delete_columns', 'sheet.delete_rows', 'sheet.delete_sheet', 'sheet.remove_feature', 'sheet.trash']);
  for (const tool of buildSpreadsheetTools({})) {
    if (tool.risk === 'destructive' || tool.risk === 'delete') assert.equal(typeof tool.summarizeApproval, 'function', tool.id);
  }
});

test('runs a bound command on the workbook and names what a delete will remove', async () => {
  const workbooks = createWorkbookPort(createMemoryUnitOfWork().store('spreadsheets'));
  const ref = 'budget';
  await workbooks.create({ ref, title: 'Budget' });
  const host = { workbooks, sheets: {}, resolve: async () => ({ id: '00000000-0000-4000-8000-000000000000', ref, sheet: 'Sheet1' }) };
  const port = bindSpreadsheetTools(buildSpreadsheetTools(host));
  const { default: format } = await import('../tools/sheet-format.mjs');
  const { default: read } = await import('../tools/sheet-read-range.mjs');
  const bound = { spreadsheets: port };
  const saved = await format.withWorkspace(bound).invoke({ input: { revision: 1, range: 'A1', style: { bold: true } } });
  assert.equal(saved.revision, 2);
  const reply = await read.withWorkspace(bound).invoke({ input: { range: 'A1', formatting: true } });
  assert.deepEqual(reply.formatting.cells, [{ cell: 'A1', bold: true }]);
  const { default: remove } = await import('../tools/sheet-delete-rows.mjs');
  assert.deepEqual(await remove.withWorkspace(bound).describeAffectedResources({ input: { sheet: 'Sheet1', rows: '2:3', revision: 2 } }), [
    'Delete these rows and move the rows below them up. A chart that plots only these rows is removed.',
    'Worksheet: Sheet1', 'Rows: 2:3', 'Revision: 2',
  ]);
  const stale = await format.withWorkspace(bound).invoke({ input: { revision: 1, range: 'A1', style: { bold: false } } });
  assert.equal(stale.error.code, 'stale-revision');
});

test('says what to do when the host has not connected spreadsheets or lacks a command', async () => {
  const { default: format } = await import('../tools/sheet-format.mjs');
  assert.equal((await format.invoke({ input: {} })).error.code, 'OFFICE_SHEETS_UNAVAILABLE');
  const missing = await format.withWorkspace({ spreadsheets: bindSpreadsheetTools([]) }).invoke({ input: {} });
  assert.equal(missing.error.message, 'This host does not offer sheet.format.');
});

test('returns safe spreadsheet command errors when host details are private', async () => {
  const { default: format } = await import('../tools/sheet-format.mjs');
  const invoke = async error => format.withWorkspace({
    spreadsheets: { invoke: () => { throw error; } },
  }).invoke({ input: {} });
  const privateMessage = 'Could not open the private workspace path.';
  assert.deepEqual(await invoke(Object.assign(new Error(privateMessage), { code: 'ENOENT' })), {
    error: { code: 'OFFICE_SHEET_COMMAND_FAILED', message: 'The spreadsheet command failed.' },
  });
  for (const code of ['io-failed', 'transaction-failed']) {
    assert.deepEqual(await invoke(Object.assign(new Error(privateMessage), { name: 'OfficeError', code })), {
      error: { code, message: 'The spreadsheet command failed.' },
    });
  }
});
