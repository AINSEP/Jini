import { expect, it } from 'vitest';
import { singleTraceSelector } from '../trace-selector.js';

it('requires one nonempty trace, run, or incident selector', () => {
  for (const selector of [{ traceId: 'trace' }, { runId: 'run' }, { incidentId: 'incident' }]) {
    expect(singleTraceSelector([selector])).toBe(selector);
  }
  expect(singleTraceSelector([])).toBeUndefined();
  expect(singleTraceSelector([{ traceId: '' }])).toBeUndefined();
  expect(singleTraceSelector([{ runId: 'run' }, { incidentId: 'incident' }])).toBeUndefined();
});
