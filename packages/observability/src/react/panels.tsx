/** @file The module's tabs, and the AI and errors panels. Each panel has the shape a host's panel
 * has, and shows only what the reader returns. */
import { useContext, useState, type ReactNode } from 'react';
import type { ObservabilityPageData, ObservabilityPanel } from '@jini-ai/core/contracts/observability-module';
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability';
import { AiRuns } from './ai-run-panels.js';
import { FailingNowList } from './failing-now.js';
import { NOTHING_MATCHES } from './filters.js';
import { ServerLogs, ToolGaps } from './log-panels.js';
import { CompareVersions } from './version-comparison.js';
import { AiTotals } from './ai-totals.js';
import { ENDED_UNEXPECTEDLY, aiModelColumns, crashColumns, errorColumns, tokenColumns } from './columns.js';
import { JobCounts, JobRuns } from './job-panels.js';
import type { PageTab } from './model.js';
import { LatestErrors, OVERVIEW_READS, OverviewCounts, Slowest } from './overview-panels.js';
import { Warnings } from './warning-panels.js';
import { WarningSettingsPanel } from './warning-settings.js';
import { ProductUsage } from './product-usage.js';
import { Pages, PageViews } from './page-panels.js';
import { ErrorList, FindError } from './error-panels.js';
import { ErrorTitleContext } from './error-title.js';
import type { PanelCount, PanelCounter } from './tab-counts.js';
import { ExportStatus } from './export-panels.js';
import { ExportSettingsPanel } from './export-settings.js';
import { ProcessChoice, roleQuery } from './process-choice.js';
import { Freezes, Memory, MemoryGrowth, Startup } from './process-panels.js';
import { RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { OutsideCalls, Queries, Requests, Tools } from './timing-panels.js';
import { useRead, type ReadHooked } from './use-read.js';

const Models = (context: Context) => <AiTotals {...context} list="ai/models" specs={aiModelColumns} caption="AI models" />;
const Tokens = (context: Context) => <AiTotals {...context} specs={tokenColumns} caption="Tokens by model" />;

/** Errors thrown in the app's own pages. Every other origin, or none, is the server's side. */
const BROWSER_ORIGINS: readonly ErrorOrigin[] = ['page', 'window', 'browser'];

const side = (browser: boolean) => (browser ? { origins: BROWSER_ORIGINS } : { excludeOrigins: BROWSER_ORIGINS });

const listed = ({ rows, truncated }: { rows: readonly unknown[]; truncated: boolean }): PanelCount => ({ rows: rows.length, truncated });
const countErrors = (browser: boolean): PanelCounter =>
  async ({ data, scope }) => listed(await data.readErrorGroups!({ ...timeQuery(scope), ...side(browser) }));
const countCrashes: PanelCounter = async ({ data, scope }) => listed(await data.readCrashes!(timeQuery(scope)));

/** Each list asks for its own side, so the row limit and "there are more rows" are about that list. */
function Errors({ context, browser, useReadHook = useRead }: ReadHooked & { context: Context; browser: boolean }) {
  const errorTitle = useContext(ErrorTitleContext);
  const state = useReadHook(() => context.data.readErrorGroups!({ ...timeQuery(context.scope), ...side(browser) }), context.scope);
  return <ErrorList state={state} context={context}
    specs={errorColumns(columnContext(context, errorTitle), { origin: !browser })}
    text={{ caption: browser ? 'Browser errors' : 'Server errors', empty: browser ? 'No browser errors in this time range.' : 'No server errors in this time range.' }} />;
}

const BrowserErrors = (context: Context) => <Errors context={context} browser />;
const ServerErrors = (context: Context) => <Errors context={context} browser={false} />;

function Crashes(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const [role, setRole] = useState('');
  const errorTitle = useContext(ErrorTitleContext);
  const state = useReadHook(() => context.data.readCrashes!({ ...timeQuery(context.scope), ...roleQuery(role) }),
    context.scope, role);
  const ended = state.value?.rows.some(row => row.reason === ENDED_UNEXPECTEDLY) ?? false;
  return (
    <>
      <ProcessChoice role={role} pick={setRole} state={state} translate={context.slots.translate} />
      <RowList state={state} context={context} specs={crashColumns(columnContext(context, errorTitle))} rowKey={row => row.crashId}
        text={{ caption: 'Crashes', empty: role === '' ? 'No crashes in this time range.' : NOTHING_MATCHES }} />
      {ended ? <p className="jini-obs-note">{context.slots.translate('A forced quit or a killed development server also counts as ended unexpectedly.')}</p> : null}
    </>
  );
}

interface ModulePanel extends ObservabilityPanel<ReactNode> {
  /** Absent for a panel that reads nothing. */
  readonly read?: keyof ObservabilityPageData | undefined;
  /** The page's controls that change what this panel shows. Absent is all of them. */
  readonly controls?: readonly PageControl[] | undefined;
  /** How many rows it has, for its second-row tab. */
  readonly count?: PanelCounter | undefined;
}

export type PageControl = 'range' | 'version' | 'refresh';

interface ModuleTab {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly split?: boolean;
  /** Reads the tab is about. Absent shows it when any of its panels has something to read. */
  readonly needs?: readonly (keyof ObservabilityPageData)[];
  readonly panels: readonly ModulePanel[];
}

/** The module's tabs, holding only the panels whose read the host has. */
export function moduleTabs({ data, translate, settings = false, warningLimits = false }: {
  data: ObservabilityPageData;
  translate: (key: string) => string;
  /** The host offers export settings. */
  settings?: boolean;
  /** The host offers warning settings. */
  warningLimits?: boolean;
}): readonly PageTab<ReactNode>[] {
  const panel = (
    id: string, title: string, read: keyof ObservabilityPageData, Panel: ObservabilityPanel<ReactNode>['Panel'],
    extra: Pick<ModulePanel, 'controls' | 'count'> = {},
  ): ModulePanel => ({ id, title: translate(title), read, Panel, ...extra });
  const areas = OVERVIEW_READS.filter(read => data[read] !== undefined);
  // An overview of one area would only repeat that area's tab, except that only it shows lost records.
  const overview = areas.length < 2 && data.readLosses === undefined ? [] : [
    panel('failing', 'Failing now', areas[0] ?? 'readLosses', FailingNowList),
    panel('counts', 'Counts', areas[0] ?? 'readLosses', OverviewCounts),
    panel('slowest', 'Slowest operations', 'readTimings', Slowest),
    panel('errors', 'Latest errors', 'readErrorGroups', LatestErrors),
  ];
  const tabs: readonly ModuleTab[] = [
    { id: 'overview', label: translate('Overview'), description: 'See recent failures, slow operations and how much was recorded.', panels: overview },
    { id: 'comparison', label: translate('Compare releases'), description: 'Compare timings and errors across releases.', panels: [
      // A comparison names its own versions.
      panel('releases', 'Compare releases', 'readVersionComparison', CompareVersions, { controls: ['range', 'refresh'] }),
    ] },
    { id: 'pages', label: translate('Pages'), description: 'See how quickly pages load and respond.', panels: [
      panel('speed', 'Speed', 'readPagePaintTotals', Pages),
      panel('views', 'Page views', 'readPagePaints', PageViews),
    ] },
    { id: 'server', label: translate('Server'), description: 'Inspect recorded server activity.', split: true, panels: [
      panel('requests', 'Requests', 'readTimings', Requests),
      panel('logs', 'Logs', 'readServerLogs', ServerLogs),
    ] },
    { id: 'database', label: translate('Database'), description: 'Compare query timings and inspect individual calls.', panels: [panel('queries', 'Queries', 'readTimings', Queries)] },
    // Timings alone are not an AI tab, so this one names the reads it is about.
    { id: 'ai', label: translate('AI'), description: 'Inspect assistant activity and model usage.', split: true, needs: ['readAiTotals', 'readAiRuns', 'readToolGaps'], panels: [
      panel('models', 'Models', 'readAiTotals', Models),
      panel('runs', 'Runs', 'readAiRuns', AiRuns),
      panel('tools', 'Tools', 'readTimings', Tools),
      panel('tokens', 'Tokens', 'readAiTotals', Tokens),
      panel('gaps', 'Missing tools', 'readToolGaps', ToolGaps),
    ] },
    { id: 'outside', label: translate('Outside services'), description: 'See how calls to other services performed.', panels: [panel('calls', 'Calls', 'readTimings', OutsideCalls)] },
    { id: 'jobs', label: translate('Jobs'), description: 'Check the status and outcomes of background work.', panels: [
      panel('counts', 'Counts', 'readJobTotals', JobCounts),
      panel('runs', 'Runs', 'readJobs', JobRuns),
    ] },
    { id: 'errors', label: translate('Errors'), description: 'Investigate recorded errors and crashes.', split: true, panels: [
      panel('browser', 'Browser', 'readErrorGroups', BrowserErrors, { count: countErrors(true) }),
      panel('server', 'Server', 'readErrorGroups', ServerErrors, { count: countErrors(false) }),
      panel('crashes', 'Crashes', 'readCrashes', Crashes, { count: countCrashes }),
      // One error by its id, from any time and version.
      panel('find', 'Find by id', 'readError', FindError, { controls: ['refresh'] }),
    ] },
    { id: 'resources', label: translate('Resources'), description: 'Check for high memory use, freezes and other resource problems.', split: true, panels: [
      panel('warnings', 'Warnings', 'readWarnings', Warnings),
      panel('memory', 'Memory', 'readResourceSeries', Memory),
      panel('growth', 'Memory growth', 'readProcessMemory', MemoryGrowth),
      panel('freezes', 'Freezes', 'readFreezes', Freezes),
      ...(warningLimits ? [{ id: 'limits', title: translate('Warning limits'), Panel: WarningSettingsPanel, controls: [] }] : []),
    ] },
    { id: 'startup', label: translate('Start-up'), description: 'See which start-up steps took time or failed.', panels: [panel('steps', 'Steps', 'readStartupSteps', Startup)] },
    { id: 'product-usage', label: translate('Product usage'), description: 'See recorded product event counts.', panels: [
      panel('events', 'Events', 'readProductUsage', ProductUsage),
    ] },
    { id: 'export', label: translate('Export'), description: 'Review how recorded data is sent to other services.', panels: [
      ...(settings ? [{ id: 'settings', title: translate('Settings'), Panel: ExportSettingsPanel, controls: [] }] : []),
      // How sending goes now: no time range applies.
      panel('status', 'Status', 'readExportStatus', ExportStatus, { controls: ['refresh'] }),
    ] },
  ];
  const offered = (read: keyof ObservabilityPageData) => data[read] !== undefined;
  return tabs.filter(tab => tab.needs?.some(offered) ?? true)
    .map(({ id, label, description, split = false, panels }) => ({
      id, label, description: translate(description), split, panels: panels.filter(entry => entry.read === undefined || offered(entry.read)),
    }))
    .filter(tab => tab.panels.length > 0);
}
