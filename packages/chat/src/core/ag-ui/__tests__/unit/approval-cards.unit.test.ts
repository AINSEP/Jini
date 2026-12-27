import { EventType, type AGUIEvent } from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import { expect, it, vi } from 'vitest';
import { createApprovalChoiceForm, readApprovalCardRequest, readApprovalChoiceSchema, type ApprovalCardRequest } from '../../approval-cards.js';
import { createAgUiResumeRegistry } from '../../resume.js';
import { createAgUiTextSegment } from '../../server.js';
import { createAgUiConfirmationSession, type AgUiConfirmationSessionPorts } from '../../../assistant-client/ag-ui-confirmation-session.js';
import { createAgUiLiveTurn } from '../../../assistant-client/ag-ui-live-turn.js';

const ids = { threadId: 'thread', runId: 'parent' };
const batch = { kind: 'batch', id: 'batch-1', items: [
  { id: 'east', target: 'East gate handoff' }, { id: 'west', target: 'West gate handoff' },
] } as const satisfies ApprovalCardRequest;
const choice = { kind: 'choice', id: 'window-1', target: 'Delivery window', allowCustom: true,
  requestedSchema: { type: 'object', required: ['slot'], properties: { slot: { type: 'string', title: 'Window', oneOf: [
    { const: 'today', title: 'Today' }, { const: 'tomorrow', title: 'Tomorrow' }, { const: 'week', title: 'Next week' },
  ] } } } } as const satisfies ApprovalCardRequest;
const owner = { ownerKey: 'owner', threadId: ids.threadId, parentRunId: ids.runId };
const pause = { ...owner, scopeKey: 'scope', state: { cursor: '13' }, expiresAtMs: 20 };

it('carries registered wording and bounded detail rows while preserving old cards', () => {
  const presented = { ...choice, title: 'Choose a delivery window', summary: 'Reserve the selected time.',
    toolId: 'delivery.reserve', facts: [{ label: 'Delivery', value: 'Order 42' }] };
  expect(readApprovalCardRequest({ value: presented })).toEqual(presented);
  expect(createApprovalChoiceForm({ card: presented })?.title).toBe('Choose a delivery window');
  expect(readApprovalCardRequest({ value: choice })).toEqual(choice);
  expect(readApprovalCardRequest({ value: { ...presented, facts: Array.from({ length: 9 }, () => presented.facts[0]) } })).toBeUndefined();
});

function registryFixture() {
  return createAgUiResumeRegistry({ caps: { global: 4, perScope: 4 }, nowMs: () => 10,
    schedule: () => () => {}, onAbandon: vi.fn() });
}

it('audits an accepted choice once using the authenticated actor and registry clock', () => {
  const registry = registryFixture();
  const record = vi.fn();
  const audit = { actorId: 'person', record };
  const input = { threadId: ids.threadId, parentRunId: ids.runId, runId: 'resumed', state: null,
    tools: [], context: [], messages: [], forwardedProps: {},
    resume: [{ interruptId: choice.id, status: 'resolved', payload: { kind: 'choice', value: 'today' } }] };
  expect(registry.parkCard({ ...pause, card: choice })).toBe(true);
  expect(registry.claimCard({ input, ownerKey: 'other' }, { audit })).toBeUndefined();
  expect(registry.claimCard({ input, ownerKey: owner.ownerKey }, { audit })).toBeDefined();
  expect(registry.claimCard({ input, ownerKey: owner.ownerKey }, { audit })).toBeUndefined();
  expect(record).toHaveBeenCalledExactlyOnceWith({
    cardId: choice.id, threadId: ids.threadId, parentRunId: ids.runId, actorId: 'person', answeredAtMs: 10,
    decision: { kind: 'choice', value: 'today' },
  });
});

