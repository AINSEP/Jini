import { execFileSync } from 'node:child_process';
import { ALLOW_FILE } from './allowlist.js';
import { baselineFindings, isTestFile, manifestFindings, reviewedSourceFindings, signalFindings, sourceFinding, type Finding } from './findings.js';
import { GUARD_FILE, ownerIdsChanged, parseGuardPolicy, type GuardPolicy } from './guard-policy.js';
import { actualImports } from './imports.js';
import type { CapabilityMatcher } from './index.js';
import { GAP_FILE, isGapTrailer, newAllowEntries, newGapEntries, ownerApproved, requiresOwner, reviewFindings, type LabelEvent } from './review-policy.js';

const SOURCE = /\.[cm]?[jt]sx?$/;
type Change = { path: string; before: string; after: string; added: boolean };

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function blob(root: string, revision: string, path: string): string {
  return git(root, 'show', `${revision}:${path}`);
}

function optionalBlob(root: string, revision: string, path: string): string | undefined {
  const tracked = git(root, 'ls-tree', '--name-only', revision, '--', path).trim();
  return tracked === path ? blob(root, revision, path) : undefined;
}

function relevant(path: string): boolean {
  return SOURCE.test(path) || /(?:^|\/)package\.json$/.test(path);
}

function changesSince(root: string, base: string): Change[] {
  // Treat rename destinations as new source, independently of Git configuration.
  const fields = git(root, 'diff', '--name-status', '-z', '--no-renames', '--diff-filter=AM', base, 'HEAD', '--')
    .split('\0').slice(0, -1);
  const changes: Change[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1]!;
    if (!relevant(path)) continue;
    const added = fields[i] === 'A';
    changes.push({ path, added, before: added ? '' : blob(root, base, path), after: blob(root, 'HEAD', path) });
  }
  return changes;
}

function changedFindings({ path, before, after, added }: Change, matcher: CapabilityMatcher, baseline: Set<string>): Finding[] {
  if (!SOURCE.test(path)) return manifestFindings(path, added ? '{}' : before, after, matcher);
  if (added) return sourceFinding(path, after, matcher);
  // Existing operations and exports remain grandfathered. Check their additions.
  return [
    ...signalFindings(path, after, matcher, before),
    ...reviewedSourceFindings(path, after, matcher, before),
    ...(baseline.has(path) ? baselineFindings(path, before, after, matcher) : []),
  ];
}

function sourceLines(text: string): number {
  return text.split(/\r?\n/).filter(line => line.trim() !== '').length;
}

function copyGrowth({ path, before, after }: Change, policy: GuardPolicy): Finding[] {
  // Tests can still grow to cover behavior while the implementation is being replaced.
  if (!policy.freezeCopies || !SOURCE.test(path) || isTestFile(path)) return [];
  const copied = policy.copies.some(entry => {
    const scope = entry.replace(/\/$/, '');
    return path === scope || path.startsWith(`${scope}/`);
  });
  // A separate check for each file keeps shrinkage in one copy from funding growth in another.
  if (!copied || sourceLines(after) <= sourceLines(before)) return [];
  return [{ path, rule: 'baseline', message: `${path}: copied source grew. Use the shared implementation before adding more source here.` }];
}

function newImports({ path, before, after }: Change): string[] {
  if (!SOURCE.test(path) || isTestFile(path)) return [];
  const prior = actualImports(path, before);
  return [...actualImports(path, after)].filter(name => !prior.has(name));
}

function matchesImport(name: string, specifier: string): boolean {
  const packageRoot = /^@jini-ai\/[^/\s]+$/.test(name);
  return name.startsWith('@jini-ai/') && (specifier === name || (packageRoot && specifier.startsWith(`${name}/`)));
}

