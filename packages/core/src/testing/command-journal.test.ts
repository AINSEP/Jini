import { describe, expect, it } from 'vitest';
import { undoTrashLabels, validateCommandPreview, type CommandInverse, type Actor, type CommandCommit, type CommandJournal, type Preview } from '../command-lifecycle.js';
import { commandInvocationJournalConformance, createInMemoryCommandInvocationJournal, commandJournalConformance, type CommandJournalFixture } from './command-journal.js';

// A transactional test store for exercising the suite itself. Adopters run the
// same suite against their own persistence and policy implementation.
function makeFixture({ inverses = [] }: { inverses?: readonly CommandInverse[] } = {}): CommandJournalFixture {
  const actor = { scope: 'scope', principal: 'owner', run: 'initial' };
  const secondRun = { ...actor, run: 'later' };
  const foreignActor = { ...secondRun, scope: 'another' };
  const restoredValues = ['first', 'second'];
  const initialVersions = ['1', '2'];
  let state = {
    values: [...restoredValues],
    versions: [...initialVersions],
    writes: 0,
    outbox: 0,
    receipt: undefined as { id: string; inverse: (CommandInverse & { payload: string })[]; expiresAt: number } | undefined,
    operations: new Map<string, { preview: Preview; result?: CommandCommit }>(),
  };
  const approvals = new Set<string>();
  let authorized = true;
  let active = true;
  let now = 0;
  const ttl = 30_000;
  let definition = 'v1';
  let fault: 'rollback' | 'reply' | undefined;
  const unavailable = new Error('Receipt unavailable.');
  const binding = (preview: Preview) => JSON.stringify(preview);
  const keyFor = (who: Actor, operation: string) => JSON.stringify([who.scope, who.principal, operation]);
  const targets = () => state.versions.map((version, index) => ({ kind: 'record', id: String(index), version }));
  const apply = validateCommandPreview({
    actor,
    operation: 'apply',
    tool: 'record.update',
    definitionVersion: definition,
    action: 'apply',
    inputJson: '{"value":"updated"}',
    targets: targets(),
    expiresAtMs: now + ttl,
  });

  function transaction(preview: Preview, result: CommandCommit): void {
    const undo = preview.action === 'undo';
    const receipt = state.receipt;
    if (undo && !receipt) throw unavailable;
    const next = {
      values: undo ? receipt!.inverse.map((entry, index) =>
        entry.undoable === false ? state.values[index]! : entry.payload) : ['updated', 'updated'],
      versions: state.versions.map((version, index) =>
        undo && receipt!.inverse[index]!.undoable === false ? version : version + 'x'),
      writes: state.writes + preview.targets.length,
      outbox: state.outbox + 1,
      receipt: result.receiptId ? { id: result.receiptId, inverse: state.values.map((payload, index) => ({ ...inverses[index], payload })), expiresAt: now + ttl } : undefined,
      operations: new Map(state.operations),
    };
    next.operations.set(keyFor(preview.actor, preview.operation), { preview, result });
    const interruption = fault;
    fault = undefined;
    if (interruption === 'rollback') throw new Error('Journal write failed.');
    state = next;
    if (interruption === 'reply') throw new Error('Reply lost.');
  }

  function assertEligible(preview: Preview): void {
    if (!approvals.has(binding(preview))) throw new Error('Approval required.');
    if (preview.action === 'undo' && !state.receipt) throw unavailable;
    if (preview.targets.some(target => target.version !== state.versions[Number(target.id)])) {
      throw new Error('Target changed.');
    }
  }

  function journal(): CommandJournal {
    return {
      async prepare(candidate) {
        const preview = validateCommandPreview(candidate);
        const key = keyFor(preview.actor, preview.operation);
        const old = state.operations.get(key);
        if (old) {
          if (binding(old.preview) !== binding(preview)) throw new Error('Binding conflict.');
          return old.preview;
        }
        state.operations.set(key, { preview });
        return preview;
      },
      async previewUndo(who, operation, receiptId) {
        if (state.receipt && now >= state.receipt.expiresAt) state.receipt = undefined;
        if (who.scope !== actor.scope || who.principal !== actor.principal || state.receipt?.id !== receiptId) throw unavailable;
        const { inverse } = state.receipt;
        const eligible = targets().filter((_, index) => inverse[index]!.undoable !== false);
        return this.prepare({
          ...apply, ...undoTrashLabels({ inverses: inverse }), tool: 'command.undo', actor: who, operation, action: 'undo', inputJson: JSON.stringify({ receiptId }), targets: eligible,
        });
      },
      async commit(candidate) {
        const key = keyFor(candidate.actor, candidate.operation);
        const old = state.operations.get(key);
        if (!old || binding(old.preview) !== binding(candidate)) throw new Error('Binding conflict.');
        const preview = old.preview;
        if (!active || !authorized || definition !== preview.definitionVersion) throw new Error('Authorization changed.');
        if (old.result) return old.result;
        assertEligible(preview);
        const result = { resultJson: '{"ok":true}', ...(preview.action === 'apply' ? { receiptId: crypto.randomUUID() } : {}) };
        transaction(preview, result);
        return result;
      },
    };
  }

  return {
    journal: journal(),
    apply,
    secondRun,
    foreignActor,
    restoredValues,
    async approve(preview) { approvals.add(binding(preview)); },
    async changeSecondTarget() { state.versions[1] += 'm'; },
    async revokeOriginalTool() { authorized = false; },
    async replaceDefinition() { definition = 'v2'; },
    async deactivateRun() { active = false; },
    async expireReceipt() { now += ttl; },
    async failAfterTargetWrites() { fault = 'rollback'; },
    async loseReplyAfterCommit() { fault = 'reply'; },
    async reopen() { return journal(); },
    isUnavailable(error) { return error === unavailable; },
    async inspect() {
      return {
        values: [...state.values],
        versions: [...state.versions],
        writes: state.writes,
        outbox: state.outbox,
        sealedInverses: Number(state.receipt !== undefined),
      };
    },
  };
}

commandJournalConformance({ describe, it, expect }, { async makeFixture(options) { return makeFixture(options); } });

commandInvocationJournalConformance({ describe, it, expect }, async () => createInMemoryCommandInvocationJournal());
