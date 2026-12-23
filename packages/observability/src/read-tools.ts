/**
 * @file One read-only tool for each read the page has beyond timings and the slowest spans, plus export
 * status and lost records. A tool exists only when the host's reader has its read. They never open a file.
 */
import { requireInputRecord, ToolInputError, type AgentToolDefinition } from "@jini-ai/core";
import type {
  ErrorLookup, ErrorOccurrenceRow, JobRunRow, ObservabilityPageData, ObservabilityReader, ObservabilityRows,
} from "@jini-ai/core/contracts/observability-module";
import type { ServerLogFilters } from "@jini-ai/core/contracts/site/platform-server-logs";
import { readServerLogs, type ServerLogSourcePort } from "./server-logs/read-server-logs.js";
import { READS, type ReadDefinition } from "./routes/read-table.js";
import type { QueryKey } from "./routes/query.js";
import { readRefusalsAsInput } from "./timing-tools.js";

export interface ReadToolSources {
  readonly reader?: ObservabilityReader | undefined;
  readonly readExportStatus?: ObservabilityPageData["readExportStatus"] | undefined;
  readonly readLosses?: ObservabilityPageData["readLosses"] | undefined;
  /** Where log lines live. Without it a looked-up error comes without them. */
  readonly serverLogs?: ServerLogSourcePort | undefined;
}

interface ReadToolText {
  readonly suffix: string;
  readonly purpose: string;
  readonly what: string;
  readonly useWhen: string;
  readonly dontUse: string;
  readonly returns: string;
  readonly keywords: string;
  readonly example: string;
}

const ROWS = "{ rows, truncated, recording? }. recording: false means nothing records this yet";
const NO_REASON = "no reason given";

/** A failed job with no code says so, as the page does; a blank would read as no error. */
function statedReasons(result: unknown): unknown {
  const read = result as ObservabilityRows<JobRunRow>;
  const rows = read.rows.map(row => (row.state === "failed" && !row.errorCode ? { ...row, errorCode: NO_REASON } : row));
  return { ...read, rows };
}

