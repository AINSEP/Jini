import type { SqliteTraceDatabase } from './contract.js';
import type { TraceRetention } from './retention-policy.js';

type Limits = NonNullable<TraceRetention['tableLimits']>;
const ORDER = [
  'resource_samples', 'process_samples', 'page_paints', 'product_events', 'startup_steps',
  'run_timings', 'run_retries', 'spans', 'turns', 'tool_calls', 'runs', 'job_runs',
  'freezes', 'runaway_warnings', 'launches', 'errors', 'crashes',
];

export function checkedTableLimits(value: unknown): Limits | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected table retention limits.');
  const entries = Object.entries(value);
  for (const [table, limit] of entries) {
    if (!ORDER.includes(table)) throw new TypeError('Unknown trace retention table.');
    checkLimit(limit);
  }
  return entries.length ? Object.fromEntries(entries) as Limits : undefined;
}

function checkLimit(limit: unknown) {
  if (!limit || typeof limit !== 'object' || Array.isArray(limit)) throw new TypeError('Expected a table limit.');
  for (const [key, value] of Object.entries(limit)) {
    if (!['maxAgeMs', 'maxBytes'].includes(key) || !Number.isSafeInteger(value) || value < 1) {
      throw new RangeError('Table limits must be positive integer ages or byte counts.');
    }
  }
}

// Drivers without dbstat can still measure stored values. Table names come only from ORDER.
async function valueBytes(db: SqliteTraceDatabase, table: string) {
  const columns = await db.query({ sql: 'SELECT name FROM pragma_table_info(?)', params: [table] });
  const sizes = columns.map(({ name }) => {
    const field = '"' + String(name).replaceAll('"', '""') + '"';
    return `coalesce(length(CAST(${field} AS BLOB)), 0)`;
  });
  const [row] = await db.query({ sql: `SELECT coalesce(sum(${sizes.join(' + ')}), 0) AS bytes FROM ${table}` });
  return Number(row?.bytes);
}

// Count record payload, excluding empty space that deleting more rows cannot reclaim.
// The overall budget still includes allocated pages and indexes.
async function exceeds(db: SqliteTraceDatabase, table: string, maxBytes: number | undefined) {
  if (maxBytes === undefined) return false;
  const [module] = await db.query({ sql: "SELECT 1 FROM pragma_module_list WHERE name = 'dbstat'" });
  if (!module) return await valueBytes(db, table) > maxBytes;
  const [row] = await db.query({
    sql: 'SELECT coalesce(sum(payload), 0) AS bytes FROM dbstat WHERE name = ? AND aggregate = 1',
    params: [table],
  });
  return Number(row?.bytes) > maxBytes;
}

interface Policy {
  db: SqliteTraceDatabase;
  limits: Limits;
  tables: readonly string[];
  now: number;
  cutoff: number;
  pressure: boolean;
}

/** Expiry first, then local excess, then file pressure. Each tier uses a fixed source order. */
export async function* retentionSteps(input: Policy) {
  const tables = ORDER.filter(name => input.tables.includes(name));
  const rules = tables.map(table => {
    const age = input.limits[table]?.maxAgeMs;
    return { table, cutoff: age === undefined ? input.cutoff : input.now - age };
  });
  for (const rule of rules) yield { ...rule, pressure: false, reserved: false };
  for (const rule of rules) {
    if (!await exceeds(input.db, rule.table, input.limits[rule.table]?.maxBytes)) continue;
    yield { ...rule, pressure: true, reserved: false };
    if (rule.table === 'job_runs') yield { ...rule, pressure: true, reserved: true };
  }
  if (input.pressure) yield* filePressure(rules);
}

function* filePressure(rules: readonly { table: string; cutoff: number }[]) {
  for (const rule of rules) {
    if (!['errors', 'crashes'].includes(rule.table)) yield { ...rule, pressure: true, reserved: false };
  }
  for (const rule of rules) {
    if (['job_runs', 'errors', 'crashes'].includes(rule.table)) yield { ...rule, pressure: true, reserved: true };
  }
}
