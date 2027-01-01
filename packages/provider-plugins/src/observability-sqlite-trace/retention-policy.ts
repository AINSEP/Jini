export interface TraceRetention {
  readonly strictOldestFirst?: boolean;
  readonly maxAgeMs: number;
  readonly maxBytes: number;
  readonly tableLimits?: Readonly<Record<string, { maxAgeMs?: number; maxBytes?: number }>>;
}
