import { describe, expect, it } from 'vitest';
import { reportedPromptActivity } from '../session-results.js';

describe('reportedPromptActivity', () => {
  it('recognizes positive numeric output tokens or either raw event flag', () => {
    expect(reportedPromptActivity(1, false, false)).toBe(true);
    expect(reportedPromptActivity(undefined, true, false)).toBe(true);
    expect(reportedPromptActivity(undefined, false, true)).toBe(true);
  });

  it('rejects missing, nonnumeric, and nonpositive token counts without raw events', () => {
    for (const tokens of [undefined, '1', NaN, 0, -1]) {
      expect(reportedPromptActivity(tokens, false, false)).toBe(false);
    }
  });
});
