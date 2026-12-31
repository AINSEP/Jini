import { createMappedChartStore, type ChartRecordStore } from './mapped-chart-store.js';
import type { ChartKey, ChartStore, SavedChart } from './saved-charts.js';

type Seed = Omit<SavedChart, 'revision'>;
type Patch = Record<string, unknown>;
type Value = string | number | null;
interface Database {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...values: Value[]): unknown;
    all(...values: Value[]): unknown[];
    run(...values: Value[]): { changes: number | bigint };
  };
}
interface Row { chartId: string; token: string; body: string; prior: string | null }
const defaults = { table: 'saved_charts', scope: 'scope', id: 'id', revision: 'revision', data: 'data', previous: 'previous' };

function quote(name: string) {
  return '"' + name.replaceAll('"', '""') + '"';
}

function atomic<T>(db: Database, work: () => T): T {
  db.exec('SAVEPOINT saved_chart_write');
  try {
    const value = work();
    db.exec('RELEASE saved_chart_write');
    return value;
  } catch (error) {
    db.exec('ROLLBACK TO saved_chart_write');
    db.exec('RELEASE saved_chart_write');
    throw error;
  }
}

function decode(row: Row): SavedChart {
  return { ...JSON.parse(row.body), id: row.chartId, revision: row.token };
}

function applyPatch(current: SavedChart, changes: Patch): Seed {
  const { revision: _revision, ...data } = current;
  const next: Record<string, unknown> = { ...data };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return next as Seed;
}

/** Host owns the schema and connection. Use TEXT columns with a unique (scope,id)
 * key. Data contains the chart JSON. SQL NULL previous means no known history,
 * JSON null marks an insertion. Supply a unique revision for every write. */
export function createSqliteChartStore({ db, mintRevision, validateFolder }: {
  db: Database;
  mintRevision: () => string;
  validateFolder: (input: { scope: string; folderId: string }) => void;
}, { names = {} }: { names?: Partial<typeof defaults> } = {}): ChartStore {
  const n = { ...defaults, ...names };
  const table = quote(n.table);
  const scope = quote(n.scope);
  const id = quote(n.id);
  const revision = quote(n.revision);
  const data = quote(n.data);
  const previous = quote(n.previous);
  const select = `SELECT ${id} AS chartId, ${revision} AS token, ${data} AS body, ${previous} AS prior FROM ${table}`;
  const predicate = `${scope} = ? AND ${id} = ?`;
  const find = db.prepare(`${select} WHERE ${predicate}`);
  const insert = db.prepare(`INSERT INTO ${table} (${scope},${id},${revision},${data},${previous}) VALUES (?,?,?,?,'null')`);
  const update = db.prepare(`UPDATE ${table} SET ${previous} = ${data}, ${data} = ?, ${revision} = ?
    WHERE ${predicate} AND ${revision} = ?`);

  function read(key: ChartKey) {
    return find.get(key.scope, key.id) as Row | undefined;
  }

  function add(owner: string, chart: Seed): SavedChart {
    if (chart.folderId != null) validateFolder({ scope: owner, folderId: chart.folderId });
    const token = mintRevision();
    insert.run(owner, chart.id, token, JSON.stringify(chart));
    return { ...chart, revision: token };
  }

  const records: ChartRecordStore<SavedChart, Seed, Patch> = {
    async get(key) {
      const row = read(key);
      return row ? decode(row) : null;
    },
    async list(input) {
      const clauses = [`${scope} = ?`, `coalesce(json_extract(${data}, '$.trashed'), 0) = 0`];
      const args: Value[] = [input.scope];
      if (input.folderId !== undefined) {
        clauses.push(`json_extract(${data}, '$.folderId') IS ?`);
        args.push(input.folderId);
      }
      if (input.cursor !== undefined) {
        clauses.push(`${id} > ?`);
        args.push(input.cursor);
      }
      const query = db.prepare(`${select} WHERE ${clauses.join(' AND ')} ORDER BY ${id} LIMIT ?`);
      const rows = query.all(...args, input.limit + 1) as Row[];
      const items = rows.slice(0, input.limit).map(decode);
      return { items, nextCursor: rows.length > input.limit ? items.at(-1)?.id ?? null : null };
    },
    async insert(input) {
      return atomic(db, () => add(input.scope, input.row));
    },
    async write(input, edit) {
      return atomic(db, () => {
        const row = read(input);
        if (!row || row.token !== input.expectedRevision) return null;
        const current = decode(row);
        const change = edit({ current, ...(row.prior === null ? {} : { previous: JSON.parse(row.prior) }) });
        if (!change) return null;
        if (change.kind === 'duplicate') return add(input.scope, change.row);
        const body = change.kind === 'restore' ? change.previous : applyPatch(current, change.patch);
        const next = { ...body, id: input.id, updatedAt: input.now };
        const token = mintRevision();
        if (token === row.token) throw new Error('A chart write needs a fresh revision.');
        const result = update.run(JSON.stringify(next), token, input.scope, input.id, row.token);
        if (Number(result.changes) !== 1) throw new Error('The saved chart changed during the write.');
        return { ...next, revision: token };
      });
    },
  };
  return createMappedChartStore({ records, mapping: {
    read: chart => chart, create: chart => chart, patch: (_row, patch) => ({ ...patch }),
  } });
}
