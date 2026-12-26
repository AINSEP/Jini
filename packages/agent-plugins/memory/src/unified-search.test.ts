import { expect, it } from 'vitest';
import { createMemoryPlugin } from './recall.js';
import { openTestSqlite } from './test-sqlite.js';

it('uses one local query over records and past chats, then adds a scoped source', async () => {
  const db = openTestSqlite(':memory:');
  try {
    const owner = { userId: 'owner', appId: 'local' };
    const memory = createMemoryPlugin({
      db,
      chatsFor: ({ userId }) => ({
        async get({ id }) {
          return userId === 'owner' ? { id, title: 'Garden agreement', createdAt: 1, updatedAt: 2 } : null;
        },
      }),
      sources: [{ id: 'guide', category: 'how-to-act', async search(request) {
        expect(request).toMatchObject(owner);
        return [{ id: 'guide', title: 'Garden guide', snippet: 'Plant in spring' }];
      } }],
    })!;
    const note = memory.store.save({ type: 'note', title: 'Garden account', kind: 'account' }, { ...owner, createdBy: 'owner' });
    const procedure = memory.store.save({ type: 'procedure', title: 'Garden setup', whenToUse: 'In spring', steps: 'Plant' },
      { ...owner, createdBy: 'owner' });
    await memory.chats!.saveSummary('chat', 'Garden plans agreed.', owner);
    const results = await memory.search({ query: 'garden', ...owner });
    expect(results.map(hit => hit.type).sort()).toEqual(['chat', 'external', 'note', 'procedure']);
    expect((await memory.search({ query: 'garden', ...owner, category: 'facts' })).map(hit => hit.id)).toEqual([note.id]);
    expect((await memory.search({ query: 'garden', ...owner, category: 'what-happened' })).map(hit => hit.id)).toEqual(['chat']);
    expect((await memory.search({ query: 'garden', ...owner, category: 'how-to-act' })).map(hit => hit.id)).toEqual([procedure.id, 'guide']);
    const tool = memory.registrations('local').find(item => item.descriptor.id === 'notes_search')!;
    const output = await tool.handler({
      principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'search',
      signal: new AbortController().signal, input: { query: 'garden', category: 'what-happened' },
    });
    expect(output).toMatchObject({ hits: [{ id: 'chat', type: 'chat' }] });
    const read = memory.registrations('local').find(item => item.descriptor.id === 'notes_read')!;
    expect(await read.handler({
      principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'read',
      signal: new AbortController().signal, input: { type: 'chat', id: 'chat' },
    })).toEqual({ id: 'chat', title: 'Garden agreement', summary: 'Garden plans agreed.' });
  } finally {
    db.close();
  }
});