function trailerFindings(root: string, base: string, changes: Change[], hasWaivedGap: boolean): Finding[] {
  const trailers = git(root, 'log', '--format=%(trailers:key=Jini-Check,valueonly,unfold)', `${base}..HEAD`).trim().split('\n').map(line => line.trim()).filter(Boolean);
  if (!trailers.length) return [];
  const imports = changes.flatMap(newImports);
  return [...new Set(trailers)].flatMap(name => {
    // The gap trailer describes a waived finding, so the base gap review supplies its evidence.
    if (isGapTrailer({ value: name })) {
      return hasWaivedGap ? [] : [{ path: 'HEAD', rule: 'trailer', message: 'Jini-Check: JINI GAP needs an approved, base-registered gap covering a PR finding' }];
    }
    if (imports.some(specifier => matchesImport(name, specifier))) return [];
    return [{ path: 'HEAD', rule: 'trailer', message: `Jini-Check: ${name} needs an added import in the PR diff` }];
  });
}

function changesFrozenScope(base: GuardPolicy, head: GuardPolicy): boolean {
  return base.freezeCopies && (!head.freezeCopies || base.copies.some(path => !head.copies.includes(path)));
}

function guardNeedsApproval(
  before: string | undefined, proposed: string | undefined, trusted: string | undefined,
  approved: boolean, bootstrapApproved: boolean,
): boolean {
  const basePolicy = parseGuardPolicy(before);
  const headPolicy = parseGuardPolicy(proposed);
  // On first adoption the workflow supplies the approver because no base file can name one.
  if (trusted === undefined && proposed !== undefined) return !bootstrapApproved;
  if (approved) return false;
  const addedBaseline = headPolicy.baseline.some(path => !basePolicy.baseline.includes(path));
  const addedCopies = headPolicy.copies.some(path => !basePolicy.copies.includes(path));
  // An owner list change needs approval even when it grants no source exception.
  const changedOwners = ownerIdsChanged(basePolicy.ownerIds, headPolicy.ownerIds);
  return addedBaseline || addedCopies || changesFrozenScope(basePolicy, headPolicy) || changedOwners;
}

function exceptionFindings(
  root: string, base: string, mergeBase: string, trustedGuard: string | undefined,
  approved: boolean, bootstrapApproved: boolean,
): Finding[] {
  const before = (path: string) => optionalBlob(root, mergeBase, path);
  const after = (path: string) => optionalBlob(root, 'HEAD', path);
  // Validate proposed allowlist entries even when the PR cannot use them yet.
  const addsAllow = newAllowEntries(before(ALLOW_FILE), after(ALLOW_FILE));
  const addsGap = newGapEntries(before(GAP_FILE), optionalBlob(root, base, GAP_FILE), after(GAP_FILE));
  const guardNeedsOwner = guardNeedsApproval(before(GUARD_FILE), after(GUARD_FILE), trustedGuard, approved, bootstrapApproved);
  return [
    ...(!approved && addsAllow ? [requiresOwner(ALLOW_FILE)] : []),
    ...(!approved && addsGap ? [requiresOwner(GAP_FILE)] : []),
    ...(guardNeedsOwner ? [requiresOwner(GUARD_FILE)] : []),
  ];
}

export function check(
  cwd: string, baseRef: string, matcher: CapabilityMatcher, events: LabelEvent[] = [], bootstrapOwnerId = 0,
): Finding[] {
  const root = git(cwd, 'rev-parse', '--show-toplevel').trimEnd();
  // Verify the ref before using it to read any policy or compute the merge base.
  const base = git(root, 'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`).trim();
  const mergeBase = git(root, 'merge-base', base, 'HEAD').trim();
  const trustedGuard = optionalBlob(root, base, GUARD_FILE);
  const policy = parseGuardPolicy(trustedGuard);
  const approved = ownerApproved(events, policy.ownerIds);
  const bootstrapApproved = bootstrapOwnerId > 0 && ownerApproved(events, [bootstrapOwnerId]);
  const changes = changesSince(root, mergeBase);
  const baseline = new Set([...policy.baseline, ...policy.copies]);
  const findings = changes.flatMap(change => [
    ...changedFindings(change, matcher, baseline),
    ...copyGrowth(change, policy),
  ]);
  const review = reviewFindings(optionalBlob(root, base, ALLOW_FILE), optionalBlob(root, base, GAP_FILE), approved, findings);
  return [
    ...exceptionFindings(root, base, mergeBase, trustedGuard, approved, bootstrapApproved),
    ...trailerFindings(root, mergeBase, changes, review.hasWaivedGap),
    ...review.outstanding,
  ];
}
