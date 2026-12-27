import { createToolRegistry, type ToolRegistry } from '@jini-ai/core';
import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import { bounds, patchWorkbook, readRange, createSheets, createSpreadsheetLibrary, createWorkbookPort, type WorkbookContent, type WorkbookRef, type WorkbookRow } from '../src/spreadsheets.js';
import type { ArtifactRef } from '../src/export.js';
import type { SourceRef } from '../src/storage.js';
import { createMemoryOffice, createMemoryUnitOfWork } from '../src/testing.js';
import { createNodeSheetCodec, encodeWorkbook } from '../src/spreadsheets/node.js';
import { calculateWorkbook } from '../src/spreadsheets/calculate.js';
import { createWorkbookSqliteAnalysis } from '@jini-ai/office/spreadsheets/sqlite';
import { buildSpreadsheetTools, registerSpreadsheetTools, sheetPatchSchema, type SpreadsheetToolHost } from '../src/spreadsheets/tools.js';
import { diffGrid } from '../src/spreadsheets/grid-diff.js';
import { captureWorkbook, fitTabName, numberFormats, restoreWorkbook, workbookGrid } from '../src/spreadsheets/workbook.js';

const ref = 'spreadsheet-one' as WorkbookRef;
const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
const codec = createNodeSheetCodec(processor);
const sheets = createSheets({ codec, analysis: createWorkbookSqliteAnalysis() });
const csv = (text: string) => new TextEncoder().encode(text);

function fixture() {
  const { store } = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>();
  return createWorkbookPort(store('spreadsheets'), { sheets, calculate: calculateWorkbook, encode: encodeWorkbook(processor) });
}

