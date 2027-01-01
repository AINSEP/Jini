import { expect, it } from 'vitest';
import { mediaFolderDrop } from '../folder-drop.js';

function drop() {
  const batches = [[{ isDirectory: false, fullPath: '/bad', file: (_: unknown, fail: () => void) => fail() }],
    [{ isDirectory: false, file: (done: (file: File) => void) => done(new File(['ok'], 'good')) }], []];
  const dir = { isDirectory: true, fullPath: '/dir', createReader: () => ({
    readEntries: (done: (entries: unknown) => void) => done(batches.shift()),
  }) };
  return { items: [{ kind: 'file', webkitGetAsEntry: () => dir }] } as unknown as DataTransfer;
}

it('keeps later batches after a failed entry and stops at the configured limits', async () => {
  expect(await mediaFolderDrop(drop())).toMatchObject({ files: [{ name: 'good' }], errors: [expect.stringContaining('/bad')] });
  expect((await mediaFolderDrop(drop(), { maxEntries: 1 }))?.errors[0]).toContain('limit');
  expect((await mediaFolderDrop(drop(), { maxDepth: 0 }))?.errors[0]).toContain('depth');
});
