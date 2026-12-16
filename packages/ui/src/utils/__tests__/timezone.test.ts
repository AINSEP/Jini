import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dateTimeLocalToInstant,
  dateTimeLocalValue,
  detectLocalTimezone,
  listSupportedTimezones,
  partsInTimezone,
  timezoneOffsetMinutes,
  tzCityLabel,
  wallTimeToInstant,
} from '../timezone.js';

type IntlWithSupportedValuesOf = { supportedValuesOf?: ((key: string) => string[]) | undefined };

function asIntlWithSupportedValuesOf(): IntlWithSupportedValuesOf {
  return Intl as unknown as IntlWithSupportedValuesOf;
}

describe('detectLocalTimezone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the resolved Intl timezone', () => {
    expect(detectLocalTimezone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('falls back to UTC when Intl.DateTimeFormat throws', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(detectLocalTimezone()).toBe('UTC');
  });

  it('falls back to UTC when resolvedOptions().timeZone is empty', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
      () => ({ resolvedOptions: () => ({ timeZone: '' }) }) as unknown as Intl.DateTimeFormat,
    );
    expect(detectLocalTimezone()).toBe('UTC');
  });
});

describe('listSupportedTimezones', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a non-empty list including UTC on a runtime that supports supportedValuesOf', () => {
    const list = listSupportedTimezones();
    expect(list.length).toBeGreaterThan(0);
    expect(list).toContain('UTC');
  });

  it('adds UTC when the runtime list omits it', () => {
    const intl = asIntlWithSupportedValuesOf();
    const original = intl.supportedValuesOf;
    intl.supportedValuesOf = () => ['Asia/Tokyo', 'Europe/London'];
    try {
      const list = listSupportedTimezones();
      expect(list[0]).toBe('UTC');
      expect(list).toContain('Asia/Tokyo');
    } finally {
      intl.supportedValuesOf = original;
    }
  });

  it('returns the runtime list unchanged when it already includes UTC', () => {
    const intl = asIntlWithSupportedValuesOf();
    const original = intl.supportedValuesOf;
    intl.supportedValuesOf = () => ['UTC', 'Asia/Tokyo'];
    try {
      expect(listSupportedTimezones()).toEqual(['UTC', 'Asia/Tokyo']);
    } finally {
      intl.supportedValuesOf = original;
    }
  });

  it('falls back to the static list when supportedValuesOf is missing', () => {
    const intl = asIntlWithSupportedValuesOf();
    const original = intl.supportedValuesOf;
    intl.supportedValuesOf = undefined;
    try {
      const list = listSupportedTimezones();
      expect(list).toContain('UTC');
      expect(list).toContain('America/Los_Angeles');
    } finally {
      intl.supportedValuesOf = original;
    }
  });

  it('falls back to the static list when supportedValuesOf throws', () => {
    const intl = asIntlWithSupportedValuesOf();
    const original = intl.supportedValuesOf;
    intl.supportedValuesOf = () => {
      throw new Error('boom');
    };
    try {
      const list = listSupportedTimezones();
      expect(list).toContain('UTC');
    } finally {
      intl.supportedValuesOf = original;
    }
  });

  it('falls back to the static list when supportedValuesOf returns an empty array', () => {
    const intl = asIntlWithSupportedValuesOf();
    const original = intl.supportedValuesOf;
    intl.supportedValuesOf = () => [];
    try {
      const list = listSupportedTimezones();
      expect(list).toContain('UTC');
      expect(list).toContain('America/Los_Angeles');
    } finally {
      intl.supportedValuesOf = original;
    }
  });
});

describe('tzCityLabel', () => {
  it('returns UTC unchanged', () => {
    expect(tzCityLabel({ timezone: 'UTC' })).toBe('UTC');
  });

  it('takes the last path segment and replaces underscores with spaces', () => {
    expect(tzCityLabel({ timezone: 'America/Los_Angeles' })).toBe('Los Angeles');
    expect(tzCityLabel({ timezone: 'Asia/Tokyo' })).toBe('Tokyo');
  });

  it('returns the whole string when there is no slash', () => {
    expect(tzCityLabel({ timezone: 'Zulu' })).toBe('Zulu');
  });
});

