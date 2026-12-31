/** @file The observability page: its tabs, the time range and Refresh. It asks no sign-in of its own
 * and shows no status row; the host places it in its own frame. */
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { ObservabilityPageOptions, ObservabilityUiSlots } from '@jini-ai/core/contracts/observability-module';
import { ClearRecorded } from './clear.js';
import { ErrorTitleContext, type ErrorTitle } from './error-title.js';
import { ExportSettingsContext, type ExportSettingsControl } from './export-settings.js';
import { LocaleContext, TranslateContext, pageSlots } from './kit.js';
import { DEFAULT_RANGES, openTarget, resolveTabs, scopeOf } from './model.js';
import { RowRequestContext, useRowRequest } from './open-row.js';
import { moduleTabs, type PageControl } from './panels.js';
import { ReportingContext, type Reporting } from './report-actions.js';
import { countLabel, useFirstWithRows, useTabCounts } from './tab-counts.js';
import { TabRow } from './tabs.js';
import { ReadAllAgain } from './use-read.js';
import { useVersions, VersionFailure, VersionSelect, VersionsContext } from './version-filter.js';
import { WarningSettingsContext, type WarningSettingsControl } from './warning-settings.js';

export type ObservabilityPageProps = Omit<ObservabilityPageOptions<ReactNode>, 'slots'> & {
  /** Any of the host's own parts; the rest are the package's plain ones. */
  readonly slots?: Partial<ObservabilityUiSlots<ReactNode>> | undefined;
  /** Given, the export tab holds the settings form. */
  readonly exportSettings?: ExportSettingsControl | undefined;
  /** Given, the resources tab holds the form for the warning limits. */
  readonly warningSettings?: WarningSettingsControl | undefined;
  /** Where a failure can be reported to. Without it there is only "Copy details". */
  readonly reporting?: Reporting | undefined;
  /** A display title for an error type, used in the error tables and the heading of an opened error.
   * Without it, or when it returns nothing, one is derived from a dotted id. What is recorded is unchanged. */
  readonly errorTitle?: ErrorTitle | undefined;
  /** `false` leaves out the page's own title, for a host that already shows one. */
  readonly showTitle?: boolean | undefined;
  /** The host's own buttons, shown after Refresh. They keep the host's styling. */
  readonly actions?: ReactNode | undefined;
};

/** The open address, kept here unless the host keeps it through `activeTab`. */
function useAddress({ activeTab, defaultTab, onTabChange }: ObservabilityPageProps) {
  const [own, setOwn] = useState(defaultTab);
  const open = (id: string) => {
    setOwn(id);
    onTabChange?.(id);
  };
  return [activeTab ?? own, open] as const;
}

/** The time and version asked about. Refresh takes "now" again, so every read is asked again. */
function useScope({ data, arch, computerFamily, ranges = DEFAULT_RANGES, defaultRange = '24h' }: ObservabilityPageProps) {
  const [rangeId, setRangeId] = useState(defaultRange);
  const [refreshes, setRefreshes] = useState(0);
  // `ranges` is left out: a host that builds it on every render would ask again without end.
  const time = useMemo(() => scopeOf({ ranges, rangeId, now: Date.now() }), [rangeId, refreshes]);
  const versions = useVersions({ data, since: time.since, asked: `${rangeId} ${refreshes}` });
  const { picked } = versions;
  const scope = useMemo(() => ({
    ...time, ...(picked === undefined ? {} : { appVersion: picked }),
    ...(arch === undefined ? {} : { arch }), ...(computerFamily === undefined ? {} : { computerFamily }),
  }), [time, picked, arch, computerFamily]);
  return { ranges, scope, versions, setRangeId, refresh: () => setRefreshes(count => count + 1) };
}

const EVERY_CONTROL: readonly PageControl[] = ['range', 'version', 'refresh'];

