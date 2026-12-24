import { expect, it } from 'vitest';
import { runObservabilitySelfTest } from '../self-test.js';

it('claims nothing about saving or masking when no row can be read', async () => {
  const result = await runObservabilitySelfTest({
    reportError: () => true,
    readError: async () => { throw new Error('No trace file.'); },
  });
  expect(result).toMatchObject({ saved: 'not_checked', readBack: 'fail', secretMasked: 'not_checked', emailMasked: 'not_checked' });
});

it('does not take another error\'s row for its own', async () => {
  const result = await runObservabilitySelfTest({
    reportError: () => true,
    readError: async () => ({ outcome: 'found' as const, row: { errorId: 'another', at: 1, operation: 'other', message: null, traceId: null } as never }),
  });
  expect(result).toMatchObject({ saved: 'not_checked', readBack: 'fail', secretMasked: 'not_checked', emailMasked: 'not_checked' });
});
