import { EventType, type AGUIEvent, type RunAgentInput, type RunFinishedEvent, type RunStartedEvent } from '@ag-ui/core';
import { expect, it, vi } from 'vitest';
import { createAgUiBrowserDelivery, createAgUiConfirmationSession, createAgUiFetchAgent } from '../ag-ui-transport.js';
import type { AgUiConfirmationSessionPorts } from '../ag-ui-transport.js';

const wire = { threadId: 'thread', runId: 'initial' };

it.each(['stop', 'replace'] as const)('does not render an approval when host validation synchronously chooses to %s', async action => {
  const f = setup({ ports: { acceptConfirmation: () => {
    if (action === 'stop') f.session.stop({});
    else f.session.beginSegment({ ...wire, runId: 'replacement' });
    return true;
  } } });
  f.segment.observe({ event: started({}) });
  expect(f.segment.observe({ event: interrupted({}) })).toBe('closed');
  expect(await f.session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(f.onConfirmation).not.toHaveBeenCalled();
  expect(f.resume).not.toHaveBeenCalled();
  expect(f.cancel).not.toHaveBeenCalled();
  f.session.dispose({});
});

function started({ runId = wire.runId }: { runId?: string }): RunStartedEvent {
  return { type: EventType.RUN_STARTED, ...wire, runId };
}

function interrupted({ runId = wire.runId, interruptId = 'challenge' }: {
  runId?: string; interruptId?: string;
}): RunFinishedEvent {
  return { type: EventType.RUN_FINISHED, ...wire, runId, outcome: { type: 'interrupt',
    interrupts: [{ id: interruptId, reason: 'confirmation', message: 'Publish: Make the page visible' }] } };
}

function setup({ ports = {}, controller = new AbortController() }: {
  ports?: Partial<AgUiConfirmationSessionPorts>; controller?: AbortController;
}) {
  const resume = vi.fn(async (_required: { input: RunAgentInput }) => true);
  const cancel = vi.fn(async (_required: { input: RunAgentInput }) => {});
  const onConfirmation = vi.fn();
  const onResumeError = vi.fn();
  let id = 0;
  const session = createAgUiConfirmationSession({ signal: controller.signal, ports: {
    mintId: () => `resume-${++id}`, resume, cancel, acceptConfirmation: () => true,
    onConfirmation, onResumeError, ...ports,
  } });
  const segment = session.beginSegment(wire);
  const park = (): void => {
    expect(segment.observe({ event: started({}) })).toBe('pass');
    expect(segment.observe({ event: interrupted({}) })).toBe('parked');
  };
  return { session, segment, park, resume, cancel, onConfirmation, onResumeError, controller };
}

it('parks only a validated confirmation after the matching segment start', () => {
  const { segment, onConfirmation, park } = setup({});
  expect(segment.observe({ event: interrupted({}) })).toBe('pass');
  segment.observe({ event: { ...started({}), threadId: 'foreign' } });
  segment.observe({ event: started({ runId: 'foreign' }) });
  segment.observe({ event: interrupted({}) });
  expect(onConfirmation).not.toHaveBeenCalled();
  segment.observe({ event: started({}) });
  expect(segment.observe({ event: { ...interrupted({}), threadId: 'foreign' } })).toBe('pass');
  expect(segment.observe({ event: interrupted({ runId: 'foreign' }) })).toBe('pass');
  expect(onConfirmation).not.toHaveBeenCalled();
  park();
  expect(onConfirmation).toHaveBeenCalledExactlyOnceWith({ interrupt: {
    threadId: 'thread', parentRunId: 'initial', interruptId: 'challenge',
    message: 'Publish: Make the page visible',
  } }, {});
  expect(segment.observe({ event: interrupted({}) })).toBe('closed');
});

it('shares the first answer and builds a fresh empty resume on the original thread', async () => {
  let accepted!: (ok: boolean) => void;
  const resume = vi.fn(() => new Promise<boolean>(resolve => { accepted = resolve; }));
  const { session, park } = setup({ ports: { resume } });
  park();
  expect(await session.answer({ interruptId: 'unknown', allow: true })).toBe(false);
  const answer = session.answer({ interruptId: 'challenge', allow: true });
  expect(session.answer({ interruptId: 'challenge', allow: false })).toBe(answer);
  expect(resume).toHaveBeenCalledExactlyOnceWith({ input: {
    ...wire, runId: 'resume-1', parentRunId: 'initial', state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: 'challenge', status: 'resolved', payload: 'allow' }],
  } }, {});
  accepted(true);
  expect(await answer).toBe(true);
  expect(session.answer({ interruptId: 'challenge', allow: false })).toBe(answer);
});

