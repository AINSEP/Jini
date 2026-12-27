import { arg, defineTool, ToolInputError, type ToolDescriptor, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import type { JsonValue } from '@jini-ai/core/primitives';

export type VisualizationSnapshot = { kind: 'chart'; spec: ChartSpec } | {
  kind: 'table'; columns: readonly { key: string; label: string }[]; rows: readonly Record<string, JsonValue>[];
};
export type ChartChange = { kind: 'rename'; title: string } | { kind: 'duplicate'; title?: string } |
  { kind: 'pin'; pinned: boolean } | { kind: 'trash' } | { kind: 'restore' };
interface ChartSource { readonly runId?: string; readonly chatId?: string; readonly timeRange?: { from: string; to: string } }
export interface ChartMutation { readonly actorId: string; readonly executionId: string; readonly runId: string }
export interface ChartKey { scope: string; id: string }
type ChartMetadata = { readonly name?: string; readonly description?: string; readonly notes?: string };

export interface SavedChart extends ChartMetadata {
  readonly id: string;
  readonly title: string;
  readonly folderId?: string | null;
  readonly snapshot: VisualizationSnapshot;
  readonly source?: ChartSource;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revision: string;
  readonly pinned: boolean;
  readonly trashed: boolean;
}
export type ChartList = { scope: string; folderId?: string | null; limit?: number; cursor?: string };
export type ChartMetadataPatch = {
  readonly title?: string;
  readonly name?: string | null;
  readonly description?: string | null;
  readonly notes?: string | null;
};
export type ChartWrite = ChartKey & {
  readonly expectedRevision: string; readonly now: string; readonly mutation?: ChartMutation;
};
type ChartPage = { items: readonly Omit<SavedChart, 'snapshot'>[]; nextCursor: string | null };

export interface ChartStore {
  /** Validate any opaque folder reference in this scope. The host assigns the first revision. */
  insert(input: { scope: string; chart: Omit<SavedChart, 'revision'>; mutation?: ChartMutation }): Promise<SavedChart>;
  get(input: ChartKey): Promise<SavedChart | null>;
  list(input: ChartList & { limit: number }): Promise<ChartPage>;
  /** Match every normalized word across title, name, description and notes before paginating. */
  search?(input: ChartList & { limit: number; words: readonly string[] }): Promise<ChartPage>;
  /** Replace the snapshot atomically using the same revision check as change. */
  replace?(input: ChartKey & { expectedRevision: string; snapshot: VisualizationSnapshot; now: string; mutation?: ChartMutation }): Promise<SavedChart | null>;
  /** Set only supplied metadata fields. Null clears an optional field. */
  editMetadata?(input: ChartWrite & { patch: ChartMetadataPatch }): Promise<SavedChart | null>;
  /** Undo the write that produced expectedRevision, in the host's history. */
  undo?(input: ChartWrite): Promise<SavedChart | null>;
  /** Compare revision and apply once. Bind trash/restore to the host's Trash transition;
   * if supported, record reversible actions in the same commit. Null means missing or stale. */
  change(input: ChartKey & {
    expectedRevision: string; change: ChartChange; now: string; duplicateId?: string; mutation?: ChartMutation;
  }): Promise<SavedChart | null>;
}
function invalid(message: string): never { throw new ToolInputError({ message }); }
function fields(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('Expected a chart object.');
  return raw as Record<string, unknown>;
}
function opaqueText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return invalid(`${field} must be text from 1 to 256 characters.`);
  return value;
}
function text(value: unknown, field: string): string { return opaqueText(value, field).trim(); }
function folder(raw: unknown): { folderId?: string | null } {
  return raw === undefined ? {} : { folderId: raw === null ? null : text(raw, 'folderId') };
}

function isSnapshotScalar(value: unknown): value is null | boolean | string | number {
  if (typeof value === 'number') return Number.isFinite(value);
  return value === null || typeof value === 'boolean' || typeof value === 'string';
}

