import type { TraceLaunch } from '@jini-ai/core/contracts/observability';
import { type Translate } from '@jini-ai/core/text';

import { ConfirmDialog, useFetchQuery } from '../../react/kit.js';

import { useClearTrace } from './hooks/use-speed.hooks.js';
import { SPEED_WINDOWS, type SpeedWindow, type TraceScope } from './speed-rules.js';
import { TraceLoad } from './trace-load.js';
import type { TracePort } from './trace-port.js';

const WINDOW_LABELS: Record<SpeedWindow, string> = { hour: 'Last hour', day: 'Last 24 hours', week: 'Last 7 days', all: 'All time' };

interface ScopeBarProps {
  t: Translate;
  read: TracePort;
  scope: TraceScope;
  onScope: (scope: TraceScope) => void;
}

/** The filters every tab shares, Refresh, and Clear when the host allows it. */
export function TraceScopeBar({ t, read, scope, onScope }: ScopeBarProps) {
  const rerun = () => onScope({ ...scope, revision: scope.revision + 1 });
  return <div className="jini-observability-speed-filters">
    <label>{t('Time window')}
      <select value={scope.window} onChange={(event) => onScope({ ...scope, window: event.target.value as SpeedWindow })}>
        {(Object.keys(SPEED_WINDOWS) as SpeedWindow[]).map((key) => <option key={key} value={key}>{t(WINDOW_LABELS[key])}</option>)}
      </select>
    </label>
    {read.readLaunches ? <LaunchFilters t={t} read={read.readLaunches} scope={scope} onScope={onScope} /> : null}
    <button type="button" className="jini-button" onClick={rerun}>{t('Refresh')}</button>
    {read.clearTrace ? <ClearTrace t={t} clear={read.clearTrace} onCleared={rerun} /> : null}
  </div>;
}

/** The app versions and chips that have actually been recorded, with each chip's processor names. */
export function launchChoices({ launches }: { launches: readonly TraceLaunch[] }) {
  const versions = new Set<string>();
  const chips = new Map<string, Set<string>>();
  for (const { appVersion, arch, cpuModel } of launches) {
    if (appVersion !== null) versions.add(appVersion);
    const models = chips.get(arch) ?? new Set<string>();
    if (cpuModel !== null) models.add(cpuModel);
    chips.set(arch, models);
  }
  return {
    versions: [...versions].sort().reverse(),
    chips: [...chips].map(([value, models]) => ({ value, label: models.size === 0 ? value : `${value} (${[...models].join(', ')})` })),
  };
}

function LaunchFilters({ t, read, scope, onScope, useFetchQueryHook = useFetchQuery }: Omit<ScopeBarProps, 'read'> & { read: NonNullable<TracePort['readLaunches']>; useFetchQueryHook?: typeof useFetchQuery }) {
  const query = useFetchQueryHook({ key: ['observability', 'launch-choices', String(scope.revision)], fetch: () => read({ since: 0 }) }, { staleTime: 0 });
  if (query.error) return <TraceLoad t={t} query={query}>{() => null}</TraceLoad>;
  const { versions, chips } = launchChoices({ launches: query.data?.launches ?? [] });
  return <>
    <label>{t('App version')}
      <select value={scope.appVersion} onChange={(event) => onScope({ ...scope, appVersion: event.target.value })}>
        <option value="">{t('All versions')}</option>
        {versions.map((version) => <option key={version} value={version}>{version}</option>)}
      </select>
    </label>
    <label>{t('Chip')}
      <select value={scope.arch} onChange={(event) => onScope({ ...scope, arch: event.target.value })}>
        <option value="">{t('All chips')}</option>
        {chips.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  </>;
}

function ClearTrace({ t, clear, onCleared, useClearTraceHook = useClearTrace }: { t: Translate; clear: NonNullable<TracePort['clearTrace']>; onCleared: () => void; useClearTraceHook?: typeof useClearTrace }) {
  const dialog = useClearTraceHook({ clear, onCleared });
  return <>
    <button type="button" className="jini-button" onClick={dialog.show}>{t('Clear recorded data')}</button>
    {dialog.cleared ? <span role="status">{t('Recorded data was cleared.')}</span> : null}
    <ConfirmDialog
      open={dialog.open}
      title={t('Clear recorded data?')}
      body={<>
        <p>{t('This removes the recorded timings and their steps, errors, resource samples, past launches, and the assistant tasks, replies and tool calls kept for tracing, including any recorded text. Server log lines are kept. This cannot be undone.')}</p>
        {dialog.error ? <p className="jini-observability-alert" role="alert">{dialog.error}</p> : null}
      </>}
      confirmLabel={t('Clear recorded data')}
      cancelLabel={t('Cancel')}
      tone="danger"
      pending={dialog.pending}
      onConfirm={() => dialog.confirm()}
      onCancel={dialog.hide}
    />
  </>;
}
