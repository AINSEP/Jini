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
   * freezes in the last hour for `freezes`, bytes added for `growth` and `memory`. */
  readonly value: number;
  readonly limit: number;
};

/** Where warnings go. It has two levels, so that a person is interrupted rarely. */
export interface RunawayWarningSink {
  /** A limit was crossed. Show it and keep it readable; do not interrupt. */
  show(warning: RunawayWarning): void;
  /** It lasted, or a second cause joined it. One interruption for everything that holds now. */
  interrupt(required: { warnings: readonly RunawayWarning[] }): void;
}

export interface RunawaySettings {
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
  /** How long one cause holds before it interrupts on its own. */
  readonly interruptAfterMinutes: number;
}
