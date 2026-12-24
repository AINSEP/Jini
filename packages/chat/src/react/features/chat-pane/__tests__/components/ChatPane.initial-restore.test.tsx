import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../../core/messages.js';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { conv, createFakePort, deferred, makeClient, memoryStore, userTurn } from '../../../../hooks/__tests__/assistant-chats.fixtures.js';
import { clearCachedDraft, readCachedAttachmentBatchId, readCachedDraft, readCachedFolders, writeCachedDraft, writeCachedFolders } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';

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
