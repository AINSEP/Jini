/** @file The server log lines that go with one stored error: those naming it or its trace, or, when
 * none does, those logged around the same time, said to be only that. */
import { useState } from 'react';
import type { ErrorOccurrenceRow } from '@jini-ai/core/contracts/observability-module';
import type { ServerLogEntry, ServerLogFilters, ServerLogsResult } from '@jini-ai/core/contracts/site/platform-server-logs';
import { logLineKey, serverLogColumns } from './columns-lists.js';
import { RowList, columnContext, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

const LINES = 50;
const AROUND_MS = 5_000;

type ReadLogs = (filters: ServerLogFilters) => Promise<ServerLogsResult>;

function distinctByTime(entries: readonly ServerLogEntry[]): readonly ServerLogEntry[] {
  const once = [...new Map(entries.map(entry => [logLineKey(entry), entry])).values()];
  // Both queries can return lines from the same millisecond in a different order than capture.
  return once.sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.seq - right.seq);
}

/** The same choice of lines as the agent's error lookup makes. */
async function errorLogs(read: ReadLogs, { errorId, traceId, at }: ErrorOccurrenceRow) {
  const found = await Promise.all([{ errorId }, ...(traceId === null ? [] : [{ traceId }])].map(filters => read({ ...filters, limit: LINES })));
  const linked = distinctByTime(found.flatMap(result => result.entries));
  const around = linked.length > 0 ? undefined : await read({
    sinceIso: new Date(at - AROUND_MS).toISOString(), untilIso: new Date(at + AROUND_MS).toISOString(), limit: LINES,
  });
  const results = around === undefined ? found : [around];
  return {
    rows: around === undefined ? linked.slice(-LINES) : around.entries,
    truncated: linked.length > LINES || results.some(result => result.truncated),
    ...(results.every(result => result.capturing) ? {} : { recording: false }),
    around: around !== undefined && around.entries.length > 0,
  };
}

function ErrorLogs({ context, row, useReadHook = useRead }: ReadHooked & { context: Context; row: ErrorOccurrenceRow }) {
  const { translate } = context.slots;
  const state = useReadHook(() => errorLogs(context.data.readServerLogs!, row), context.scope);
  return (
    <>
      {state.value?.around === true ? (
        <p className="jini-obs-note">{translate('These lines were logged around the same time. They may not belong to this error.')}</p>
      ) : null}
      <RowList state={state} context={context} specs={serverLogColumns(columnContext(context))} rowKey={logLineKey}
        text={{ caption: 'Server logs', empty: 'No server log lines were found for this error.' }} />
    </>
  );
}

/** A button that shows one error's log lines under it. Nothing when the host cannot read them. */
export function LogsToggle({ context, row }: { context: Context; row: ErrorOccurrenceRow }) {
  const [open, setOpen] = useState(false);
  if (context.data.readServerLogs === undefined) return null;
  return (
    <div className="jini-obs-toggle">
      <button type="button" className="jini-obs-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {context.slots.translate(open ? 'Hide logs' : 'Show logs')}
      </button>
      {open ? <ErrorLogs context={context} row={row} /> : null}
    </div>
  );
}
