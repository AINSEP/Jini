/** @file Single AI runs, and everything known about the one opened: its figures and its steps. */
import { useState } from 'react';
import type { AiRunRow } from '@jini-ai/core/contracts/observability-module';
import { ANY_AI, AiFilters, aiKey, aiQuery, narrowedAi } from './ai-filter.js';
import { aiRunColumns, runName, runResult, runTook } from './columns-lists.js';
import { DetailView, Drill } from './drill.js';
import { FailedCalls } from './failed-calls.js';
import { FailureWhy } from './failure-why.js';
import { NOTHING_MATCHES } from './filters.js';
import { costInUsd, counted, duration, formatTime } from './model.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { TraceSteps } from './trace-steps.js';
import { useRead, type ReadHooked } from './use-read.js';

export function AiRuns(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [picked, pick] = useState(ANY_AI);
  const state = useReadHook(() => context.data.readAiRuns!({ ...timeQuery(context.scope), ...aiQuery(picked) }),
    context.scope, aiKey(picked));
  const empty = narrowedAi(picked) ? NOTHING_MATCHES : 'No AI runs in this time range.';
  const failedCalls = context.data.readTraceSpans === undefined ? undefined : (run: AiRunRow) => (run.toolErrors > 0
    ? <FailedCalls context={context} traceId={run.traceId} useReadHook={useReadHook} /> : undefined);
  return (
    <Drill<AiRunRow>
      list={open => (
        <>
          <AiFilters picked={picked} pick={pick} state={state} translate={context.slots.translate} byResult />
          <RowList state={state} context={context} specs={aiRunColumns(columnContext(context))} rowKey={row => row.runId}
            text={{ caption: 'AI runs', empty }} onOpenRow={open} rowDetail={failedCalls} />
        </>
      )}
      detail={(run, close) => <RunDetail key={run.runId} context={context} run={run} close={close} />}
    />
  );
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
    ...(run.costUsd === undefined ? [] : [['Known cost', costInUsd(run.costUsd, locale)] as const]),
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
      {run.toolErrors > 0 ? <ToolFailures context={context} run={run} /> : null}
      {context.data.readTraceSpans === undefined ? null : (
        <>
          <h4 className="jini-obs-heading">{translate('Steps')}</h4>
          <TraceSteps context={context} traceId={run.traceId} />
        </>
      )}
    </DetailView>
  );
}

function ToolFailures({ context, run }: { context: Context; run: AiRunRow }) {
  const { translate } = context.slots;
  return (
    <>
      <h4 className="jini-obs-heading">{translate('Failed tool calls')}</h4>
      <FailureWhy context={context} subject={{
        kind: translate('Tool calls'), name: `${runName(run)} (${run.runId})`,
        runs: run.toolCalls, failed: run.toolErrors, failure: run.toolFailure ?? {},
      }} />
      {context.data.readTraceSpans === undefined ? null : <FailedCalls context={context} traceId={run.traceId} />}
    </>
  );
}