const TEXTS: readonly (ReadToolText & { readonly method: keyof ObservabilityReader })[] = [{
  suffix: "examples", method: "readExamples",
  purpose: "List single recorded occurrences of one kind and name of work.",
  what: "Returns recent occurrences behind one timing row, each with its trace id.",
  useWhen: "You have a kind and name from observability_read_timings and need occurrences of it to open.",
  dontUse: "You want percentiles (use observability_read_timings) or the slowest work of any name (use observability_read_slowest).",
  returns: "{ examples }, each with its duration, outcome, failed, attributes and traceId",
  keywords: "examples, occurrences, samples of a request or query", example: "show me some calls of that query",
}, {
  suffix: "trace_spans", method: "readTraceSpans",
  purpose: "List every recorded step of one trace.",
  what: "Returns the spans stored under one trace id, oldest first.",
  useWhen: "You have a traceId and need everything that happened inside it, as a tree.",
  dontUse: "You have no traceId yet (use observability_read_slowest or observability_read_examples).",
  returns: "{ spans, truncated }; parentSpanId rebuilds the tree",
  keywords: "trace, spans, waterfall, steps", example: "what happened inside that request?",
}, {
  suffix: "launches", method: "readLaunches",
  purpose: "List the times the app was started and how each run of it ended.",
  what: "Returns one row per process start, newest first.",
  useWhen: "The user asks when the app started or whether it ended unexpectedly, or you need to compare versions.",
  dontUse: "You want crash details (use observability_read_crashes).",
  returns: "{ launches, truncated } with version, system, times and status (stopped, running, ended_unexpectedly, unknown)",
  keywords: "launches, restarts, versions, ended unexpectedly", example: "when did the app last restart?",
}, {
  suffix: "ai_runs", method: "readAiRuns",
  purpose: "List AI runs with their agent, model, tokens, waits, tool calls and outcome.",
  what: "Returns one row per AI run.",
  useWhen: "The user asks about particular AI runs that were slow, failed or used many tokens.",
  dontUse: "You want figures per agent or model (use observability_read_ai_totals).",
  returns: `${ROWS}. null means not known, never zero`,
  keywords: "ai runs, agent, model, tokens, retries, slow reply", example: "why did the last AI run take so long?",
}, {
  suffix: "ai_totals", method: "readAiTotals",
  purpose: "Summarize AI runs per agent and model: counts, failures, tokens and waits.",
  what: "Returns one row per agent and model over the range.",
  useWhen: "The user asks which agent or model is slow, failing or using the most tokens.",
  dontUse: "You want single runs (use observability_read_ai_runs).",
  returns: `${ROWS}; percentiles are null when no run had the value`,
  keywords: "ai totals, usage by model, token totals", example: "which model used the most tokens this week?",
}, {
  suffix: "error_groups", method: "readErrorGroups",
  purpose: "List errors grouped by likely cause, with counts and where they were thrown.",
  what: "Returns one row per group of errors that look like one cause.",
  useWhen: "The user asks what is failing, what broke after an update or how often something fails.",
  dontUse: "You need one group's single occurrences (use observability_read_error_occurrences) or log lines (use system_read_server_logs).",
  returns: `${ROWS}. A group with groupedBy "operation" is rougher and can hold two faults; message is null when the app saves no text`,
  keywords: "errors, failures, exceptions, what is broken", example: "what has been failing today?",
}, {
  suffix: "error_occurrences", method: "readErrorOccurrences",
  purpose: "List single errors of one error group.",
  what: "Returns the stored errors of one group.",
  useWhen: "You have a groupId from observability_read_error_groups and need each error, its operation or its trace.",
  dontUse: "You have no groupId yet (use observability_read_error_groups).",
  returns: `${ROWS}; message and stack hold only types and locations when the app saves no text`,
  keywords: "error occurrences, stack, when did it fail", example: "show each time that error happened",
}, {
  suffix: "error", method: "readError",
  purpose: "Look up one error by its ERR id, with its steps and the server log lines around it.",
  what: "Returns the saved error for one id, the steps of its trace and related server log lines.",
  useWhen: "The user quotes an error id (it starts with ERR), or you have one from a log line or another read.",
  dontUse: "You have no error id (use observability_read_error_groups).",
  returns: `{ row, outcome, steps?, serverLogs?, recording? }. outcome "expired": the age or size limit removed it. "unknown": nothing is stored under the id, and it cannot be told whether it was ever saved. serverLogs.matchedBy "time" means the lines were only logged around the same time`,
  keywords: "error id, reference, look up an error, ERR", example: "what was error ERR-1234?",
}, {
  suffix: "crashes", method: "readCrashes",
  purpose: "List processes that ended without being asked to.",
  what: "Returns one row per crash.",
  useWhen: "The user says the app closed, died or restarted on its own.",
  dontUse: "You want errors the app survived (use observability_read_error_groups).",
  returns: `${ROWS}. A crash whose handler never ran has no error facts`,
  keywords: "crash, crashed, closed by itself, killed", example: "why did the app close?",
}, {
  suffix: "resource_samples", method: "readResourceSamples",
  purpose: "List single readings of memory and processor use.",
  what: "Returns the recorded readings.",
  useWhen: "You need exact readings over a short range.",
  dontUse: "The range is long; the row limit cuts it (use observability_read_resource_series).",
  returns: ROWS,
  keywords: "memory, processor, cpu, readings", example: "what was memory use just before the freeze?",
}, {
  suffix: "resource_series", method: "readResourceSeries",
  purpose: "Chart memory and processor use over time, averaged and peak per stretch of time.",
  what: "Returns readings gathered into stretches of bucketMs milliseconds.",
  useWhen: "The user asks whether memory or processor use is growing or high.",
  dontUse: "You need exact single readings (use observability_read_resource_samples).",
  returns: `${ROWS}; each row has the average and peak for one process role, not a total`,
  keywords: "memory over time, cpu usage, leak, growing", example: "is memory use growing?",
}, {
  suffix: "freezes", method: "readFreezes",
  purpose: "List the times a process stopped responding and for how long.",
  what: "Returns the recorded freezes.",
  useWhen: "The user says the app hangs, freezes or stops responding.",
  dontUse: "A single request is slow but the app still answers (use observability_read_slowest).",
  returns: ROWS,
  keywords: "freeze, hang, unresponsive, stuck", example: "did the app freeze today?",
}, {
  suffix: "jobs", method: "readJobs",
  purpose: "List background jobs at their latest state, with waits and stuck jobs.",
  what: "Returns one row per job attempt.",
  useWhen: "The user asks about particular background jobs that failed, wait or are stuck.",
  dontUse: "You want the size of the backlog (use observability_read_job_totals; do not count these rows).",
  returns: `${ROWS}. errorCode '${NO_REASON}' means a failed job's app reported none`,
  keywords: "jobs, queue, background work, stuck job", example: "which jobs failed?",
}, {
  suffix: "job_totals", method: "readJobTotals",
  purpose: "Count background jobs waiting, running, stuck and ended.",
  what: "Returns the backlog now and the jobs that ended in the range.",
  useWhen: "The user asks how big the queue is or whether jobs are keeping up.",
  dontUse: "You want the jobs themselves (use observability_read_jobs).",
  returns: "{ queued, running, stuck, oldestQueuedAt, succeeded, failed, canceled, interrupted, truncated, recording? }",
  keywords: "queue size, backlog, job counts", example: "how many jobs are waiting?",
}, {
  suffix: "startup_steps", method: "readStartupSteps",
  purpose: "List how long each step of starting the app took.",
  what: "Returns the recorded start-up steps; launchId ties one start together.",
  useWhen: "The user asks why the app is slow to start.",
  dontUse: "You want request or page timings (use observability_read_timings).",
  returns: ROWS,
  keywords: "startup, launch time, slow to start", example: "why does the app take so long to start?",
}, {
  suffix: "page_paints", method: "readPagePaints",
  purpose: "List how single page views felt: paint, first byte, interaction delay and layout shift.",
  what: "Returns one row per page view.",
  useWhen: "You need single views of a page.",
  dontUse: "You want figures per page; the row limit would skew them (use observability_read_page_paint_totals).",
  returns: `${ROWS}. A figure is null when the browser did not report it`,
  keywords: "page views, paint, layout shift", example: "show recent views of the settings page",
}, {
  suffix: "page_paint_totals", method: "readPagePaintTotals",
  purpose: "Report how fast each page felt over all its views: typical and slow figures.",
  what: "Returns one row per page, with p50 (typical) and p95 (slow) and how many views each rests on.",
  useWhen: "The user asks which pages feel slow or jumpy.",
  dontUse: "You want server request times (use observability_read_timings).",
  returns: `${ROWS}. Treat a figure with few samples as weak`,
  keywords: "page speed, slow page, first contentful paint, interaction", example: "which page is slowest to appear?",
}];

