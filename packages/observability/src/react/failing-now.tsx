/** @file On the first tab, the names whose latest run failed, each leading to its row on the tab that
 * says why. Nothing shows when nothing is failing. A read that fails adds nothing here: the count
 * cards of the same reads already say so. */
import { useContext } from 'react';
import type { FailureFacts } from '@jini-ai/core/contracts/observability';
import { aiTotalsKey, aiTotalsName } from './ai-totals.js';
import { jobFailureKey } from './job-failures.js';
import { Flag } from './kit.js';
import { formatTime } from './model.js';
import { RowRequestContext } from './open-row.js';
import { timeQuery, type Context } from './row-list.js';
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
}

const stillFailing = <Row extends { failure?: FailureFacts | undefined }>(rows: readonly Row[], entry: (row: Row) => Omit<FailingNow, 'lastFailedAt'>) =>
  rows.flatMap(row => (row.failure?.stillFailing === true ? [{ ...entry(row), lastFailedAt: row.failure.lastFailedAt }] : []));

/** Each kind is read as its own tab reads it, so that the row is among the tab's rows. */
const TIMED = [
  { kind: 'http.request', list: 'server/requests', area: 'Server requests' },
  { kind: 'db.query', list: 'database/queries', area: 'Database queries' },
  { kind: 'http.outbound', list: 'outside/calls', area: 'Outside services' },
  { kind: 'tool_call', list: 'ai/tools', area: 'Tool calls' },
];

function timed({ data, scope }: Context): Promise<FailingNow[]>[] {
  const read = data.readTimings;
  if (read === undefined) return [];
  return TIMED.map(async ({ kind, list, area }) => {
    const { rows } = await read({ ...timeQuery(scope), kinds: [kind] });
    return stillFailing(rows, row => ({ list, area, key: timingKey(row), name: row.name }));
  });
}

async function models({ data, scope }: Context): Promise<FailingNow[]> {
  const rows = (await data.readAiTotals?.(timeQuery(scope)))?.rows ?? [];
  return stillFailing(rows, row => ({ list: 'ai/models', area: 'AI models', key: aiTotalsKey(row), name: aiTotalsName(row) }));
}

async function jobs({ data, scope }: Context): Promise<FailingNow[]> {
  const { limit: _, ...query } = timeQuery(scope);
  const rows = (await data.readJobTotals?.(query))?.failures ?? [];
  return stillFailing(rows, row => ({ list: 'jobs/counts', area: 'Background jobs', key: jobFailureKey(row), name: row.name }));
}

/** The newest failure first. An area that cannot be read is left out. */
async function failingNow(context: Context): Promise<readonly FailingNow[]> {
  const answers = await Promise.allSettled([...timed(context), models(context), jobs(context)]);
  return answers.flatMap(answer => (answer.status === 'fulfilled' ? answer.value : []))
    .sort((one, other) => other.lastFailedAt - one.lastFailedAt);
}

export function FailingNowList({ useReadHook = useRead, ...context }: Context & ReadHooked) {
  const { value } = useReadHook(() => failingNow(context), context.scope);
  const { want } = useContext(RowRequestContext);
  const { translate } = context.slots;
  if (value === undefined || value.length === 0) return null;
  const open = ({ list, key }: FailingNow) => {
    want({ list, key });
    context.openTab(list);
  };
  return (
    <section className="jini-obs-failing">
      <h3 className="jini-obs-heading">{translate('Failing now')}</h3>
      <ul>
        {value.slice(0, LISTED).map(entry => (
          <li key={`${entry.list}/${entry.key}`}>
            <Flag value={1} tone="problem" translate={translate} />
            <button type="button" className="jini-obs-button" onClick={() => open(entry)}>{entry.name}</button>
            <span className="jini-obs-note">
              {`${translate(entry.area)}, ${translate('Last failed')} ${formatTime({ at: entry.lastFailedAt, locale: context.locale })}`}
            </span>
          </li>
        ))}
      </ul>
      {value.length > LISTED ? <p className="jini-obs-note">{`${translate('More are failing')}: ${value.length - LISTED}`}</p> : null}
    </section>
  );
}
