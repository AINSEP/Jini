import { expect, test, vi } from 'vitest';
import { EventType, type RunAgentInput } from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import { confirmationInterrupt } from '../event-projection.js';
import { createAgUiResumeRegistry } from '../resume.js';
import { createAgUiRunClient, type AgUiClient } from '../../assistant-client/ag-ui-transport.js';

const handoff = { ownerKey: 'owner', threadId: 'thread', parentRunId: 'original', interruptId: 'approval', state: { cursor: 7 }, scopeKey: 'guest', expiresAtMs: 100 };
const resume: RunAgentInput = { threadId: 'thread', runId: 'fresh', parentRunId: 'original', state: null, messages: [], tools: [], context: [], forwardedProps: {},
  resume: [{ interruptId: 'approval', status: 'resolved', payload: 'allow' }] };

function registry({ caps = { global: 3, perScope: 3 }, nowMs = () => 0 }: {
  caps?: { global: number; perScope: number }; nowMs?: () => number;
} = {}) {
  return createAgUiResumeRegistry<{ cursor: number }>({ caps, nowMs,
    schedule: () => () => {}, onAbandon: () => {} });
}

function claimDecision({ input }: { input: unknown }) {
  const store = registry();
  store.park(handoff);
  const claimed = store.claim({ input, ownerKey: handoff.ownerKey });
  return claimed ? { decision: claimed.decision } : undefined;
}

test.each(['allow', 'deny', 'dismissed'])('reads one matching %s confirmation and treats dismissal as denial through the timed registry', decision => {
  expect(claimDecision({ input: { ...resume, resume: [{ interruptId: 'approval', status: 'resolved', payload: decision }] } }))
    .toEqual({ decision: decision === 'allow' ? 'allow' : 'deny' });
});

test('rejects wrong thread, parent, interrupt, repeated settlement and forwardedProps answers', () => {
  for (const input of [
    { ...resume, threadId: 'foreign' }, { ...resume, parentRunId: 'foreign' },
    { ...resume, resume: [{ interruptId: 'other', status: 'resolved', payload: 'allow' }] },
    { ...resume, resume: [...resume.resume!, ...resume.resume!] },
    { ...resume, resume: [], forwardedProps: { decision: 'allow', interruptId: 'approval' } },
  ]) expect(claimDecision({ input })).toBeUndefined();
  expect(claimDecision({ input: { ...resume, resume: [{ interruptId: 'approval', status: 'cancelled' }] } })).toEqual({ decision: 'cancelled' });
});

test('rejects a matching resume with an unrecognized resolved payload', () => {
  for (const payload of ['approve', 'ALLOW', { decision: 'allow' }, true, undefined]) {
    expect(claimDecision({ input: { ...resume, resume: [{ interruptId: 'approval', status: 'resolved', payload }] } })).toBeUndefined();
  }
  expect(claimDecision({ input: resume })).toEqual({ decision: 'allow' });
});

test.each([['a string', 'resume me'], ['null', null], ['a matching answer whose run input fails the schema', { ...resume, messages: 'not-a-list' }]])('decides nothing for an input that is not a run input (%s)', (_label, input) => {
  expect(claimDecision({ input })).toBeUndefined();
});

test('refuses to park a second handoff under an interrupt id already parked', () => {
  const store = registry({ caps: { global: 3, perScope: 3 }, nowMs: () => 0 });
  expect(store.park(handoff)).toBe(true);
  expect(store.park({ ...handoff, ownerKey: 'other', state: { cursor: 9 } })).toBe(false);
  expect(store.claim({ input: resume, ownerKey: handoff.ownerKey })).toEqual({ entry: handoff, runId: 'fresh', decision: 'allow' });
});

test('claims the retained handoff once for its owner and thread', () => {
  const store = registry({ caps: { global: 3, perScope: 2 }, nowMs: () => 0 });
  expect(store.park(handoff)).toBe(true);
  expect(store.claim({ input: resume, ownerKey: 'foreign' })).toBeUndefined();
  expect(store.claim({ input: { ...resume, threadId: 'foreign' }, ownerKey: handoff.ownerKey })).toBeUndefined();
  expect(store.claim({ input: { ...resume, parentRunId: 'foreign' }, ownerKey: handoff.ownerKey })).toBeUndefined();
  expect(store.claim({ input: { ...resume, resume: [{ interruptId: 'foreign', status: 'resolved', payload: 'allow' }] }, ownerKey: handoff.ownerKey })).toBeUndefined();
  expect(store.claim({ input: resume, ownerKey: handoff.ownerKey })).toEqual({ entry: handoff, runId: 'fresh', decision: 'allow' });
  expect(store.claim({ input: resume, ownerKey: handoff.ownerKey })).toBeUndefined();
  expect(store.abandon({ interruptId: 'approval', reason: 'stopped' })).toBe(false);
});

