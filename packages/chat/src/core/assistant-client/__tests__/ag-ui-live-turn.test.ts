import {
  EventType, type AGUIEvent, type RunAgentInput, type RunFinishedEvent, type RunStartedEvent,
  type TextMessageContentEvent,
} from '@ag-ui/core';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgUiLiveTurn, type AgUiLiveTurnPorts } from '../ag-ui-transport.js';

const input: RunAgentInput = { threadId: 'thread', runId: 'initial', state: null,
  messages: [], tools: [], context: [], forwardedProps: {} };
const text = ({ delta }: { delta: string }): TextMessageContentEvent => ({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm', delta });
const start = ({ runId = 'initial' }: { runId?: string }): RunStartedEvent => ({ type: EventType.RUN_STARTED, threadId: 'thread', runId });
const finish = ({ runId = 'initial' }: { runId?: string }): RunFinishedEvent => ({ type: EventType.RUN_FINISHED, threadId: 'thread', runId });
const pause = (_required: Record<string, never>): RunFinishedEvent => ({ type: EventType.RUN_FINISHED, threadId: 'thread', runId: 'initial',
  outcome: { type: 'interrupt', interrupts: [{ id: 'challenge', reason: 'confirmation', message: 'Publish' }] } });
const encode = ({ events }: { events: AGUIEvent[] }): string => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
const reply = ({ events }: { events: AGUIEvent[] }): Response => new Response(encode({ events }));

function deferred<T>(_required: Record<string, never>) {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function stream(_required: Record<string, never>) {
  let push!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start(controller) { push = controller; }, cancel });
  return { response: new Response(body), cancel,
    bytes: ({ value }: { value: string }) => push.enqueue(new TextEncoder().encode(value)),
    events: ({ events }: { events: AGUIEvent[] }) => push.enqueue(new TextEncoder().encode(encode({ events }))),
    close: () => push.close() };
}

function setup({ ports = {}, confirmation = {}, signal = new AbortController().signal, idleTimeoutMs = 100_000, approvalTimeoutMs = 60_000 }: {
  ports?: Partial<AgUiLiveTurnPorts>; signal?: AbortSignal; idleTimeoutMs?: number; approvalTimeoutMs?: number;
  confirmation?: Partial<NonNullable<Parameters<typeof createAgUiLiveTurn>[0]['confirmation']>>;
}) {
  const onEvent = vi.fn();
  const onFailure = vi.fn();
  const onDone = vi.fn();
  const onStop = vi.fn();
  const request = vi.fn(async () => reply({ events: [start({}), text({ delta: 'Hello' }), finish({})] }));
  const headers = vi.fn(async () => ({ 'X-Page': 'bound' }));
  const refusal = vi.fn(async ({ response }: { response: Response }) => ({ status: response.status }));
  const cancel = vi.fn(async (_required: { input: RunAgentInput }) => {});
  const onConfirmation = vi.fn();
  const deliver = vi.fn();
  const turn = createAgUiLiveTurn({ signal, idleTimeoutMs, approvalTimeoutMs, ports: {
    headers, request, refusal, onEvent, onFailure, onDone, onStop, ...ports,
  }, confirmation: { mintId: () => 'resume-1', cancel, onConfirmation, acceptConfirmation: () => true, ...confirmation },
  browser: { toolCallName: 'page.action', maxToolArgsChars: 2000, deliver } });
  return { turn, onEvent, onFailure, onDone, onStop, request, headers, refusal, cancel, onConfirmation, deliver };
}

afterEach(() => { vi.useRealTimers(); });

it.each([
  { idleTimeoutMs: 0, approvalTimeoutMs: 1 },
  { idleTimeoutMs: -1, approvalTimeoutMs: 1 },
  { idleTimeoutMs: 1.5, approvalTimeoutMs: 1 },
  { idleTimeoutMs: NaN, approvalTimeoutMs: 1 },
  { idleTimeoutMs: Infinity, approvalTimeoutMs: 1 },
  { idleTimeoutMs: 2_147_483_648, approvalTimeoutMs: 1 },
  { idleTimeoutMs: 1, approvalTimeoutMs: 0 },
  { idleTimeoutMs: 1, approvalTimeoutMs: 1.5 },
  { idleTimeoutMs: 1, approvalTimeoutMs: 2_147_483_648 },
])('rejects unsafe live-turn timer bounds %j before acquiring headers', bounds => {
  const headers = vi.fn(async () => ({}));
  expect(() => setup({ ...bounds, ports: { headers } })).toThrow(
    new RangeError('Live turn idle and approval timeouts must be positive timer-safe integer milliseconds'));
  expect(headers).not.toHaveBeenCalled();
});

it('handles a text-only host without optional live bindings and refuses unsupported interrupts', async () => {
  const onDone = vi.fn();
  const onFailure = vi.fn();
  const onEvent = vi.fn();
  const turn = createAgUiLiveTurn({ signal: new AbortController().signal, idleTimeoutMs: 1000, approvalTimeoutMs: 1000,
    ports: { headers: async () => ({}), request: async () => reply({ events: [start({}), text({ delta: 'Before' }), pause({})] }),
      refusal: async () => 'refused', onEvent, onDone, onFailure, onStop: () => {} } });
  expect(await turn.answer({ interruptId: 'absent', allow: true })).toBe(false);
  await turn.startSegment({ input }).completed;
  expect(onEvent).toHaveBeenCalledExactlyOnceWith({ event: { kind: 'text', text: 'Before' } }, {});
  expect(onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'invalid-interrupt' } }, {});
  expect(onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [{ kind: 'text', text: 'Before' }] }, {});
});

