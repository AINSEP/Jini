import { expect, it } from 'vitest';
import { fakeHooks } from './fixtures.js';

it('records every conversation action in order without changing the seeded conversation view', async () => {
  const fake = fakeHooks();
  const conversations = fake.hooks.useConversations();
  conversations.select('c2');
  await conversations.create();
  await conversations.rename('c2', 'Release review');
  await conversations.remove('c1');
  conversations.onMessagesChange([{ id: 'm1', role: 'user', content: 'hello' }]);
  expect(fake.calls).toEqual(['select:c2', 'create', 'rename:c2:Release review', 'remove:c1']);
  expect(conversations.conversations).toEqual([{ id: 'c1', title: 'Fleet triage' }, { id: 'c2', title: 'Deploy check' }]);
  expect(conversations.initialMessages).toEqual([]);
  expect(conversations.activeId).toBe('c1');
});

it('supplies an offline empty runtime and attachment result through the transport hook', async () => {
  const fake = fakeHooks();
  const transport = fake.hooks.useTransport();
  expect(transport.runtimeAccess).toBe(fake.runtimeAccess);
  expect(await fake.runtimeAccess.listAgents()).toEqual([]);
  expect(await fake.runtimeAccess.rescanAgents()).toEqual([]);
  expect(await fake.runtimeAccess.daemonOnline()).toBe(false);
  expect(await transport.uploadAttachments!([new File(['payload'], 'note.txt')])).toEqual([]);
  expect(fake.calls).toEqual([]);
});

it('refuses deletion by default and records both explicit confirmation answers', async () => {
  const fake = fakeHooks({ pendingTitle: 'Release review' });
  const confirmation = fake.hooks.useDeleteConfirmation();
  expect(confirmation.pendingTitle).toBe('Release review');
  expect(await confirmation.confirmDelete({ id: 'c2', title: 'Release review' })).toBe(false);
  confirmation.resolvePending({ confirmed: false });
  confirmation.resolvePending({ confirmed: true });
  expect(fake.calls).toEqual(['resolve:false', 'resolve:true']);
});
