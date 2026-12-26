import type {
  ChartKey, ChartList, ChartMetadataPatch, ChartMutation, ChartStore, ChartWrite, SavedChart,
} from './saved-charts.js';

type ChartSeed = Omit<SavedChart, 'revision'>;
type ChartPatch = ChartMetadataPatch & Partial<Pick<SavedChart, 'snapshot' | 'pinned' | 'trashed'>>;
type PageInput = ChartList & { limit: number };
type RowPage<Row> = { readonly items: readonly Row[]; readonly nextCursor: string | null };

export interface ChartRecordMapping<Row, NewRow, Patch> {
  /** Project the original ID, revision and exact saved spec from the host's record. */
  read(row: Row): SavedChart;
  create(chart: ChartSeed): NewRow;
  /** Map only fields present in the patch. Use the current row for nested metadata fields. */
  patch(row: Row, patch: ChartPatch): Patch;
}

export type ChartRecordWrite<Row, NewRow, Patch> =
  | { readonly kind: 'patch'; readonly patch: Patch }
  | { readonly kind: 'duplicate'; readonly id: string; readonly row: NewRow }
  | { readonly kind: 'restore'; readonly previous: Row };

export interface ChartRecordStore<Row, NewRow, Patch> {
  insert(input: { scope: string; id: string; row: NewRow; mutation?: ChartMutation }): Promise<Row>;
  get(input: ChartKey): Promise<Row | null>;
  list(input: PageInput): Promise<RowPage<Row>>;
  search?(input: PageInput & { words: readonly string[] }): Promise<RowPage<Row>>;
  /** Scope and compare the full native revision before calling edit. The current record and its
   * prior version must come from the same transaction. Null previous means the revision was an
   * insert; undefined means no recorded history. Never modify current on a duplicate.
   *
   * Patch the current row in place, leaving unmapped fields and links intact. Restore the prior
   * native row under the same ID with a fresh revision. Journal the before version atomically
   * for every write and keep externally referenced IDs stable through Trash and restore.
   */
  write(input: ChartWrite, edit: (state: {
    readonly current: Row;
    readonly previous?: Row | null;
  }) => ChartRecordWrite<Row, NewRow, Patch> | null): Promise<Row | null>;
}

/** Adapt the host's existing records without re-parsing legacy specs or moving linked rows. */
export function createMappedChartStore<Row, NewRow, Patch>({ records, mapping }: {
  records: ChartRecordStore<Row, NewRow, Patch>;
  mapping: ChartRecordMapping<Row, NewRow, Patch>;
}): ChartStore {
  function decode(row: Row | null): SavedChart | null {
    return row === null ? null : mapping.read(row);
  }

  function page({ items, nextCursor }: RowPage<Row>) {
    return {
      items: items.map(row => {
        const { snapshot: _snapshot, ...summary } = mapping.read(row);
        return summary;
      }),
      nextCursor,
    };
  }

  function patch(row: Row, changes: ChartPatch): ChartRecordWrite<Row, NewRow, Patch> {
    return { kind: 'patch', patch: mapping.patch(row, changes) };
  }

  return {
    async insert({ scope, chart, mutation }) {
      const row = await records.insert({ scope, id: chart.id, row: mapping.create(chart), ...(mutation ? { mutation } : {}) });
      return mapping.read(row);
    },
    async get(key) {
      return decode(await records.get(key));
    },
    async list(input) {
      return page(await records.list(input));
    },
    ...(records.search ? { async search(input) { return page(await records.search!(input)); } } : {}),
    async editMetadata({ patch: changes, ...input }) {
      return decode(await records.write(input, ({ current }) => patch(current, changes)));
    },
    async replace({ snapshot, ...input }) {
      return decode(await records.write(input, ({ current }) => patch(current, { snapshot })));
    },
    async change({ change, duplicateId, ...input }) {
      return decode(await records.write(input, ({ current }) => {
        switch (change.kind) {
          case 'duplicate': {
            if (!duplicateId) throw new Error('A new chart ID is required to duplicate a saved chart.');
            const saved = mapping.read(current);
            const { revision: _revision, ...chart } = saved;
            const row = mapping.create({
              ...chart, id: duplicateId, title: change.title ?? chart.title, createdAt: input.now, updatedAt: input.now,
              pinned: false, trashed: false,
            });
            return { kind: 'duplicate', id: duplicateId, row };
          }
          case 'rename': return patch(current, { title: change.title });
          case 'pin': return patch(current, { pinned: change.pinned });
          case 'trash': return patch(current, { trashed: true });
          case 'restore': return patch(current, { trashed: false });
        }
      }));
    },
    async undo(input) {
      return decode(await records.write(input, ({ current, previous }) => {
        if (previous === undefined) return null;
        // Undo creation by moving the row to Trash so existing references retain their ID.
        if (previous === null) return patch(current, { trashed: true });
        return { kind: 'restore', previous };
      }));
    },
  };
}
