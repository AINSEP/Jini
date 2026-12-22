import { expect, it } from 'vitest';
import { redactCardNumbers } from '../redaction.js';

it('masks only Luhn-valid card numbers', () => {
  expect(redactCardNumbers({ input: 'pay 4111 1111 1111 1111 ref 4111 1111 1111 1112 a@b.co' }))
    .toBe('pay [REDACTED:credit_card] ref 4111 1111 1111 1112 a@b.co');
});
