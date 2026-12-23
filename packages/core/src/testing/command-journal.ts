import { validateCommandPreview } from '../command-lifecycle.js';
import type { Actor, CommandCommit, CommandInverse, CommandJournal, Preview } from '../command-lifecycle.js';
import type { ConformanceRunner } from '../contracts/server/conformance.js';

/**
 * Fresh transaction fixture with two targets and three active actors. The second
 * run shares the apply actor's scope and principal. Each hook acts on the real
 * test store, policy, clock, or fault injection point used by the adapter.
 */
export interface CommandJournalFixture {
  journal: CommandJournal;
  apply: Preview;
  secondRun: Actor;
  foreignActor: Actor;
  restoredValues: readonly unknown[];
  approve(preview: Preview): Promise<void>;
  changeSecondTarget(): Promise<void>;
  revokeOriginalTool(): Promise<void>;
  replaceDefinition(): Promise<void>;
  deactivateRun(): Promise<void>;
  expireReceipt(receiptId: string): Promise<void>;
  failAfterTargetWrites(): Promise<void>;
  loseReplyAfterCommit(): Promise<void>;
  reopen(): Promise<CommandJournal>;
  isUnavailable(error: unknown): boolean;
  inspect(): Promise<{
    values: readonly unknown[];
    versions: readonly string[];
    writes: number;
    outbox: number;
    sealedInverses: number;
  }>;
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected command journal to refuse the operation.');
}

async function approved(fixture: CommandJournalFixture): Promise<Preview> {
  const preview = await fixture.journal.prepare(fixture.apply);
  await fixture.approve(preview);
  return preview;
}

async function applyWithReceipt(fixture: CommandJournalFixture): Promise<string> {
  const result = await fixture.journal.commit(await approved(fixture));
  // The undo cases require a real committed receipt issued by the adapter.
  if (!result.receiptId) throw new Error('Expected a receipt for a reversible command.');
  return result.receiptId;
}

function registerConflictCases({ it, expect }: ConformanceRunner, make: () => Promise<CommandJournalFixture>): void {
  const conflicts = {
    'one of two targets changed': (f: CommandJournalFixture) => f.changeSecondTarget(),
    'original tool policy revoked': (f: CommandJournalFixture) => f.revokeOriginalTool(),
    'tool definition replaced': (f: CommandJournalFixture) => f.replaceDefinition(),
    'run deactivated': (f: CommandJournalFixture) => f.deactivateRun(),
  };
  for (const [name, change] of Object.entries(conflicts)) {
    it(`refuses a commit with ${name}`, async () => {
      const fixture = await make();
      const preview = await approved(fixture);
      await change(fixture);
      const before = await fixture.inspect();
      await refusal(() => fixture.journal.commit(preview));
      expect(await fixture.inspect()).toEqual(before);
    });
  }
  it('rejects a forged preview and a changed binding on retry', async () => {
    const fixture = await make();
    const preview = await approved(fixture);
    const forged = { ...preview, expiresAtMs: preview.expiresAtMs + 1 };
    const before = await fixture.inspect();
    await refusal(() => fixture.journal.prepare(forged));
    await refusal(() => fixture.journal.commit(forged));
    expect(await fixture.inspect()).toEqual(before);
  });
}

function registerTransactionCases({ it, expect }: ConformanceRunner, make: () => Promise<CommandJournalFixture>): void {
  it('returns the original preview on exact prepare retry', async () => {
    const fixture = await make();
    const before = await fixture.inspect();
    const first = await fixture.journal.prepare(fixture.apply);
    const retry = await fixture.journal.prepare(fixture.apply);
    expect(retry).toEqual(first);
    expect(await fixture.inspect()).toEqual(before);
  });
  it('rolls back target writes, receipt, and outbox on journal failure', async () => {
    const fixture = await make();
    const preview = await approved(fixture);
    const before = await fixture.inspect();
    await fixture.failAfterTargetWrites();
    await refusal(() => fixture.journal.commit(preview));
    expect(await fixture.inspect()).toEqual(before);
    const reopened = await fixture.reopen();
    expect(await reopened.prepare(fixture.apply)).toEqual(preview);
    expect(await fixture.inspect()).toEqual(before);
  });
  it('recovers the committed result after a lost reply without applying twice', async () => {
    const fixture = await make();
    const preview = await approved(fixture);
    const before = await fixture.inspect();
    await fixture.loseReplyAfterCommit();
    await refusal(() => fixture.journal.commit(preview));
    const durable = await fixture.inspect();
    expect(durable.writes).toBe(before.writes + preview.targets.length);
    expect(durable.outbox).toBe(before.outbox + 1);
    expect(durable.sealedInverses).toBe(before.sealedInverses + 1);
    const reopened = await fixture.reopen();
    const recovered = await reopened.commit(await reopened.prepare(fixture.apply));
    expect(typeof recovered.receiptId).toBe('string');
    expect(await reopened.commit(preview)).toEqual(recovered);
    expect(await fixture.inspect()).toEqual(durable);
  });
}

