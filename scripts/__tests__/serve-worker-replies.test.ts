import { expect, it } from 'vitest';

let served = false;

it('queues event-loop work and returns without waiting for it', () => {
  setImmediate(() => { served = true; });
  expect(served).toBe(false);
});

it('starts only after the work queued by the previous test was served', () => {
  expect(served).toBe(true);
});
