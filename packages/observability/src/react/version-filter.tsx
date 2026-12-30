/** @file Picking one version of the app. The versions are the ones that ran in the time asked about,
 * so a reader that keeps no launch records offers no filter. */
import { createContext, useState } from 'react';
import type { ObservabilityPageData, ObservabilityScope } from '@jini-ai/core/contracts/observability-module';
import { ObservabilityRequestError } from '../client/index.js';
import { Failure } from './row-list.js';
import { useRead } from './use-read.js';

/** `asked` changes with the time range and Refresh, not with the version picked here. */
export function useVersions({ data, since, asked }: { data: ObservabilityPageData; since: ObservabilityScope['since']; asked: string }) {
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const read = useRead(async () => {
    try {
      if (data.readVersions !== undefined) return (await data.readVersions({ since, limit: 500 })).rows;
    } catch (error) {
      // Older servers may have the launches route without the distinct-versions route.
      if (!(error instanceof ObservabilityRequestError) || error.status !== 404 || data.readLaunches === undefined) throw error;
    }
    return data.readLaunches ? (await data.readLaunches({ since, limit: 500 })).launches : [];
  }, asked);
  const found = [...new Set((read.value ?? []).flatMap(launch => (launch.appVersion === null ? [] : [launch.appVersion])))];
  // The picked one stays listed after the time range moves past it, so it can still be unpicked.
  const versions = picked === undefined || found.includes(picked) ? found : [picked, ...found];
  return { picked, pick: setPicked, versions, error: read.error, retry: read.retry };
}

type Versions = ReturnType<typeof useVersions>;

/** The recorded versions the page already read, for panels that name a version. */
export const VersionsContext = createContext<readonly string[]>([]);

/** Offered only when there is something to choose between. */
export function VersionSelect({ versions, translate }: { versions: Versions; translate: (key: string) => string }) {
  if (versions.versions.length < 2 && versions.picked === undefined) return null;
  return (
    <select aria-label={translate('Version')} value={versions.picked ?? ''} onChange={event => versions.pick(event.target.value || undefined)}>
      <option value="">{translate('All versions')}</option>
      {versions.versions.map(version => <option key={version} value={version}>{version}</option>)}
    </select>
  );
}

export function VersionFailure({ versions, translate }: { versions: Versions; translate: (key: string) => string }) {
  return versions.error === undefined ? null : <Failure failure={versions.error} retry={versions.retry} translate={translate} />;
}
