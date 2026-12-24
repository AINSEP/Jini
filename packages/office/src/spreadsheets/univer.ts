/// <reference lib="dom" />
import { OfficeError } from '../core/errors.js';
import { InsertRowMutation, InsertColMutation, RemoveRowMutation, RemoveColMutation, SetSelectionsOperation, SetWorksheetNameCommand, type ISetSelectionsOperationParams } from '@univerjs/sheets';
import type { FWorkbook } from '@univerjs/sheets/facade';
import { DISABLE_AUTO_FOCUS_KEY, UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import enUS from '@univerjs/preset-sheets-core/locales/en-US';
import esES from '@univerjs/preset-sheets-core/locales/es-ES';
import { CommandType, createUniver, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService, IContextService, LocaleType, mergeLocales, type IRange, type IWorksheetData } from '@univerjs/presets';
import { diffGrid } from './grid-diff.js';
import type { SheetGridSpan, SheetPatch } from './model.js';
import { followGridFocus } from './grid-focus.js';
import { fitTabName, idFor, readGridCell, restoreWorkbook } from './workbook.js';
import type { SheetCell, SheetDocument, SheetEdit, Worksheet } from './ports.js';

function cellKey({ row, column }: Pick<SheetCell, 'row' | 'column'>) { return row * 16_384 + column; }

function currentCells({ cellData = {} }: Pick<Partial<IWorksheetData>, 'cellData'>) {
  const cells = new Map<number, SheetCell>();
  for (const [r, columns] of Object.entries(cellData)) {
    for (const [c, cell] of Object.entries(columns)) {
      if (!cell) continue;
      const entry = readGridCell({ row: Number(r), column: Number(c), cell });
      if (entry.value !== null || entry.formula) cells.set(cellKey(entry), entry);
    }
  }
  return cells;
}

function changedCell({ before, after }: { before?: SheetCell | undefined; after: SheetCell }) {
  if (before?.formula || after.formula) return before?.formula !== after.formula;
  return (before?.value ?? null) !== after.value;
}

function collectEdits({ grid, sheet }: { grid: Partial<IWorksheetData>; sheet: Worksheet }) {
  if (grid.name !== sheet.name) throw new OfficeError('invalid-data', 'Keep the original worksheet names when saving a copy.');
  const before = new Map(sheet.cells.map((cell) => [cellKey(cell), cell]));
  const after = currentCells(grid);
  const edits: SheetEdit[] = [];
  for (const [key, cell] of after) {
    if (changedCell({ before: before.get(key), after: cell })) edits.push({ ...cell, sheet: sheet.name });
  }
  for (const [key, cell] of before) {
    if (!after.has(key) && (cell.formula || cell.value !== null)) {
      edits.push({ sheet: sheet.name, row: cell.row, column: cell.column, value: null });
    }
  }
  return edits;
}

type Selection = { sheet: string; range?: string | undefined };

type GridOptions = {
  container: HTMLElement; name: string; document: SheetDocument; onChange?: () => void;
  onEditing?: () => void; onSelection?: (selection: Selection) => void; initialSelection?: Selection; full?: boolean; dark?: boolean; locale?: string;
};

function nativeChanges(id: string, type?: CommandType) {
  return (type === undefined || type === CommandType.MUTATION) && /^(sheet|sheets|numfmt)\.mutation\./u.test(id)
    && !/(?:selection|active-sheet|set-worksheet-active|formula-calculation)/u.test(id);
}

function rangeName(range?: IRange) {
  if (!range) return undefined;
  const cell = (r: number, c: number) => {
    let name = '';
    for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name + (r + 1);
  };
  const first = cell(range.startRow, range.startColumn);
  const last = cell(range.endRow, range.endColumn);
  return first === last ? first : first + ':' + last;
}

function restoreSelection(workbook: FWorkbook, selection?: Selection) {
  if (!selection) return;
  const tab = workbook.getSheetByName(selection.sheet);
  if (!tab) return;
  workbook.setActiveSheet(tab);
  if (selection.range) tab.getRange(selection.range).activate();
}

function bindSelectionChanges(univerAPI: ReturnType<typeof createUniver>['univerAPI'], workbook: FWorkbook, onSelection?: (selection: Selection) => void) {
  if (!onSelection) return;
  const moves = univerAPI.addEvent(univerAPI.Event.SelectionChanged, ({ worksheet, selections }) => {
    onSelection({ sheet: worksheet.getSheetName(), range: rangeName(selections.at(-1)) });
  });
  const commands = workbook.onCommandExecuted(({ id, params }) => {
    if (id !== SetSelectionsOperation.id) return;
    const data = params as ISetSelectionsOperationParams;
    const worksheet = workbook.getSheetBySheetId(data.subUnitId);
    const range = rangeName(data.selections.at(-1)?.range);
    if (worksheet && range) onSelection({ sheet: worksheet.getSheetName(), range });
  });
  return { dispose: () => { moves?.dispose(); commands.dispose(); } };
}

function gridLocale(locale: string) {
  return locale.split('-')[0] === 'es' ? LocaleType.ES_ES : LocaleType.EN_US;
}

function gridPreset(container: HTMLElement, full: boolean) {
  return UniverSheetsCorePreset({ container, header: full, toolbar: full, contextMenu: full, formulaBar: full,
    footer: full ? { sheetBar: true, statisticBar: true, menus: true, zoomSlider: true } : false,
    disableAutoFocus: true, sheets: { enableFillHandle: full }, formula: { functionScreenTips: full } });
}

const spanMutations: ReadonlyMap<string, Pick<SheetGridSpan, 'axis' | 'action'>> = new Map<string, Pick<SheetGridSpan, 'axis' | 'action'>>([
  [InsertRowMutation.id, { axis: 'row', action: 'insert' }],
  [InsertColMutation.id, { axis: 'column', action: 'insert' }],
  [RemoveRowMutation.id, { axis: 'row', action: 'delete' }],
  [RemoveColMutation.id, { axis: 'column', action: 'delete' }],
]);

function gridCapture(workbook: FWorkbook) {
  let saved = structuredClone(workbook.save());
  let spans: SheetGridSpan[] = [];
  return {
    record(id: string, payload: unknown) {
      const mutation = spanMutations.get(id);
      if (!mutation) return;
      const params = payload as { subUnitId?: string; range?: IRange } | undefined;
      const sheet = params?.subUnitId && workbook.getSheetBySheetId(params.subUnitId)?.getSheetName();
      const range = params?.range;
      if (!sheet || !range) return;
      const [from, to] = mutation.axis === 'row' ? [range.startRow, range.endRow] : [range.startColumn, range.endColumn];
      spans.push({ ...mutation, sheet, from, to });
    },
    change(incremental: boolean) {
      const snapshot = structuredClone(workbook.save());
      const count = spans.length;
      const pending = incremental ? spans.slice(0, count) : [];
      const delta = incremental ? diffGrid(saved, snapshot, pending) : undefined;
      const whole = (): SheetPatch => ({ op: 'sheet.capture', grid: JSON.stringify(snapshot), ...(pending.length && { spans: pending }) });
      const patch: SheetPatch = delta ?? whole();
      // Keep the baseline until the host acknowledges this exact revision. An incremental patch also offers
      // the whole grid, for a host that refuses the patch.
      return { patch, ...(delta && { whole }), accept: () => { saved = snapshot; spans = spans.slice(count); } };
    },
  };
}

function bindGridChanges(
  workbook: FWorkbook, univerAPI: ReturnType<typeof createUniver>['univerAPI'], onChange: GridOptions['onChange'],
  capture?: ReturnType<typeof gridCapture>,
) {
  if (!capture) return onChange && univerAPI.addEvent(univerAPI.Event.SheetValueChanged, onChange);
  return workbook.onCommandExecuted(({ id, type, params }) => {
    if (!nativeChanges(id, type)) return;
    capture.record(id, params);
    onChange?.();
  });
}

function fitRenames(commands: ICommandService, workbook: FWorkbook) {
  return commands.beforeCommandExecuted(({ id, params }) => {
    if (id !== SetWorksheetNameCommand.id) return;
    // The command reads this same object after its listeners, so the tab takes the fitted name in one undo step.
    const rename = params as { name: string; subUnitId?: string };
    const renamed = rename.subUnitId ?? workbook.getActiveSheet().getSheetId();
    rename.name = fitTabName(rename.name, workbook.getSheets().filter(tab => tab.getSheetId() !== renamed).map(tab => tab.getSheetName()));
  });
}

export function mountSheetGrid({ container, name, document, onChange, onEditing, onSelection, initialSelection, full = false, dark = false, locale = 'en' }: GridOptions) {
  container.dataset.colorScheme = dark ? 'dark' : 'light';
  const { univer, univerAPI } = createUniver({
    locale: gridLocale(locale), locales: { [LocaleType.EN_US]: mergeLocales(enUS), [LocaleType.ES_ES]: mergeLocales(esES) }, darkMode: dark,
    presets: [gridPreset(container, full)],
  });
  try {
    const workbook = univerAPI.createWorkbook(restoreWorkbook(document, name));
    restoreSelection(workbook, initialSelection);
    const capture = full ? gridCapture(workbook) : undefined;
    const changes = bindGridChanges(workbook, univerAPI, onChange, capture);
    const started = onEditing && univerAPI.addEvent(univerAPI.Event.SheetEditStarted, onEditing);
    const ended = onEditing && univerAPI.addEvent(univerAPI.Event.SheetEditEnded, () => onChange?.());
    const selection = () => {
      const active = workbook.getActiveSheet();
      return { sheet: active.getSheetName(), range: active.getSelection()?.getActiveRange()?.getA1Notation() };
    };
    const selected = bindSelectionChanges(univerAPI, workbook, onSelection);
    const renames = fitRenames(univer.__getInjector().get(ICommandService), workbook);
    const finishEditing = async (_input: Record<string, never>) => {
      if (workbook.isCellEditing() && !await workbook.endEditingAsync(true)) throw new OfficeError('invalid-data', 'Finish the active cell edit to save.');
    };
    const context = univer.__getInjector().get(IContextService);
    const focus = followGridFocus({ container, cellEditorId: DOCS_NORMAL_EDITOR_UNIT_ID_KEY,
      setAutoFocus: (enabled) => context.setContextValue(DISABLE_AUTO_FOCUS_KEY, !enabled) });
    return {
      selection,
      reveal: (next: Selection) => restoreSelection(workbook, next),
      setLocale: (next: string) => univer.setLocale(gridLocale(next)),
      choose: ({ index }: { index: number }) => { const sheet = workbook.getSheets()[index];
        if (sheet) workbook.setActiveSheet(sheet); },
      setDark: (value: boolean) => {
        container.dataset.colorScheme = value ? 'dark' : 'light';
        univerAPI.toggleDarkMode(value);
      },
      activeSheet: () => workbook.getActiveSheet().getSheetName(),
      editing: () => workbook.isCellEditing(),
      capture: () => JSON.stringify(workbook.save()),
      ...(capture && { captureChange: capture.change }),
      finishEditing,
      edits: async ({ since = document.worksheets }: { since?: Worksheet[] }) => {
        await finishEditing({});
        const snapshot = workbook.save();
        return since.flatMap((sheet, index) => {
          const id = snapshot.sheetOrder[index] ?? idFor({ index });
          const grid = snapshot.sheets[id];
          if (!grid) throw new OfficeError('invalid-data', 'Restore the original worksheets before saving a copy.');
          return collectEdits({ grid, sheet });
        });
      },
      dispose: (_input: Record<string, never>) => {
        focus.dispose(); renames.dispose(); selected?.dispose(); changes?.dispose(); started?.dispose(); ended?.dispose(); univer.dispose();
      },
    };
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
