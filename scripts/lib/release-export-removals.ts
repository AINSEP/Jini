import { parseChangesetBumps } from './api-surface.js';

function publicSubpaths(exports: unknown): string[] {
  if (exports === null || exports === undefined) return [];
  if (typeof exports !== 'object' || Array.isArray(exports)) return ['.'];
  const entries = Object.entries(exports);
  const subpaths = entries.filter(([key]) => key.startsWith('.'));
  // Conditional root sugar and the explicit "." key represent the same public import.
  if (subpaths.length === 0 && entries.length > 0) return ['.'];
  return subpaths.filter(([, target]) => target !== null).map(([key]) => key);
}

/** The body under `## <version>`, up to the next version heading. */
function changelogSection({ changelog, version }: { changelog: string; version: string }): string {
  const rows = changelog.split(/\r?\n/);
  const start = rows.indexOf(`## ${version}`);
  if (start === -1) return '';
  const end = rows.findIndex((row, index) => index > start && row.startsWith('## '));
  return rows.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function documentedPaths({ name, changesets, releaseNotes }: {
  name: string; changesets: readonly string[]; releaseNotes: string;
}): Set<string> {
  const paths = new Set<string>();
  for (const reference of releaseNotes.matchAll(/`([^`\r\n]+)`/g)) paths.add(reference[1]!);
  for (const md of changesets) {
    if (!Object.hasOwn(parseChangesetBumps({ md }), name)) continue;
    const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
    for (const reference of body.matchAll(/`([^`\r\n]+)`/g)) paths.add(reference[1]!);
  }
  return paths;
}

export class ReleaseExportRemovalError extends Error {
  readonly report: string;

  constructor({ specifiers }: { specifiers: readonly string[] }) {
    const report = `Document these removed npm exports in a changeset before release:\n${specifiers.join('\n')}`;
    super(report);
    this.report = report;
  }
}

/** Compare npm's public entry names, not implementation paths or export conditions. */
export function assertDocumentedExportRemovals({ name, published, candidate, expanded, changesets, release }: {
  name: string; published: unknown; candidate: unknown; changesets: readonly string[];
  /** The candidate with its patterns written out, when `candidate` is a compact map. */
  expanded?: unknown;
  /** Release prep folds changesets into the package changelog and deletes them, so its section for the version counts too. */
  release?: { readonly changelog: string; readonly version: string } | undefined;
}): void {
  // A published compact map names patterns; a published explicit map names subpaths. Keep both.
  const retained = new Set([...publicSubpaths(candidate), ...publicSubpaths(expanded)]);
  const removed = publicSubpaths(published).filter(path => !retained.has(path));
  if (removed.length === 0) return;
  const documented = documentedPaths({ name, changesets, releaseNotes: release ? changelogSection(release) : '' });
  const undocumented = removed.flatMap(path => {
    const specifier = path === '.' ? name : name + path.slice(1);
    return documented.has(path) || documented.has(specifier) ? [] : [specifier];
  });
  if (undocumented.length > 0) throw new ReleaseExportRemovalError({ specifiers: undocumented.sort() });
}
