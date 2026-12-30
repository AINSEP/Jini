/** @file The app's processes: memory and processor use, the times they froze, and start-up. */
import { useState } from 'react';
import type { ResourceSeriesRow } from '@jini-ai/core/contracts/observability-module';
import { freezeColumns, memoryColumns, memoryGrowthColumns, startupColumns } from './columns-system.js';
import { NOTHING_MATCHES } from './filters.js';
import { formatTime } from './model.js';
import { ProcessChoice, roleQuery } from './process-choice.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { memoryByRole, memoryChart, processorChart } from './series.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const POINTS = 60;
const MINUTE = 60_000;
const DAY = 86_400_000;

// Readings are grouped by role alone, so a row can cover more than one process.
const SHARED_ROLE = 'A row covers every process with that name, including ones from before a restart. It is not their total.';

const NO_GROWTH_OR_FREEZES = 'No memory growth or freezes recorded';

const GROWTH_MEANING = 'Growth is the lowest reading near the end less the lowest near the start. A process also grows while it starts, so a short time says little.';

/** About sixty points over the range. Everything has no known length, so it starts at a day a point;
 * the reader widens a point rather than dropping part of the range. */
function bucketMsFor({ since }: Context['scope']): number {
  return since === 0 ? DAY : Math.max(MINUTE, Math.round((Date.now() - since) / POINTS));
}

function ResourceCharts({ state, context }: { state: ReadState<{ rows: readonly ResourceSeriesRow[] }>; context: Context }) {
  const { translate, Chart } = context.slots;
  const rows = state.value?.rows ?? [];
  if (rows.length === 0) return null;
  const input = { rows, time: translate('Time'), label: (at: number) => formatTime({ at, locale: context.locale }) };
  // Not every store measures the processor; an empty chart would read as a quiet one.
  const measured = rows.some(row => row.cpuCoresMax != null);
  return (
    <>
      <Chart spec={memoryChart({ ...input, title: translate('Memory over time') })}
        emptyText={translate('No memory readings in this time range.')} />
      {measured ? <Chart spec={processorChart({ ...input, title: translate('Processor over time') })}
        emptyText={translate('No processor readings in this time range.')} /> : null}
    </>
  );
}

export function Memory(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const { limit: _, ...query } = timeQuery(context.scope);
  const [role, setRole] = useState('');
  const state = useReadHook(() => context.data.readResourceSeries!({ ...query, ...roleQuery(role), bucketMs: bucketMsFor(context.scope) }),
    context.scope, role);
  const { value, ...rest } = state;
  const summary: ReadState<{ rows: ReturnType<typeof memoryByRole>; truncated: boolean }> = value === undefined ? rest : { ...rest, value: { ...value, rows: memoryByRole(value.rows) } };
  return (
    <>
      <ProcessChoice role={role} pick={setRole} state={summary} translate={context.slots.translate} />
      {summary.value?.rows.length ? <p className="jini-obs-note">{context.slots.translate(SHARED_ROLE)}</p> : null}
      <RowList state={summary} context={context} specs={memoryColumns(columnContext(context))} rowKey={row => row.role}
        text={{ caption: 'Memory and processor use by process', empty: role === '' ? 'No memory readings in this time range.' : NOTHING_MATCHES }} />
      <ResourceCharts state={state} context={context} />
    </>
  );
}

export function MemoryGrowth(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [role, setRole] = useState('');
  const state = useReadHook(() => context.data.readProcessMemory!({ ...timeQuery(context.scope), ...roleQuery(role) }),
    context.scope, role);
  return (
    <>
      <ProcessChoice role={role} pick={setRole} state={state} translate={context.slots.translate} />
      {state.value?.rows.length ? <p className="jini-obs-note">{context.slots.translate(GROWTH_MEANING)}</p> : null}
      <RowList state={state} context={context} specs={memoryGrowthColumns(columnContext(context))}
        rowKey={row => `${row.launchId}/${row.role}/${row.pid}`}
        text={{ caption: 'Memory growth by process', empty: role === '' ? NO_GROWTH_OR_FREEZES : NOTHING_MATCHES }} />
    </>
  );
}

export function Freezes(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [role, setRole] = useState('');
  const state = useReadHook(() => context.data.readFreezes!({ ...timeQuery(context.scope), ...roleQuery(role) }),
    context.scope, role);
  return (
    <>
      <ProcessChoice role={role} pick={setRole} state={state} translate={context.slots.translate} />
      <RowList state={state} context={context} specs={freezeColumns(columnContext(context))}
        rowKey={row => `${row.role}/${row.at}`}
        text={{ caption: 'Freezes', empty: role === '' ? NO_GROWTH_OR_FREEZES : NOTHING_MATCHES }} />
    </>
  );
}

export function Startup(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [role, setRole] = useState('');
  const state = useReadHook(() => context.data.readStartupSteps!({ ...timeQuery(context.scope), ...roleQuery(role) }),
    context.scope, role);
  return (
    <>
      <ProcessChoice role={role} pick={setRole} state={state} translate={context.slots.translate} />
      <RowList state={state} context={context} specs={startupColumns(columnContext(context))}
        rowKey={row => `${row.launchId}/${row.role}/${row.step}/${row.name}/${row.startedAt}`}
        text={{ caption: 'Start-up steps', empty: role === '' ? 'No start-up was recorded in this time range.' : NOTHING_MATCHES }} />
    </>
  );
}
