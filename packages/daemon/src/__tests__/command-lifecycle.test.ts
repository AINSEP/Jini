import { describe, expect, it } from 'vitest';
import {
  CommandInvocationError, createToolRegistry, undoTrashLabels,
  type DurableCommandJournal, type InvocationKey, type Preview, type ToolApprovalDescriber,
} from '@jini-ai/core';
import { createInMemoryCommandInvocationJournal } from '@jini-ai/core/testing/command-journal';
import { commandApproval, createCommandLifecycle } from '../command-lifecycle.js';
import { createToolExecutor } from '../tool-executor.js';
import type { ExecutionDelegate, ToolConfirmationRequest } from '../tool-executor-types.js';

const actor = { scope: 'tenant', principal: 'owner', run: 'run' };
const command = { commandScope: actor.scope, principal: { id: actor.principal }, run: { id: actor.run },
  toolId: 'update', operationId: 'call', input: { name: 'current' } };
const key: InvocationKey = { actor, tool: command.toolId, invocationId: command.operationId };

function fixture(describeApproval?: ToolApprovalDescriber) {
  const versions = new Map([['first', '1'], ['second', '2'], ['other', '3']]);
  const invocation = createInMemoryCommandInvocationJournal();
  const registry = createToolRegistry({});
  let resolveCount = 0;
  let writes = 0;
  let allowed = true;
  let now = 100;
  let selection = 'first';
  let loseReply = false;
  registry.register({
    descriptor: { id: 'update', description: 'Update records', inputSchema: { type: 'object',
      properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } },
    policy: { authorize: () => allowed ? 'allow' : 'deny' },
    ...(describeApproval ? { describeApproval, normalizeInput: ({ input }) => ({
      input: { name: String(input.name).trim() }, notes: [],
    }) } : {}),
    handler: () => { throw new Error('The legacy handler must never receive a reversible command'); },
  });
  const registration = {
    definitionVersion: 'original',
    async resolve() {
      resolveCount++;
      return [selection, 'second'].map(id => ({ kind: 'record', id, version: versions.get(id)! }));
    },
  };
  const journal: DurableCommandJournal = {
    ...invocation,
    async prepare(p) { return p; },
    async previewUndo() { throw new Error('No undo receipt in this fixture'); },
    async commit(p: Preview) {
      if (!allowed || registration.definitionVersion !== p.definitionVersion ||
          p.targets.some(target => versions.get(target.id) !== target.version)) {
        throw new CommandInvocationError('INVOCATION_CONFLICT');
      }
      const result = { resultJson: JSON.stringify({ updated: p.targets.map(target => target.id) }), receiptId: 'opaque' };
      await invocation.markCommitted({ ...key, actor: p.actor, invocationId: p.operation }, result);
      writes += p.targets.length;
      if (loseReply) throw new Error('Connection closed after commit');
      return result;
    },
  };
  const options = { tools: new Map([['update', registration]]), journal, nowMs: () => now, ttlMs: 5000 };
  return {
    journal,
    lifecycle: createCommandLifecycle(options),
    executor: (delegate: ExecutionDelegate) => createToolExecutor({ registry }, { commandLifecycle: options, delegate }),
    stats: () => ({ resolveCount, writes }),
    moveSelection: () => { selection = 'other'; },
    changeSecondVersion: () => versions.set('second', 'changed'),
    revoke: () => { allowed = false; },
    replaceDefinition: () => { registration.definitionVersion = 'replacement'; },
    expire: () => { now += 5000; },
    loseReply: () => { loseReply = true; },
  };
}

