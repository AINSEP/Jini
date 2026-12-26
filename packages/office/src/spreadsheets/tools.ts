import { defineTool, type ToolApprovalFormatter, type ToolPolicy, type ToolRegistry } from '@jini-ai/core';
import { frozenDescriptions } from './tool-copy.js';
import { z } from 'zod';
import type { RevisionMatch, SourceRef } from '../storage.js';
import { OfficeError } from '../core/errors.js';
import type { SheetLimits } from './limits.js';
import { bounds, readRange, unseenRows } from './ranges.js';
import type { EditorTarget, WorkbookPort } from './repository.js';
import type { SheetPatch } from './model.js';
import type { SheetEdit, SheetFormat } from './ports.js';
import type { Sheets } from './service.js';

export const editorAddress = z.strictObject({ id: z.uuid(), node: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u).optional() });
export const sheetName = z.string().trim().min(1).max(31).regex(/^[^\\/*?:[\]]+$/u);
export const a1Range = z.string().trim().regex(/^\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6}(?::\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6})?$/iu);


const revision = z.number().int().positive();
const officeTarget = editorAddress.partial().extend({ officeId: z.uuid().optional() });
const officeOnly = officeTarget.omit({ node: true });
const versioned = officeTarget.extend({ revision });
const officeRevision = officeOnly.extend({ revision });
const title = z.string().trim().min(1).max(120);

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const formula = z.string().startsWith('=').min(2);
const cell = z.union([scalar, z.strictObject({ formula })]);
const rows = z.array(z.array(cell).min(1)).min(1);
const edit = z.strictObject({
  sheet: sheetName, row: z.number().int().min(0),
  column: z.number().int().min(0), value: scalar, formula: formula.optional(),
});
export const chartInput = z.strictObject({
  sheet: sheetName.optional(), range: a1Range, title: z.string().trim().min(1).max(120),
  style: z.enum(['bar', 'line', 'area', 'pie']),
});
export const rangeInput = z.strictObject({ sheet: sheetName.optional(), range: a1Range });

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/iu);
const cellStyle = z.strictObject({
  bold: z.boolean(), italic: z.boolean(), underline: z.boolean(), strikethrough: z.boolean(),
  fontSize: z.number().min(6).max(96), fontFamily: z.string().trim().min(1).max(80), color: hexColor, background: hexColor,
  align: z.enum(['left', 'center', 'right']), verticalAlign: z.enum(['top', 'middle', 'bottom']), wrap: z.boolean(),
}).partial();

const nativeIndex = z.number().int().min(0);
const nativeRange = z.strictObject({ startRow: nativeIndex, endRow: nativeIndex, startColumn: nativeIndex, endColumn: nativeIndex });
const nativeAxis = z.enum(['row', 'column']);
// A grid patch names a tab the grid already holds, so the name is matched as it stands, never trimmed or cut.
const existingTab = z.string().min(1).max(1000);
const nativeSpan = z.strictObject({ sheet: existingTab, action: z.enum(['insert', 'delete']), axis: nativeAxis, from: nativeIndex, to: nativeIndex });
const nativeCell = z.strictObject({ row: nativeIndex, column: nativeIndex,
  value: z.string().max(6_000_000).nullable().optional(), style: z.string().max(120_000).nullable().optional() });
const nativeTab = z.strictObject({
  sheet: existingTab,
  cells: z.array(nativeCell),
  axes: z.array(z.strictObject({ axis: nativeAxis, index: nativeIndex, data: z.string().max(120_000).nullable() })),
  merges: z.strictObject({ add: z.array(nativeRange), remove: z.array(nativeRange) }).optional(),
  dimensions: z.strictObject({ rows: nativeIndex, columns: nativeIndex }).optional(),
  freeze: z.string().max(128).nullable().optional(),
});

export const sheetPatchSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('sheet.grid'), tabs: z.array(nativeTab),
    spans: z.array(nativeSpan) }),
  z.strictObject({ op: z.literal('sheet.capture'), grid: z.string().min(2).max(6_000_000), spans: z.array(nativeSpan).optional() }),
  z.strictObject({ op: z.literal('sheet.edit'), edits: z.array(edit) }),
  rangeInput.extend({ op: z.literal('sheet.set_range'), values: rows }),
  z.strictObject({ op: z.literal('sheet.add_rows'), sheet: sheetName.optional(), values: rows }),
  z.strictObject({ op: z.literal('sheet.add_sheet'), name: sheetName }),
  chartInput.extend({ op: z.literal('sheet.add_chart') }),
  z.strictObject({ op: z.literal('sheet.format'), sheet: sheetName.optional(),
    range: z.union([a1Range, z.string().regex(/^[A-Z]{1,3}:[A-Z]{1,3}$/iu), z.string().regex(/^[1-9][0-9]{0,6}:[1-9][0-9]{0,6}$/u)]),
    format: z.enum(['currency', 'number', 'percent', 'date', 'general']).optional(),
    currency: z.enum(['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD']).optional(),
    style: cellStyle.optional(),
    merge: z.boolean().optional(),
    columnWidth: z.number().int().min(20).max(2_000).optional(),
    rowHeight: z.number().int().min(10).max(1_000).optional(),
    hideColumns: z.boolean().optional(),
    hideRows: z.boolean().optional(),
    freeze: z.strictObject({ rows: z.number().int().min(0).max(1_000), columns: z.number().int().min(0).max(1_000) }).optional(),
  }),
  z.strictObject({ op: z.literal('sheet.manage_sheet'), action: z.enum(['rename', 'delete', 'move']), sheet: sheetName.optional(),
    name: sheetName.optional(), position: z.number().int().min(0).optional() }),
  z.strictObject({ op: z.literal('sheet.delete_rows'), sheet: sheetName.optional(),
    rows: z.string().regex(/^[1-9][0-9]{0,6}:[1-9][0-9]{0,6}$/u).describe('Whole rows, first to last, such as 2:5 or 3:3.') }),
  z.strictObject({ op: z.literal('sheet.delete_columns'), sheet: sheetName.optional(),
    columns: z.string().regex(/^[A-Z]{1,3}:[A-Z]{1,3}$/iu).describe('Whole columns, first to last, such as B:D or C:C.') }),
  z.strictObject({ op: z.literal('sheet.recalc') }),
]);

const id = z.uuid();
const localEdit = z.strictObject({
  sheet: z.string().min(1).max(31),
  row: z.number().int().min(0),
  column: z.number().int().min(0),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  formula: z.string().startsWith('=').min(2).optional(),
});

export const sheetRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list'), format: z.enum(['csv', 'xlsx']), query: z.string().max(240), offset: z.number().int().min(0) }),
  z.strictObject({ type: z.literal('open'), id }),
  z.strictObject({ type: z.literal('save'), id, edits: z.array(localEdit) }),
]);

const source = z.strictObject({
  reference: z.string().regex(/^LIB:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u),
  sheet: z.string().min(1).max(31).optional(),
});
const query = source.extend({ sql: z.string().trim().min(1) });
const save = query.extend({ name: z.string().trim().min(1).max(220) });

export interface SpreadsheetCaller {
  runId: string;
  signal: AbortSignal;
}

type Target = z.output<typeof officeTarget>;
type Resolved = EditorTarget & { id: string; node?: string; sheet?: string | undefined; range?: string | undefined };
type LocalSource = { bytes: Uint8Array; format: SheetFormat; match: RevisionMatch<SourceRef> };
type CatalogAction = 'list' | 'create' | 'open' | 'rename' | 'duplicate' | 'trash';

export interface SpreadsheetToolHost {
  workbooks: WorkbookPort;
  sheetLimits?: SheetLimits;
  sheets: Sheets;
  resolve(input: Target, caller: SpreadsheetCaller): Promise<Resolved>;
  catalog(action: CatalogAction, input: unknown, caller: SpreadsheetCaller): Promise<unknown>;
  load(reference: string, caller: SpreadsheetCaller): Promise<LocalSource>;
  listLocal(input: z.output<(typeof sheetRequest.options)[0]>, caller: SpreadsheetCaller): Promise<unknown>;
  openLocal(id: string, caller: SpreadsheetCaller): Promise<unknown>;
  saveCopy(input: { id: string; edits: SheetEdit[] }, caller: SpreadsheetCaller): Promise<unknown>;
  saveResult(input: { reference: string; name: string; bytes: Uint8Array; match: RevisionMatch<SourceRef> }, caller: SpreadsheetCaller):
    Promise<{ reference: string; name: string }>;
  recordUndo?(caller: SpreadsheetCaller, action: () => Promise<unknown>): void;
}

export type SpreadsheetTool = {
  id: string;
  description: string;
  inputSchema: z.core.JSONSchema.JSONSchema;
  risk: 'read' | 'local-reversible' | 'delete' | 'destructive';
  uiOnly?: boolean | undefined;
  summarizeApproval?: ToolApprovalFormatter | undefined;
  /** The heading of a destructive tool's approval request. */
  approvalTitle?: string | undefined;
  execute(input: unknown, caller: SpreadsheetCaller): Promise<unknown>;
};

function define<S extends z.ZodType>(id: string, description: string, schema: S, run: (data: z.output<S>, caller: SpreadsheetCaller) => unknown,
  risk: SpreadsheetTool['risk'] = 'read', uiOnly?: boolean | undefined): SpreadsheetTool {
  return { id, description, inputSchema: z.toJSONSchema(schema), risk, uiOnly, async execute(input, caller) {
    try {
      caller.signal.throwIfAborted();
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new OfficeError('invalid-data', parsed.error.message, { cause: parsed.error });
      return await run(parsed.data, caller);
    } catch (cause) {
      if (caller.signal.aborted) throw new OfficeError('cancelled', 'The spreadsheet operation was cancelled.', { cause });
      if (cause instanceof Error && 'code' in cause) throw cause;
      throw new OfficeError('io-failed', cause instanceof Error ? cause.message : 'The spreadsheet operation failed.', { cause });
    }
  } };
}

function replyTarget({ id, node }: Resolved) {
  return node ? { id, node } : { id, officeId: id };
}

function rangeReply(workbook: Awaited<ReturnType<WorkbookPort['open']>>, data: { sheet?: string | undefined; range?: string | undefined }, selected: Resolved, limits?: SheetLimits) {
  if (data.range) return readRange(workbook, data.sheet ?? selected.sheet, data.range, limits);
  // An implicit selection on another sheet describes the cursor, not the requested worksheet.
  if (selected.range && (!data.sheet || data.sheet === selected.sheet) && bounds(selected.range).size <= 1_000) {
    return readRange(workbook, selected.sheet, selected.range, limits);
  }
  return { activeSheet: selected.sheet, selection: selected.range };
}

function defaults(op: SheetPatch['op'], selected: Resolved) {
  if (op === 'sheet.add_sheet' || op === 'sheet.recalc') return {};
  if (['sheet.add_rows', 'sheet.manage_sheet', 'sheet.delete_rows', 'sheet.delete_columns'].includes(op)) return { sheet: selected.sheet };
  return { range: selected.range, sheet: selected.sheet };
}

function editTool(host: SpreadsheetToolHost, op: SheetPatch['op'], description: string,
  variant: { id?: string; fields?: z.ZodObject; fixed?: Record<string, unknown> } = {}) {
  const base = sheetPatchSchema.options.find(option => option.shape.op.value === op)! as z.ZodObject;
  const patchFields = variant.fields ?? base.omit({ op: true });
  const range = patchFields.shape['range'];
  const schema = (range ? patchFields.extend({ range: range.optional() }) : patchFields).extend(versioned.shape);
  return define(variant.id ?? op, description, schema, async (data, caller) => {
    const { id, node, officeId, revision } = versioned.parse({ id: data.id, node: data.node, officeId: data.officeId, revision: data.revision });
    const fields = schema.omit({ id: true, node: true, officeId: true, revision: true }).parse(Object.fromEntries(
      Object.entries(data).filter(([key]) => !['id', 'node', 'officeId', 'revision'].includes(key)),
    ));
    const selected = await host.resolve({ id, node, officeId }, caller);
    const patch = sheetPatchSchema.safeParse({ ...defaults(op, selected), ...fields, ...variant.fixed, op });
    if (!patch.success) throw new OfficeError('invalid-range', patch.error.message, { cause: patch.error });
    const next = await host.workbooks.edit({ ref: selected.ref, expectedRevision: revision, patch: patch.data });
    if (next.revision !== revision) host.recordUndo?.(caller, () => host.workbooks.undo({ ref: selected.ref, expectedRevision: next.revision }));
    return editReply(selected, next);
  }, 'local-reversible');
}

function addRowsTool(host: SpreadsheetToolHost): SpreadsheetTool {
  const append = editTool(host, 'sheet.add_rows', 'Append rows to a worksheet.');
  const schema = versioned.extend({ sheet: sheetName.optional(), values: rows,
    keyColumns: z.array(z.string().regex(/^[A-Z]{1,3}$/iu)).min(1).optional()
      .describe('Column letters that together identify a row. Rows already in the worksheet, or repeated in values, are skipped.') });
  return define(append.id, append.description, schema, async ({ keyColumns, ...data }, caller) => {
    if (!keyColumns) return append.execute(data, caller);
    const selected = await host.resolve(data, caller);
    const snapshot = await host.workbooks.open(selected);
    // Skipped rows are judged against this revision, so a batch that adds nothing must not pass a stale one.
    if (snapshot.revision !== data.revision) throw new OfficeError('stale-revision', 'The spreadsheet changed. Reopen its current revision and retry.');
    const sheet = data.sheet ?? selected.sheet;
    const { values, skippedRows } = unseenRows(snapshot, sheet, data.values, keyColumns);
    const reply = values.length ? await append.execute({ ...data, sheet, values }, caller) as object : editReply(selected, snapshot);
    return { ...reply, skippedRows, skippedCount: skippedRows.length };
  }, append.risk);
}

// Removing a tab is its own tool so that it alone asks a person; rename and move stay uninterrupted.
function sheetTabTools(host: SpreadsheetToolHost): SpreadsheetTool[] {
  const manage = sheetPatchSchema.options.find(option => option.shape.op.value === 'sheet.manage_sheet')! as z.ZodObject;
  return [
    editTool(host, 'sheet.manage_sheet', 'Rename or reorder a worksheet tab.',
      { fields: manage.omit({ op: true }).extend({ action: z.enum(['rename', 'move']) }) }),
    { ...editTool(host, 'sheet.manage_sheet', 'Delete a worksheet tab.',
      { id: 'sheet.delete_sheet', fields: z.strictObject({ sheet: sheetName }), fixed: { action: 'delete' } }),
      risk: 'destructive', summarizeApproval: summarizeSheetDeletion },
  ];
}

const summarizeSheetDeletion: ToolApprovalFormatter = ({ input }) => {
  const { sheet, revision } = z.looseObject({ sheet: sheetName, revision: z.number() }).parse(input);
  return { summary: 'Delete the worksheet tab and its charts.',
    facts: [{ label: 'Worksheet', value: sheet }, { label: 'Revision', value: String(revision) }] };
};

// The worksheet is required so that the approval request names what will change.
function deleteSpanTools(host: SpreadsheetToolHost): SpreadsheetTool[] {
  return (['rows', 'columns'] as const).map((lines): SpreadsheetTool => {
    const op = `sheet.delete_${lines}` as const;
    const patch = sheetPatchSchema.options.find(option => option.shape.op.value === op)! as z.ZodObject;
    return { ...editTool(host, op, `Delete whole ${lines} from a worksheet.`, { fields: patch.omit({ op: true }).extend({ sheet: sheetName }) }),
      risk: 'destructive', approvalTitle: `Delete ${lines}`, summarizeApproval: summarizeSpanDeletion(lines) };
  });
}

function summarizeSpanDeletion(lines: 'rows' | 'columns'): ToolApprovalFormatter {
  const summary = lines === 'rows'
    ? 'Delete these rows and move the rows below them up. A chart that plots only these rows is removed.'
    : 'Delete these columns and move the columns after them left. A chart that plots any of these columns is removed.';
  return ({ input }) => {
    const data = z.looseObject({ sheet: sheetName, revision: z.number(), [lines]: z.string() }).parse(input);
    return { summary, facts: [{ label: 'Worksheet', value: String(data.sheet) },
      { label: lines === 'rows' ? 'Rows' : 'Columns', value: String(data[lines]) }, { label: 'Revision', value: String(data.revision) }] };
  };
}

function editReply(selected: Resolved, next: Awaited<ReturnType<WorkbookPort['open']>>) {
  return { ...replyTarget(selected), revision: next.revision, pending: next.pending,
    ...(next.pending ? { message: 'Suggestions are pending owner approval. Export is blocked until the owner reviews them.' } : {}),
    undoable: next.canUndo };
}

function libraryTools(host: SpreadsheetToolHost) {
  const [list, open, copy] = sheetRequest.options;
  return [
    define('sheet.inspect', 'Inspect a shared CSV or XLSX spreadsheet.', source, async (data, caller) =>
      host.sheets.inspect({ ...await host.load(data.reference, caller), sheet: data.sheet })),
    define('sheet.query', 'Query a shared spreadsheet using the table named sheet.', query, async (data, caller) =>
      host.sheets.query({ ...await host.load(data.reference, caller), ...data, signal: caller.signal })),
    define('sheet.saveResult', 'Save spreadsheet query results as a new Library CSV.', save, async (data, caller) => {
      const source = await host.load(data.reference, caller);
      const result = await host.sheets.query({ ...source, ...data, signal: caller.signal }, { save: true });
      const name = /\.csv$/iu.test(data.name) ? data.name : `${data.name}.csv`;
      const item = await host.saveResult({ reference: data.reference, match: source.match, name, bytes: host.sheets.encodeResult({ result }) }, caller);
      return { ...item, rowCount: result.rows.length };
    }, 'local-reversible'),
    define('sheet.listLocal', 'List local CSV or XLSX spreadsheets.', list, (data, caller) => host.listLocal(data, caller), 'read', true),
    define('sheet.openLocal', 'Open a local spreadsheet by ID.', open, (data, caller) => host.openLocal(data.id, caller), 'read', true),
    define('sheet.setRange', 'Apply edits and save a detached Library copy.', copy.omit({ type: true }),
      (data, caller) => host.saveCopy(data, caller), 'local-reversible'),
  ];
}

function catalogTools(host: SpreadsheetToolHost) {
  const tool = <S extends z.ZodType>(action: CatalogAction, schema: S, risk: SpreadsheetTool['risk'] = 'local-reversible') =>
    define(`sheet.${action}`, `${action} an Office spreadsheet.`, schema, (data, caller) => host.catalog(action, data, caller), risk);
  return [
    tool('list', z.strictObject({ search: z.string().max(240).optional(), query: z.string().max(240).optional().describe('Same as search.'),
      trash: z.boolean().optional() }), 'read'),
    tool('create', z.strictObject({ title, quickNote: z.boolean().optional() })),
    tool('open', officeOnly),
    tool('rename', officeRevision.extend({ title })),
    tool('duplicate', officeRevision),
    tool('trash', officeRevision.extend({ trashed: z.boolean() }), 'delete'),
  ];
}

export function buildSpreadsheetTools(host: SpreadsheetToolHost): SpreadsheetTool[] {
  return [
    ...libraryTools(host), ...catalogTools(host),
    define('sheet.read_range', 'Read a workbook revision and its cells in an A1 range.',
      officeTarget.extend(rangeInput.partial().shape), async (data, caller) => {
        const selected = await host.resolve(data, caller);
        const snapshot = await host.workbooks.open(selected);
        const sheets = snapshot.workbook.worksheets.map(({ name, rows, columns }) => ({ name, rows, columns }));
        return { ...replyTarget(selected), revision: snapshot.revision, sheets, ...rangeReply(snapshot, data, selected, host.sheetLimits) };
      }),
    define('sheet.undo', 'Undo the latest spreadsheet edit.', versioned, async (data, caller) => {
      const selected = await host.resolve(data, caller);
      return editReply(selected, await host.workbooks.undo({ ref: selected.ref, expectedRevision: data.revision }));
    }, 'local-reversible'),
    editTool(host, 'sheet.set_range', 'Write values and formulas to a range.'),
    addRowsTool(host),
    editTool(host, 'sheet.add_sheet', 'Add a named worksheet tab.'),
    editTool(host, 'sheet.add_chart', 'Plot two adjacent columns as a chart.'),
    editTool(host, 'sheet.format', 'Format, style, merge, size, hide or freeze cells, rows and columns.'),
    ...sheetTabTools(host),
    ...deleteSpanTools(host),
    editTool(host, 'sheet.recalc', 'Recalculate workbook formulas.'),
  ];
}

function registryDescription(tool: SpreadsheetTool) {
  return frozenDescriptions[tool.id] ?? [
    tool.description,
    'Use when: Working with this spreadsheet operation in the current workspace.',
    "Don't use when: Editing an attachment copy or a different Office format.",
    'Arguments: Use the target and revision fields from the tool schema.',
    'Returns: The Office catalog record or spreadsheet edit result.',
    'Side effects: The requested catalog or editor operation runs in the current workspace.',
    'Fails when: The spreadsheet is missing, the input is invalid, or its revision has changed.',
  ].join('\n');
}

/** Register agent-visible tools with the host's existing tool executor and session policy. */
export function registerSpreadsheetTools(registry: ToolRegistry, host: SpreadsheetToolHost, policy: ToolPolicy) {
  for (const tool of buildSpreadsheetTools(host)) {
    // UI-only commands stay on the page transport and never enter agent discovery.
    if (tool.uiOnly) continue;
    registry.register({
      descriptor: defineTool({ id: tool.id, purpose: tool.description, description: registryDescription(tool),
        inputSchema: tool.inputSchema, readOnly: tool.risk === 'read',
        ...(tool.risk === 'destructive' && { requiresConfirmation: true, sideEffects: 'mutates-durable-state' as const,
          metadata: { title: tool.approvalTitle ?? 'Delete worksheet', actionVerb: 'Delete', approval: { class: 'delete' as const, confirmation: 'plan' as const } } }) }),
      ...(tool.summarizeApproval && { summarizeApproval: tool.summarizeApproval }),
      policy,
      handler: ({ input, run, signal }) => tool.execute(input, { runId: run.id, signal }),
    });
  }
}
