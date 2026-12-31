import { expect, it } from 'vitest';
import { TIMING_TABS } from '../speed-rules.js';

it('lists recorded jobs without web routing operations', () => {
  expect(TIMING_TABS.find(tab => tab.id === 'jobs')?.kinds).toEqual(['job']);
});
