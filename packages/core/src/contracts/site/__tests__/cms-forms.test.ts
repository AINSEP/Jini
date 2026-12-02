import { expect, test } from 'vitest';
import { FORM_DELIVERY_LEDGER_CODES } from '../cms-forms.js';

test('allows exactly the public delivery failure vocabulary into the ledger', () => {
  expect(FORM_DELIVERY_LEDGER_CODES).toEqual([
    'authorization-required', 'rate-limited', 'configuration-invalid', 'mapping-invalid',
    'resource-not-granted', 'destination-limit', 'outcome-unknown', 'adapter-unavailable',
    'delivery-failed',
  ]);
});