it('correlates each subsequent confirmation to its own resume parent and revokes older answers', async () => {
  const { session, park, resume, cancel, controller } = setup({});
  park();
  expect(await session.answer({ interruptId: 'challenge', allow: false })).toBe(true);
  const segment = session.beginSegment({ ...wire, runId: 'resume-1' });
  segment.observe({ event: started({ runId: 'resume-1' }) });
  expect(segment.observe({ event: interrupted({}) })).toBe('pass');
  expect(segment.observe({ event: interrupted({ runId: 'resume-1', interruptId: 'next' }) })).toBe('parked');
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(await session.answer({ interruptId: 'next', allow: false })).toBe(true);
  expect(resume.mock.calls.map(([{ input }]) => input)).toEqual([
    { ...wire, runId: 'resume-1', parentRunId: 'initial', state: null, messages: [], tools: [], context: [],
      resume: [{ interruptId: 'challenge', status: 'resolved', payload: 'deny' }] },
    { ...wire, runId: 'resume-2', parentRunId: 'resume-1', state: null, messages: [], tools: [], context: [],
      resume: [{ interruptId: 'next', status: 'resolved', payload: 'deny' }] },
  ]);
  controller.abort();
  expect(cancel).not.toHaveBeenCalled();
});

it('sends one independent cancelled resume on Stop without waiting for delivery', async () => {
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const { session, park, resume, onConfirmation, controller } = setup({ ports: { cancel } });
  park();
  controller.abort();
  session.stop({});
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ input: {
    ...wire, runId: 'resume-1', parentRunId: 'initial', state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: 'challenge', status: 'cancelled' }],
  } }, {});
  expect(resume).not.toHaveBeenCalled();
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(onConfirmation.mock.calls).toEqual([
    [{ interrupt: { threadId: 'thread', parentRunId: 'initial', interruptId: 'challenge',
      message: 'Publish: Make the page visible' } }, {}], [{ interrupt: null }, {}],
  ]);
});

it('does not replace an in-flight answer with cancellation or report its late failure', async () => {
  let reject!: (error: Error) => void;
  const resume = vi.fn(() => new Promise<boolean>((_resolve, fail) => { reject = fail; }));
  const { session, park, controller, cancel, onResumeError } = setup({ ports: { resume } });
  park();
  const answered = session.answer({ interruptId: 'challenge', allow: true });
  controller.abort();
  reject(new Error('Connection ended after Stop'));
  expect(await answered).toBe(false);
  expect(resume).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  expect(onResumeError).not.toHaveBeenCalled();
});

it('ignores cancellation delivery failures and keeps stopped sessions inert', async () => {
  const { park, session, onResumeError, onConfirmation, controller } = setup({ ports: {
    cancel: async () => { throw new Error('Tab identity expired'); },
  } });
  park();
  controller.abort();
  await Promise.resolve();
  const segment = session.beginSegment({ ...wire, runId: 'late' });
  expect(segment.observe({ event: started({ runId: 'late' }) })).toBe('closed');
  expect(segment.observe({ event: interrupted({ runId: 'late' }) })).toBe('closed');
  expect(onConfirmation).toHaveBeenCalledTimes(2);
  expect(onResumeError).not.toHaveBeenCalled();
});

it('records the answer before entering a reentrant resume port', async () => {
  let again: Promise<boolean> | undefined;
  const { session, park, cancel, controller } = setup({ ports: { resume: () => {
    again = session.answer({ interruptId: 'challenge', allow: false });
    controller.abort();
    return Promise.resolve(true);
  } } });
  park();
  const answer = session.answer({ interruptId: 'challenge', allow: true });
  expect(again).toBe(answer);
  expect(await answer).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
});

it('reports a resume failure once through the host and revokes the card', async () => {
  const error = new Error('Approval refused by the request port');
  const resume = vi.fn((): Promise<boolean> => { throw error; });
  const { session, park, onResumeError, onConfirmation } = setup({ ports: { resume } });
  park();
  const answer = session.answer({ interruptId: 'challenge', allow: false });
  expect(await answer).toBe(false);
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(resume).toHaveBeenCalledOnce();
  expect(onResumeError).toHaveBeenCalledExactlyOnceWith({ error }, {});
  expect(onConfirmation).toHaveBeenLastCalledWith({ interrupt: null }, {});
});

