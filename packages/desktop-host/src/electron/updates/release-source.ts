import { gt, parse } from 'semver';

/** Structural subset of a repository release, compatible with GitHub's list releases response. */
interface RepositoryRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

export interface DesktopReleaseSource {
  /** Configure the native feed for this check. False means there is no matching release. */
  selectFeed(): Promise<boolean>;
}

interface RepositoryFeed {
  tagPrefix: string;
  listReleases(): Promise<readonly RepositoryRelease[]>;
  useRelease(args: { tag: string; version: string }): void | Promise<void>;
}

interface Selection {
  includeDrafts?: boolean;
  includePrereleases?: boolean;
}

function candidate(release: RepositoryRelease, prefix: string, options: Selection) {
  const tag = release.tag_name;
  if (!tag.startsWith(prefix) || (release.draft && !options.includeDrafts)) return null;
  const parsed = parse(tag.slice(prefix.length));
  if (!parsed) return null;
  if (!options.includePrereleases && (release.prerelease || parsed.prerelease.length > 0)) return null;
  return { tag, version: parsed.version };
}

/** Select the highest semantic version across all pages, independent of publication order.
 * @complexity O(releases) time and O(1) auxiliary space.
 */
export function createRepositoryReleaseSource(
  { tagPrefix, listReleases, useRelease }: RepositoryFeed, options: Selection = {},
): DesktopReleaseSource {
  if (!tagPrefix.trim()) throw new Error('Provide the application release tag prefix.');
  return {
    async selectFeed() {
      let latest: ReturnType<typeof candidate> = null;
      for (const release of await listReleases()) {
        const match = candidate(release, tagPrefix, options);
        if (match && (!latest || gt(match.version, latest.version))) latest = match;
      }
      if (!latest) return false;
      await useRelease(latest);
      return true;
    },
  };
}
