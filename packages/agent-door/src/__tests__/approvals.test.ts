import { expect, it, vi } from 'vitest';
import { createApprovalRegistry, mergeApprovalSources } from '../approvals.js';
import { prepareDisplayClaim } from '../display-claim.js';

it('qualifies three colliding IDs, hides private bindings and claims before dispatch', async () => {
  const sources = ['one', 'two', 'three'].map(source => ({
    source, answer: vi.fn(async () => ({ accepted: true, token: 'secret' })),
    async list() { return [{ id: 'secret', token: 'secret', owner: 'private',
      choices: ['allow', 'deny'], checkboxIds: ['a', 'b'] }]; },
  }));
  const merged = mergeApprovalSources(sources);
  const cards = await merged.list();
  expect(cards.map(card => card.source)).toEqual(['one', 'two', 'three']);
  expect(new Set(cards.map(card => card.id)).size).toBe(3);
  expect(JSON.stringify(cards)).not.toMatch(/secret|private/);
  expect(await merged.list()).toEqual(cards);
  const input = { id: cards[1]!.id, decision: 'allow', picks: ['b'] };
  for (const bad of [{ picks: ['z'] }, { picks: ['b', 'b'] }, { decision: 'other' }]) {
    expect(await merged.answer({ ...input, ...bad })).toEqual({ accepted: false });
  }
  expect(await Promise.all([merged.answer(input), merged.answer(input)])).toEqual([{ accepted: true }, { accepted: false }]);
  expect(sources[1]!.answer).toHaveBeenCalledWith({ ...input, id: 'secret' });
  expect(sources.map(source => source.answer.mock.calls.length)).toEqual([0, 1, 0]);
  expect((await merged.list()).map(card => card.source)).toEqual(['one', 'three']);
});

it('rejects disposed, changed and expired presentations and forwards notifications only while subscribed', async () => {
  const registry = createApprovalRegistry('dialog');
  const merged = mergeApprovalSources([registry]);
  const changed = vi.fn();
  const unsubscribe = merged.subscribe!(changed);
  const answer = vi.fn(() => true);
  const dispose = registry.register({ choices: ['yes'] }, answer);
  const [first] = await merged.list();
  dispose();
  unsubscribe();
  registry.register({ choices: ['yes'], expiresAt: Date.now() }, answer);
  expect(await merged.answer({ id: first!.id, decision: 'yes' })).toEqual({ accepted: false });
  expect(await merged.list()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
  const choices = ['yes'];
  registry.register({ choices }, answer);
  const [card] = await merged.list();
  choices.push('no');
  expect(await merged.answer({ id: card!.id, decision: 'yes' })).toEqual({ accepted: false });
  expect(answer).not.toHaveBeenCalled();
});

it('blocks human-only claims on the registry and rejects forged profile arguments', async () => {
  const auditResponse = vi.fn();
  const registry = createApprovalRegistry('human', { auditResponse });
  const respond = vi.fn(() => true);
  registry.register({ humanOnly: true, choices: ['allow'] }, respond);
  for (const source of [registry, mergeApprovalSources([registry], { dev: false, testProfile: true })]) {
    const [card] = await source.list();
    const forged = { id: card!.id, decision: 'allow', testProfile: true, dev: true };
    expect(await source.answer(forged)).toEqual({
      accepted: false, code: 'ALLOW_AGENT_SELF_APPROVAL_DISABLED', message: expect.stringContaining('allowAgentSelfApproval'),
    });
  }
  expect(respond).not.toHaveBeenCalled();
  expect(auditResponse).not.toHaveBeenCalled();
  const [card] = await registry.list();
  expect(await registry.answerHuman({ id: card!.id, decision: 'allow' })).toEqual({ accepted: true });
  expect(auditResponse).toHaveBeenCalledExactlyOnceWith({ approvalId: card!.id, respondedBy: 'human', decision: 'allow' });
});

it('releases a failed claim through both registry and router until accepted', async () => {
  const registry = createApprovalRegistry('dialog');
  const respond = vi.fn(async () => true).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(false);
  registry.register({ choices: ['yes'] }, respond);
  const merged = mergeApprovalSources([registry]);
  const [card] = await merged.list();
  const input = { id: card!.id, decision: 'yes' };
  await expect(merged.answer(input)).rejects.toThrow('offline');
  expect(await merged.list()).toEqual([card]);
  expect(await merged.answer(input)).toEqual({ accepted: false });
  expect(await merged.answer(input)).toEqual({ accepted: true });
  expect(await merged.answer(input)).toEqual({ accepted: false });
  expect(respond).toHaveBeenCalledTimes(3);
});

it('retires ambiguous IDs while keeping unrelated cards routable', async () => {
  const cards = ['bad', 'good'].map(id => ({ id, choices: ['yes'] }));
  const answer = vi.fn(async () => ({ accepted: true }));
  const merged = mergeApprovalSources([{ source: 'dialog', list: async () => cards, answer }]);
  const [bad, good] = await merged.list();
  cards.push(cards[0]!, cards[0]!);
  expect(await merged.list()).toEqual([good]);
  expect(await merged.answer({ id: bad!.id, decision: 'yes' })).toEqual({ accepted: false });
  expect(await merged.answer({ id: good!.id, decision: 'yes' })).toEqual({ accepted: true });
  expect(answer).toHaveBeenCalledExactlyOnceWith({ id: 'good', decision: 'yes' });
  cards.splice(2);
  expect((await merged.list())[0]!.id).not.toBe(bad!.id);
});

it('retires an opt-in display claim after a failed response without spending it on malformed traffic', async () => {
  const plan = { revision: 3 };
  const handle = prepareDisplayClaim({ plan, ttlMs: 90_000, equals: (a, b) => a.revision === b.revision },
    { now: Date.now, newId: () => 'private-plan' });
  const registry = createApprovalRegistry('dialog');
  const responses: unknown[] = [];
  registry.register({ choices: ['confirm', 'deny'] }, () => {
    responses.push(handle.claim({ current: plan, decision: 'confirm' }));
    throw new Error('operation failed');
  }, { displayClaim: handle });
  const merged = mergeApprovalSources([registry]);
  const [card] = await merged.list();
  expect(await merged.answer({ id: card!.id, decision: 'unknown' })).toEqual({ accepted: false });
  expect(responses).toEqual([]);
  await expect(merged.answer({ id: card!.id, decision: 'confirm' })).rejects.toThrow('operation failed');
  expect(responses).toEqual([{ ok: true, requestId: 'private-plan', plan }]);
  expect(await merged.answer({ id: card!.id, decision: 'confirm' })).toEqual({ accepted: false });
  expect(await merged.list()).toEqual([]);
});
