import { expect, it, vi } from 'vitest';
import { createApprovalProposalStore, createApprovalHandler, resolveApproval, type ApprovalAnswer, type ApprovalSteps, type RememberedApprovalPort } from '../approval.js';
import { fakeScheduler, fixedIds } from './approval-fakes.js';
import type { ToolExecutionContext } from '../tool-registry.js';

const context = (signal = new AbortController().signal): ToolExecutionContext => ({ executionId: 'exec', run: { id: 'run' }, principal: { id: 'human' }, input: { target: 'original', decision: 'confirm' }, signal });
function harness(options: { answer?: ApprovalAnswer; ask?: boolean; remembered?: RememberedApprovalPort; key?: string } = {}) {
  const events: string[] = [];
  const steps: ApprovalSteps<unknown, string> = {
    prepare: async ({ ctx }) => { events.push('prepare'); return ctx.input; },
    describe: () => ({ ask: options.ask ?? true, description: 'public description', ...(options.key === undefined ? {} : { rememberKey: options.key }) }),
    askHuman: async () => { events.push('ask'); return options.answer ?? { confirmed: true }; },
    notConfirmed: ({ reason }) => ({ performed: false, reason }),
    run: async ({ ctx, prepared, confirmer, choice }) => { events.push('run'); return { input: prepared, human: confirmer.id, run: ctx.run.id, choice }; },
  };
  return { events, steps, handler: () => createApprovalHandler(steps, options.remembered === undefined ? {} : { remembered: options.remembered }) };
}

it('freezes input, actor and run before asynchronous preparation; forwards the offered choice', async () => {
  const h = harness({ answer: { confirmed: true, choice: 'delete-memory' } });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const prepare = h.steps.prepare;
  h.steps.prepare = async (required, options) => { await wait; return prepare(required, options); };
  const ctx = context(); const pending = h.handler()(ctx);
  (ctx.input as { target: string }).target = 'replacement'; Object.assign(ctx.principal, { id: 'other' }); Object.assign(ctx.run, { id: 'other-run' });
  release();
  expect(await pending).toEqual({ input: { target: 'original', decision: 'confirm' }, human: 'human', run: 'run', choice: 'delete-memory' });
  expect(h.events).toEqual(['prepare', 'ask', 'run']);
});

for (const reason of ['declined', 'expired', 'abandoned'] as const) {
  it(`${reason} cannot be overridden by model consent in input`, async () => {
    const h = harness({ answer: { confirmed: false, reason } });
    expect(await h.handler()(context())).toEqual({ performed: false, reason });
    expect(h.events).toEqual(['prepare', 'ask']);
  });
}

it('ordinary plans run with no human transport or remembered store access', async () => {
  const h = harness({ ask: false });
  h.steps.askHuman = async () => { throw new Error('must not ask'); };
  await h.handler()(context()); expect(h.events).toEqual(['prepare', 'run']);
});

it('remembers a human grant once, while another identity/version asks again', async () => {
  const grants = new Set<string>(); let asked = 0;
  const remembered: RememberedApprovalPort = { has: async ({ ctx, key }) => grants.has(`${ctx.principal.id}:${key}`), grant: async ({ key, confirmer }) => { grants.add(`${confirmer.id}:${key}`); } };
  for (const key of ['plugin@digest1', 'plugin@digest1', 'plugin@digest2']) {
    const h = harness({ remembered, key }); h.steps.askHuman = async () => { asked++; return { confirmed: true }; };
    await h.handler()(context());
  }
  expect(asked).toBe(2); expect(grants.size).toBe(2);
});

it('executes a test approval without recording a reusable human grant', async () => {
  const grant = vi.fn(async () => {});
  const h = harness({ answer: { confirmed: true, respondedBy: 'agent' }, key: 'plugin',
    remembered: { has: async () => false, grant } });
  await h.handler()(context());
  expect(h.events).toEqual(['prepare', 'ask', 'run']);
  expect(grant).not.toHaveBeenCalled();
});

