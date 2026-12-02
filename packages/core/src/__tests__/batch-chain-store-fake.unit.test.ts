import { describe, expect, it } from 'vitest';
import { fakeVersionedStore } from './batch-chain-store-fake.js';

describe('versioned store used by batch-chain tests', () => {
  it('reports committed and foreign versions without taking another preparation read', () => {
    const store = fakeVersionedStore({ 'a.css': 'a', 'b.css': 'b' });
    expect(store.read({ key: 'a.css' })).toBe(0);
    expect(store.version({ key: 'a.css' })).toBe(0);
    expect(store.write({ key: 'a.css', pinned: 0, append: '1' })).toBe(1);
    expect(store.version({ key: 'a.css' })).toBe(1);
    store.foreignWrite({ key: 'a.css', append: 'F' });
    expect(store.version({ key: 'a.css' })).toBe(2);
    expect(store.bytes({ key: 'a.css' })).toBe('a1F');
    expect(store.version({ key: 'b.css' })).toBe(0);
    expect(store.bytes({ key: 'b.css' })).toBe('b');
    expect(store.readCount()).toBe(1);
  });

  it('keeps the version on a byte-identical write but still rejects a stale pin', () => {
    const store = fakeVersionedStore({ 'a.css': 'original' });
    store.foreignWrite({ key: 'a.css', append: 'F' });
    expect(store.write({ key: 'a.css', pinned: 1, append: '' })).toBe(1);
    expect(() => store.write({ key: 'a.css', pinned: 0, append: '' })).toThrow(
      new Error('This file changed after it was read. Read it again and retry; this change was not applied.'),
    );
    expect(store.version({ key: 'a.css' })).toBe(1);
    expect(store.bytes({ key: 'a.css' })).toBe('originalF');
  });

  it.each(['read', 'write', 'foreignWrite', 'bytes', 'version'] as const)(
    '%s refuses an unknown file without changing the other files', (operation) => {
      const store = fakeVersionedStore({ 'a.css': 'original' });
      expect(() => store[operation]({ key: 'missing.css', pinned: 0, append: 'bad' })).toThrow(
        new Error('No fake file missing.css'),
      );
      expect(store.bytes({ key: 'a.css' })).toBe('original');
      expect(store.version({ key: 'a.css' })).toBe(0);
    },
  );
});
