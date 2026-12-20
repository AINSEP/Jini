import {
  CommandInvocationError, validateCommandPreview,
  type CommandInvocationJournal, type InvocationKey, type InvocationState, type Preview,
} from '../command-lifecycle.js';
import type { ConformanceRunner } from '../contracts/server/conformance.js';

function identity({ actor: { scope, principal, run }, tool, invocationId }: InvocationKey): string {
  return JSON.stringify([scope, principal, run, tool, invocationId]);
}

function assertPending(state: InvocationState | undefined): asserts state is Extract<InvocationState, { state: 'pending' }> {
  // The terminal entries are tombstones and must never reopen.
  if (!state) throw new CommandInvocationError('INVOCATION_MISSING');
  if (state.state === 'retired') throw new CommandInvocationError('INVOCATION_RETIRED', state.reason);
  if (state.state === 'committed') throw new CommandInvocationError('INVOCATION_COMMITTED');
}

/** Process-local reference for port conformance. Production stores must persist the same transitions. */
export function createInMemoryCommandInvocationJournal(): CommandInvocationJournal {
  const entries = new Map<string, { binding: Preview; inputDigest: string; value: InvocationState }>();
  return {
    async get(key) {
      return entries.get(identity(key))?.value;
    },
    async putPending(key, binding, inputDigest) {
      const id = identity(key);
      const existing = entries.get(id);
      // Check the retained digest even on a tombstone so an ID cannot be rebound.
      if (existing) {
        if (existing.inputDigest !== inputDigest) throw new CommandInvocationError('INVOCATION_CONFLICT');
        return existing.binding;
      }
      // A new binding must belong to the authenticated key that owns it.
      if (id !== identity({ actor: binding.actor, tool: binding.tool, invocationId: binding.operation })) {
        throw new CommandInvocationError('INVOCATION_CONFLICT');
      }
      const snapshot = validateCommandPreview(binding);
      const value = Object.freeze({ state: 'pending' as const, binding: snapshot, inputDigest });
      entries.set(id, { binding: snapshot, inputDigest, value });
      return snapshot;
    },
    async markCommitted(key, result) {
      const entry = entries.get(identity(key));
      assertPending(entry?.value);
      entry!.value = Object.freeze({ state: 'committed', result: Object.freeze({ ...result }) });
    },
    async retire(key, reason) {
      const entry = entries.get(identity(key));
      // Repeat retirement preserves the first reason, even if the caller supplies another.
      if (entry?.value.state === 'retired') return;
      assertPending(entry?.value);
      entry!.value = Object.freeze({ state: 'retired', reason });
    },
  };
}

const actor = { scope: 'tenant', principal: 'user', run: 'run' };
const key = { actor, tool: 'update', invocationId: 'call' };
const binding: Preview = {
  actor, tool: key.tool, operation: key.invocationId, definitionVersion: 'v1',
  action: 'apply', inputJson: '{}', targets: [{ kind: 'record', id: 'one', version: 'v1' }],
  expiresAtMs: 100,
};
const result = { resultJson: '{"ok":true}', receiptId: 'receipt' };

function registerPendingCases({ it, expect }: ConformanceRunner, make: () => Promise<CommandInvocationJournal>): void {
  it('reads missing and pending entries without changing them and isolates actor, tool, and invocation', async () => {
    const journal = await make();
    expect(await journal.get(key)).toEqual(undefined);
    await journal.putPending(key, binding, 'input');
    const pending = { state: 'pending', binding, inputDigest: 'input' };
    expect(await journal.get(key)).toEqual(pending);
    expect(await journal.get(key)).toEqual(pending);
    for (const lookup of [
      { ...key, actor: { ...actor, scope: 'other' } },
      { ...key, actor: { ...actor, principal: 'other' } },
      { ...key, actor: { ...actor, run: 'other' } },
      { ...key, tool: 'other' },
      { ...key, invocationId: 'other' },
    ]) expect(await journal.get(lookup)).toEqual(undefined);
  });
  it('preserves a single frozen binding under concurrent inserts and rejects a changed digest', async () => {
    const journal = await make();
    const alternative = { ...binding, expiresAtMs: 200 };
    const [first, second] = await Promise.all([
      journal.putPending(key, binding, 'input'), journal.putPending(key, alternative, 'input'),
    ]);
    expect(first).toEqual(second);
    expect(await journal.get(key)).toEqual({ state: 'pending', binding: first, inputDigest: 'input' });
    expect(await refusal(() => journal.putPending(key, alternative, 'different'))).toEqual({ code: 'INVOCATION_CONFLICT', reason: undefined });
  });
}

function errorFields(error: unknown): unknown {
  // Adapters may use their own error class while retaining the typed codes.
  if (typeof error !== 'object' || error === null) return error;
  const { code, reason } = error as Partial<CommandInvocationError>;
  return { code, reason };
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return errorFields(error);
  }
  throw new Error('Expected the invocation transition to fail.');
}

function registerTerminalCases({ it, expect }: ConformanceRunner, make: () => Promise<CommandInvocationJournal>): void {
  it('commits pending once and returns the immutable stored result', async () => {
    const journal = await make();
    expect(await refusal(() => journal.markCommitted(key, result))).toEqual({ code: 'INVOCATION_MISSING', reason: undefined });
    await journal.putPending(key, binding, 'input');
    await journal.markCommitted(key, result);
    expect(await refusal(() => journal.markCommitted(key, { resultJson: 'null' }))).toEqual({ code: 'INVOCATION_COMMITTED', reason: undefined });
    expect(await refusal(() => journal.retire(key, 'aborted'))).toEqual({ code: 'INVOCATION_COMMITTED', reason: undefined });
    expect(await journal.get(key)).toEqual({ state: 'committed', result });
  });
  for (const reason of ['denied', 'aborted', 'expired'] as const) {
    it(`retires pending as ${reason} and preserves the terminal reason`, async () => {
      const journal = await make();
      expect(await refusal(() => journal.retire(key, reason))).toEqual({ code: 'INVOCATION_MISSING', reason: undefined });
      await journal.putPending(key, binding, 'input');
      await journal.retire(key, reason);
      await journal.retire(key, 'aborted');
      expect(await refusal(() => journal.markCommitted(key, result))).toEqual({ code: 'INVOCATION_RETIRED', reason });
      expect(await journal.get(key)).toEqual({ state: 'retired', reason });
    });
  }
  it('allows exactly one commit or retirement to win a race', async () => {
    const journal = await make();
    await journal.putPending(key, binding, 'input');
    const [commit, retire] = await Promise.allSettled([
      journal.markCommitted(key, result), journal.retire(key, 'aborted'),
    ]);
    // Each adapter may serialize in either order, but the loser must observe the winner.
    if (commit.status === 'fulfilled') {
      expect(retire.status).toBe('rejected');
      expect(errorFields((retire as PromiseRejectedResult).reason)).toEqual({ code: 'INVOCATION_COMMITTED', reason: undefined });
      expect(await journal.get(key)).toEqual({ state: 'committed', result });
    } else {
      expect(retire).toEqual({ status: 'fulfilled', value: undefined });
      expect(errorFields(commit.reason)).toEqual({ code: 'INVOCATION_RETIRED', reason: 'aborted' });
      expect(await journal.get(key)).toEqual({ state: 'retired', reason: 'aborted' });
    }
  });
}

export function commandInvocationJournalConformance(runner: ConformanceRunner, make: () => Promise<CommandInvocationJournal>): void {
  registerPendingCases(runner, make);
  registerTerminalCases(runner, make);
}