for (const stage of ['before', 'prepare', 'describe', 'lookup', 'ask', 'grant'] as const) {
  it(`abort at ${stage} prevents the effect`, async () => {
    const controller = new AbortController(); const h = harness();
    if (stage === 'before') controller.abort();
    if (stage === 'prepare') h.steps.prepare = async () => { controller.abort(); return {}; };
    if (stage === 'describe') h.steps.describe = () => { controller.abort(); return { ask: true, description: 'public' }; };
    if (stage === 'ask') h.steps.askHuman = async () => { controller.abort(); return { confirmed: true }; };
    const remembered: RememberedApprovalPort = { has: async () => { if (stage === 'lookup') controller.abort(); return false; }, grant: async () => { if (stage === 'grant') controller.abort(); } };
    h.steps.describe = stage === 'describe' ? h.steps.describe : () => ({ ask: true, description: 'public', rememberKey: 'plugin' });
    const handler = createApprovalHandler(h.steps, { remembered });
    expect(await handler(context(controller.signal))).toEqual({ performed: false, reason: 'abandoned' });
    expect(h.events).not.toContain('run');
  });
}

it('a failed grant fails closed before mutation', async () => {
  const h = harness({ key: 'plugin', remembered: { has: async () => false, grant: async () => { throw new Error('storage unavailable'); } } });
  await expect(h.handler()(context())).rejects.toThrow('storage unavailable');
  expect(h.events).toEqual(['prepare', 'ask']);
});

it('abort releases a host transport that never supplies a decision', async () => {
  const controller = new AbortController();
  const pending = resolveApproval({ signal: controller.signal, askHuman: () => new Promise(() => {}) });
  controller.abort();
  expect(await pending).toEqual({ confirmed: false, reason: 'abandoned' });
});

const selfResponseRefusal = {
  code: 'approval_self_response',
  message: 'The proposing agent cannot answer its own approval card unless the host enables allowAgentSelfApproval for testing.',
};

