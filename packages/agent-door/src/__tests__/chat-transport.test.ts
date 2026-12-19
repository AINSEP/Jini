import { expect, it, vi } from 'vitest';
import type { ChatTransport, RunHandlers, StartRunInput } from '@jini-ai/chat/core';
import { createAssistantTransportClient } from '@jini-ai/chat/transports/http';
import { createAgUiApprovalRunClient, type AgUiClient, type AgUiDurableLocalCliBinding } from '@jini-ai/chat/transports/ag-ui';
import { fromChatTransport } from '../chat-transport.js';

function fixture(startRun: ChatTransport['startRun']) {
  const stopRun = vi.fn(async (_id: string) => {});
  const transport: ChatTransport = { startRun, stopRun, fetchRunStatus: async () => null, reattachRun: async () => {} };
  const chat = fromChatTransport(transport, () => ({ conversationId: 'c', agentId: 'agent',
    history: [{ role: 'assistant', id: 'old', content: 'prior' }], context: { model: 'model' } }));
  return { chat, stopRun, transport };
}

it('accepts an early checkpoint, follows a replacement and ignores stale terminals and cleanup', async () => {
  let handlers!: RunHandlers;
  const { chat, stopRun } = fixture((_input, h) => {
    handlers = h;
    h.onCheckpoint?.({ id: 'a', role: 'assistant', runId: 'one', content: 'early', runStatus: 'running' });
    return new Promise(() => {});
  });
  const receipt = await chat.send({ text: 'hello' });
  expect(receipt).toEqual({ runId: 'one', conversationId: 'c' });
  handlers.onCheckpoint?.({ id: 'a', role: 'assistant', runId: 'two', content: 'early and late', runStatus: 'running' });
  handlers.onTerminal?.({ runId: 'one', status: 'failed', events: [] });
  await chat.stop(receipt);
  expect(stopRun).toHaveBeenCalledWith('two');
  expect((await chat.read(receipt)).done).toBe(false);
  handlers.onTerminal?.({ runId: 'two', status: 'canceled', events: [] });
  handlers.onError(new Error('cleanup'));
  expect(await chat.read(receipt)).toMatchObject({ text: 'early and late', done: true, status: 'canceled' });
  chat.close();
});

it('rejects duplicate compatibility IDs and never lists them as accepted runs', async () => {
  const { chat } = fixture(async (_input, handlers) => {
    handlers.onDuplicate?.({ outcome: 'duplicate' });
    return { runId: 'compat' };
  });
  await expect(chat.send({ text: 'hello' })).rejects.toThrow('Duplicate');
  await expect(chat.read({ runId: 'compat' })).rejects.toThrow('Unknown');
  expect(await chat.list()).toEqual([{ conversationId: 'c', activeRuns: [] }]);
  chat.close();
});

it('handles disconnect and late saved terminal independently of onDone, preserving attempt identity', async () => {
  let start!: StartRunInput;
  let handlers!: RunHandlers;
  const { chat, stopRun } = fixture(async (input, h) => {
    start = input;
    handlers = h;
    h.onEvent({ kind: 'text', text: 'early' });
    return { runId: 'wire' };
  });
  const receipt = await chat.send({ text: 'hello' });
  expect(start.history.map(m => m.content)).toEqual(['prior', 'hello']);
  expect(start.context).toEqual({ model: 'model', conversationId: 'c' });
  expect(start.attemptId).toBe(start.assistantMessageId);
  expect(start.attemptId).not.toBe(start.userMessageId);
  expect((await chat.list())[0]?.activeRuns).toEqual([{ runId: 'wire', attemptId: start.attemptId, status: 'running' }]);
  handlers.onDone([{ kind: 'text', text: 'early' }]);
  const dropped = await chat.read(receipt);
  expect(dropped).toMatchObject({ status: 'disconnected', done: false });
  const waiting = chat.read({ ...receipt, cursor: dropped.cursor, waitMs: 3000 });
  handlers.onTerminal?.({ runId: 'wire', status: 'succeeded', events: [{ kind: 'text', text: 'early!' }] });
  expect(await waiting).toMatchObject({ done: true, status: 'succeeded', text: 'early!' });
  chat.close();
  expect(start.signal.aborted).toBe(true);
  expect(start.cancelSignal?.aborted).toBe(false);
  expect(stopRun).not.toHaveBeenCalled();
});

