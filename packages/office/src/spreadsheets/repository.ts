import { orFallback, recordFallback } from '@jini-ai/core/errors/idioms';
import { OfficeError } from '../core/errors.js';
import type { OfficeFile } from '../export.js';
import type { OfficeRef, RevisionedStore, RevisionedTransaction, RevisionMatch, Versioned } from '../storage.js';
import { columnName } from './column-name.js';
import { xlsxExportWarnings } from './features.js';
import { checkLimit, sheetFormat, sheetLimits, type SheetLimits } from './limits.js';
import type { SheetPatch, WorkbookContent, WorkbookReveal } from './model.js';
import type { SheetDocument, SheetFormat } from './ports.js';
import { checkWorkbookCharts, checkWorkbookContent, emptyWorksheet, patchWorkbook, readRange, worksheet, type WorkbookPatchOptions } from './ranges.js';
import type { Sheets } from './service.js';
import { checkHistoryProtection } from './sheet-protection.js';

export type WorkbookRef = OfficeRef<'spreadsheets'>;
export type EditorTarget = { ref: WorkbookRef };
export type RevisionTarget = RevisionMatch<WorkbookRef>;

export interface WorkbookRow {
  title: string;
  accepted: WorkbookContent;
  draft: WorkbookContent;
  pending: number;
  undoRevision?: number | undefined;
  canUndo: boolean;
  /** Revisions that undo left behind, newest last. A new edit clears them. */
  redo?: number[] | undefined;
  original?: OfficeFile | undefined;
  reveal?: WorkbookReveal | undefined;
}

export type WorkbookSnapshot = WorkbookContent & {
  ref: WorkbookRef;
  title: string;
  revision: number;
  pending: number;
  canUndo: boolean;
  reveal?: WorkbookReveal | undefined;
  gridPatches?: true;
};

export type WorkbookCreate = EditorTarget & { title: string; workbook?: SheetDocument };
export type WorkbookRange = EditorTarget & { sheet?: string | undefined; range: string };
export type WorkbookEdit = RevisionTarget & { patch: SheetPatch; suggestion?: boolean };
export type WorkbookExport = EditorTarget & { format: SheetFormat; sheet?: string | undefined; expectedRevision?: number };
export type WorkbookImport = EditorTarget & { file: OfficeFile };
export type SheetInspect = Parameters<Sheets['inspect']>[0];
export type SheetQuery = Parameters<Sheets['query']>[0];
export type RangeResult = ReturnType<typeof readRange>;
export type SheetDescription = Awaited<ReturnType<Sheets['inspect']>>;
export type SheetQueryResult = Awaited<ReturnType<Sheets['query']>>;

type NativeSaveOptions = Pick<WorkbookPatchOptions, 'allowProtectionChanges'>;

export interface WorkbookPort {
  create(input: WorkbookCreate): Promise<WorkbookSnapshot>;
  open(target: EditorTarget): Promise<WorkbookSnapshot>;
  readRange(input: WorkbookRange): Promise<RangeResult>;
  edit(input: WorkbookEdit, options?: NativeSaveOptions): Promise<WorkbookSnapshot>;
  accept(target: RevisionTarget): Promise<WorkbookSnapshot>;
  undo(target: RevisionTarget): Promise<WorkbookSnapshot>;
  inspect(input: SheetInspect): Promise<SheetDescription>;
  query(input: SheetQuery): Promise<SheetQueryResult>;
  importFile(input: WorkbookImport): Promise<WorkbookSnapshot>;
  /** XLSX exports list what the file format could not keep in `warnings`. */
  export(input: WorkbookExport): Promise<OfficeFile & { warnings?: string[] | undefined }>;
  /** Restores the edit that the latest undo removed. */
  redo?(target: RevisionTarget): Promise<WorkbookSnapshot>;
}

type Version = Versioned<WorkbookRow, WorkbookRef>;
type Tx = RevisionedTransaction<WorkbookRow, WorkbookRef>;

export interface WorkbookAdapters {
  observability?: Parameters<typeof recordFallback>[0]['port'];
  sheetLimits?: SheetLimits;
  sheets?: Sheets;
  onCalculationFailure?: (failure: { error: unknown; step: string }) => void;
  calculate?: (document: SheetDocument) => Promise<SheetDocument>;
  /** Allow row and column deletions to leave #REF! in surviving formulas. */
  allowBrokenReferences?: boolean | undefined;
  encode?: (input: { content: WorkbookContent; format: SheetFormat; sheet?: string | undefined; original?: Uint8Array | undefined }) =>
    Promise<{ bytes: Uint8Array; mime: string }>;
}

function required<T>(capability: T | undefined, name: string): T {
  if (capability === undefined) throw new OfficeError('missing-capability', `No spreadsheet ${name} adapter is configured.`);
  return capability;
}

