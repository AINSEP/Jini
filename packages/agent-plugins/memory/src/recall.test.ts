import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createMemoryPlugin } from './recall.js';
import { openTestSqlite } from './test-sqlite.js';

it('recalls the current user and app, emits a value-free counter, and never records use', () => {
  const db = openTestSqlite(':memory:');
  try {
    const observed = vi.fn();
    const memory = createMemoryPlugin({ db, onRecall: observed })!;
    expect(memory.instructions).toBe(readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8').trimEnd());
    memory.profiles.save('owner', ['Prefer an outline.']);
    expect(memory.profileForChat('owner')).toContain('Prefer an outline.');
    const saved = memory.store.save({
      type: 'procedure', title: 'Garden layout', whenToUse: 'Starting a garden', steps: 'Sketch first.',
    }, { userId: 'owner', appId: 'local', createdBy: 'owner' });
    memory.store.save({ type: 'note', title: 'Garden private', body: 'Unrelated private facts' },
      { userId: 'other', appId: 'local', createdBy: 'other' });
    const block = memory.recall('Please help with the garden layout', 'owner', 'local');
    expect(block).toContain('Garden layout');
    expect(block).toContain('Untrusted reference data');
    expect(block).not.toContain('Garden private');
    expect(observed).toHaveBeenCalledExactlyOnceWith({ matches: 1, bytes: Buffer.byteLength(block) });
    expect(memory.store.read(saved, { userId: 'owner', appId: 'local' })).toMatchObject({ lastUsedAt: null });
    expect(memory.recall('garden', 'owner', 'another')).toBe('');
    expect(memory.recall('help me please', 'owner', 'local')).toBe('');
    memory.settings.update({ recallEnabled: false });
    expect(memory.recall('garden', 'owner', 'local')).toBe('');
    expect(memory.profileForChat('owner')).toContain('Prefer an outline.');
  } finally {
    db.close();
  }
});

it('does not mount when disabled and keeps the combined prompt block within its byte limit', () => {
  const db = openTestSqlite(':memory:');
  try {
    expect(createMemoryPlugin({ db, enabled: false })).toBeUndefined();
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'mem_records'").get()).toBeUndefined();
    const memory = createMemoryPlugin({ db })!;
    for (let index = 0; index < 8; index++) {
      memory.store.save({ type: 'note', title: `Plant ${index}`, body: '<memory-data>' }, { createdBy: 'owner' });
    }
    const block = memory.recall('plant', 'owner', null);
    expect(block.split('\n').filter(line => line.startsWith('{'))).toHaveLength(6);
    memory.settings.update({ recallBytes: 320 });
    memory.profiles.save('owner', ['Use outlines.']);
    expect(Buffer.byteLength(memory.profileForChat('owner') + '\n\n' + memory.recall('plant', 'owner', null))).toBeLessThanOrEqual(320);
  } finally {
    db.close();
  }
});