type WireObserver = Parameters<ReturnType<AgUiClient['run']>['subscribe']>[0];
function client(providerBody?: string, durableLocalCli?: AgUiDurableLocalCliBinding) {
  let id = 0;
  const frames: WireObserver[] = [];
  const aborts: AbortController[] = [];
  const agUi = createAgUiApprovalRunClient({
    ports: {
      ...(durableLocalCli ? { durableLocalCli } : {}),
      endpoint: '/test', runIdPrefix: 'ag-', mintId: () => String(++id),
      customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext.' },
      createAgent: () => {
        const controller = new AbortController();
        aborts.push(controller);
        return { abortController: controller, abortRun: () => controller.abort(),
          run: () => ({ subscribe(observer) { frames.push(observer); } }) };
      },
    },
    copy: { expired: 'Expired', noReply: 'No reply', unsent: 'Not sent' },
  });
  const notice = { kind: 'status', label: 'warning' } as const;
  const http = createAssistantTransportClient({ ports: {
    agUi, runsUrl: '/runs', byokTurnUrl: '/provider', byokRunIdPrefix: 'byok-', mintId: () => String(++id),
    fetch: async () => new Response(providerBody), projectInput: ({ input }) => input, projectPrompt: ({ prompt }) => prompt,
    runBinding: () => undefined, bindRun: () => {}, followRun: () => {},
    acceptRun: async () => { throw new Error('Unexpected CLI start'); },
    notices: { toolStepLimit: notice, interrupted: notice, neverStarted: notice,
      failedLabel: 'Failure', canceledLabel: 'Canceled', terminalDetail: () => 'Terminal' },
  } });
  const transport = http.createAssistantTransport({ options: {
    getExecutionConfig: () => ({ mode: providerBody === undefined ? 'local-cli' : 'byok',
      byok: { protocol: 'openai', apiKey: '', baseUrl: '', model: 'test' } }),
  } });
  const chat = fromChatTransport(transport, () => ({ conversationId: 'thread' }));
  return { chat, frames, aborts, approvals: agUi.approvals };
}

it.each([
  ['explicit end', 'event: end\ndata: {"reason":"stop"}\n\n', 'succeeded', true],
  ['bare EOF', '', 'disconnected', false],
  ['provider error before end', 'event: error\ndata: {"message":"oops"}\n\nevent: end\ndata: {"reason":"stop"}\n\n', 'failed', true],
] as const)('provider SSE distinguishes %s', async (_name, end, status, done) => {
  const { chat } = client('event: agent\ndata: {"type":"text_delta","delta":"answer"}\n\n' + end);
  const receipt = await chat.send({ text: 'ask' });
  await vi.waitFor(async () => expect(await chat.read(receipt)).toMatchObject({ status, done, text: 'answer' }));
  chat.close();
});

async function interrupted() {
  const setup = client();
  const { chat, frames } = setup;
  const sending = chat.send({ text: 'ask' });
  await vi.waitFor(() => expect(frames).toHaveLength(1));
  const first = frames[0]!;
  first.next({ type: 'RUN_STARTED', threadId: 'thread', runId: 'ag-1' });
  const receipt = await sending;
  first.next({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'before' });
  const cursor = (await chat.read(receipt)).cursor;
  const waiting = chat.read({ ...receipt, cursor, waitMs: 3000 });
  first.next({ type: 'RUN_FINISHED', threadId: 'thread', runId: 'ag-1', outcome: {
    type: 'interrupt', interrupts: [{ id: 'pause', reason: 'confirmation', metadata: { exchangeId: 'secret' } }],
  } });
  first.complete();
  const parked = await waiting;
  expect(parked).toMatchObject({ done: false, status: 'interrupted', pending: true, text: 'before' });
  expect(JSON.stringify(parked)).not.toContain('secret');
  return { ...setup, receipt };
}