describe('durable tool commands', () => {
  it('reissues a pending preview on a new executor, keeping the original selection, versions and expiry', async () => {
    const f = fixture();
    const first = await f.lifecycle.preview(actor, 'update', command.operationId, '{"name":"current"}');
    f.moveSelection();
    let card: ToolConfirmationRequest | undefined;
    const result = await f.executor({ onConfirm(request) { card = request; return 'confirm'; } }).execute(command);
    expect(card?.presentation?.facts).toEqual([
      { label: 'record', value: 'first (version 1)' }, { label: 'record', value: 'second (version 2)' },
    ]);
    expect(card?.expiresInMs).toBe(first.expiresAtMs - 100);
    expect(result).toMatchObject({ status: 'completed', output: { updated: ['first', 'second'] }, receiptId: 'opaque' });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 2 });
  });

  it('describes durable commands from the normalized input and shows only redacted input', async () => {
    const input = { name: ' owner@example.test ' };
    const described: unknown[] = [];
    const f = fixture(async ({ input: normalized }) => {
      described.push(structuredClone(normalized));
      (normalized as typeof input).name = 'changed';
      return { summary: 'Update the selected record' };
    });
    const cards: ToolConfirmationRequest[] = [];
    const executor = f.executor({ onConfirm(card) { cards.push(card); return 'confirm'; } });
    expect(await executor.execute({ ...command, input })).toMatchObject({ status: 'completed' });
    expect(described).toEqual([{ name: 'owner@example.test' }]);
    expect(cards[0]?.input).toEqual({ name: expect.stringMatching(/^\[REDACTED:/) });
    expect(cards[0]?.presentation).toMatchObject({ summary: 'Update the selected record', facts: [
      { label: 'record', value: 'first (version 1)' }, { label: 'record', value: 'second (version 2)' },
    ] });
    expect(input.name).toBe(' owner@example.test ');
  });

  it('reads back a committed result after a lost reply without resolving or confirming again', async () => {
    const f = fixture();
    f.loseReply();
    const prompts: string[] = [];
    const delegate = { onConfirm() { prompts.push('confirm'); return 'confirm' as const; } };
    expect(await f.executor(delegate).execute(command)).toMatchObject({ status: 'failed' });
    f.moveSelection();
    expect(await f.executor(delegate).execute(command)).toMatchObject({
      status: 'completed', output: { updated: ['first', 'second'] }, receiptId: 'opaque',
    });
    expect(prompts).toEqual(['confirm']);
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 2 });
  });

  for (const [label, change] of [
    ['target version', (f: ReturnType<typeof fixture>) => f.changeSecondVersion()],
    ['authorization', (f: ReturnType<typeof fixture>) => f.revoke()],
    ['definition', (f: ReturnType<typeof fixture>) => f.replaceDefinition()],
  ] as const) {
    it(`refuses a drifted ${label} after preview without any write`, async () => {
      const f = fixture();
      const executor = f.executor({ onConfirm() { change(f); return 'confirm'; } });
      await expect(executor.execute(command)).rejects.toMatchObject({ code: 'INVOCATION_CONFLICT' });
      expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
    });
  }

  it('retires a denied operation across executors', async () => {
    const f = fixture();
    expect(await f.executor({ onConfirm: () => 'deny' }).execute(command)).toMatchObject({ status: 'confirmation-denied' });
    await expect(f.executor({ onConfirm: () => 'confirm' }).execute(command)).rejects.toMatchObject({
      code: 'INVOCATION_RETIRED', reason: 'denied',
    });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
  });

  it('retires an abort during approval', async () => {
    const f = fixture();
    const controller = new AbortController();
    const executor = f.executor({ onConfirm() { controller.abort(); } });
    expect(await executor.execute(command, { signal: controller.signal })).toMatchObject({ status: 'cancelled' });
    expect(await f.journal.get(key)).toEqual({ state: 'retired', reason: 'aborted' });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
  });

  it('retires an existing pending preview when a retry is already aborted', async () => {
    const f = fixture();
    await f.lifecycle.preview(actor, 'update', command.operationId, '{"name":"current"}');
    expect(await f.executor({}).execute(command, { signal: AbortSignal.abort() })).toMatchObject({ status: 'cancelled' });
    expect(await f.journal.get(key)).toEqual({ state: 'retired', reason: 'aborted' });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
  });

  it('retires an existing pending preview when current authorization denies a retry', async () => {
    const f = fixture();
    await f.lifecycle.preview(actor, 'update', command.operationId, '{"name":"current"}');
    f.revoke();
    expect(await f.executor({}).execute(command)).toMatchObject({ status: 'denied' });
    expect(await f.journal.get(key)).toEqual({ state: 'retired', reason: 'denied' });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
  });

  it('retires a pending preview at its exact expiry before showing another approval', async () => {
    const f = fixture();
    await f.lifecycle.preview(actor, 'update', command.operationId, '{"name":"current"}');
    f.expire();
    await expect(f.executor({ onConfirm: () => 'confirm' }).execute(command)).rejects.toMatchObject({
      code: 'INVOCATION_RETIRED', reason: 'expired',
    });
    expect(await f.journal.get(key)).toEqual({ state: 'retired', reason: 'expired' });
    expect(f.stats()).toEqual({ resolveCount: 1, writes: 0 });
  });
});

it('shows safe Trash labels while retaining strict target binding', () => {
  const targets = [{ kind: 'record', id: 'draft', version: '1' }];
  const undo: Preview = { actor, operation: 'undo', tool: 'command.undo', action: 'undo', definitionVersion: '1',
    expiresAtMs: 100, inputJson: '{"receiptId":"receipt"}', targets,
    ...undoTrashLabels({ inverses: [{ trashLabel: 'Draft for owner@example.test' }, { trashLabel: 'Two\nlines' }] }),
  };
  const { presentation } = commandApproval(undo);
  expect(presentation.facts).toEqual([
    { label: 'record', value: 'draft (version 1)' },
    { label: 'Moves to Trash', value: expect.stringMatching(/^Draft for \[REDACTED:/) },
    { label: 'Moves to Trash', value: 'Item' },
  ]);
  expect(presentation.facts?.[1]?.value).not.toContain('owner@example.test');
  expect(undo.targets).toEqual(targets);
  expect(() => commandApproval({ ...undo, targets: [{ ...targets[0]!, id: 'owner@example.test' }] }))
    .toThrow('Command targets cannot be represented');
});
