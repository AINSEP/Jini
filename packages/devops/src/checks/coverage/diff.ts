import { pct } from './lcov.js';
import type { FileCoverage } from './lcov.js';

export interface TierResult { ok: boolean; pctValue: number; detail: string }
export interface FileTierEvaluation { file: string; unit: TierResult; integration: TierResult; ok: boolean }
export interface TierThresholds { unit: number; integration: number }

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

/** The branch total both tiers agree on, or why no trustworthy total exists.
 *  brf is a static property of the source file (branch count from its AST), not of which tier's
 *  test run happened to load it — so it should agree between both records whenever both exist.
 *  Prefer the unit record (the primary/required tier) when both are present.
 *  A disagreement between tiers means one artifact is stale. */
function sharedBranchTotal(unitRec: FileCoverage | undefined, integrationRec: FileCoverage | undefined): number | { failure: string } {
  const brf = unitRec?.brf ?? integrationRec?.brf;
  if (brf === undefined) return { failure: 'no coverage record on either tier' };
  if (unitRec && integrationRec && unitRec.brf !== integrationRec.brf) return { failure: 'inconsistent branch totals between tiers' };
  return brf;
}

function bothTiers(file: string, result: TierResult): FileTierEvaluation {
  return { file, unit: { ...result }, integration: { ...result }, ok: result.ok };
}

/** Evaluate two independent tiers; missing records differ from a known branchless source file. */
export function evaluateFileTiers({ file, unitRec, integrationRec, thresholds }: {
  file: string; unitRec: FileCoverage | undefined; integrationRec: FileCoverage | undefined; thresholds: TierThresholds;
}, _optional: Record<string, never> = {}): FileTierEvaluation {
  assertThresholds(thresholds);
  const brf = sharedBranchTotal(unitRec, integrationRec);
  if (typeof brf !== 'number') return bothTiers(file, { ok: false, pctValue: 0, detail: brf.failure });
  if (brf === 0) return bothTiers(file, { ok: true, pctValue: 100, detail: '0 branches in this file (vacuously passes both tiers)' });
  const unit = tier(unitRec, thresholds.unit, 'unit');
  const integration = tier(integrationRec, thresholds.integration, 'integration');
  return { file, unit, integration, ok: unit.ok && integration.ok };
}