it('reports a resume ID failure and revokes the parked card without another POST', async () => {
  const error = new Error('resume id unavailable');
  const s = setup({ ports: { request: async () => reply({ events: [start({}), pause({})] }) },
    confirmation: { mintId: () => { throw error; } } });
  await s.turn.startSegment({ input }).completed;
  expect(await s.turn.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'request', error } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  expect(await s.turn.answer({ interruptId: 'challenge', allow: false })).toBe(false);
  expect(s.cancel).not.toHaveBeenCalled();
});

it('honors Stop while an older card is cleared before replacement delivery starts', async () => {
  const request = vi.fn(async () => reply({ events: [start({}), pause({})] }));
  const s = setup({ ports: { request }, confirmation: { onConfirmation: ({ interrupt }) => {
    if (interrupt === null) s.turn.stop({});
  } } });
  await s.turn.startSegment({ input }).completed;
  const replacement = s.turn.startSegment({ input: { ...input, runId: 'replacement' } });
  expect(await replacement.accepted).toBe(false);
  await replacement.completed;
  expect(request).toHaveBeenCalledTimes(1);
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onStop).toHaveBeenCalledExactlyOnceWith({}, {});
});

it('settles once when a host Stop callback synchronously fails an answer to its parked card', async () => {
  const error = new Error('answer id unavailable');
  let answer: Promise<boolean> | undefined;
  const s = setup({ ports: { request: async () => reply({ events: [start({}), pause({})] }),
    onStop: () => { answer = s.turn.answer({ interruptId: 'challenge', allow: false }); } },
    confirmation: { mintId: () => { throw error; } } });
  await s.turn.startSegment({ input }).completed;
  s.turn.stop({});
  expect(await answer).toBe(false);
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'request', error } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  expect(s.cancel).not.toHaveBeenCalled();
});

it.each([0, 1, 2, 3, 4])('cancels the response when Stop lands during response handoff after %i microtasks', async steps => {
  const pending = deferred<Response>({});
  const called = deferred<void>({});
  const controller = new AbortController();
  const body = stream({});
  const s = setup({ signal: controller.signal, ports: { request: () => { called.resolve(); return pending.promise; } } });
  const segment = s.turn.startSegment({ input });
  await called.promise;
  pending.resolve(body.response);
  for (let step = 0; step < steps; step++) await Promise.resolve();
  controller.abort();
  await segment.completed;
  await vi.waitFor(() => expect(body.cancel).toHaveBeenCalledOnce());
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
  expect(s.onStop).toHaveBeenCalledExactlyOnceWith({}, {});
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onEvent).not.toHaveBeenCalled();
});

