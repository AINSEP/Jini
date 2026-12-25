/** @file Warns when work does not stop. The host reports calls and freezes as they happen and ticks
 * the watch once a minute; the watch decides when to show a warning, when to interrupt and when the
 * warning is over. It reads no clock but the one given, starts no timer and saves nothing. */
import type {
  RunawayCallKind, RunawaySettings, RunawaySubject, RunawayWarningSink, StorageSize,
} from '@jini-ai/core/contracts/observability-module';
import { createRunawayGrowth } from './growth.js';
import { createRunawayMemory } from './memory.js';
import { createRunawayMeters, subjectKey, withHeld } from './meters.js';
import { changedRunawaySettings, DEFAULT_RUNAWAY_SETTINGS } from './settings.js';
import { createRunawayWarnings } from './warnings.js';

/** A later tick than this means the process was stopped or asleep, so its minute says nothing. */
const LONGEST_TICK_MS = 120_000;

const finite = (value: number | null | undefined): number | undefined =>
  (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

export interface RunawayWatch {
  /** `calls` of one name have finished: 1, or as many as one folded record stands for. */
  count(required: { kind: RunawayCallKind; name: string; calls: number }): void;
  freeze(required: Record<string, never>): void;
  /** Once a minute. `cpuCores` is the share of one core used since the last tick; `null` when unknown.
   * `rssBytes` is the memory the process holds; without it memory is not judged. `heapUsedBytes` is
   * the JavaScript memory in use, whose growth is then judged too. `storage` is a new reading of the
   * storage sizes, given on the ticks that have one. */
  tick(
    required: { cpuCores: number | null },
    optional?: { rssBytes?: number | undefined; heapUsedBytes?: number | undefined; storage?: readonly StorageSize[] | undefined },
  ): void;
  /** Takes effect at the next tick.
   * @throws {InvalidRunawaySetting} A value is outside its range; nothing changes. */
  configure(required: { settings: Partial<RunawaySettings> }): void;
  /**
   * What was already said today, so a restart does not repeat it. `shown` and `interrupted` hold what
   * was ever shown and interrupted for. `ended` holds only what was last told `end`: something ended,
   * then interrupted for and still going is not in it. One not in `ended` that does not hold again
   * within its window is ended.
   */
  restore(required: {
    shown: readonly RunawaySubject[]; interrupted: readonly RunawaySubject[]; ended: readonly RunawaySubject[];
  }): void;
}

/**
 * @param optional.settings Changes to `DEFAULT_RUNAWAY_SETTINGS`.
 * @throws {InvalidRunawaySetting} A setting is outside its range.
 */
export function createRunawayWatch(
  { now, sink }: { now: () => number; sink: RunawayWarningSink },
  optional: { settings?: Partial<RunawaySettings> } = {},
): RunawayWatch {
  let settings = changedRunawaySettings(DEFAULT_RUNAWAY_SETTINGS, optional.settings ?? {});
  const meters = createRunawayMeters();
  const warnings = createRunawayWarnings(sink);
  const memory = createRunawayMemory({ now });
  const growth = createRunawayGrowth();
  let last = now();

  return {
    count: required => { if (settings.enabled) meters.count(required); },
    freeze: () => { if (settings.enabled) meters.freeze(); },
    tick({ cpuCores }, { rssBytes, heapUsedBytes, storage } = {}): void {
      const at = now();
      const passed = at - last;
      last = at;
      if (!settings.enabled) {
        meters.clear();
        growth.clear();
        warnings.stop({ at });
        return;
      }
      if (!(passed > 0 && passed <= LONGEST_TICK_MS)) {
        meters.clear();
        growth.clear();
        warnings.gap();
        return;
      }
      const minute = meters.minute({ at, seconds: passed / 1_000, cpuCores: finite(cpuCores) ?? null, settings });
      if (storage !== undefined) growth.read({ sizes: storage, at });
      const held = growth.held({ at, settings });
      const knownRss = finite(rssBytes);
      const used = knownRss === undefined ? undefined
        : memory({ rssBytes: knownRss, heapUsedBytes: finite(heapUsedBytes), at, settings });
      if (used !== undefined) held.set(subjectKey(used.subject), used);
      warnings.minute(withHeld({ minute, held }), { at, settings });
    },
    configure({ settings: changes }): void {
      settings = changedRunawaySettings(settings, changes);
    },
    restore({ shown, interrupted, ended }): void {
      const at = now();
      const wasInterrupted = new Set(interrupted.map(subjectKey));
      const wasEnded = new Set(ended.map(subjectKey));
      for (const subject of [...shown, ...interrupted, ...ended]) {
        const key = subjectKey(subject);
        warnings.restore(subject, { at, interrupted: wasInterrupted.has(key), over: wasEnded.has(key), settings });
      }
    },
  };
}
