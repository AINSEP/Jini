import { createAgUiResumeRegistry } from '../resume.js';
import { expect, test } from 'vitest';
import { createAgUiTranslationState, drainRunFramesToAgUi, type AgUiEvent } from '../event-projection.js';
import { notices } from '../../run-events/__tests__/fixture.js';

const translation = {
  ids: { next: ({ prefix, ordinal }: { prefix: string; ordinal: number }) => `${prefix}_${ordinal}` },
  customEventNames: { usage: 'example.usage', status: 'example.status', extensionPrefix: 'example.ext.' },
};

test('text and a terminal reason produce ordered text events and a successful finish', async () => {
  const bytes = new TextEncoder().encode([
    `event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'hello' } })}`,
    `event: end\ndata: ${JSON.stringify({ payload: { status: 'succeeded', reason: 'end_turn' } })}`,
  ].join('\n\n') + '\n\n');
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  expect(outcome).toEqual({ status: 'succeeded' });
  expect(events).toEqual([
    { type: 'TEXT_MESSAGE_START', messageId: 'msg_1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg_1', delta: 'hello' },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg_1' },
    { type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { reason: 'end_turn' } },
  ]);
});

test('a daemon-canceled end finishes with the cancelled reason and canceled status', async () => {
  const bytes = new TextEncoder().encode(`event: end\ndata: ${JSON.stringify({ payload: { status: 'canceled', code: 0 } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  expect(outcome).toEqual({ status: 'canceled' });
  expect(events).toEqual([
    { type: 'CUSTOM', name: 'example.status', value: { kind: 'status', label: 'Run canceled', detail: 'exit code 0, signal none, resumable no' } },
    { type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { reason: 'cancelled' } },
  ]);
});

test('an error frame fails the run with the host sentence and keeps the daemon text out of RUN_ERROR (C131)', async () => {
  const bytes = new TextEncoder().encode(`event: error\ndata: ${JSON.stringify({ payload: { message: 'boom: ECONNRESET at /srv/daemon' } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } },
    { failureMessage: 'The assistant could not finish. Send your request again.' });
  expect(outcome).toEqual({ status: 'failed' });
  expect(events).toEqual([
    { type: 'CUSTOM', name: 'example.status', value: { kind: 'status', label: 'The assistant could not finish. Send your request again.' } },
    { type: 'RUN_ERROR', message: 'The assistant could not finish. Send your request again.' },
  ]);
});

test('a failed run writes the complete AG-UI sequence with no daemon text anywhere on the wire, keeping the error code (C131)', async () => {
  const bytes = new TextEncoder().encode([
    `event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'partial' } })}`,
    `event: error\ndata: ${JSON.stringify({ payload: { message: 'spawn failed: ENOENT /home/daemon/.bin/agent', error: { code: 'AGENT_SPAWN_FAILED' } } })}`,
  ].join('\n\n') + '\n\n');
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } },
    { failureMessage: 'The assistant could not finish. Send your request again.' });
  expect(outcome).toEqual({ status: 'failed' });
  expect(events).toEqual([
    { type: 'TEXT_MESSAGE_START', messageId: 'msg_1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg_1', delta: 'partial' },
    { type: 'CUSTOM', name: 'example.status', value: { kind: 'status', label: 'The assistant could not finish. Send your request again.', code: 'AGENT_SPAWN_FAILED' } },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg_1' },
    { type: 'RUN_ERROR', message: 'The assistant could not finish. Send your request again.' },
  ]);
  expect(JSON.stringify(events), 'No daemon path or error text reaches the wire').not.toMatch(/ENOENT|\/home\/daemon/);
});