/** Copy only bounded plain wire data. This also rejects Dates, cycles, prototype objects and non-finite numbers. */
function snapshotJson(value: unknown, budget: { remaining: number }, depth = 0): JsonValue {
  budget.remaining -= typeof value === 'string' ? value.length + 1 : 1;
  if (budget.remaining < 0 || depth > 24) return invalid('The visualization snapshot is too large or deeply nested.');
  if (isSnapshotScalar(value)) return value;
  if (Array.isArray(value)) return value.map(item => snapshotJson(item, budget, depth + 1));
  if (typeof value !== 'object' || value === null || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return invalid('Visualization data must be plain JSON.');
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    budget.remaining -= key.length;
    return [key, snapshotJson(item, budget, depth + 1)];
  }));
}

function parseSnapshot(raw: unknown, parseChart: (raw: unknown) => ChartSpec): VisualizationSnapshot {
  const input = fields(raw);
  const budget = { remaining: 250_000 };
  if (input.kind === 'chart') {
    const spec = snapshotJson(input.spec, budget);
    try { return { kind: 'chart', spec: parseChart(spec) }; }
    catch { return invalid('Invalid chart specification.'); }
  }
  if (input.kind !== 'table' || !Array.isArray(input.columns) || !Array.isArray(input.rows)
    || !input.columns.length || input.columns.length > 100 || input.rows.length > 5000) return invalid('Invalid table snapshot.');
  const columns = input.columns.map(rawColumn => {
    const { key, label } = fields(rawColumn);
    return { key: text(key, 'column key'), label: text(label, 'column label') };
  });
  if (new Set(columns.map(column => column.key)).size !== columns.length) return invalid('Duplicate table column.');
  const rows = input.rows.map(row => fields(snapshotJson(row, budget)) as Record<string, JsonValue>);
  return { kind: 'table', columns, rows };
}

function optionalText<K extends keyof ChartMetadata>(field: K, value: unknown): Partial<Record<K, string>> {
  return value === undefined ? {} : { [field]: text(value, field) } as Record<K, string>;
}

function chartMetadata(input: { name?: unknown; description?: unknown; notes?: unknown }): ChartMetadata {
  return { ...optionalText('name', input.name), ...optionalText('description', input.description), ...optionalText('notes', input.notes) };
}

const metadataKeys = ['title', 'name', 'description', 'notes'] as const;

function parseMetadataPatch(raw: unknown): ChartMetadataPatch {
  const entries = Object.entries(fields(raw));
  if (entries.length === 0) return invalid('Provide at least one metadata field.');
  return Object.fromEntries(entries.map(([field, value]) => {
    if (!metadataKeys.some(key => key === field)) return invalid('Unknown metadata field.');
    return [field, value === null && field !== 'title' ? null : text(value, field)];
  }));
}