function sessionFixture(card: ApprovalCardRequest, options: Pick<AgUiConfirmationSessionPorts, 'requestApprovalCardReopen' | 'onApprovalCardExpired'> = {}) {
  const resume = vi.fn(async (_required: { input: unknown }) => true);
  const cancel = vi.fn(async (_required: { input: unknown }) => {});
  const onApprovalCard = vi.fn();
  const session = createAgUiConfirmationSession({ signal: new AbortController().signal, ports: {
    resume, cancel, mintId: () => 'resumed', onResumeError: vi.fn(), acceptConfirmation: () => false, onConfirmation: vi.fn(),
    acceptApprovalCard: () => true, onApprovalCard, ...options,
  } });
  const segment = session.beginSegment(ids);
  const text = createAgUiTextSegment({ ...ids, ids: { next: ({ prefix, ordinal }) => `${prefix}-${ordinal}` },
    customEventNames: { usage: 'usage', status: 'status', extensionPrefix: 'ext.' }, copy: { noReply: 'No reply', interrupted: 'Stopped' },
    writeEvent: ({ event }) => { segment.observe({ event: EventSchemas.parse(JSON.parse(JSON.stringify(event))) as AGUIEvent }); } });
  text.start({});
  text.approval({ card });
  return { resume, cancel, session, onApprovalCard };
}

it('replaces the expired live answer right only after the authenticated retry port returns a fresh card', async () => {
  const fresh = { ...batch, id: 'fresh-card' };
  const onApprovalCardExpired = vi.fn();
  const requestApprovalCardReopen = vi.fn(async () => ({ status: 'reopened' as const, card: fresh }));
  const { session, resume, onApprovalCard } = sessionFixture(batch, { requestApprovalCardReopen, onApprovalCardExpired });
  await expect(session.reopenCard({ cardId: batch.id })).resolves.toEqual({ status: 'unavailable' });
  expect(session.expireCard({})).toBe(true);
  expect(onApprovalCardExpired).toHaveBeenCalledExactlyOnceWith({ card: batch }, {});
  const answer = { kind: 'batch', decisions: [{ id: 'east', decision: 'allow' }, { id: 'west', decision: 'deny' }] } as const;
  await expect(session.answerCard({ cardId: batch.id, answer })).resolves.toBe(false);
  await expect(session.reopenCard({ cardId: batch.id })).resolves.toEqual({ status: 'reopened', card: fresh });
  expect(requestApprovalCardReopen).toHaveBeenCalledExactlyOnceWith({
    cardId: batch.id, threadId: ids.threadId, parentRunId: ids.runId, signal: expect.any(AbortSignal),
  }, {});
  expect(onApprovalCard).toHaveBeenLastCalledWith({ card: fresh }, {});
  expect(resume).not.toHaveBeenCalled();
  await expect(session.answerCard({ cardId: fresh.id, answer })).resolves.toBe(true);
  expect(resume).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({
    resume: [{ interruptId: fresh.id, status: 'resolved', payload: answer }],
  }) }, {});
});

it('keeps an opted-in live turn available for a retry and still stops at its deadline', async () => {
  vi.useFakeTimers();
  try {
    const onDone = vi.fn();
    const onApprovalCardExpired = vi.fn();
    const events = [
      { type: EventType.RUN_STARTED, ...ids },
      { type: EventType.RUN_FINISHED, ...ids, outcome: { type: 'interrupt', interrupts: [
        { id: batch.id, reason: 'confirmation', metadata: { approvalCard: batch } },
      ] } },
    ];
    const request = vi.fn(async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
    const turn = createAgUiLiveTurn({ signal: new AbortController().signal, idleTimeoutMs: 100, approvalTimeoutMs: 10,
      ports: { headers: async () => ({}), request, refusal: vi.fn(), onEvent: vi.fn(), onFailure: vi.fn(), onDone, onStop: vi.fn() },
      confirmation: { mintId: () => 'ack', acceptConfirmation: () => false, onConfirmation: vi.fn(), cancel: vi.fn(),
        acceptApprovalCard: () => true, onApprovalCard: vi.fn(), onApprovalCardExpired,
        requestApprovalCardReopen: async () => ({ status: 'changed', message: 'The target changed.' }) },
    });
    await turn.startSegment({ input: { ...ids, state: null, tools: [], context: [], messages: [], forwardedProps: {} } }).completed;
    await vi.advanceTimersByTimeAsync(10);
    expect(onApprovalCardExpired).toHaveBeenCalledExactlyOnceWith({ card: batch }, {});
    await expect(turn.reopenCard({ cardId: batch.id })).resolves.toEqual({ status: 'changed', message: 'The target changed.' });
    expect(onDone).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ outcome: 'failed', events: [] }, {});
  } finally {
    vi.useRealTimers();
  }
});