/** A control is shown when any panel on the screen answers to it. */
function controlsOf(panels: readonly object[]): ReadonlySet<PageControl> {
  return new Set(panels.flatMap(panel => ('controls' in panel ? panel.controls as readonly PageControl[] : EVERY_CONTROL)));
}

function RangeControls({ time, used, translate, actions }: {
  time: ReturnType<typeof useScope>; used: ReadonlySet<PageControl>; translate: (key: string) => string; actions: ReactNode;
}) {
  return (
    <div className="jini-obs-controls">
      {used.has('version') ? <VersionSelect versions={time.versions} translate={translate} /> : null}
      {used.has('range') ? (
        <select aria-label={translate('Time range')} value={time.scope.rangeId} onChange={event => time.setRangeId(event.target.value)}>
          {time.ranges.map(range => <option key={range.id} value={range.id}>{translate(range.label)}</option>)}
        </select>
      ) : null}
      {used.has('refresh') ? <button type="button" className="jini-obs-button" onClick={time.refresh}>{translate('Refresh')}</button> : null}
      {actions}
    </div>
  );
}

function settingsControl<Control extends object>(control: Control | undefined, translate: (key: string) => string) {
  return control === undefined ? undefined : { ...control, translate };
}

/** A panel is given `locale` only when the host set one. */
function withLocale<T extends object>(context: T, locale: string | undefined) {
  return { ...context, ...(locale === undefined ? {} : { locale }) };
}

export function ObservabilityPage(props: ObservabilityPageProps) {
  return <ObservabilityPageInner {...props} useAddressHook={useAddress} useScopeHook={useScope} useRowRequestHook={useRowRequest} useOpenPanelHook={useOpenPanel} />;
}

type Tabs = ReturnType<typeof resolveTabs<ReactNode>>;
type CountContext = Parameters<typeof useTabCounts>[2];

/** The second row of a tab: its panels, and whether there is a row at all. */
function secondRow(tab: Tabs[number] | undefined) {
  if (tab === undefined) return { tabId: '', split: false, panels: [] };
  const split = tab.split === true && tab.panels.length > 1;
  return { tabId: tab.id, split, panels: split ? tab.panels : [] };
}

function secondItems(panels: Tabs[number]['panels'], counts: ReturnType<typeof useTabCounts>['counts']) {
  return panels.map(entry => {
    const count = counts?.get(entry.id);
    return { id: entry.id, label: entry.title ?? entry.id, count: count === undefined ? undefined : countLabel(count) };
  });
}

/** A split tab shows one panel at a time; any other stacks them all. */
function onScreen(tab: Tabs[number] | undefined, panel: Tabs[number]['panels'][number] | undefined) {
  if (tab === undefined || panel === undefined) return [];
  return tab.split === true ? [panel] : tab.panels;
}

/** The tab and second-row panel on screen. A tab with a second row, opened without naming a panel,
 * opens on the first that has rows. */
function useOpenPanel({ tabs, address, context }: { tabs: Tabs; address: string | undefined; context: CountContext }) {
  const { tab, panel: asked } = openTarget(tabs, address);
  const { tabId, split, panels } = secondRow(tab);
  const { counts, pending } = useTabCounts(tabId, panels, context);
  const named = address?.split('/')[1] === asked?.id;
  // With no count at all, there is nothing to choose by.
  const settled = named || !split || counts?.size === 0;
  const first = useFirstWithRows({ tabId, panels, named: settled, counts });
  const panel = panels.find(entry => entry.id === first) ?? asked;
  // Waiting for the counts, rather than showing one panel and then moving to another.
  return { tab, panel, shown: onScreen(tab, panel), split, counts, waiting: pending && !named };
}

