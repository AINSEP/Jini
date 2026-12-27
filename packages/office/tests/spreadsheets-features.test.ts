import { describe, expect, it, vi } from 'vitest';
import type { ToolRegistry } from '@jini-ai/core';
import { createMemoryUnitOfWork } from '../src/testing.js';
import { sheetFeatures, xlsxExportWarnings } from '../src/spreadsheets/features.js';
import { createWorkbookPort, type WorkbookPort, type WorkbookRow } from '../src/spreadsheets/repository.js';
import { buildSpreadsheetTools, registerSpreadsheetTools, sheetPatchSchema, type SpreadsheetToolHost } from '../src/spreadsheets/tools.js';
import { captureWorkbook, restoreWorkbook, workbookGrid } from '../src/spreadsheets/workbook.js';
import type { SheetPatch } from '../src/spreadsheets/model.js';

const ref = 'features' as Parameters<WorkbookPort['open']>[0]['ref'];

async function seeded() {
  const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'));
  await port.create({ ref, title: 'Budget' });
  let revision = 1;
  const apply = async (patch: SheetPatch) => {
    const next = await port.edit({ ref, expectedRevision: revision, patch: sheetPatchSchema.parse(patch) });
    revision = next.revision;
    return next;
  };
  await apply({ op: 'sheet.set_range', range: 'A1:B4', values: [['Name', 'Total'], ['Cara', 3], ['Ada', 10], ['Bo', { formula: '=B3*2' }]] });
  return { port, apply, revision: () => revision };
}

const features = async (port: WorkbookPort) => {
  const { workbook } = await port.open({ ref });
  const grid = workbookGrid(workbook.grid);
  return sheetFeatures(grid, grid.sheetOrder![0]!);
};

const values = async (port: WorkbookPort, range: string) => (await port.readRange({ ref, range })).values;

