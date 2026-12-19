import { expect, it } from 'vitest';
import { createDesignCanvas } from '../index.js';
import { designFixture } from './design-fixture.js';

it('rejects stale screen edits while retaining independent sketch changes', async () => {
  const { dependencies, store } = designFixture();
  const canvas = createDesignCanvas(dependencies, {
    designCommands: {
      ids: { newId: () => 'allocated-mark' },
      authorize: async ({ appId, boardId }) => {
        expect(appId).toBe('app');
        return { boardId, principal: dependencies.principal, run: { id: 'command-turn' } };
      },
    },
  });
  const board = { appId: 'app', boardId: 'demo' };
  const target = { ...board, screenId: 'start' };
  const first = await canvas.commands.readScreen(target);
  const stale = await canvas.commands.readScreen(target);
  expect(await canvas.commands.mutate({ ...board, mutation: { command: 'sketch.add', kind: 'note', x: 2, y: 3, text: 'Keep' } }))
    .toMatchObject({ boardRevision: 1, value: { id: 'allocated-mark', text: 'Keep' } });
  const edit = { command: 'screen.update', screenId: first.id, revision: first.revision, patch: { title: 'Current' } } as const;
  expect(await canvas.commands.mutate({ ...board, mutation: edit }))
    .toMatchObject({ boardRevision: 2, value: { id: 'start', title: 'Current', revision: 1 } });
  await expect(canvas.commands.mutate({ ...board, mutation: { ...edit, revision: stale.revision, patch: { title: 'Stale' } } }))
    .rejects.toThrow('The design screen changed');
  expect(await store.read({ boardId: 'demo' })).toMatchObject({
    revision: 2, items: [{ id: 'allocated-mark', text: 'Keep' }],
    screens: [{ id: 'start', title: 'Current', revision: 1 }, { id: 'detail' }],
  });
  expect((await canvas.commands.readScreen({ ...board, screenId: 'detail' })).revision).toBe(0);
});