test('applies global and host scope caps atomically and releases removed or abandoned handoffs', () => {
  let now = 0;
  const store = registry({ caps: { global: 2, perScope: 1 }, nowMs: () => now });
  expect(store.park(handoff)).toBe(true);
  expect(store.park({ ...handoff, interruptId: 'same-scope' })).toBe(false);
  expect(store.park({ ...handoff, interruptId: 'other-scope', scopeKey: 'other' })).toBe(true);
  expect(store.park({ ...handoff, interruptId: 'third', scopeKey: 'third' })).toBe(false);
  expect(store.abandon({ interruptId: 'other-scope', reason: 'stopped' })).toBe(true);
  expect(store.park({ ...handoff, interruptId: 'third', scopeKey: 'third' })).toBe(true);
  now = 100;
  expect(store.claim({ input: resume, ownerKey: handoff.ownerKey })).toBeUndefined();
  expect(store.park({ ...handoff, interruptId: 'replacement', expiresAtMs: 200 })).toBe(true);
});

test('hands an interrupt to the live consumer before finish and resumes on the same thread with a fresh run', async () => {
  const observers: Parameters<ReturnType<AgUiClient['run']>['subscribe']>[0][] = [];
  const inputs: RunAgentInput[] = [];
  let id = 0;
  const order: string[] = [];
  const client = createAgUiRunClient({ ports: { endpoint: '/agent', runIdPrefix: 'ag-', customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext.' },
    mintId: () => String(++id), observe: ({ event: raw }) => {
      const event = EventSchemas.parse(raw);
      if (event.type !== EventType.RUN_FINISHED || event.outcome?.type !== 'interrupt') return false;
      expect(EventSchemas.parse(event)).toMatchObject({ outcome: { type: 'interrupt' } });
      order.push('interrupt');
      return true;
    },
    createAgent: () => ({ abortController: new AbortController(), abortRun: () => {}, run: input => { inputs.push(input); return { subscribe: observer => { observers.push(observer); } }; } }) } });
  const handlers = { onEvent: vi.fn(), onError: vi.fn(), onDone: vi.fn(() => { order.push('done'); }) };
  const event = confirmationInterrupt({ threadId: 'thread', runId: 'ag-1', interrupt: { id: 'approval', reason: 'confirmation', toolCallId: 'tool', message: 'Allow action?' } });
  const started = client.startAgUiRun({ input: { history: [], conversationId: 'thread', signal: new AbortController().signal }, handlers });
  observers[0]!.next(event);
  observers[0]!.complete();
  await started;
  expect(event.type).toBe(EventType.RUN_FINISHED);
  expect(order).toEqual(['interrupt', 'done']);
  expect(handlers.onEvent).not.toHaveBeenCalled();
  expect(handlers.onDone).toHaveBeenCalledOnce();
  expect(handlers.onDone).toHaveBeenCalledWith([]);
  const continued = client.resumeAgUiRun({ input: { history: [], signal: new AbortController().signal }, handlers,
    threadId: 'thread', parentRunId: 'ag-1', resume: [{ interruptId: 'approval', status: 'resolved', payload: 'allow' }] });
  expect(inputs[1]).toMatchObject({ threadId: 'thread', runId: 'ag-2', parentRunId: 'ag-1', resume: resume.resume });
  observers[1]!.next({ type: EventType.RUN_STARTED, threadId: 'thread', runId: 'ag-2', parentRunId: 'ag-1' });
  observers[1]!.next({ type: EventType.RUN_FINISHED, threadId: 'thread', runId: 'ag-2' });
  observers[1]!.complete();
  await expect(continued).resolves.toEqual({ runId: 'ag-2' });
  expect(handlers.onError).not.toHaveBeenCalled();
});
