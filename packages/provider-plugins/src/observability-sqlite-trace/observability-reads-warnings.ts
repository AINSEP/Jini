/** @file Warnings about work that does not stop. The saved events are put together into one row for
 * each warning: it starts when it is shown and takes in what is said about it afterwards. */
import type { ObservabilityQuery, ObservabilityRows, RunawayWarningRow } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import {
  all, limitOf, none, numberOf, ofVersion, page, textOf, within, type ReadContext,
} from './observability-read-context.js';

/** What a warning's first event adds to. */
const NOTHING_SAID: Pick<RunawayWarningRow, 'interrupted' | 'since' | 'value' | 'limit' | 'memoryValue'> = {
  interrupted: false, since: null, value: null, limit: null, memoryValue: null,
};

function rowOf(event: SqliteTraceRow, before: RunawayWarningRow | undefined): RunawayWarningRow {
  const said = before ?? NOTHING_SAID;
  return {
    role: String(event.role), cause: textOf(event.cause) as RunawayWarningRow['cause'],
    callKind: textOf(event.call_kind), name: textOf(event.name),
    at: Number(event.at), state: event.state === 'ended' ? 'ended' : 'ongoing',
    interrupted: event.state === 'interrupted' || said.interrupted,
    since: numberOf(event.since) ?? said.since,
    value: numberOf(event.value) ?? said.value,
    limit: numberOf(event.limit_value) ?? said.limit,
    memoryValue: (textOf(event.memory_value) as RunawayWarningRow['memoryValue']) ?? said.memoryValue,
  };
}

/** `events` are oldest first. */
function warningsOf(events: readonly SqliteTraceRow[]): RunawayWarningRow[] {
  const warnings: RunawayWarningRow[] = [];
  const latest = new Map<string, number>();
  for (const event of events) {
    const key = JSON.stringify([event.role, event.cause, event.call_kind, event.name]);
    const index = event.state === 'shown' ? undefined : latest.get(key);
    if (index === undefined) latest.set(key, warnings.push(rowOf(event, undefined)) - 1);
    else warnings[index] = rowOf(event, warnings[index]);
  }
  return warnings;
}

/** A warning with a saved end is in the range when that end is. One still going on lasts until now, so
 * it is in every range that does not end before it began. */
export function readWarnings(context: ReadContext, query: ObservabilityQuery): ObservabilityRows<RunawayWarningRow> {
  const limit = limitOf(query, 200, 2_000);
  if (!context.tables.has('runaway_warnings')) return none();
  // Events before the range are read too: they say when a warning that ends inside it began.
  const condition = all([within('at', { ...query, since: 0 }, context), ofVersion('launch_id', query, context)]);
  const events = context.query(`SELECT * FROM runaway_warnings WHERE ${condition.sql} ORDER BY at DESC, rowid DESC LIMIT ?`,
    [...condition.params, context.scanLimit + 1]);
  const [since] = within('at', query, context).params;
  const rows = warningsOf(events.slice(0, context.scanLimit).reverse())
    .filter(row => row.state === 'ongoing' || row.at >= Number(since)).sort((left, right) => right.at - left.at);
  const result = page(rows, limit);
  return events.length > context.scanLimit ? { ...result, truncated: true } : result;
}