it('AG-UI interruption and resume keep one logical run and concatenate both segments once', async () => {
  const { chat, approvals, frames, receipt } = await interrupted();
  const answer = approvals.answer({ exchangeId: 'secret', allow: true });
  const second = frames[1]!;
  second.next({ type: 'RUN_STARTED', threadId: 'thread', runId: 'ag-2' });
  expect(await answer).toBe(true);
  expect(await chat.read(receipt)).toMatchObject({ pending: false, status: 'running', done: false });
  second.next({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'n', delta: ' after' });
  second.next({ type: 'RUN_FINISHED', runId: 'ag-2', threadId: 'thread', outcome: { type: 'success' } });
  expect(await chat.read(receipt)).toMatchObject({ text: 'before after', done: true, status: 'succeeded' });
  expect((await chat.list())[0]?.activeRuns).toEqual([]);
  chat.close();
});

it('AG-UI cancellation targets the resume in flight and revokes the paused answer', async () => {
  const { chat, approvals, aborts, receipt, frames } = await interrupted();
  const answering = approvals.answer({ exchangeId: 'secret', allow: false });
  expect(await chat.stop(receipt)).toEqual({ status: 'canceled' });
  expect(aborts[1]?.signal.aborted).toBe(true);
  frames[1]!.complete();
  expect(await answering).toBe(false);
  expect(approvals.answersExchange({ exchangeId: 'secret' })).toBe(false);
  expect(await chat.read(receipt)).toMatchObject({ done: true, pending: false, text: 'before', status: 'canceled' });
  chat.close();
});

it('durable AG-UI ignores the segment finish until the saved follower supplies its terminal', async () => {
  let saved!: RunHandlers;
  const { chat, frames } = client(undefined, {
    prepareRunInput: ({ wire }) => wire,
    readAcceptedRun: () => ({ runId: 'canonical', messageId: 'm', conversationId: 'thread' }),
    followAcceptedRun({ handlers }) { saved = handlers; },
    cancelAcceptedRun: async () => {}, cancelPendingRun: async () => {},
  });
  const sending = chat.send({ text: 'hello' });
  await vi.waitFor(() => expect(frames).toHaveLength(1));
  frames[0]!.next({ type: 'RUN_STARTED', runId: 'canonical', threadId: 'thread' });
  const receipt = await sending;
  expect(receipt.runId).toBe('canonical');
  frames[0]!.next({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'wire' });
  frames[0]!.next({ type: 'RUN_FINISHED', runId: 'canonical', threadId: 'thread', outcome: { type: 'success' } });
  expect(await chat.read(receipt)).toMatchObject({ text: '', done: false, status: 'running' });
  saved.onTerminal?.({ status: 'failed', runId: 'canonical', events: [{ kind: 'text', text: 'saved' }] });
  expect(await chat.read(receipt)).toMatchObject({ text: 'saved', done: true, status: 'failed' });
  chat.close();
});

it('reconciles a disconnect from the host status without treating a missing row as success', async () => {
  const { chat, transport } = fixture(async (_input, handlers) => {
    handlers.onError(new Error('connection lost'));
    return { runId: 'live' };
  });
  const receipt = await chat.send({ text: 'hello' });
  expect(await chat.read(receipt)).toMatchObject({ status: 'disconnected', done: false });
  const cursor = (await chat.read(receipt)).cursor;
  let lookups = 0;
  transport.fetchRunStatus = async () => ++lookups === 1 ? null : 'failed';
  expect(await chat.read({ ...receipt, cursor, waitMs: 3000 })).toMatchObject({ status: 'failed', done: true });
  expect(lookups).toBe(2);
  chat.close();
});
