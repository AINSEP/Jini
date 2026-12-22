import { matchRevision, pageWithRefs, requireRow, snapshot } from '../core/rows.js';
import { OfficeError } from '../core/errors.js';
import type {
  HistoryEntry, OfficeRef, OfficeTransaction, OfficeUnitOfWork,
  RevisionedStore, RevisionedTransaction, Versioned,
} from '../storage.js';

type Table<Row, Ref extends string> = {
  rows: Map<Ref, Versioned<Row, Ref>>;
  history: Map<Ref, readonly HistoryEntry[]>;
};

function change<Row, Ref extends string>(
  table: Table<Row, Ref>, ref: Ref, expectedRevision: number,
  update: (current: Versioned<Row, Ref>) => Versioned<Row, Ref>,
): Versioned<Row, Ref> {
  const current = requireRow(ref, table.rows.get(ref));
  matchRevision(ref, expectedRevision, current.revision);
  const next = { ...update(current), revision: current.revision + 1 };
  table.rows.set(ref, next);
  return snapshot(next);
}

function transactionFor<Row, Ref extends string>(
  getTable: () => Table<Row, Ref>,
): RevisionedTransaction<Row, Ref> {
  return {
    async read(ref) {
      return snapshot(getTable().rows.get(ref));
    },
    async create(ref, row) {
      const { rows } = getTable();
      // Creation preserves an existing row and its history even when the row is trashed.
      if (rows.has(ref)) {
        throw new OfficeError('already-exists', `Office record "${ref}" already exists.`);
      }
      const current = { ref, row: snapshot(row), revision: 1, trashed: false };
      rows.set(ref, current);
      return snapshot(current);
    },
    async compareAndSwap(ref, expectedRevision, row) {
      return change(getTable(), ref, expectedRevision, current => ({ ...current, row: snapshot(row) }));
    },
    async appendHistory(ref, entry) {
      const { rows, history } = getTable();
      requireRow(ref, rows.get(ref));
      history.set(ref, [...(history.get(ref) ?? []), snapshot(entry)]);
    },
    async readHistory(ref) {
      return snapshot([...(getTable().history.get(ref) ?? [])]);
    },
    async setTrash(ref, expectedRevision, trashed) {
      return change(getTable(), ref, expectedRevision, current => ({ ...current, trashed }));
    },
    async delete(ref, expectedRevision) {
      const { rows, history } = getTable();
      matchRevision(ref, expectedRevision, requireRow(ref, rows.get(ref)).revision);
      rows.delete(ref);
      history.delete(ref);
    },
  };
}

export interface MemoryUnitOfWork<Rows> extends OfficeUnitOfWork<Rows> {
  store<Entity extends keyof Rows & string>(entity: Entity): RevisionedStore<Rows[Entity], OfficeRef<Entity>>;
}

function readTable<Rows, Entity extends keyof Rows & string>(
  committed: Map<string, Table<unknown, string>>, entity: Entity,
): Table<Rows[Entity], OfficeRef<Entity>> {
  // Each entity key always selects its own row and ref types. Erase those types only in the map.
  const table = committed.get(entity) as Table<Rows[Entity], OfficeRef<Entity>> | undefined;
  return table ?? { rows: new Map(), history: new Map() };
}

async function runTransaction<Rows, T>(
  work: (tx: OfficeTransaction<Rows>) => Promise<T>,
  committed: Map<string, Table<unknown, string>>,
): Promise<T> {
  const writes: (() => void)[] = [];
  const stores = new Map<string, unknown>();
  let active = true;
  const tx: OfficeTransaction<Rows> = {
    store<Entity extends keyof Rows & string>(entity: Entity) {
      type Transaction = RevisionedTransaction<Rows[Entity], OfficeRef<Entity>>;
      const existing = stores.get(entity) as Transaction | undefined;
      // Repeated enlistment must see the same uncommitted writes.
      if (existing) return existing;
      const { rows, history } = readTable<Rows, Entity>(committed, entity);
      const table = { rows: new Map(rows), history: new Map(history) };
      const store = transactionFor(() => {
        // Retained handles must not mutate the committed snapshot after the callback finishes.
        if (!active) {
          throw new OfficeError('transaction-closed', 'The Office transaction has already finished.');
        }
        return table;
      });
      stores.set(entity, store);
      writes.push(() => committed.set(entity, table));
      return store;
    },
  };

  try {
    const result = await work(tx);
    for (const commit of writes) commit();
    return result;
  } catch (cause) {
    // Keep structured failures intact and attach a code to callback errors.
    if (cause instanceof OfficeError) throw cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new OfficeError('transaction-failed', `Office transaction rolled back. ${message}`, { cause });
  } finally {
    active = false;
  }
}

export function createMemoryUnitOfWork<Rows>(): MemoryUnitOfWork<Rows> {
  const committed = new Map<string, Table<unknown, string>>();
  let pending = Promise.resolve();

  function transact<T>(work: (tx: OfficeTransaction<Rows>) => Promise<T>): Promise<T> {
    const result = pending.then(() => runTransaction(work, committed));
    // A failed transaction releases the writer queue just like a successful one.
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    transact,
    store<Entity extends keyof Rows & string>(entity: Entity): RevisionedStore<Rows[Entity], OfficeRef<Entity>> {
      return {
        async read(ref) {
          return snapshot(readTable<Rows, Entity>(committed, entity).rows.get(ref));
        },
        async list(query) {
          const rows = [...readTable<Rows, Entity>(committed, entity).rows.values()]
            .filter(row => query.includeTrashed || !row.trashed);
          return snapshot(pageWithRefs(rows, row => row.ref, query));
        },
        transact(work) {
          return transact(tx => work(tx.store(entity)));
        },
      };
    },
  };
}
