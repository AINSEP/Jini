import { expect, it } from 'vitest';
import { runObservabilitySelfTest } from '../self-test.js';

it('claims nothing about saving or masking when no row can be read', async () => {
  const result = await runObservabilitySelfTest({
    reportError: () => true,
    readError: async () => { throw new Error('No trace file.'); },
  });
  expect(result).toMatchObject({ saved: 'not_checked', readBack: 'fail', secretMasked: 'not_checked', emailMasked: 'not_checked' });
});
