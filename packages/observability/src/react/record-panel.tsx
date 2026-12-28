import { useRef, useState } from 'react';
import type { DeclaredRecord, ObservabilityPageData, RecordInput, RecordKind } from '@jini-ai/core/contracts/observability-module';
import { formatTime } from './model.js';
import { Failure, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

function envelopeDetails(row: DeclaredRecord, translate: (key: string) => string) {
  return [
    ['Record ID', row.id], ['Application', row.app], ['Version', row.version], ['Launch', row.launchId],
    ['Trace', row.traceId], ['Run', row.runId], ['Test run', row.testRunId],
    ['Duration', row.durationMs === null ? null : `${row.durationMs} ms`],
  ].filter(([, value]) => value !== null).map(([key, value]) => <div key={key}><dt>{translate(key!)}</dt><dd>{value}</dd></div>);
}

function RecordDetails({ row, kind, context }: { row: DeclaredRecord; kind: RecordKind; context: Context }) {
  const { translate } = context.slots;
  return <details>
    <summary>{formatTime({ at: row.at, locale: context.locale })} · {row.failed ? translate('Failed') : row.outcome ?? row.id}</summary>
    <dl>
      {envelopeDetails(row, translate)}
      {Object.entries(row.fields).map(([name, value]) => {
        const field = kind.fields[name];
        return <div key={name}><dt>{name}</dt>
          <dd>{field?.type === 'shortText' ? <small>{translate('Untrusted text')} </small> : null}
            {String(value)}{field?.type === 'number' ? ' ' + field.unit : ''}</dd></div>;
      })}
    </dl>
  </details>;
}

function KindRecords({ context, kind, useReadHook = useRead }: { context: Context; kind: RecordKind } & ReadHooked) {
  const { translate } = context.slots;
  const [outcome, setOutcome] = useState<NonNullable<RecordInput['outcome']> | ''>('');
  const [latest, setLatest] = useState(false);
  const query = { ...timeQuery(context.scope), kind: kind.name, limit: 50, latest, ...(outcome ? { outcome } : {}) };
  const rows = useReadHook(() => context.data.readRecords!(query), context.scope, JSON.stringify(query));
  return <>
    <label>{translate('Outcome')} <select value={outcome} onChange={event => setOutcome(event.target.value as typeof outcome)}>
      <option value="">{translate('All outcomes')}</option>
      <option value="succeeded">{translate('Succeeded')}</option>
      <option value="failed">{translate('Failed')}</option>
      <option value="cancelled">{translate('Canceled')}</option>
    </select></label>
    {kind.latestBy ? <label><input type="checkbox" checked={latest} onChange={event => setLatest(event.target.checked)} /> {translate('Latest per ID')}</label> : null}
    <RecordList context={context} kind={kind} rows={rows} />
  </>;
}

function RecordList({ context, kind, rows }: {
  context: Context; kind: RecordKind; rows: ReturnType<typeof useRead<{ rows: readonly DeclaredRecord[]; truncated: boolean }>>;
}) {
  const { translate } = context.slots;
  if (rows.error) return <Failure failure={rows.error} retry={rows.retry} translate={translate} />;
  if (!rows.value) return <p role="status">{translate('Loading')}</p>;
  if (rows.value.rows.length === 0) return <p>{translate('No records match the filters.')}</p>;
  return <>
    {rows.value.rows.map(row => <RecordDetails key={row.id} row={row} kind={kind} context={context} />)}
    {rows.value.truncated ? <p>{translate('Showing the most recent records.')}</p> : null}
  </>;
}

/**
 * Whether the app declares a record kind, asked before the tab is offered: a server with none answers
 * an empty list or has no such route. A later failed answer keeps the tab, where the failure is shown.
 */
export function useDeclaredKinds({ data, asked }: { data: ObservabilityPageData; asked: unknown }): boolean {
  const read = useRead(async () => (data.readRecordKinds ? (await data.readRecordKinds()).kinds.length : 0), asked);
  const declared = useRef(false);
  if (read.value !== undefined) declared.current = read.value > 0;
  return declared.current;
}

export function DeclaredRecordsPanel({ useReadHook = useRead, ...context }: Context & ReadHooked) {
  const { translate } = context.slots;
  const kinds = useReadHook(() => context.data.readRecordKinds!(), context.scope);
  const [name, setName] = useState('');
  if (kinds.error) return <Failure failure={kinds.error} retry={kinds.retry} translate={translate} />;
  if (!kinds.value) return <p role="status">{translate('Loading')}</p>;
  const selected = kinds.value.kinds.find(kind => kind.declaration.name === name) ?? kinds.value.kinds[0];
  if (!selected) return <p>{translate('No record kinds are declared.')}</p>;
  const dropped = { ...selected.dropped, ...kinds.value.droppedUnknown };
  return <>
    <label>{translate('Record kind')} <select value={selected.declaration.name} onChange={event => setName(event.target.value)}>
      {kinds.value.kinds.map(({ declaration }) => <option key={declaration.name} value={declaration.name}>{declaration.title}</option>)}
    </select></label>
    {Object.entries(dropped).map(([reason, count]) => <p key={reason}>{translate('Dropped records')} · {translate(reason)} · {count}</p>)}
    <KindRecords key={selected.declaration.name} context={context} kind={selected.declaration} useReadHook={useReadHook} />
  </>;
}
