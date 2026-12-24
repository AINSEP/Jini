import { act, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../../core/messages.js';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { conv, createFakePort, deferred, makeClient, memoryStore, userTurn } from '../../../../hooks/__tests__/assistant-chats.fixtures.js';
import { __resetComposerDraftCacheForTests, clearCachedDraft, readCachedAttachmentBatchId, readCachedDraft, readCachedFolders, writeCachedDraft, writeCachedFolders } from '../../../../hooks/composer-draft-cache.js';
import { createLastConversationStore, type LastConversationStore } from '../../../../hooks/last-conversation-store.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';
import type { ChatPaneComposerHandle } from '../../types.js';

// jsdom cannot create trusted input events. Use the same typing branch as the browser.
vi.mock('../../../../util/person-event.js', () => ({ isPersonEvent: () => true }));

it.each([true, false, 'cleared'] as const)('hydrates the opening transcript without replacing the composer (typed: %s)', async (typed) => {
  const id = `reopen-${typed}`;
  const other = 'another-conversation';
  const { port } = createFakePort({ conversations: [conv(id), conv(other)], messages: { [other]: [userTurn('other', 'Another transcript')] } });
  const saved = deferred<ChatMessage[]>();
  port.loadMessages.mockReturnValueOnce(saved.promise);
  const { client } = makeClient();
  const lastConversation = memoryStore(id);
  const transport = createFakeChatTransport();
  writeCachedDraft({ conversationId: id, draft: 'Saved draft' });
  writeCachedFolders({ conversationId: id, folders: ['saved-folder'] });
  function Dock() {
    const chats = client.useAssistantChats({ port }, { lastConversation, keepPaneOnRestore: true });
    return <>
      <button type="button" onClick={() => chats.select({ id: other })}>Other chat</button>
      <ChatPane key={chats.paneKey} transport={transport} agents={[{ id: "local", name: "Local", available: true }]} conversationId={chats.activeId}
        initialMessages={chats.initialMessages}
        {...(chats.hydrateInitialMessages ? { hydrateInitialMessages: true } : {})}
        {...(chats.openingDraft ? { openingDraft: chats.openingDraft } : {})}
        {...(chats.conversationLoading ? { conversationLoading: true } : {})}
        uploadAttachments={async () => [{ path: 'staged.txt', name: 'staged.txt', kind: 'file' }]} />
    </>;
  }
  const view = renderWithChatSurfaces(<Dock />);
  try {
    const user = userEvent.setup();
    await waitFor(() => expect(port.loadMessages).toHaveBeenCalledWith({ conversationId: id }, {}));
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox');
    if (typed === true) {
      await user.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['contents'], 'staged.txt'));
      await user.type(composer, 'Typing during load');
      composer.setSelectionRange(2, 7);
      expect(screen.getByText('staged.txt')).toBeVisible();
    } else if (typed === 'cleared') {
      await user.type(composer, 'Temporary text');
      await user.clear(composer);
    } else composer.focus();

    await act(async () => saved.resolve([userTurn('saved', 'Saved transcript')]));
    expect(await screen.findByText('Saved transcript')).toBeVisible();
    expect(screen.getByRole('textbox')).toBe(composer);
    expect(composer).toHaveFocus();
    expect(composer).toHaveValue(typed === true ? 'Typing during load' : 'Saved draft');
    expect(readCachedFolders({ conversationId: id })).toEqual(['saved-folder']);
    if (typed === true) {
      expect([composer.selectionStart, composer.selectionEnd]).toEqual([2, 7]);
      expect(screen.getByText('staged.txt')).toBeVisible();
    }

    await user.click(screen.getByRole('button', { name: 'Other chat' }));
    expect(await screen.findByText('Another transcript')).toBeVisible();
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryByText('staged.txt')).toBeNull();
  } finally {
    view.unmount();
    clearCachedDraft({ conversationId: id });
  }
});

