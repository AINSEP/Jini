/** @file Durations grouped by name: server requests, database queries, calls to outside services and
 * the AI's tool calls. They differ only in the kind asked for and the words used. */
import { timingColumns, type TimingWords } from './columns.js';
import { RowList, columnContext, timeQuery, type Context, type ListText } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

/** Made once per kind, outside rendering, so that a panel is the same component every time. */
function timingPanel({ kind, words, text }: { kind: string; words: TimingWords; text: ListText }) {
  return function Timings(context: Context & ReadHooked) {
    const { useReadHook = useRead } = context;
    const state = useReadHook(() => context.data.readTimings!({ ...timeQuery(context.scope), kinds: [kind] }), context.scope);
    return <RowList state={state} context={context} specs={timingColumns(columnContext(context), words)}
      rowKey={row => `${row.kind}/${row.name}`} text={text} />;
  };
}

export const Requests = timingPanel({ kind: 'http.request', words: { name: 'Route', count: 'Requests' },
  text: { caption: 'Server requests', empty: 'No server requests in this time range.' } });

export const Queries = timingPanel({ kind: 'db.query', words: { name: 'Query', count: 'Queries' },
  text: { caption: 'Database queries', empty: 'No database queries in this time range.' } });

export const OutsideCalls = timingPanel({ kind: 'http.outbound', words: { name: 'Service', count: 'Calls' },
  text: { caption: 'Calls to outside services', empty: 'No calls to outside services in this time range.' } });

export const Tools = timingPanel({ kind: 'tool_call', words: { name: 'Tool', count: 'Calls' },
  text: { caption: 'Tool calls', empty: 'No tool calls in this time range.' } });