it('parks one batch and carries every per-item decision in one owner-bound resume', async () => {
  const registry = registryFixture();
  const { session, resume, onApprovalCard } = sessionFixture(batch);
  expect(registry.parkCard({ ...pause, card: batch })).toBe(true);
  expect(onApprovalCard).toHaveBeenCalledExactlyOnceWith({ card: batch }, {});
  const answer = { kind: 'batch', decisions: [{ id: 'east', decision: 'allow' }, { id: 'west', decision: 'deny' }] } as const;
  await expect(session.answerCard({ cardId: batch.id, answer })).resolves.toBe(true);
  expect(resume).toHaveBeenCalledOnce();
  const input = resume.mock.calls[0]![0].input as { tools: unknown[]; resume: unknown[] };
  expect(input.tools).toEqual([]);
  expect(input.resume).toEqual([{ interruptId: batch.id, status: 'resolved', payload: answer }]);
  expect(registry.claimCard({ input, ownerKey: 'foreign' })).toBeUndefined();
  const legacy = { ...input, resume: [{ interruptId: batch.id, status: 'resolved', payload: 'allow' }] };
  expect(registry.claim({ input: legacy, ownerKey: owner.ownerKey })).toBeUndefined();
  expect(await session.answer({ interruptId: batch.id, allow: true })).toBe(false);
  expect(registry.claimCard({ input, ownerKey: owner.ownerKey })).toMatchObject({ answer, runId: 'resumed' });
  expect(registry.claimCard({ input, ownerKey: owner.ownerKey })).toBeUndefined();
});

it('rejects partial or duplicate decisions without consuming the batch and cancels it as one unit', async () => {
  const registry = registryFixture();
  const { session, resume, cancel } = sessionFixture(batch);
  registry.parkCard({ ...pause, card: batch });
  const decision = { id: 'east', decision: 'allow' } as const;
  for (const decisions of [[decision], [decision, decision]]) {
    const answer = { kind: 'batch', decisions } as const;
    await expect(session.answerCard({ cardId: batch.id, answer })).resolves.toBe(false);
    const input = { ...ids, parentRunId: ids.runId, runId: 'forged', tools: [], context: [], messages: [], state: null, forwardedProps: {},
      resume: [{ interruptId: batch.id, status: 'resolved', payload: answer }] };
    expect(registry.claimCard({ input, ownerKey: owner.ownerKey })).toBeUndefined();
  }
  expect(resume).not.toHaveBeenCalled();
  session.stop({});
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({
    resume: [{ interruptId: batch.id, status: 'cancelled' }],
  }) }, {});
  expect(registry.claimCard({ input: cancel.mock.calls[0]![0].input, ownerKey: owner.ownerKey })).toMatchObject({ answer: 'cancelled' });
});

