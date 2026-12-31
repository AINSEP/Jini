/**
 * @file The tools over a local trace: two read its timings and one clears it. The host injects the
 * reader and the clearing function, so this package never opens a file.
 */
import { requireInputRecord, ToolInputError, type AgentToolDefinition } from "@jini-ai/core";
import { redactErrorText } from "@jini-ai/core/redaction";
import type { TraceClearRequest, TraceClearResult, TraceTimingSort, TraceTimingsQuery, TraceTimingsReader } from "@jini-ai/core/contracts/observability";

const SORTS: readonly TraceTimingSort[] = ["count", "failed", "p50", "p90", "p95", "p99", "max", "total", "lastSeen"];
const MAX_TIMING_LIMIT = 500;
const MAX_SLOWEST_LIMIT = 100;

const filterProperties = {
  appVersion: { type: "string" },
  arch: { type: "string" },
  computerFamily: { type: "string" },
  sinceIso: { type: "string", format: "date-time" },
  untilIso: { type: "string", format: "date-time" },
  kinds: { type: "array", items: { type: "string" }, maxItems: 20 },
  nameContains: { type: "string", maxLength: 200 },
};

export const timingToolCatalog: readonly AgentToolDefinition[] = [{
  name: "observability_read_timings",
  purpose: "Report how long requests, database queries, tool calls, turns and runs took, as percentiles per name.",
  description: `Reads this site's local trace file and returns one row per kind and name with count, failures and duration percentiles.
Use when: The user asks what is slow or failing and why, how long pages, requests, queries or tools take, or wants p50/p95/p99 figures before and after a change.
Don't use when: You want the individual slowest occurrences and what ran inside them (use observability_read_slowest) or error log lines (use system_read_server_logs).
Arguments: All fields are optional: sinceIso and untilIso (ISO-8601 bounds on the start time; without sinceIso only the last 24 hours are read, so pass 1970-01-01T00:00:00Z for all time), appVersion, arch, computerFamily (literal model prefix), kinds (for example http.request, db.query, tool_call, turn, run), nameContains (case-sensitive), minCount (whole number of 1 or more, default 1; names recorded fewer times in the window are left out before limit), limit (1-500, default 50) and sort (count, failed, p50, p90, p95, p99, max, total, lastSeen; default p95).
Returns: { rows: [{ kind, name, count, failed, p50Ms, p90Ms, p95Ms, p99Ms, maxMs, totalMs, lastSeenAt, failure? }], truncated }. failure is on rows with failed above zero: { lastFailedAt, stillFailing (the newest run of that name failed), appVersion?, reasons: [{ text, count, lastAt, stack? }] most frequent first, empty when nothing says why }. Percentiles are nearest-rank; work still running is left out; requests group by route pattern.
Side effects: None; read-only.
Fails when: A filter is invalid or no local trace is configured or written yet (ToolInputError), or the caller lacks system.read permission (OBSERVABILITY_FORBIDDEN).
Keywords: slow, performance, latency, timings, percentiles. Example requests: "what is the slowest page?", "how long do database queries take?"`,
  sideEffects: "none", authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: { ...filterProperties,
    limit: { type: "integer", minimum: 1, maximum: MAX_TIMING_LIMIT, clamp: true }, sort: { type: "string", enum: [...SORTS] },
    minCount: { type: "integer", minimum: 1 } } },
}, {
  name: "observability_read_slowest",
  purpose: "List the slowest single requests, queries or operations, each with the work recorded inside it.",
  description: `Reads this site's local trace file and returns the slowest single spans, each with its trace id and child spans.
Use when: You know something is slow and need to open one occurrence into its queries and calls.
Don't use when: You want totals or percentiles across many occurrences (use observability_read_timings).
Arguments: All fields are optional: sinceIso and untilIso (ISO-8601 bounds; without sinceIso only the last 24 hours are read, so pass 1970-01-01T00:00:00Z for all time), appVersion, arch, computerFamily (literal model prefix), kinds (span kinds such as http.request or db.query), nameContains (case-sensitive) and limit (1-100, default 10).
Returns: { traces: [{ traceId, span, children, childrenTruncated }] }, slowest first, where span and each child carry spanId, parentSpanId, kind, name, startedAt, durationMs and failed.
Side effects: None; read-only.
Fails when: A filter is invalid or no local trace is configured or written yet (ToolInputError), or the caller lacks system.read permission (OBSERVABILITY_FORBIDDEN).
Keywords: slowest, slow request, trace, waterfall, bottleneck. Example requests: "why was that page load slow?", "show the slowest requests today"`,
  sideEffects: "none", authorization: { permission: "system.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: { ...filterProperties,
    limit: { type: "integer", minimum: 1, maximum: MAX_SLOWEST_LIMIT, clamp: true } } },
}];

function invalid(message: string): ToolInputError {
  return new ToolInputError({ message: `${message} (observability_invalid_timing_filter)` });
}

