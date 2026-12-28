/** @file The first tab: one count per area, the slowest operations and the latest errors, each only
 * when the reader has it. A count added up from listed rows says when the list was cut. Records that
 * were lost get a card of their own once there are any. */
import { useContext, type ReactElement, type ReactNode } from 'react';
import type { ObservabilityCardProps, ObservabilityPageData, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { errorColumns, slowestColumns } from './columns.js';
import { ErrorList } from './error-panels.js';
import { ErrorTitleContext } from './error-title.js';
import { ENOUGH_SAMPLES } from './model.js';
import { Failure, columnContext, timeQuery, type Context } from './row-list.js';
import { TimingList } from './timing-examples.js';
import { useRead, type ReadHooked } from './use-read.js';
import { WarningCard } from './warning-panels.js';

const LISTED = 5;

type Shown = Pick<ObservabilityCardProps<ReactNode>, 'figure' | 'note' | 'tone'>;
type Words = Pick<Context['slots'], 'translate'> & Pick<Context, 'locale'>;

interface Counted { readonly bad: number; readonly of?: number; readonly cut: boolean }

/** How many went wrong, out of how many, and whether there is more than was counted. */
function shownAs({ bad, of, cut }: Counted, { translate, locale }: Words): Shown {
  const notes = [
    ...(!of ? [] : [`${translate('of')} ${new Intl.NumberFormat(locale).format(of)}`]),
    ...(cut ? [translate('At least this many.')] : []),
  ];
  return {
    figure: { value: bad, unit: 'count' },
    ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    ...(bad > 0 ? { tone: 'problem' as const } : {}),
  };
}

function FailedCard({ title, failure, retry, translate }: {
  title: string; failure: import('./model.js').ReadFailure; retry: () => void; translate: Context['slots']['translate'];
}) {
  return (
    <div className="jini-obs-card-failed">
      <h3>{translate(title)}</h3>
      <Failure failure={failure} retry={retry} translate={translate} />
    </div>
  );
}

/** A read made while recording is off holds nothing, which is not a count of zero. */
function countCard<Value extends { readonly recording?: boolean }>({ title, load, count }: {
  title: string; load: (context: Context) => Promise<Value>; count: (value: Value) => Counted;
}) {
  return function CountCard(context: Context & ReadHooked) {
    const { useReadHook = useRead } = context;
    const { translate, Card } = context.slots;
    const { value, error, retry } = useReadHook(() => load(context), context.scope);
    if (error !== undefined) return <FailedCard title={title} failure={error} retry={retry} translate={translate} />;
    const words = { translate, locale: context.locale };
    if (value === undefined) return <Card title={translate(title)} note={translate('Loading')} />;
    if (value.recording === false) return <Card title={translate(title)} {...NOT_RECORDED(translate)} />;
    const counted = count(value);
    // Nothing went wrong and nothing was left out: the area takes no room.
    if (counted.bad === 0 && !counted.cut) return null;
    return <Card title={translate(title)} {...shownAs(counted, words)} />;
  };
}

const NOT_RECORDED = (translate: Words['translate']): Shown => ({ figure: { value: null, unit: 'count' }, note: translate('Recording is off.') });

const total = <Row,>({ rows }: ObservabilityRows<Row>, of: (row: Row) => number) => rows.reduce((sum, row) => sum + of(row), 0);

/** One card of the tab. `id` tells apart two cards that rest on one read. */
interface CardEntry {
  readonly read: keyof ObservabilityPageData;
  readonly id?: string;
  readonly Card: (context: Context & ReadHooked) => ReactElement | null;
}

const CARDS: readonly CardEntry[] = [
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
];

/** `value` is `null` where the count could not be read. `also` says what it leaves out. */
interface Lost { readonly value: number | null; readonly also?: string | undefined }

/** Not an area of its own, and shown only above zero or when unknown: it warns that the other counts
 * are short. A second card of one read is `quiet` when that read fails, which the first card shows. */
function lossCard({ title, load, note = 'Since the app started.', quiet = false }: {
  title: string; load: (data: ObservabilityPageData) => Promise<Lost>; note?: string; quiet?: boolean;
}) {
  return function LossCard(context: Context & ReadHooked) {
    const { useReadHook = useRead } = context;
    const { translate, Card } = context.slots;
    const { value: lost, error, retry } = useReadHook(() => load(context.data), context.scope);
    if (error !== undefined) return quiet ? null : <FailedCard title={title} failure={error} retry={retry} translate={translate} />;
    if (lost === undefined || lost.value === 0) return null;
    const notes = [note, ...(lost.also === undefined ? [] : [lost.also])].map(translate).join(' ');
    return <Card title={translate(title)} figure={{ value: lost.value, unit: 'count' }} note={notes}
      tone={lost.value === null ? 'warning' : 'problem'} />;
  };
}

/** Cards that are not an area of their own and are there only when there is something to say. */
const LOSS_CARDS: readonly CardEntry[] = [
  { read: 'readWarnings', Card: WarningCard },
  { read: 'readLosses', Card: lossCard({
    title: 'Records not saved',
    load: async data => {
      const { notSaved, note } = await data.readLosses!();
      return { value: notSaved, also: note };
    },
  }) },
  { read: 'readLosses', id: 'storedLosses', Card: lossCard({
    title: 'Records not saved, all runs',
    note: 'Written in the store since it was last cleared.',
    quiet: true,
    load: async data => {
      const { inStore = 0, inStoreUnread = false } = await data.readLosses!();
      return inStoreUnread ? { value: null, also: 'The count written in the store could not be read.' } : { value: inStore };
    },
  }) },
  { read: 'readExportStatus', Card: lossCard({
    title: 'Records not sent',
    load: async data => ({ value: (await data.readExportStatus!()).reduce((sum, exporter) => sum + exporter.dropped, 0) }),
  }) },
];

export const OVERVIEW_READS: readonly (keyof ObservabilityPageData)[] = CARDS.map(card => card.read);

export function OverviewCounts(context: Context) {
  return (
    <>
      <div className="jini-obs-cards">
        {[...CARDS, ...LOSS_CARDS].filter(card => context.data[card.read] !== undefined)
          .map(card => <card.Card key={card.id ?? card.read} {...context} />)}
      </div>
      {/* The stylesheet shows this only when every card above has put itself away. */}
      <p className="jini-obs-note jini-obs-none">{context.slots.translate('No failures in this time range.')}</p>
    </>
  );
}

function Heading({ text, translate }: { text: string; translate: (key: string) => string }) {
  return <h3 className="jini-obs-heading">{translate(text)}</h3>;
}

const FIGURES_MEANING = 'Typical: half of the calls were faster. Slow: 19 in 20 calls were faster. A bar compares a slow time with the longest one.';

/** The slowest of those called often enough to have a slow figure at all. */
export function Slowest(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const state = useReadHook(async () => {
    const report = await context.data.readTimings!({ ...timeQuery(context.scope), sort: 'p95', minCount: ENOUGH_SAMPLES });
    const rows = report.rows.filter(row => row.count >= ENOUGH_SAMPLES).sort((left, right) => right.p95Ms - left.p95Ms);
    // The errors list below says whether recording is on; one such line is enough.
    const recording = context.data.readErrorGroups === undefined ? report.recording : undefined;
    return { rows: rows.slice(0, LISTED), truncated: false, ...(recording === undefined ? {} : { recording }) };
  }, context.scope);
  return (
    <>
      <Heading text="Slowest operations" translate={context.slots.translate} />
      <TimingList state={state} context={context} specs={slowestColumns(columnContext(context))} dropRepeated
        text={{ caption: 'Slowest operations', empty: `Nothing was called ${ENOUGH_SAMPLES} times in this time range.` }} />
      {state.value?.rows.length ? <p className="jini-obs-note">{context.slots.translate(FIGURES_MEANING)}</p> : null}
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
  const errorTitle = useContext(ErrorTitleContext);
  return (
    <>
      <Heading text="Latest errors" translate={context.slots.translate} />
      <ErrorList state={state} context={context} specs={errorColumns(columnContext(context, errorTitle), { origin: true })} dropRepeated
        text={{ caption: 'Latest errors', empty: 'No errors in this time range.' }} />
    </>
  );
}