it('maps elicitation enum and titled options through a choice answer without changing the wire value', async () => {
  const { requestedSchema } = choice;
  expect(readApprovalChoiceSchema({ requestedSchema })).toMatchObject({ field: 'slot', options: [
    { value: 'today', label: 'Today' }, { value: 'tomorrow', label: 'Tomorrow' }, { value: 'week', label: 'Next week' },
  ] });
  const bare = { ...requestedSchema, properties: { slot: { type: 'string', enum: ['today', 'tomorrow'] } } };
  expect(readApprovalChoiceSchema({ requestedSchema: bare })?.options).toEqual([
    { value: 'today', label: 'today' }, { value: 'tomorrow', label: 'tomorrow' },
  ]);
  const registry = registryFixture();
  const { session, resume } = sessionFixture(choice);
  registry.parkCard({ ...pause, card: choice });
  const answer = { kind: 'choice', value: 'Thursday afternoon' } as const;
  await expect(session.answerCard({ cardId: choice.id, answer })).resolves.toBe(true);
  const input = resume.mock.calls[0]![0].input;
  expect(registry.claimCard({ input, ownerKey: owner.ownerKey })).toMatchObject({ answer, runId: 'resumed' });
});

it('accepts a titled enum value as-is and rejects unlisted values on a strict card', async () => {
  const strict = { ...choice, allowCustom: false };
  const { session, resume } = sessionFixture(strict);
  for (const value of ['Today', 'Thursday']) {
    expect(await session.answerCard({ cardId: strict.id, answer: { kind: 'choice', value } })).toBe(false);
  }
  const answer = { kind: 'choice', value: 'today' } as const;
  expect(await session.answerCard({ cardId: strict.id, answer })).toBe(true);
  expect(resume).toHaveBeenCalledExactlyOnceWith({ input: expect.objectContaining({
    resume: [{ interruptId: strict.id, status: 'resolved', payload: answer }],
  }) }, {});
});

it('reserves the fourth slot for custom and rejects an over-cap card without truncating its schema', () => {
  const requestedSchema = { type: 'object', required: ['slot'], properties: {
    slot: { type: 'string', enum: ['a', 'b', 'c', 'd'] },
  } } as const;
  const registry = registryFixture();
  expect(registry.parkCard({ ...pause, card: { ...choice, requestedSchema } })).toBe(false);
  expect(createApprovalChoiceForm({ card: { ...choice, requestedSchema, allowCustom: false } })?.questions[0]?.options).toHaveLength(4);
  expect(createApprovalChoiceForm({ card: choice })?.questions[0]).toMatchObject({ recommendFirst: true, allowCustom: true });
});

it('exposes only scoped pending cards as model context, with no approval tool', () => {
  const registry = registryFixture();
  const detail = { label: 'Message body', value: 'Text for the reviewer' };
  registry.parkCard({ ...pause, card: { ...batch, items: batch.items.map(item => ({ ...item, detail })) } });
  registry.parkCard({ ...pause, card: { ...choice, detail } });
  const context = registry.readCardContext(owner);
  expect(context?.description).toBe('Pending user decisions. You may recommend a choice, but only the user can submit it.');
  expect(JSON.parse(context!.value)).toEqual([batch, choice]);
  expect(Object.keys(context ?? {})).toEqual(['description', 'value']);
  expect(registry.readCardContext({ ...owner, ownerKey: 'foreign' })).toBeUndefined();
  expect(registry.readCardContext({ ...owner, parentRunId: 'different-run' })).toBeUndefined();
  registry.abandon({ interruptId: batch.id, reason: 'stopped' });
  expect(JSON.parse(registry.readCardContext(owner)!.value)).toEqual([choice]);
});

it('does not downgrade an approval card into a legacy confirmation', () => {
  const onConfirmation = vi.fn();
  const session = createAgUiConfirmationSession({ signal: new AbortController().signal, ports: {
    resume: vi.fn(), cancel: vi.fn(), mintId: () => 'resumed', onResumeError: vi.fn(), acceptConfirmation: () => true, onConfirmation,
  } });
  const segment = session.beginSegment(ids);
  segment.observe({ event: { type: EventType.RUN_STARTED, ...ids } });
  expect(segment.observe({ event: { type: EventType.RUN_FINISHED, ...ids, outcome: { type: 'interrupt', interrupts: [
    { id: batch.id, reason: 'confirmation', metadata: { approvalCard: batch } },
  ] } } })).toBe('invalid');
  expect(onConfirmation).not.toHaveBeenCalled();
});
