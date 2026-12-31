import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useConversation } from '../useConversation.js';
import { createFakeChatTransport } from '../testing/fake-transport.js';

it('recovers a screen from saved content when only the tail streams after reconnect', () => {
  const transport = createFakeChatTransport();
  const content = 'Intro\n```screen sample@1\nroot = ';
  const { result } = renderHook(() => useConversation({ transport, initialMessages: [
    { id: 'reply', role: 'assistant', content, runId: 'run', runStatus: 'running', createdAt: 1 },
  ] }));
  act(() => transport.emit({ kind: 'text', text: 'Card()\n```' }));
  expect(result.current.messages[0]?.content).toBe(content + 'Card()\n```');
});

it('keeps the opening fence when the saved events contain only a suffix', () => {
  const transport = createFakeChatTransport();
  const content = 'Intro\n```screen sample@1\nroot = ';
  const { result } = renderHook(() => useConversation({ transport, initialMessages: [
    { id: 'reply', role: 'assistant', content, runId: 'run', runStatus: 'running',
      events: [{ kind: 'text', text: 'root = ' }] },
  ] }));
  act(() => transport.emit({ kind: 'text', text: 'Card()\n```' }));
  expect(result.current.messages[0]?.content).toBe(content + 'Card()\n```');
});
