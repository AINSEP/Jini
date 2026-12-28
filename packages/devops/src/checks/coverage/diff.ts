import { loadRouteCoverage, pct } from './lcov.js';
import type { FileCoverage, SourceClassifier } from './lcov.js';
import type { SourceReaderPort } from '../ports.js';

export interface TierResult { ok: boolean; pctValue: number; detail: string }
export interface FileTierEvaluation { file: string; unit: TierResult; integration: TierResult; ok: boolean }
export interface TierThresholds { unit: number; integration: number }
interface DiffPort { changedFiles(args: { baseRef: string; repoRoot: string; sourceRoots: readonly string[] }): Promise<readonly string[]> }

/** Resolve event inputs without global environment access or a repository-specific fallback. */
export function resolveBaseRef({ fallbackRef, remote }: { fallbackRef: string; remote: string }, {
  override, positional, pullRequestBase, eventBefore,
}: { override?: string; positional?: string; pullRequestBase?: string; eventBefore?: string } = {}): string {
  if (override) return override;
  if (positional) return positional;
  if (pullRequestBase) return pullRequestBase.includes('/') ? pullRequestBase : `${remote}/${pullRequestBase}`;
  if (eventBefore && !/^0+$/.test(eventBefore)) return eventBefore;
  return fallbackRef;
}

function tier(record: FileCoverage | undefined, threshold: number, label: string): TierResult {
  if (!record) return { ok: false, pctValue: 0, detail: `no ${label} coverage record` };
  const pctValue = pct({ hit: record.brh, found: record.brf });
  return { ok: pctValue >= threshold, pctValue, detail: `${pctValue.toFixed(2)}% branch` };
}

function assertThresholds(thresholds: TierThresholds): void {
  for (const value of Object.values(thresholds)) if (!Number.isFinite(value) || value < 0 || value > 100) throw new RangeError('tier thresholds must be percentages from 0 to 100');
}

/** V8 may only measure branches reached by a particular tier. A counter alone cannot show
 * whether a different total describes a real measurement or an inconsistent artifact. */
function hasBranchEvidence(record: FileCoverage): boolean {
  const branches = record.entries?.branch;
  return branches?.size === record.brf
    && [...branches.values()].filter(hits => hits > 0).length === record.brh;
}

function bothTiers(file: string, result: TierResult): FileTierEvaluation {
  return { file, unit: { ...result }, integration: { ...result }, ok: result.ok };
}

/** A single tier can establish branchlessness if the detailed report measured the whole file.
 * A zero branch summary alone can also describe code that the reporter never executed. */
function measuredBranchless(record: FileCoverage | undefined): boolean {
  if (!record || record.brf !== 0 || !hasBranchEvidence(record)) return false;
  const { lf, lh, fnf, fnh, entries } = record;
  return lf > 0 && lf === lh && fnf === fnh && entries?.line.size === lf && entries.funcs?.size === fnf;
}

function inconsistentBranchTotals(unit: FileCoverage, integration: FileCoverage): boolean {
  return unit.brf !== integration.brf && (!hasBranchEvidence(unit) || !hasBranchEvidence(integration));
}

const branchlessResult: TierResult = { ok: true, pctValue: 100, detail: '0 branches in this file (vacuously passes both tiers)' };

/** The one result both tiers share, or undefined when each tier must be judged on its own.
 * With summary-only evidence, both artifacts must establish that the source has no branches before both tiers can pass. */
function fileWideResult(unitRec: FileCoverage | undefined, integrationRec: FileCoverage | undefined): TierResult | undefined {
  if (!unitRec && !integrationRec) return { ok: false, pctValue: 0, detail: 'no coverage record on either tier' };
  // A file qualifies for the shared branchless result only if no available record reports branches.
  if (!unitRec || !integrationRec) return measuredBranchless(unitRec ?? integrationRec) ? branchlessResult : undefined;
  if (inconsistentBranchTotals(unitRec, integrationRec)) {
    return { ok: false, pctValue: 0, detail: 'inconsistent branch totals between tiers' };
  }
  if (unitRec.brf === 0 && integrationRec.brf === 0) return branchlessResult;
  return undefined;
}

/** Evaluate two independent tiers; missing records differ from a known branchless source file. */
export function evaluateFileTiers({ file, unitRec, integrationRec, thresholds }: {
  file: string; unitRec: FileCoverage | undefined; integrationRec: FileCoverage | undefined; thresholds: TierThresholds;
}, _optional: Record<string, never> = {}): FileTierEvaluation {
  assertThresholds(thresholds);
  const shared = fileWideResult(unitRec, integrationRec);
  if (shared) return bothTiers(file, shared);
  // V8 can report different branch totals depending on which code each tier executes.
  const unit = tier(unitRec, thresholds.unit, 'unit');
  const integration = tier(integrationRec, thresholds.integration, 'integration');
  return { file, unit, integration, ok: unit.ok && integration.ok };
}

/** Query a diff port, then parse supplied coverage artifacts only when measurable files changed. */
export async function checkCoverageDiff({ baseRef, repoRoot, sourceRoots, diff, reader, isMeasurable, unitCoveragePath, integrationCoveragePath, thresholds }: {
  baseRef: string; repoRoot: string; sourceRoots: readonly string[]; diff: DiffPort; reader: SourceReaderPort; isMeasurable: SourceClassifier;
  unitCoveragePath: string; integrationCoveragePath: string; thresholds: TierThresholds;
}, _optional: Record<string, never> = {}): Promise<{ ok: boolean; files: readonly FileTierEvaluation[] }> {
  const changed = [...new Set(await diff.changedFiles({ baseRef, repoRoot, sourceRoots }))].filter((file) => isMeasurable({ file }));
  if (changed.length === 0) return { ok: true, files: [] };
  const unit = new Map(loadRouteCoverage({ lcovPath: unitCoveragePath, repoRoot, reader, isMeasurable }).map((record) => [record.file, record]));
  const integration = new Map(loadRouteCoverage({ lcovPath: integrationCoveragePath, repoRoot, reader, isMeasurable }).map((record) => [record.file, record]));
  const files = changed.map((file) => evaluateFileTiers({ file, unitRec: unit.get(file), integrationRec: integration.get(file), thresholds }));
  return { ok: files.every((file) => file.ok), files };
}
