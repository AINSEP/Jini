import { realpath } from 'node:fs/promises';
import { posix } from 'node:path';
import { SandboxUnavailable, type SandboxScope } from './contracts.js';

type StagingScope = SandboxScope & { work?: string | undefined };
type PathKey = (path: string) => string;

const outsideWork = 'The sandbox staging folder is outside the configured work directory.';
const outsideStaging = 'The sandbox scope includes a path outside the job’s staging folder.';
const { isAbsolute, relative, sep } = posix;
const caseSensitive: PathKey = path => path;

function inside(root: string, path: string, key: PathKey): boolean {
  if (!isAbsolute(root) || !isAbsolute(path)) return false;
  const offset = relative(key(root), key(path));
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
}

export function checkStagingScope({ staging, work, readable, writable }: StagingScope, key = caseSensitive): void {
  // The work root itself is shared across jobs and must never be mounted as staging.
  if (staging && (!work || !inside(work, staging, key) || relative(key(work), key(staging)) === '')) {
    throw new SandboxUnavailable(outsideWork);
  }
  if ([...readable, ...writable].some(path => !staging || !inside(staging, path, key))) {
    throw new SandboxUnavailable(outsideStaging);
  }
}

async function canonical(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new SandboxUnavailable('The sandbox scope requires absolute paths.');
  try { return await realpath(path); }
  catch { throw new SandboxUnavailable('The sandbox could not resolve a staging scope path.'); }
}

/** Check the actual mount targets so a symlink cannot grant access outside the job. */
export async function resolveStagingScope(scope: StagingScope, key = caseSensitive): Promise<StagingScope> {
  if (!scope.staging) {
    checkStagingScope(scope, key);
    return scope;
  }
  if (!scope.work) throw new SandboxUnavailable(outsideWork);
  const [work, staging, readable, writable] = await Promise.all([
    canonical(scope.work), canonical(scope.staging),
    Promise.all(scope.readable.map(canonical)), Promise.all(scope.writable.map(canonical)),
  ]);
  const resolved = { work, staging, readable, writable };
  checkStagingScope(resolved, key);
  return resolved;
}
