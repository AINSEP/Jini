/** One record from the test's request trace or a descendant AI trace. */
export type TestEvidenceKind = 'span' | 'run' | 'turn' | 'tool' | 'error' | 'job' | 'retry' | 'run_timing' | 'resource' | 'crash' | 'record';

export interface TestEvidenceRecord {
  readonly kind: TestEvidenceKind;
  readonly id: string;
  readonly traceId: string;
  readonly name: string;
  readonly at: number | null;
  readonly durationMs: number | null;
  readonly failed: boolean;
}

export interface TestRunQuery {
  /** The test's W3C trace id, with 32 lowercase hex digits. */
  readonly testRunId: string;
  readonly limit?: number;
}

export interface TestRunEvidence {
  readonly testRunId: string;
  readonly testName: string | null;
  readonly records: readonly TestEvidenceRecord[];
  /** True when the read cut records or descendant traces, or more than one name owns the id. */
  readonly truncated: boolean;
}
