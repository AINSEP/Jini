import { useContext, useState } from 'react';
import type { ReleaseKind, VersionComparison, VersionComparisonQuery, VersionSnapshot } from '@jini-ai/core/contracts/observability-module';
import { ErrorTitleContext, errorName } from './error-title.js';
import { failureOf, formatTime } from './model.js';
import { Failure, type Context } from './row-list.js';
import { useRead } from './use-read.js';
import { VersionsContext } from './version-filter.js';

function Counts({ label, snapshot, context }: { label: string; snapshot: VersionSnapshot; context: Context }) {
  const { translate } = context.slots;
  const format = (at: number) => formatTime({ at, locale: context.locale });
  return (
    <section>
      <h3>{label}</h3>
      <p>{format(snapshot.since)} → {format(snapshot.until)}</p>
      <dl>
        <dt>{translate('Timing observations')}</dt><dd>{snapshot.timingCount}</dd>
        <dt>{translate('Errors')}</dt><dd>{snapshot.errorCount}</dd>
      </dl>
    </section>
  );
}

function ErrorCounts({ result, translate }: { result: VersionComparison; translate: Context['slots']['translate'] }) {
  const before = new Map(result.baseline.errors.map(error => [error.groupId, error]));
  const after = new Map(result.candidate.errors.map(error => [error.groupId, error]));
  const groups = new Map([...before, ...after]);
  const errorTitle = useContext(ErrorTitleContext);
  const cut = translate('The range has too many records to count this group.');
  const count = (errors: typeof before, id: string, truncated: boolean) =>
    errors.get(id)?.count ?? (truncated ? <span title={cut} aria-label={cut}>{'\u2014'}</span> : 0);
  return (
    <details>
      <summary>{translate('Error group counts')}</summary>
      <table>
        <thead><tr><th>{translate('Error group')}</th><th>{translate('Baseline')}</th><th>{translate('Candidate')}</th></tr></thead>
        <tbody>{[...groups].map(([id, error]) =>
          <tr key={id}><th scope="row" title={error.type}>{errorName(error.type, errorTitle)} {error.code} · {id}</th>
            <td>{count(before, id, result.baseline.truncated)}</td>
            <td>{count(after, id, result.candidate.truncated)}</td></tr>)}</tbody>
      </table>
    </details>
  );
}

function Changes({ result, translate }: { result: VersionComparison; translate: Context['slots']['translate'] }) {
  const { baseline, candidate, minCount, slowdowns, newErrors } = result;
  const errorTitle = useContext(ErrorTitleContext);
  if (baseline.truncated || candidate.truncated) {
    // A partial read may miss a baseline error group or skew the duration distribution.
    return <p role="status">{translate('The range has too many records to assess regressions. Try a smaller range.')}</p>;
  }
  if (Math.min(baseline.timingCount, candidate.timingCount) < minCount) {
    return <p role="status">{translate('Too few timing observations to assess regressions.')}</p>;
  }
  return (
    <>
      <h3>{translate('Slowdowns')}</h3>
      <ul>{slowdowns.map(({ baseline: before, candidate: after }) =>
        <li key={JSON.stringify([after.kind, after.name])}>{after.kind} · {after.name} · P95 {before.p95Ms} → {after.p95Ms} ms ({before.count} → {after.count})</li>)}</ul>
      {slowdowns.length === 0 ? <p>{translate('No slowdowns met the thresholds.')}</p> : null}
      <h3>{translate('New error groups')}</h3>
      <ul>{newErrors.map(error =>
        <li key={error.groupId} title={error.type}>{errorName(error.type, errorTitle)} {error.code} · {error.groupId} · {error.count}</li>)}</ul>
      {newErrors.length === 0 ? <p>{translate('No new error groups met the thresholds.')}</p> : null}
    </>
  );
}

type ReleaseSelection = Pick<VersionComparisonQuery, 'releaseKind' | 'baseline' | 'candidate' | 'minCount'>;

function Result({ context, selection, useReadHook = useRead }: {
  context: Context; selection: ReleaseSelection; useReadHook?: typeof useRead;
}) {
  const { scope, data, slots: { translate } } = context;
  const state = useReadHook(() => data.readVersionComparison!({
    ...selection, since: scope.since, ...(scope.until === undefined ? {} : { until: scope.until }),
  }), scope);
  if (state.error !== undefined) return <Failure failure={state.error} retry={state.retry} translate={translate} />;
  if (state.loading || state.value === undefined) return <p role="status">{translate('Loading')}</p>;
  const result = state.value;
  const label = result.baselineSavedAt === null ? 'Baseline' : 'Saved baseline';
  return (
    <div className="jini-obs-compare">
      <Counts label={translate(label) + ' · ' + selection.baseline} snapshot={result.baseline} context={context} />
      <Counts label={translate('Candidate') + ' · ' + selection.candidate} snapshot={result.candidate} context={context} />
      <Changes result={result} translate={translate} />
      <ErrorCounts result={result} translate={translate} />
    </div>
  );
}

