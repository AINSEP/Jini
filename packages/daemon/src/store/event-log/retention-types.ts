/** Optional storage operations used by host-requested run retention. */
export interface StoredRunSize {
  readonly runId: string;
  readonly endedAt: number | null;
  readonly runBytes: number;
  readonly entryBytes: number;
}

export interface StoredRunRetentionLog {
  measureStoredRuns(): Promise<readonly StoredRunSize[]>;
  dropFinishedRun(args: { runId: string; endedBefore: number }): Promise<boolean>;
}
