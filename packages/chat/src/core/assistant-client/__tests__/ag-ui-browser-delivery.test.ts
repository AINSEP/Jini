import { EventType, type AGUIEvent, type RunAgentInput, type RunStartedEvent } from '@ag-ui/core';
import { expect, it, vi } from 'vitest';
import { createAgUiBrowserDelivery, createAgUiFetchAgent } from '../ag-ui-transport.js';
import { createAgUiTextSegment } from '../../ag-ui/server.js';

const wire = { threadId: 'thread', runId: 'segment' };
const invocation = { runId: 'logical', invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } };

function started({ threadId = wire.threadId, runId = wire.runId }: { threadId?: string; runId?: string }): RunStartedEvent {
  return { type: EventType.RUN_STARTED, threadId, runId };
}

function call({ id = 'call', name = 'host.page_action', value = invocation }: {
  id?: string; name?: string; value?: unknown;
}): AGUIEvent[] {
  const json = JSON.stringify(value);
  const split = Math.floor(json.length / 2);
  return [
    { type: EventType.TOOL_CALL_START, toolCallId: id, toolCallName: name },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: json.slice(0, split) },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: json.slice(split) },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ];
}

function setup({ maxToolArgsChars = 1000, controller = new AbortController() }: {
  maxToolArgsChars?: number; controller?: AbortController;
}) {
  const deliver = vi.fn();
  const delivery = createAgUiBrowserDelivery({ toolCallName: 'host.page_action', maxToolArgsChars,
    signal: controller.signal, deliver });
  const segment = delivery.beginSegment(wire);
  const send = (events: AGUIEvent[]): void => { for (const event of events) segment.observe({ event }); };
  return { deliver, delivery, segment, send, controller };
}

it('delivers only a complete allowed call after the matching start', () => {
  const { send, deliver, segment } = setup({});
  send(call({}));
  send([started({ threadId: 'foreign' }), ...call({})]);
  send([started({ runId: 'foreign' }), ...call({})]);
  expect(deliver).not.toHaveBeenCalled();
  send([started({}), ...call({ name: 'model.page_action' })]);
  const frames = call({});
  send(frames.slice(0, -1));
  expect(deliver).not.toHaveBeenCalled();
  expect(segment.observe({ event: frames.at(-1)! })).toBe(true);
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ runId: 'logical',
    action: { invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } } }, {});
});

it('consumes tool frames without passing tool arguments or results into the transcript', () => {
  const { segment, send, deliver } = setup({});
  send([started({})]);
  for (const event of call({ name: 'unregistered' })) expect(segment.observe({ event })).toBe(true);
  expect(segment.observe({ event: { type: EventType.TOOL_CALL_RESULT,
    toolCallId: 'call', messageId: 'result', content: 'private', role: 'tool' } })).toBe(true);
  expect(segment.observe({ event: { type: EventType.CUSTOM, name: 'page_action', value: invocation } })).toBe(false);
  expect(segment.observe({ event: { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'text', delta: 'hello' } })).toBe(false);
  segment.close({});
  for (const event of call({})) expect(segment.observe({ event })).toBe(true);
  expect(deliver).not.toHaveBeenCalled();
});

