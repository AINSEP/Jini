/** @file Warnings about work that does not stop: the same call over and over, a processor or event
 * loop that stays busy, storage or memory that keeps growing. Draft, see `./index.ts`.
 *
 * A warning carries names the code owns, counts and times. Never arguments, ids or text. */

/** What a counted call is. */
export type RunawayCallKind =
  | 'request' | 'operation' | 'outbound' | 'db_write' | 'tool_call' | 'job_run' | (string & {});

/** What a warning is about. At most one of each is raised in a local day. */
export type RunawaySubject =
  | { readonly cause: 'repeat'; readonly kind: RunawayCallKind; readonly name: string }
  | { readonly cause: 'cpu' | 'freezes' | 'memory' }
  /** `name` is the storage that grows. */
  | { readonly cause: 'growth'; readonly name: string };

export type RunawayCause = RunawaySubject['cause'];

export type RunawayWarning = RunawaySubject & {
  /** When it began, epoch milliseconds. */
  readonly since: number;
  /** When this was raised. */
  readonly at: number;
  /** What was seen, in the unit of `limit`: calls a second for `repeat`, processor cores for `cpu`,
   * freezes in the last hour for `freezes`, bytes added for `growth`, and bytes for `memory`, where
   * `memoryValue` says which. */
  readonly value: number;
  readonly limit: number;
  /** `memory` only: `value` is the memory in use, or how much it (`added`) or the JavaScript heap
   * alone (`heap_added`) grew within the last hour. */
  readonly memoryValue?: 'in_use' | 'added' | 'heap_added' | undefined;
};

/** Where warnings go. It has two levels, so that a person is interrupted rarely. A method that throws
 * is ignored: it reaches neither the caller nor the other methods. */
export interface RunawayWarningSink {
  /** A limit was crossed. Show it and keep it readable; do not interrupt. */
  show(required: { warning: RunawayWarning }): void;
  /**
   * Get the person's attention once, for everything listed, longest-lasting first. Called when one
   * cause has lasted `interruptAfterMinutes`, or as soon as two different `cause` values hold at once.
   * One loop often repeats as a request, an operation and a database write together: that is one
   * cause, `repeat`, and does not interrupt early. While anything already interrupted for still holds,
   * a later warning is only shown.
   */
  interrupt(required: { warnings: readonly RunawayWarning[] }): void;
  /**
   * A warning is over: below its limit for 5 minutes. Sent once after a `show`, and once more after a
   * later `interrupt`. A subject that starts again the same day is not shown again; if it was never
   * interrupted for, it can still interrupt once.
   */
  end(required: { subject: RunawaySubject; at: number }): void;
  /**
   * For a sink that keeps a record: something already told `end` holds again. Nobody is to be told, so
   * a sink that notifies a person leaves this and `endResumed` out.
   */
  resume?(required: { warning: RunawayWarning }): void;
  /** What `resume` was called for is over again. When it was interrupted for in between, `end` is
   * called instead. */
  endResumed?(required: { subject: RunawaySubject; at: number }): void;
}

export interface RunawaySettings {
  /** `false`: from the next tick nothing is counted or raised, and what is going on is over. */
  readonly enabled: boolean;
  /** `repeat`: calls of one name a second, at the least, in every one of `repeatMinutes`. */
  readonly repeatPerSecond: number;
  readonly repeatMinutes: number;
  /** `repeat`: the quietest minute over the busiest, at the least. */
  readonly repeatEvenness: number;
  /** `repeat`: how many times the name's usual rate earlier in this launch. */
  readonly repeatTimesUsual: number;
  /** Names that are meant to repeat. Silences `repeat` only. */
  readonly expected: readonly string[];
  /** `cpu`: this many cores or more, in `cpuMinutes` of the last `cpuWindowMinutes`. */
  readonly cpuCores: number;
  readonly cpuMinutes: number;
  readonly cpuWindowMinutes: number;
  readonly freezesPerHour: number;
  /** `memory`: how much the process may grow within an hour, and the most it may hold, in megabytes
   * of 1,000,000 bytes. The growth limit is also that of its JavaScript heap. */
  readonly memoryGrowthMb: number;
  readonly memoryLimitMb: number;
  /** `growth`: a storage that added this many megabytes or more in each of the last 3 hours, or
   * `storageJumpMb` within one, keeps growing. */
  readonly storageHourlyMb: number;
  readonly storageJumpMb: number;
  /** How long one cause holds before it interrupts on its own. */
  readonly interruptAfterMinutes: number;
}

/** How big one storage of the app is now. */
export interface StorageSize {
  /** A label the code owns, such as `records`: no spaces or slashes, never a path. Any other name is
   * not watched. */
  readonly name: string;
  /** Bytes in use. */
  readonly bytes: number;
}

/** Reads the sizes of what the app stores, for the `growth` warning. Asked every 10 minutes, so it must
 * be cheap: no counting of rows. */
export interface StorageProbe {
  read(): readonly StorageSize[] | Promise<readonly StorageSize[]>;
}

/** The warning limits the app keeps, for the tool that changes them. */
export interface RunawaySettingsStore {
  /** The settings now in force. */
  read(): RunawaySettings | Promise<RunawaySettings>;
  /** Puts the changes into force, for example with the server's `applyWarningSettings`, and keeps them
   * for the next start. */
  save(changes: Partial<RunawaySettings>): void | Promise<void>;
}
