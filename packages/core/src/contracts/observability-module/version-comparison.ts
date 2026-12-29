/** A comparison selects the same kind of release identifier on both sides. */
export type ReleaseKind = 'version' | 'commit';

export interface RecordedVersion {
  readonly appVersion: string;
}

export interface VersionBaselineRequest {
  readonly releaseKind: ReleaseKind;
  readonly baseline: string;
  readonly since?: number;
  readonly until?: number;
}

export interface VersionComparisonQuery extends VersionBaselineRequest {
  readonly candidate: string;
  /** The minimum number of timing observations on each side. Defaults to 20. */
  readonly minCount?: number;
}

export interface VersionTiming {
  readonly kind: string;
  readonly name: string;
  readonly count: number;
  readonly failed: number;
  readonly p95Ms: number;
}

export interface VersionError {
  readonly groupId: string;
  readonly type: string;
  readonly code: string | null;
  readonly count: number;
}

/** Aggregate only. Saved baselines never carry incident text, attributes, or trace ids. */
export interface VersionSnapshot {
  readonly since: number;
  readonly until: number;
  readonly timings: readonly VersionTiming[];
  readonly errors: readonly VersionError[];
  readonly timingCount: number;
  readonly errorCount: number;
  readonly truncated: boolean;
}

export interface VersionComparison {
  readonly baseline: VersionSnapshot;
  readonly candidate: VersionSnapshot;
  readonly baselineSavedAt: number | null;
  readonly minCount: number;
  readonly slowdowns: readonly { readonly baseline: VersionTiming; readonly candidate: VersionTiming }[];
  readonly newErrors: readonly VersionError[];
}

export interface ObservabilityBaselineWriter {
  readonly saveVersionBaseline: (request: VersionBaselineRequest) => Promise<{ readonly savedAt: number }>;
}
