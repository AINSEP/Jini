import { AdminApiError } from '@jini-ai/core/admin-runtime';
import { expect, it } from 'vitest';
import { credentialFailureText, KEY_IN_USE_MESSAGE } from '../credential-failure.js';

it('says what to do about a key in use instead of showing the bare code', () => {
  const error = new AdminApiError({ message: 'KEY_IN_USE', status: 409 }, { body: { error: 'KEY_IN_USE' } });
  const text = credentialFailureText({ error, fallback: 'Unable to update credential', secrets: [] }, { describeError: () => 'KEY_IN_USE' });
  expect(text).toBe(KEY_IN_USE_MESSAGE);
});
