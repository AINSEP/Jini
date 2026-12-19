import { createElement, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { JiniChatProvider, useChatPane } from '@jini-ai/chat/react';
import type { ChatTransport, RunHandlers, StartRunInput } from '@jini-ai/chat/core';
import { createDoorChannel } from '../../channel.js';
import { observeChatPanes, serveDoorChat } from '../../browser.js';

function mount() {
  const door = observeChatPanes();
  const starts: { input: StartRunInput; handlers: RunHandlers }[] = [];
  const attached: RunHandlers[] = [];
  const transport: ChatTransport = {
    async startRun(input, handlers) {
      starts.push({ input, handlers });
      handlers.onEvent({ kind: 'text', text: 'hello' });
      return { runId: 'run-' + starts.length };
    },
    async reattachRun(_id, handlers) { attached.push(handlers); },
    stopRun: vi.fn(async () => {}),
    fetchRunStatus: async () => null,
  };
  function wrapper({ children }: { children: ReactNode }) {
    return createElement(JiniChatProvider, { transport, observer: door.observer, children });
  }
  return { starts, attached, transport, wrapper, door };
}

it('sends through the guarded pane, observes ordinary sends and fences callbacks after unmount', async () => {
  const { starts, transport, wrapper, door } = mount();
  const { result, unmount } = renderHook(() => useChatPane({ transport, conversationId: 'thread',
    agents: [{ id: 'cli', name: 'CLI', available: true }], runContext: { model: 'local' },
  }), { wrapper });
  expect(await door.list()).toEqual([{ conversationId: 'thread', activeRuns: [] }]);
  await act(async () => {
    expect(await door.send({ text: '  test  ' })).toEqual({ conversationId: 'thread', runId: 'run-1' });
  });
  const { input, handlers } = starts[0]!;
  expect(input.history.at(-1)?.content).toBe('test');
  expect(input.context).toMatchObject({ model: 'local' });
  expect((await door.list())[0]?.activeRuns).toEqual([{ runId: 'run-1', status: 'running', attemptId: input.attemptId }]);
  await expect(door.send({ text: 'blocked' })).rejects.toThrow();
  expect(starts).toHaveLength(1);
  act(() => handlers.onTerminal?.({ status: 'succeeded', events: [{ kind: 'text', text: 'hello world' }] }));
  expect(await door.read({ runId: 'run-1' })).toMatchObject({ text: 'hello world', done: true });
  await act(() => result.current.sendPrompt('from the user'));
  expect(await door.read({ runId: 'run-2' })).toMatchObject({ text: 'hello', done: false });
  unmount();
  starts[1]!.handlers.onTerminal?.({ status: 'succeeded', events: [] });
  expect(await door.read({ runId: 'run-2' })).toMatchObject({ status: 'disconnected', done: false });
  expect(transport.stopRun).not.toHaveBeenCalled();
  await expect(door.send({ text: 'orphan' })).rejects.toThrow('matching chat pane');
  door.close();
});

it('seeds reattached runs from saved events and observes a later terminal after delivery ends', async () => {
  const { transport, attached, wrapper, door } = mount();
  const { unmount } = renderHook(() => useChatPane({
    transport, conversationId: 'thread', agents: [],
    initialMessages: [{ id: 'a', role: 'assistant', runId: 'saved', content: 'seed',
      runStatus: 'running', events: [{ kind: 'text', text: 'seed' }] }],
  }), { wrapper });
  expect(await door.read({ runId: 'saved' })).toMatchObject({ text: 'seed', done: false });
  act(() => attached[0]!.onDone([]));
  expect((await door.read({ runId: 'saved' })).done).toBe(false);
  act(() => attached[0]!.onTerminal?.({ status: 'failed', events: [] }));
  expect(await door.read({ runId: 'saved' })).toMatchObject({ text: 'seed', done: true, status: 'failed' });
  unmount();
  door.close();
});

it('serves a pending read and Stop concurrently over one renderer binding', async () => {
  const { transport, wrapper, door, starts } = mount();
  const { unmount } = renderHook(() => useChatPane({ transport, agents: [{ id: 'cli', name: 'CLI', available: true }] }), { wrapper });
  const channel = createDoorChannel();
  const serving = serveDoorChat(channel.binding, door);
  const listed = await channel.call({ id: 'list', kind: 'call', tool: 'chat.list', input: {} });
  if (listed.kind !== 'result' || listed.tool !== 'chat.list') throw new Error('Expected conversation list');
  const conversationId = listed.output[0]!.conversationId;
  await act(async () => {
    const sent = await channel.call({ id: 'send', kind: 'call', tool: 'chat.send', input: { conversationId, text: 'hi' } });
    expect(sent).toMatchObject({ kind: 'result', output: { conversationId, runId: 'run-1' } });
  });
  transport.stopRun = async id => {
    starts[0]!.handlers.onTerminal?.({ runId: id, status: 'canceled', events: [] });
  };
  const read = channel.call({ id: 'read', kind: 'call', tool: 'chat.read', input: { runId: 'run-1', cursor: 1, waitMs: 5000 } });
  await act(async () => {
    const stop = await channel.call({ id: 'stop', kind: 'call', tool: 'chat.stop', input: { runId: 'run-1' } });
    expect(stop).toMatchObject({ id: 'stop', output: { status: 'canceled' } });
  });
  expect(await read).toMatchObject({ id: 'read', output: { done: true, text: 'hello', status: 'canceled' } });
  channel.close();
  await serving;
  unmount();
});