it('keeps an opening draft and upload batch through switching, a failed load, and retry', async () => {
  const id = 'restore-with-uploads';
  const other = 'restore-switch-target';
  const { port } = createFakePort({ conversations: [conv(id), conv(other)], messages: {
    [other]: [userTurn('other', 'Other transcript')],
  } });
  const initial = deferred<ChatMessage[]>();
  port.loadMessages.mockReturnValueOnce(initial.promise);
  const { client } = makeClient();
  const lastConversation = memoryStore(id);
  const transport = createFakeChatTransport();
  const uploadAttachments = vi.fn(async (files: File[]) => files.map(file => ({ path: file.name, name: file.name, kind: 'file' as const })));
  const validateAttachments = async (attachments: readonly import('../../../../../core/messages.js').ChatAttachment[]) => attachments;
  writeCachedDraft({ conversationId: id, draft: 'Previous saved draft' });
  function Dock() {
    const chats = client.useAssistantChats({ port }, { lastConversation, keepPaneOnRestore: true });
    return <>
      <button onClick={() => chats.select({ id: other })}>Other chat</button>
      <button onClick={() => chats.select({ id })}>Saved chat</button>
      {chats.loadFailure && <div role="alert">{chats.loadFailure.detail}<button onClick={chats.loadFailure.retry}>Try again</button></div>}
      <ChatPane key={chats.paneKey} transport={transport} agents={[{ id: 'local', name: 'Local', available: true }]}
        conversationId={chats.activeId} initialMessages={chats.initialMessages} uploadAttachments={uploadAttachments}
        validateAttachments={validateAttachments}
        {...(chats.openingDraft ? { openingDraft: chats.openingDraft } : {})}
        {...(chats.conversationLoading ? { conversationLoading: true } : {})} />
    </>;
  }
  const view = renderWithChatSurfaces(<Dock />);
  const user = userEvent.setup();
  try {
    await waitFor(() => expect(port.loadMessages).toHaveBeenCalledWith({ conversationId: id }, {}));
    await user.type(screen.getByRole('textbox'), 'Opening draft');
    await user.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['contents'], 'first.txt'));
    expect(await screen.findByText('first.txt')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Other chat' }));
    expect(await screen.findByText('Other transcript')).toBeVisible();
    await act(async () => initial.resolve([userTurn('old', 'Late transcript')]));

    port.loadMessages.mockRejectedValueOnce(Object.assign(new Error('Storage is busy'), { code: 'STORE_BUSY' }));
    await user.click(screen.getByRole('button', { name: 'Saved chat' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage is busy');
    expect(screen.getByRole('alert')).toHaveTextContent('STORE_BUSY');
    expect(screen.queryByText('Late transcript')).toBeNull();
    expect(readCachedDraft({ conversationId: id })).toBe('Previous saved draft');

    port.loadMessages.mockResolvedValueOnce([userTurn('saved', 'Saved transcript')]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Saved transcript')).toBeVisible();
    expect(screen.getByRole('textbox')).toHaveValue('Opening draft');
    expect(screen.getByText('first.txt')).toBeVisible();
    const batchId = readCachedAttachmentBatchId({ conversationId: id });
    expect(batchId).toEqual(expect.any(String));
    await user.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['contents'], 'second.txt'));
    expect(uploadAttachments).toHaveBeenLastCalledWith(expect.any(Array), expect.objectContaining({ batchId }));
  } finally {
    view.unmount();
    clearCachedDraft({ conversationId: id });
  }
});

it('keeps the upload batch when a file finishes after in-place restoration', async () => {
  const id = 'restore-pending-upload';
  const saved = deferred<ChatMessage[]>();
  const upload = deferred<import('../../../../../core/messages.js').ChatAttachment[]>();
  const { port } = createFakePort({ conversations: [conv(id)] });
  port.loadMessages.mockReturnValueOnce(saved.promise);
  const { client } = makeClient();
  const lastConversation = memoryStore(id);
  const transport = createFakeChatTransport();
  const uploadAttachments = vi.fn<NonNullable<Parameters<typeof ChatPane>[0]['uploadAttachments']>>(() => upload.promise);
  function Dock() {
    const chats = client.useAssistantChats({ port }, { lastConversation, keepPaneOnRestore: true });
    return <ChatPane key={chats.paneKey} transport={transport} agents={[{ id: 'local', name: 'Local', available: true }]}
      conversationId={chats.activeId} initialMessages={chats.initialMessages} uploadAttachments={uploadAttachments}
      validateAttachments={async attachments => attachments}
      {...(chats.openingDraft ? { openingDraft: chats.openingDraft } : {})}
      {...(chats.hydrateInitialMessages ? { hydrateInitialMessages: true } : {})} />;
  }
  const view = renderWithChatSurfaces(<Dock />);
  try {
    await waitFor(() => expect(port.loadMessages).toHaveBeenCalledWith({ conversationId: id }, {}));
    await userEvent.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['file'], 'late.txt'));
    await act(async () => saved.resolve([userTurn('saved', 'Loaded transcript')]));
    expect(await screen.findByText('Loaded transcript')).toBeVisible();
    await act(async () => upload.resolve([{ name: 'late.txt', path: 'late.txt', kind: 'file' }]));
    expect(await screen.findByText('late.txt')).toBeVisible();
    expect(readCachedAttachmentBatchId({ conversationId: id })).toBe(uploadAttachments.mock.calls[0]?.[1]?.batchId);
    expect(readCachedAttachmentBatchId({ conversationId: id })).toEqual(expect.any(String));
  } finally {
    view.unmount();
  }
});


