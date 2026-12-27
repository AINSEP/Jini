/// <reference lib="dom" />
import { OfficeError } from '../core/errors.js';
import { InsertRowMutation, InsertColMutation, RemoveRowMutation, RemoveColMutation, SetSelectionsOperation, SetWorksheetNameCommand, type ISetSelectionsOperationParams } from '@univerjs/sheets';
import type { FWorkbook } from '@univerjs/sheets/facade';
import { DISABLE_AUTO_FOCUS_KEY, UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import enUS from '@univerjs/preset-sheets-core/locales/en-US';
import esES from '@univerjs/preset-sheets-core/locales/es-ES';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import sortEn from '@univerjs/preset-sheets-sort/locales/en-US';
import sortEs from '@univerjs/preset-sheets-sort/locales/es-ES';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import filterEn from '@univerjs/preset-sheets-filter/locales/en-US';
import filterEs from '@univerjs/preset-sheets-filter/locales/es-ES';
import { UniverSheetsFindReplacePreset } from '@univerjs/preset-sheets-find-replace';
import findReplaceEn from '@univerjs/preset-sheets-find-replace/locales/en-US';
import findReplaceEs from '@univerjs/preset-sheets-find-replace/locales/es-ES';
import { UniverSheetsHyperLinkPreset } from '@univerjs/preset-sheets-hyper-link';
import hyperLinkEn from '@univerjs/preset-sheets-hyper-link/locales/en-US';
import hyperLinkEs from '@univerjs/preset-sheets-hyper-link/locales/es-ES';
import { UniverSheetsThreadCommentPreset } from '@univerjs/preset-sheets-thread-comment';
import threadCommentEn from '@univerjs/preset-sheets-thread-comment/locales/en-US';
import threadCommentEs from '@univerjs/preset-sheets-thread-comment/locales/es-ES';
import { UniverSheetsNotePreset } from '@univerjs/preset-sheets-note';
import noteEn from '@univerjs/preset-sheets-note/locales/en-US';
import noteEs from '@univerjs/preset-sheets-note/locales/es-ES';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import conditionalFormattingEn from '@univerjs/preset-sheets-conditional-formatting/locales/en-US';
import conditionalFormattingEs from '@univerjs/preset-sheets-conditional-formatting/locales/es-ES';
import { UniverSheetsDataValidationPreset } from '@univerjs/preset-sheets-data-validation';
import dataValidationEn from '@univerjs/preset-sheets-data-validation/locales/en-US';
import dataValidationEs from '@univerjs/preset-sheets-data-validation/locales/es-ES';
import { UniverSheetsDrawingPreset } from '@univerjs/preset-sheets-drawing';
import drawingEn from '@univerjs/preset-sheets-drawing/locales/en-US';
import drawingEs from '@univerjs/preset-sheets-drawing/locales/es-ES';
import { UniverSheetsTablePreset } from '@univerjs/preset-sheets-table';
import tableEn from '@univerjs/preset-sheets-table/locales/en-US';
import tableEs from '@univerjs/preset-sheets-table/locales/es-ES';
import { UniverSheetsCrosshairHighlightPlugin } from '@univerjs/sheets-crosshair-highlight';
import '@univerjs/sheets-crosshair-highlight/facade';
import crosshairEn from '@univerjs/sheets-crosshair-highlight/locale/en-US';
import crosshairEs from '@univerjs/sheets-crosshair-highlight/locale/es-ES';
import { CommandType, createUniver, DOCS_NORMAL_EDITOR_UNIT_ID_KEY, ICommandService, IContextService, LocaleType, mergeLocales, type IRange, type IWorksheetData } from '@univerjs/presets';
import { xlsxExportWarnings } from './features.js';
import { gridCsv } from './grid-csv.js';
import { compactGridStyles } from './grid-styles.js';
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
  /** A retained capture to show after remounting with unsaved changes. */
  restore?: string;
  onEditing?: () => void; onSelection?: (selection: Selection) => void; initialSelection?: Selection; full?: boolean; dark?: boolean; locale?: string;
};