function live(value: Version | undefined): Version {
  if (!value) throw new OfficeError('not-found', 'The spreadsheet does not exist.');
  if (value.trashed) throw new OfficeError('trashed', 'The spreadsheet is in the trash.');
  return value;
}

function checkRevision(value: Version, expectedRevision?: number) {
  if (expectedRevision !== undefined && value.revision !== expectedRevision) {
    throw new OfficeError('stale-revision', 'The spreadsheet changed. Reopen its current revision and retry.');
  }
}

function snapshot({ ref, revision, row }: Version): WorkbookSnapshot {
  return { ...row.draft, ref, revision, title: row.title, pending: row.pending, canUndo: row.canUndo, reveal: row.reveal, gridPatches: true };
}

function nextReveal(content: WorkbookContent, patch: SheetPatch): WorkbookReveal | undefined {
  if (patch.op !== 'sheet.set_range') return undefined;
  return { sheet: worksheet(content, patch.sheet).name, range: patch.range };
}

async function write(tx: Tx, current: Version, next: WorkbookRow, limits: SheetLimits) {
  // Undo, redo and acceptance persist revisions through the same size check as edits.
  checkWorkbookContent(next.draft, limits);
  const saved = await tx.compareAndSwap(current.ref, current.revision, next);
  await tx.appendHistory(current.ref, { revision: current.revision, snapshot: current.row, savedAt: Date.now() });
  return snapshot(saved);
}

async function undoRow(tx: Tx, current: Version, limits: SheetLimits) {
  if (!current.row.canUndo) throw new OfficeError('invalid-data', 'There are no spreadsheet edits to undo.');
  const history = await tx.readHistory(current.ref);
  // Older stored rows only indicate whether history is present.
  const revision = current.row.undoRevision ?? current.revision - 1;
  const entry = history.find(item => item.revision === revision);
  if (!entry) throw new OfficeError('invalid-data', 'The spreadsheet has no saved edit to undo.');
  const before = entry.snapshot as WorkbookRow;
  checkHistoryProtection(current.row.draft, before.draft);
  // Once suggestions have been accepted, editor undo still reverts their values without reopening review.
  const next = current.row.pending ? before : { ...before, accepted: before.draft, pending: 0 };
  return write(tx, current, { ...next, reveal: undefined, redo: [...current.row.redo ?? [], current.revision] }, limits);
}

async function redoRow(tx: Tx, current: Version, limits: SheetLimits) {
  const stack = current.row.redo ?? [];
  const revision = stack.at(-1);
  const entry = revision === undefined ? undefined : (await tx.readHistory(current.ref)).find(item => item.revision === revision);
  if (!entry) throw new OfficeError('invalid-data', 'There is no undone spreadsheet edit to redo.');
  const next = entry.snapshot as WorkbookRow;
  checkHistoryProtection(current.row.draft, next.draft);
  return write(tx, current, { ...next, reveal: undefined, redo: stack.slice(0, -1) }, limits);
}

async function applyEdit(tx: Tx, current: Version, input: WorkbookEdit, adapters: WorkbookAdapters, limits: SheetLimits, options?: NativeSaveOptions) {
  const { row } = current;
  // Native edits must not overwrite a pending owner review.
  if (row.pending && !input.suggestion) throw new OfficeError('invalid-data', 'Accept or undo spreadsheet suggestions before editing.');
  const draft = await patchWorkbook(row.draft, input.patch, {
    allowProtectionChanges: !input.suggestion && options?.allowProtectionChanges,
    calculate: adapters.calculate, allowBrokenReferences: adapters.allowBrokenReferences, sheetLimits: limits,
  });
  // Calculation can intentionally advance the revision even when cached values match.
  if (input.patch.op !== 'sheet.recalc' && JSON.stringify(draft) === JSON.stringify(row.draft)) return snapshot(current);
  const pending = input.suggestion ? row.pending + 1 : row.pending;
  return write(tx, current, { ...row, draft, pending, redo: undefined, accepted: pending ? row.accepted : draft,
    undoRevision: current.revision, canUndo: true, reveal: nextReveal(draft, input.patch) }, limits);
}

function missingResults(content: WorkbookContent, sheet: string | undefined) {
  const tab = worksheet(content, sheet);
  return tab.cells.filter(cell => cell.formula && cell.value === null)
    .map(cell => `${tab.name}!${columnName(cell.column)}${cell.row + 1}`);
}