function time(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(parsed)) throw invalid(`${field} must be an ISO-8601 date-time.`);
  return parsed;
}

function kindList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(kind => typeof kind === "string")) throw invalid("kinds must be an array of strings.");
  return value as string[];
}

function typed<T>(value: unknown, type: "string" | "number", field: string): T | undefined {
  if (value !== undefined && typeof value !== type) throw invalid(`${field} must be a ${type}.`);
  return value as T | undefined;
}

function sortOf(value: unknown): TraceTimingSort | undefined {
  if (value === undefined || SORTS.includes(value as TraceTimingSort)) return value as TraceTimingSort | undefined;
  throw invalid(`sort must be one of ${SORTS.join(", ")}.`);
}

/** The same rule as the HTTP timings route, so both refuse the same values. */
function minCountOf(value: unknown): number | undefined {
  if (value === undefined || (Number.isSafeInteger(value) && (value as number) >= 1)) return value as number | undefined;
  throw invalid("minCount must be a whole number of 1 or more.");
}

function queryOf(input: unknown): TraceTimingsQuery {
  const record = input === undefined ? {} : requireInputRecord({ input });
  const entries = {
    appVersion: typed<string>(record.appVersion, "string", "appVersion"),
    arch: typed<string>(record.arch, "string", "arch"),
    computerFamily: typed<string>(record.computerFamily, "string", "computerFamily"),
    since: time(record.sinceIso, "sinceIso"), until: time(record.untilIso, "untilIso"), kinds: kindList(record.kinds),
    nameContains: typed<string>(record.nameContains, "string", "nameContains"), limit: typed<number>(record.limit, "number", "limit"),
    sort: sortOf(record.sort), minCount: minCountOf(record.minCount),
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined)) as TraceTimingsQuery;
}

/** The reader's own refusals (no file yet, an out-of-range filter) are the caller's to act on, so their
 * text and code are passed through. Anything else stays an internal failure. */
export async function readRefusalsAsInput<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof Error && typeof code === "string" && /^sqlite_trace_[a-z0-9_]+$/.test(code)) {
      throw new ToolInputError({ message: `${redactErrorText({ text: error.message })} (${code})` });
    }
    throw error;
  }
}

function available(reader: TraceTimingsReader | undefined): TraceTimingsReader {
  if (reader) return reader;
  throw new ToolInputError({ message: "No local trace is configured on this server, so timings are unavailable. (observability_timings_unavailable)" });
}

export async function runTimingTool(
  { name, input, reader }: { name: string; input: unknown; reader: TraceTimingsReader | undefined },
): Promise<unknown> {
  const source = available(reader);
  const query = queryOf(input);
  if (name === "observability_read_timings") return readRefusalsAsInput(() => source.readTimings(query));
  return { traces: await readRefusalsAsInput(() => source.readSlowest(query)) };
}

export const clearTraceTool: AgentToolDefinition = {
  name: "observability_clear_trace",
  purpose: "Delete this site's local trace history (timings, runs, tool calls and recorded errors) so their space can be reused.",
  description: `Deletes rows from this site's local trace file so their space can be reused. The person is asked to approve each call.
Use when: The user asks to clear, reset or delete the recorded performance data, timings or trace history, or to start measuring afresh.
Don't use when: You only want to look at newer data (pass sinceIso to observability_read_timings instead) or to delete site content or logs.
Arguments: beforeIso is optional (ISO-8601): only what is from before that time is deleted. Without it the whole history is deleted. No other field is accepted.
Returns: { removed }, the number of trace rows deleted.
Side effects: Permanently deletes trace history; it cannot be undone. The record of the current launch is kept.
Fails when: beforeIso is invalid, an unknown field is passed or no local trace is configured (ToolInputError), the caller lacks system.write permission (OBSERVABILITY_FORBIDDEN), or the trace file cannot be written.
Keywords: clear timings, delete trace history, reset performance data. Example requests: "clear the performance data", "delete timings older than last week"`,
  sideEffects: "deletes-durable-state", authorization: { permission: "system.write" },
  inputSchema: { type: "object", additionalProperties: false, properties: { beforeIso: filterProperties.untilIso } },
};

export async function runClearTraceTool(
  { input, clear }: { input: unknown; clear: ((query: TraceClearRequest) => Promise<TraceClearResult>) | undefined },
): Promise<TraceClearResult> {
  const record = input === undefined ? {} : requireInputRecord({ input });
  // A misspelled bound must not widen the call to the whole history.
  if (Object.keys(record).some(key => key !== "beforeIso")) throw invalid("Only beforeIso is accepted.");
  const before = time(record.beforeIso, "beforeIso");
  if (!clear) throw new ToolInputError({ message: "No local trace is configured on this server, so there is nothing to clear. (observability_timings_unavailable)" });
  return readRefusalsAsInput(() => clear(before === undefined ? {} : { before }));
}
