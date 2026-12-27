import { describe, expect, it } from 'vitest';
import { createMemoryUnitOfWork } from '../src/testing.js';
import { sheetFeatures } from '../src/spreadsheets/features.js';
import { createWorkbookPort, type WorkbookPort, type WorkbookRow } from '../src/spreadsheets/repository.js';
import { sheetPatchSchema } from '../src/spreadsheets/tools.js';
import { calculateWorkbook } from '../src/spreadsheets/calculate.js';
import { describeFormatting, describeTab } from '../src/spreadsheets/formatting.js';
import { workbookGrid } from '../src/spreadsheets/workbook.js';
import type { SheetPatch } from '../src/spreadsheets/model.js';

const ref = 'arrange' as Parameters<WorkbookPort['open']>[0]['ref'];

async function seeded() {
  const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'),
    { calculate: calculateWorkbook });
  await port.create({ ref, title: 'Budget' });
  let revision = 1;
  const apply = async (patch: SheetPatch) => {
    const next = await port.edit({ ref, expectedRevision: revision, patch: sheetPatchSchema.parse(patch) });
    revision = next.revision;
    return next;
  };
  await apply({ op: 'sheet.set_range', range: 'A1:C4', values: [
    ['Name', 'Q1', 'Q2'], ['Cara', 3, { formula: '=B2*2' }], ['Ada', 10, { formula: '=B3*2' }], ['Bo', 3, { formula: '=B4*2' }]] });
  const values = async (range: string, sheet?: string) => (await port.readRange({ ref, range, ...(sheet && { sheet }) })).values;
  const grid = async () => workbookGrid((await port.open({ ref })).workbook.grid);
  const tabId = async (name = 'Sheet1') => {
    const saved = await grid();
    return saved.sheetOrder!.find(id => saved.sheets![id]!.name === name)!;
  };
  const formats = async (start: [number, number], end: [number, number], sheet?: string) => describeFormatting(await grid(), await tabId(sheet),
    { start: { row: start[0], column: start[1] }, end: { row: end[0], column: end[1] } });
  return { port, apply, values, grid, tabId, formats };
}

describe('cell borders', () => {
  it('sets chosen sides with a style and color, then removes them', async () => {
    const { apply, formats } = await seeded();
    await apply({ op: 'sheet.format', range: 'A1:B2', borders: { sides: 'outside', style: 'thick', color: '#ff0000' } });
    const thick = { style: 'thick', color: '#ff0000' };
    expect(await formats([0, 0], [1, 1])).toEqual([
      { cell: 'A1', borders: { top: thick, left: thick } }, { cell: 'B1', borders: { top: thick, right: thick } },
      { cell: 'A2', borders: { bottom: thick, left: thick } }, { cell: 'B2', borders: { bottom: thick, right: thick } },
    ]);
    await apply({ op: 'sheet.format', range: 'A1:B2', borders: { sides: 'all', style: 'none' } });
    expect(await formats([0, 0], [1, 1])).toEqual([]);
  });

  it('keeps values, formulas and earlier styles', async () => {
    const { apply, values, formats } = await seeded();
    await apply({ op: 'sheet.format', range: 'C2', style: { bold: true } });
    await apply({ op: 'sheet.format', range: 'C2', borders: { sides: 'bottom', style: 'dashed' } });
    expect(await values('C2')).toEqual([[{ formula: '=B2*2', value: 6 }]]);
    expect(await formats([1, 2], [1, 2])).toEqual([{ cell: 'C2', bold: true, borders: { bottom: { style: 'dashed', color: '#000000' } } }]);
  });
});