function openingPane(label: string, id = label, lastConversation: LastConversationStore = memoryStore(id)) {
  const { port } = createFakePort({ conversations: [conv(id)] });
  const pending = deferred<ChatMessage[]>();
  port.loadMessages.mockReturnValue(pending.promise);
  const { client } = makeClient();
  const transport = createFakeChatTransport();
  const composerHandle = createRef<ChatPaneComposerHandle>();
  const uploadAttachments = vi.fn<NonNullable<Parameters<typeof ChatPane>[0]['uploadAttachments']>>(async files =>
    files.map(file => ({ path: file.name, name: file.name, kind: 'file' as const })));
  const Pane = ({ revision = 0 }: { revision?: number }) => {
    const chats = client.useAssistantChats({ port }, { lastConversation, keepPaneOnRestore: true });
    return <section aria-label={label}>
      <ChatPane key={revision} conversationId={chats.activeId} initialMessages={chats.initialMessages}
        agents={[{ id: 'local', name: 'Local', available: true }]} transport={transport}
        composerHandle={composerHandle} openingDraft={chats.openingDraft}
        {...(chats.hydrateInitialMessages ? { hydrateInitialMessages: true } : {})}
        uploadAttachments={uploadAttachments} validateAttachments={async files => files} />
    </section>;
  };
  return { Pane, pending, port, composerHandle, uploadAttachments };
}

it('restores the conversation-owned composer when only one of two panes remounts', async () => {
  const first = openingPane('First pane');
  const second = openingPane('Second pane');
  const view = renderWithChatSurfaces(<><first.Pane /><second.Pane /></>);
  const user = userEvent.setup();
  const one = within(screen.getByRole('region', { name: 'First pane' }));
  const two = within(screen.getByRole('region', { name: 'Second pane' }));
  const upload = (pane: typeof one, name: string) =>
    user.upload(pane.getByLabelText('Attach files', { selector: 'input' }), new File(['content'], name));
  try {
    await waitFor(() => expect(first.port.loadMessages).toHaveBeenCalledOnce());
    await waitFor(() => expect(second.port.loadMessages).toHaveBeenCalledOnce());
    await user.type(one.getByRole('textbox'), 'Early draft');
    await user.type(two.getByRole('textbox'), 'Other draft');
    act(() => first.composerHandle.current!.addFolders({ folders: ['early-folder'] }));
    await upload(one, 'early.txt');

    await act(async () => {
      first.pending.resolve([userTurn('first', 'First transcript')]);
      second.pending.resolve([userTurn('second', 'Second transcript')]);
    });
    expect(await one.findByText('First transcript')).toBeVisible();
    await user.clear(one.getByRole('textbox'));
    await user.type(one.getByRole('textbox'), 'Later draft');
    await user.click(one.getByRole('button', { name: 'Remove folder: early-folder' }));
    act(() => first.composerHandle.current!.addFolders({ folders: ['later-folder'] }));
    await user.click(one.getByRole('button', { name: 'Remove early.txt' }));
    await upload(one, 'later.txt');
    const batchId = readCachedAttachmentBatchId({ conversationId: 'First pane' });

    view.rerender(<><first.Pane revision={1} /><second.Pane /></>);
    expect(one.getByRole('textbox')).toHaveValue('Later draft');
    expect(one.getByRole('button', { name: 'Remove folder: later-folder' })).toBeVisible();
    expect(one.queryByRole('button', { name: 'Remove folder: early-folder' })).toBeNull();
    expect(await one.findByText('later.txt')).toBeVisible();
    expect(one.queryByText('early.txt')).toBeNull();
    expect(two.getByRole('textbox')).toHaveValue('Other draft');
    await upload(one, 'next.txt');
    expect(first.uploadAttachments).toHaveBeenLastCalledWith(expect.any(Array), expect.objectContaining({ batchId }));
  } finally {
    view.unmount();
  }
});


