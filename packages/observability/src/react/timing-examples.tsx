/** @file A table of durations by name, and the single calls behind the row opened from it. */
import { useState, type ReactNode } from 'react';
import {
  REQUEST_DB_CALLS_ATTRIBUTE, REQUEST_DB_TIME_ATTRIBUTE, requestDatabaseWork,
  type TraceTimingExample, type TraceTimingRow,
} from '@jini-ai/core/contracts/observability';
import type { ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { DetailView, Drill, UnavailableDetail } from './drill.js';
import { FailureWhy } from './failure-why.js';
import { columnScale, formatCell, formatTime, type ColumnSpec, type ColumnScale } from './model.js';
import { Failure, RowList, type Context, type ListText } from './row-list.js';
import { databaseFacts, TraceSteps } from './trace-steps.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const LISTED = 20;

export function TimingList({ context, state, specs, text, filters = null, list, dropRepeated }: {
  context: Context;
  state: ReadState<ObservabilityRows<TraceTimingRow>>;
  specs: readonly ColumnSpec<TraceTimingRow>[];
  text: ListText;
  filters?: ReactNode;
  /** The address of the tab this list is, so that another block can ask for one of its rows. */
  list?: string;
  dropRepeated?: boolean | undefined;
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
          <RowList state={state} context={context} specs={specs} rowKey={timingKey} text={text} dropRepeated={dropRepeated}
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
  const { since, until, appVersion, arch, computerFamily } = context.scope;
  const { value, error, retry } = useReadHook(() => context.data.readExamples!({
    kind: row.kind, name: row.name, since, limit: LISTED,
    ...(until === undefined ? {} : { until }), ...(arch === undefined ? {} : { arch }),
    ...(computerFamily === undefined ? {} : { computerFamily }), ...(appVersion === undefined ? {} : { appVersion }),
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
  const { translate } = context.slots;
  if (examples.length === 0) return <p className="jini-obs-empty">{translate('No single calls were kept for this time range.')}</p>;
  const scale = columnScale({ unit: 'ms', values: examples.map(example => example.durationMs) });
  const slowest = [...examples].sort((left, right) => right.durationMs - left.durationMs);
  const facts = slowest.map(example => factsOf(example, context));
  // A column with nothing in any row is left out.
  const shown = {
    result: slowest.some(example => example.failed || example.outcome !== null),
    facts: facts.some(list => list.length > 0),
    steps: context.data.readTraceSpans !== undefined && slowest.some(example => example.traceId !== null),
  };
  return (
    <>
      <p className="jini-obs-note">{translate('Sorted by duration, slowest first.')}</p>
      <div className="jini-obs-scroll">
        <table className="jini-obs-table">
          <caption>{translate('Single calls')}</caption>
          <thead>
            <tr>
              <th scope="col">{translate('When')}</th>
              <th scope="col" className="jini-obs-num">{`${translate('Took')} (${scale.suffix})`}</th>
              {shown.result ? <th scope="col">{translate('Result')}</th> : null}
              {shown.facts ? <th scope="col">{translate('Details')}</th> : null}
              {shown.steps ? <th scope="col">{translate('Steps')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {slowest.map((example, index) => (
              <Example key={`${example.at}/${example.traceId}/${index}`} example={example} facts={facts[index]!} shown={shown}
                scale={scale} context={context} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const DATABASE_ATTRIBUTES: ReadonlySet<string> = new Set([REQUEST_DB_CALLS_ATTRIBUTE, REQUEST_DB_TIME_ATTRIBUTE]);

type Facts = readonly (readonly [string, string])[];

/** Stored attributes by their own names, except database work, which gets words and units. */
function factsOf({ attributes = {} }: TraceTimingExample, context: Context): Facts {
  const own = Object.entries(attributes).filter(([name]) => !DATABASE_ATTRIBUTES.has(name));
  const database = databaseFacts(requestDatabaseWork(attributes), context)
    .map(([label, value]) => [context.slots.translate(label), value] as const);
  return [...database, ...own.map(([name, value]) => [name, String(value)] as const)];
}

function Result({ example, translate }: { example: TraceTimingExample; translate: (key: string) => string }) {
  return (
    <td>
      {example.failed ? <span className="jini-obs-step-failed">{translate('Failed')} </span> : null}
      {example.outcome}
    </td>
  );
}

function FactList({ facts }: { facts: Facts }) {
  return (
    <td>
      <dl className="jini-obs-inline">
        {facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
    </td>
  );
}

/** One call as a row, and its steps in a row under it once asked for. */
function Example({ example, facts, shown, scale, context }: {
  example: TraceTimingExample; facts: Facts; shown: { readonly result: boolean; readonly facts: boolean; readonly steps: boolean };
  scale: ColumnScale; context: Context;
}) {
  const { translate } = context.slots;
  const [open, setOpen] = useState(false);
  const columns = 2 + Object.values(shown).filter(Boolean).length;
  const steps = example.traceId === null ? null : (
    <button type="button" className="jini-obs-link" aria-expanded={open} onClick={() => setOpen(!open)}>
      {translate(open ? 'Hide steps' : 'Show steps')}
    </button>
  );
  return (
    <>
      <tr>
        <td>{formatTime({ at: example.at, locale: context.locale })}</td>
        <td className="jini-obs-num">{formatCell({ value: example.durationMs, scale, locale: context.locale })}</td>
        {shown.result ? <Result example={example} translate={translate} /> : null}
        {shown.facts ? <FactList facts={facts} /> : null}
        {shown.steps ? <td>{steps}</td> : null}
      </tr>
      {open && example.traceId !== null ? (
        <tr><td colSpan={columns}><TraceSteps context={context} traceId={example.traceId} /></td></tr>
      ) : null}
    </>
  );
}