test('a recorded failure reaches the wire with its own text and code, not the host sentence', async () => {
  const failure = { code: 'AGENT_EXECUTION_FAILED', status: 429, vendorMessage: 'Rate limit reached for this key.' };
  const bytes = new TextEncoder().encode(`event: error\ndata: ${JSON.stringify({ payload: { message: failure.vendorMessage, failure } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  const text = 'Rate limit reached for this key.\nAGENT_EXECUTION_FAILED · HTTP 429';
  expect(events).toEqual([
    { type: 'CUSTOM', name: 'example.status', value: { kind: 'status', code: failure.code, label: text, failure } },
    { type: 'RUN_ERROR', message: text, code: failure.code },
  ]);
});

async function drainOne({ event, payload, options }: { event: string; payload: object; options?: Parameters<typeof drainRunFramesToAgUi>[1] }) {
  const bytes = new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({ payload })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: written => { events.push(written); } }, options);
  return events;
}

const internalFailure = {
  code: 'AGENT_EXIT_1', status: 500, vendorMessage: 'The model refused the request.', exitCode: 1, runId: 'run-9',
  stderrTail: 'trace at /srv/daemon', nativeEventType: 'turn.failed', nativeThreadId: 'thread-9', nativeEventText: 'native canary',
};

for (const [event, payload] of [
  ['error', { message: internalFailure.vendorMessage, failure: internalFailure }],
  ['end', { status: 'failed', code: 1, failure: internalFailure }],
] as const) {
  test(`by default an ${event} frame keeps the error text and code and sends no process output`, async () => {
    const events = await drainOne({ event, payload });
    const label = 'The model refused the request.\nAGENT_EXIT_1 · HTTP 500';
    expect(events.find(written => written.type === 'CUSTOM' && written.name === 'example.status')).toEqual({
      type: 'CUSTOM', name: 'example.status', value: { kind: 'status', code: 'AGENT_EXIT_1', label,
        failure: { code: 'AGENT_EXIT_1', status: 500, vendorMessage: internalFailure.vendorMessage } },
    });
    expect(events.at(-1)).toEqual({ type: 'RUN_ERROR', message: label, code: 'AGENT_EXIT_1' });
    expect(JSON.stringify(events)).not.toMatch(/srv\/daemon|canary|thread-9|run-9/);
  });
}

test('a host that opts in receives the whole failure record', async () => {
  const events = await drainOne({ event: 'error', payload: { message: internalFailure.vendorMessage, failure: internalFailure },
    options: { includeInternalFailureOutput: true } });
  expect(events[0]).toMatchObject({ value: { failure: internalFailure } });
  expect(events.at(-1)).toMatchObject({ message: expect.stringContaining('trace at /srv/daemon') });
});

test('process output quoted inside the error text, or flagged as the whole text, is not sent by default', async () => {
  const quoted = await drainOne({ event: 'error', payload: { message: 'x', failure: {
    code: 'AGENT_EXIT_2', vendorMessage: 'Start failed: trace at /srv/daemon', stderrTail: 'trace at /srv/daemon' } } });
  expect(quoted.at(-1)).toEqual({ type: 'RUN_ERROR', message: 'Start failed\nAGENT_EXIT_2', code: 'AGENT_EXIT_2' });
  const output = await drainOne({ event: 'error', payload: { message: 'x', messageIsOutput: true,
    failure: { code: 'AGENT_EXIT_3', vendorMessage: 'stderr canary line' } } });
  expect(output.at(-1)).toEqual({ type: 'RUN_ERROR', message: 'The run failed. Try again.', code: 'AGENT_EXIT_3' });
  expect(JSON.stringify(output)).not.toContain('canary');
});

for (const code of ['UNKNOWN_ERROR', 'AGENT_TERMINATED_UNKNOWN']) {
  test(`${code} is a raw exception, so the generic sentence replaces its text`, async () => {
    const events = await drainOne({ event: 'error', payload: { message: 'x', failure: { code, vendorMessage: 'TypeError canary' } },
      options: { failureMessage: 'Try later.' } });
    expect(events).toEqual([
      { type: 'CUSTOM', name: 'example.status', value: { kind: 'status', code, label: 'Try later.', failure: { code } } },
      { type: 'RUN_ERROR', message: 'Try later.', code },
    ]);
  });
}

test('a daemon-failed end frame fails the run with the host sentence, not the daemon exit text (C131)', async () => {
  const bytes = new TextEncoder().encode(`event: end\ndata: ${JSON.stringify({ payload: { status: 'failed', code: 1, signal: null, resumable: false } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } },
    { failureMessage: 'The assistant could not finish. Send your request again.' });
  expect(outcome).toEqual({ status: 'failed' });
  const last = events[events.length - 1];
  expect(last).toEqual({ type: 'RUN_ERROR', message: 'The assistant could not finish. Send your request again.' });
});

test('a stream closing without a terminal frame is reported as an interrupted failed run, never as finished (B143)', async () => {
  const bytes = new TextEncoder().encode(`event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'hello' } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } },
    { interruptionMessage: 'The response was cut off. Send your request again.' });
  expect(outcome).toEqual({ status: 'failed' });
  expect(events).toEqual([
    { type: 'TEXT_MESSAGE_START', messageId: 'msg_1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg_1', delta: 'hello' },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg_1' },
    { type: 'RUN_ERROR', message: 'The response was cut off. Send your request again.' },
  ]);
});

test.each([new Error('private transport canary'), 'private transport canary'])('a reader rejection writes RUN_ERROR and returns the same error (%#)', async (error) => {
  const reader = new ReadableStream<Uint8Array>({ pull(c) { c.error(error); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  expect(outcome, 'A reader rejection fails the run with the original rejection').toEqual({ status: 'failed', error });
  expect(outcome.error, 'The returned rejection is unchanged').toBe(error);
  expect(events, 'The wire uses the public interruption sentence without exposing the rejection').toEqual([
    { type: 'RUN_ERROR', message: 'The response was interrupted. Try again.' },
  ]);
});

test('a host can supply the interruption message without exposing the rejection', async () => {
  const error = new Error('private transport canary');
  const interruptionMessage = 'The host response was interrupted. Please retry.';
  const bytes = new TextEncoder().encode(`event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'hello' } })}\n\n`);
  let delivered = false;
  const reader = new ReadableStream<Uint8Array>({
    pull(c) {
      if (delivered) c.error(error);
      else {
        delivered = true;
        c.enqueue(bytes);
      }
    },
  }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } }, { interruptionMessage });
  expect(outcome, 'The interrupted run returns the original failure').toEqual({ status: 'failed', error });
  expect(outcome.error, 'The returned error retains its identity').toBe(error);
  expect(events, 'Partial text closes before the single terminal error with the host sentence').toEqual([
    { type: 'TEXT_MESSAGE_START', messageId: 'msg_1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg_1', delta: 'hello' },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg_1' },
    { type: 'RUN_ERROR', message: interruptionMessage },
  ]);
});

test('only an explicitly marked pending approval projects an interrupt', async () => {
  const resource = { type: 'resource', resource: { uri: 'ui://card', mimeType: 'text/html', text: '<p>Decision</p>' } };
  const pendingApproval = { id: 'approval', reason: 'confirmation', toolCallId: 'tool', message: 'Allow action?' };
  const bytes = new TextEncoder().encode([
    { type: 'mcp-ui', resource },
    { type: 'mcp-ui', resource, surfaceExchange: { exchangeId: 'result', toolId: 'tool', runId: 'r' } },
    { type: 'text_delta', delta: 'before approval' },
    { type: 'mcp-ui', resource, pendingApproval },
    { type: 'text_delta', delta: 'after approval' },
  ].map(payload => `event: agent\ndata: ${JSON.stringify({ payload })}\n\n`).join(''));
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r', state: createAgUiTranslationState(translation), notices,
    write: event => { events.push(event); } });
  expect(outcome).toEqual({ status: 'succeeded' });
  expect(events, 'The approval closes the open message before interrupting and excludes later text').toEqual([
    { type: 'CUSTOM', name: 'example.ext.mcp-ui', value: resource },
    { type: 'CUSTOM', name: 'example.ext.mcp-ui', value: { ...resource, resource: { ...resource.resource,
      _meta: { 'jini/surface-exchange': { exchangeId: 'result', toolId: 'tool', runId: 'r' } } } } },
    { type: 'TEXT_MESSAGE_START', messageId: 'msg_1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'msg_1', delta: 'before approval' },
    { type: 'TEXT_MESSAGE_END', messageId: 'msg_1' },
    { type: 'RUN_FINISHED', threadId: 't', runId: 'r', outcome: { type: 'interrupt', interrupts: [pendingApproval] } },
  ]);
});

test('a terminal end writes its own notices, then closes the open message, then the one terminal event (G19)', async () => {
  const bytes = new TextEncoder().encode([
    `event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'partial' } })}`,
    `event: end\ndata: ${JSON.stringify({ payload: { status: 'canceled', code: 0 } })}`,
    `event: agent\ndata: ${JSON.stringify({ payload: { type: 'text_delta', delta: 'after the end' } })}`,
  ].join('\n\n') + '\n\n');
  const reader = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  expect(outcome).toEqual({ status: 'canceled' });
  expect(events.map(event => event.type), 'Notice, then segment close, then the terminal event; nothing after it').toEqual([
    'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'CUSTOM', 'TEXT_MESSAGE_END', 'RUN_FINISHED',
  ]);
});

const pausedRun = { threadId: 'thread', runId: 'original', interruptId: 'approval' };
const resumeInput = { threadId: 'thread', runId: 'fresh', parentRunId: 'original', state: null, messages: [], tools: [], context: [], forwardedProps: {},
  resume: [{ interruptId: 'approval', status: 'resolved', payload: 'allow' }] };

function claimPaused({ input }: { input: unknown }) {
  const registry = createAgUiResumeRegistry({ caps: { global: 1, perScope: 1 }, nowMs: () => 0,
    schedule: () => () => {}, onAbandon: () => {} });
  registry.park({ ownerKey: 'owner', scopeKey: 'scope', threadId: pausedRun.threadId,
    parentRunId: pausedRun.runId, interruptId: pausedRun.interruptId, expiresAtMs: 100, state: null });
  const claim = () => registry.claim({ input, ownerKey: 'owner' });
  const claimed = claim();
  return claimed ? { decision: claimed.decision, runId: claimed.runId, replay: claim() } : undefined;
}

test('a resume that names the paused thread, parent run and interrupt is decoded (G19 control)', () => {
  expect(claimPaused({ input: resumeInput })).toStrictEqual({ decision: 'allow', runId: 'fresh', replay: undefined });
});

test('a resume for a different thread is refused (G19)', () => {
  expect(claimPaused({ input: { ...resumeInput, threadId: 'foreign' } })).toBeUndefined();
});

test('a resume whose parent run is not the paused run is refused, even with a matching thread and interrupt (G19)', () => {
  expect(claimPaused({ input: { ...resumeInput, parentRunId: 'foreign' } })).toBeUndefined();
  const { parentRunId: _omitted, ...withoutParent } = resumeInput;
  expect(claimPaused({ input: withoutParent })).toBeUndefined();
});

test('a resume answering a different interrupt is refused, even when it allows (G19)', () => {
  expect(claimPaused({ input: { ...resumeInput, resume: [{ interruptId: 'other', status: 'resolved', payload: 'allow' }] } })).toBeUndefined();
});

test('an end naming no reason finishes with stop, and the daemon stream still open behind it is cancelled', async () => {
  const cancelled: unknown[] = [];
  const bytes = new TextEncoder().encode(`event: end\ndata: ${JSON.stringify({ payload: { status: 'succeeded' } })}\n\n`);
  const reader = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes); },
    cancel(reason) { cancelled.push(reason ?? 'cancelled'); },
  }).getReader();
  const events: AgUiEvent[] = [];
  const outcome = await drainRunFramesToAgUi({ reader, threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } });
  expect(outcome).toEqual({ status: 'succeeded' });
  expect(events).toEqual([{ type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { reason: 'stop' } }]);
  expect(cancelled).toHaveLength(1);
});

async function drainCard(accept: boolean) {
  const card = { type: 'resource', resource: { uri: 'ui://card', mimeType: 'text/html', text: 'Decision' } };
  const interrupt = { id: 'approval', reason: 'confirmation' as const };
  const record = (id: string, payload: object, event = 'agent') =>
    `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify({ payload })}\n\n`;
  const bytes = new TextEncoder().encode(record('text', { type: 'text_delta', delta: 'before' }) +
    record('card', { type: 'mcp-ui', resource: card }) + record('later', { status: 'succeeded' }, 'end'));
  let canceled = 0;
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) { if (++pulls === 1) c.enqueue(bytes); else c.close(); },
    cancel() { canceled++; },
  }, { highWaterMark: 0 });
  const events: AgUiEvent[] = [];
  const offered: (string | undefined)[] = [];
  const outcome = await drainRunFramesToAgUi({ reader: body.getReader(), threadId: 't', runId: 'r',
    state: createAgUiTranslationState(translation), notices, write: event => { events.push(event); } },
  { pauseOn: ({ event, cursor }) => {
    if (event.type !== 'CUSTOM' || event.name !== 'example.ext.mcp-ui') return undefined;
    offered.push(cursor);
    return accept ? interrupt : undefined;
  } });
  return { events, offered, outcome, canceled, pulls, locked: body.locked };
}

test('parks on the card cursor, not the next frame in the same chunk', async () => {
  const { events, offered, outcome, canceled, pulls, locked } = await drainCard(true);
  expect(offered).toEqual(['card']);
  expect(outcome).toEqual({ status: 'succeeded' });
  expect(events.map(event => event.type)).toEqual(['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'CUSTOM', 'TEXT_MESSAGE_END', 'RUN_FINISHED']);
  expect(events.at(-1)).toEqual({ type: 'RUN_FINISHED', threadId: 't', runId: 'r',
    outcome: { type: 'interrupt', interrupts: [{ id: 'approval', reason: 'confirmation' }] } });
  expect([pulls, canceled, locked]).toEqual([1, 1, false]);
});

test('a refused park continues as an ordinary card', async () => {
  const { events, offered, outcome, canceled, locked } = await drainCard(false);
  expect(offered).toEqual(['card']);
  expect(outcome).toEqual({ status: 'succeeded' });
  expect(events[2]).toEqual({ type: 'CUSTOM', name: 'example.ext.mcp-ui',
    value: { type: 'resource', resource: { uri: 'ui://card', mimeType: 'text/html', text: 'Decision' } } });
  expect(events.at(-1)).toEqual({ type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { reason: 'stop' } });
  expect([canceled, locked]).toEqual([1, false]);
});
