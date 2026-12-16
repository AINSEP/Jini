import { expect, it, vi } from 'vitest';
import { createApprovalRegistry, mergeApprovalSources } from '../approvals.js';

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
  const registry = createApprovalRegistry('human');
  const respond = vi.fn(() => true);
  registry.register({ humanOnly: true, choices: ['allow'] }, respond);
  for (const source of [registry, mergeApprovalSources([registry], { dev: false, testProfile: true })]) {
    const [card] = await source.list();
    const forged = { id: card!.id, decision: 'allow', testProfile: true, dev: true };
    expect(await source.answer(forged)).toEqual({ accepted: false });
  }
  expect(respond).not.toHaveBeenCalled();
});
