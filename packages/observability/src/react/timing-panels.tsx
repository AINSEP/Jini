/** @file Durations grouped by name: server requests, database queries, calls to outside services and
 * the AI's tool calls. They differ only in the kind asked for and the words used. */
import { useState } from 'react';
import { timingColumns, type TimingWords } from './columns.js';
import { NOTHING_MATCHES, Search, useWorthFiltering } from './filters.js';
import { columnContext, timeQuery, type Context, type ListText } from './row-list.js';
import { TimingList } from './timing-examples.js';
import { useRead, type ReadHooked } from './use-read.js';

/** Made once per kind, outside rendering, so that a panel is the same component every time. */
function timingPanel({ kind, list, words, text }: { kind: string; list: string; words: TimingWords; text: ListText }) {
  return function Timings(context: Context & ReadHooked) {
    const { useReadHook = useRead } = context;
    const [name, setName] = useState('');
    const state = useReadHook(() => context.data.readTimings!(
      { ...timeQuery(context.scope), kinds: [kind], ...(name === '' ? {} : { nameContains: name }) },
    ), context.scope, name);
    const worth = useWorthFiltering(state, name !== '');
    return <TimingList state={state} context={context} list={list} specs={timingColumns(columnContext(context), words)}
      text={name === '' ? text : { ...text, empty: NOTHING_MATCHES }}
      filters={worth ? <div className="jini-obs-filters"><Search label={context.slots.translate('Search by name')} search={setName} /></div> : null} />;
  };
}

export const Requests = timingPanel({ kind: 'http.request', list: 'server/requests', words: { name: 'Route', count: 'Requests' },
  text: { caption: 'Server requests', empty: 'No server requests in this time range.' } });

export const Queries = timingPanel({ kind: 'db.query', list: 'database/queries', words: { name: 'Query', count: 'Queries' },
  text: { caption: 'Database queries', empty: 'No database queries in this time range.' } });

export const OutsideCalls = timingPanel({ kind: 'http.outbound', list: 'outside/calls', words: { name: 'Service', count: 'Calls' },
  text: { caption: 'Calls to outside services', empty: 'No calls to outside services in this time range.' } });

export const Tools = timingPanel({ kind: 'tool_call', list: 'ai/tools', words: { name: 'Tool', count: 'Calls' },
  text: { caption: 'Tool calls', empty: 'No tool calls in this time range.' } });
