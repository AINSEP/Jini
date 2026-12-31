import { expect, it } from 'vitest';
import { createRunArtifactAccess } from '../index.js';

it('only reads an issued snapshot after completion for the original app and run', () => {
  const owner = { appId: 'app', runId: 'one' };
  const access = createRunArtifactAccess(owner);
  const content = Uint8Array.of(0, 255, 1);
  const claim = access.issue({ name: 'figure.png', content });
  const key = { ...owner, claim, maxBytes: 3 };
  expect(access.read(key)).toBeNull();
  content.fill(0);
  access.complete();
  for (const mismatch of [{ appId: 'other' }, { runId: 'other' }, { claim: 'figure.png' }, { maxBytes: 2 }]) {
    expect(access.read({ ...key, ...mismatch })).toBeNull();
  }
  const result = access.read(key)!;
  expect(result).toEqual({ runId: 'one', claim, filename: 'figure.png', bytes: Uint8Array.of(0, 255, 1) });
  result.bytes.fill(0);
  expect(access.read(key)?.bytes).toEqual(Uint8Array.of(0, 255, 1));
  expect(() => access.issue({ name: 'later.png', content })).toThrow(/completed/);
});

it('keeps claims for same-named outputs distinct and never resolves a path', () => {
  const owner = { appId: 'app', runId: 'two' };
  const access = createRunArtifactAccess(owner);
  const issue = (value: number) => access.issue({ name: 'output', content: Uint8Array.of(value) });
  const claims = [issue(1), issue(2)];
  access.complete();
  expect(claims.map(claim => access.read({ ...owner, claim })?.bytes[0])).toEqual([1, 2]);
  expect(access.read({ ...owner, claim: 'folder/output' })).toBeNull();
});