it('settles one text-only transcript after its matching start and consumes coalesced late frames', async () => {
  const request = async () => reply({ events: [text({ delta: 'before' }), { ...start({}), threadId: 'foreign' },
    text({ delta: 'foreign' }), start({}), text({ delta: 'Hello' }), { type: EventType.CUSTOM, name: 'usage', value: 'secret' },
    { type: EventType.RAW, event: 'private' }, { ...finish({}), runId: 'foreign' },
    text({ delta: ' world' }), finish({}), text({ delta: 'late' })] });
  const s = setup({ ports: { request } });
  const segment = s.turn.startSegment({ input });
  expect(await segment.accepted).toBe(true);
  await segment.completed;
  expect(s.onEvent.mock.calls).toEqual([[{ event: { kind: 'text', text: 'Hello' } }, {}],
    [{ event: { kind: 'text', text: ' world' } }, {}]]);
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'finished',
    events: [{ kind: 'text', text: 'Hello' }, { kind: 'text', text: ' world' }] }, {});
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onStop).not.toHaveBeenCalled();
});

it('reports empty success separately from truncated-body failure without choosing retry policy', async () => {
  const empty = setup({ ports: { request: async () => reply({ events: [start({}), text({ delta: '  ' }), finish({})] }) } });
  await empty.turn.startSegment({ input }).completed;
  expect(empty.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'no-reply' } }, {});
  expect(empty.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [{ kind: 'text', text: '  ' }] }, {});
  const truncated = setup({ ports: { request: async () => reply({ events: [start({}), text({ delta: 'partial' })] }) } });
  await truncated.turn.startSegment({ input }).completed;
  expect(truncated.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'incomplete' } }, {});
  expect(truncated.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [{ kind: 'text', text: 'partial' }] }, {});
});

it('reports one run error and ignores a following terminal and text', async () => {
  const event: AGUIEvent = { type: EventType.RUN_ERROR, code: 'NO_REPLY', message: 'provider detail' };
  const s = setup({ ports: { request: async () => reply({ events: [start({}), event, finish({}), text({ delta: 'late' })] }) } });
  await s.turn.startSegment({ input }).completed;
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'run', event } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  expect(s.onEvent).not.toHaveBeenCalled();
});

it('hands refusal parsing to the host before streaming and reports false acceptance once', async () => {
  const response = new Response('{"error":"owner-safe refusal"}', { status: 429 });
  const s = setup({ ports: { request: async () => response } });
  const segment = s.turn.startSegment({ input });
  expect(await segment.accepted).toBe(false);
  await segment.completed;
  expect(s.refusal).toHaveBeenCalledOnce();
  expect(s.refusal.mock.calls[0]![0].response).toBe(response);
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'refusal', error: { status: 429 } } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
});

it('classifies header and request failures separately from invalid stream data', async () => {
  const error = new Error('attachment unavailable');
  const s = setup({ ports: { headers: async () => { throw error; } } });
  const segment = s.turn.startSegment({ input });
  expect(await segment.accepted).toBe(false);
  await segment.completed;
  expect(s.request).not.toHaveBeenCalled();
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'request', error } }, {});
  const network = setup({ ports: { request: async () => { throw error; } } });
  await network.turn.startSegment({ input }).completed;
  expect(network.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'request', error } }, {});
  const invalid = setup({ ports: { request: async () => new Response('data: {"type":"not-an-event"}\n\n') } });
  const accepted = invalid.turn.startSegment({ input });
  expect(await accepted.accepted).toBe(true);
  await accepted.completed;
  expect(invalid.onFailure).toHaveBeenCalledOnce();
  expect(invalid.onFailure.mock.calls[0]![0].failure.kind).toBe('stream');
  expect(invalid.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
});

it('stops header acquisition immediately and never posts after the attachment resolves', async () => {
  const pending = deferred<HeadersInit>({});
  const controller = new AbortController();
  const s = setup({ signal: controller.signal, ports: { headers: () => pending.promise } });
  const segment = s.turn.startSegment({ input });
  controller.abort();
  expect(await segment.accepted).toBe(false);
  await segment.completed;
  pending.resolve({ 'X-Page': 'late' });
  await Promise.resolve();
  expect(s.request).not.toHaveBeenCalled();
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onStop).toHaveBeenCalledOnce();
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
});

it('cancels a response returned by a request that ignored Stop', async () => {
  const pending = deferred<Response>({});
  const called = deferred<Record<string, never>>({});
  const s = setup({ ports: { request: () => { called.resolve({}); return pending.promise; } } });
  const segment = s.turn.startSegment({ input });
  await called.promise;
  s.turn.stop({});
  expect(await segment.accepted).toBe(false);
  await segment.completed;
  const late = stream({});
  pending.resolve(late.response);
  await vi.waitFor(() => expect(late.cancel).toHaveBeenCalledOnce());
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onDone).toHaveBeenCalledOnce();
});

