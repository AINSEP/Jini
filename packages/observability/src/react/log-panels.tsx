/** @file Two reads the host answers from its own records rather than from the trace store: what the
 * server logged, and the times the agent had no tool for what it was doing. */
import { useState } from 'react';
import type { ObservabilityToolGap } from '@jini-ai/core/contracts/observability-module';
import type { ServerLogLevel } from '@jini-ai/core/contracts/site/platform-server-logs';
import { logLineKey, serverLogColumns, toolGapColumns } from './columns-lists.js';
import { NOTHING_MATCHES, Search, useWorthFiltering, type WorthFilteringHooked } from './filters.js';
import { RowList, columnContext, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

const LISTED = 200;

/** Each choice is the lowest level shown. */
const LEVELS: readonly (readonly [string, string])[] = [
  ['', 'All levels'], ['info', 'Information and above'], ['warn', 'Warnings and errors'], ['error', 'Errors only'],
];

function logQuery({ since, until }: Context['scope'], level: string, contains: string) {
  return {
    limit: LISTED,
    ...(since === 0 ? {} : { sinceIso: new Date(since).toISOString() }),
    ...(until === undefined ? {} : { untilIso: new Date(until).toISOString() }),
    ...(level === '' ? {} : { level: level as ServerLogLevel }),
    ...(contains === '' ? {} : { contains }),
  };
}

export function ServerLogs(context: Context & ReadHooked & WorthFilteringHooked) {
  const { useReadHook = useRead, useWorthFilteringHook = useWorthFiltering } = context;
  const { translate } = context.slots;
  const [level, setLevel] = useState('');
  const [contains, setContains] = useState('');
  const state = useReadHook(async () => {
    const { entries, truncated, capturing } = await context.data.readServerLogs!(logQuery(context.scope, level, contains));
    return { rows: entries, truncated, ...(capturing ? {} : { recording: false }) };
  }, context.scope, JSON.stringify([level, contains]));
  const narrowed = level !== '' || contains !== '';
  const worth = useWorthFilteringHook(state, narrowed);
  return (
    <>
      {worth ? (
        <div className="jini-obs-filters">
          <select aria-label={translate('Level')} value={level} onChange={event => setLevel(event.target.value)}>
            {LEVELS.map(([value, label]) => <option key={value} value={value}>{translate(label)}</option>)}
          </select>
          <Search label={translate('Search messages')} search={setContains} />
        </div>
      ) : null}
      <RowList state={state} context={context} specs={serverLogColumns(columnContext(context))} rowKey={logLineKey}
        text={{ caption: 'Server logs', empty: narrowed ? NOTHING_MATCHES : 'No server logs in this time range.' }} />
    </>
  );
}

/** A gap is written again under the same id once the agent explains it, so the later one wins. The
 * read takes no time range, so the range is applied here. */
export function gapRows(gaps: readonly ObservabilityToolGap[], { since, until = Infinity }: Context['scope']) {
  const newest = [...new Map(gaps.map(gap => [gap.id, gap])).values()]
    .filter(gap => Date.parse(gap.at) >= since && Date.parse(gap.at) <= until)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
  return { rows: newest.slice(0, LISTED), truncated: newest.length > LISTED };
}

export function ToolGaps(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => gapRows(await context.data.readToolGaps!(), context.scope), context.scope);
  return <RowList state={state} context={context} specs={toolGapColumns(columnContext(context))} rowKey={row => row.id}
    text={{ caption: 'Missing tools', empty: 'No missing tools in this time range.' }} />;
}