describe('spreadsheet compatibility', () => {
  it('calculates formulas, keeps the suggested draft across reload, and serializes competing edits', async () => {
    const port = fixture();
    const initial = await port.create({ ref, title: 'Budget' });
    const patch = { op: 'sheet.set_range' as const, range: '$A$1:B1', values: [[4, { formula: '=A1*3' }]] };
    const edit = port.edit({ ref, expectedRevision: initial.revision, patch, suggestion: true });
    const concurrent = port.edit({ ref, expectedRevision: initial.revision, patch });
    const race = await Promise.allSettled([edit, concurrent]);
    expect(race[1]).toMatchObject({ status: 'rejected', reason: { code: 'stale-revision' } });
    const revised = await edit;
    expect(await port.open({ ref })).toMatchObject({ revision: 2, pending: 1, reveal: { sheet: 'Sheet1', range: '$A$1:B1' } });
    expect(await port.readRange({ ref, range: 'B1' })).toEqual({ sheet: 'Sheet1', range: 'B1', values: [[{ formula: '=A1*3', value: 12 }]] });
    const exported = await port.export({ ref, format: 'xlsx', expectedRevision: revised.revision });
    expect(exported).toMatchObject({ name: 'Budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    expect(await codec.open({ format: 'xlsx', bytes: exported.bytes })).toMatchObject([{ name: 'Sheet1', cells: [] }]);
    expect(await port.open({ ref })).toMatchObject({ revision: 2, pending: 1 });
    const accepted = await port.accept({ ref, expectedRevision: revised.revision });
    expect(accepted.pending).toBe(0);
    const undone = await port.undo({ ref, expectedRevision: accepted.revision });
    expect(undone).toMatchObject({ revision: 4, pending: 0, canUndo: false });
    expect((await port.readRange({ ref, range: 'A1:B1' })).values).toEqual([[null, null]]);
  });

  it('preserves grid IDs and number formats and returns coded invalid addresses', () => {
    const grid = JSON.stringify({ sheetOrder: ['stored-id'], sheets: { 'stored-id': { name: 'Data',
      cellData: { 0: { 0: { v: 1, t: 3 }, 1: { v: 3.5, s: 'money' } } } } }, styles: { money: { n: { pattern: '$0.00' } } } });
    const document = captureWorkbook(grid, 'xlsx');
    expect(document.grid).toBe(grid);
    expect(document.worksheets[0]?.cells[0]?.value).toBe(true);
    expect(numberFormats(document).get('Data')).toEqual([{ row: 0, column: 1, pattern: '$0.00' }]);
    for (const range of ['A0', 'A1:B2:C3', 'XFE1', 'B2:A1']) {
      expect(() => bounds(range)).toThrow(expect.objectContaining({ code: 'invalid-range' }));
    }
  });

  it('reopens an original workbook with cached formulas and preserves note, format, merge and hyperlink in a copy', async () => {
    const source = new ExcelJS.Workbook();
    const tab = source.addWorksheet('Data');
    tab.getCell('A1').value = { text: 'Source', hyperlink: 'https://example.com/' };
    tab.getCell('B2').value = 2;
    tab.getCell('B2').numFmt = '0.00';
    tab.getCell('B2').note = 'Original comment';
    tab.getCell('C2').value = { formula: 'B2*2', result: 4 };
    tab.mergeCells('A4:B4');
    const original = new Uint8Array(await source.xlsx.writeBuffer());
    const port = fixture();
    const imported = await port.importFile({ ref, file: { name: 'Data.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: original } });
    expect((await port.readRange({ ref, sheet: 'Data', range: 'C2' })).values).toEqual([[{ formula: '=B2*2', value: 4 }]]);
    const next = await port.edit({ ref, expectedRevision: imported.revision, patch: { op: 'sheet.set_range', range: 'B2', values: [[7]] } });
    const file = await port.export({ ref, format: 'xlsx', expectedRevision: next.revision });
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.load(new Uint8Array(file.bytes).buffer);
    const copied = saved.getWorksheet('Data')!;
    expect(copied.getCell('A1').value).toEqual({ text: 'Source', hyperlink: 'https://example.com/' });
    expect(copied.getCell('B2')).toMatchObject({ value: 7, numFmt: '0.00', note: 'Original comment' });
    expect(copied.getCell('C2').value).toEqual({ formula: 'B2*2', result: 14 });
    expect(copied.getCell('B4').master.address).toBe('A4');
    expect(tab.getCell('B2').value).toBe(2);
  });

  it('retains Library SQL and CSV projections, with BOOL inputs and formula-like text', async () => {
    const source = { bytes: csv('label,active,amount\n"Needs, review",true,2\n=1+2,true,4\nDone,false,6\n'), format: 'csv' as const };
    const signal = new AbortController().signal;
    expect(await sheets.inspect(source)).toMatchObject({ sheet: 'Sheet1', rowCount: 3,
      columns: [{ name: 'label', type: 'VARCHAR' }, { name: 'active', type: 'BOOLEAN' }, { name: 'amount', type: 'DOUBLE' }] });
    const result = await sheets.query({ ...source, signal, sql: 'SELECT label, active, amount FROM sheet WHERE active ORDER BY amount' });
    expect(result).toEqual({ columns: ['label', 'active', 'amount'],
      rows: [['Needs, review', true, 2], ['=1+2', true, 4]], truncated: false });
    expect(new TextDecoder().decode(sheets.encodeResult({ result }))).toBe('label,active,amount\n"Needs, review",true,2\n\'=1+2,true,4\n');
  });

  it('opens a UTF-16 tab-separated CSV export', async () => {
    const source = { bytes: new Uint8Array(Buffer.from('\uFEFFCampaign\tClicks\r\nCafé\t12\r\n', 'utf16le')), format: 'csv' as const };
    expect(await sheets.inspect(source)).toMatchObject({ rowCount: 1,
      columns: [{ name: 'Campaign', type: 'VARCHAR' }, { name: 'Clicks', type: 'DOUBLE' }] });
  });

  it('publishes a detached CSV copy and rejects a result derived from a stale source revision', async () => {
    const { artifacts, sources, sourceWriteback } = createMemoryOffice<string>();
    const sourceRef = 'library-original' as SourceRef;
    const destination = 'library-copy' as ArtifactRef;
    await sources.transact(tx => tx.create(sourceRef, 'amount\n2\n'));
    const library = createSpreadsheetLibrary({
      artifacts,
      destination: () => destination,
      links: () => [],
      async read() {
        const source = (await sources.read(sourceRef))!;
        return { file: { name: 'Budget.csv', mimeType: 'text/csv', bytes: csv(source.row) },
          match: { ref: sourceRef, expectedRevision: source.revision } };
      },
      project: ref => artifacts.get(ref),
    }, sheets);
    const old = await library.load('library-original', {});
    await sourceWriteback.writeback({ ref: sourceRef, expectedRevision: 1, content: 'amount\n3\n' });
    await expect(library.saveResult({ name: 'Query.csv', bytes: csv('amount\n2\n'), match: old.match }, {}))
      .rejects.toMatchObject({ code: 'stale-revision' });
    await expect(artifacts.get(destination)).resolves.toBeUndefined();
    await expect(library.saveCopy('library-original', [{ sheet: 'Sheet1', row: 1, column: 0, value: 7 }], {}))
      .resolves.toMatchObject({ name: 'Budget (copy).csv' });
    expect(new TextDecoder().decode(await artifacts.read(destination))).toBe('amount\n7\n');
    expect((await sources.read(sourceRef))?.row).toBe('amount\n3\n');
  });

  it('refuses a write a merge would hide and appends below the merge', async () => {
    const port = fixture();
    let book = await port.create({ ref, title: 'Budget' });
    const apply = async (patch: Parameters<typeof port.edit>[0]['patch']) => {
      book = await port.edit({ ref, expectedRevision: book.revision, patch });
    };
    await apply({ op: 'sheet.set_range', sheet: 'Sheet1', range: 'A1', values: [['Title']] });
    await apply({ op: 'sheet.format', sheet: 'Sheet1', range: 'A1:B2', merge: true });
    await expect(apply({ op: 'sheet.set_range', sheet: 'Sheet1', range: 'B2', values: [[1]] }))
      .rejects.toThrow('A1:B2 is merged and would hide B2');
    await apply({ op: 'sheet.add_rows', sheet: 'Sheet1', values: [['Next', 2]] });
    expect(book.workbook.worksheets[0]!.cells).toContainEqual(expect.objectContaining({ row: 2, column: 1, value: 2 }));
  });

  it('styles, merges and freezes cells and renames, moves and deletes tabs with their formulas', async () => {
    const port = fixture();
    let book = await port.create({ ref, title: 'Budget' });
    const apply = async (patch: Parameters<typeof port.edit>[0]['patch']) => {
      book = await port.edit({ ref, expectedRevision: book.revision, patch });
      return JSON.parse(book.workbook.grid ?? '{}');
    };
    await apply({ op: 'sheet.add_sheet', name: 'Totals' });
    await apply({ op: 'sheet.set_range', sheet: 'Totals', range: 'A1', values: [[{ formula: '=Sheet1!A1+1' }]] });
    let grid = await apply({ op: 'sheet.format', sheet: 'Sheet1', range: 'A2:B2', style: { bold: true }, merge: true,
      columnWidth: 160, hideRows: true, freeze: { rows: 1, columns: 0 } });
    const tab = grid.sheets[grid.sheetOrder[0]];
    expect(tab.cellData[1][1].s).toEqual({ bl: 1 });
    expect(tab.mergeData).toEqual([{ startRow: 1, startColumn: 0, endRow: 1, endColumn: 1 }]);
    expect(tab.columnData[1]).toEqual({ w: 160 });
    expect(tab.rowData[1]).toEqual({ hd: 1 });
    expect(tab.freeze).toEqual({ ySplit: 1, xSplit: 0, startRow: 1, startColumn: -1 });

    await expect(apply({ op: 'sheet.manage_sheet', action: 'delete', sheet: 'Sheet1' })).rejects.toMatchObject({ code: 'invalid-range' });
    grid = await apply({ op: 'sheet.manage_sheet', action: 'rename', sheet: 'Sheet1', name: "Bob's Q1" });
    expect(grid.sheets[grid.sheetOrder[1]].cellData[0][0].f).toBe("='Bob''s Q1'!A1+1");
    await apply({ op: 'sheet.manage_sheet', action: 'move', sheet: 'Totals', position: 0 });
    expect(book.workbook.worksheets.map(sheet => sheet.name)).toEqual(['Totals', "Bob's Q1"]);
    await apply({ op: 'sheet.manage_sheet', action: 'delete', sheet: 'Totals' });
    expect(book.workbook.worksheets.map(sheet => sheet.name)).toEqual(["Bob's Q1"]);
  });

  it('deletes rows and moves formulas, charts, merged cells and frozen rows with them', async () => {
    const port = fixture();
    let book = await port.create({ ref, title: 'Budget' });
    const apply = async (patch: Parameters<typeof port.edit>[0]['patch']) => {
      book = await port.edit({ ref, expectedRevision: book.revision, patch });
      return JSON.parse(book.workbook.grid ?? '{}');
    };
    await apply({ op: 'sheet.set_range', sheet: 'Sheet1', range: 'A1',
      values: [['Old', 1], ['Ada', 2], ['Bo', 3], ['Total', { formula: '=SUM(B1:B3)' }]] });
    await apply({ op: 'sheet.add_chart', range: 'A2:B3', title: 'Kept', style: 'bar' });
    await apply({ op: 'sheet.add_chart', range: 'A1:B1', title: 'Gone', style: 'bar' });
    await apply({ op: 'sheet.format', sheet: 'Sheet1', range: 'C1:C3', merge: true, freeze: { rows: 2, columns: 0 } });
    const grid = await apply({ op: 'sheet.delete_rows', sheet: 'Sheet1', rows: '1:1' });

    expect((await port.readRange({ ref, range: 'B1:B3' })).values).toEqual([[2], [3], [{ formula: '=SUM(B1:B2)', value: 5 }]]);
    expect(book.charts).toEqual([{ sheet: 'Sheet1', range: 'A1:B2', title: 'Kept', style: 'bar' }]);
    const tab = grid.sheets[grid.sheetOrder[0]];
    expect(tab.mergeData).toEqual([{ startRow: 0, startColumn: 2, endRow: 1, endColumn: 2 }]);
    expect(tab.freeze).toMatchObject({ ySplit: 1, startRow: 1 });
  });

  it('deletes columns, following references from other sheets and dropping a chart that loses a column', async () => {
    const port = fixture();
    let book = await port.create({ ref, title: 'Budget' });
    const apply = async (patch: Parameters<typeof port.edit>[0]['patch']) => {
      book = await port.edit({ ref, expectedRevision: book.revision, patch });
    };
    await apply({ op: 'sheet.set_range', sheet: 'Sheet1', range: 'A1', values: [['note', 'Ada', 2]] });
    await apply({ op: 'sheet.add_sheet', name: 'Totals' });
    await apply({ op: 'sheet.set_range', sheet: 'Totals', range: 'A1', values: [[{ formula: '=Sheet1!$C$1*2&"C1"' }]] });
    await apply({ op: 'sheet.add_chart', range: 'B1:C1', title: 'Moved', style: 'bar' });
    await apply({ op: 'sheet.delete_columns', sheet: 'Sheet1', columns: 'A:A' });
    expect(book.workbook.worksheets[1]!.cells[0]!.formula).toBe('=Sheet1!$B$1*2&"C1"');
    expect(book.charts[0]!.range).toBe('A1:B1');

    await expect(apply({ op: 'sheet.delete_columns', sheet: 'Sheet1', columns: 'B:B' })).rejects.toMatchObject({ code: 'invalid-range' });
    await apply({ op: 'sheet.set_range', sheet: 'Totals', range: 'A1', values: [[null]] });
    await apply({ op: 'sheet.delete_columns', sheet: 'Sheet1', columns: 'B:B' });
    expect(book.charts).toEqual([]);
  });

  it('gives filled-down cells their own formula before deleting rows', async () => {
    const port = fixture();
    const created = await port.create({ ref, title: 'Budget' });
    const grid = JSON.stringify({ sheetOrder: ['a'], sheets: { a: { name: 'Sheet1', cellData: {
      1: { 0: { v: 4 }, 1: { f: '=A2*2', si: 'fill', v: 8 } },
      2: { 0: { v: 5 }, 1: { si: 'fill', v: 10 } },
    } } } });
    const captured = await port.edit({ ref, expectedRevision: created.revision, patch: { op: 'sheet.capture', grid } });
    await port.edit({ ref, expectedRevision: captured.revision, patch: { op: 'sheet.delete_rows', rows: '1:1' } });
    expect((await port.readRange({ ref, range: 'B1:B2' })).values).toEqual([
      [{ formula: '=A1*2', value: 8 }], [{ formula: '=A2*2', value: 10 }],
    ]);
  });

  it('asks a person before an agent deletes rows or columns', () => {
    const register = vi.fn();
    registerSpreadsheetTools({ register } as unknown as ToolRegistry, {} as SpreadsheetToolHost, { authorize: () => 'allow' });
    for (const [id, title] of [['sheet.delete_rows', 'Delete rows'], ['sheet.delete_columns', 'Delete columns']]) {
      const { descriptor } = register.mock.calls.find(([entry]) => entry.descriptor.id === id)![0];
      expect(descriptor).toMatchObject({ requiresConfirmation: true, metadata: { title, approval: { class: 'delete' } } });
      expect(descriptor.inputSchema.required).toContain('sheet');
    }
  });

  it('asks a person before an agent deletes a worksheet tab', () => {
    const register = vi.fn();
    registerSpreadsheetTools({ register } as unknown as ToolRegistry, {} as SpreadsheetToolHost, { authorize: () => 'allow' });
    const registered = (id: string) => register.mock.calls.find(([entry]) => entry.descriptor.id === id)![0];
    expect(registered('sheet.delete_sheet').descriptor).toMatchObject({
      readOnly: false, requiresConfirmation: true, metadata: { approval: { class: 'delete', confirmation: 'plan' } },
    });
    expect(registered('sheet.manage_sheet').descriptor.requiresConfirmation).toBeUndefined();
    expect(registered('sheet.manage_sheet').descriptor.inputSchema.properties.action.enum).toEqual(['rename', 'move', 'duplicate', 'hide', 'show', 'color']);
  });

  function registeredEdit(workbooks: ReturnType<typeof fixture>, id: string) {
    const register = vi.fn();
    const resolve: SpreadsheetToolHost['resolve'] = async () => ({ id: '00000000-0000-4000-8000-000000000000', ref });
    registerSpreadsheetTools({ register } as unknown as ToolRegistry, { workbooks, sheets, resolve } as SpreadsheetToolHost,
      { authorize: () => 'allow' });
    const [{ handler }] = register.mock.calls.find(([entry]) => entry.descriptor.id === id)!;
    return (input: unknown) => handler({ input, run: { id: 'spreadsheet-test' }, signal: new AbortController().signal });
  }

  it('adds a tab when a saved tab already owns its generated id', async () => {
    const workbooks = fixture();
    const original = { id: 'sheet-1-New', name: 'Saved', cellData: { 0: { 0: { v: 'kept' } } } };
    await workbooks.create({ ref, title: 'Budget', workbook: captureWorkbook(JSON.stringify({
      sheetOrder: [original.id], sheets: { [original.id]: original },
    }), 'xlsx') });
    await registeredEdit(workbooks, 'sheet.add_sheet')({ revision: 1, name: 'New' });
    const snapshot = await workbooks.open({ ref });
    const restored = restoreWorkbook(snapshot.workbook, 'Budget');
    expect(restored.sheetOrder).toHaveLength(2);
    const [savedId, newId] = restored.sheetOrder!;
    expect(savedId).toBe(original.id);
    expect(newId).not.toBe(savedId);
    expect(restored.sheets![savedId!]).toMatchObject(original);
    expect(restored.sheets![newId!]).toMatchObject({ id: newId, name: 'New', cellData: {} });
  });

  it('refuses a merge that would hide an explicit empty string', async () => {
    const workbooks = fixture();
    await workbooks.create({ ref, title: 'Budget' });
    await workbooks.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.set_range', range: 'A1:B1', values: [['Label', '']] } });
    await expect(registeredEdit(workbooks, 'sheet.format')({ revision: 2, range: 'A1:B1', merge: true }))
      .rejects.toMatchObject({ code: 'invalid-range', message: 'Merging would hide data. Keep values only in the top-left cell.' });
    expect(await workbooks.open({ ref })).toMatchObject({ revision: 2 });
    expect(await workbooks.readRange({ ref, range: 'A1:B1' })).toMatchObject({ values: [['Label', '']] });
  });

  it('exposes the frozen IDs and applies a saved edit to the active selection', async () => {
    const workbooks = fixture();
    await workbooks.create({ ref, title: 'Budget' });
    const resolve: SpreadsheetToolHost['resolve'] = async () => ({ id: '00000000-0000-4000-8000-000000000000', ref, sheet: 'Sheet1', range: 'B2' });
    const host = { workbooks, sheets, resolve } as SpreadsheetToolHost;
    const tools = buildSpreadsheetTools(host);
    const registry = createToolRegistry({});
    registerSpreadsheetTools(registry, host, { authorize: () => 'allow' });
    expect(registry.list({}).map(tool => tool.id).sort()).toEqual(
      tools.filter(tool => !tool.uiOnly).map(tool => tool.id).sort(),
    );
    expect(tools.map(tool => tool.id).sort()).toEqual([
      'sheet.add_chart', 'sheet.add_rows', 'sheet.add_sheet', 'sheet.create', 'sheet.delete_columns', 'sheet.delete_rows',
      'sheet.delete_sheet', 'sheet.duplicate', 'sheet.format',
      'sheet.inspect', 'sheet.list', 'sheet.listLocal', 'sheet.manage_sheet', 'sheet.open', 'sheet.openLocal', 'sheet.query', 'sheet.read_range',
      'sheet.recalc', 'sheet.rename', 'sheet.saveResult', 'sheet.setRange', 'sheet.set_range', 'sheet.trash', 'sheet.undo',
      'sheet.add_image', 'sheet.add_rule', 'sheet.annotate', 'sheet.find', 'sheet.insert_columns', 'sheet.insert_rows', 'sheet.redo',
      'sheet.remove_feature', 'sheet.replace', 'sheet.sort_range', 'sheet.copy_range', 'sheet.fill', 'sheet.update_chart',
    ].sort());
    const caller = { runId: 'spreadsheet-test', signal: new AbortController().signal };
    const edit = tools.find(tool => tool.id === 'sheet.set_range')!;
    expect(await edit.execute({ revision: 1, values: [[18]] }, caller)).toMatchObject({ revision: 2, pending: 0, undoable: true });
    const read = tools.find(tool => tool.id === 'sheet.read_range')!;
    expect(await read.execute({}, caller)).toMatchObject({ sheet: 'Sheet1', range: 'B2', values: [[18]] });
  });
});

function formulaAcrossTabs(formula: string): WorkbookContent {
  return { kind: 'Spreadsheet', charts: [], workbook: { format: 'xlsx', worksheets: [
    { name: 'Budget', rows: 5, columns: 5, cells: [{ row: 4, column: 4, value: 9 }] },
    { name: 'Report', rows: 1, columns: 1, cells: [{ row: 0, column: 0, value: null, formula }] },
  ] } };
}

it.each([
  { patch: { op: 'sheet.delete_rows', sheet: 'Budget', rows: '1:1' } as const, local: 'E4' },
  { patch: { op: 'sheet.delete_columns', sheet: 'Budget', columns: 'A:A' } as const, local: 'D5' },
])('keeps external workbook references unchanged during $patch.op', async ({ patch, local }) => {
  const external = "[Book.xlsx]Budget!E5+'[Other Book.xlsx]Budget'!E5";
  const content = formulaAcrossTabs(`=${external}+Budget!E5`);
  const next = await patchWorkbook(content, patch);
  expect(readRange(next, 'Report', 'A1').values).toEqual([[{ value: null, formula: `=${external}+Budget!${local}` }]]);
});

it('renames local references while preserving external workbook qualifiers and formula strings', async () => {
  const external = "[Book.xlsx]Budget!E5+'[Other Book.xlsx]Budget'!E5+[Book.xlsx]Start:Budget!E5";
  const literal = '"Budget!E5"';
  const content = formulaAcrossTabs(`=SUM(${external}+Budget!E5+'BUDGET'!E5,${literal})`);
  const next = await patchWorkbook(content, { op: 'sheet.manage_sheet', action: 'rename', sheet: 'Budget', name: "Next year's budget" });
  expect(readRange(next, 'Report', 'A1').values).toEqual([[{
    value: null, formula: `=SUM(${external}+'Next year''s budget'!E5+'Next year''s budget'!E5,${literal})`,
  }]]);
});
it('shrinks a range with the same sheet qualifier on both endpoints', async () => {
  const content = formulaAcrossTabs('=SUM(Budget!A1:Budget!A5)');
  const next = await patchWorkbook(content, { op: 'sheet.delete_rows', sheet: 'Budget', rows: '1:1' });
  expect(readRange(next, 'Report', 'A1').values).toEqual([[{ value: null, formula: '=SUM(Budget!A1:Budget!A4)' }]]);
});

function ownedWorkbook(): WorkbookContent {
  return { kind: 'Spreadsheet', charts: [], workbook: { format: 'xlsx', worksheets: [
    { name: 'Data', rows: 1, columns: 1, cells: [{ row: 0, column: 0, value: 4 }] },
  ] } };
}

it('patches a copy by default and edits caller-owned content with inPlace', async () => {
  const content = ownedWorkbook();
  const edit = { op: 'sheet.set_range' as const, range: 'A1', values: [[9]] };
  const copy = await patchWorkbook(content, edit);
  expect(copy).not.toBe(content);
  expect(content).toEqual(ownedWorkbook());
  expect(copy.workbook.worksheets[0]!.cells).toEqual([{ row: 0, column: 0, value: 9 }]);
  const originalTab = content.workbook.worksheets[0];
  expect(await patchWorkbook(content, edit, { inPlace: true })).toBe(content);
  expect(content.workbook.worksheets[0]).toBe(originalTab);
  expect(content).toEqual(copy);
});

it('appends a large batch directly to the caller-owned sparse cell array', async () => {
  const content = ownedWorkbook();
  const [tab] = content.workbook.worksheets;
  const cells = tab!.cells;
  const first = cells[0];
  const count = 150_000;
  const values = Array.from({ length: count }, (_, index) => [index]);
  const next = await patchWorkbook(content, { op: 'sheet.add_rows', values: [...values, [{ formula: '=A1+1' }, null]] },
    { inPlace: true });
  expect(next).toBe(content);
  expect(tab!.cells).toBe(cells);
  expect(cells[0]).toBe(first);
  expect(cells).toHaveLength(count + 2);
  expect(cells.at(-2)).toEqual({ row: count, column: 0, value: count - 1 });
  expect(cells.at(-1)).toEqual({ row: count + 1, column: 0, value: null, formula: '=A1+1' });
  expect(tab).toMatchObject({ rows: count + 2, columns: 2 });
});

it('validates the entire append destination before growing it in place', async () => {
  const content = ownedWorkbook();
  content.workbook.worksheets[0]!.rows = 1_048_575;
  const original = structuredClone(content);
  await expect(patchWorkbook(content, { op: 'sheet.add_rows', values: [[1], [2]] }, { inPlace: true }))
    .rejects.toMatchObject({ code: 'invalid-range' });
  expect(content).toEqual(original);
});

it('validates every sheet edit before writing to caller-owned content', async () => {
  const content = ownedWorkbook();
  await expect(patchWorkbook(content, { op: 'sheet.edit', edits: [
    { sheet: 'Data', row: 0, column: 0, value: 9 }, { sheet: 'Missing', row: 0, column: 0, value: 8 },
  ] }, { inPlace: true })).rejects.toMatchObject({ code: 'invalid-range' });
  expect(content).toEqual(ownedWorkbook());
});

it('keeps an in-place edit if the calculation adapter later rejects', async () => {
  const content = ownedWorkbook();
  const failure = new Error('Calculation failed');
  await expect(patchWorkbook(content, { op: 'sheet.set_range', range: 'A1', values: [[9]] },
    { inPlace: true, calculate: async () => { throw failure; } })).rejects.toBe(failure);
  expect(content.workbook.worksheets[0]!.cells).toEqual([{ row: 0, column: 0, value: 9 }]);
});

it.each([
  { patch: { op: 'sheet.delete_rows', sheet: 'Data', rows: '2:2' } as const, removed: '$A$2', partial: 'A1:A3', kept: 'A1:A2' },
  { patch: { op: 'sheet.delete_columns', sheet: 'Data', columns: 'B:B' } as const, removed: '$B$1', partial: 'A1:C1', kept: 'A1:B1' },
])('makes $patch.op with broken references an explicit host opt-in', async ({ patch, removed, partial, kept }) => {
  const create = async (allowBrokenReferences: boolean | undefined) => {
    const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
    const port = createWorkbookPort(store, { allowBrokenReferences });
    await port.create({ ref, title: 'Budget', workbook: { format: 'xlsx', worksheets: [
      { name: 'Data', rows: 3, columns: 3, cells: [{ row: 0, column: 0, value: 4 }] },
      { name: 'Report', rows: 1, columns: 1, cells: [
        { row: 0, column: 0, value: 17, formula: `=IFERROR(Data!${removed},SUM(Data!${partial}))` },
      ] },
    ] } });
    return port;
  };
  const input = { ref, expectedRevision: 1, patch };
  const defaults = await create(undefined);
  await expect(defaults.edit(input)).rejects.toMatchObject({ code: 'invalid-range' });
  expect(await defaults.open({ ref })).toMatchObject({ revision: 1 });
  expect(await defaults.readRange({ ref, sheet: 'Report', range: 'A1' })).toMatchObject({
    values: [[{ value: 17, formula: `=IFERROR(Data!${removed},SUM(Data!${partial}))` }]],
  });
  const optedIn = await create(true);
  expect(await optedIn.edit(input)).toMatchObject({ revision: 2 });
  expect(await optedIn.readRange({ ref, sheet: 'Report', range: 'A1' })).toMatchObject({
    values: [[{ value: null, formula: `=IFERROR(#REF!,SUM(Data!${kept}))` }]],
  });
});

it('appends only rows whose key columns are new, and adds nothing when the batch is sent again', async () => {
  const workbooks = fixture();
  await workbooks.create({ ref, title: 'Budget' });
  const resolve: SpreadsheetToolHost['resolve'] = async () => ({ id: '00000000-0000-4000-8000-000000000000', ref, sheet: 'Sheet1' });
  const add = buildSpreadsheetTools({ workbooks, sheets, resolve } as SpreadsheetToolHost).find(tool => tool.id === 'sheet.add_rows')!;
  const caller = { runId: 'spreadsheet-test', signal: new AbortController().signal };
  await add.execute({ revision: 1, values: [['Ada ', 1, 'kept']] }, caller);
  const values = [['Ada', 1, 'other'], ['Ada', 2, 'new'], [' Ada', 2, 'repeat']];
  expect(await add.execute({ revision: 2, values, keyColumns: ['A', 'B'] }, caller)).toMatchObject({ revision: 3, skippedRows: [1, 3], skippedCount: 2 });
  expect(await add.execute({ revision: 3, values, keyColumns: ['A', 'B'] }, caller)).toMatchObject({ revision: 3, skippedRows: [1, 2, 3], skippedCount: 3 });
  await expect(add.execute({ revision: 3, values: [['Sam', 1], ['', 2]], keyColumns: ['A'] }, caller))
    .rejects.toMatchObject({ code: 'invalid-data', message: 'Row 2 needs a plain value in every key column.' });
  expect((await workbooks.open({ ref })).workbook.worksheets[0]!.rows).toBe(2);
});

it('runs Office queries beyond the previous SQL and result row caps and reports host overrides', async () => {
  const analysis = createWorkbookSqliteAnalysis();
  const bytes = new TextEncoder().encode('value\n1\n');
  const query = { format: 'csv' as const, bytes, sql: `WITH RECURSIVE n(value) AS (SELECT 0 UNION ALL SELECT value + 1 FROM n WHERE value < 10000) SELECT value FROM n /* ${'a'.repeat(8000)} */`,
    signal: new AbortController().signal };
  const unrestricted = createSheets({ codec, analysis });
  const limited = createSheets({ codec, analysis, sheetLimits: { queryRows: 10, saveRows: 20, sqlChars: 9_000 } });
  await expect(unrestricted.query(query)).resolves.toMatchObject({ rows: Array.from({ length: 10001 }, (_, index) => [index]), truncated: false });
  await expect(limited.query(query)).rejects.toMatchObject({
    code: 'invalid-range', message: 'The spreadsheet exceeds the query result rows limit (10). Add a SQL LIMIT or filter the results.',
  });
  await expect(limited.query(query, { save: true })).rejects.toMatchObject({
    code: 'invalid-range', message: 'The spreadsheet exceeds the saved query rows limit (20). Add a SQL LIMIT or filter the results.',
  });
  await expect(limited.query({ ...query, sql: query.sql + ' '.repeat(1000) })).rejects.toMatchObject({
    code: 'invalid-range', message: 'The spreadsheet exceeds the SQL characters limit (9000). Shorten the query.',
  });
});

it('saves a style-only edit on a workbook larger than a capture and refuses a stale revision', async () => {
  const worksheets = [{
    name: 'Data', rows: 225, columns: 1,
    cells: Array.from({ length: 225 }, (_, row) => ({ row, column: 0, value: 'a'.repeat(30_000) })),
  }];
  const workbook = { format: 'xlsx' as const, worksheets };
  const port = fixture();
  const initial = await port.create({ ref, title: 'Data', workbook });
  const before = restoreWorkbook(workbook, 'Data');
  const after = structuredClone(before);
  after.sheets!['sheet-0']!.cellData![0]![0]!.s = { bl: 1 };
  const grid = JSON.stringify(after);
  expect(sheetPatchSchema.safeParse({ op: 'sheet.capture', grid }).success).toBe(false);
  const delta = diffGrid(before, after, [])!;
  expect(delta.tabs[0]?.cells).toEqual([{ row: 0, column: 0, style: '{"bl":1}' }]);
  expect(sheetPatchSchema.safeParse(delta).success).toBe(true);
  const saved = await port.edit({ ref, expectedRevision: initial.revision, patch: delta });
  const savedGrid = workbookGrid(saved.workbook.grid);
  const savedStyle = savedGrid.sheets!['sheet-0']!.cellData![0]![0]!.s;
  expect(typeof savedStyle).toBe('string');
  expect(savedGrid.styles?.[String(savedStyle)]).toEqual({ bl: 1 });
  expect(saved.workbook.worksheets).toEqual(worksheets);
  expect(Buffer.byteLength(saved.workbook.grid!)).toBeLessThanOrEqual(6_000_000);
  await expect(port.edit({ ref, expectedRevision: initial.revision, patch: delta })).rejects.toMatchObject({ code: 'stale-revision' });
});

describe('saving rows and columns changed in the grid', () => {
  const column = (values: (number | string)[]) => values.map((value, row) => ({ row, column: 0, value }));
  async function opened(cells: { row: number; column: number; value: string | number; formula?: string }[]) {
    const workbook = { format: 'xlsx' as const, worksheets: [{ name: 'Data', rows: 3, columns: 2, cells }] };
    const port = fixture();
    await port.create({ ref, title: 'Data', workbook });
    return { port, before: restoreWorkbook(workbook, 'Data') };
  }
  const insertAtTop = (sheet: string) => ({ sheet, axis: 'row' as const, action: 'insert' as const, from: 0, to: 0 });

  it('saves a renamed tab with inserted rows and keeps its chart', async () => {
    const { port, before } = await opened(column([1, 2, 3]));
    const charted = await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.add_chart', style: 'bar', title: 'Values', range: 'A1:B3' } });
    const after = structuredClone(before);
    const tab = after.sheets!['sheet-0']!;
    tab.name = 'Renamed';
    tab.cellData = { 1: tab.cellData![0]!, 2: tab.cellData![1]!, 3: tab.cellData![2]! };
    const spans = [insertAtTop('Renamed')];
    expect(diffGrid(before, after, spans)).toBeUndefined();
    const saved = await port.edit({ ref, expectedRevision: charted.revision, patch: { op: 'sheet.capture', grid: JSON.stringify(after), spans } });
    expect(saved.workbook.worksheets[0]).toMatchObject({ name: 'Renamed', rows: 4 });
    expect(saved.charts).toMatchObject([{ sheet: 'Renamed', range: 'A2:B4' }]);
  });

  it('saves a merge and an unmerge without the ids the grid adds to a range', async () => {
    const { before } = await opened(column([1, 2, 3]));
    const after = structuredClone(before);
    const range = { startRow: 0, startColumn: 0, endRow: 1, endColumn: 1 };
    after.sheets!['sheet-0']!.mergeData = [{ ...range, rangeType: 0, unitId: 'book', sheetId: 'sheet-0' }];
    const merged = diffGrid(before, after, [])!;
    expect(merged.tabs[0]!.merges).toEqual({ add: [range], remove: [] });
    expect(sheetPatchSchema.safeParse(merged).success).toBe(true);
    const unmerged = diffGrid(after, before, [])!;
    expect(unmerged.tabs[0]!.merges).toEqual({ add: [], remove: [range] });
    expect(sheetPatchSchema.safeParse(unmerged).success).toBe(true);
  });

  it.each(['Sales ', 'Sales / Returns and every other line of this year'])('saves an edit and a new row on the existing tab %j', async (name) => {
    const { port, before } = await opened(column([1]));
    const named = structuredClone(before);
    named.sheets!['sheet-0']!.name = name;
    const renamed = await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: JSON.stringify(named) } });
    const after = structuredClone(named);
    const tab = after.sheets!['sheet-0']!;
    tab.cellData = { 1: { 0: { v: 2 } } };
    const patch = sheetPatchSchema.parse(diffGrid(named, after, [insertAtTop(name)]));
    const saved = await port.edit({ ref, expectedRevision: renamed.revision, patch });
    expect(saved.workbook.worksheets[0]!.name).toBe(name);
    expect(saved.workbook.worksheets[0]!.cells).toContainEqual(expect.objectContaining({ row: 1, column: 0, value: 2 }));
  });

  it('saves a new tab with inserted rows', async () => {
    const { port, before } = await opened(column([1]));
    const after = structuredClone(before);
    after.sheets!['sheet-new'] = { id: 'sheet-new', name: 'Extra', cellData: { 1: { 0: { v: 'x' } } } };
    after.sheetOrder!.push('sheet-new');
    const spans = [insertAtTop('Extra')];
    expect(diffGrid(before, after, spans)).toBeUndefined();
    const saved = await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: JSON.stringify(after), spans } });
    expect(saved.workbook.worksheets.map(({ name }) => name)).toEqual(['Data', 'Extra']);
  });

  it('saves deleted rows that a formula depends on, though the delete command still refuses them', async () => {
    const { port, before } = await opened([...column([1, 2, 3]), { row: 0, column: 1, value: 3, formula: '=A3' }]);
    await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.delete_rows', rows: '3:3' } }))
      .rejects.toMatchObject({ code: 'invalid-range' });
    const after = structuredClone(before);
    const tab = after.sheets!['sheet-0']!;
    delete tab.cellData![2];
    tab.cellData![0]![1] = { f: '=#REF!' };
    const spans = [{ sheet: 'Data', axis: 'row' as const, action: 'delete' as const, from: 2, to: 2 }];
    expect(diffGrid(before, after, spans)).toBeUndefined();
    const saved = await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: JSON.stringify(after), spans } });
    expect(saved.workbook.worksheets[0]).toMatchObject({ rows: 2 });
  });
});

