import { ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import type { JsonValue } from '@jini-ai/core/primitives';

export type VisualizationSnapshot = { kind: 'chart'; spec: ChartSpec } | {
  kind: 'table'; columns: readonly { key: string; label: string }[]; rows: readonly Record<string, JsonValue>[];
};
export type ChartChange = { kind: 'rename'; title: string } | { kind: 'duplicate'; title?: string } |
  { kind: 'pin'; pinned: boolean } | { kind: 'trash' } | { kind: 'restore' };
interface ChartSource { readonly runId?: string; readonly chatId?: string; readonly timeRange?: { from: string; to: string } }
interface ChartMutation { readonly actorId: string; readonly executionId: string; readonly runId: string }
interface ChartKey { scope: string; id: string }
export interface SavedChart {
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
type ChartList = { scope: string; folderId?: string | null; limit?: number; cursor?: string };
export interface ChartStore {
  /** Validate any opaque folder reference in this scope. The host assigns the first revision. */
  insert(input: { scope: string; chart: Omit<SavedChart, 'revision'>; mutation?: ChartMutation }): Promise<SavedChart>;
  get(input: ChartKey): Promise<SavedChart | null>;
  list(input: ChartList & { limit: number }): Promise<{ items: readonly Omit<SavedChart, 'snapshot'>[]; nextCursor: string | null }>;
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
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return invalid(`${field} must be text from 1 to 256 characters.`);
  return value.trim();
}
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

export function createSavedCharts({ store, parseChart, mintId, now }: {
  store: ChartStore; parseChart: (raw: unknown) => ChartSpec; mintId: () => string; now: () => string;
}) {
  return {
    save(input: { scope: string; title: string; snapshot: unknown; folderId?: string | null; source?: ChartSource }, mutation?: ChartMutation) {
      const at = now();
      return store.insert({ scope: input.scope, chart: {
        id: mintId(), title: text(input.title, 'chart title'), snapshot: parseSnapshot(input.snapshot, parseChart),
        ...folder(input.folderId), ...(input.source ? { source: input.source } : {}),
        createdAt: at, updatedAt: at, pinned: false, trashed: false,
      }, ...(mutation ? { mutation } : {}) });
    },
    list(input: ChartList) {
      const limit = input.limit ?? 25;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return invalid('Chart limit must be 1–100.');
      return store.list({ ...input, limit });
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

export function createSavedChartToolRegistrations({ charts, policy }: { charts: ReturnType<typeof createSavedCharts>; policy: ToolPolicy }): ToolRegistration[] {
  const str = { type: 'string', minLength: 1 };
  const nullable = { anyOf: [str, { type: 'null' }] };
  const useChartId = 'Use the ID of a chart or table returned by chart.list.';
  const make = (id: string, description: string, readOnly: boolean, properties: Record<string, unknown>, required: string[],
    example: { inputExample: Readonly<Record<string, JsonValue>>; usageNotes?: string },
    call: (input: Record<string, unknown>, scope: string, mutation: ChartMutation) => Promise<unknown>): ToolRegistration => ({
    policy, descriptor: { id, description, readOnly, sideEffects: readOnly ? 'none' : 'mutates-durable-state',
      inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...example },
    handler: ({ input, principal, executionId, run, signal }) => {
      signal.throwIfAborted();
      const args = fields(input);
      return call(args, principal.id, { actorId: principal.id, executionId, runId: run.id });
    },
  });
  return [
    make('chart.list', 'List saved visualizations.', true,
      { folderId: nullable, cursor: str, limit: { type: 'integer', minimum: 1, maximum: 100 } }, [], { inputExample: { limit: 20 } }, (args, scope) => charts.list({
        scope, ...folder(args.folderId), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      })),
    make('chart.get', 'Read the saved chart or table record.', true,
      { id: str }, ['id'], { inputExample: { id: 'example-chart' }, usageNotes: useChartId }, (args, scope) => charts.get({ scope, id: text(args.id, 'id') })),
    make('chart.open', 'Open saved data in the existing chart or table renderer.', true,
      { id: str }, ['id'], { inputExample: { id: 'example-chart' }, usageNotes: useChartId }, (args, scope) => charts.open({ scope, id: text(args.id, 'id') })),
    make('chart.save', 'Save a chart spec with data or a data-only table.', false,
      { title: str, folderId: nullable, snapshot: { type: 'object', properties: {
        kind: { enum: ['chart', 'table'] }, spec: { type: 'object' }, columns: { type: 'array' }, rows: { type: 'array' },
      }, required: ['kind'] } }, ['title', 'snapshot'], { inputExample: { title: 'Example totals', snapshot: {
        kind: 'table', columns: [{ key: 'count', label: 'Count' }], rows: [{ count: 3 }],
      } } }, (args, scope, mutation) => charts.save({
        scope, title: text(args.title, 'title'), ...folder(args.folderId), snapshot: args.snapshot, source: { runId: mutation.runId },
      }, mutation)),
    make('chart.change', 'Rename, duplicate, pin, trash or restore a saved visualization.', false,
      { id: str, expectedRevision: str, change: { type: 'object', required: ['kind'], properties: {
        kind: { enum: ['rename', 'duplicate', 'pin', 'trash', 'restore'] }, title: str, pinned: { type: 'boolean' },
      }, additionalProperties: false } }, ['id', 'expectedRevision', 'change'], {
        inputExample: { id: 'example-chart', expectedRevision: 'example-revision', change: { kind: 'rename', title: 'Example totals' } },
        usageNotes: 'Use the chart ID and current revision returned by chart.get.',
      }, (args, scope, mutation) => charts.change({
        scope, id: text(args.id, 'id'), expectedRevision: text(args.expectedRevision, 'expectedRevision'), change: parseChange(args.change),
      }, mutation)),
  ];
}
