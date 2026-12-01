import { expect, test, vi } from 'vitest';
import { fetchTextWithTimeout } from '../fetch-with-timeout.js';

/** Exercise body guards through the production timeout scope with an injected response. */
function readTimedText(
  { response }: { response: Response },
  options: import("@jini-ai/core/net").TextReadOptions = {},
): Promise<string> {
  return fetchTextWithTimeout({ url: "https://example.test", timeoutMs: 5000 }, { ...options, fetch: async () => response })
    .then(({ text }) => text);
}

test.each(['throw', 'reject'] as const)('reader cancellation may %s without replacing a source failure', async mode => {
  const failure = new Error('source failed');
  const cancel = vi.fn(() => {
    if (mode === 'throw') throw new Error('cancel failed');
    return Promise.reject(new Error('cancel failed'));
  });
  const releaseLock = vi.fn();
  const reader = { read: async () => { throw failure; }, cancel, releaseLock };
  const response = { body: { getReader: () => reader } } as unknown as Response;
  await expect(readTimedText({ response }, { strictUtf8: true })).rejects.toBe(failure);
  expect(cancel).toHaveBeenCalledWith(failure);
  expect(releaseLock).toHaveBeenCalledTimes(1);
});

test('a lock-release fault after successful decoding remains observable', async () => {
  const failure = new Error('release failed');
  const cancel = vi.fn(async () => {});
  const reader = { read: async () => ({ done: true }), cancel, releaseLock: () => { throw failure; } };
  const response = { body: { getReader: () => reader } } as unknown as Response;
  await expect(readTimedText({ response }, { maxResponseBytes: 1 })).rejects.toBe(failure);
  expect(cancel).not.toHaveBeenCalled();
});

test('an empty response still validates its cap before returning', async () => {
  await expect(readTimedText({ response: new Response(null) }, { maxResponseBytes: 0 })).resolves.toBe('');
  await expect(readTimedText({ response: new Response(null) }, { maxResponseBytes: -1 })).rejects.toThrow(RangeError);
});