it('never starts an already-aborted turn and makes Stop idempotent', async () => {
  const controller = new AbortController();
  controller.abort();
  const s = setup({ signal: controller.signal });
  const segment = s.turn.startSegment({ input });
  expect(await segment.accepted).toBe(false);
  await segment.completed;
  s.turn.stop({});
  expect(s.headers).not.toHaveBeenCalled();
  expect(s.request).not.toHaveBeenCalled();
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
  expect(s.onStop).toHaveBeenCalledOnce();
});

it('arms idle before headers and stops a hanging refusal parser', async () => {
  vi.useFakeTimers();
  const pending = deferred<HeadersInit>({});
  const s = setup({ idleTimeoutMs: 100, ports: { headers: () => pending.promise } });
  const segment = s.turn.startSegment({ input });
  await vi.advanceTimersByTimeAsync(100);
  await segment.completed;
  expect(await segment.accepted).toBe(false);
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'timeout' } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  const refusal = deferred<unknown>({});
  const other = setup({ idleTimeoutMs: 100, ports: { request: async () => new Response('', { status: 403 }), refusal: () => refusal.promise } });
  const refused = other.turn.startSegment({ input });
  await vi.advanceTimersByTimeAsync(100);
  await refused.completed;
  expect(await refused.accepted).toBe(false);
  expect(other.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'timeout' } }, {});
  refusal.reject(new Error('late body failure'));
  await Promise.resolve();
  expect(other.onDone).toHaveBeenCalledOnce();
});

it('resets idle on heartbeat and split-frame bytes before an event is complete', async () => {
  vi.useFakeTimers();
  const body = stream({});
  const s = setup({ idleTimeoutMs: 100, ports: { request: async () => body.response } });
  const segment = s.turn.startSegment({ input });
  expect(await segment.accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(80);
  body.bytes({ value: ': heartbeat\n\n' });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(80);
  body.bytes({ value: 'data: {"type":"RUN_STARTED",' });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(80);
  expect(s.onDone).not.toHaveBeenCalled();
  expect(s.onEvent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  await segment.completed;
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'timeout' } }, {});
  expect(body.cancel).toHaveBeenCalledOnce();
});

it('parks across body completion then resumes the same transcript with HTTP acceptance before EOF', async () => {
  const resumed = stream({});
  const requests: RunAgentInput[] = [];
  const s = setup({ ports: { request: async ({ input: wire }) => {
    requests.push(wire);
    return wire.runId === 'initial' ? reply({ events: [start({}), text({ delta: 'Before ' }), pause({}), text({ delta: 'hidden' })] }) : resumed.response;
  } } });
  await s.turn.startSegment({ input }).completed;
  expect(s.onDone).not.toHaveBeenCalled();
  const answer = s.turn.answer({ interruptId: 'challenge', allow: true });
  expect(s.turn.answer({ interruptId: 'challenge', allow: false })).toBe(answer);
  expect(await answer).toBe(true);
  expect(s.onDone).not.toHaveBeenCalled();
  resumed.events({ events: [start({ runId: 'resume-1' }), text({ delta: 'after' }), finish({ runId: 'resume-1' })] });
  await vi.waitFor(() => expect(s.onDone).toHaveBeenCalledOnce());
  expect(requests).toEqual([input, { threadId: 'thread', runId: 'resume-1', parentRunId: 'initial',
    state: null, messages: [], tools: [], context: [], resume: [{ interruptId: 'challenge', status: 'resolved', payload: 'allow' }] }]);
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'finished',
    events: [{ kind: 'text', text: 'Before ' }, { kind: 'text', text: 'after' }] }, {});
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.cancel).not.toHaveBeenCalled();
});