const EXPORT_STATUS: ReadToolText = {
  suffix: "export_status",
  purpose: "Report whether recorded data is being sent to an outside monitoring service and how the last attempt went.",
  what: "Returns the state of each configured exporter. It never includes addresses or secrets.",
  useWhen: "The user asks whether export is on, working or dropping data.",
  dontUse: "You want the recorded data itself (use the other observability_read tools).",
  returns: "{ exporters: [{ providerId, enabled, lastExport: { outcome, at, host, errorClass?, statusCode? } | null, dropped, refused? }] }",
  keywords: "export, sentry, opentelemetry, sending, monitoring service", example: "is our data reaching the monitoring service?",
};

const LOSSES: ReadToolText = {
  suffix: "losses",
  purpose: "Report how many records were made and then lost before they could be saved.",
  what: "Returns one count for this app since it started. It does not include records an outside service missed.",
  useWhen: "Figures look short, or the user asks whether anything went unrecorded.",
  dontUse: "You want what an outside service missed (use observability_read_export_status).",
  returns: "{ notSaved }",
  keywords: "lost records, dropped records, missing data, incomplete counts", example: "did we lose any records?",
};

const stringArray = { type: "array", items: { type: "string" }, maxItems: 50 };
const text = { type: "string", maxLength: 256 };
const dateTime = { type: "string", format: "date-time" };
const count = { type: "integer", minimum: 1 };

