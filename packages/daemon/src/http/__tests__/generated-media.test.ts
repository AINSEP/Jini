import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { generatedMediaOwnerRef, readGeneratedMedia } from '../generated-media.js';

const scope = { appId: 'a:b', runId: 'c', signal: new AbortController().signal, ref: randomUUID() };
const task = {
  id: scope.ref, ownerRef: generatedMediaOwnerRef(scope), status: 'done' as const,
  file: { dataUrl: 'data:image/png;base64,AP8=' }, progress: [], error: null,
  createdAt: 1, startedAt: 2, endedAt: 3, updatedAt: 3,
};

it('reads the original bytes only for the issuing app, run and task', async () => {
  const get = vi.fn(async () => task);
  const read = (overrides: Partial<Parameters<typeof readGeneratedMedia>[0]>) => readGeneratedMedia({ ...scope, ...overrides }, { taskStore: { get } });
  expect(await read({})).toEqual({ contentType: 'image/png', bytes: Buffer.from([0, 255]) });
  expect(await read({ appId: 'a', runId: 'b:c' })).toBeNull();
  expect(await read({ runId: 'other' })).toBeNull();
  expect(await read({ appId: 'other' })).toBeNull();
  expect(await read({ ref: randomUUID() })).toBeNull();
  get.mockClear();
  expect(await read({ ref: 'file:report.png' })).toBeNull();
  expect(get).not.toHaveBeenCalled();
});

it.each(['queued', 'running', 'failed', 'interrupted'] as const)('ignores bytes on a %s task', async status => {
  expect(await readGeneratedMedia(scope, { taskStore: { get: async () => ({ ...task, status }) } })).toBeNull();
});

it('never follows stored locations or returns bytes after cancellation', async () => {
  const controller = new AbortController();
  const get = async () => ({ ...task, file: { dataUrl: 'file:output.png' } });
  expect(await readGeneratedMedia(scope, { taskStore: { get } })).toBeNull();
  const result = readGeneratedMedia({ ...scope, signal: controller.signal }, { taskStore: { get: async () => task } });
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});
