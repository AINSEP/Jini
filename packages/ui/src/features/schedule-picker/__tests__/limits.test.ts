import { describe, expect, it, vi } from 'vitest';
import { CRON_SEARCH_DAYS, cronPreview, nextRunsForRule, parseCronExpression } from '../cron.js';
import { buildScheduleValue, defaultScheduleEditorState, scheduleEditorStateFromValue } from '../rules.js';

const expression = '* * * * *';
const ruleInput = () => ({
  rule: parseCronExpression(expression), timezone: 'UTC', now: new Date('2026-01-01T00:00:00Z'),
});

describe('schedule preview limits', () => {
  it('accepts zero and the inclusive upper bounds', () => {
    expect(nextRunsForRule({ ...ruleInput(), count: 0 }, { searchDays: 0 })).toEqual([]);
    const runs = nextRunsForRule({ ...ruleInput(), count: 100 }, { searchDays: CRON_SEARCH_DAYS });
    expect(runs).toHaveLength(100);
    expect(runs.at(-1)?.toISOString()).toBe('2026-01-01T01:40:00.000Z');
    expect(nextRunsForRule({ ...ruleInput(), count: 1 }, { searchDays: 0 })[0]?.toISOString()).toBe('2026-01-01T00:01:00.000Z');
  });

  it.each([-1, 101, 0.5, NaN, Infinity, -Infinity])('rejects count %s before scheduling', (count) => {
    const input = ruleInput();
    const readClock = vi.spyOn(input.now, 'getTime').mockImplementation(() => { throw new Error('unexpected clock read'); });
    expect(() => nextRunsForRule({ ...input, count })).toThrow(expect.objectContaining({
      code: 'ROUTINE_CRON_PREVIEW_COUNT_INVALID',
      message: `ROUTINE_CRON_PREVIEW_COUNT_INVALID: Cron preview count must be an integer from 0 to 100; got ${count}`,
    }));
    expect(readClock).not.toHaveBeenCalled();
  });

  it.each([-1, CRON_SEARCH_DAYS + 1, 0.5, NaN, Infinity, -Infinity])('rejects searchDays %s before scheduling', (searchDays) => {
    const input = ruleInput();
    const readClock = vi.spyOn(input.now, 'getTime').mockImplementation(() => { throw new Error('unexpected clock read'); });
    expect(() => nextRunsForRule({ ...input, count: 0 }, { searchDays })).toThrow(expect.objectContaining({
      code: 'ROUTINE_CRON_SEARCH_DAYS_INVALID',
      message: `ROUTINE_CRON_SEARCH_DAYS_INVALID: Cron searchDays must be an integer from 0 to ${CRON_SEARCH_DAYS}; got ${searchDays}`,
    }));
    expect(readClock).not.toHaveBeenCalled();
  });

  it('reports a coded count refusal in the preview result', () => {
    expect(cronPreview({ expression, timezone: 'UTC', now: ruleInput().now, count: 101 })).toEqual({
      error: 'ROUTINE_CRON_PREVIEW_COUNT_INVALID: Cron preview count must be an integer from 0 to 100; got 101',
      runs: [],
    });
  });
});

describe('cron expression limits', () => {
  it('commits the parser expression with outer whitespace removed', () => {
    const base = defaultScheduleEditorState({ timezone: 'UTC' });
    const value = { kind: 'cron', timezone: 'UTC', expression: '   0  9 * * *  ' } as const;
    expect(buildScheduleValue(scheduleEditorStateFromValue({ value, base }))).toEqual({
      kind: 'cron', timezone: 'UTC', expression: '0  9 * * *',
    });
  });

  it('reports an oversized expression with the picker error code', () => {
    expect(() => parseCronExpression(expression.padEnd(1025))).toThrow(expect.objectContaining({
      code: 'CRON_INVALID', message: 'CRON_INVALID: a raw cron expression must be at most 1024 characters; this one has 1025',
    }));
  });
});