it('drops malformed, mismatched and blank delivery envelopes without pinning their run', () => {
  const { send, deliver } = setup({});
  send([started({})]);
  const untrusted = { ...invocation, runId: 'untrusted' };
  for (const value of [null, [], { ...untrusted, invocationId: 'other' }, { ...invocation, runId: '' },
    { ...untrusted, capabilityId: '' }, { ...untrusted, input: [] }, { ...untrusted, input: null }]) send(call({ value }));
  expect(deliver).not.toHaveBeenCalled();
  send(call({}));
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('drops broken JSON and oversized arguments but accepts an envelope exactly at the bound', () => {
  const { send, deliver } = setup({ maxToolArgsChars: JSON.stringify(invocation).length });
  send([started({}), { type: EventType.TOOL_CALL_START, toolCallId: 'broken', toolCallName: 'host.page_action' },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: 'broken', delta: '{' },
    { type: EventType.TOOL_CALL_END, toolCallId: 'broken' },
    ...call({ value: { ...invocation, extra: 'overflow' } })]);
  expect(deliver).not.toHaveBeenCalled();
  send(call({}));
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('pins one logical run and suppresses repeated invocations across approval resume segments', () => {
  const { send, deliver, delivery } = setup({});
  send([started({}), ...call({}), ...call({})]);
  send([{ type: EventType.RUN_FINISHED, ...wire, outcome: { type: 'interrupt',
    interrupts: [{ id: 'approval', reason: 'confirmation' }] } }]);
  const resumed = delivery.beginSegment({ ...wire, runId: 'resume' });
  for (const event of [started({ runId: 'resume' }), ...call({}),
    ...call({ id: 'foreign', value: { ...invocation, invocationId: 'foreign', runId: 'other-run' } }),
    ...call({ id: 'next', value: { ...invocation, invocationId: 'next' } })]) resumed.observe({ event });
  expect(deliver.mock.calls).toEqual([
    [{ runId: 'logical', action: { invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } } }, {}],
    [{ runId: 'logical', action: { invocationId: 'next', capabilityId: 'page.click', input: { handle: 'button' } } }, {}],
  ]);
});

it('closes terminal segments and ignores foreign terminals', () => {
  for (const terminal of [{ type: EventType.RUN_FINISHED, ...wire },
    { type: EventType.RUN_ERROR, message: 'Stopped by host' }] satisfies AGUIEvent[]) {
    const { send, deliver } = setup({});
    send([started({}), { type: EventType.RUN_FINISHED, ...wire, runId: 'foreign' }, ...call({})]);
    expect(deliver).toHaveBeenCalledTimes(1);
    send([terminal, started({}), ...call({ id: 'late', value: { ...invocation, invocationId: 'late' } })]);
    expect(deliver).toHaveBeenCalledTimes(1);
  }
});

it('discards partial calls on replacement and keeps late frames from the old segment inert', () => {
  const { send, delivery, deliver } = setup({});
  send([started({}), ...call({}).slice(0, -1)]);
  const resumed = delivery.beginSegment({ ...wire, runId: 'resume' });
  send([call({}).at(-1)!, started({}), ...call({})]);
  resumed.observe({ event: started({ runId: 'resume' }) });
  resumed.observe({ event: call({}).at(-1)! });
  expect(deliver).not.toHaveBeenCalled();
  for (const event of call({})) resumed.observe({ event });
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('revokes delivery on close, attachment abort and dispose, including future segments', () => {
  for (const stop of ['close', 'abort', 'dispose'] as const) {
    const { send, segment, controller, delivery, deliver } = setup({});
    send([started({}), ...call({}).slice(0, -1)]);
    if (stop === 'close') segment.close({});
    if (stop === 'abort') controller.abort();
    if (stop === 'dispose') delivery.dispose({});
    send([call({}).at(-1)!, started({}), ...call({})]);
    expect(deliver).not.toHaveBeenCalled();
    const next = delivery.beginSegment({ ...wire, runId: 'next' });
    for (const event of [started({ runId: 'next' }), ...call({})]) next.observe({ event });
    expect(deliver).toHaveBeenCalledTimes(stop === 'close' ? 1 : 0);
  }
  const controller = new AbortController();
  controller.abort();
  const { send, deliver } = setup({ controller });
  send([started({}), ...call({})]);
  expect(deliver).not.toHaveBeenCalled();
});

it('records delivery before calling a reentrant or throwing host and never retries an uncertain effect', () => {
  const controller = new AbortController();
  const failure = new Error('Page binding closed');
  const deliver = vi.fn(() => {
    for (const event of call({})) segment.observe({ event });
    throw failure;
  });
  const delivery = createAgUiBrowserDelivery({ toolCallName: 'host.page_action', maxToolArgsChars: 1000,
    signal: controller.signal, deliver });
  const segment = delivery.beginSegment(wire);
  segment.observe({ event: started({}) });
  expect(() => { for (const event of call({})) segment.observe({ event }); }).toThrow(failure);
  for (const event of call({})) segment.observe({ event });
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('requires a finite positive integer argument bound', () => {
  for (const maxToolArgsChars of [0, -1, Infinity, NaN, 1.5]) {
    expect(() => setup({ maxToolArgsChars })).toThrow('Browser tool arguments need a positive safe integer character limit');
  }
});

it('composes with the validated fetch agent and leaves only text available for transcript reduction', async () => {
  const { segment, deliver } = setup({});
  const transcript: AGUIEvent[] = [];
  const events: AGUIEvent[] = [];
  const writer = createAgUiTextSegment({ ...wire, ids: { next: () => 'text' },
    customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext.' },
    writeEvent: ({ event }) => events.push(event), copy: { noReply: 'No reply', interrupted: 'Interrupted' } });
  writer.start({});
  writer.toolCall({ toolCallId: 'call', toolCallName: 'host.page_action', args: JSON.stringify(invocation) });
  writer.text({ delta: 'Done' });
  writer.finish({ outcome: { kind: 'ok', reason: 'done' } });
  events.push(...call({}));
  const agent = createAgUiFetchAgent({ request: async () => new Response(
    events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')) });
  const error = vi.fn();
  const input: RunAgentInput = { ...wire, state: null, messages: [], tools: [], context: [] };
  await agent.run(input).subscribe({ next(event) {
    if (!segment.observe({ event }) && event.type === EventType.TEXT_MESSAGE_CONTENT) transcript.push(event);
  }, error, complete: () => segment.close({}) });
  expect(error).not.toHaveBeenCalled();
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(transcript).toEqual([{ type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'text', delta: 'Done' }]);
});
