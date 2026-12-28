import { activityMessages as copy } from '../i18n/dictionaries/shared-ui.js';
import { useI18n } from '../i18n/context.js';
import { useFetchQuery, useFetchQueryScope } from '../panel-kit/fetch-query/index.js';
import type { ActivityEvent, ActivityReader } from './read.js';

export type ActivityNameResolver = (value: { kind: 'person' | 'tool'; id: string }) => string | undefined;

export interface ActivityTableProps {
  /** Stable reader bound to the current authenticated scope. Change its identity when switching scopes. */
  read: ActivityReader;
  resolveName: ActivityNameResolver;
  useI18nHook?: typeof useI18n;
  useFetchQueryHook?: typeof useFetchQuery;
  useFetchQueryScopeHook?: typeof useFetchQueryScope;
}

type Translate = ReturnType<typeof useI18n>['t'];

function ActivityRows({ events, resolveName, t, locale }: {
  events: readonly ActivityEvent[];
  resolveName: ActivityNameResolver;
  t: Translate;
  locale: string;
}) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return events.map(({ attemptId, at, principalId, toolId, phase }) => {
    const timestamp = Date.parse(at);
    const person = resolveName({ kind: 'person', id: principalId })?.trim();
    const tool = resolveName({ kind: 'tool', id: toolId })?.trim();
    return <tr key={JSON.stringify([attemptId, at, phase])}>
      <td>{Number.isFinite(timestamp) ? <time dateTime={at}>{format.format(timestamp)}</time> : t(copy.unknownTime)}</td>
      <td>{person || t(copy.unknownPerson)}</td>
      <td>{tool || t(copy.unknownTool)}</td>
      <td>{t(copy.phases[phase])}</td>
    </tr>;
  });
}

/** Read-only audit screen. Mount under FetchQueryProvider and import styles/activity-table.css. */
export function ActivityTable({ read, resolveName, useI18nHook = useI18n, useFetchQueryHook = useFetchQuery,
  useFetchQueryScopeHook = useFetchQueryScope }: ActivityTableProps) {
  const { t, locale } = useI18nHook();
  const scope = useFetchQueryScopeHook({ owner: read });
  const query = useFetchQueryHook({ key: ['activity-table', scope], fetch: read }, { staleTime: 0 });
  const events = query.data;
  return <section className="jini-activity" aria-label={t(copy.title)}>
    <div className="jini-activity__header">
      <h2>{t(copy.title)}</h2>
      <button type="button" disabled={query.isFetching} onClick={query.refetch}>{t(copy.refresh)}</button>
    </div>
    {query.status === 'loading' && <p role="status">{t(copy.loading)}</p>}
    {query.error && <p role="alert">{t(copy.failure)}</p>}
    {events?.length === 0 && <p>{t(copy.empty)}</p>}
    {events?.length ? <div className="jini-activity__table">
      <table aria-label={t(copy.title)}>
        <thead><tr>
          <th scope="col">{t(copy.time)}</th>
          <th scope="col">{t(copy.person)}</th>
          <th scope="col">{t(copy.tool)}</th>
          <th scope="col">{t(copy.outcome)}</th>
        </tr></thead>
        <tbody><ActivityRows events={events} resolveName={resolveName} t={t} locale={locale} /></tbody>
      </table>
    </div> : null}
  </section>;
}