describe('number formats and rotation', () => {
  it('applies custom patterns and decimal places, and rotates text', async () => {
    const { apply, formats } = await seeded();
    await apply({ op: 'sheet.format', range: 'B2', format: 'custom', pattern: '0 "kg"' });
    await apply({ op: 'sheet.format', range: 'B3', decimals: 3 });
    await apply({ op: 'sheet.format', range: 'B4', format: 'percent', decimals: 0 });
    await apply({ op: 'sheet.format', range: 'A1', style: { rotation: 45 } });
    await apply({ op: 'sheet.format', range: 'B1', style: { rotation: 'vertical' } });
    expect((await formats([1, 1], [3, 1])).map(cell => cell.numberFormat)).toEqual(['0 "kg"', '#,##0.000', '0%']);
    expect(await formats([0, 0], [0, 1])).toEqual([{ cell: 'A1', rotation: 45 }, { cell: 'B1', rotation: 'vertical' }]);
    await expect(apply({ op: 'sheet.format', range: 'B2', format: 'custom' })).rejects.toThrow('A custom format needs a pattern');
  });
});

describe('copy, move and fill', () => {
  it('copies a range and shifts only unpinned references', async () => {
    const { apply, values } = await seeded();
    await apply({ op: 'sheet.set_range', range: 'D2', values: [[{ formula: '=$B$2+B2' }]] });
    await apply({ op: 'sheet.copy_range', range: 'C2:D3', to: 'C6' });
    expect(await values('C6:D6')).toEqual([[{ formula: '=B6*2', value: 0 }, { formula: '=$B$2+B6', value: 3 }]]);
    expect(await values('C2')).toEqual([[{ formula: '=B2*2', value: 6 }]]);
    await expect(apply({ op: 'sheet.copy_range', range: 'C2', to: 'A1' })).rejects.toThrow('point a formula off the sheet');
  });

  it('moves cells to another tab, repointing formulas and carrying notes', async () => {
    const { apply, values, grid, tabId } = await seeded();
    await apply({ op: 'sheet.add_sheet', name: 'Other' });
    await apply({ op: 'sheet.set_range', range: 'E1', values: [[{ formula: '=B3' }]] });
    await apply({ op: 'sheet.annotate', cell: 'B3', kind: 'note', text: 'largest' });
    await apply({ op: 'sheet.add_chart', range: 'A1:B4', title: 'Q1', style: 'bar' });
    await apply({ op: 'sheet.copy_range', range: 'A1:B4', to: 'A10', toSheet: 'Other', move: true });
    expect(await values('A1:B4')).toEqual([[null, null], [null, null], [null, null], [null, null]]);
    expect(await values('B12', 'Other')).toEqual([[10]]);
    expect(await values('E1')).toEqual([[{ formula: '=Other!B12', value: 10 }]]);
    const saved = await grid();
    expect(sheetFeatures(saved, await tabId('Other')).notes).toMatchObject([{ row: 11, col: 1, note: 'largest' }]);
    expect(sheetFeatures(saved, await tabId()).notes).toEqual([]);
  });

  it('keeps a chart on the data it plots when the data moves', async () => {
    const { apply, port } = await seeded();
    await apply({ op: 'sheet.add_chart', range: 'A1:B4', title: 'Q1', style: 'bar' });
    await apply({ op: 'sheet.copy_range', range: 'A1:C4', to: 'E1', move: true });
    expect((await port.open({ ref })).charts).toMatchObject([{ range: 'E1:F4', sheet: 'Sheet1' }]);
  });

  it('continues a series and repeats formulas when filling', async () => {
    const { apply, values } = await seeded();
    await apply({ op: 'sheet.set_range', range: 'E1:E2', values: [[1], [2]] });
    await apply({ op: 'sheet.fill', range: 'E1:E2', target: 'E1:E5' });
    expect(await values('E1:E5')).toEqual([[1], [2], [3], [4], [5]]);
    await apply({ op: 'sheet.fill', range: 'C4', target: 'C4:C6' });
    expect(await values('C5:C6')).toEqual([[{ formula: '=B5*2', value: 0 }], [{ formula: '=B6*2', value: 0 }]]);
    await expect(apply({ op: 'sheet.fill', range: 'E1', target: 'E1:F5' })).rejects.toThrow('one direction');
  });

  it('refuses a destination that cuts through merged cells', async () => {
    const { apply } = await seeded();
    await apply({ op: 'sheet.format', range: 'F6:G7', merge: true });
    await expect(apply({ op: 'sheet.copy_range', range: 'A1:B2', to: 'E5' })).rejects.toThrow('cuts through merged cells');
  });
});

