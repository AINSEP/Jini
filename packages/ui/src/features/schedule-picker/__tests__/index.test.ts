// Smoke test for the feature's public barrel: proves every advertised export
// actually resolves through `index.js` (not just through each source file
// directly, which every other test in this directory exercises).
import { describe, expect, it } from 'vitest';
import * as SchedulePickerFeature from '../index.js';

describe('schedule-picker index barrel', () => {
  it('re-exports the bound picker and hook', () => {
    const runtimeExports = [
      'useRecurringSchedulePicker',
      'RecurringSchedulePicker',
    ] as const;

    for (const name of runtimeExports) {
      expect(SchedulePickerFeature[name], `expected index.js to export ${name}`).toBeDefined();
    }
  });
});
