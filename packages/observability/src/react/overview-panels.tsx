/** @file The first tab: one count per area, the slowest operations and the latest errors, each only
 * when the reader has it. A count added up from listed rows says when the list was cut. */
import type { ReactNode } from 'react';
import type { ObservabilityCardProps, ObservabilityPageData, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { errorColumns, slowestColumns } from './columns.js';
import { ErrorList } from './error-panels.js';
import { ENOUGH_SAMPLES } from './model.js';
import { Failure, columnContext, timeQuery, type Context } from './row-list.js';
import { TimingList } from './timing-examples.js';
import { useRead, type ReadHooked } from './use-read.js';

const LISTED = 5;

type Shown = Pick<ObservabilityCardProps<ReactNode>, 'figure' | 'note' | 'tone'>;
type Words = Pick<Context['slots'], 'translate'> & Pick<Context, 'locale'>;

interface Counted { readonly bad: number; readonly of?: number; readonly cut: boolean }

/** How many went wrong, out of how many, and whether there is more than was counted. */
function shownAs({ bad, of, cut }: Counted, { translate, locale }: Words): Shown {
  const notes = [
    ...(of === undefined ? [] : [`${translate('of')} ${new Intl.NumberFormat(locale).format(of)}`]),
    ...(cut ? [translate('At least this many.')] : []),
  ];
  return {
    figure: { value: bad, unit: 'count' },
    ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    ...(bad > 0 ? { tone: 'problem' as const } : {}),
  };
}

function countCard<Value>({ title, load, count }: {
  title: string; load: (context: Context) => Promise<Value>; count: (value: Value) => Counted;
}) {
  return function CountCard(context: Context & ReadHooked) {
    const { useReadHook = useRead } = context;
    const { translate, Card } = context.slots;
    const { value, error, retry } = useReadHook(() => load(context), context.scope);
    if (error !== undefined) {
      return (
        <div className="jini-obs-card-failed">
          <h3>{translate(title)}</h3>
          <Failure failure={error} retry={retry} translate={translate} />
        </div>
      );
    }
    const shown = value === undefined ? { note: translate('Loading') } : shownAs(count(value), { translate, locale: context.locale });
    return <Card title={translate(title)} {...shown} />;
  };
}

const total = <Row,>({ rows }: ObservabilityRows<Row>, of: (row: Row) => number) => rows.reduce((sum, row) => sum + of(row), 0);

const CARDS = [
  { read: 'readTimings', Card: countCard({
    title: 'Failed requests',
    load: context => context.data.readTimings!({ ...timeQuery(context.scope), kinds: ['http.request'] }),
    count: value => ({ bad: total(value, row => row.failed), of: total(value, row => row.count), cut: value.truncated }),
  }) },
  { read: 'readAiTotals', Card: countCard({
    title: 'Failed AI runs',
    load: context => context.data.readAiTotals!(timeQuery(context.scope)),
    count: value => ({ bad: total(value, row => row.failedRuns), of: total(value, row => row.runs), cut: value.truncated }),
  }) },
  { read: 'readErrorGroups', Card: countCard({
    title: 'Errors',
    load: context => context.data.readErrorGroups!(timeQuery(context.scope)),
    count: value => ({ bad: total(value, row => row.count), cut: value.truncated }),
  }) },
  { read: 'readCrashes', Card: countCard({
    title: 'Crashes',
    load: context => context.data.readCrashes!(timeQuery(context.scope)),
    count: value => ({ bad: value.rows.length, cut: value.truncated }),
  }) },
  { read: 'readJobTotals', Card: countCard({
    title: 'Failed jobs',
    load: ({ data, scope }) => {
      const { limit: _, ...query } = timeQuery(scope);
      return data.readJobTotals!(query);
    },
    count: value => ({ bad: value.failed, cut: false }),
  }) },
] as const;

export const OVERVIEW_READS: readonly (keyof ObservabilityPageData)[] = CARDS.map(card => card.read);

export function OverviewCounts(context: Context) {
  return (
    <div className="jini-obs-cards">
      {CARDS.filter(card => context.data[card.read] !== undefined).map(({ read, Card }) => <Card key={read} {...context} />)}
    </div>
  );
}

function Heading({ text, translate }: { text: string; translate: (key: string) => string }) {
  return <h3 className="jini-obs-heading">{translate(text)}</h3>;
}

/** The slowest of those called often enough to have a slow figure at all. */
export function Slowest(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => {
    const report = await context.data.readTimings!(timeQuery(context.scope));
    const rows = report.rows.filter(row => row.count >= ENOUGH_SAMPLES).sort((left, right) => right.p95Ms - left.p95Ms);
    // The errors list below says whether recording is on; one such line is enough.
    const recording = context.data.readErrorGroups === undefined ? report.recording : undefined;
    return { rows: rows.slice(0, LISTED), truncated: false, ...(recording === undefined ? {} : { recording }) };
  }, context.scope);
  return (
    <>
      <Heading text="Slowest operations" translate={context.slots.translate} />
      <TimingList state={state} context={context} specs={slowestColumns(columnContext(context))}
        text={{ caption: 'Slowest operations', empty: `Nothing was called ${ENOUGH_SAMPLES} times in this time range.` }} />
    </>
  );
}

export function LatestErrors(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => {
    const report = await context.data.readErrorGroups!({ ...timeQuery(context.scope), limit: LISTED });
    // The list is the latest few by design, so a cut one is not news.
    return { ...report, truncated: false };
  }, context.scope);
  return (
    <>
      <Heading text="Latest errors" translate={context.slots.translate} />
      <ErrorList state={state} context={context} specs={errorColumns(columnContext(context), { origin: true })}
        text={{ caption: 'Latest errors', empty: 'No errors in this time range.' }} />
    </>
  );
}
