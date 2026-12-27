import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOW_FILE, applyAllowlist } from './allowlist.js';
import { allSourceFindings, manifestFindings, type Finding } from './findings.js';
import type { CapabilityMatcher } from './index.js';

const MANIFEST = /(?:^|\/)package\.json$/;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function manifest(path: string, content: string, matcher: CapabilityMatcher): Finding[] {
  try {
    return manifestFindings(path, '{}', content, matcher);
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return [{ path, rule: 'dependency', message: `${path}: could not be read as a package manifest. Fix its JSON so its dependencies can be checked.` }];
  }
}

function fileFindings(root: string, path: string, matcher: CapabilityMatcher): Finding[] {
  const file = join(root, path);
  // A deleted tracked file has nothing to scan, and a symlink can point outside the app.
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  if (MANIFEST.test(path)) return manifest(path, readFileSync(file, 'utf8'), matcher);
  return allSourceFindings(path, readFileSync(file, 'utf8'), matcher);
}

/** Scan every tracked file in the app, so copies that predate the pull request check are reported too. */
export function checkAll(cwd: string, matcher: CapabilityMatcher): Finding[] {
  const root = git(cwd, 'rev-parse', '--show-toplevel').trimEnd();
  const paths = git(root, 'ls-files', '-z').split('\0').filter(Boolean);
  const findings = paths.flatMap(path => fileFindings(root, path, matcher));
  return applyAllowlist(join(root, ALLOW_FILE), findings);
}
