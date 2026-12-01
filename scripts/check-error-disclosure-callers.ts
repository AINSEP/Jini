/**
 * R14 — tracker-skip callers. Skipping is for a failure the caller caused and was told about;
 * elsewhere it hides incidents. Production callers need a reviewed reason, and stale entries
 * are reported too. Hosts keep their own lists.
 * The text check strips comments but does not follow aliases or computed tracker options.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Violation } from './check-engine-boundaries.js';
import { listSourceFiles, REPO_ROOT, stripComments } from './lib/walk-imports.js';

export interface DisclosureCaller { readonly file: string; readonly reason: string }
export interface DisclosureCallerOptions {
  readonly trackerSkipCallers?: readonly DisclosureCaller[];
}

/** Files that may pass `tracker: 'skip'`, each with the reason the failure is the caller's own. */
export const TRACKER_SKIP_CALLERS: readonly DisclosureCaller[] = [];

const RULE = 'R14-error-disclosure-callers';
/** Naming the tracker policy in its defining module is not a call. */
const DEFINING_FILES = new Set(['packages/core/src/errors/reporter.ts']);
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|test|tests|fixtures)\/|\.(?:test|spec|typecheck)\.[cm]?[jt]sx?$|(?:^|\/)testing\.tsx?$/;
const CALLS = [
  { name: "tracker: 'skip'", pattern: /\btracker\s*:\s*['"`]skip['"`]/, option: 'trackerSkipCallers', why: 'skipping the tracker is only for a failure the caller caused and was told about' },
] as const;

/** The R14 findings for a set of files given as repo-relative path + text. Pure, so a test passes its own files. */
export function findDisclosureCallerViolations(required: { files: ReadonlyArray<{ file: string; text: string }> }, optional: DisclosureCallerOptions = {}): Violation[] {
  const allowed = { trackerSkipCallers: optional.trackerSkipCallers ?? TRACKER_SKIP_CALLERS };
  const production = required.files.filter(({ file }) => !TEST_FILE.test(file) && !DEFINING_FILES.has(file)).map(({ file, text }) => ({ file, text: stripComments({ source: text }) }));
  const violations: Violation[] = [];
  for (const call of CALLS) {
    const callers = new Set(production.filter(({ text }) => call.pattern.test(text)).map(({ file }) => file));
    const listed = new Set(allowed[call.option].map(entry => entry.file));
    for (const file of callers) {
      if (!listed.has(file)) violations.push({ rule: RULE, file, reason: `uses ${call.name} and is not on the reviewed caller list (${call.why}). Add it to scripts/check-error-disclosure-callers.ts with the owner's reason, or remove the call.` });
    }
    for (const file of listed) {
      if (!callers.has(file)) violations.push({ rule: RULE, file, reason: `is on the reviewed caller list for ${call.name} and no longer uses it. Remove the entry from scripts/check-error-disclosure-callers.ts.` });
    }
  }
  return violations;
}

/** Runs R14 over every package's `src` tree. */
export function checkErrorDisclosureCallers(_required: Record<never, never> = {}, optional: DisclosureCallerOptions & { packagesDir?: string } = {}): Violation[] {
  const packagesDir = optional.packagesDir ?? join(REPO_ROOT, 'packages');
  const files = listSourceFiles({ dir: packagesDir }, { includeJavaScript: true })
    .map(path => ({ file: relative(REPO_ROOT, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }));
  return findDisclosureCallerViolations({ files }, optional);
}