describe('partsInTimezone / timezoneOffsetMinutes', () => {
  it('reads the wall clock of an instant in a timezone', () => {
    const at = new Date('2026-01-15T14:30:45Z');
    expect(partsInTimezone({ timezone: 'UTC', at })).toEqual({ year: 2026, month: 1, day: 15, hour: 14, minute: 30, second: 45 });
    expect(partsInTimezone({ timezone: 'America/New_York', at })).toEqual({ year: 2026, month: 1, day: 15, hour: 9, minute: 30, second: 45 });
  });

  it('reports midnight as hour 0', () => {
    expect(partsInTimezone({ timezone: 'UTC', at: new Date('2026-01-15T00:00:00Z') }).hour).toBe(0);
  });

  it('reports the offset east of UTC, negative to the west', () => {
    const at = new Date('2026-01-15T12:00:00Z');
    expect(timezoneOffsetMinutes({ timezone: 'UTC', at })).toBe(0);
    expect(timezoneOffsetMinutes({ timezone: 'Asia/Tokyo', at })).toBe(540);
    expect(timezoneOffsetMinutes({ timezone: 'America/New_York', at })).toBe(-300);
  });

  it('follows a DST change', () => {
    expect(timezoneOffsetMinutes({ timezone: 'America/New_York', at: new Date('2026-07-15T12:00:00Z') })).toBe(-240);
  });

  it('throws Intl\'s RangeError for an unknown timezone', () => {
    expect(() => partsInTimezone({ timezone: 'Mars/Base', at: new Date() })).toThrow(RangeError);
  });
});

describe('wallTimeToInstant', () => {
  it('maps a wall time back to its instant', () => {
    expect(wallTimeToInstant({ timezone: 'UTC', year: 2026, month: 1, day: 15, hour: 9, minute: 30 }).toISOString())
      .toBe('2026-01-15T09:30:00.000Z');
    expect(wallTimeToInstant({ timezone: 'Asia/Tokyo', year: 2026, month: 1, day: 15, hour: 9, minute: 30 }).toISOString())
      .toBe('2026-01-15T00:30:00.000Z');
  });

  it('resolves a wall time inside a spring-forward gap to the shifted instant', () => {
    // 02:30 does not exist in New York on 2026-03-08; the post-gap offset puts it at 03:30 EDT.
    expect(wallTimeToInstant({ timezone: 'America/New_York', year: 2026, month: 3, day: 8, hour: 2, minute: 30 }).toISOString())
      .toBe('2026-03-08T07:30:00.000Z');
  });

  it('takes the first occurrence of a repeated fall-back wall time', () => {
    // 01:30 happens twice in New York on 2026-11-01; the first is EDT (05:30Z).
    expect(wallTimeToInstant({ timezone: 'America/New_York', year: 2026, month: 11, day: 1, hour: 1, minute: 30 }).toISOString())
      .toBe('2026-11-01T05:30:00.000Z');
  });
});

describe('dateTimeLocalValue / dateTimeLocalToInstant', () => {
  it('formats an instant as a datetime-local text in the timezone', () => {
    const at = Date.parse('2026-01-15T14:30:00Z');
    expect(dateTimeLocalValue({ timezone: 'UTC', at })).toBe('2026-01-15T14:30');
    expect(dateTimeLocalValue({ timezone: 'America/New_York', at })).toBe('2026-01-15T09:30');
  });

  it('pads every field', () => {
    expect(dateTimeLocalValue({ timezone: 'UTC', at: Date.parse('2026-02-03T04:05:00Z') })).toBe('2026-02-03T04:05');
  });

  it('round-trips a datetime-local text through the timezone', () => {
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '2026-01-15T09:30' })).toBe(Date.parse('2026-01-15T09:30:00Z'));
    expect(dateTimeLocalToInstant({ timezone: 'Asia/Tokyo', value: '2026-01-15T09:30' })).toBe(Date.parse('2026-01-15T00:30:00Z'));
  });

  it('returns null for text that is not a real date-time', () => {
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '' })).toBeNull();
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '2026-01-15T09:30:00' })).toBeNull();
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '2026-13-01T09:30' })).toBeNull();
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '2026-02-30T09:30' })).toBeNull();
    expect(dateTimeLocalToInstant({ timezone: 'UTC', value: '2026-01-15T24:00' })).toBeNull();
  });
});
