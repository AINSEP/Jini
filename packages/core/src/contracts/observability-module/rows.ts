/** @file What a reader hands to a page, a route or an exporter. Draft, see `./index.ts`.
 * Times are epoch milliseconds. `null` means "not known", so a page can say so. */
import type { AiRunOutcome, AiTokenUsage } from '../ai-trace/index.js';
import type { AiCost, AiCostTotals } from './cost.js';
import type {
  AppStartupStepSignal, FreezeSignal, JobRunSignal, PagePaintSignal, ProcessCrashSignal, ResourceSampleSignal,
} from './signals.js';

/** Which AI did the work. */
export interface AiIdentity {
  /** The agent or command-line tool that ran, for example a local coding agent's id. */
  readonly agentId: string;
  readonly provider: string | null;
  readonly model: string | null;
}

/** One AI run, joined from its trace events and its timing signals. */
export interface AiRunRow extends AiIdentity {
  readonly runId: string;
  readonly traceId: string;
  readonly launchId: string | null;
  readonly startedAt: number;
  /** `null` while it runs, or when the process ended first. */
  readonly endedAt: number | null;
  readonly outcome: AiRunOutcome | null;
  readonly usage: AiTokenUsage | null;
  readonly cost: AiCost | null;
  readonly waitedMs: number | null;
  readonly firstReplyMs: number | null;
  /** `null` when retries were not recorded for this run; `0` means it had none. */
  readonly retries: number | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly errorCode: string | null;
}

/** One line per AI over a time range. Percentiles are `null` when no run had the value. */
export interface AiTotalsRow extends AiIdentity {
  readonly runs: number;
  readonly failedRuns: number;
  readonly usage: AiTokenUsage;
  readonly cost: AiCostTotals;
  readonly retries: number | null;
  readonly firstReplyP50Ms: number | null;
  readonly firstReplyP95Ms: number | null;
  readonly waitedP50Ms: number | null;
  readonly waitedP95Ms: number | null;
}

/** Which part of the app an error came from. */
export type ErrorOrigin = 'server' | 'page' | 'window' | 'ai' | 'job' | 'outside' | (string & {});

/** Where in the app's own code an error was thrown. A path inside the app, never an absolute one. */
export interface ErrorLocation {
  readonly file: string;
  readonly line: number | null;
  readonly functionName: string | null;
}

/** Errors with one cause. */
export interface ErrorGroupRow {
  /** Stable across launches and versions. Built from origin, type, code and location, never from
   * the message, so grouping works the same whether or not message text is saved. */
  readonly groupId: string;
  readonly origin: ErrorOrigin;
  readonly type: string;
  readonly code: string | null;
  readonly location: ErrorLocation | null;
  /** The newest saved text, redacted. `null` when the host does not save message text. */
  readonly message: string | null;
  readonly count: number;
  readonly firstSeenAt: number;
  readonly lastSeenAt: number;
  /** Newest first. `appVersion` is `null` for errors stored before versions were. */
  readonly versions: readonly { readonly appVersion: string | null; readonly count: number }[];
  /** The newest occurrence's trace, for a drill-down. */
  readonly lastTraceId: string | null;
}

/** One attempt of a job at its latest state. */
export interface JobRunRow extends JobRunSignal {
  /** From being queued to starting, or to now while it still waits. */
  readonly waitedMs: number | null;
  /** The reader's judgement that it has waited or run too long, from `JobsQuery.stuckAfterMs`. */
  readonly stuck: boolean;
}

/** Rows that are the recorded signal itself. */
export type ResourceSampleRow = ResourceSampleSignal;
export type FreezeRow = FreezeSignal;
export type PagePaintRow = PagePaintSignal;
/** One crash, however many copies of it were saved. The error's own facts are `null` or empty for a
 * crash whose handler never ran, such as a killed process. */
export interface ProcessCrashRow extends ProcessCrashSignal {
  readonly errorType: string | null;
  readonly errorCode: string | null;
  /** Innermost first, a bounded number of them. */
  readonly locations: readonly ErrorLocation[];
  /** Redacted. `null` when the host does not save message text. */
  readonly message: string | null;
}
/** `launchId` ties the steps of one start-up together. */
export interface AppStartupStepRow extends AppStartupStepSignal { readonly launchId: string | null }