it('clears a refused answer without adding a second host error', async () => {
  const { session, park, onResumeError, onConfirmation, cancel } = setup({ ports: { resume: async () => false } });
  park();
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(onResumeError).not.toHaveBeenCalled();
  expect(onConfirmation).toHaveBeenLastCalledWith({ interrupt: null }, {});
  session.stop({});
  expect(cancel).not.toHaveBeenCalled();
});

it('refuses malformed, unsupported, host-rejected and reused interrupts', async () => {
  const rejected = setup({ ports: { acceptConfirmation: () => false } });
  rejected.segment.observe({ event: started({}) });
  expect(rejected.segment.observe({ event: interrupted({}) })).toBe('invalid');
  expect(rejected.onConfirmation).not.toHaveBeenCalled();
  expect(await rejected.session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  const unsupported = setup({});
  unsupported.segment.observe({ event: started({}) });
  expect(unsupported.segment.observe({ event: { type: EventType.RUN_FINISHED, ...wire,
    outcome: { type: 'interrupt', interrupts: [{ id: 'challenge', reason: 'other' }] } } })).toBe('invalid');
  const malformed = setup({});
  malformed.segment.observe({ event: started({}) });
  expect(malformed.segment.observe({ event: interrupted({ interruptId: '' }) })).toBe('invalid');
  const reused = setup({});
  reused.park();
  await reused.session.answer({ interruptId: 'challenge', allow: true });
  const next = reused.session.beginSegment({ ...wire, runId: 'resume-1' });
  next.observe({ event: started({ runId: 'resume-1' }) });
  expect(next.observe({ event: interrupted({ runId: 'resume-1' }) })).toBe('invalid');
  expect(reused.onConfirmation).toHaveBeenCalledOnce();
});

it('revokes replaced and closed segments while preserving a parked approval across EOF', async () => {
  const { session, segment, park, resume } = setup({});
  park();
  segment.close({});
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(true);
  const replacement = session.beginSegment({ ...wire, runId: 'resume-1' });
  expect(segment.observe({ event: interrupted({ interruptId: 'late' }) })).toBe('closed');
  replacement.observe({ event: started({ runId: 'resume-1' }) });
  replacement.close({});
  expect(replacement.observe({ event: interrupted({ runId: 'resume-1' }) })).toBe('closed');
  expect(await session.answer({ interruptId: 'late', allow: false })).toBe(false);
  expect(resume).toHaveBeenCalledOnce();
});

it('revokes an unanswered approval when another segment replaces it', async () => {
  const { session, park, resume, onConfirmation, cancel } = setup({});
  park();
  session.beginSegment({ ...wire, runId: 'replacement' });
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(onConfirmation).toHaveBeenLastCalledWith({ interrupt: null }, {});
  session.stop({});
  expect(resume).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it('closes ordinary terminal segments and disposes without sending cancellation', async () => {
  for (const terminal of [{ type: EventType.RUN_FINISHED, ...wire },
    { type: EventType.RUN_ERROR, message: 'The host ended this run' }] satisfies AGUIEvent[]) {
    const { segment, onConfirmation } = setup({});
    segment.observe({ event: started({}) });
    expect(segment.observe({ event: terminal })).toBe('pass');
    expect(segment.observe({ event: interrupted({}) })).toBe('closed');
    expect(onConfirmation).not.toHaveBeenCalled();
  }
  const { session, park, cancel, controller, onConfirmation } = setup({});
  park();
  session.dispose({});
  session.dispose({});
  controller.abort();
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  expect(onConfirmation).toHaveBeenCalledTimes(2);
});

it('keeps an already-aborted attachment inert and allows Stop inside the card callback', async () => {
  const controller = new AbortController();
  controller.abort();
  const stopped = setup({ controller });
  expect(stopped.segment.observe({ event: started({}) })).toBe('closed');
  expect(stopped.segment.observe({ event: interrupted({}) })).toBe('closed');
  expect(await stopped.session.answer({ interruptId: 'challenge', allow: true })).toBe(false);
  expect(stopped.resume).not.toHaveBeenCalled();
  const liveController = new AbortController();
  const live = setup({ controller: liveController, ports: { onConfirmation: ({ interrupt }) => {
    if (interrupt) liveController.abort();
  } } });
  live.park();
  expect(live.cancel).toHaveBeenCalledOnce();
  expect(live.resume).not.toHaveBeenCalled();
});

it('composes with validated live SSE without turning approval data into transcript text', async () => {
  const { session, segment, onConfirmation, resume } = setup({});
  const events: AGUIEvent[] = [started({}),
    { type: EventType.TEXT_MESSAGE_START, messageId: 'text', role: 'assistant' },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'text', delta: 'I can publish this.' },
    { type: EventType.TEXT_MESSAGE_END, messageId: 'text' }, interrupted({}),
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'late', delta: 'late private data' }];
  const agent = createAgUiFetchAgent({ request: async () => new Response(
    events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  ) });
  const text: string[] = [];
  const error = vi.fn();
  await agent.run({ ...wire, state: null, messages: [], tools: [], context: [] }).subscribe({
    next: event => {
      if (segment.observe({ event }) === 'pass' && event.type === EventType.TEXT_MESSAGE_CONTENT) text.push(event.delta);
    },
    complete: () => segment.close({}), error,
  });
  expect(error).not.toHaveBeenCalled();
  expect(text).toEqual(['I can publish this.']);
  expect(onConfirmation).toHaveBeenCalledOnce();
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(true);
  expect(resume).toHaveBeenCalledOnce();
});

it('keeps a newer approval live when the previous resume reports a late failure', async () => {
  let reject!: (error: Error) => void;
  const resume = vi.fn(() => new Promise<boolean>((_resolve, fail) => { reject = fail; }));
  const { session, park, onResumeError, onConfirmation, cancel } = setup({ ports: { resume } });
  park();
  const first = session.answer({ interruptId: 'challenge', allow: true });
  const next = session.beginSegment({ ...wire, runId: 'resume-1' });
  expect(session.answer({ interruptId: 'challenge', allow: false })).toBe(first);
  next.observe({ event: started({ runId: 'resume-1' }) });
  next.observe({ event: interrupted({ runId: 'resume-1', interruptId: 'next' }) });
  reject(new Error('Old request failed after its successor parked'));
  expect(await first).toBe(false);
  expect(onResumeError).not.toHaveBeenCalled();
  expect(onConfirmation).toHaveBeenCalledTimes(2);
  session.stop({});
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ input: {
    ...wire, runId: 'resume-2', parentRunId: 'resume-1', state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: 'next', status: 'cancelled' }],
  } }, {});
});

