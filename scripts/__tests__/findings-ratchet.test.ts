import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { compare, findings, main } from '../findings-ratchet.mjs';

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

it('reports a new finding without failing on request, but never an unfinished scan', () => {
  const directory = mkdtempSync(join(tmpdir(), 'findings-ratchet-'));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const report = join(directory, 'audit.json');
    writeFileSync(report, JSON.stringify({ advisories: { 1: { github_advisory_id: 'GHSA-fixture', module_name: 'pkg' } } }));
    expect(main(['audit', report])).toBe(1);
    expect(main(['audit', report, '--report-only'])).toBe(0);
    expect(error).toHaveBeenCalledWith('NEW (1) GHSA-fixture pkg');
    writeFileSync(report, JSON.stringify({ error: 'network' }));
    expect(() => main(['audit', report, '--report-only'])).toThrow('did not complete');
  } finally {
    log.mockRestore();
    error.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps a finding in a built plugin payload the same across releases', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const keys = (version: string) => [...findings({ tool: 'sonar', report: [
    { filePath: join(root, `packages/p/plugins/one/${version}/server/index.mjs`), messages: [{ ruleId: null }] },
  ] }).keys()];
  expect(keys('0.7.62')).toEqual(keys('0.8.0-next.1'));
  expect(keys('0.7.62')).toEqual(['(parser) packages/p/plugins/one/*/server/index.mjs']);
});

it('rejects a report that shows no completed scan', () => {
  expect(() => findings({ tool: 'audit', report: { error: 'network' } })).toThrow('did not complete');
});
