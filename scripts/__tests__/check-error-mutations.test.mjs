import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runMutation } from '../check-error-mutations.mjs';

it('requires a passing control and restores source bytes after a detected mutation', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-mutation-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'source.ts');
  const source = 'export const owning = true;\n';
  writeFileSync(file, source);
  const calls = [];
  runMutation({ file, before: 'owning = true', after: 'owning = false', title: 'one receipt' }, {
    run: () => {
      const snapshot = readFileSync(file, 'utf8');
      calls.push(snapshot);
      return [{ status: snapshot === source ? 'passed' : 'failed', fullName: 'one receipt' }];
    },
  });
  expect(calls).toEqual([source, 'export const owning = false;\n']);
  expect(readFileSync(file, 'utf8')).toBe(source);
});

it('does not accept an unrelated failure or a test that never ran', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'jini-mutation-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'source.ts');
  writeFileSync(file, 'true');
  let calls = 0;
  expect(() => runMutation({ file, before: 'true', after: 'false', title: 'one receipt' }, {
    run: () => ++calls === 1 ? [{ status: 'passed', fullName: 'one receipt' }] : [{ status: 'failed', fullName: 'other test' }],
  })).toThrow('Did not detect the mutation in one receipt');
  expect(readFileSync(file, 'utf8')).toBe('true');
});