function pageCall({ id = 'call' }: { id?: string }): AGUIEvent[] {
  return [
    { type: EventType.TOOL_CALL_START, toolCallId: id, toolCallName: 'host.page_action' },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: id, delta: JSON.stringify({ runId: 'logical',
      invocationId: id, capabilityId: 'page.click', input: { handle: 'button' } }) },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ];
}

it('shares browser delivery across approval resumes and revokes both bindings on document abort', async () => {
  const { session, park, controller } = setup({});
  const deliver = vi.fn();
  const browser = createAgUiBrowserDelivery({ toolCallName: 'host.page_action', maxToolArgsChars: 1000,
    signal: controller.signal, deliver });
  const initial = browser.beginSegment(wire);
  for (const event of [started({}), ...pageCall({}), interrupted({})]) initial.observe({ event });
  park();
  expect(await session.answer({ interruptId: 'challenge', allow: true })).toBe(true);
  const input: RunAgentInput = { ...wire, runId: 'resume-1', state: null, messages: [], tools: [], context: [],
    parentRunId: 'initial', resume: [{ interruptId: 'challenge', status: 'resolved', payload: 'allow' }] };
  const pageSegment = browser.beginSegment(input);
  const confirmation = session.beginSegment(input);
  const frames: AGUIEvent[] = [started({ runId: 'resume-1' }), ...pageCall({}),
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'text', delta: 'Done.' }];
  const text: string[] = [];
  const error = vi.fn();
  const agent = createAgUiFetchAgent({ request: async () => new Response(
    frames.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
  ) });
  await agent.run(input).subscribe({
    next: event => {
      if (pageSegment.observe({ event })) return;
      if (confirmation.observe({ event }) === 'pass' && event.type === EventType.TEXT_MESSAGE_CONTENT) text.push(event.delta);
    },
    complete: () => { pageSegment.close({}); confirmation.close({}); }, error,
  });
  controller.abort();
  const latePage = browser.beginSegment({ ...wire, runId: 'late' });
  const lateConfirmation = session.beginSegment({ ...wire, runId: 'late' });
  for (const event of [started({ runId: 'late' }), ...pageCall({ id: 'late' }), interrupted({ runId: 'late' })]) {
    latePage.observe({ event });
    expect(lateConfirmation.observe({ event })).toBe('closed');
  }
  expect(error).not.toHaveBeenCalled();
  expect(text).toEqual(['Done.']);
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ runId: 'logical',
    action: { invocationId: 'call', capabilityId: 'page.click', input: { handle: 'button' } } }, {});
});