/** A list of the recorded versions where there are some, with a way to type one that is not listed,
 * such as a saved baseline older than the time range. */
function ReleaseField({ label, value, onChange, versions, translate }: {
  label: string; value: string; onChange: (value: string) => void; versions: readonly string[];
  translate: Context['slots']['translate'];
}) {
  const [typing, setTyping] = useState(false);
  const listed = versions.length > 0 && !typing;
  return (
    <label>{translate(label)}
      {listed ? (
        <select value={value} required onChange={event => {
          if (event.target.value !== OTHER) {
            onChange(event.target.value);
            return;
          }
          setTyping(true);
          onChange('');
        }}>
          <option value="">{translate('Choose a version')}</option>
          {versions.map(version => <option key={version} value={version}>{version}</option>)}
          <option value={OTHER}>{translate('Another version\u2026')}</option>
        </select>
      ) : <input value={value} maxLength={128} onChange={event => onChange(event.target.value)} required />}
    </label>
  );
}
/** Not a version anyone can record: it holds a space at each end, and versions are trimmed. */
const OTHER = ' other ';

function SaveBaseline({ context, releaseKind, baseline, onSaved }: {
  context: Context; releaseKind: ReleaseKind; baseline: string; onSaved: () => void;
}) {
  const { scope, data, slots: { translate } } = context;
  const [result, setResult] = useState<{ status: 'pending' | 'saved' } | { status: 'error'; error: unknown }>();
  const save = async () => {
    setResult({ status: 'pending' });
    try {
      await data.saveVersionBaseline!({ releaseKind, baseline, since: scope.since, ...(scope.until === undefined ? {} : { until: scope.until }) });
      setResult({ status: 'saved' });
      onSaved();
    } catch (error) {
      setResult({ status: 'error', error });
    }
  };
  return (
    <>
      <button type="button" className="jini-obs-button" disabled={baseline === '' || result?.status === 'pending'} onClick={() => void save()}>
        {translate('Save or replace baseline')}
      </button>
      {result?.status === 'saved' ? <span role="status">{translate('Baseline saved')}</span> : null}
      {result?.status === 'error' ? <Failure failure={failureOf(result.error)} retry={() => void save()} translate={translate} /> : null}
    </>
  );
}

export function CompareVersions(context: Context) {
  const { data, slots: { translate } } = context;
  const [releaseKind, setKind] = useState<ReleaseKind>('version');
  const [baseline, setBaseline] = useState('');
  const [candidate, setCandidate] = useState('');
  const [minCount, setMinCount] = useState(20);
  const [asked, setAsked] = useState<{ selection: ReleaseSelection; revision: number }>();
  const recorded = useContext(VersionsContext);
  // Launch records hold versions, not commits.
  const versions = releaseKind === 'version' ? recorded : [];
  return (
    <>
      <form className="jini-obs-filters" onSubmit={event => {
        event.preventDefault();
        setAsked(previous => ({ selection: { releaseKind, baseline: baseline.trim(), candidate: candidate.trim(), minCount },
          revision: (previous?.revision ?? 0) + 1 }));
      }}>
        <label>{translate('Release identifier')}
          <select value={releaseKind} onChange={event => setKind(event.target.value as ReleaseKind)}>
            <option value="version">{translate('Version')}</option>
            <option value="commit">{translate('Commit')}</option>
          </select>
        </label>
        <ReleaseField key={`baseline-${releaseKind}`} label="Baseline" value={baseline} onChange={setBaseline} versions={versions} translate={translate} />
        <ReleaseField key={`candidate-${releaseKind}`} label="Candidate" value={candidate} onChange={setCandidate} versions={versions} translate={translate} />
        <label>{translate('Minimum samples')} <input type="number" min={1} step={1} value={minCount || ''} required
          onChange={event => setMinCount(Number(event.target.value))} /></label>
        <button className="jini-obs-button jini-obs-button--primary" type="submit">{translate('Compare')}</button>
      </form>
      {data.saveVersionBaseline === undefined ? null :
        <SaveBaseline key={JSON.stringify([releaseKind, baseline])} context={context} releaseKind={releaseKind} baseline={baseline.trim()}
          onSaved={() => setAsked(previous => previous === undefined ? undefined : { ...previous, revision: previous.revision + 1 })} />}
      {asked === undefined ? null : <Result key={asked.revision} context={context} selection={asked.selection} />}
    </>
  );
}
