/** @file On the first tab, the names whose latest run failed, each leading to its row on the tab that
 * says why. Incomplete and failed reads are visible even when they supplied no rows. */
import { useContext } from 'react';
import type { FailureFacts, TraceTimingRow } from '@jini-ai/core/contracts/observability';
import type { AiTotalsRow, JobFailuresRow } from '@jini-ai/core/contracts/observability-module';
import { aiTotalsKey, aiTotalsName } from './ai-totals.js';
import { readableName } from './error-title.js';
import { jobFailureKey } from './job-failures.js';
import { Flag } from './kit.js';
import { failureOf, formatTime, type ReadFailure } from './model.js';
import { RowRequestContext } from './open-row.js';
import { Failure, timeQuery, type Context } from './row-list.js';
import { timingKey } from './timing-examples.js';
import { useRead, type ReadHooked } from './use-read.js';

const LISTED = 10;

export interface FailingNow {
  /** The address of the tab the row is on, and the row's key there. */
  readonly list: string;
  readonly key: string;
  readonly name: string;
  readonly area: string;
  readonly lastFailedAt: number;
  readonly scope: Context['scope'];
  readonly row: TraceTimingRow | AiTotalsRow | JobFailuresRow;
}

/** Job names are dotted ids; routes, statements and addresses are left as they are. */
const readableFailing = ({ list, name }: FailingNow) => (list === 'jobs/counts' ? readableName(name) : name);

const stillFailing = <Row extends FailingNow['row'] & { failure?: FailureFacts | undefined }>(
  rows: readonly Row[], scope: Context['scope'], entry: (row: Row) => Omit<FailingNow, 'lastFailedAt' | 'row' | 'scope'>,
) =>
  rows.flatMap(row => (row.failure?.stillFailing === true ? [{ ...entry(row), row, scope, lastFailedAt: row.failure.lastFailedAt }] : []));

/** Each kind is read as its own tab reads it, so that the row is among the tab's rows. */
const TIMED = [
  { kind: 'http.request', list: 'server/requests', area: 'Server requests' },
  { kind: 'db.query', list: 'database/queries', area: 'Database queries' },
  { kind: 'http.outbound', list: 'outside/calls', area: 'Outside services' },
  { kind: 'tool_call', list: 'ai/tools', area: 'Tool calls' },
];

interface ActiveRead { readonly rows: readonly FailingNow[]; readonly truncated: boolean }
const EMPTY: ActiveRead = { rows: [], truncated: false };

function timed({ data, scope }: Context): Promise<ActiveRead>[] {
  const read = data.readTimings;
  if (read === undefined) return [];
  return TIMED.map(async ({ kind, list, area }) => {
    const { rows, truncated } = await read({ ...timeQuery(scope), kinds: [kind], activeFailures: true });
    return { rows: stillFailing(rows, scope, row => ({ list, area, key: timingKey(row), name: row.name })), truncated };
  });
}

async function models({ data, scope }: Context): Promise<ActiveRead> {
  const read = await data.readAiTotals?.({ ...timeQuery(scope), activeFailures: true });
  if (read === undefined) return EMPTY;
  return { rows: stillFailing(read.rows, scope, row => ({
    list: 'ai/models', area: 'AI models', key: aiTotalsKey(row), name: aiTotalsName(row),
  })), truncated: read.truncated };
}

async function jobs({ data, scope }: Context): Promise<ActiveRead> {
  const { limit: _, ...query } = timeQuery(scope);
  const read = await data.readJobTotals?.({ ...query, activeFailures: true });
  if (read === undefined) return EMPTY;
  return { rows: stillFailing(read.failures ?? [], scope, row => ({
    list: 'jobs/counts', area: 'Background jobs', key: jobFailureKey(row), name: row.name,
  })), truncated: read.truncated || read.endedSampled === true || read.failuresTruncated === true };
}

/** Reads are independent: one area can display its failure while the others still show their rows. */
async function failingNow(context: Context): Promise<ActiveRead & { readonly errors: readonly ReadFailure[] }> {
  const answers = await Promise.allSettled([...timed(context), models(context), jobs(context)]);
  const successes = answers.flatMap(answer => answer.status === 'fulfilled' ? [answer.value] : []);
  const rows = successes.flatMap(answer => answer.rows).sort((one, other) => other.lastFailedAt - one.lastFailedAt);
  return { rows, truncated: successes.some(answer => answer.truncated),
    errors: answers.flatMap(answer => answer.status === 'rejected' ? [failureOf(answer.reason)] : []) };
}

function ActiveReadStatus({ errors, truncated, retry, loading, translate }: {
  errors: readonly ReadFailure[]; truncated: boolean; retry: () => void; loading: boolean; translate: (key: string) => string;
}) {
  return (
    <>
      {errors.map((failure, index) => <Failure key={index} failure={{ ...failure, reading: loading }} retry={retry}
        retryLabel="Try again" translate={translate} />)}
      {truncated ? <p role="status" className="jini-obs-note">{translate('The active failure list is incomplete.')}</p> : null}
      {truncated && errors.length === 0 ? (
        <button className="jini-obs-button" type="button" disabled={loading} onClick={retry}>{translate('Try again')}</button>
      ) : null}
    </>
  );
}

export function FailingNowList({ useReadHook = useRead, ...context }: Context & ReadHooked) {
  const { value, retry, loading } = useReadHook(() => failingNow(context), context.scope);
  const { want } = useContext(RowRequestContext);
  const { translate } = context.slots;
  if (value === undefined) return null;
  const { truncated, errors } = value;
  // A read can hold its previous answer while a new range or version is loading.
  const rows = value.rows.filter(entry => entry.scope === context.scope);
  if (rows.length === 0 && errors.length === 0 && !truncated) return null;
  const open = ({ list, key, row, scope }: FailingNow) => {
    if (scope !== context.scope) return;
    want({ list, key, active: { row, scope } });
    context.openTab(list);
  };
  return (
    <section className="jini-obs-failing">
      <h3 className="jini-obs-heading">{translate('Failing now')}</h3>
      <ActiveReadStatus errors={errors} truncated={truncated} retry={retry} loading={loading} translate={translate} />
      <ul>
        {rows.slice(0, LISTED).map(entry => (
          <li key={`${entry.list}/${entry.key}`}>
            <Flag value={1} tone="problem" translate={translate} />
            <button type="button" className="jini-obs-link" title={entry.name} onClick={() => open(entry)}>{readableFailing(entry)}</button>
            <span className="jini-obs-note">
              {`${translate(entry.area)}, ${translate('Last failed')} ${formatTime({ at: entry.lastFailedAt, locale: context.locale })}`}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > LISTED ? <p className="jini-obs-note">{`${translate('More are failing')}: ${rows.length - LISTED}`}</p> : null}
    </section>
  );
}