function nativeChanges(id: string, type?: CommandType) {
  return (type === undefined || type === CommandType.MUTATION) && /^(sheet|sheets|numfmt|data-validation|thread-comment)\.mutation\./u.test(id)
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

/** A picture travels inside the saved grid as base64, so it must leave room for the cells under the grid limit. */
const pictureBytes = 2_000_000;

// Every data plugin is registered in every mode: a plugin that is missing drops its saved data on the next capture.
function featurePresets() {
  return [UniverSheetsSortPreset(), UniverSheetsFilterPreset(), UniverSheetsFindReplacePreset(), UniverSheetsHyperLinkPreset(),
    UniverSheetsThreadCommentPreset(), UniverSheetsNotePreset(), UniverSheetsConditionalFormattingPreset(),
    UniverSheetsDataValidationPreset(), UniverSheetsDrawingPreset({ allowImageSize: pictureBytes, collaboration: false }),
    UniverSheetsTablePreset()];
}

function gridPreset(container: HTMLElement, full: boolean) {
  return UniverSheetsCorePreset({ ribbonType: 'simple', container, header: full, toolbar: full, contextMenu: full, formulaBar: full,
    footer: full ? { sheetBar: true, statisticBar: true, menus: true, zoomSlider: true } : false,
    disableAutoFocus: true, sheets: { enableFillHandle: full }, formula: { functionScreenTips: full } });
}

const spanMutations: ReadonlyMap<string, Pick<SheetGridSpan, 'axis' | 'action'>> = new Map<string, Pick<SheetGridSpan, 'axis' | 'action'>>([
  [InsertRowMutation.id, { axis: 'row', action: 'insert' }],
  [InsertColMutation.id, { axis: 'column', action: 'insert' }],
  [RemoveRowMutation.id, { axis: 'row', action: 'delete' }],
  [RemoveColMutation.id, { axis: 'column', action: 'delete' }],
]);

function serializeCapture(snapshot: ReturnType<FWorkbook['save']>) {
  return JSON.stringify(compactGridStyles(structuredClone(snapshot)));
}

function gridCapture(workbook: FWorkbook, restored: boolean) {
  let fullSavePending = restored;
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
      // The restored grid contains edits that the host has not saved yet.
      const delta = incremental && !fullSavePending ? diffGrid(saved, snapshot, pending) : undefined;
      const whole = (): SheetPatch => ({ op: 'sheet.capture', grid: serializeCapture(snapshot), ...(pending.length && { spans: pending }) });
      const patch: SheetPatch = delta ?? whole();
      // Keep the baseline until the host acknowledges this exact revision. An incremental patch also offers
      // the whole grid, for a host that refuses the patch.
      const accept = () => {
        saved = snapshot;
        spans = spans.slice(count);
        fullSavePending = false;
      };
      return { patch, ...(delta && { whole }), accept };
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

/** Menu actions and the grid command each one runs. Commands that need a choice open the grid's own dialog. */
const gridCommands = {
  undo: 'univer.command.undo', redo: 'univer.command.redo', copy: 'univer.command.copy', paste: 'univer.command.paste',
  'copy-format': 'sheet.command.set-once-format-painter', 'clear-format': 'sheet.command.clear-selection-format',
  'find-replace': 'ui.operation.open-replace-dialog',
  'insert-row-above': 'sheet.command.insert-row-before', 'insert-row-below': 'sheet.command.insert-row-after',
  'insert-column-left': 'sheet.command.insert-col-before', 'insert-column-right': 'sheet.command.insert-col-after',
  'new-sheet': 'sheet.command.insert-sheet',
  'sort-asc': 'sheet.command.sort-range-asc', 'sort-desc': 'sheet.command.sort-range-desc', filter: 'sheet.command.smart-toggle-filter',
  link: 'sheet.operation.insert-hyper-link', comment: 'sheet.operation.show-comment-modal', note: 'sheet.operation.add-note-popup',
  'conditional-format': 'sheet.operation.open.conditional.formatting.panel',
  'data-validation': 'data-validation.command.addRuleAndOpen',
  picture: 'sheet.command.insert-float-image', table: 'sheet.operation.open-table-selector',
  crosshair: 'sheet.operation.toggle-crosshair-highlight',
} as const;

export type SheetGridCommand = keyof typeof gridCommands | 'checkbox' | 'dropdown';

type UniverApi = ReturnType<typeof createUniver>['univerAPI'];
type RunOptions = { values?: string[] };

/** Puts a checkbox or a drop-down on the selected cells. */
function addChoiceRule(workbook: FWorkbook, univerAPI: UniverApi, command: 'checkbox' | 'dropdown', options: RunOptions) {
  const range = workbook.getActiveSheet().getSelection()?.getActiveRange();
  if (!range) throw new OfficeError('invalid-range', 'Select the cells first.');
  const builder = univerAPI.newDataValidation();
  const values = options.values?.map(value => value.trim()).filter(Boolean) ?? [];
  if (command === 'dropdown' && !values.length) throw new OfficeError('invalid-data', 'Enter at least one choice for the drop-down.');
  range.setDataValidation((command === 'checkbox' ? builder.requireCheckbox() : builder.requireValueInList(values, false, true)).build());
}

function commandRunner(workbook: FWorkbook, univerAPI: UniverApi) {
  return async (command: SheetGridCommand, options: RunOptions = {}) => {
    if (command === 'checkbox' || command === 'dropdown') return addChoiceRule(workbook, univerAPI, command, options);
    // The grid's menu passes which entry was chosen; 3 opens the panel on a new rule.
    await univerAPI.executeCommand(gridCommands[command], command === 'conditional-format' ? { value: 3 } : {});
  };
}

/** Reports the start of a cell edit, and a change when the edit ends. */
function bindEditing(univerAPI: UniverApi, onEditing: GridOptions['onEditing'], onChange: GridOptions['onChange']) {
  if (!onEditing) return undefined;
  const started = univerAPI.addEvent(univerAPI.Event.SheetEditStarted, onEditing);
  const ended = univerAPI.addEvent(univerAPI.Event.SheetEditEnded, () => onChange?.());
  return { dispose: () => { started.dispose(); ended.dispose(); } };
}

export function mountSheetGrid({ container, name, document, restore, onChange, onEditing, onSelection, initialSelection, full = false, dark = false, locale = 'en' }: GridOptions) {
  container.dataset.colorScheme = dark ? 'dark' : 'light';
  const { univer, univerAPI } = createUniver({
    locale: gridLocale(locale), locales: { [LocaleType.EN_US]: mergeLocales(enUS, sortEn, filterEn, findReplaceEn, hyperLinkEn, threadCommentEn, noteEn, conditionalFormattingEn, dataValidationEn, drawingEn, tableEn, crosshairEn),
      [LocaleType.ES_ES]: mergeLocales(esES, sortEs, filterEs, findReplaceEs, hyperLinkEs, threadCommentEs, noteEs, conditionalFormattingEs, dataValidationEs, drawingEs, tableEs, crosshairEs) }, darkMode: dark,
    presets: [gridPreset(container, full), ...featurePresets()], plugins: full ? [UniverSheetsCrosshairHighlightPlugin] : [],
  });
  try {
    const data = restoreWorkbook(document, name, restore);
    const workbook = univerAPI.createWorkbook(data);
    restoreSelection(workbook, initialSelection);
    const capture = full ? gridCapture(workbook, restore !== undefined) : undefined;
    const changes = bindGridChanges(workbook, univerAPI, onChange, capture);
    const editing = bindEditing(univerAPI, onEditing, onChange);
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
      run: commandRunner(workbook, univerAPI),
      /** What an XLSX export of the grid as it stands would change or leave out. */
      exportWarnings: () => xlsxExportWarnings(JSON.stringify(workbook.save())),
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
      /** UTF-8 CSV of the active tab's visible values, including committed edits. */
      csv: () => gridCsv(workbook.getActiveSheet()),
      xlsxStylesOmitted: data.custom?.xlsxStylesOmitted === true,
      capture: () => serializeCapture(workbook.save()),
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
        focus.dispose(); renames.dispose(); selected?.dispose(); changes?.dispose(); editing?.dispose(); univer.dispose();
      },
    };
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