describe('spreadsheet add-on data', () => {
  it('keeps rules, notes, comments and links through a capture and a reopen', async () => {
    const { port, apply } = await seeded();
    await apply({ op: 'sheet.add_rule', range: 'A1:B4', rule: { type: 'filter' } });
    await apply({ op: 'sheet.add_rule', range: 'B2:B4', rule: { type: 'conditional', operator: 'greaterThan', value: 5, background: '#ff0000' } });
    await apply({ op: 'sheet.add_rule', range: 'C2:C4', rule: { type: 'checkbox' } });
    await apply({ op: 'sheet.add_rule', range: 'D2', rule: { type: 'dropdown', values: ['Yes', 'No'] } });
    await apply({ op: 'sheet.add_rule', range: 'F1:G3', rule: { type: 'table' } });
    await apply({ op: 'sheet.annotate', cell: 'A2', kind: 'note', text: 'check' });
    await apply({ op: 'sheet.annotate', cell: 'B2', kind: 'comment', text: 'why?' });
    await apply({ op: 'sheet.annotate', cell: 'B2', kind: 'comment', text: 'because' });
    const saved = await apply({ op: 'sheet.annotate', cell: 'A3', kind: 'link', url: 'https://example.com/' });
    const reopened = captureWorkbook(JSON.stringify(restoreWorkbook(saved.workbook, 'Workbook')), 'xlsx');
    const grid = workbookGrid(reopened.grid);
    const data = sheetFeatures(grid, grid.sheetOrder![0]!);
    expect(data.filter?.ref).toMatchObject({ startRow: 0, endRow: 3, endColumn: 1 });
    expect(data.conditional).toHaveLength(1);
    expect(data.validation.map(rule => rule.type)).toEqual(['checkbox', 'list']);
    expect(data.tables[0]!.columns.map(column => column.displayName)).toEqual(['Column 1', 'Column 2']);
    expect(data.notes).toMatchObject([{ row: 1, col: 0, note: 'check' }]);
    expect(data.comments).toMatchObject([{ ref: 'B2', children: [{ text: { dataStream: 'because\r\n' } }] }]);
    expect(data.links).toEqual([{ row: 2, column: 0, url: 'https://example.com/', label: 'Ada' }]);
    expect(await values(port, 'A3')).toEqual([['Ada']]);
    expect(xlsxExportWarnings(reopened.grid)).toEqual(['Checkboxes are exported as TRUE/FALSE drop-down lists.', 'Comment threads are exported as cell notes.']);
  });

  it('moves the data with inserted, deleted and sorted rows', async () => {
    const { port, apply } = await seeded();
    await apply({ op: 'sheet.annotate', cell: 'A3', kind: 'note', text: 'ada' });
    await apply({ op: 'sheet.add_rule', range: 'B2:B4', rule: { type: 'checkbox' } });
    await apply({ op: 'sheet.insert_rows', row: 2, position: 'above', count: 2 });
    expect((await features(port)).notes).toMatchObject([{ row: 4, note: 'ada' }]);
    expect((await features(port)).validation[0]!.ranges[0]).toMatchObject({ startRow: 3, endRow: 5 });
    await apply({ op: 'sheet.delete_rows', sheet: 'Sheet1', rows: '2:3' });
    expect((await features(port)).notes).toMatchObject([{ row: 2, note: 'ada' }]);
    await apply({ op: 'sheet.sort_range', range: 'A1:B3', column: 'A', header: true });
    expect(await values(port, 'A1:A3')).toEqual([['Name'], ['Ada'], ['Cara']]);
    expect((await features(port)).notes).toMatchObject([{ row: 1, note: 'ada' }]);
    await apply({ op: 'sheet.insert_columns', column: 'A', position: 'left' });
    expect((await features(port)).notes).toMatchObject([{ col: 1 }]);
  });

  it('replaces typed values and leaves formulas alone', async () => {
    const { port, apply } = await seeded();
    await apply({ op: 'sheet.replace', find: '3', replace: '7' });
    expect(await values(port, 'B2:B4')).toEqual([[7], [10], [{ formula: '=B3*2', value: null }]]);
    await expect(apply({ op: 'sheet.replace', find: 'missing', replace: '' })).rejects.toMatchObject({ code: 'invalid-range' });
  });

  it('removes only what is there and refuses unsafe input', async () => {
    const { port, apply } = await seeded();
    await apply({ op: 'sheet.annotate', cell: 'A2', kind: 'link', url: 'https://example.com/' });
    await apply({ op: 'sheet.remove_feature', feature: 'link', range: 'A2' });
    expect((await features(port)).links).toEqual([]);
    expect(await values(port, 'A2')).toEqual([['Cara']]);
    await expect(apply({ op: 'sheet.remove_feature', feature: 'note', range: 'A2' })).rejects.toThrow('There is no note there to remove.');
    await expect(apply({ op: 'sheet.annotate', cell: 'A2', kind: 'link', url: 'javascript:alert(1)' })).rejects.toThrow('Links must start with');
    await expect(apply({ op: 'sheet.add_image', cell: 'A1', data: 'https://example.com/a.png' })).rejects.toMatchObject({ code: 'bad-format' });
    await apply({ op: 'sheet.add_image', cell: 'D1', data: 'data:image/png;base64,iVBORw0KGgo=' });
    expect((await features(port)).images).toHaveLength(1);
    await apply({ op: 'sheet.remove_feature', feature: 'image', range: 'D1' });
    expect((await features(port)).images).toEqual([]);
  });

  it('redoes an undone edit until a new edit is made', async () => {
    const { port, apply, revision } = await seeded();
    await apply({ op: 'sheet.set_range', range: 'A2', values: [['Dee']] });
    const undone = await port.undo({ ref, expectedRevision: revision() });
    expect(await values(port, 'A2')).toEqual([['Cara']]);
    const redone = await port.redo!({ ref, expectedRevision: undone.revision });
    expect(await values(port, 'A2')).toEqual([['Dee']]);
    await port.edit({ ref, expectedRevision: redone.revision, patch: { op: 'sheet.set_range', range: 'A2', values: [['Eve']] } });
    await expect(port.redo!({ ref, expectedRevision: redone.revision + 1 })).rejects.toMatchObject({ code: 'invalid-data' });
  });

  it('asks a person before an agent removes add-on data or trashes a spreadsheet', () => {
    const register = vi.fn();
    registerSpreadsheetTools({ register } as unknown as ToolRegistry, {} as SpreadsheetToolHost, { authorize: () => 'allow' });
    for (const id of ['sheet.remove_feature', 'sheet.trash']) {
      const { descriptor } = register.mock.calls.find(([entry]) => entry.descriptor.id === id)![0];
      expect(descriptor).toMatchObject({ requiresConfirmation: true, metadata: { approval: { class: 'delete', confirmation: 'plan' } } });
    }
    expect(register.mock.calls.some(([entry]) => entry.descriptor.id === 'sheet.export')).toBe(false);
  });

  it('offers export only with a host file store and returns the warnings', async () => {
    const { port, apply, revision } = await seeded();
    await apply({ op: 'sheet.add_rule', range: 'C2', rule: { type: 'checkbox' } });
    const workbooks = { ...port, export: async (input: Parameters<WorkbookPort['export']>[0]) =>
      ({ name: 'Budget.xlsx', mimeType: 'x', bytes: new Uint8Array(), warnings: ['kept out'], ...(input && {}) }) };
    const tools = buildSpreadsheetTools({ workbooks, resolve: async () => ({ id: 'x', ref, sheet: 'Sheet1' }),
      exportFile: async (file: { name: string }) => ({ reference: 'LIB:1', name: file.name }) } as unknown as SpreadsheetToolHost);
    const result = await tools.find(tool => tool.id === 'sheet.export')!
      .execute({ revision: revision(), format: 'xlsx' }, { runId: 'r', signal: new AbortController().signal });
    expect(result).toEqual({ reference: 'LIB:1', name: 'Budget.xlsx', warnings: ['kept out'] });
  });
});
