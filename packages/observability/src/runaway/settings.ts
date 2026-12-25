/** @file The limits of the runaway watch: their defaults and what a change may set them to. */
import type { RunawaySettings } from '@jini-ai/core/contracts/observability-module';

export const DEFAULT_RUNAWAY_SETTINGS: RunawaySettings = Object.freeze({
  enabled: true,
  repeatPerSecond: 3,
  repeatMinutes: 15,
  repeatEvenness: 0.7,
  repeatTimesUsual: 5,
  expected: Object.freeze([]),
  cpuCores: 0.7,
  cpuMinutes: 13,
  cpuWindowMinutes: 15,
  freezesPerHour: 20,
  memoryGrowthMb: 300,
  memoryLimitMb: 2000,
  storageHourlyMb: 5,
  storageJumpMb: 100,
  interruptAfterMinutes: 30,
});

/** A setting that cannot be used. The settings in force stay as they were. */
export class InvalidRunawaySetting extends RangeError {
  readonly code = 'observability_invalid_runaway_setting';
  readonly setting: string;
  readonly value: unknown;
  readonly allowed: string;
  constructor({ setting, value, allowed }: { setting: string; value: unknown; allowed: string }) {
    super(`Runaway setting ${setting} is ${String(value)}. Allowed: ${allowed}.`);
    this.setting = setting;
    this.value = value;
    this.allowed = allowed;
  }
}

/** A day of minutes, so that a window cannot grow without end. */
const LONGEST_MINUTES = 1_440;

type NumberSetting = Exclude<keyof RunawaySettings, 'enabled' | 'expected'>;
interface Range { readonly allowed: string; readonly accepts: (value: number, settings: RunawaySettings) => boolean }

const aboveZero: Range = { allowed: 'a number above 0', accepts: value => value > 0 };

function wholeMinutes(from: number): Range {
  return {
    allowed: `a whole number from ${from} to ${LONGEST_MINUTES}`,
    accepts: value => Number.isInteger(value) && value >= from && value <= LONGEST_MINUTES,
  };
}

const RANGES: Readonly<Record<NumberSetting, Range>> = {
  repeatPerSecond: aboveZero,
  repeatMinutes: wholeMinutes(1),
  repeatEvenness: { allowed: 'a number from 0 to 1', accepts: value => value >= 0 && value <= 1 },
  repeatTimesUsual: { allowed: 'a number of 0 or more', accepts: value => value >= 0 },
  cpuCores: aboveZero,
  cpuWindowMinutes: wholeMinutes(1),
  cpuMinutes: {
    allowed: 'a whole number from 1 to cpuWindowMinutes',
    accepts: (value, { cpuWindowMinutes }) => Number.isInteger(value) && value >= 1 && value <= cpuWindowMinutes,
  },
  freezesPerHour: { allowed: 'a whole number of 1 or more', accepts: value => Number.isInteger(value) && value >= 1 },
  memoryGrowthMb: aboveZero,
  memoryLimitMb: aboveZero,
  storageHourlyMb: aboveZero,
  storageJumpMb: aboveZero,
  interruptAfterMinutes: wholeMinutes(0),
};

/**
 * `current` with `changes` applied. Keys that are not settings are ignored.
 * @throws {InvalidRunawaySetting} A value is outside its range; nothing is applied.
 */
export function changedRunawaySettings(current: RunawaySettings, changes: Partial<RunawaySettings>): RunawaySettings {
  const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  const next: RunawaySettings = { ...current, ...given };
  for (const [name, range] of Object.entries(RANGES)) {
    const value = next[name as NumberSetting];
    if (!Number.isFinite(value) || !range.accepts(value, next)) {
      throw new InvalidRunawaySetting({ setting: name, value, allowed: range.allowed });
    }
  }
  if (typeof next.enabled !== 'boolean') {
    throw new InvalidRunawaySetting({ setting: 'enabled', value: next.enabled, allowed: 'true or false' });
  }
  const expected: unknown = next.expected;
  if (!Array.isArray(expected) || expected.some((name: unknown) => typeof name !== 'string')) {
    throw new InvalidRunawaySetting({ setting: 'expected', value: expected, allowed: 'a list of names' });
  }
  return { ...next, expected: [...next.expected] };
}