function fulfilledCommit(result: PromiseSettledResult<CommandCommit> | undefined): CommandCommit {
  // A raced undo must produce exactly one observable successful restore.
  if (result?.status !== 'fulfilled') throw new Error('Expected an undo result.');
  return result.value;
}

function registerUndoRace({ it, expect }: ConformanceRunner, make: () => Promise<CommandJournalFixture>): void {
  it('restores once across runs, advances versions, and consumes the sealed inverse', async () => {
    const fixture = await make();
    const receiptId = await applyWithReceipt(fixture);
    const before = await fixture.inspect();
    const one = await fixture.journal.previewUndo(fixture.apply.actor, 'undo-one', receiptId);
    const two = await fixture.journal.previewUndo(fixture.secondRun, 'undo-two', receiptId);
    expect(two.trashLabels).toBe(undefined);
    expect(JSON.parse(two.inputJson)).toEqual({ receiptId });
    await fixture.approve(one);
    await fixture.approve(two);
    const results = await Promise.allSettled([fixture.journal.commit(one), fixture.journal.commit(two)]);
    const successes = results.filter(result => result.status === 'fulfilled');
    const losers = results.filter(result => result.status === 'rejected');
    expect(successes.length).toBe(1);
    expect(losers.map(result => fixture.isUnavailable(result.reason))).toEqual([true]);
    expect(fulfilledCommit(successes[0]).receiptId).toBe(undefined);
    const after = await fixture.inspect();
    expect(after.values).toEqual(fixture.restoredValues);
    expect(after.versions.map((version, index) => version === before.versions[index])).toEqual([false, false]);
    expect(after.writes).toBe(before.writes + one.targets.length);
    expect(after.outbox).toBe(before.outbox + 1);
    expect(after.sealedInverses).toBe(before.sealedInverses - 1);
  });
}

function registerUndoRefusals({ it, expect }: ConformanceRunner, make: () => Promise<CommandJournalFixture>): void {
  it('hides foreign and expired receipts and purges expired inverse material', async () => {
    const fixture = await make();
    const receiptId = await applyWithReceipt(fixture);
    const before = await fixture.inspect();
    const foreign = await refusal(() => fixture.journal.previewUndo(fixture.foreignActor, 'undo-foreign', receiptId));
    expect(fixture.isUnavailable(foreign)).toBe(true);
    expect(await fixture.inspect()).toEqual(before);
    await fixture.expireReceipt(receiptId);
    const expired = await refusal(() => fixture.journal.previewUndo(fixture.secondRun, 'undo-expired', receiptId));
    expect(fixture.isUnavailable(expired)).toBe(true);
    expect(await fixture.inspect()).toEqual({ ...before, sealedInverses: before.sealedInverses - 1 });
  });
  it('refuses undo when a post-commit target version changes', async () => {
    const fixture = await make();
    const receiptId = await applyWithReceipt(fixture);
    const preview = await fixture.journal.previewUndo(fixture.secondRun, 'undo-stale', receiptId);
    await fixture.approve(preview);
    await fixture.changeSecondTarget();
    const before = await fixture.inspect();
    await refusal(() => fixture.journal.commit(preview));
    expect(await fixture.inspect()).toEqual(before);
  });
}

type MakeFixture = (options?: { inverses?: readonly CommandInverse[] }) => Promise<CommandJournalFixture>;

function registerTrashPreview({ it, expect }: ConformanceRunner, make: MakeFixture): void {
  it('previews only eligible Trash labels after reopening, without inverse material', async () => {
    const fixture = await make({ inverses: [{ trashLabel: 'Draft' }, { trashLabel: 'Skipped', undoable: false }] });
    const receiptId = await applyWithReceipt(fixture);
    const before = await fixture.inspect();
    const journal = await fixture.reopen();
    const preview = await journal.previewUndo(fixture.secondRun, 'undo-trash', receiptId);
    expect(preview.trashLabels).toEqual(['Draft']);
    expect(JSON.parse(preview.inputJson)).toEqual({ receiptId });
    expect(preview).toEqual(validateCommandPreview(preview));
    await fixture.approve(preview);
    await refusal(() => journal.commit({ ...preview, trashLabels: ['Different'] }));
    await journal.commit(preview);
    const after = await fixture.inspect();
    expect(after.values).toEqual([fixture.restoredValues[0], before.values[1]]);
  });
}

/** Register the transaction and recovery acceptance cases for a host adapter. */
export function commandJournalConformance(
  runner: ConformanceRunner,
  { makeFixture }: { makeFixture: MakeFixture },
): void {
  runner.describe('Command journal adapter conformance', () => {
    registerConflictCases(runner, makeFixture);
    registerTransactionCases(runner, makeFixture);
    registerUndoRace(runner, makeFixture);
    registerTrashPreview(runner, makeFixture);
    registerUndoRefusals(runner, makeFixture);
  });
}

export { commandInvocationJournalConformance, createInMemoryCommandInvocationJournal } from './command-invocation-journal.js';
