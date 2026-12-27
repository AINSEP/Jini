/** @file AI totals by model, with the choice of one agent or one model above them. A row opens onto
 * why its runs failed. */
import { useState } from 'react';
import type { AiTotalsRow } from '@jini-ai/core/contracts/observability-module';
import { ANY_AI, AiFilters, aiKey, aiQuery, narrowedAi } from './ai-filter.js';
import type { ColumnContext } from './columns.js';
import { DetailView, Drill, UnavailableDetail } from './drill.js';
import { FailureWhy } from './failure-why.js';
import { NOTHING_MATCHES } from './filters.js';
import type { ColumnSpec } from './model.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

export const aiTotalsKey = (row: AiTotalsRow) => JSON.stringify([row.agentId, row.provider, row.model]);

export const aiTotalsName = ({ agentId, provider, model }: AiTotalsRow) => [agentId, provider, model].filter(Boolean).join(', ');

export function AiTotals({ specs, caption, list, useReadHook = useRead, ...context }: Context & ReadHooked & {
  specs: (context: ColumnContext, rows: readonly AiTotalsRow[]) => readonly ColumnSpec<AiTotalsRow>[];
  caption: string;
  list?: string;
}) {
  const [picked, pick] = useState(ANY_AI);
  const state = useReadHook(() => context.data.readAiTotals!({ ...timeQuery(context.scope), ...aiQuery(picked) }),
    context.scope, aiKey(picked));
  const rows = state.value?.rows;
  const columns = specs(columnContext(context), rows ?? []);
  const opens = rows?.some(row => row.failure !== undefined) ?? false;
  return (
    <Drill<AiTotalsRow>
      scope={context.scope}
      {...(list === undefined ? {} : { find: { list, rows: state.loading ? undefined : rows, keyOf: aiTotalsKey } })}
      list={open => (
        <>
          <AiFilters picked={picked} pick={pick} state={state} translate={context.slots.translate} />
          <RowList<AiTotalsRow> state={state} context={context} specs={columns} rowKey={aiTotalsKey}
            text={{ caption, empty: narrowedAi(picked) ? NOTHING_MATCHES : 'No AI runs in this time range.' }}
            {...(opens ? { onOpenRow: open } : {})} />
        </>
      )}
      detail={(opened, close, active) => {
        const row = state.loading ? undefined : rows?.find(candidate => aiTotalsKey(candidate) === aiTotalsKey(opened)) ?? (active ? opened : undefined);
        return row === undefined
          ? <UnavailableDetail title={aiTotalsName(opened)} close={close} loading={state.loading} translate={context.slots.translate} />
          : <Opened key={aiTotalsKey(opened)} context={context} close={close} row={row} />;
      }}
    />
  );
}

function Opened({ context, row, close }: { context: Context; row: AiTotalsRow; close: () => void }) {
  const { translate } = context.slots;
  const { runs, failedRuns, failure } = row;
  const name = aiTotalsName(row);
  return (
    <DetailView back="Back to the list" title={name} close={close} translate={translate}>
      {failure === undefined ? <p className="jini-obs-empty">{translate('No failures in this time range.')}</p>
        : <FailureWhy context={context} subject={{ kind: 'run', name, runs, failed: failedRuns, failure }} />}
    </DetailView>
  );
}
