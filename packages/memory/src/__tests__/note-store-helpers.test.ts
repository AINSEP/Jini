import { isValidUpsertInput } from '../index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isValidUpsertInput } from '../index.js';
import { assertSafeSubdir } from '../note-subdir.js';
import { isValidUpsertInput } from '../index.js';
import { createNoteStore, type NoteChangeEvent, type NoteStore } from '../note-store.js';

const config = { validTypes: ['user'], defaultType: 'user' };

describe('note subdir validation', () => {
  it.each([42, '', 'x'.repeat(129)])('rejects invalid length/type: %j', subdir => {
    expect(() => assertSafeSubdir({ subdir: subdir as string }))
      .toThrow('invalid note store subdir: must be a non-empty string of at most 128 characters');
  });

  it.each(['notes', 'x'.repeat(128), '...', 'my-notes'])('accepts a safe segment: %j', subdir => {
    expect(() => assertSafeSubdir({ subdir })).not.toThrow();
  });

  it.each(['.', '..'])('rejects reserved segment: %j', subdir => {
    expect(() => assertSafeSubdir({ subdir }))
      .toThrow(`invalid note store subdir "${subdir}": must be a single path segment, not "." or ".."`);
  });

  it.each(['a/b', 'a\\b', 'a\0b', '/etc'])('rejects separators before Windows path checks: %j', subdir => {
    expect(() => assertSafeSubdir({ subdir }))
      .toThrow(`invalid note store subdir "${subdir}": must not contain path separators`);
  });

  it('rejects a Windows drive-relative segment with no separator', () => {
    expect(() => assertSafeSubdir({ subdir: 'C:foo' }))
      .toThrow('invalid note store subdir "C:foo": must be a single path segment');
  });
});

describe('upsert decisions at the store boundary', () => {
  let dataDir: string;
  let store: NoteStore;
  let events: NoteChangeEvent[];

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'jini-upsert-'));
    store = createNoteStore(config, { now: () => 123 });
    events = [];
    store.events.on('change', event => events.push(event));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it('accepts a recognized type and non-empty name', async () => {
    expect(await store.upsertEntry({ dataDir, input: { name: 'Role', type: 'user' } }))
      .toMatchObject({ id: 'user_role', name: 'Role', type: 'user' });
  });

  it.each([{ name: '', type: 'user' }, { name: 'Role', type: 'bogus' }])('rejects invalid input before writing: %j', async input => {
    await expect(store.upsertEntry({ dataDir, input })).rejects.toThrow('note entry requires `name` and a valid `type`');
    expect(await store.listEntries({ dataDir })).toEqual([]);
    expect(events).toEqual([]);
  });

  it('uses a valid caller-supplied id', async () => {
    const entry = await store.upsertEntry({ dataDir, input: { id: 'user_custom', type: 'user', name: 'Custom' } });
    expect(entry.id).toBe('user_custom');
  });

  it.each([{}, { id: '' }, { id: 'Not Valid!' }])('derives an id for an absent or malformed caller id: %j', async id => {
    const entry = await store.upsertEntry({ dataDir, input: { ...id, type: 'user', name: 'Role' } });
    expect(entry.id).toBe('user_role');
  });

  it('emits the same payload with source omitted', async () => {
    await store.upsertEntry({ dataDir, input: { id: 'user_a', name: 'A', description: 'desc', type: 'user' } });
    expect(events).toEqual([{ kind: 'upsert', id: 'user_a', name: 'A', description: 'desc', type: 'user', at: 123 }]);
    expect('source' in events[0]!).toBe(false);
  });

  it('omits an explicitly undefined source at runtime', async () => {
    await store.upsertEntry({ dataDir, input: { name: 'A', type: 'user' } }, { source: undefined } as unknown as { source?: string });
    expect(events).toHaveLength(1);
    expect('source' in events[0]!).toBe(false);
  });

  it('announces the supplied source only after both files are committed', async () => {
    const snapshots: Promise<unknown>[] = [];
    store.events.on('change', () => snapshots.push(Promise.all([
      store.readEntry({ dataDir, id: 'user_a' }), store.readIndex({ dataDir }),
    ])));
    await store.upsertEntry({ dataDir, input: { name: 'A', type: 'user' } }, { source: 'heuristic' });
    expect(events).toEqual([{ kind: 'upsert', id: 'user_a', name: 'A', description: '', type: 'user', source: 'heuristic', at: 123 }]);
    expect(snapshots).toHaveLength(1);
    expect(await snapshots[0]).toEqual([expect.objectContaining({ id: 'user_a' }), expect.stringContaining('- [A](user_a.md)')]);
  });
});

describe('isValidUpsertInput', () => {
  const isType = ({ type }: { type: unknown }): boolean => type === 'user';

  it('is true when name is non-empty and type is recognized', () => {
    expect(isValidUpsertInput({ ...{ name: 'Role', type: 'user' }, ...{ isType } })).toBe(true);
  });

  it('is false when name is empty', () => {
    expect(isValidUpsertInput({ ...{ name: '', type: 'user' }, ...{ isType } })).toBe(false);
  });

  it('is false when type is not recognized', () => {
    expect(isValidUpsertInput({ ...{ name: 'Role', type: 'bogus' }, ...{ isType } })).toBe(false);
  });
});