/** Normalize case and punctuation consistently for query terms and stored text. */
function chartWords(value: string): string[] {
  return value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

/** Use in a host ChartStore search to match the requested words across all descriptive fields. */
export function matchesSavedChartWords(chart: Pick<SavedChart, 'title' | 'name' | 'description' | 'notes'>, words: readonly string[]): boolean {
  const indexed = new Set(chartWords([chart.title, chart.name, chart.description, chart.notes].join(' ')));
  return words.every(word => indexed.has(word));
}

export function createSavedCharts({ store, parseChart, mintId, now }: {
  store: ChartStore; parseChart: (raw: unknown) => ChartSpec; mintId: () => string; now: () => string;
}) {
  return {
    features: {
      search: store.search !== undefined, replace: store.replace !== undefined,
      metadata: store.editMetadata !== undefined, undo: store.undo !== undefined,
    },
    save(input: ChartMetadata & { scope: string; title: string; snapshot: unknown; folderId?: string | null; source?: ChartSource }, mutation?: ChartMutation) {
      const at = now();
      return store.insert({ scope: input.scope, chart: {
        id: mintId(), title: text(input.title, 'chart title'), snapshot: parseSnapshot(input.snapshot, parseChart),
        ...chartMetadata(input), ...folder(input.folderId), ...(input.source ? { source: input.source } : {}),
        createdAt: at, updatedAt: at, pinned: false, trashed: false,
      }, ...(mutation ? { mutation } : {}) });
    },
    list({ query, ...input }: ChartList & { query?: string }) {
      const limit = input.limit ?? 25;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return invalid('Chart limit must be 1–100.');
      if (query === undefined) return store.list({ ...input, limit });
      const words = chartWords(text(query, 'query'));
      if (words.length === 0) return invalid('Enter at least one search word.');
      if (!store.search) return invalid('This chart store does not support search.');
      return store.search({ ...input, limit, words });
    },
    replace({ snapshot, ...input }: ChartKey & { expectedRevision: string; snapshot: unknown }, mutation?: ChartMutation) {
      if (!store.replace) return invalid('This chart store does not support replacing data.');
      return store.replace({ ...input, snapshot: parseSnapshot(snapshot, parseChart), now: now(), ...(mutation ? { mutation } : {}) });
    },
    editMetadata({ patch, ...input }: Omit<ChartWrite, 'now' | 'mutation'> & { patch: unknown }, mutation?: ChartMutation) {
      if (!store.editMetadata) return invalid('This chart store does not support editing metadata.');
      return store.editMetadata({ ...input, patch: parseMetadataPatch(patch), now: now(), ...(mutation ? { mutation } : {}) });
    },
    undo(input: Omit<ChartWrite, 'now' | 'mutation'>, mutation?: ChartMutation) {
      if (!store.undo) return invalid('This chart store does not support undo.');
      return store.undo({ ...input, now: now(), ...(mutation ? { mutation } : {}) });
    },
    get(input: ChartKey) { return store.get(input); },
    async open(input: ChartKey) {
      const chart = await store.get(input);
      if (!chart || chart.trashed) return null;
      const { id, title, snapshot } = chart;
      return snapshot.kind === 'chart'
        ? { id, title, component: 'chart.spec' as const, props: { spec: snapshot.spec } }
        : { id, title, component: 'native.data-table' as const, props: { columns: snapshot.columns, rows: snapshot.rows } };
    },
    change(input: ChartKey & { expectedRevision: string; change: ChartChange }, mutation?: ChartMutation) {
      const { change } = input;
      const clean = change.kind === 'rename' ? { ...change, title: text(change.title, 'chart title') }
        : change.kind === 'duplicate' && change.title !== undefined ? { ...change, title: text(change.title, 'chart title') } : change;
      return store.change({ ...input, change: clean, now: now(), ...(change.kind === 'duplicate' ? { duplicateId: mintId() } : {}), ...(mutation ? { mutation } : {}) });
    },
  };
}

function parseChange(raw: unknown): ChartChange {
  const { kind, title, pinned } = fields(raw);
  if (kind === 'rename') return { kind, title: text(title, 'chart title') };
  if (kind === 'duplicate') return { kind, ...(title === undefined ? {} : { title: text(title, 'chart title') }) };
  if (kind === 'pin' && typeof pinned === 'boolean') return { kind, pinned };
  if (kind === 'trash' || kind === 'restore') return { kind };
  return invalid('Unknown or invalid chart change.');
}

const chartViews = ['record', 'display'] as const;
export const savedChartViewCoverage = {
  'chart.get': { tool: 'chart.inspect', args: { view: 'record' } },
  'chart.open': { tool: 'chart.inspect', args: { view: 'display' } },
} as const;

type ChartSearch = NonNullable<NonNullable<ToolDescriptor['metadata']>['search']>;
const chartDiscovery = {
  list: {
    id: 'chart.list', title: 'List saved charts and tables', purpose: 'List the charts and tables you saved.',
    use: 'You want to browse your saved visuals or find one by folder.',
    avoid: 'You already have the saved item id and need its data. Use chart.inspect.',
    args: 'Optional folderId is a folder ID or null for the top level. Omit it to let the host decide the view. limit defaults to 25 and accepts 1–100. Pass nextCursor back as cursor for the next page.',
    returns: 'Saved item ids, titles, and other details without the chart or table data, plus the next cursor.',
    effects: 'Reads the saved list without changing any chart or table.',
    failure: 'ToolInputError for a malformed input object, invalid folderId, or limit outside 1–100. The store can also refuse the list request.',
    search: { keywords: 'list browse saved charts tables visuals library folder dashboard find inventory', queries: [
      'List the charts and tables I saved.',
      'Show my saved visuals in this folder.',
      'Find the id of a chart in my saved library.',
    ] },
  },
  get: {
    id: 'chart.get', title: 'Read a saved chart record', purpose: 'Read the saved chart or table record and its current revision.',
    use: 'You need the saved data or a revision before editing the item.',
    avoid: 'You just want display-ready data. Use chart.inspect with the display view.',
    args: 'Pass the id from chart.list.',
    returns: 'The saved record, including its data, current revision, and title, or null if it is missing.',
    effects: 'Reads the record without changing it.',
    failure: 'ToolInputError for a malformed input object or invalid id. The store may throw a read error.',
    search: { keywords: 'read saved chart table record revision data snapshot details version', queries: [
      'Get the current revision before I rename this saved chart.',
      'Read the data stored in this saved table.',
      'Look up the record details for this saved visual id.',
    ] },
  },
  open: {
    id: 'chart.open', title: 'Open a saved visual', purpose: 'Open a saved chart or table for display.',
    use: 'You want to show a visual already stored in the chart library.',
    avoid: 'You need its current revision for an edit. Use chart.inspect with the record view.',
    args: 'Pass the id from chart.list.',
    returns: 'id, title, component, and props for display, or null for a missing or trashed item.',
    effects: 'Reads the saved data. Showing it to the user is a separate step.',
    failure: 'ToolInputError for a malformed input object or invalid id. The store may throw a read error.',
    search: { keywords: 'open display show render saved visual chart table reopen library', queries: [
      'Open the chart I saved earlier so I can see it again.',
      'Show the saved comparison table in a display.',
      'Get the display data to redraw this saved chart.',
    ] },
  },
  inspect: {
    id: 'chart.inspect', title: 'Inspect a saved visual', purpose: 'Read a saved chart or table as a full record or as display-ready data.',
    use: 'You have the saved item id and need to inspect its contents or show it.',
    avoid: 'You need to find the id first. Use chart.list.',
    args: 'Pass id from chart.list and view, either record for saved details and revision or display for display-ready data.',
    returns: 'In record view, the saved record. In display view, id, title, component, and props. Missing items return null, as do trashed items in display view.',
    effects: 'Reads the saved item without changing it.',
    failure: 'ToolInputError for a malformed input object, invalid id or unsupported view. The store may throw a read error.',
    search: { aliases: Object.keys(savedChartViewCoverage), keywords: 'inspect read open saved chart table show render record revision snapshot data', queries: [
      'Show this saved chart using its existing data.',
      'Look up the saved table record and current revision.',
      'Open the visual I saved to the chart library.',
    ] },
  },
  save: {
    id: 'chart.save', title: 'Save a new visual', purpose: 'Save a chart or data table to open again later.',
    use: 'You want to keep a visual and its underlying data in the saved library.',
    avoid: 'You want to show a visual now without saving it. Use the conversation display tool.',
    args: 'Pass title and snapshot. Optionally include name, description, and notes. For kind=chart, include spec. For kind=table, include columns and rows. Optionally pass folderId or null for the top level.',
    returns: 'The saved item, including the new id and revision.',
    effects: 'Creates a saved chart or table.',
    failure: 'ToolInputError for malformed input, invalid title or folderId, invalid chart or table, or snapshot exceeding the size or depth limit. The store may refuse the insert.',
    search: { keywords: 'save keep store chart graph table data snapshot library visual folder', queries: [
      'Save this chart so I can reopen it tomorrow.',
      'Keep a copy of this table and its data in my chart library.',
      'Store these graph results in my saved visuals folder.',
    ] },
  },
  change: {
    id: 'chart.change', title: 'Manage a saved visual', purpose: 'Manage a saved chart or table using actions supported by its store.',
    use: 'You want to organize a visual you already saved.',
    avoid: 'You are saving a new chart with new data. Use chart.save.',
    args: 'Pass id and expectedRevision from the chart.inspect record view. Choose an action from change.kind. Provide change.title for rename, optionally for duplicate, or change.pinned for pin. When offered, metadata takes a patch with title, name, description or notes. Null clears an optional field. Undo reverses the write at the current revision.',
    returns: 'The resulting record, or null when the item is missing or its revision changed.',
    effects: 'Changes the selected saved item or creates a copy if you choose duplicate.',
    failure: 'ToolInputError for malformed input, invalid id or expectedRevision, or invalid change. The store may refuse the change.',
    search: { keywords: 'rename duplicate pin unpin trash restore undo edit metadata name description notes saved chart table organize copy recover', queries: [
      'Give this saved chart a new title.',
      'Pin the table I saved so it is easy to find.',
      'Restore my saved graph from the Trash.',
      'Duplicate this visual with a new title.',
    ] },
  },
} as const;

type ChartDiscovery = (typeof chartDiscovery)[keyof typeof chartDiscovery];

function chartDescription(entry: ChartDiscovery): string {
  return [
    entry.purpose,
    `Use when: ${entry.use}`,
    `Don't use when: ${entry.avoid}`,
    `Arguments: ${entry.args}`,
    `Returns: ${entry.returns}`,
    `Side effects: ${entry.effects}`,
    `Fails when: ${entry.failure}`,
  ].join('\n');
}

type SavedChartService = ReturnType<typeof createSavedCharts>;
type OptionalChartActions = 'replace' | 'editMetadata' | 'undo';
type ChartToolService = Omit<SavedChartService, 'features' | OptionalChartActions> &
  Partial<Pick<SavedChartService, OptionalChartActions>> & { features?: Partial<SavedChartService['features']> };

function chartChangeTools(charts: ChartToolService) {
  const kinds = ['rename', 'duplicate', 'pin', 'trash', 'restore'];
  const properties: Record<string, unknown> = {};
  const replace = charts.features?.replace ? charts.replace : undefined;
  const metadata = charts.features?.metadata ? charts.editMetadata : undefined;
  const undo = charts.features?.undo ? charts.undo : undefined;
  if (replace) {
    kinds.push('replace');
    properties.snapshot = { type: 'object', description: 'The replacement snapshot when change.kind is replace.' };
  }
  if (metadata) {
    kinds.push('metadata');
    const title = { type: 'string', minLength: 1, maxLength: 256 };
    const optional = { anyOf: [title, { type: 'null' }] };
    properties.patch = {
      type: 'object', minProperties: 1, additionalProperties: false,
      properties: { title, name: optional, description: optional, notes: optional },
      description: 'Metadata fields to edit. Null clears name, description or notes.',
    };
  }
  if (undo) kinds.push('undo');

  function apply(args: Record<string, unknown>, scope: string, mutation: ChartMutation) {
    const key = { scope, id: opaqueText(args.id, 'id'), expectedRevision: opaqueText(args.expectedRevision, 'expectedRevision') };
    const change = fields(args.change);
    // Direct registry callers can bypass the schema's capability and input checks.
    switch (change.kind) {
      case 'replace':
        if (!replace) return invalid('This chart store does not support replacing data.');
        return replace.call(charts, { ...key, snapshot: change.snapshot }, mutation);
      case 'metadata':
        if (!metadata) return invalid('This chart store does not support editing metadata.');
        return metadata.call(charts, { ...key, patch: parseMetadataPatch(change.patch) }, mutation);
      case 'undo':
        if (!undo) return invalid('This chart store does not support undo.');
        return undo.call(charts, key, mutation);
      default: return charts.change({ ...key, change: parseChange(change) }, mutation);
    }
  }
  return { kinds, properties, apply };
}

export function createSavedChartToolRegistrations({ charts, policy }: { charts: ChartToolService; policy: ToolPolicy }): ToolRegistration[] {
  const str = (description: string) => arg.string({ description }, { minLength: 1 });
  const id = str('ID of the saved chart or table.');
  const title = str('Title of the chart or table.');
  const folderId = { description: 'Saved folder id, or null for the top level.', anyOf: [str('Saved folder id.'), { type: 'null' }] };
  const metadata = { name: str('A separate name for the saved item.'), description: str('Description of the saved item.'), notes: str('Notes about the saved item.') };
  const searchProperties = charts.features?.search
    ? { query: str('Search by words across title, name, description and notes.') } : {};
  const changes = chartChangeTools(charts);
  const useChartId = 'Use the ID of a chart or table returned by chart.list.';
  const make = (entry: ChartDiscovery, readOnly: boolean, properties: Record<string, unknown>, required: string[],
    example: { inputExample: Readonly<Record<string, JsonValue>>; usageNotes?: string },
    call: (input: Record<string, unknown>, scope: string, mutation: ChartMutation) => Promise<unknown>): ToolRegistration => ({
    policy, descriptor: defineTool({
      id: entry.id, purpose: entry.purpose, description: chartDescription(entry),
      metadata: { title: entry.title, search: entry.search satisfies ChartSearch },
      readOnly, sideEffects: readOnly ? 'none' : 'mutates-durable-state',
      inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...example,
    }),
    handler: ({ input, principal, executionId, run, signal }) => {
      signal.throwIfAborted();
      const args = fields(input);
      return call(args, principal.id, { actorId: principal.id, executionId, runId: run.id });
    },
  });
  return [
    make(chartDiscovery.list, true,
      { folderId, ...searchProperties, cursor: str('Cursor returned by the previous list page.'),
        limit: arg.number({ description: 'Maximum number of saved items to return.' }, { integer: true, minimum: 1, maximum: 100 }) }, [], { inputExample: { limit: 20 } }, (args, scope) => charts.list({
        scope, ...folder(args.folderId), ...(args.query === undefined ? {} : { query: text(args.query, 'query') }), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      })),
    make(chartDiscovery.get, true,
      { id }, ['id'], { inputExample: { id: 'example-chart' }, usageNotes: useChartId }, (args, scope) => charts.get({ scope, id: opaqueText(args.id, 'id') })),
    make(chartDiscovery.open, true,
      { id }, ['id'], { inputExample: { id: 'example-chart' }, usageNotes: useChartId }, (args, scope) => charts.open({ scope, id: opaqueText(args.id, 'id') })),
    make(chartDiscovery.inspect, true,
      { id, view: arg.enum({ description: 'record returns the whole saved item. display returns the data ready to show.', values: chartViews }) },
      ['id', 'view'], { inputExample: { id: 'example-chart', view: 'display' } }, (args, scope) => {
        const key = { scope, id: opaqueText(args.id, 'id') };
        // An explicit view is required for direct registry callers as well as schema-validated calls.
        if (args.view === 'record') return charts.get(key);
        if (args.view === 'display') return charts.open(key);
        return invalid('Choose record or display for the saved chart view.');
      }),
    make(chartDiscovery.save, false,
      { title, folderId, ...metadata, snapshot: { type: 'object', description: 'The chart or table data to save.', properties: {
        kind: { enum: ['chart', 'table'], description: 'Whether to store a chart or a table.' },
        spec: { type: 'object', description: 'The chart configuration and data. Optional columns describe each key’s date, currency, percent, or number meaning and whether missing values are gaps or zero.' },
        columns: { type: 'array', description: 'Column keys and labels for a table.' },
        rows: { type: 'array', description: 'Table rows keyed by column.' },
      }, required: ['kind'] } }, ['title', 'snapshot'], { inputExample: { title: 'Example totals', snapshot: {
        kind: 'table', columns: [{ key: 'count', label: 'Count' }], rows: [{ count: 3 }],
      } } }, (args, scope, mutation) => charts.save({
        scope, title: text(args.title, 'title'), ...folder(args.folderId), ...chartMetadata(args), snapshot: args.snapshot, source: { runId: mutation.runId },
      }, mutation)),
    make(chartDiscovery.change, false,
      { id, expectedRevision: str('Current revision from the saved chart record.'),
        change: { type: 'object', description: 'The action to apply to the saved item.', required: ['kind'], properties: {
        kind: { enum: changes.kinds },
        title, ...changes.properties, pinned: arg.boolean({ description: 'Whether to pin the saved item when kind is pin.' }),
      }, additionalProperties: false } }, ['id', 'expectedRevision', 'change'], {
        inputExample: { id: 'example-chart', expectedRevision: 'example-revision', change: { kind: 'rename', title: 'Example totals' } },
        usageNotes: 'Use the chart ID and current revision returned by chart.get.',
      }, changes.apply),
  ];
}
