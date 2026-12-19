import { expect, it, vi } from 'vitest';
import { createSubjectErasure, SubjectErasureError, type ErasureParticipant, type ErasureProgressParticipant } from '../index.js';
import { createMemoryErasureRepo, createTestLane } from './memory-repo.js';

const locator = { requestId: 'request-a', subject: { scope: 'scope-a', id: 'subject-a' } };
const fixedTime = 123;

function step(id = 'chat', version = 1): ErasureParticipant {
  return { id, version, run: async () => 'completed' };
}

function setup() {
  const repo = createMemoryErasureRepo();
  const withSubjectLane = createTestLane();
  const clock = { nowMs: () => fixedTime };
  const compose = (participants: readonly (ErasureParticipant | ErasureProgressParticipant)[]) =>
    createSubjectErasure({ participants, repo, withSubjectLane, clock });
  return { repo, compose, withSubjectLane, clock };
}

it.each([
  { participants: [], code: 'empty-participants' },
  { participants: [step('  ')], code: 'invalid-participant' },
  { participants: [step('chat', 0)], code: 'invalid-participant' },
  { participants: [step('chat', 1.5)], code: 'invalid-participant' },
  { participants: [step('chat', 1), step('chat', 2)], code: 'duplicate-participant' },
])('rejects $code at composition', ({ participants, code }) => {
  const { compose } = setup();
  expect(() => compose(participants)).toThrow(SubjectErasureError);
  expect(() => compose(participants)).toThrow(expect.objectContaining({ code }));
});

it('rolls back both the intake row and the block, then atomically commits before effects', async () => {
  const { compose, repo } = setup();
  const run = vi.fn(async (): Promise<'completed'> => {
    expect(repo.isBlocked(locator.subject)).toBe(true);
    return 'completed';
  });
  const coordinator = compose([{ ...step(), run }]);
  repo.abortNextIntake();
  await expect(coordinator.request(locator)).rejects.toThrow('Injected failure before the intake commit');
  expect(repo.isBlocked(locator.subject)).toBe(false);
  expect(await coordinator.status(locator)).toBeNull();
  expect(await repo.scanUnfinished({ scope: locator.subject.scope, limit: 4 })).toEqual([]);
  await coordinator.request(locator);
  expect(repo.isBlocked(locator.subject)).toBe(true);
  expect(run).not.toHaveBeenCalled();
  expect((await coordinator.resume(locator))?.state).toBe('completed');
});

it('replays duplicate intake and denies reads and writes for another scope or subject', async () => {
  const { compose, repo } = setup();
  const coordinator = compose([step()]);
  const [first, replay] = await Promise.all([coordinator.request(locator), coordinator.request(locator)]);
  expect(replay).toEqual(first);
  const inaccessible = [
    { scope: 'scope-b', id: locator.subject.id },
    { scope: locator.subject.scope, id: 'subject-b' },
  ];
  for (const subject of inaccessible) {
    const other = { ...locator, subject };
    expect(await coordinator.status(other)).toBeNull();
    expect(await coordinator.resume(other)).toBeNull();
    await expect(coordinator.request(other)).rejects.toMatchObject({ code: 'request-conflict' });
    expect(repo.isBlocked(subject)).toBe(false);
  }
  expect(await repo.scanUnfinished({ scope: locator.subject.scope, limit: 4 })).toEqual([locator]);
  expect(await repo.scanUnfinished({ scope: 'scope-b', limit: 4 })).toEqual([]);
});

it('freezes intake order and versions and waits for the exact missing step after a restart', async () => {
  const { compose, repo } = setup();
  const initial = [step('chat'), step('identity', 2)];
  const started = compose(initial);
  initial.reverse();
  const accepted = await started.request(locator);
  expect(accepted).toEqual({
    requestId: locator.requestId, state: 'pending', completedStepIds: [], nextStep: { id: 'chat', version: 1 },
  });
  const complete = vi.fn(async (): Promise<'completed'> => 'completed');
  const changed = compose([{ ...step('identity', 3), run: complete }, { ...step('new'), run: complete }, step('chat')]);
  expect(await changed.request(locator)).toEqual(accepted);
  expect(await changed.resume(locator)).toEqual({
    requestId: locator.requestId, state: 'blocked', completedStepIds: ['chat'], nextStep: { id: 'identity', version: 2 },
  });
  expect(await changed.resume(locator)).toEqual(await changed.status(locator));
  expect(await compose([step('new')]).resume(locator)).toEqual(await changed.status(locator));
  expect(complete).not.toHaveBeenCalled();
  expect(repo.isBlocked(locator.subject)).toBe(true);
  // A retired step that already checkpointed need not be restored.
  const restored = compose([step('identity', 2)]);
  expect((await restored.resume(locator))?.state).toBe('completed');
});