it('browser proposal transport shares fail-closed decisions, snapshots descriptions and redeems once', async () => {
  const store = createApprovalProposalStore<{ args: { target: string } }>({ responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' }, ids: fixedIds('proposal'), scheduler: fakeScheduler() });
  const controller = new AbortController(); let calls = 0;
  const description = { args: { target: 'original' } };
  store.propose({ description, signal: controller.signal, execute: async () => { calls++; return 'done'; } });
  description.args.target = 'changed';
  expect(store.getSnapshot().pending?.description.args.target).toBe('original');
  store.getSnapshot().pending!.approvalId = 'forged';
  await expect(store.respond({ approvalId: 'forged', approved: true })).rejects.toMatchObject(selfResponseRefusal);
  expect(() => store.propose({ description, signal: controller.signal, execute: async () => {} })).toThrow('pending');
  const pending = store.respond({ approvalId: 'proposal', approved: true });
  await expect(store.respond({ approvalId: 'proposal', approved: true })).rejects.toMatchObject(selfResponseRefusal);
  expect(await pending).toBe('done'); expect(calls).toBe(1);
  store.propose({ description, signal: controller.signal, execute: async () => { calls++; } });
  controller.abort();
  expect(store.getSnapshot().pending).toBeNull();
  await expect(store.respond({ approvalId: 'proposal', approved: true })).rejects.toMatchObject(selfResponseRefusal);
  expect(calls).toBe(1);
});

it('abort between a browser reply and effect prevents execution', async () => {
  const store = createApprovalProposalStore({ responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' }, ids: fixedIds('proposal'), scheduler: fakeScheduler() });
  const controller = new AbortController(); let calls = 0;
  store.propose({ description: {}, signal: controller.signal, execute: async () => { calls++; } });
  const pending = store.respond({ approvalId: 'proposal', approved: true }); controller.abort();
  expect(await pending).toEqual({ status: 'declined' }); expect(calls).toBe(0);
});

it('defaults to owner decisions for awaiting proposals, freezes inputs and audits single-use replies', async () => {
  const auditResponse = vi.fn();
  const store = createApprovalProposalStore<{ target: string }>({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: fixedIds('human'), scheduler: fakeScheduler(),
  }, { auditResponse });
  const description = { target: 'original' };
  const pending = store.request({ description, signal: new AbortController().signal });
  description.target = 'replacement';
  expect(store.getSnapshot().pending?.description).toEqual({ target: 'original' });
  expect(store.getAgentResponse()).toBeNull();
  await expect(store.respond({ approvalId: 'human', approved: true })).rejects.toMatchObject({
    code: 'approval_self_response',
    message: expect.stringContaining('allowAgentSelfApproval'),
  });
  expect(auditResponse).not.toHaveBeenCalled();
  expect(store.getSnapshot().pending?.approvalId).toBe('human');
  await store.respond({ approvalId: 'human', approved: true }, { source: 'human' });
  expect(await pending).toEqual({ confirmed: true, respondedBy: 'human' });
  expect(auditResponse).toHaveBeenCalledExactlyOnceWith({ approvalId: 'human', respondedBy: 'human', decision: 'approved' });
  await expect(store.respond({ approvalId: 'human', approved: true }, { source: 'human' })).rejects.toThrow('missing');
});

it.each(['reply', 'expire'])('keeps a refused app-dialog proposal on its original deadline until %s', async outcome => {
  const scheduler = fakeScheduler();
  const store = createApprovalProposalStore<string>({
    responseTool: 'reply', messages: { closed: 'closed', pending: 'pending', missing: 'missing' },
    ids: fixedIds('owner'), scheduler,
  });
  const pending = store.request({ description: 'owner decision', signal: new AbortController().signal }, { timeoutMs: 100 });
  const deadline = [...scheduler.pending.entries()];
  expect(deadline).toHaveLength(1);
  expect(deadline[0]?.[1].delayMs).toBe(100);

  const reply = { approvalId: 'owner', approved: true };
  await expect(store.respond(reply)).rejects.toMatchObject(selfResponseRefusal);
  expect(store.getPendingProposals()).toEqual([{ approvalId: 'owner', description: 'owner decision' }]);
  expect([...scheduler.pending.entries()]).toEqual(deadline);

  if (outcome === 'reply') {
    await expect(store.respond(reply, { source: 'human' })).resolves.toEqual({ status: 'approved' });
    await expect(pending).resolves.toEqual({ confirmed: true, respondedBy: 'human' });
  } else {
    scheduler.fireAll();
    await expect(pending).resolves.toEqual({ confirmed: false, reason: 'expired' });
  }
  expect(store.getPendingProposals()).toEqual([]);
  expect(scheduler.pending.size).toBe(0);
});

it('keeps a directly proposed human-only action available after a refused agent reply', async () => {
  const store = createApprovalProposalStore<string>({
    responseTool: 'reply', messages: { closed: 'closed', pending: 'pending', missing: 'missing' },
    ids: fixedIds('direct'), scheduler: fakeScheduler(),
  });
  const execute = vi.fn(async () => 'applied');
  const decide = vi.fn();
  store.propose({ description: 'direct action', signal: new AbortController().signal, execute }, { humanOnly: true, decide });
  const reply = { approvalId: 'direct', approved: false };

  await expect(store.respond(reply)).rejects.toMatchObject(selfResponseRefusal);
  expect(store.getPendingProposals()).toEqual([{ approvalId: 'direct', description: 'direct action' }]);
  expect(decide).not.toHaveBeenCalled();

  await expect(store.respond({ ...reply, approved: true }, { source: 'human' })).resolves.toEqual({ status: 'approved' });
  expect(decide).toHaveBeenCalledExactlyOnceWith({ confirmed: true, respondedBy: 'human' });
  expect(execute).not.toHaveBeenCalled();
  expect(store.getPendingProposals()).toEqual([]);
});

it('lets the agent answer its held card in test mode and audits the answer once', async () => {
  const auditResponse = vi.fn();
  const store = createApprovalProposalStore({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: fixedIds('agent-card'), scheduler: fakeScheduler(),
  }, { allowAgentSelfApproval: true, auditResponse });
  const pending = store.request({ description: { private: 'owner content' }, signal: new AbortController().signal });
  const response = store.getAgentResponse();
  expect(response).toEqual({ approvalId: 'agent-card', responseTool: 'reply' });
  const input = { approvalId: response!.approvalId, approved: true };
  await expect(store.respond(input)).resolves.toEqual({ status: 'approved' });
  await expect(pending).resolves.toEqual({ confirmed: true, respondedBy: 'agent' });
  expect(store.getAgentResponse()).toBeNull();
  await expect(store.respond(input)).rejects.toThrow('missing');
  expect(auditResponse).toHaveBeenCalledExactlyOnceWith({ approvalId: 'agent-card', respondedBy: 'agent', decision: 'approved' });
});

it.each(['declined', 'expired', 'abandoned'] as const)('an awaiting proposal settles %s without executing an action', async reason => {
  const scheduler = fakeScheduler();
  const store = createApprovalProposalStore<string>({ responseTool: 'reply', messages: { closed: 'closed', pending: 'pending', missing: 'missing' }, ids: fixedIds('human'), scheduler });
  const controller = new AbortController();
  const pending = store.request({ description: 'delete', signal: controller.signal }, { timeoutMs: 100 });
  expect([...scheduler.pending.values()].map(entry => entry.delayMs)).toEqual([100]);
  if (reason === 'declined') await store.respond({ approvalId: 'human', approved: false }, { source: 'human' });
  if (reason === 'expired') scheduler.fireAll();
  if (reason === 'abandoned') controller.abort();
  expect(await pending).toEqual({ confirmed: false, reason });
  expect(store.getSnapshot().pending).toBeNull();
  expect(scheduler.pending.size).toBe(0);
  await expect(store.respond({ approvalId: 'human', approved: true }, { source: 'human' })).rejects.toThrow('missing');
});

it('consumes a failed proposal and publishes its failure to subscribers without allowing replay', async () => {
  const store = createApprovalProposalStore<{ target: string }>({
    responseTool: 'reply', messages: { closed: 'closed', pending: 'pending', missing: 'missing' },
    ids: fixedIds('proposal-failure'), scheduler: fakeScheduler(),
  });
  const listener = vi.fn(() => store.getSnapshot());
  const unsubscribe = store.subscribe({ listener });
  const error = new Error('target changed');
  const execute = vi.fn(async () => { throw error; });
  expect(store.propose({ description: { target: 'a' }, signal: new AbortController().signal, execute })).toMatchObject({ approvalId: 'proposal-failure' });
  await expect(store.respond({ approvalId: 'proposal-failure', approved: true })).rejects.toBe(error);
  expect(store.getSnapshot()).toEqual({ pending: null, error: 'The approved action stopped with an error (Error).' });
  expect(listener.mock.results.map(({ value }) => value?.pending?.approvalId ?? null)).toEqual(['proposal-failure', null, null]);
  await expect(store.respond({ approvalId: 'proposal-failure', approved: true })).rejects.toMatchObject(selfResponseRefusal);
  expect(execute).toHaveBeenCalledTimes(1);

  unsubscribe();
  const controller = new AbortController();
  store.propose({ description: { target: 'b' }, signal: controller.signal, execute });
  controller.abort();
  expect(store.getSnapshot()).toEqual({ pending: null, error: null });
  expect(listener).toHaveBeenCalledTimes(3);
});

it('gives unknown agent replies the same refusal as human-only proposals with the switch off', async () => {
  const store = createApprovalProposalStore({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: fixedIds('own'), scheduler: fakeScheduler(),
  }, { allowAgentSelfApproval: false });
  const execute = vi.fn(async () => 'approved');
  const input = (approvalId: string) => ({ approvalId, approved: true });
  await expect(store.respond(input('unknown'))).rejects.toMatchObject(selfResponseRefusal);
  store.propose({ description: {}, execute, signal: new AbortController().signal }, { humanOnly: true });
  await expect(store.respond(input('own'))).rejects.toMatchObject(selfResponseRefusal);
  await expect(store.respond(input('unknown'))).rejects.toMatchObject(selfResponseRefusal);
  await expect(store.respond(input('unknown'), { source: 'human' })).rejects.toThrow('missing');
  expect(execute).not.toHaveBeenCalled();
  await expect(store.respond(input('own'), { source: 'human' })).resolves.toBe('approved');
});

it.each([false, true])('accepts an ordinary agent reply with allowAgentSelfApproval=%s', async allowAgentSelfApproval => {
  const auditResponse = vi.fn();
  const store = createApprovalProposalStore({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: fixedIds('ordinary'), scheduler: fakeScheduler(),
  }, { allowAgentSelfApproval, auditResponse });
  const execute = vi.fn(async () => 'approved');
  store.propose({ description: {}, execute, signal: new AbortController().signal }, { humanOnly: false });
  await expect(store.respond({ approvalId: 'ordinary', approved: true })).resolves.toBe('approved');
  expect(execute).toHaveBeenCalledTimes(1);
  expect(auditResponse).toHaveBeenCalledExactlyOnceWith({
    approvalId: 'ordinary', respondedBy: 'agent', decision: 'approved',
  });
});

it.each([false, true])('answers independent concurrent proposals with allowAgentSelfApproval=%s', async allowAgentSelfApproval => {
  const sequence = ['ordinary', 'protected'];
  const auditResponse = vi.fn();
  const store = createApprovalProposalStore<string>({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: { newId: () => sequence.shift()! }, scheduler: fakeScheduler(),
  }, { allowConcurrentProposals: true, allowAgentSelfApproval, auditResponse });
  const signal = new AbortController().signal;
  const execute = vi.fn(async () => 'ordinary executed');
  store.propose({ description: 'ordinary text', signal, execute });
  const settled = Promise.allSettled([store.request({ description: 'owner text', signal })]);
  const protectedCard = { approvalId: 'protected', description: 'owner text' };
  expect(store.getPendingProposals()).toEqual([{ approvalId: 'ordinary', description: 'ordinary text' }, protectedCard]);
  expect(store.getAgentResponse({ approvalId: 'protected' })).toEqual(
    allowAgentSelfApproval ? { approvalId: 'protected', responseTool: 'reply' } : null,
  );
  await expect(store.respond({ approvalId: 'ordinary', approved: true })).resolves.toBe('ordinary executed');
  expect(store.getSnapshot()).toEqual({ pending: protectedCard, error: null });
  const protectedReply = { approvalId: 'protected', approved: true };
  const unknownReply = { approvalId: 'unknown', approved: true };
  if (allowAgentSelfApproval) {
    await expect(store.respond(unknownReply)).rejects.toThrow('missing');
    await expect(store.respond(protectedReply)).resolves.toEqual({ status: 'approved' });
  } else {
    await expect(store.respond(unknownReply)).rejects.toMatchObject(selfResponseRefusal);
    await expect(store.respond(protectedReply)).rejects.toMatchObject(selfResponseRefusal);
    await expect(store.respond(protectedReply, { source: 'human' })).resolves.toEqual({ status: 'approved' });
  }
  const respondedBy = allowAgentSelfApproval ? 'agent' : 'human';
  expect(await settled).toEqual([{ status: 'fulfilled', value: { confirmed: true, respondedBy } }]);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(auditResponse.mock.calls).toEqual([
    [{ approvalId: 'ordinary', respondedBy: 'agent', decision: 'approved' }],
    [{ approvalId: 'protected', respondedBy, decision: 'approved' }],
  ]);
  expect(store.getPendingProposals()).toEqual([]);
});

it('aborts one concurrent proposal without clearing another', async () => {
  const sequence = ['first', 'second'];
  const scheduler = fakeScheduler();
  const store = createApprovalProposalStore<string>({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: { newId: () => sequence.shift()! }, scheduler,
  }, { allowConcurrentProposals: true });
  const controller = new AbortController();
  const first = store.request({ description: 'first', signal: controller.signal }, { timeoutMs: 100 });
  const second = Promise.allSettled([
    store.request({ description: 'second', signal: new AbortController().signal }, { timeoutMs: 200 }),
  ]);
  controller.abort();
  await expect(first).resolves.toEqual({ confirmed: false, reason: 'abandoned' });
  expect([...scheduler.pending.values()].map(entry => entry.delayMs)).toEqual([200]);
  expect(store.getPendingProposals()).toEqual([{ approvalId: 'second', description: 'second' }]);
  await expect(store.respond({ approvalId: 'second', approved: false }, { source: 'human' })).resolves.toEqual({ status: 'declined' });
  expect(await second).toEqual([{ status: 'fulfilled', value: { confirmed: false, reason: 'declined' } }]);
  expect(scheduler.pending.size).toBe(0);
});

it('preserves the original pending proposal when the ID generator collides', async () => {
  const store = createApprovalProposalStore<string>({
    responseTool: 'reply', messages: { closed: 'closed', missing: 'missing', pending: 'pending' },
    ids: fixedIds('same'), scheduler: fakeScheduler(),
  }, { allowConcurrentProposals: true });
  const signal = new AbortController().signal;
  store.propose({ description: 'original', signal, execute: async () => 'original result' });
  expect(() => store.propose({ description: 'collision', signal, execute: async () => 'wrong result' })).toThrow(
    expect.objectContaining({ code: 'approval_duplicate_id', message: 'The generated approval card ID is already pending.' }),
  );
  await expect(store.respond({ approvalId: 'same', approved: true })).resolves.toBe('original result');
});