/** The tool's argument for each query key, when it differs from the key itself. */
const ARGUMENT: Partial<Record<QueryKey, string>> = { since: "sinceIso", until: "untilIso" };

const SCHEMAS: Readonly<Record<QueryKey, Readonly<Record<string, unknown>>>> = {
  since: dateTime, until: dateTime, limit: { type: "integer", minimum: 1, maximum: 500, clamp: true }, bucketMs: count, stuckAfterMs: count,
  appVersion: text, arch: text, agentId: text, model: text, kind: text, name: text, nameContains: text, traceId: text,
  launchId: text, groupId: text, errorId: text, kinds: stringArray, roles: stringArray, origins: stringArray, excludeOrigins: stringArray,
  states: { type: "array", items: { type: "string", enum: ["queued", "running", "succeeded", "failed", "canceled", "interrupted"] } },
  sort: { type: "string" }, outcome: { type: "string", enum: ["succeeded", "failed", "cancelled"] },
};

const argumentName = (key: QueryKey): string => ARGUMENT[key] ?? key;

function argumentsText({ keys, required = [] }: ReadDefinition): string {
  const list = (chosen: readonly QueryKey[]) => chosen.map(argumentName).join(", ");
  const optional = keys.filter(key => !required.includes(key));
  const needed = required.length ? `Required: ${list(required)}. ` : "";
  const ranged = keys.includes("since") ? " Times are ISO-8601; without sinceIso only the last 24 hours are read." : "";
  return `${needed}${optional.length ? `Optional: ${list(optional)}.` : "No other fields."}${ranged}`;
}

function definition(tool: ReadToolText, { args, schema }: { args: string; schema: Record<string, unknown> }): AgentToolDefinition {
  return {
    name: `observability_read_${tool.suffix}`, purpose: tool.purpose,
    description: `${tool.what}
Use when: ${tool.useWhen}
Don't use when: ${tool.dontUse}
Arguments: ${args}
Returns: ${tool.returns}.
Side effects: None; read-only.
Fails when: An argument is invalid or the recorded data cannot be read (ToolInputError), or the caller lacks system.read permission (OBSERVABILITY_FORBIDDEN).
Keywords: ${tool.keywords}. Example requests: "${tool.example}"`,
    sideEffects: "none", authorization: { permission: "system.read" },
    inputSchema: schema,
  };
}

/** The route table says which arguments each read takes, so the page and the tools agree. */
const readOf = (method: keyof ObservabilityReader): ReadDefinition => READS.find(read => read.method === method)!;

function readDefinition(tool: ReadToolText & { readonly method: keyof ObservabilityReader }): AgentToolDefinition {
  const read = readOf(tool.method);
  const required = (read.required ?? []).map(argumentName);
  return definition(tool, { args: argumentsText(read), schema: {
    type: "object", additionalProperties: false,
    properties: Object.fromEntries(read.keys.map(key => [argumentName(key), SCHEMAS[key]])),
    ...(required.length ? { required } : {}),
  } });
}

export const readToolCatalog: readonly AgentToolDefinition[] = [
  ...TEXTS.map(readDefinition),
  ...[EXPORT_STATUS, LOSSES].map(read =>
    definition(read, { args: "Takes no arguments.", schema: { type: "object", additionalProperties: false, properties: {} } })),
];

export const readToolNames: readonly string[] = readToolCatalog.map(tool => tool.name);

function invalid(message: string): ToolInputError {
  return new ToolInputError({ message: `${message} (observability_invalid_read_input)` });
}

type Checked = (required: { value: unknown; field: string }) => unknown;

const time: Checked = ({ value, field }) => {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(at)) throw invalid(`${field} must be an ISO-8601 date-time.`);
  return at;
};

const wholeNumber: Checked = ({ value, field }) => {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw invalid(`${field} must be a whole number of 1 or more.`);
  return value;
};

