/** @file The observability page: its tabs, the time range and Refresh. It asks no sign-in of its own
 * and shows no status row; the host places it in its own frame. */
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { ObservabilityPageOptions, ObservabilityUiSlots } from '@jini-ai/core/contracts/observability-module';
import { ClearRecorded } from './clear.js';
import { ExportSettingsContext, type ExportSettingsControl } from './export-settings.js';
import { LocaleContext, TranslateContext, pageSlots } from './kit.js';
import { DEFAULT_RANGES, openTarget, resolveTabs, scopeOf } from './model.js';
import { RowRequestContext, useRowRequest } from './open-row.js';
import { moduleTabs } from './panels.js';
import { useDeclaredKinds } from './record-panel.js';
import { ReportingContext, type Reporting } from './report-actions.js';
import { TabRow } from './tabs.js';
import { ReadAllAgain } from './use-read.js';
import { useVersions, VersionFailure, VersionSelect } from './version-filter.js';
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
function useScope({ data, ranges = DEFAULT_RANGES, defaultRange = '24h' }: ObservabilityPageProps) {
  const [rangeId, setRangeId] = useState(defaultRange);
  const [refreshes, setRefreshes] = useState(0);
  // `ranges` is left out: a host that builds it on every render would ask again without end.
  const time = useMemo(() => scopeOf({ ranges, rangeId, now: Date.now() }), [rangeId, refreshes]);
  const versions = useVersions({ data, since: time.since, asked: `${rangeId} ${refreshes}` });
  const { picked } = versions;
  const scope = useMemo(() => (picked === undefined ? time : { ...time, appVersion: picked }), [time, picked]);
  return { ranges, scope, versions, setRangeId, refresh: () => setRefreshes(count => count + 1) };
}

function RangeControls({ time, translate }: { time: ReturnType<typeof useScope>; translate: (key: string) => string }) {
  return (
    <div className="jini-obs-controls">
      <VersionSelect versions={time.versions} translate={translate} />
      <select aria-label={translate('Time range')} value={time.scope.rangeId} onChange={event => time.setRangeId(event.target.value)}>
        {time.ranges.map(range => <option key={range.id} value={range.id}>{translate(range.label)}</option>)}
      </select>
      <button type="button" className="jini-obs-button" onClick={time.refresh}>{translate('Refresh')}</button>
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
  return <ObservabilityPageInner {...props} useAddressHook={useAddress} useScopeHook={useScope} useRowRequestHook={useRowRequest} />;
}

export function ObservabilityPageInner(props: ObservabilityPageProps & {
  useAddressHook?: typeof useAddress | undefined; useScopeHook?: typeof useScope | undefined;
  useRowRequestHook?: typeof useRowRequest | undefined;
}) {
  const { useAddressHook = useAddress, useScopeHook = useScope, useRowRequestHook = useRowRequest } = props;
  const { data, locale } = props;
  const slots = pageSlots(props.slots);
  const { translate } = slots;
  const time = useScopeHook(props);
  const tabs = resolveTabs(moduleTabs({
    data, translate, settings: props.exportSettings !== undefined, warningLimits: props.warningSettings !== undefined,
    records: useDeclaredKinds({ data, asked: time.scope }),
  }), props);
  const [address, openTab] = useAddressHook(props);
  const ids = useId();
  const rowRequest = useRowRequestHook();
  const { tab, panel } = openTarget(tabs, address);
  if (tab === undefined || panel === undefined) return <p className="jini-obs jini-obs-empty">{translate('Nothing is recorded here to show.')}</p>;
  const context = withLocale({ scope: time.scope, data, slots, openTab }, locale);
  const panelId = `${ids}-panel`;
  const split = tab.split === true && tab.panels.length > 1;
  const shown = tab.split === true ? [panel] : tab.panels;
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
      <div className="jini-obs">
        <div className="jini-obs-bar-row">
          <TabRow items={tabs} selected={tab.id} label={translate('Observability')} idPrefix={`${ids}-tab`} panelId={panelId} onSelect={openTab} />
          <RangeControls time={time} translate={translate} />
        </div>
        {split ? (
          <TabRow second items={tab.panels.map(entry => ({ id: entry.id, label: entry.title ?? entry.id }))} selected={panel.id}
            label={tab.label} idPrefix={`${ids}-part`} panelId={panelId} onSelect={id => openTab(`${tab.id}/${id}`)} />
        ) : null}
        <VersionFailure versions={{ ...time.versions, retry: time.refresh }} translate={translate} />
        <div role="tabpanel" id={panelId} aria-labelledby={split ? `${ids}-part-${panel.id}` : `${ids}-tab-${tab.id}`} className="jini-obs-panel">
          {shown.map(entry => <entry.Panel key={`${tab.id}/${entry.id}`} {...context} />)}
        </div>
        <ClearRecorded data={data} slots={slots} onCleared={time.refresh} />
      </div>
      </ReportingContext.Provider>
      </RowRequestContext.Provider>
      </ReadAllAgain.Provider>
      </WarningSettingsContext.Provider>
      </ExportSettingsContext.Provider>
      </LocaleContext.Provider>
    </TranslateContext.Provider>
  );
}