describe('sorting and filtering', () => {
  it('orders ties by the next column', async () => {
    const { apply, values } = await seeded();
    await apply({ op: 'sheet.sort_range', range: 'A2:B4', column: 'B', thenBy: [{ column: 'A', descending: true }] });
    expect(await values('A2:B4')).toEqual([['Cara', 3], ['Bo', 3], ['Ada', 10]]);
    await apply({ op: 'sheet.sort_range', range: 'A2:B4', column: 'B', thenBy: [{ column: 'A' }] });
    expect(await values('A2:B4')).toEqual([['Bo', 3], ['Cara', 3], ['Ada', 10]]);
  });

  it('shows only chosen filter values, and all of them again', async () => {
    const { apply, grid, tabId } = await seeded();
    await apply({ op: 'sheet.add_rule', range: 'A1:C4', rule: { type: 'filter', column: 'B', values: ['3'] } });
    const filter = async () => sheetFeatures(await grid(), await tabId()).filter!;
    expect(await filter()).toMatchObject({ cachedFilteredOut: [2], filterColumns: [{ colId: 1, filters: { filters: ['3'] } }] });
    await apply({ op: 'sheet.add_rule', range: 'A1', rule: { type: 'filter', column: 'A', values: ['Bo'] } });
    expect((await filter()).cachedFilteredOut).toEqual([1, 2]);
    await apply({ op: 'sheet.add_rule', range: 'A1', rule: { type: 'filter', column: 'A' } });
    expect((await filter()).cachedFilteredOut).toEqual([2]);
    await expect(apply({ op: 'sheet.add_rule', range: 'A1', rule: { type: 'filter', column: 'Z', values: [] } }))
      .rejects.toThrow('inside the filter, A1:C4');
    await expect(apply({ op: 'sheet.add_rule', range: 'A1:C4', rule: { type: 'filter' } })).rejects.toThrow('already has a filter');
  });
});

describe('worksheet tabs', () => {
  it('duplicates a tab with its cells, notes, table and charts', async () => {
    const { apply, values, grid, tabId, port } = await seeded();
    await apply({ op: 'sheet.add_rule', range: 'A1:B4', rule: { type: 'table', name: 'Scores' } });
    await apply({ op: 'sheet.annotate', cell: 'A2', kind: 'note', text: 'first' });
    await apply({ op: 'sheet.add_chart', range: 'A1:B4', title: 'Q1', style: 'bar' });
    await apply({ op: 'sheet.manage_sheet', action: 'duplicate', sheet: 'Sheet1' });
    expect(await values('A2:B2', 'Sheet1 copy')).toEqual([['Cara', 3]]);
    const data = sheetFeatures(await grid(), await tabId('Sheet1 copy'));
    expect(data.notes).toMatchObject([{ note: 'first' }]);
    expect(data.tables.map(table => table.name)).toEqual(['Scores_2']);
    expect((await port.open({ ref })).charts.map(chart => chart.sheet)).toEqual(['Sheet1', 'Sheet1 copy']);
    await expect(apply({ op: 'sheet.manage_sheet', action: 'duplicate', sheet: 'Sheet1', name: 'sheet1 COPY' }))
      .rejects.toThrow('unique worksheet name');
  });

  it('hides, shows and colors a tab, and keeps one tab visible', async () => {
    const { apply, grid, tabId } = await seeded();
    await expect(apply({ op: 'sheet.manage_sheet', action: 'hide' })).rejects.toThrow('at least one visible worksheet');
    await apply({ op: 'sheet.add_sheet', name: 'Other' });
    await apply({ op: 'sheet.manage_sheet', action: 'hide', sheet: 'Other' });
    await apply({ op: 'sheet.manage_sheet', action: 'color', sheet: 'Sheet1', color: '#00ff00' });
    expect(describeTab(await grid(), await tabId('Other'))).toMatchObject({ hidden: true });
    expect(describeTab(await grid(), await tabId())).toMatchObject({ tabColor: '#00ff00' });
    await apply({ op: 'sheet.manage_sheet', action: 'show', sheet: 'Other' });
    await apply({ op: 'sheet.manage_sheet', action: 'color', sheet: 'Sheet1' });
    expect(describeTab(await grid(), await tabId('Other'))).not.toHaveProperty('hidden');
    expect(describeTab(await grid(), await tabId())).not.toHaveProperty('tabColor');
  });
});