async function prepareCsv(content: WorkbookContent, sheet: string | undefined, { calculate, observability, onCalculationFailure }: WorkbookAdapters) {
  let missing = missingResults(content, sheet);
  if (missing.length && calculate) {
    // Keep the saved values and identify every blank formula result in the exported tab.
    const result = await orFallback({ step: 'Calculate workbook for CSV', fallback: { content, missing }, work: async () => {
      const calculated = { ...content, workbook: await calculate(structuredClone(content.workbook)) };
      return { content: calculated, missing: missingResults(calculated, sheet) };
    } }, { observe: failure => {
      recordFallback({
        port: observability, error: failure.error, wanted: 'spreadsheet.calculate', used: 'saved-values', reasonCode: 'CALCULATION_UNAVAILABLE',
      });
      onCalculationFailure?.(failure);
    } });
    content = result.content;
    missing = result.missing;
  }
  const warnings = missing.length ? [`CSV has blank formula results in ${missing.join(', ')}.`] : [];
  return { content, warnings };
}

export function createWorkbookPort(store: RevisionedStore<WorkbookRow, WorkbookRef>, adapters: WorkbookAdapters = {}): WorkbookPort {
  const limits = { ...sheetLimits, ...adapters.sheetLimits };
  const load = async ({ ref }: EditorTarget) => live(await store.read(ref));
  const create = async ({ ref, title, workbook }: WorkbookCreate, original?: OfficeFile | undefined) => {
    const content: WorkbookContent = { kind: 'Spreadsheet', charts: [],
      workbook: workbook ?? { format: 'xlsx', worksheets: [emptyWorksheet('Sheet1')] } };
    checkWorkbookContent(content, limits);
    return store.transact(async tx => snapshot(await tx.create(ref, {
      title, accepted: content, draft: content, pending: 0, canUndo: false, original,
    })));
  };
  const mutate = (input: RevisionTarget, action: (tx: Tx, current: Version) => Promise<WorkbookSnapshot>) =>
    store.transact(async tx => {
      const current = live(await tx.read(input.ref));
      checkRevision(current, input.expectedRevision);
      return action(tx, current);
    });
  return {
    create,
    open: async target => {
      const { row, ...version } = await load(target);
      checkLimit(limits, 'tabs', row.draft.workbook.worksheets.length);
      checkWorkbookCharts(row.draft, limits);
      return snapshot({ ...version, row });
    },
    readRange: async input => readRange((await load(input)).row.draft, input.sheet, input.range, adapters.sheetLimits),
    edit: (input, options) => mutate(input, (tx, current) => applyEdit(tx, current, input, adapters, limits, options)),
    accept: input => mutate(input, async (tx, current) => {
      if (!current.row.pending) throw new OfficeError('invalid-data', 'There are no spreadsheet suggestions to accept.');
      return write(tx, current, { ...current.row, accepted: current.row.draft, pending: 0 }, limits);
    }),
    undo: input => mutate(input, (tx, current) => undoRow(tx, current, limits)),
    redo: input => mutate(input, (tx, current) => redoRow(tx, current, limits)),
    inspect: input => required(adapters.sheets, 'inspection').inspect({ ...input, limits: adapters.sheetLimits }),
    query: input => required(adapters.sheets, 'analysis').query({ ...input, limits: adapters.sheetLimits }),
    importFile: async ({ ref, file }) => {
      const format = sheetFormat({ name: file.name, mime: file.mimeType });
      if (!format) throw new OfficeError('bad-format', 'Choose a CSV or XLSX spreadsheet.');
      const sheets = required(adapters.sheets, 'file');
      const bytes = file.bytes;
      checkLimit(limits, 'fileBytes', bytes.byteLength);
      const gridBytes = adapters.sheetLimits?.gridBytes;
      const workbook = format === 'xlsx' && sheets.importWorkbook
        ? await sheets.importWorkbook({ bytes, name: file.name, limits: adapters.sheetLimits,
          // Earlier codecs take the grid budget through this dedicated option.
          ...(gridBytes === undefined ? {} : { maxGridBytes: gridBytes }) })
        : { format, worksheets: await sheets.open({ format, bytes, limits: adapters.sheetLimits }) };
      return create({ ref, title: file.name, workbook }, file);
    },
    export: async (input) => {
      const current = await load(input);
      checkRevision(current, input.expectedRevision);
      const original = current.row.original?.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        ? current.row.original.bytes : undefined;
      const { content, warnings } = input.format === 'csv'
        ? await prepareCsv(current.row.accepted, input.sheet, adapters)
        : { content: current.row.accepted, warnings: xlsxExportWarnings(current.row.accepted.workbook.grid) };
      const { bytes, mime } = await required(adapters.encode, 'export')({
        content, format: input.format, sheet: input.sheet, original,
      });
      const name = current.row.title.replace(/\.(?:csv|xlsx)$/iu, '') + '.' + input.format;
      return { name, mimeType: mime, bytes, ...(warnings.length && { warnings }) };
    },
  };
}
