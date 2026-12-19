import { expect, it, vi } from 'vitest';
import type { ApprovalCardRequest } from '../../approval-cards.js';
import { createAgUiResumeRegistry, type ApprovalCardReopenOptions } from '../../resume.js';

const owner = { ownerKey: 'owner', threadId: 'thread', parentRunId: 'parent' };
const card = { kind: 'batch', id: 'first', items: [{ id: 'item', target: 'Send draft' }] } as const satisfies ApprovalCardRequest;
const address = { ...owner, cardId: card.id };
const answer = { kind: 'batch', decisions: [{ id: 'item', decision: 'allow' }] };
const state = { cursor: 'parked' };

function claimInput({ id }: { id: string }) {
  return { threadId: owner.threadId, parentRunId: owner.parentRunId, runId: 'ack', tools: [], messages: [],
    context: [], state: null, forwardedProps: {}, resume: [{ interruptId: id, status: 'resolved', payload: answer }] };
}

function fixture({ checkPrecondition = vi.fn(async () => ({ ok: true as const })), newCardId = () => 'fresh' }:
  Partial<Pick<ApprovalCardReopenOptions, 'checkPrecondition' | 'newCardId'>> = {}) {
  let now = 0;
  let current = true;
  const input = { target: 'draft', content: { title: 'First' } };
  const onAbandon = vi.fn();
  const timers: (() => void)[] = [];
  const registry = createAgUiResumeRegistry({ caps: { global: 2, perScope: 1 }, nowMs: () => now,
    schedule: ({ callback }) => { timers.push(callback); return () => {}; }, onAbandon });
  expect(registry.parkCard({ ...owner, scopeKey: 'scope', card, state, expiresAtMs: 20 }, {
    reopen: { input, checkPrecondition, isTurnCurrent: () => current, newCardId },
  })).toBe(true);
  return { registry, input, onAbandon, timers, checkPrecondition,
    tick: ({ at }: { at: number }) => { now = at; }, endTurn: () => { current = false; } };
}

it('rechecks frozen arguments and requires a new answer on a fresh card for the same parked call', async () => {
  const { registry, tick, input, checkPrecondition } = fixture();
  input.content.title = 'Modified outside the call';
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'unavailable' });
  tick({ at: 20 });
  await expect(registry.reopenCard({ ...address, ownerKey: 'other' })).resolves.toEqual({ status: 'unavailable' });
  expect(registry.claimCard({ input: claimInput({ id: card.id }), ownerKey: owner.ownerKey })).toBeUndefined();
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'reopened', card: { ...card, id: 'fresh' } });
  expect(checkPrecondition).toHaveBeenCalledExactlyOnceWith({ input: { target: 'draft', content: { title: 'First' } } });
  expect(registry.claimCard({ input: claimInput({ id: card.id }), ownerKey: owner.ownerKey })).toBeUndefined();
  expect(registry.claimCard({ input: claimInput({ id: 'fresh' }), ownerKey: owner.ownerKey }))
    .toMatchObject({ answer, entry: { state }, boundCall: { input: { target: 'draft', content: { title: 'First' } } } });
  expect(registry.claimCard({ input: claimInput({ id: 'fresh' }), ownerKey: owner.ownerKey })).toBeUndefined();
});

it('surfaces drift without creating a fresh answer right', async () => {
  const checkPrecondition = vi.fn(async () => ({ ok: false as const, message: 'The draft was renamed.' }));
  const { registry, tick } = fixture({ checkPrecondition });
  tick({ at: 20 });
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'changed', message: 'The draft was renamed.' });
  expect(registry.claimCard({ input: claimInput({ id: 'fresh' }), ownerKey: owner.ownerKey })).toBeUndefined();
});

it('refuses an expired retry window, including when the cleanup timer has not fired', async () => {
  const { registry, tick, timers, onAbandon, checkPrecondition } = fixture();
  tick({ at: 300_020 });
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'unavailable' });
  timers[0]!();
  expect(onAbandon).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'expired' }), {});
  expect(checkPrecondition).not.toHaveBeenCalled();
});

it('discarded or advanced turns cannot be reopened or claimed', async () => {
  const { registry, endTurn, tick, checkPrecondition } = fixture();
  tick({ at: 20 });
  endTurn();
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'unavailable' });
  expect(checkPrecondition).not.toHaveBeenCalled();
  expect(registry.claimCard({ input: claimInput({ id: card.id }), ownerKey: owner.ownerKey })).toBeUndefined();
});

it('serializes retries and rechecks the turn after asynchronous precondition verification', async () => {
  let release!: (verdict: { ok: true }) => void;
  const checkPrecondition = vi.fn(() => new Promise<{ ok: true }>(resolve => { release = resolve; }));
  const { registry, tick, endTurn } = fixture({ checkPrecondition });
  tick({ at: 20 });
  const first = registry.reopenCard(address);
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'unavailable' });
  endTurn();
  release({ ok: true });
  await expect(first).resolves.toEqual({ status: 'unavailable' });
  expect(checkPrecondition).toHaveBeenCalledOnce();
});

it('requires a distinct, unused card id', async () => {
  const { registry, tick } = fixture({ newCardId: () => card.id });
  tick({ at: 20 });
  await expect(registry.reopenCard(address)).resolves.toEqual({ status: 'unavailable' });
  expect(registry.claimCard({ input: claimInput({ id: card.id }), ownerKey: owner.ownerKey })).toBeUndefined();
});
