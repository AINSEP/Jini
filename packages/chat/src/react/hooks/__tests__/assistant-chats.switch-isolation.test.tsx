import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../core/messages.js';
import { MessageRow } from '../../components/MessageRow.js';
import { useConversation } from '../useConversation.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';
import { conv, createFakePort, deferred, makeClient, reply, settle } from './assistant-chats.fixtures.js';

it('keeps a late saved reply, stream event, and tool card in the chat that owns them', async () => {
  const transport = createFakeChatTransport();
  const savedB = reply('reply', { content: 'Second chat only' });
  const runningA = reply('reply', { runId: 'run-a', runStatus: 'running', content: 'First chat' });
  const pendingA = deferred<ChatMessage[]>();
  const { port } = createFakePort({ conversations: [conv('a'), conv('b')] });
  port.loadMessages.mockResolvedValueOnce([runningA]).mockImplementationOnce(() => pendingA.promise).mockResolvedValueOnce([savedB]);
  const { client } = makeClient();
  const onRunFinished = vi.fn();
  const fetchRunStatus = vi.fn(async () => null);
  let chats!: ReturnType<typeof client.useAssistantChats>;

  function Pane({ initialMessages }: { initialMessages: ChatMessage[] }) {
    const conversation = useConversation({ initialMessages, transport });
    return <>{conversation.messages.map(message => <MessageRow key={message.id} message={message} />)}</>;
  }
  function Switcher() {
    chats = client.useAssistantChats({ port }, { backgroundRuns: { fetchRunStatus, onRunFinished } });
    return <Pane key={chats.paneKey} initialMessages={chats.initialMessages} />;
  }
  render(<Switcher />);
  act(() => chats.select({ id: 'a' }));
  await settle();
  const staleCallback = chats.onMessagesChange;
  const oldHandlers = transport.reattachCalls[0]!.handlers;
  act(() => {
    chats.select({ id: 'a' });
    chats.select({ id: 'b' });
  });
  await settle();

  const staleEvents: NonNullable<ChatMessage['events']> = [
    { kind: 'text', text: 'Late first chat event' },
    { kind: 'tool_use', id: 'call', name: 'First chat tool', input: {} },
  ];
  const staleReply = reply('reply', { content: 'Late first chat reply', runId: 'run-a', events: staleEvents });
  await act(async () => {
    pendingA.resolve([staleReply]);
    oldHandlers.onCheckpoint?.(staleReply);
    for (const event of staleEvents) oldHandlers.onEvent(event);
    staleCallback({ messages: [staleReply] });
  });
  expect(screen.getByText('Second chat only')).toBeInTheDocument();
  expect(screen.queryByText(/first chat/i)).toBeNull();
  expect(chats.initialMessages).toEqual([savedB]);
  expect(port.saveMessage).not.toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'b' }), expect.anything());
});

it('does not hand a superseded pane the conversation now on screen', async () => {
  const { port } = createFakePort({ conversations: [conv('b')] });
  const { client } = makeClient();
  let chats!: ReturnType<typeof client.useAssistantChats>;
  function Switcher() {
    chats = client.useAssistantChats({ port });
    return null;
  }
  render(<Switcher />);
  await settle();
  const stale = chats.ensureConversationId;
  act(() => chats.select({ id: 'b' }));
  await settle();
  await expect(stale({})).resolves.toBeNull();
  await expect(chats.ensureConversationId({})).resolves.toBe('b');
});
