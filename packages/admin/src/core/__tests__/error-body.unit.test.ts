import { expect, it } from 'vitest';
import { readAdminErrorBody } from '../transport/error-body.js';

it.each([
  { code: 'CONFLICT', message: 'That name is taken.', errorId: 'incident-1' },
  { error: 'That name is taken.', code: 'CONFLICT', errorId: 'incident-1' },
  { error: { code: 'CONFLICT', message: 'That name is taken.', details: { errorId: 'incident-1' } } },
])('reads the words, code and error id of %j', (body) => {
  expect(readAdminErrorBody(body)).toMatchObject({ message: 'That name is taken.', code: 'CONFLICT', errorId: 'incident-1' });
});

it('leaves the message absent when the body gives none', () => {
  expect(readAdminErrorBody({}).message).toBeUndefined();
});
