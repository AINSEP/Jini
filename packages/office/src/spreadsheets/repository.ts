import type { OfficeFile } from '../export.js';
import { OfficeError, type OfficeRef, type RevisionedStore, type RevisionedTransaction, type RevisionMatch, type Versioned } from '../storage.js';
import { sheetFormat } from './limits.js';
import type { SheetPatch, WorkbookContent, WorkbookReveal } from './model.js';
import type { SheetDocument, SheetFormat } from './ports.js';
import { bounds, emptyWorksheet, patchWorkbook, readRange, worksheet } from './ranges.js';
import type { Sheets } from './service.js';

export type WorkbookRef = OfficeRef<'spreadsheets'>;
export type EditorTarget = { ref: WorkbookRef };
export type RevisionTarget = RevisionMatch<WorkbookRef>;

export interface WorkbookRow {
  title: string;
  accepted: WorkbookContent;
  draft: WorkbookContent;
  pending: number;
  canUndo: boolean;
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

export interface WorkbookPort {
  create(input: WorkbookCreate): Promise<WorkbookSnapshot>;
  open(target: EditorTarget): Promise<WorkbookSnapshot>;
  readRange(input: WorkbookRange): Promise<RangeResult>;
  edit(input: WorkbookEdit): Promise<WorkbookSnapshot>;
  accept(target: RevisionTarget): Promise<WorkbookSnapshot>;
  undo(target: RevisionTarget): Promise<WorkbookSnapshot>;
  inspect(input: SheetInspect): Promise<SheetDescription>;
  query(input: SheetQuery): Promise<SheetQueryResult>;
  importFile(input: WorkbookImport): Promise<WorkbookSnapshot>;
  export(input: WorkbookExport): Promise<OfficeFile>;
}

type Version = Versioned<WorkbookRow, WorkbookRef>;
type Tx = RevisionedTransaction<WorkbookRow, WorkbookRef>;

export interface WorkbookAdapters {
  sheets?: Sheets;
  calculate?: (document: SheetDocument) => Promise<SheetDocument>;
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
  return { ...row.draft, ref, revision, title: row.title, pending: row.pending, canUndo: row.canUndo, reveal: row.reveal };
}

function nextReveal(content: WorkbookContent, patch: SheetPatch): WorkbookReveal | undefined {
  if (patch.op !== 'sheet.set_range') return undefined;
  const { start } = bounds(patch.range);
  return { sheet: worksheet(content, patch.sheet).name, range: patch.range.includes(':') ? patch.range : cellName(start) };
}

function cellName({ row, column }: { row: number; column: number }): string {
  let letters = '';
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  return letters + (row + 1);
}

async function write(tx: Tx, current: Version, next: WorkbookRow) {
  const saved = await tx.compareAndSwap(current.ref, current.revision, next);
  await tx.appendHistory(current.ref, { revision: current.revision, snapshot: current.row });
  return snapshot(saved);
}

async function undoRow(tx: Tx, current: Version) {
  if (!current.row.canUndo) return snapshot(current);
  const entry = (await tx.readHistory(current.ref)).findLast(item => item.revision < current.revision);
  if (!entry) throw new OfficeError('invalid-data', 'The spreadsheet has no saved edit to undo.');
  return write(tx, current, { ...(entry.snapshot as WorkbookRow), canUndo: false });
}

export function createWorkbookPort(store: RevisionedStore<WorkbookRow, WorkbookRef>, adapters: WorkbookAdapters = {}): WorkbookPort {
  const load = async ({ ref }: EditorTarget) => live(await store.read(ref));
  const create = async ({ ref, title, workbook }: WorkbookCreate, original?: OfficeFile | undefined) => {
    const content: WorkbookContent = { kind: 'Spreadsheet', charts: [],
      workbook: workbook ?? { format: 'xlsx', worksheets: [emptyWorksheet('Sheet1')] } };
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
    open: async target => snapshot(await load(target)),
    readRange: async input => readRange((await load(input)).row.draft, input.sheet, input.range),
    edit: input => mutate(input, async (tx, current) => {
      const { row } = current;
      const draft = await patchWorkbook(row.draft, input.patch, adapters.calculate);
      const pending = input.suggestion ? row.pending + 1 : row.pending;
      return write(tx, current, { ...row, draft, pending, accepted: pending ? row.accepted : draft,
        canUndo: true, reveal: nextReveal(draft, input.patch) });
    }),
    accept: input => mutate(input, async (tx, current) => {
      if (!current.row.pending) return snapshot(current);
      return write(tx, current, { ...current.row, accepted: current.row.draft, pending: 0, canUndo: true });
    }),
    undo: input => mutate(input, undoRow),
    inspect: input => required(adapters.sheets, 'inspection').inspect(input),
    query: input => required(adapters.sheets, 'analysis').query(input),
    importFile: async ({ ref, file }) => {
      const format = sheetFormat({ name: file.name, mime: file.mimeType });
      if (!format) throw new OfficeError('bad-format', 'Choose a CSV or XLSX spreadsheet.');
      const worksheets = await required(adapters.sheets, 'file').open({ format, bytes: file.bytes });
      return create({ ref, title: file.name, workbook: { format, worksheets } }, file);
    },
    export: async (input) => {
      const current = await load(input);
      checkRevision(current, input.expectedRevision);
      const original = current.row.original?.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        ? current.row.original.bytes : undefined;
      const { bytes, mime } = await required(adapters.encode, 'export')({
        content: current.row.accepted, format: input.format, sheet: input.sheet, original,
      });
      const name = current.row.title.replace(/\.(?:csv|xlsx)$/iu, '') + '.' + input.format;
      return { name, mimeType: mime, bytes };
    },
  };
}