/** A split tab's own row of panels; other tabs have none. */
function SecondRow({ split, tab, selected, counts, idPrefix, panelId, openTab }: {
  split: boolean; tab: Tabs[number]; selected: string; counts: ReturnType<typeof useTabCounts>['counts'];
  idPrefix: string; panelId: string; openTab: (address: string) => void;
}) {
  if (!split) return null;
  return (
    <TabRow second selected={selected} items={secondItems(tab.panels, counts)}
      label={tab.label} idPrefix={idPrefix} panelId={panelId} onSelect={id => openTab(`${tab.id}/${id}`)} />
  );
}

export function ObservabilityPageInner(props: ObservabilityPageProps & {
  useAddressHook?: typeof useAddress | undefined; useScopeHook?: typeof useScope | undefined;
  useRowRequestHook?: typeof useRowRequest | undefined; useOpenPanelHook?: typeof useOpenPanel | undefined;
}) {
  const { useAddressHook = useAddress, useScopeHook = useScope, useRowRequestHook = useRowRequest, useOpenPanelHook = useOpenPanel } = props;
  const { data, locale } = props;
  const slots = pageSlots(props.slots);
  const { translate } = slots;
  const tabs = resolveTabs(moduleTabs({
    data, translate, settings: props.exportSettings !== undefined, warningLimits: props.warningSettings !== undefined,
  }), props);
  const [address, openTab] = useAddressHook(props);
  const time = useScopeHook(props);
  const ids = useId();
  const rowRequest = useRowRequestHook();
  const context = withLocale({ scope: time.scope, data, slots, openTab }, locale);
  const { tab, panel, shown, split, counts, waiting } = useOpenPanelHook({ tabs, address, context });
  if (tab === undefined || panel === undefined) return <p className="jini-obs jini-obs-empty">{translate('Nothing is recorded here to show.')}</p>;
  const panelId = `${ids}-panel`;
  const settings = settingsControl(props.exportSettings, translate);
  const limits = settingsControl(props.warningSettings, translate);
  return (
    <TranslateContext.Provider value={translate}>
      <LocaleContext.Provider value={locale}>
      <ExportSettingsContext.Provider value={settings}>
      <WarningSettingsContext.Provider value={limits}>
      <ReadAllAgain.Provider value={time.refresh}>
      <RowRequestContext.Provider value={rowRequest}>
      <ReportingContext.Provider value={props.reporting}>
      <ErrorTitleContext.Provider value={props.errorTitle}>
      <VersionsContext.Provider value={time.versions.versions}>
      <div className="jini-obs">
        <div className="jini-obs-head">
          {props.showTitle === false ? null : <h2 className="jini-obs-title">{translate('Observability')}</h2>}
          <RangeControls time={time} used={controlsOf(shown)} translate={translate} actions={props.actions} />
        </div>
        <div className="jini-obs-bar-row">
          <TabRow items={tabs} selected={tab.id} label={translate('Observability')} idPrefix={`${ids}-tab`} panelId={panelId} onSelect={openTab} />
        </div>
        <SecondRow split={split} tab={tab} selected={panel.id} counts={counts} idPrefix={`${ids}-part`} panelId={panelId} openTab={openTab} />
        <VersionFailure versions={{ ...time.versions, retry: time.refresh }} translate={translate} />
        <div role="tabpanel" id={panelId} aria-labelledby={split ? `${ids}-part-${panel.id}` : `${ids}-tab-${tab.id}`} className="jini-obs-panel">
          {waiting ? <p role="status" className="jini-obs-empty">{translate('Loading')}</p>
            : shown.map(entry => <entry.Panel key={`${tab.id}/${entry.id}`} {...context} />)}
        </div>
        <ClearRecorded data={data} slots={slots} onCleared={time.refresh} />
      </div>
      </VersionsContext.Provider>
      </ErrorTitleContext.Provider>
      </ReportingContext.Provider>
      </RowRequestContext.Provider>
      </ReadAllAgain.Provider>
      </WarningSettingsContext.Provider>
      </ExportSettingsContext.Provider>
      </LocaleContext.Provider>
    </TranslateContext.Provider>
  );
}
