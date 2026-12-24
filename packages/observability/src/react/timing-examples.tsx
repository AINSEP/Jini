/** @file A table of durations by name, and the single calls behind the row opened from it. */
import type { ReactNode } from 'react';
import {
  REQUEST_DB_CALLS_ATTRIBUTE, REQUEST_DB_TIME_ATTRIBUTE, requestDatabaseWork,
  type TraceTimingExample, type TraceTimingRow,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { DetailView, Drill, UnavailableDetail } from './drill.js';
import { FailureWhy } from './failure-why.js';
import { columnScale, formatCell, formatTime, type ColumnSpec, type ColumnScale } from './model.js';
import { Failure, RowList, type Context, type ListText } from './row-list.js';
import { databaseFacts, StepsToggle } from './trace-steps.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const LISTED = 20;

export function TimingList({ context, state, specs, text, filters = null, list }: {
  context: Context;
  state: ReadState<ObservabilityRows<TraceTimingRow>>;
  specs: readonly ColumnSpec<TraceTimingRow>[];
  text: ListText;
  filters?: ReactNode;
  /** The address of the tab this list is, so that another block can ask for one of its rows. */
  list?: string;
}) {
  const rows = state.value?.rows;
  // A row opens onto why it failed, its single calls, or both.
  const opens = context.data.readExamples !== undefined || (rows?.some(row => row.failure !== undefined) ?? false);
  return (
    <Drill<TraceTimingRow>
      scope={context.scope}
      {...(list === undefined ? {} : { find: { list, rows: state.loading ? undefined : rows, keyOf: timingKey } })}
      list={open => (
        <>
          {filters}
          <RowList state={state} context={context} specs={specs} rowKey={timingKey} text={text}
            {...(opens ? { onOpenRow: open } : {})} />
        </>
      )}
      // The row as last read, so that the facts follow the time range.
      detail={(opened, close, active) => {
        const row = state.loading ? undefined : rows?.find(candidate => timingKey(candidate) === timingKey(opened)) ?? (active ? opened : undefined);
        return row === undefined
          ? <UnavailableDetail title={opened.name} close={close} loading={state.loading} translate={context.slots.translate} />
          : <Opened key={timingKey(opened)} context={context} close={close} row={row} />;
      }}
    />
  );
}

export const timingKey = ({ kind, name }: { kind: string; name: string }) => `${kind}/${name}`;

function Opened({ context, row, close }: { context: Context; row: TraceTimingRow; close: () => void }) {
  const { kind, name, count, failed, failure } = row;
  return (
    <DetailView back="Back to the list" title={name} close={close} translate={context.slots.translate}>
      {failure === undefined ? null : <FailureWhy context={context} subject={{ kind, name, runs: count, failed, failure }} />}
      {context.data.readExamples === undefined ? null : <Examples context={context} row={row} />}
    </DetailView>
  );
}

/** The slowest first: a row is mostly opened to find out why it was slow. */
function Examples({ context, row, useReadHook = useRead }: ReadHooked & { context: Context; row: TraceTimingRow }) {
  const { translate } = context.slots;
  const { since, until, appVersion } = context.scope;
  const { value, error, retry } = useReadHook(() => context.data.readExamples!({
    kind: row.kind, name: row.name, since, limit: LISTED,
    ...(until === undefined ? {} : { until }), ...(appVersion === undefined ? {} : { appVersion }),
  }), context.scope);
  return (
    <>
      {error === undefined ? null : <Failure failure={error} retry={retry} translate={translate} />}
      {value === undefined && error === undefined ? <p role="status" className="jini-obs-empty">{translate('Loading')}</p> : null}
      {value === undefined ? null : <ExampleList examples={value} context={context} />}
    </>
  );
}

function ExampleList({ examples, context }: { examples: readonly TraceTimingExample[]; context: Context }) {
  if (examples.length === 0) return <p className="jini-obs-empty">{context.slots.translate('No single calls were kept for this time range.')}</p>;
  const scale = columnScale({ unit: 'ms', values: examples.map(example => example.durationMs) });
  const slowest = [...examples].sort((left, right) => right.durationMs - left.durationMs);
  return slowest.map((example, index) => (
    <Example key={`${example.at}/${example.traceId}/${index}`} example={example} scale={scale} context={context} />
  ));
}

const DATABASE_ATTRIBUTES: ReadonlySet<string> = new Set([REQUEST_DB_CALLS_ATTRIBUTE, REQUEST_DB_TIME_ATTRIBUTE]);

/** Stored attributes by their own names, except database work, which gets words and units. */
function factsOf({ attributes = {} }: TraceTimingExample, context: Context): readonly (readonly [string, string])[] {
  const own = Object.entries(attributes).filter(([name]) => !DATABASE_ATTRIBUTES.has(name));
  const database = databaseFacts(requestDatabaseWork(attributes), context)
    .map(([label, value]) => [context.slots.translate(label), value] as const);
  return [...database, ...own.map(([name, value]) => [name, String(value)] as const)];
}

function Example({ example, scale, context }: { example: TraceTimingExample; scale: ColumnScale; context: Context }) {
  const { translate } = context.slots;
  const facts = factsOf(example, context);
  return (
    <div className="jini-obs-occurrence">
      <p className="jini-obs-example">
        <span>{formatTime({ at: example.at, locale: context.locale })}</span>
        <span>{`${formatCell({ value: example.durationMs, scale, locale: context.locale })} ${scale.suffix}`}</span>
        {example.failed ? <span className="jini-obs-step-failed">{translate('Failed')}</span> : null}
        {example.outcome === null ? null : <span>{example.outcome}</span>}
      </p>
      {facts.length === 0 ? null : (
        <dl>
          {facts.map(([name, value]) => <div key={name} className="jini-obs-fact"><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
      <StepsToggle context={context} traceId={example.traceId} />
    </div>
  );
}
