import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { projectLimits } from '../paths.js';
import { openFileTreeProject } from './filesystem.js';

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

test.each([Number.MAX_SAFE_INTEGER, 1e12, Number.POSITIVE_INFINITY])(
  'a file limit of %s opens, commits and reopens', async maxFiles => {
    const base = await mkdtemp(join(tmpdir(), 'jini-limits-'));
    temporary.push(base);
    const input = { root: join(base, 'app'), stateDir: join(base, 'state'), policy: { allows: () => true } };
    const options = { limits: { maxFiles, maxTreeBytes: maxFiles, validationTimeoutMs: maxFiles } };
    const project = await openFileTreeProject(input, options);
    await project.applyTurn({ expectedRevision: await project.getRevision(),
      changes: [{ op: 'create', relativePath: 'a.txt', content: 'a' }] });
    await project.close();
    const reopened = await openFileTreeProject(input, options);
    expect((await reopened.readRevision({ revisionId: (await reopened.getRevision()).revisionId })).parts).toEqual({ 'a.txt': 'a' });
    await reopened.close();
  });

test('a turn may change more than 100 files unless the host sets a limit', async () => {
  const base = await mkdtemp(join(tmpdir(), 'jini-limits-'));
  temporary.push(base);
  const input = { root: join(base, 'app'), stateDir: join(base, 'state'), policy: { allows: () => true } };
  const changes = Array.from({ length: 101 }, (_, index) => ({ op: 'create' as const, relativePath: `${index}.txt`, content: 'x' }));
  const limited = await openFileTreeProject(input, { limits: { maxChanges: 100 } });
  await expect(limited.applyTurn({ expectedRevision: await limited.getRevision(), changes }))
    .rejects.toMatchObject({ code: 'LIMIT', message: 'too many changes in one turn' });
  await limited.close();
  const project = await openFileTreeProject(input);
  await expect(project.applyTurn({ expectedRevision: await project.getRevision(), changes }))
    .resolves.toMatchObject({ status: 'committed' });
  await project.close();
});

test('Infinity resolves to no limit and other non-integers are refused', () => {
  expect(projectLimits({ limits: { maxFiles: Number.POSITIVE_INFINITY } }).maxFiles).toBe(Number.MAX_SAFE_INTEGER);
  for (const maxFiles of [Number.NaN, Number.NEGATIVE_INFINITY, 0, 1.5]) {
    expect(() => projectLimits({ limits: { maxFiles } })).toThrow(TypeError);
  }
});
