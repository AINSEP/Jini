import { expect, it } from 'vitest';
import { compare, findings } from '../findings-ratchet.mjs';

const leak = (Secret: string, Commit: string) => ({ RuleID: 'r', File: 'f', Secret, Commit, StartLine: 1 });

it('counts repeated findings, so one more of a known kind is new', () => {
  const report = { summary: { violations: [1, 2].map(() => ({ rule: { name: 'no-cycle' }, from: 'a', to: 'b' })) } };
  const current = findings({ tool: 'depcruise', report });
  expect(compare({ current, baseline: { 'no-cycle a -> b': 2 } }).added).toEqual([]);
  expect(compare({ current, baseline: { 'no-cycle a -> b': 1 } }).added).toHaveLength(1);
});

it('identifies a secret by value without keeping it, and ignores which commit repeats it', () => {
  const current = findings({ tool: 'gitleaks', report: [leak('one', 'c1'), leak('one', 'c2'), leak('two', 'c3')] });
  expect(current.size).toBe(2);
  expect([...current.keys()].join()).not.toMatch(/one|two/);
});

it('rejects a report that shows no completed scan', () => {
  expect(() => findings({ tool: 'audit', report: { error: 'network' } })).toThrow('did not complete');
});
