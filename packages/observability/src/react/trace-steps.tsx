/** @file The steps stored under one trace id, as a tree with each step's place in time. */
import { useState } from 'react';
import type { TimedTraceSpan, TraceSpans } from '@jini-ai/core/contracts/observability';
import { KIND_WORDS } from './columns.js';
import { columnScale, counted, duration, formatCell, type ColumnScale } from './model.js';
import { Failure, type Context } from './row-list.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

export const TRACE_STEPS = 500;
/** Deeper steps keep this indent, so that a long chain still fits a phone. */
const DEEPEST = 6;

export interface TreeStep {
  readonly span: TimedTraceSpan;
  readonly depth: number;
}

/** Each step with how deep it sits: parents before their children, oldest first. A step whose parent
 * is not in the list is a root. */
export function stepTree(spans: readonly TimedTraceSpan[]): readonly TreeStep[] {
  const known = new Set(spans.map(span => span.spanId));
  const children = new Map<string | null, TimedTraceSpan[]>();
  for (const span of [...spans].sort((left, right) => left.startedAt - right.startedAt)) {
    const parent = span.parentSpanId !== null && known.has(span.parentSpanId) ? span.parentSpanId : null;
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [span]);
    else siblings.push(span);
  }
  const seen = new Set<string>();
  const tree: TreeStep[] = [];
  const walk = (span: TimedTraceSpan, depth: number) => {
    if (seen.has(span.spanId)) return;
    seen.add(span.spanId);
    tree.push({ span, depth });
    for (const child of children.get(span.spanId) ?? []) walk(child, depth + 1);
  };
  for (const root of children.get(null) ?? []) walk(root, 0);
  // Steps that name each other as parent have no root; they are still listed.
  for (const span of spans) walk(span, 0);
  return tree;
}

interface Timeline {
  readonly from: number;
  readonly length: number;
  readonly scale: ColumnScale;
}

function timelineOf(spans: readonly TimedTraceSpan[]): Timeline {
  const from = spans.reduce((first, span) => Math.min(first, span.startedAt), Infinity);
  const to = spans.reduce((last, span) => Math.max(last, span.startedAt + (span.durationMs ?? 0)), from);
  return { from, length: Math.max(1, to - from), scale: columnScale({ unit: 'ms', values: spans.map(span => span.durationMs) }) };
}

/** Labelled and formatted; nothing for a span whose database work was not measured. */
export function databaseFacts(
  { dbCalls, dbTimeMs, dbRepeatedShapes, dbMaxQueriesPerShape }: Pick<TimedTraceSpan, 'dbCalls' | 'dbTimeMs' | 'dbRepeatedShapes' | 'dbMaxQueriesPerShape'>, { locale }: { locale?: string | undefined },
): readonly (readonly [string, string])[] {
  const time = duration(dbTimeMs, locale);
  return [
    ...(dbCalls === undefined ? [] : [['Database calls', counted(dbCalls, locale) ?? String(dbCalls)] as const]),
    ...(time === null ? [] : [['Database time', time] as const]),
    ...(dbRepeatedShapes === undefined ? [] : [['Repeated query shapes', String(dbRepeatedShapes)] as const]),
    ...(dbMaxQueriesPerShape === undefined ? [] : [['Most calls to one query shape', String(dbMaxQueriesPerShape)] as const]),
  ];
}

function Step({ step, timeline, context }: { step: TreeStep; timeline: Timeline; context: Context }) {
  const { translate } = context.slots;
  const { span, depth } = step;
  const { from, length, scale } = timeline;
  const took = span.durationMs === null ? translate('still running')
    : `${formatCell({ value: span.durationMs, scale, locale: context.locale })} ${scale.suffix}`;
  const start = ((span.startedAt - from) / length) * 100;
  // A step still running reaches the end of the line.
  const width = span.durationMs === null ? 100 - start : (span.durationMs / length) * 100;
  const database = databaseFacts(span, context).map(([label, value]) => `${translate(label)} ${value}`).join(', ');
  return (
    <li className="jini-obs-step" style={{ paddingInlineStart: `${0.75 + Math.min(depth, DEEPEST) * 0.75}rem` }}>
      <span className="jini-obs-step-name">
        {span.name} <span className="jini-obs-step-kind">{translate(KIND_WORDS.get(span.kind) ?? span.kind)}</span>
        {database === '' ? null : <span className="jini-obs-step-kind jini-obs-step-database">{database}</span>}
      </span>
      <span className="jini-obs-step-time">
        {span.failed ? <span className="jini-obs-step-failed">{translate('Failed')} </span> : null}{took}
      </span>
      <span aria-hidden="true" className={span.failed ? 'jini-obs-step-track jini-obs-step-track--failed' : 'jini-obs-step-track'}>
        <span style={{ marginInlineStart: `${start.toFixed(2)}%`, inlineSize: `${width.toFixed(2)}%` }} />
      </span>
    </li>
  );
}

type Props = { context: Context } & ({ state: ReadState<TraceSpans> } | (ReadHooked & { traceId: string }));

export function TraceSteps(props: Props) {
  if ('state' in props) return <Content context={props.context} state={props.state} />;
  return <ReadTrace {...props} />;
}

function ReadTrace({ context, traceId, useReadHook = useRead }: ReadHooked & { context: Context; traceId: string }) {
  const state = useReadHook<TraceSpans>(
    () => context.data.readTraceSpans!({ traceId, limit: TRACE_STEPS }), context.scope, traceId);
  return <Content context={context} state={state} />;
}

function Content({ context, state }: { context: Context; state: ReadState<TraceSpans> }) {
  const { translate } = context.slots;
  const { value, error, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  if (value.spans.length === 0) return <p className="jini-obs-note">{translate('No steps were stored for this trace.')}</p>;
  const timeline = timelineOf(value.spans);
  return (
    <>
      <ol className="jini-obs-steps">
        {stepTree(value.spans).map(step => <Step key={step.span.spanId} step={step} timeline={timeline} context={context} />)}
      </ol>
      {value.truncated ? <p className="jini-obs-status">{translate('There are more steps than are shown here.')}</p> : null}
    </>
  );
}

/** A button that shows one trace's steps under it. Nothing when the host cannot read them. */
export function StepsToggle({ context, traceId }: { context: Context; traceId: string | null }) {
  const [open, setOpen] = useState(false);
  if (context.data.readTraceSpans === undefined || traceId === null) return null;
  return (
    <div className="jini-obs-toggle">
      <button type="button" className="jini-obs-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {context.slots.translate(open ? 'Hide steps' : 'Show steps')}
      </button>
      {open ? <TraceSteps context={context} traceId={traceId} /> : null}
    </div>
  );
}