it('scans unfinished IDs in scope in bounded pages after restart, excluding terminal rows', async () => {
  const { compose, repo } = setup();
  const started = compose([step()]);
  const second = { ...locator, requestId: 'request-b' };
  const third = { ...locator, requestId: 'request-c' };
  await started.request(third);
  await started.request(locator);
  await started.request(second);
  expect(await repo.scanUnfinished({ scope: 'scope-a', limit: 1 })).toEqual([locator]);
  expect(await repo.scanUnfinished({ scope: 'scope-a', afterRequestId: locator.requestId, limit: 1 })).toEqual([second]);
  expect((await compose([step()]).resume(second))?.state).toBe('completed');
  expect(await repo.scanUnfinished({ scope: 'scope-a', afterRequestId: locator.requestId, limit: 2 })).toEqual([third]);
});

it('serializes workers across requests for the same subject and replays the minimal receipt', async () => {
  const { compose, repo } = setup();
  const run = vi.fn(async ({ requestId }: { requestId: string }): Promise<'completed'> => {
    active += 1;
    peak = Math.max(active, peak);
    await Promise.resolve();
    order.push(requestId);
    active -= 1;
    return 'completed';
  });
  let active = 0;
  let peak = 0;
  const order: string[] = [];
  const firstWorker = compose([{ ...step(), run }]);
  const secondWorker = compose([{ ...step(), run }]);
  const second = { ...locator, requestId: 'request-b' };
  await firstWorker.request(locator);
  await firstWorker.request(second);

  const [finished] = await Promise.all([
    firstWorker.resume(locator), secondWorker.resume(second), secondWorker.resume(locator),
  ]);
  expect(order).toEqual([locator.requestId, second.requestId]);
  expect(peak).toBe(1);
  expect(run).toHaveBeenCalledTimes(2);
  expect(finished).toEqual({
    state: 'completed', receipt: { requestId: locator.requestId, completedAtMs: fixedTime, completedStepIds: ['chat'] },
  });
  expect(await secondWorker.resume(locator)).toEqual(finished);
  expect(await secondWorker.request(locator)).toEqual(finished);
  expect(await secondWorker.status(locator)).toEqual(finished);
  expect(repo.isBlocked(locator.subject)).toBe(true);
});

it('reports the winning receipt when its checkpoint revision has gone stale', async () => {
  const { repo, withSubjectLane, clock } = setup();
  const checkpoint = vi.fn(repo.checkpoint);
  const coordinator = createSubjectErasure({
    repo: { ...repo, checkpoint }, withSubjectLane, clock,
    participants: [{ ...step(), async run() {
      await repo.checkpoint({
        locator, expectedRevision: 0,
        receipt: { requestId: locator.requestId, completedAtMs: 7, completedStepIds: ['chat'] },
      });
      return 'completed';
    } }],
  });
  await coordinator.request(locator);
  expect(await coordinator.resume(locator)).toEqual({
    state: 'completed', receipt: { requestId: locator.requestId, completedAtMs: 7, completedStepIds: ['chat'] },
  });
  expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 0 }));
  expect(await checkpoint.mock.results[0]?.value).toBeNull();
});

class TestEffectAbort extends Error {}

it('leaves the first step unfinished after an interruption before the effect', async () => {
  const { compose, repo } = setup();
  const interrupted = compose([{ ...step(), async run() { throw new TestEffectAbort('Interrupted before erasing'); } }]);
  const accepted = await interrupted.request(locator);
  await expect(interrupted.resume(locator)).rejects.toThrow(TestEffectAbort);
  expect(await interrupted.status(locator)).toEqual(accepted);
  expect(repo.isBlocked(locator.subject)).toBe(true);
  expect((await compose([step()]).resume(locator))?.state).toBe('completed');
});

