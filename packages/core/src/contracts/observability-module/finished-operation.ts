/** Work that already happened, measured where it ran (a browser page, a child process). Calling a
 * tracker's start and end back to back would time the delivery instead, so the times are handed over.
 * `kind` and `name` are fixed labels, bounded like every other signal: a route pattern, never a raw path. */
export interface FinishedOperation {
 kind: string;
 name: string;
 /** Epoch milliseconds. */
 startedAt: number;
 durationMs: number;
 outcome: string;
 failed: boolean;
 attributes?: Readonly<Record<string, string | number>>;
 traceparent?: string;
 /** The trace to save it under, for work whose trace id is the app's own (a run's id). A `traceparent`
  * sent with it then only names the parent span. Optional to honor: a port that only understands
  * `traceparent` ignores it. */
 traceId?: string;
 /** IDs already propagated by this completed span. A receiver must preserve any existing row. */
 spanContext?: { readonly traceId: string; readonly spanId: string };
}
