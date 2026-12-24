import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../../core/messages.js';
import { renderWithChatSurfaces } from '../../../../__tests__/fake-chat-surfaces.js';
import { conv, createFakePort, deferred, makeClient, memoryStore, userTurn } from '../../../../hooks/__tests__/assistant-chats.fixtures.js';
import { clearCachedDraft, writeCachedDraft } from '../../../../hooks/composer-draft-cache.js';
import { createFakeChatTransport } from '../../../../hooks/testing/fake-transport.js';
import { ChatPane } from '../../components/ChatPane.js';

// jsdom cannot create trusted input events. Use the same typing branch as the browser.
vi.mock('../../../../util/person-event.js', () => ({ isPersonEvent: () => true }));

it.each([true, false])('hydrates the opening transcript without replacing the composer (typed: %s)', async (typed) => {
  const id = typed ? 'reopen-edited' : 'reopen-untouched';
  const other = 'another-conversation';
  const { port } = createFakePort({ conversations: [conv(id), conv(other)], messages: { [other]: [userTurn('other', 'Another transcript')] } });
  const saved = deferred<ChatMessage[]>();
  port.loadMessages.mockReturnValueOnce(saved.promise);
  const { client } = makeClient();
  const lastConversation = memoryStore(id);
  const transport = createFakeChatTransport();
  writeCachedDraft({ conversationId: id, draft: 'Saved draft' });
  function Dock() {
    const chats = client.useAssistantChats({ port }, { lastConversation, keepPaneOnRestore: true });
    return <>
      <button type="button" onClick={() => chats.select({ id: other })}>Other chat</button>
      <ChatPane key={chats.paneKey} transport={transport} agents={[{ id: "local", name: "Local", available: true }]} conversationId={chats.activeId}
        initialMessages={chats.initialMessages}
        {...(chats.hydrateInitialMessages ? { hydrateInitialMessages: true } : {})}
        uploadAttachments={async () => [{ path: 'staged.txt', name: 'staged.txt', kind: 'file' }]} />
    </>;
  }
  const view = renderWithChatSurfaces(<Dock />);
  try {
    const user = userEvent.setup();
    await waitFor(() => expect(port.loadMessages).toHaveBeenCalledWith({ conversationId: id }, {}));
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox');
    if (typed) {
      await user.upload(screen.getByLabelText('Attach files', { selector: 'input' }), new File(['contents'], 'staged.txt'));
      await user.type(composer, 'Typing during load');
      composer.setSelectionRange(2, 7);
      expect(screen.getByText('staged.txt')).toBeVisible();
    } else composer.focus();

    await act(async () => saved.resolve([userTurn('saved', 'Saved transcript')]));
    expect(await screen.findByText('Saved transcript')).toBeVisible();
    expect(screen.getByRole('textbox')).toBe(composer);
    expect(composer).toHaveFocus();
    expect(composer).toHaveValue(typed ? 'Typing during load' : 'Saved draft');
    if (typed) {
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