describe('charts', () => {
  it('plots several series, changes a chart and removes it', async () => {
    const { apply, port } = await seeded();
    await apply({ op: 'sheet.add_chart', range: 'A1:C4', title: 'Both', style: 'stacked-bar' });
    await apply({ op: 'sheet.update_chart', chart: 1, style: 'scatter', title: 'Scatter' });
    expect((await port.open({ ref })).charts).toEqual([{ sheet: 'Sheet1', range: 'A1:C4', title: 'Scatter', style: 'scatter' }]);
    await expect(apply({ op: 'sheet.update_chart', chart: 1, range: 'A1:A4' })).rejects.toThrow('at least two adjacent columns');
    await expect(apply({ op: 'sheet.update_chart', chart: 2, title: 'x' })).rejects.toThrow('There is no chart 2');
    await expect(apply({ op: 'sheet.remove_feature', feature: 'chart' })).rejects.toThrow('Supply the chart number');
    await apply({ op: 'sheet.remove_feature', feature: 'chart', chart: 1 });
    expect((await port.open({ ref })).charts).toEqual([]);
  });
});

describe('filled formulas the grid stores once', () => {
  it('reads and copies the neighbours of a shared formula as formulas', async () => {
    const shared = { f: '=A1*2', si: 'x', v: 2 };
    const grid = JSON.stringify({ sheetOrder: ['s'], sheets: { s: { id: 's', name: 'Sheet1',
      cellData: { 0: { 0: { v: 1 }, 1: shared }, 1: { 0: { v: 5 }, 1: { si: 'x', v: 10 } } } } } });
    const { apply, values } = await seeded();
    await apply({ op: 'sheet.capture', grid });
    expect(await values('B2')).toEqual([[{ formula: '=A2*2', value: 10 }]]);
    await apply({ op: 'sheet.copy_range', range: 'B2', to: 'B3' });
    expect(await values('B3')).toEqual([[{ formula: '=A3*2', value: 0 }]]);
  });
});

describe('paste values and baseline', () => {
  it('copies shown values without formulas, keeping the destination style, and sets superscript', async () => {
    const { apply, values, formats } = await seeded();
    await apply({ op: 'sheet.format', range: 'E2', style: { bold: true, script: 'superscript' } });
    await apply({ op: 'sheet.copy_range', range: 'C2', to: 'E2', valuesOnly: true });
    expect(await values('E2')).toEqual([[6]]);
    expect(await formats([1, 4], [1, 4])).toEqual([{ cell: 'E2', bold: true, script: 'superscript' }]);
    await apply({ op: 'sheet.format', range: 'E2', style: { script: 'normal' } });
    expect(await formats([1, 4], [1, 4])).toEqual([{ cell: 'E2', bold: true }]);
    await expect(apply({ op: 'sheet.copy_range', range: 'C2', to: 'F2', move: true, valuesOnly: true })).rejects.toThrow('A move keeps formulas');
  });
});
