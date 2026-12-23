/** @file Saving one crash while the process is ending. Draft, see `./index.ts`.
 *
 * Every other write here is queued and needs the event loop to run again, which a dying process
 * never does. This port is separate, and optional on a store, so one that cannot write before
 * returning leaves it out instead of accepting a crash it will lose. */
import type { ProcessCrashSignal } from './signals.js';

export interface FatalCrashReport {
  /** A `null` launch or version is filled in by the store when it knows its own. */
  readonly crash: ProcessCrashSignal;
  /** What was thrown. Only its type, code and code locations are kept, plus its redacted message when
   * the store's `errorText` is `'redacted'`. The value itself is never written. */
  readonly error?: unknown;
  /** Exact values to blank, as in `ErrorReport.context.exactSecrets`. Never written. */
  readonly exactSecrets?: readonly string[] | undefined;
}

/** `saved: true` means the record outlives this process, even if it ends on the next line. */
export type FatalReportResult =
  | { readonly saved: true }
  /** `errorCode` is a system or store code such as `ENOSPC`, never a path or message. */
  | { readonly saved: false; readonly errorCode: string | null };

/** @agent-note `reportFatal` runs inside a crash handler. It must finish its write, or fail, before it
 * returns; never throw, even when reading `error` throws; redact before anything reaches the disk;
 * and never use the store's queued connection, which may be inside a transaction. A repeated
 * `crashId` is the same crash. */
export interface FatalCrashReporter {
  reportFatal(report: FatalCrashReport): FatalReportResult;
}