it('keeps the approval deadline while resume headers hang and cancels an unanswered timeout', async () => {
  vi.useFakeTimers();
  const headers = deferred<HeadersInit>({});
  let count = 0;
  const s = setup({ idleTimeoutMs: 100, approvalTimeoutMs: 60, ports: { headers: async () => ++count === 1 ? {} : headers.promise,
    request: async () => reply({ events: [start({}), pause({})] }) } });
  await s.turn.startSegment({ input }).completed;
  await vi.advanceTimersByTimeAsync(40);
  const answer = s.turn.answer({ interruptId: 'challenge', allow: true });
  await vi.advanceTimersByTimeAsync(20);
  expect(await answer).toBe(false);
  expect(s.cancel).not.toHaveBeenCalled();
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'timeout' } }, {});
  const parked = setup({ idleTimeoutMs: 100, approvalTimeoutMs: 60, ports: { request: async () => reply({ events: [start({}), pause({})] }) } });
  await parked.turn.startSegment({ input }).completed;
  await vi.advanceTimersByTimeAsync(60);
  expect(parked.cancel).toHaveBeenCalledExactlyOnceWith({ input: { threadId: 'thread', runId: 'resume-1',
    parentRunId: 'initial', state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: 'challenge', status: 'cancelled' }] } }, {});
  expect(parked.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
});

it('retires host page work before sending Stop cancellation and settles without awaiting it', async () => {
  const order: string[] = [];
  const pending = deferred<void>({});
  const turn = createAgUiLiveTurn({ signal: new AbortController().signal, idleTimeoutMs: 100, approvalTimeoutMs: 60,
    ports: { headers: async () => ({}), request: async () => reply({ events: [start({}), pause({})] }),
      refusal: async () => 'refused', onEvent: () => {}, onFailure: () => {},
      onStop: () => { order.push('retire'); }, onDone: () => { order.push('done'); } },
    confirmation: { mintId: () => 'cancel', acceptConfirmation: () => true, onConfirmation: () => {},
      cancel: () => { order.push('cancel'); return pending.promise; } } });
  await turn.startSegment({ input }).completed;
  turn.stop({});
  turn.stop({});
  expect(order).toEqual(['retire', 'cancel', 'done']);
  expect(await turn.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  pending.reject(new Error('offline'));
  await Promise.resolve();
  expect(order).toEqual(['retire', 'cancel', 'done']);
});

it('rejects unsupported interrupts instead of treating a pause as successful empty completion', async () => {
  const s = setup({ ports: { request: async () => reply({ events: [start({}), { ...pause({}),
    outcome: { type: 'interrupt', interrupts: [{ id: 'other', reason: 'other' }] } }] }) } });
  await s.turn.startSegment({ input }).completed;
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'invalid-interrupt' } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  expect(s.onConfirmation).not.toHaveBeenCalled();
});

it('deduplicates browser effects across resume and excludes all executable data from the transcript', async () => {
  const tool: AGUIEvent[] = [{ type: EventType.TOOL_CALL_START, toolCallId: 'call', toolCallName: 'page.action' },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: 'call', delta: JSON.stringify({ runId: 'logical', invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } }) },
    { type: EventType.TOOL_CALL_END, toolCallId: 'call' }];
  const s = setup({ ports: { request: async ({ input: wire }) => reply({ events: wire.runId === 'initial'
    ? [start({}), ...tool, pause({})] : [start({ runId: 'resume-1' }), ...tool, text({ delta: 'Clicked' }), finish({ runId: 'resume-1' })] }) } });
  await s.turn.startSegment({ input }).completed;
  expect(await s.turn.answer({ interruptId: 'challenge', allow: true })).toBe(true);
  await vi.waitFor(() => expect(s.onDone).toHaveBeenCalledOnce());
  expect(s.deliver).toHaveBeenCalledExactlyOnceWith({ runId: 'logical', action: {
    invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'finished', events: [{ kind: 'text', text: 'Clicked' }] }, {});
  expect(JSON.stringify(s.onEvent.mock.calls)).not.toContain('page.click');
  expect(JSON.stringify(s.onDone.mock.calls)).not.toContain('challenge');
});

it('refuses concurrent and reused segments without posting another provider turn', async () => {
  const body = stream({});
  const request = vi.fn(async () => body.response);
  const s = setup({ ports: { request } });
  const first = s.turn.startSegment({ input });
  expect(await first.accepted).toBe(true);
  expect(await s.turn.startSegment({ input: { ...input, runId: 'concurrent' } }).accepted).toBe(false);
  body.events({ events: [start({}), pause({})] });
  await first.completed;
  expect(await s.turn.startSegment({ input }).accepted).toBe(false);
  expect(await s.turn.startSegment({ input: { ...input, threadId: 'foreign', runId: 'foreign' } }).accepted).toBe(false);
  expect(s.onDone).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
  s.turn.stop({});
});

