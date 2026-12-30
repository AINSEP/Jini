import { expect, it } from 'vitest';
import { createStreamingRedactor, redactCardNumbers, redactValue } from '../redaction.js';

it('masks only Luhn-valid card numbers', () => {
  expect(redactCardNumbers({ input: 'pay 4111 1111 1111 1111 ref 4111 1111 1111 1112 a@b.co' }))
    .toBe('pay [REDACTED:credit_card] ref 4111 1111 1111 1112 a@b.co');
});

const uuid = '99509236-6604-4346-bfb9-1018cd24c66b';

it('preserves a whole UUID whose first groups happen to pass the card check', () => {
  expect(redactCardNumbers({ input: `id ${uuid}` })).toBe(`id ${uuid}`);
});

it.each(['4111 1111 1111 1111', '4111-1111-1111-1111'])('masks a card next to a UUID in either order: %s', (card) => {
  expect(redactCardNumbers({ input: `${uuid} ${card}` })).toBe(`${uuid} [REDACTED:credit_card]`);
  expect(redactCardNumbers({ input: `${card} ${uuid}` })).toBe(`[REDACTED:credit_card] ${uuid}`);
});

it.each([true, false])('applies the card-only policy to a split stream (lines=%s)', lines => {
  const stream = createStreamingRedactor({ redactPii: 'cards-only', lines });
  const first = stream.push('owner@example.test 4111 1111 ');
  const second = stream.push('1111 1111 +1 212 555 0123\n');
  expect(first + second + stream.flush()).toBe('owner@example.test [REDACTED:credit_card] +1 212 555 0123\n');
});

it('preserves digit-only identifiers carried as strings, including serialized large integers', () => {
  const options = { redactPii: 'cards-only' } as const;
  const receipt = '{"recordId":"4111111111111111003","card":"4111111111111111"}';
  expect(redactValue({ value: receipt }, options))
    .toBe('{"recordId":"4111111111111111003","card":"[REDACTED:credit_card]"}');
  expect(redactValue({ value: { recordId: 4111111111111111003n, card: '4111111111111111' } }, options))
    .toEqual({ recordId: '4111111111111111003', card: '[REDACTED:credit_card]' });
});