it('reloads the pending composer in its own pane, even when both panes open the same chat', async () => {
  const conversationId = 'shared-conversation';
  const stores = ['primary-pane', 'secondary-pane'].map(scope => {
    const store = createLastConversationStore({ scope });
    store.write(conversationId);
    return store;
  });
  const mount = () => {
    const first = openingPane('Primary', conversationId, stores[0]!);
    const second = openingPane('Secondary', conversationId, stores[1]!);
    const view = renderWithChatSurfaces(<><first.Pane /><second.Pane /></>);
    return { view, first, second,
      one: within(screen.getByRole('region', { name: 'Primary' })),
      two: within(screen.getByRole('region', { name: 'Secondary' })) };
  };
  let loaded = mount();
  const user = userEvent.setup();
  try {
    await waitFor(() => expect(loaded.first.port.loadMessages).toHaveBeenCalledOnce());
    await waitFor(() => expect(loaded.second.port.loadMessages).toHaveBeenCalledOnce());
    await user.type(loaded.one.getByRole('textbox'), 'Primary draft');
    await user.type(loaded.two.getByRole('textbox'), 'Secondary draft');
    act(() => loaded.first.composerHandle.current!.addFolders({ folders: ['primary-folder'] }));
    await user.upload(loaded.one.getByLabelText('Attach files', { selector: 'input' }), new File(['content'], 'primary.txt'));
    expect(await loaded.one.findByText('primary.txt')).toBeVisible();
    const batchId = loaded.first.uploadAttachments.mock.calls[0]?.[1]?.batchId;
    loaded.view.unmount();
    __resetComposerDraftCacheForTests({ keepStorage: true });

    loaded = mount();
    expect(loaded.one.getByRole('textbox')).toHaveValue('Primary draft');
    expect(loaded.two.getByRole('textbox')).toHaveValue('Secondary draft');
    expect(loaded.one.getByRole('button', { name: 'Remove folder: primary-folder' })).toBeVisible();
    expect(await loaded.one.findByText('primary.txt')).toBeVisible();
    expect(loaded.two.queryByText('primary.txt')).toBeNull();
    await act(async () => loaded.first.pending.resolve([userTurn('shared', 'Shared transcript')]));
    expect(await loaded.one.findByText('Shared transcript')).toBeVisible();
    expect(readCachedAttachmentBatchId({ conversationId })).toBe(batchId);

    loaded.view.unmount();
    __resetComposerDraftCacheForTests({ keepStorage: true });
    loaded = mount();
    expect(loaded.one.getByRole('textbox')).toHaveValue('');
    expect(loaded.two.getByRole('textbox')).toHaveValue('Secondary draft');
  } finally {
    loaded.view.unmount();
    stores.forEach(store => store.clear());
    __resetComposerDraftCacheForTests();
  }
});
