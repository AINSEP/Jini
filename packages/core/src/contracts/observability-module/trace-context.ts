/** Runs work inside a tracker's scope, so signals that work starts are attributed to it. */
export interface TrackerScope { run<T>(fn: () => T): T; }

export type OperationAttributes = Readonly<Record<string, string | number>>;
/**
 * A feature-level unit of work (one tool call, one publish, one backup) that no transport signal
 * names: the HTTP request, DB queries and outbound calls it makes nest under it. `name` is a fixed
 * dotted label (`tool.call`), never per-call text, so grouping stays bounded.
 */
export interface OperationTrackingInput { name: string; attributes?: OperationAttributes; traceparent?: string; }
/** `outcome` is the feature's own fixed label (`completed`, `denied`, `timed-out`); `failed` says
 * whether that outcome is a failure, which only the feature can judge (a denial is not one). */
export interface OperationTrackingOutcome { outcome: string; failed: boolean; attributes?: OperationAttributes; }
export interface OperationTracker extends TrackerScope { end(outcome: OperationTrackingOutcome): void; traceIds?(): TraceIds | undefined; }
/** Correlation assigned by an active tracing implementation; readers never generate IDs. */
export interface TraceIds { readonly traceId: string; readonly spanId: string; }
const TRACEPARENT = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}$/;
/** The ids of a version-00 W3C `traceparent`, which is untrusted input. Undefined for anything else,
 * including the all-zero ids the standard forbids. */
export function traceIdsFromTraceparent({ traceparent }: { traceparent: string | undefined }): TraceIds | undefined {
 const match = TRACEPARENT.exec(traceparent ?? '');
 return match ? { traceId: match[1]!, spanId: match[2]! } : undefined;
}

export const TEST_RUN_NAME_HEADER = 'x-observability-test-name';

export function validTestRunName(value: unknown): value is string {
 return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/i.test(value);
}

export function validTestRunId(value: unknown): value is string {
 return typeof value === 'string' && /^(?!0{32}$)[a-f0-9]{32}$/.test(value);
}

/** Both fields are required so an ordinary distributed trace never becomes a test run. */
export function readTestRunHeaders(traceparent: unknown, name: unknown): { traceparent: string; name: string; trace: TraceIds } | undefined {
 if (typeof traceparent !== 'string' || !validTestRunName(name)) return undefined;
 const trace = traceIdsFromTraceparent({ traceparent });
 return trace === undefined ? undefined : { traceparent, name, trace };
}

export interface TraceMessagePort {
 activeTraceparent?(): string | undefined;
 trackOperation(input: OperationTrackingInput): OperationTracker;
}
