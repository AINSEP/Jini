import { expect, test, vi } from 'vitest';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createAgUiFetchAgent } from '../ag-ui-fetch-agent.js';
import { createAgUiRunClient } from '../ag-ui-transport.js';

const input: RunAgentInput = { threadId: 'thread', runId: 'run', state: null, messages: [], tools: [], context: [], forwardedProps: {} };
const names = { usage: 'usage', status: 'status', extensionPrefix: 'ext.' };

test('joins split SSE frames, ignores comments and delivers the first event before response completion', async () => {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start(controller) { push = controller; } });
  const request = vi.fn(async () => new Response(body));
  const agent = createAgUiFetchAgent({ request });
  const observer = { next: vi.fn(), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  const bytes = new TextEncoder();
  push!.enqueue(bytes.encode(': heartbeat\n\ndata: {"type":"TEXT_MESSAGE_CON'));
  push!.enqueue(bytes.encode('TENT","messageId":"m","delta":"hello"}\n'));
  expect(observer.next).not.toHaveBeenCalled();
  push!.enqueue(bytes.encode('\n'));
  await vi.waitFor(() => expect(observer.next).toHaveBeenCalledWith({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'hello' }));
  expect(observer.complete).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith({ input, signal: agent.abortController.signal });
  push!.close();
  await vi.waitFor(() => expect(observer.complete).toHaveBeenCalledOnce());
  expect(observer.next).toHaveBeenCalledOnce();
  expect(observer.error).not.toHaveBeenCalled();
});

test('reports byte activity before a split event completes', async () => {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start(controller) { push = controller; } });
  const order: string[] = [];
  const onBytes = vi.fn(({ byteLength }: { byteLength: number }) => { order.push(`bytes:${byteLength}`); });
  const agent = createAgUiFetchAgent({ request: async () => new Response(body) }, { onBytes });
  const observer = { next: vi.fn(() => { order.push('event'); }), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  const bytes = new TextEncoder();
  const heartbeat = bytes.encode(': heartbeat\n\n');
  const prefix = bytes.encode('data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"m",');
  const suffix = bytes.encode('"delta":"hi"}\n\n');
  push!.enqueue(heartbeat);
  push!.enqueue(new Uint8Array(0));
  push!.enqueue(prefix);
  await vi.waitFor(() => expect(onBytes).toHaveBeenCalledTimes(2));
  expect(observer.next).not.toHaveBeenCalled();
  push!.enqueue(suffix);
  await vi.waitFor(() => expect(observer.next).toHaveBeenCalledOnce());
  expect(observer.next).toHaveBeenCalledWith({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta: 'hi' });
  expect(order).toEqual([`bytes:${heartbeat.byteLength}`, `bytes:${prefix.byteLength}`, `bytes:${suffix.byteLength}`, 'event']);
  push!.close();
  await vi.waitFor(() => expect(observer.complete).toHaveBeenCalledOnce());
});

test('uses the supplied controller and cancels the reader once', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ cancel });
  const abortController = new AbortController();
  const request = vi.fn(async () => new Response(body));
  const agent = createAgUiFetchAgent({ request }, { abortController });
  expect(agent.abortController).toBe(abortController);
  const observer = { next: vi.fn(), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  await vi.waitFor(() => expect(body.locked).toBe(true));
  expect(request).toHaveBeenCalledWith({ input, signal: abortController.signal });
  abortController.abort();
  await vi.waitFor(() => expect(observer.error).toHaveBeenCalledOnce());
  agent.abortRun();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(cancel).toHaveBeenCalledOnce();
  expect(observer.next).not.toHaveBeenCalled();
  expect(observer.complete).not.toHaveBeenCalled();
  expect(observer.error).toHaveBeenCalledOnce();
});

test('abort cancels the response reader and releases its lock', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ cancel });
  const agent = createAgUiFetchAgent({ request: async () => new Response(body) });
  const observer = { next: vi.fn(), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  await vi.waitFor(() => expect(body.locked).toBe(true));
  agent.abortRun();
  await vi.waitFor(() => expect(observer.error).toHaveBeenCalledOnce());
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  expect(observer.complete).not.toHaveBeenCalled();
});

test('reports a host refusal once with fixed copy and an incident reference', async () => {
  const refusal = new Error('Request refused by host');
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  const agent = createAgUiFetchAgent({ request: async () => { throw refusal; } }, { reporter });
  const observer = { next: vi.fn(), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  await vi.waitFor(() => expect(observer.error).toHaveBeenCalledOnce());
  expect(observer.error.mock.calls[0]?.[0]).toMatchObject({ message: "Could not start the assistant response. Send the message again. (error ERR-1111-1111-1111-0001)" });
  expect(reports).toHaveLength(1);
  expect(observer.error.mock.calls[0]?.[0]).not.toHaveProperty("cause");
  expect(observer.next).not.toHaveBeenCalled();
  expect(observer.complete).not.toHaveBeenCalled();
});

test('reports a response without a body as a missing event stream, once', async () => {
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  const agent = createAgUiFetchAgent({ request: async () => new Response(null, { status: 204 }) }, { reporter });
  const observer = { next: vi.fn(), error: vi.fn(), complete: vi.fn() };
  agent.run(input).subscribe(observer);
  await vi.waitFor(() => expect(observer.error).toHaveBeenCalledOnce());
  expect(observer.error.mock.calls[0]![0]).toMatchObject({ message: "The assistant response had no event stream. Send the message again. (error ERR-1111-1111-1111-0001)" });
  expect(reports).toHaveLength(1);
  expect(observer.next).not.toHaveBeenCalled();
  expect(observer.complete).not.toHaveBeenCalled();
});

test('an event failing EventSchemas ends once without reaching the observer or transcript', async () => {
  const observe = vi.fn(() => false);
  const client = createAgUiRunClient({ ports: { endpoint: '/agent', runIdPrefix: 'ag-', customEventNames: names,
    mintId: () => 'id', observe, createAgent: () => createAgUiFetchAgent({ request: async () => new Response(
      'data: {"type":"RUN_STARTED","threadId":"thread","runId":"run"}\n\ndata: {"type":"CUSTOM","value":42}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","messageId":"m","delta":"unread"}\n\n') }) } });
  const handlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  await client.startAgUiRun({ input: { history: [], signal: new AbortController().signal }, handlers });
  await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalledOnce());
  expect(observe).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledWith({ threadId: 'id', event: { type: EventType.RUN_STARTED, threadId: 'thread', runId: 'run' }, input: expect.objectContaining({ threadId: 'id' }) }, {});
  expect(handlers.onEvent).not.toHaveBeenCalled();
  expect(handlers.onDone).toHaveBeenCalledOnce();
  expect(handlers.onDone).toHaveBeenCalledWith([]);
});
