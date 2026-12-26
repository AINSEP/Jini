import { expect, it } from 'vitest';
import { createMemoryChats } from './chats.js';
import { openTestSqlite } from './test-sqlite.js';

it('indexes one summary for an existing owned chat and never copies its messages', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const owner = { userId: 'owner', appId: 'local' };
    let exists = true;
    const memory = createMemoryChats({
      db,
      chatsFor: ({ userId }) => ({
        async get({ id }) {
          return userId === 'owner' && id === 'chat' && exists
            ? { id, title: 'Planning', createdAt: 5, updatedAt: 9, messages: ['Private transcript'] } : null;
        },
      }),
    });
    expect(await memory.saveSummary('chat', 'Agreed on a garden layout', owner)).toBe(true);
    expect(await memory.saveSummary('chat', 'Settled on a garden layout', owner)).toBe(true);
    expect(await memory.readSummary('chat', owner)).toEqual({
      id: 'chat', title: 'Planning', summary: 'Settled on a garden layout',
    });
    expect((await memory.search({ query: 'garden' }, owner)).map(hit => hit.id)).toEqual(['chat']);
    expect(await memory.search({ query: 'private transcript' }, owner)).toEqual([]);
    expect(await memory.search({ query: 'garden' }, { ...owner, userId: 'other' })).toEqual([]);
    expect(await memory.saveSummary('missing', 'Do not index a missing chat', owner)).toBe(false);
    exists = false;
    expect(await memory.search({ query: 'garden' }, owner)).toEqual([]);
    memory.remove('chat', owner);
    expect(db.prepare("SELECT id FROM mem_records WHERE type = 'chat'").all()).toEqual([]);
  } finally {
    db.close();
  }
});
