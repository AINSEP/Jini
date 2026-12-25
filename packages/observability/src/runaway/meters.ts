/** @file What the runaway watch measures, a minute at a time: how often each name is called, how busy
 * the processor is and how often the process froze. No warning is decided here beyond "at its limit". */
import type { RunawayCallKind, RunawaySettings, RunawaySubject, RunawayWarning } from '@jini-ai/core/contracts/observability-module';

export const MINUTE_MS = 60_000;
/** How many names of one kind are tracked. Further names are not tracked at all, so they never raise
 * `repeat`. */
export const MAX_NAMES = 500;
const FREEZE_WINDOW_MINUTES = 60;

/** A subject that meets its whole rule in this minute. */
export interface Met {
  readonly subject: RunawaySubject;
  readonly since: number;
  readonly value: number;
  readonly limit: number;
  readonly memoryValue?: RunawayWarning['memoryValue'];
}

export interface Minute {
  readonly met: ReadonlyMap<string, Met>;
  /** Whether this minute alone was still at the subject's limit; what decides that it is over. */
  atLimit(subject: RunawaySubject): boolean;
}

/** The minute with what was judged from readings rather than counted: memory and storage. */
export function withHeld({ minute, held }: { minute: Minute; held: ReadonlyMap<string, Met> }): Minute {
  if (held.size === 0) return minute;
  return {
    met: new Map([...minute.met, ...held]),
    atLimit: subject => held.has(subjectKey(subject)) || minute.atLimit(subject),
  };
}

interface Name {
  calls: number;
  /** Calls a second in the latest minute. */
  rate: number;
  /** The rates of the unbroken run of minutes at the floor or above, newest last. */
  run: number[];
  /** The minutes below the floor give the name's usual rate, so a loop never raises its own. */
  belowSum: number;
  aboveMinutes: number;
}

export function subjectKey(subject: RunawaySubject): string {
  return JSON.stringify([subject.cause, 'kind' in subject ? subject.kind : '', 'name' in subject ? subject.name : '']);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function keepLast(values: unknown[], length: number): void {
  if (values.length > length) values.splice(0, values.length - length);
}

/** Judges one name's minute. `minutes` counts the minutes measured, this one included. */
function repeating(name: Name, { seconds, minutes, settings }: { seconds: number; minutes: number; settings: RunawaySettings }): number | undefined {
  name.rate = name.calls / seconds;
  name.calls = 0;
  if (name.rate >= settings.repeatPerSecond) {
    name.aboveMinutes++;
    name.run.push(name.rate);
    keepLast(name.run, settings.repeatMinutes);
  } else {
    name.belowSum += name.rate;
    name.run = [];
  }
  if (name.run.length < settings.repeatMinutes) return undefined;
  const usual = minutes > name.aboveMinutes ? name.belowSum / (minutes - name.aboveMinutes) : 0;
  const lowest = Math.min(...name.run);
  const flat = lowest >= settings.repeatEvenness * Math.max(...name.run);
  return flat && lowest >= settings.repeatTimesUsual * usual ? sum(name.run) / name.run.length : undefined;
}

export function createRunawayMeters() {
  const kinds = new Map<RunawayCallKind, Map<string, Name>>();
  let minutes = 0;
  /** `null` is a minute with no reading, which is not a busy one. */
  let cpu: (number | null)[] = [];
  let freezes: number[] = [];
  let frozen = 0;

  function measureCalls(met: Map<string, Met>, { at, seconds, settings }: { at: number; seconds: number; settings: RunawaySettings }): void {
    for (const [kind, names] of kinds) {
      for (const [name, state] of names) {
        const value = repeating(state, { seconds, minutes, settings });
        if (value === undefined || settings.expected.includes(name)) continue;
        const subject = { cause: 'repeat', kind, name } as const;
        met.set(subjectKey(subject), { subject, value, limit: settings.repeatPerSecond, since: at - settings.repeatMinutes * MINUTE_MS });
      }
    }
  }
  function measureCpu(met: Map<string, Met>, { at, settings }: { at: number; settings: RunawaySettings }): void {
    const busy = cpu.filter((cores): cores is number => cores !== null && cores >= settings.cpuCores);
    if (busy.length < settings.cpuMinutes) return;
    const first = cpu.findIndex(cores => cores !== null && cores >= settings.cpuCores);
    const subject = { cause: 'cpu' } as const;
    met.set(subjectKey(subject), { subject, value: sum(busy) / busy.length, limit: settings.cpuCores, since: at - (cpu.length - first) * MINUTE_MS });
  }
  function measureFreezes(met: Map<string, Met>, { at, settings }: { at: number; settings: RunawaySettings }): void {
    const value = sum(freezes);
    if (value < settings.freezesPerHour) return;
    const first = freezes.findIndex(count => count > 0);
    const subject = { cause: 'freezes' } as const;
    met.set(subjectKey(subject), { subject, value, limit: settings.freezesPerHour, since: at - (freezes.length - first) * MINUTE_MS });
  }

  return {
    /** On the call path: two lookups and an add once a name has been seen. */
    count({ kind, name, calls }: { kind: RunawayCallKind; name: string; calls: number }): void {
      if (!(calls > 0 && calls < Infinity)) return;
      let names = kinds.get(kind);
      if (names === undefined) kinds.set(kind, names = new Map());
      const state = names.get(name);
      if (state !== undefined) state.calls += calls;
      else if (names.size < MAX_NAMES) names.set(name, { calls, rate: 0, run: [], belowSum: 0, aboveMinutes: 0 });
    },
    freeze(): void { frozen++; },
    /** Closes the minute that took `seconds` and ends at `at`. */
    minute({ at, seconds, cpuCores, settings }: { at: number; seconds: number; cpuCores: number | null; settings: RunawaySettings }): Minute {
      minutes++;
      cpu.push(cpuCores);
      keepLast(cpu, settings.cpuWindowMinutes);
      freezes.push(frozen);
      keepLast(freezes, FREEZE_WINDOW_MINUTES);
      frozen = 0;
      const met = new Map<string, Met>();
      measureCalls(met, { at, seconds, settings });
      measureCpu(met, { at, settings });
      measureFreezes(met, { at, settings });
      return {
        met,
        atLimit(subject): boolean {
          if (subject.cause === 'repeat') {
            const state = kinds.get(subject.kind)?.get(subject.name);
            return !settings.expected.includes(subject.name) && (state?.rate ?? 0) >= settings.repeatPerSecond;
          }
          if (subject.cause === 'cpu') return (cpu.at(-1) ?? 0) >= settings.cpuCores;
          return subject.cause === 'freezes' && sum(freezes) >= settings.freezesPerHour;
        },
      };
    },
    /** Forgets the windows after the process stopped for a while. Each name's usual rate is kept. */
    clear(): void {
      for (const names of kinds.values()) {
        for (const state of names.values()) { state.calls = 0; state.run = []; }
      }
      cpu = [];
      freezes = [];
      frozen = 0;
    },
  };
}