it('latches settlement before reentrant host completion and propagates only the terminal result', async () => {
  const done = vi.fn();
  const s = setup({ ports: { request: async () => reply({ events: [start({}), text({ delta: 'ok' }), { ...finish({}), result: { reason: 'navigation' } }] }),
    onDone: required => { done(required); s.turn.stop({}); } } });
  await s.turn.startSegment({ input }).completed;
  expect(done).toHaveBeenCalledExactlyOnceWith({ outcome: 'finished', events: [{ kind: 'text', text: 'ok' }], result: { reason: 'navigation' } });
  expect(s.onStop).not.toHaveBeenCalled();
  expect(s.onFailure).not.toHaveBeenCalled();
});

it('allows an immediate answer from the card callback without losing the resume or cancelling it', async () => {
  const request = vi.fn(async ({ input: wire }: { input: RunAgentInput }) => reply({ events: wire.runId === 'initial'
    ? [start({}), pause({})] : [start({ runId: 'resume-1' }), text({ delta: 'Allowed' }), finish({ runId: 'resume-1' })] }));
  let answer: Promise<boolean> | undefined;
  const s = setup({ ports: { request }, confirmation: { onConfirmation: ({ interrupt }) => {
    if (interrupt) answer = s.turn.answer({ interruptId: interrupt.interruptId, allow: true });
  } } });
  await s.turn.startSegment({ input }).completed;
  expect(await answer).toBe(true);
  await vi.waitFor(() => expect(s.onDone).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledTimes(2);
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'finished', events: [{ kind: 'text', text: 'Allowed' }] }, {});
  expect(s.cancel).not.toHaveBeenCalled();
});

it('allows Stop from the card callback and sends one cancellation before final disposal', async () => {
  const s = setup({ ports: { request: async () => reply({ events: [start({}), pause({}), text({ delta: 'late' })] }) },
    confirmation: { onConfirmation: ({ interrupt }) => { if (interrupt) s.turn.stop({}); } } });
  await s.turn.startSegment({ input }).completed;
  expect(s.cancel).toHaveBeenCalledOnce();
  expect(s.cancel.mock.calls[0]![0].input.resume).toEqual([{ interruptId: 'challenge', status: 'cancelled' }]);
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
  expect(s.onFailure).not.toHaveBeenCalled();
  expect(s.onEvent).not.toHaveBeenCalled();
});

it('settles a refused resume once and cannot reopen its consumed card', async () => {
  const request = vi.fn(async ({ input: wire }: { input: RunAgentInput }) => wire.runId === 'initial'
    ? reply({ events: [start({}), pause({})] }) : new Response('expired', { status: 410 }));
  const s = setup({ ports: { request } });
  await s.turn.startSegment({ input }).completed;
  const answer = s.turn.answer({ interruptId: 'challenge', allow: false });
  expect(await answer).toBe(false);
  expect(await s.turn.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
  expect(s.onFailure).toHaveBeenCalledExactlyOnceWith({ failure: { kind: 'refusal', error: { status: 410 } } }, {});
  expect(s.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  expect(s.cancel).not.toHaveBeenCalled();
});

it('uses the host headers and a segment signal without allowing header acquisition to post after reentrant Stop', async () => {
  const request = vi.fn(async (_required: { input: RunAgentInput; headers: HeadersInit; signal: AbortSignal }) =>
    reply({ events: [start({}), text({ delta: 'ok' }), finish({})] }));
  const s = setup({ ports: { request } });
  await s.turn.startSegment({ input }).completed;
  const actual = request.mock.calls[0]![0];
  expect(actual.input).toBe(input);
  expect(actual.headers).toEqual({ 'X-Page': 'bound' });
  expect(actual.signal.aborted).toBe(true);
  expect(s.headers).toHaveBeenCalledExactlyOnceWith({ signal: actual.signal }, {});
  const stopped = setup({ ports: { headers: async () => { stopped.turn.stop({}); return { 'X-Page': 'late' }; } } });
  const segment = stopped.turn.startSegment({ input });
  await segment.completed;
  expect(await segment.accepted).toBe(false);
  expect(stopped.request).not.toHaveBeenCalled();
  expect(stopped.onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'stopped', events: [] }, {});
});