it('rejects a ledger row with no next step and no committed receipt', async () => {
  const { repo, withSubjectLane, clock } = setup();
  const coordinator = createSubjectErasure({
    repo: { ...repo, read: async () => ({ locator, steps: [step()], revision: 1, receipt: null }) },
    withSubjectLane, clock, participants: [step()],
  });
  await expect(coordinator.status(locator)).rejects.toMatchObject({ code: 'invalid-ledger-progress' });
});

it('persists evidence and cumulative counts across retries without reopening a completed participant', async () => {
  const { compose, repo } = setup();
  const evidence = { identifierDigest: 'opaque-digest', keyVersion: 'v1', purpose: 'delivery', topic: 'updates', reason: 'opt-out' };
  const runWithProgress = vi.fn<ErasureProgressParticipant['runWithProgress']>()
    .mockResolvedValueOnce({ status: 'pending', removedCount: 2, keptSuppression: [evidence] })
    .mockResolvedValueOnce({ status: 'completed', removedCount: 1 })
    .mockResolvedValueOnce({ status: 'completed', removedCount: 3, keptSuppression: [evidence] });
  const participants = [{ id: 'first', version: 1, runWithProgress }, step('next')];
  const first = compose(participants);
  await first.request(locator);
  expect((await first.resume(locator))?.checkpoints).toEqual([
    { id: 'first', version: 1, status: 'pending', removedCount: 2, keptSuppression: [evidence] },
  ]);

  const restarted = compose(participants);
  expect((await restarted.resume(locator))?.checkpoints).toEqual([
    { id: 'first', version: 1, status: 'failed', removedCount: 2, keptSuppression: [evidence] },
  ]);
  expect((await repo.read(locator))?.revision).toBe(0);
  expect((await restarted.resume(locator))?.state).toBe('pending');
  const complete = await restarted.resume(locator);
  expect(complete?.state).toBe('completed');
  expect(complete?.checkpoints).toEqual([
    { id: 'first', version: 1, status: 'completed', removedCount: 3, keptSuppression: [evidence] },
  ]);
  expect(runWithProgress).toHaveBeenCalledTimes(3);
  expect(runWithProgress.mock.calls.map(([input]) => input.idempotencyKey)).toEqual(Array(3).fill(runWithProgress.mock.calls[0]![0].idempotencyKey));
});

it('records a blocked-phase evidence submission as failed without advancing the revision', async () => {
  const { compose, repo } = setup();
  const coordinator = compose([{ id: 'purge', version: 1, allowSuppressionEvidence: false, async runWithProgress() {
    return { status: 'completed', removedCount: 4, keptSuppression: [
      { identifierDigest: 'opaque-digest', keyVersion: 'v1', purpose: 'delivery', topic: 'updates', reason: 'opt-out' },
    ] };
  } }]);
  await coordinator.request(locator);
  const updated = await coordinator.resume(locator);
  expect(updated?.checkpoints).toEqual([
    { id: 'purge', version: 1, status: 'failed', removedCount: 0, keptSuppression: [] },
  ]);
  expect((await repo.read(locator))?.revision).toBe(0);
});

it('keeps only evidence fields and treats malformed suppression evidence as a failed checkpoint', async () => {
  const { compose } = setup();
  const entry = { identifierDigest: 'opaque-digest', keyVersion: 'v1', purpose: 'delivery', topic: 'updates', reason: 'opt-out' };
  const runWithProgress = vi.fn<ErasureProgressParticipant['runWithProgress']>()
    .mockResolvedValueOnce({ status: 'completed', removedCount: 1, keptSuppression: [{ ...entry, topic: '' }] })
    .mockResolvedValueOnce({ status: 'completed', removedCount: 1, keptSuppression: [Object.assign({}, entry, { extra: 'private' })] });
  const coordinator = compose([{ id: 'plan', version: 1, runWithProgress }]);
  await coordinator.request(locator);
  expect((await coordinator.resume(locator))?.checkpoints).toEqual([
    { id: 'plan', version: 1, status: 'failed', removedCount: 0, keptSuppression: [] },
  ]);
  const complete = await coordinator.resume(locator);
  expect(complete?.state).toBe('completed');
  expect(complete?.checkpoints).toEqual([
    { id: 'plan', version: 1, status: 'completed', removedCount: 1, keptSuppression: [entry] },
  ]);
});
