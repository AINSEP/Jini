import { changedPaths, git, resolveCommit } from '../host-checks/git.js';
import { join } from 'node:path';
import { applyAllowlist } from './allowlist.js';
import { manifestFindings, sourceFinding, type Finding } from './findings.js';
import type { CapabilityMatcher } from './index.js';

function blob(root: string, revision: string, path: string): string {
  return git(root, ['show', `${revision}:${path}`]);
}

function changedFindings(root: string, base: string, matcher: CapabilityMatcher): Finding[] {
  // Disabling rename inference keeps results independent of Git configuration and
  // treats the newly introduced path as new source.
  const changes = changedPaths(root, base, { target: 'HEAD', filter: 'AM' });
  const findings = [];
  for (const { status, path } of changes) {
    if (/(?:^|\/)package\.json$/.test(path)) {
      findings.push(...manifestFindings(path, status === 'A' ? '{}' : blob(root, base, path), blob(root, 'HEAD', path), matcher));
      continue;
    }
    if (status === 'A' && /\.[cm]?[jt]sx?$/.test(path)) {
      findings.push(...sourceFinding(path, blob(root, 'HEAD', path), matcher));
    }
  }
  return findings;
}

export function check(cwd: string, baseRef: string, matcher: CapabilityMatcher): Finding[] {
  const root = git(cwd, ['rev-parse', '--show-toplevel']).trimEnd();
  // Resolve and verify the user-provided ref before handing it to any other Git command.
  const baseCommit = resolveCommit(root, baseRef);
  const base = git(root, ['merge-base', baseCommit, 'HEAD']).trim();
  return applyAllowlist(join(root, 'jini-first.allow.json'), changedFindings(root, base, matcher));
}
