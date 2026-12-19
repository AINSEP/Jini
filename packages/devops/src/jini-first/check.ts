import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { applyAllowlist } from './allowlist.js';
import { manifestFindings, signalFindings, sourceFinding, type Finding } from './findings.js';
import type { CapabilityMatcher } from './index.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function blob(root: string, revision: string, path: string): string {
  return git(root, 'show', `${revision}:${path}`);
}

function changedFindings(root: string, base: string, matcher: CapabilityMatcher): Finding[] {
  // Disabling rename inference keeps results independent of Git configuration and
  // treats the newly introduced path as new source.
  const changes = git(root, 'diff', '--name-status', '-z', '--no-renames', '--diff-filter=AM', base, 'HEAD', '--')
    .split('\0').slice(0, -1);
  const findings = [];
  for (let index = 0; index < changes.length; index += 2) {
    const [status, path] = [changes[index], changes[index + 1]!];
    if (/(?:^|\/)package\.json$/.test(path)) {
      findings.push(...manifestFindings(path, status === 'A' ? '{}' : blob(root, base, path), blob(root, 'HEAD', path), matcher));
    } else if (status === 'A' && /\.[cm]?[jt]sx?$/.test(path)) {
      findings.push(...sourceFinding(path, blob(root, 'HEAD', path), matcher));
    } else if (/\.[cm]?[jt]sx?$/.test(path)) {
      // Existing raw operations are grandfathered; new calls and URLs are checked.
      findings.push(...signalFindings(path, blob(root, 'HEAD', path), matcher, blob(root, base, path)));
    }
  }
  return findings;
}

export function check(cwd: string, baseRef: string, matcher: CapabilityMatcher): Finding[] {
  const root = git(cwd, 'rev-parse', '--show-toplevel').trimEnd();
  // Resolve and verify the user-provided ref before handing it to any other Git command.
  const baseCommit = git(root, 'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`).trim();
  const base = git(root, 'merge-base', baseCommit, 'HEAD').trim();
  return applyAllowlist(join(root, 'jini-first.allow.json'), changedFindings(root, base, matcher));
}