it('fits a tab name typed in the grid to what a saved workbook accepts, without doubling a tab', () => {
  expect(fitTabName('Sales ', ['Data'])).toBe('Sales');
  expect(fitTabName('Sales ', ['sales', 'Sales 2'])).toBe('Sales 3');
  expect(fitTabName('Q1/Q2: [draft]', [])).toBe('Q1 Q2   draft');
  expect(fitTabName('x'.repeat(40), ['x'.repeat(31)])).toBe(`${'x'.repeat(29)} 2`);
  expect(fitTabName('///', [])).toBe('Sheet');
});

it('enforces tab, chart, and range-read limits without advancing a refused edit', async () => {
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const port = createWorkbookPort(store, { sheetLimits: { tabs: 1, charts: 1, chartRows: 2, readCells: 2 } });
  await port.create({ ref, title: 'Data' });
  await expect(port.readRange({ ref, range: 'A1:B2' })).rejects.toThrow(/cells per read/u);
  await expect(port.readRange({ ref, range: 'A1:B1' })).resolves.toMatchObject({ values: [[null, null]] });
  await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.add_sheet', name: 'Other' } })).rejects.toThrow(/worksheet tabs/u);
  const chart = { op: 'sheet.add_chart' as const, title: 'Values', style: 'line' as const, range: 'A1:B2' };
  await expect(port.edit({ ref, expectedRevision: 1, patch: { ...chart, range: 'A1:B3' } })).rejects.toThrow(/rows per chart/u);
  await expect(port.edit({ ref, expectedRevision: 1, patch: chart })).resolves.toMatchObject({ revision: 2 });
  await expect(port.edit({ ref, expectedRevision: 2, patch: chart })).rejects.toThrow(/charts per workbook/u);
  await expect(port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.update_chart', chart: 1, range: 'A1:B3' } })).rejects.toThrow(/rows per chart/u);
  await expect(port.open({ ref })).resolves.toMatchObject({ revision: 2, charts: [expect.objectContaining({ range: 'A1:B2' })] });
});

it('checks UTF-8 grid bytes for a screen save and the generated grid for an assistant edit', async () => {
  const grid = JSON.stringify({ sheetOrder: ['a'], sheets: { a: { name: 'Sheet1', cellData: { 0: { 0: { v: '€' } } } } } });
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const port = createWorkbookPort(store, { sheetLimits: { gridBytes: grid.length } });
  await port.create({ ref, title: 'Data' });
  await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid } })).rejects.toThrow(/grid size in bytes/u);
  await expect(port.edit({ ref, expectedRevision: 1, suggestion: true,
    patch: { op: 'sheet.format', range: 'A1:Z60', style: { bold: true } } })).rejects.toThrow(/grid size in bytes/u);
  await expect(port.open({ ref })).resolves.toMatchObject({ revision: 1, pending: 0 });
});

it('refuses a native capture with a value or formula in a covered cell', async () => {
  const port = fixture();
  await port.create({ ref, title: 'Data' });
  const form = (cell: { v?: number; f?: string }) => JSON.stringify({ sheetOrder: ['a'], sheets: { a: {
    name: 'Sheet1', cellData: { 0: { 0: { v: 1 }, 1: cell } },
    mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 1 }],
  } } });
  for (const cell of [{ v: 0 }, { f: '=1' }]) {
    await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: form(cell) } }))
      .rejects.toThrow(/would hide B1/u);
  }
  await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: form({}) } }))
    .resolves.toMatchObject({ revision: 2 });
});
