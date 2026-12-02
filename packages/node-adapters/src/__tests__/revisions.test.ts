import { expect, test } from 'vitest';
import { createNodeRevisionRuntime } from '../revisions.js';

// Exact compact UTF-8 bytes from the revision persistence contract, including a non-ASCII title.
const jsonText = '{"id":"p1","workspaceId":"ws","title":"Café","slug":"cafe","bodyJson":{"type":"doc","content":[]},"bodyFormat":"doc","bodyHtml":null,"status":"published","kind":"post","updatedAt":"2026-10-01T12:00:00.000Z","version":7}';

test('revision hashing keeps the exact persisted UTF-8 bytes without parsing or normalizing JSON', () => {
  const runtime = createNodeRevisionRuntime({ nowIso: () => 'host-time' });
  expect(runtime.hashJsonText(jsonText)).toBe('7cba7e85e6ced31f0687826260dd572d4749ed3386d7765f3c380011d41d2ba1');
  expect(runtime.hashJsonText('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  expect(runtime.hashJsonText(jsonText + ' ')).not.toBe(runtime.hashJsonText(jsonText));
});

test('the host clock stays live and the default ID is a native version 4 UUID', () => {
  let time = 'first';
  const runtime = createNodeRevisionRuntime({ nowIso: () => time });
  expect(runtime.nowIso()).toBe('first');
  time = 'second';
  expect(runtime.nowIso()).toBe('second');
  expect(runtime.newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('injected ID and hashing ports override native effects and preserve errors', () => {
  const failure = new Error('hash unavailable');
  const runtime = createNodeRevisionRuntime({ nowIso: () => 'host-time' }, {
    newId: () => 'host-id', hashJsonText: () => { throw failure; },
  });
  expect(runtime.newId()).toBe('host-id');
  expect(() => runtime.hashJsonText(jsonText)).toThrow(failure);
});
