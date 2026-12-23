/** @file The module's own AI and errors panels. Each has the shape a host's panel has, and shows only
 * what the reader returns. */
import { useState, type ReactNode } from 'react';
import type {
  AiTotalsRow, ErrorGroupRow, ObservabilityPageData, ObservabilityPanel, ObservabilityPanelContext, ObservabilityRows,
} from '@jini-ai/core/contracts/observability-module';
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability';
import { aiModelColumns, crashColumns, errorColumns, tokenColumns, toolColumns, type ColumnContext } from './columns.js';
import { nextSort, tableView, type ColumnSpec, type PageTab, type ReadFailure, type Sort } from './model.js';
import { useRead, type ReadState } from './use-read.js';

type Context = ObservabilityPanelContext<ReactNode>;

function Failure({ failure, retry, translate }: { failure: ReadFailure; retry: () => void; translate: (key: string) => string }) {
  return (
    <div role="alert" className="jini-obs-failure">
      <p>{failure.message}</p>
      <dl>
        <dt>{translate('Error code')}</dt><dd>{failure.code}</dd>
        {failure.errorId === undefined ? null : <><dt>{translate('Error id')}</dt><dd>{failure.errorId}</dd></>}
      </dl>
      <button type="button" className="jini-obs-button" onClick={retry}>{translate('Retry')}</button>
    </div>
  );
}

interface ListText {
  readonly caption: string;
  /** When nothing happened in the time range. */
  readonly empty: string;
}

/** One quiet line under a table: whether it was recorded, and whether all of it is here. */
function statusOf({ recording, truncated }: { recording?: boolean | undefined; truncated: boolean }, translate: (key: string) => string): string {
  const notes = [
    ...(recording === undefined ? [] : [translate(recording ? 'Recording is on.' : 'Recording is off.')]),
    ...(truncated ? [translate('There are more rows than are shown here.')] : []),
  ];
  return notes.join(' ');
}

function RowList<Row>({ state, specs, text, context, keep }: {
  state: ReadState<ObservabilityRows<Row>>;
  specs: readonly ColumnSpec<Row>[];
  text: ListText;
  context: Context;
  /** Which of the answered rows this list shows. */
  keep?: ((row: Row) => boolean) | undefined;
}) {
  const { translate, Table } = context.slots;
  const [sort, setSort] = useState<Sort | undefined>(undefined);
  const { value, error, loading, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const rows = keep === undefined ? value.rows : value.rows.filter(keep);
  const view = tableView({ rows, specs, translate, truncated: value.truncated }, { sort });
  const status = statusOf(value, translate);
  return (
    <div aria-busy={loading}>
      <Table
        caption={translate(text.caption)}
        data={view.data}
        columns={view.columns}
        mark={view.mark}
        emptyText={translate(value.recording === false ? 'Nothing was recorded, because recording is off.' : text.empty)}
        {...(context.locale === undefined ? {} : { locale: context.locale })}
        {...(sort === undefined ? {} : { sort })}
        onSort={column => setSort(current => nextSort(current, column))}
      />
      {status === '' ? null : <p className="jini-obs-status">{status}</p>}
    </div>
  );
}

const columnContext = ({ slots, locale }: Context): ColumnContext => ({ translate: slots.translate, locale });
const ROWS = 200;

function timeQuery({ since, until, appVersion }: Context['scope']) {
  return { since, limit: ROWS, ...(until === undefined ? {} : { until }), ...(appVersion === undefined ? {} : { appVersion }) };
}

function Models(context: Context) {
  const state = useRead(() => context.data.readAiTotals!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} specs={aiModelColumns(columnContext(context))}
    text={{ caption: 'AI models', empty: 'No AI runs in this time range.' }} />;
}

function Tokens(context: Context) {
  const state = useRead(() => context.data.readAiTotals!(timeQuery(context.scope)), context.scope);
  return <RowList<AiTotalsRow> state={state} context={context} specs={tokenColumns()}
    text={{ caption: 'Tokens by model', empty: 'No AI runs in this time range.' }} />;
}

function Tools(context: Context) {
  const state = useRead(() => context.data.readTimings!({ ...timeQuery(context.scope), kinds: ['tool_call'] }), context.scope);
  return <RowList state={state} context={context} specs={toolColumns(columnContext(context))}
    text={{ caption: 'Tool calls', empty: 'No tool calls in this time range.' }} />;
}

/** Errors thrown in the app's own pages. Every other origin, or none, is the server's side. */
const BROWSER_ORIGINS: ReadonlySet<ErrorOrigin> = new Set(['page', 'window']);
const inBrowser = (row: ErrorGroupRow) => row.origin !== null && BROWSER_ORIGINS.has(row.origin);

function Errors({ context, browser }: { context: Context; browser: boolean }) {
  const state = useRead(() => context.data.readErrorGroups!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} keep={row => inBrowser(row) === browser}
    specs={errorColumns(columnContext(context), { origin: !browser })}
    text={{ caption: browser ? 'Browser errors' : 'Server errors', empty: browser ? 'No browser errors in this time range.' : 'No server errors in this time range.' }} />;
}

const BrowserErrors = (context: Context) => <Errors context={context} browser />;
const ServerErrors = (context: Context) => <Errors context={context} browser={false} />;

function Crashes(context: Context) {
  const state = useRead(() => context.data.readCrashes!(timeQuery(context.scope)), context.scope);
  return <RowList state={state} context={context} specs={crashColumns(columnContext(context))}
    text={{ caption: 'Crashes', empty: 'No crashes in this time range.' }} />;
}

interface ModulePanel extends ObservabilityPanel<ReactNode> {
  readonly read: keyof ObservabilityPageData;
}

/** The module's tabs, holding only the panels whose read the host has. */
export function moduleTabs({ data, translate }: { data: ObservabilityPageData; translate: (key: string) => string }): readonly PageTab<ReactNode>[] {
  const panel = (id: string, title: string, read: keyof ObservabilityPageData, Panel: ObservabilityPanel<ReactNode>['Panel']): ModulePanel =>
    ({ id, title: translate(title), read, Panel });
  const tabs = [
    { id: 'ai', label: translate('AI'), needs: ['readAiTotals', 'readAiRuns'] as const, panels: [
      panel('models', 'Models', 'readAiTotals', Models),
      panel('tools', 'Tools', 'readTimings', Tools),
      panel('tokens', 'Tokens', 'readAiTotals', Tokens),
    ] },
    { id: 'errors', label: translate('Errors'), needs: ['readErrorGroups', 'readCrashes'] as const, panels: [
      panel('browser', 'Browser', 'readErrorGroups', BrowserErrors),
      panel('server', 'Server', 'readErrorGroups', ServerErrors),
      panel('crashes', 'Crashes', 'readCrashes', Crashes),
    ] },
  ];
  // Timings alone are not an AI tab, so each tab also names the reads it is about.
  return tabs.filter(tab => tab.needs.some(read => data[read] !== undefined))
    .map(({ id, label, panels }) => ({ id, label, split: true, panels: panels.filter(entry => data[entry.read] !== undefined) }));
}
