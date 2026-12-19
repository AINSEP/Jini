import { expect, it } from 'vitest';
import { assertSafeCliImageAncestor, snapshotCliImageBytes } from '../cli-attachments.js';

it('copies just the Buffer view, including when the bytes exactly fill both budgets', () => {
  const bytes = Buffer.from([1, 2, 3, 4]).subarray(1, 3);
  const snapshot = snapshotCliImageBytes({ bytes, maxBytes: 2, remaining: 2 });
  bytes.fill(0);
  expect(snapshot).toEqual(Uint8Array.of(2, 3));
});

it.each([new Uint8Array(), [1, 2] as unknown as Uint8Array])('rejects invalid input bytes %#', bytes => {
  expect(() => snapshotCliImageBytes({ bytes, maxBytes: 2, remaining: 2 }))
    .toThrow(new TypeError('Invalid CLI image bytes'));
});

it.each([
  { maxBytes: 1, remaining: 2, message: 'CLI image file byte limit exceeded' },
  { maxBytes: 2, remaining: 1, message: 'CLI image total byte limit exceeded' },
])('rejects a view that exceeds a budget before copying it', ({ maxBytes, remaining, message }) => {
  expect(() => snapshotCliImageBytes({ bytes: Uint8Array.of(1, 2), maxBytes, remaining }))
    .toThrow(new RangeError(message));
});

it.each([{ maxBytes: 1, remaining: 2 }, { maxBytes: 2, remaining: 1 }])(
  'checks the copied bytes against both budgets even when the view shadows its length',
  ({ maxBytes, remaining }) => {
    const bytes = Object.defineProperty(Uint8Array.of(1, 2), 'byteLength', { value: 1 });
    expect(() => snapshotCliImageBytes({ bytes, maxBytes, remaining }))
      .toThrow(new RangeError('CLI image byte limit exceeded'));
  },
);

it.each([
  { parent: '/root-owned', owner: 0, mode: 0o755, uid: 1000 },
  { parent: '/host-owned', owner: 1000, mode: 0o755, uid: 1000 },
  { parent: '/shared-sticky', owner: 1000, mode: 0o1777, uid: 1000 },
  { parent: '/', owner: 2000, mode: 0o755, uid: 1000 },
  { parent: '/host-checked-acl', owner: 2000, mode: 0o777, uid: undefined },
])('accepts a trusted directory at $parent', ({ parent, owner, mode, uid }) => {
  expect(() => assertSafeCliImageAncestor({
    parent, stat: { isDirectory: () => true, mode, uid: owner }, uid,
  })).not.toThrow();
});

it.each([
  { label: 'a non-directory even without POSIX ownership', directory: false, owner: 1000, mode: 0o755, uid: undefined },
  { label: 'an untrusted owner even on a sticky directory', directory: true, owner: 2000, mode: 0o1777, uid: 1000 },
  { label: 'a shared directory without a sticky bit', directory: true, owner: 1000, mode: 0o775, uid: 1000 },
])('rejects $label', ({ directory, owner, mode, uid }) => {
  expect(() => assertSafeCliImageAncestor({
    parent: '/ancestor', stat: { isDirectory: () => directory, mode, uid: owner }, uid,
  })).toThrow(new Error('Unsafe CLI image root ancestor'));
});
