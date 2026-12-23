/** @file Single AI runs, and everything known about the one opened: its figures and its steps. */
import { useState } from 'react';
import type { AiRunRow } from '@jini-ai/core/contracts/observability-module';
import { ANY_AI, AiFilters, aiKey, aiQuery, narrowedAi } from './ai-filter.js';
import { aiRunColumns, runName, runResult, runTook } from './columns-lists.js';
import { DetailView, Drill } from './drill.js';
import { NOTHING_MATCHES } from './filters.js';
import { columnScale, formatCell, formatTime } from './model.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { TraceSteps } from './trace-steps.js';
import { useRead, type ReadHooked } from './use-read.js';

export function AiRuns(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [picked, pick] = useState(ANY_AI);
  const state = useReadHook(() => context.data.readAiRuns!({ ...timeQuery(context.scope), ...aiQuery(picked) }),
    context.scope, aiKey(picked));
  const empty = narrowedAi(picked) ? NOTHING_MATCHES : 'No AI runs in this time range.';
  return (
    <Drill<AiRunRow>
      list={open => (
        <>
          <AiFilters picked={picked} pick={pick} state={state} translate={context.slots.translate} />
          <RowList state={state} context={context} specs={aiRunColumns(columnContext(context))} rowKey={row => row.runId}
            text={{ caption: 'AI runs', empty }} onOpenRow={open} />
        </>
      )}
      detail={(run, close) => <RunDetail key={run.runId} context={context} run={run} close={close} />}
    />
  );
}

/** One duration in the unit that suits it. `null` stays unknown. */
function duration(value: number | null | undefined, locale: string | undefined): string | null {
  if (value === null || value === undefined) return null;
  const scale = columnScale({ unit: 'ms', values: [value] });
  return `${formatCell({ value, scale, locale })} ${scale.suffix}`;
}

function counted(value: number | null | undefined, locale: string | undefined): string | null {
  return value === null || value === undefined ? null : new Intl.NumberFormat(locale).format(value);
}

/** Label and value, in reading order. A value the run does not know says so. */
function factsOf(run: AiRunRow, { slots: { translate }, locale }: Context): readonly (readonly [string, string | null])[] {
  const time = (value: number | null | undefined) => duration(value, locale);
  const count = (value: number | null | undefined) => counted(value, locale);
  return [
    ['Result', runResult(run, translate)], ['Error code', run.errorCode],
    ['Agent', run.agentId], ['Provider', run.provider], ['Model', run.model],
    ['Took', time(runTook(run))], ['First activity', time(run.firstActivityMs)], ['First text', time(run.firstReplyMs)], ['Wait', time(run.waitedMs)],
    ['Waiting for approval', time(run.approvalWaitMs)],
    ['Turns', count(run.turns)], ['Retries', count(run.retries)],
    ['Tool calls', count(run.toolCalls)], ['Failed tool calls', count(run.toolErrors)],
    ['Input', count(run.usage?.inputTokens)], ['Output', count(run.usage?.outputTokens)],
    ['Read from cache', count(run.usage?.cacheReadTokens)], ['Written to cache', count(run.usage?.cacheWriteTokens)],
    ['Reasoning', count(run.usage?.reasoningTokens)],
    ['Run id', run.runId], ['Trace id', run.traceId],
  ];
}

function RunDetail({ context, run, close }: { context: Context; run: AiRunRow; close: () => void }) {
  const { translate } = context.slots;
  return (
    <DetailView back="Back to AI runs" title={runName(run)} note={formatTime({ at: run.startedAt, locale: context.locale })}
      close={close} translate={translate}>
      <dl className="jini-obs-facts">
        {factsOf(run, context).map(([label, value]) => (
          <div key={label}><dt>{translate(label)}</dt><dd>{value ?? translate('not known')}</dd></div>
        ))}
      </dl>
      {context.data.readTraceSpans === undefined ? null : (
        <>
          <h4 className="jini-obs-heading">{translate('Steps')}</h4>
          <TraceSteps context={context} traceId={run.traceId} />
        </>
      )}
    </DetailView>
  );
}
