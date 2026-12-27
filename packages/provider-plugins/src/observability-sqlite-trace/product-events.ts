import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilityQuery, ObservabilityRows, ProductUsageRow } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceTags } from './contract.js';
import { all, equals, limitOf, none, ofVersion, within, type ReadContext } from './observability-read-context.js';
import { createSignalTable } from './signal-tables.js';
import type { SignalQueue } from './signal-sink.js';

const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const TABLE = createSignalTable('product_events');

/** Local usage counts need only the fixed event label and its time. */
export function createLocalProductAnalytics({ queue, tags, launchId }: {
  queue: Pick<SignalQueue, 'writeGroup'>;
  tags: SqliteTraceTags;
  launchId: string | null;
}): ProductAnalyticsPort {
  return {
    capture({ name }) {
      // Match the existing analytics label format so arbitrary event text is outside the contract.
      if (typeof name !== 'string' || !EVENT_NAME.test(name)) return;
      const params = [tags.app, tags.scenario, tags.commit, launchId, Date.now(), name];
      queue.writeGroup(() => [...TABLE, {
        sql: 'INSERT INTO product_events (app, scenario, "commit", launch_id, at, name) VALUES (?, ?, ?, ?, ?, ?)',
        params,
      }]);
    },
    identify() {},
  };
}

export function readProductUsage(context: ReadContext, query: ObservabilityQuery, app?: string): ObservabilityRows<ProductUsageRow> {
  // Existing files and installations with no captured events have no table yet.
  if (!context.tables.has('product_events')) return none();
  const filter = all([within('at', query, context), ofVersion('launch_id', query, context), equals('app', app)]);
  const limit = limitOf(query, 100, 500);
  const newest = `FROM product_events WHERE ${filter.sql} ORDER BY at DESC, rowid DESC`;
  const sampled = context.query(`SELECT 1 ${newest} LIMIT 1 OFFSET ?`, [...filter.params, context.scanLimit]).length > 0;
  const records = context.query(`SELECT name, COUNT(*) AS count, MIN(at) AS first_seen_at, MAX(at) AS last_seen_at
    FROM (SELECT name, at ${newest} LIMIT ?)
    GROUP BY name ORDER BY count DESC, name ASC LIMIT ?`, [...filter.params, context.scanLimit, limit + 1]);
  return {
    truncated: sampled || records.length > limit,
    rows: records.slice(0, limit).map(row => ({
      name: String(row.name), count: Number(row.count), sampled,
      firstSeenAt: Number(row.first_seen_at), lastSeenAt: Number(row.last_seen_at),
    })),
  };
}
