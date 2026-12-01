import { expect, it } from 'vitest';
import { ChatStoreError } from '../store/errors.js';

it.each([
  ['invalid-input', 'Invalid chat store input.'],
  ['invalid-cursor', 'Invalid chat page cursor.'],
  ['conflict', 'Chat store conflict.'],
  ['unavailable', 'Chat store unavailable.'],
] as const)('preserves the %s error and opaque public message with object arguments', (code, message) => {
  const cause = new Error('private driver detail');
  const error = new ChatStoreError({ code }, { cause });
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe('ChatStoreError');
  expect(error.code).toBe(code);
  expect(error.message).toBe(message);
  expect(error.cause).toBe(cause);
});