const strings: Checked = ({ value, field }) => {
  if (!Array.isArray(value) || !value.every(entry => typeof entry === "string")) throw invalid(`${field} must be an array of strings.`);
  return value;
};

const oneString: Checked = ({ value, field }) => {
  if (typeof value !== "string") throw invalid(`${field} must be a string.`);
  return value;
};

/** Turns an argument into what the reader takes, going by the schema the tool declares for it. */
function parsed({ schema, value, field }: { schema: Readonly<Record<string, unknown>>; value: unknown; field: string }): unknown {
  const check = schema === dateTime ? time : schema.type === "integer" ? wholeNumber : schema.type === "array" ? strings : oneString;
  return check({ value, field });
}

/** An unknown field is refused: a mistyped bound would otherwise widen the answer without a word. */
function queryOf({ input, read }: { input: unknown; read: ReadDefinition }): object {
  const record = input === undefined ? {} : requireInputRecord({ input });
  const known = new Map(read.keys.map(key => [argumentName(key), key]));
  const query: [string, unknown][] = [];
  for (const [field, value] of Object.entries(record)) {
    const key = known.get(field);
    if (key === undefined) throw invalid(`${field} is not an argument of this tool.`);
    if (value !== undefined) query.push([key, parsed({ schema: SCHEMAS[key], value, field })]);
  }
  const missing = (read.required ?? []).find(key => !query.some(([given]) => given === key));
  if (missing) throw invalid(`${argumentName(missing)} is required.`);
  return Object.fromEntries(query);
}

type Run = (input: unknown) => Promise<unknown>;

function readerTool({ method, reader }: { method: keyof ObservabilityReader; reader: ObservabilityReader }): Run {
  const read = readOf(method);
  const source = reader[method] as (this: ObservabilityReader, query: object) => Promise<unknown>;
  return async input => {
    const query = queryOf({ input, read });
    const answer = await readRefusalsAsInput(() => source.call(reader, query));
    const result = method === "readJobs" ? statedReasons(answer) : answer;
    return read.wrap === undefined ? result : { [read.wrap]: result };
  };
}

const LOG_LINES = 50;
const NEARBY_MS = 5_000;

/** The lines naming the error or its trace. With none, the lines logged around it, marked as such. */
function relatedLogs(logs: ServerLogSourcePort, row: ErrorOccurrenceRow): object {
  const { entries, capturing } = logs.read();
  const source: ServerLogSourcePort = { read: () => ({ entries, capturing }) };
  const carrying = (filters: ServerLogFilters) => readServerLogs({ logs: source }, { ...filters, limit: LOG_LINES }).entries;
  const linked = new Set([...carrying({ errorId: row.errorId }), ...(row.traceId ? carrying({ traceId: row.traceId }) : [])]);
  if (linked.size > 0) return { entries: entries.filter(entry => linked.has(entry)).slice(-LOG_LINES), matchedBy: "id", capturing };
  const nearby = entries.filter(entry => Math.abs(Date.parse(entry.at) - row.at) <= NEARBY_MS);
  return { entries: nearby.slice(-LOG_LINES), matchedBy: "time", capturing };
}

function withLogs(run: Run, logs: ServerLogSourcePort): Run {
  return async input => {
    const found = await run(input) as ErrorLookup;
    return found.row ? { ...found, serverLogs: relatedLogs(logs, found.row) } : found;
  };
}

/** The read tools this host can serve, by name. */
export function readToolRunners({ reader, readExportStatus, readLosses, serverLogs }: ReadToolSources): ReadonlyMap<string, Run> {
  const runners = new Map<string, Run>();
  for (const { suffix, method } of TEXTS) {
    if (reader && typeof reader[method] === "function") runners.set(`observability_read_${suffix}`, readerTool({ method, reader }));
  }
  const lookup = runners.get("observability_read_error");
  if (lookup && serverLogs) runners.set("observability_read_error", withLogs(lookup, serverLogs));
  if (readExportStatus) {
    runners.set("observability_read_export_status", async () => ({ exporters: await readExportStatus() }));
  }
  if (readLosses) runners.set("observability_read_losses", async () => readLosses());
  return runners;
}
