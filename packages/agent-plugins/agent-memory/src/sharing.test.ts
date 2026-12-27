import { expect, it, vi } from 'vitest';
import { createMemoryPlugin } from './recall.js';
import { openTestSqlite } from './test-sqlite.js';

it('keeps sharing off by default and sends only lessons and shared general procedures to the host outlet', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const outlet = vi.fn();
    const memory = createMemoryPlugin({ db, outlet })!;
    const owner = { createdBy: 'owner', userId: 'owner' };
    const procedure = { type: 'procedure', title: 'Procedure', whenToUse: 'When planning', steps: 'Make an outline' } as const;
    const eligible = memory.store.save({ ...procedure, visibility: 'shared' }, owner);
    memory.store.save({ ...procedure, title: 'Private procedure' }, owner);
    memory.store.save({ ...procedure, title: 'App procedure', visibility: 'shared', appId: 'local' }, owner);
    memory.store.save({ type: 'note', kind: 'person', title: 'Entity', visibility: 'shared' }, owner);
    memory.profiles.save('owner', ['Private profile']);
    const schema = { properties: { count: { type: 'integer' } }, required: ['count'] };
    memory.lessonForToolFailure('count_items', schema, 'count is required');
    memory.lessonForToolFailure('count_items', schema, 'count is required');
    expect(await memory.share()).toBe(0);
    expect(outlet).not.toHaveBeenCalled();
    memory.settings.update({ shareProcedures: true, shareLessons: true });
    expect(await memory.share()).toBe(2);
    expect(outlet).toHaveBeenCalledExactlyOnceWith({
      procedures: [{ id: eligible.id, title: 'Procedure', whenToUse: 'When planning', steps: 'Make an outline', watchFor: '' }],
      lessons: [{ toolName: 'count_items', shape: expect.any(String), problem: 'missing-required-input', correctCall: { count: '<integer>' } }],
    });
    expect(await createMemoryPlugin({ db })!.share()).toBe(0);
  } finally { db.close(); }
});
