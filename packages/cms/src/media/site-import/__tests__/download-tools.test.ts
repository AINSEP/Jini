import { expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { createDownloadToolRegistrations, type DownloadBindings, type DownloadTarget } from '../download-tools.js';

const ctx = (target: DownloadTarget = { kind: 'folder', destinationId: 'dest' }): ToolExecutionContext => ({
  input: { source: { kind: 'browser', downloadId: 'ready' }, target, name: 'cover.png' },
  executionId: 'operation', principal: { id: 'owner' }, run: { id: 'run' }, signal: new AbortController().signal,
});

function fixture({ onlyScope }: { onlyScope?: string } = {}) {
  let revision = '1';
  let mime = 'image/png';
  const publish = vi.fn<NonNullable<Extract<Awaited<ReturnType<DownloadBindings['resolveTarget']>>, { kind: 'folder' }>>['publish']>()
    .mockResolvedValueOnce({ status: 'exists' }).mockResolvedValue({ status: 'saved', id: 'item-1' });
  const contentScan = vi.fn(async () => {});
  const confirm = vi.fn<DownloadBindings['confirm']>().mockResolvedValue({ confirmed: true });
  const refresh = vi.fn(async () => {});
  const transfer = vi.fn();
  const bindings: DownloadBindings = {
    policy: { authorize: () => 'allow' }, confirm,
    listDestinations: async () => [], getReceipt: async () => null,
    resolveTarget: async ({ scope }) => !onlyScope || onlyScope === scope
      ? { id: 'dest', revision, kind: 'folder', label: 'Folder', allowedMime: ['image/png'], maxBytes: 10, publish, contentScan }
      : null,
    inspectSource: async () => ({ identity: 'ready', name: 'cover.png', label: 'Browser file', bytes: 3 }),
    withSource: async ({ consume }) => { transfer(); return consume((async function* () { yield Uint8Array.of(1, 2, 3); })()); },
    stage: async ({ consume }) => consume({ path: '/private/staged', root: '/private', byteLength: 3, sha256: 'hash', contentType: mime, async *openChunks() {} }),
    onSaved: refresh,
  };
  const handler = createDownloadToolRegistrations(bindings).find(tool => tool.descriptor.id === 'download.save')!.handler;
  return { handler, confirm, publish, refresh, transfer, contentScan, setRevision: () => { revision = '2'; }, setMime: (value: string) => { mime = value; } };
}

it('does not save to a foreign scope supplied by the model', async () => {
  const foreign = fixture({ onlyScope: 'library' });
  const context = ctx();
  await expect(foreign.handler({ ...context, input: { ...(context.input as object), scope: 'library' } }))
    .rejects.toThrow('Download destination is unavailable.');
  expect(foreign.transfer).not.toHaveBeenCalled();
  expect(foreign.confirm).not.toHaveBeenCalled();
});

it('does not open the source on denial and rechecks the destination after approval', async () => {
  const denied = fixture();
  denied.confirm.mockResolvedValueOnce({ confirmed: false, reason: 'declined' });
  await expect(denied.handler(ctx())).resolves.toMatchObject({ saved: false, reason: 'declined' });
  expect(denied.transfer).not.toHaveBeenCalled();
  const changed = fixture();
  changed.confirm.mockImplementationOnce(async () => { changed.setRevision(); return { confirmed: true }; });
  await expect(changed.handler(ctx())).rejects.toThrow(/destination.*changed/i);
  expect(changed.transfer).not.toHaveBeenCalled();
});

it('publishes a collision-safe name only after scan and emits one post-commit refresh', async () => {
  const { handler, publish, contentScan, confirm, refresh } = fixture();
  await expect(handler(ctx())).resolves.toMatchObject({ id: 'item-1', name: 'cover (2).png', relativePath: 'cover (2).png', bytes: 3, mime: 'image/png', sha256: 'hash' });
  expect(confirm.mock.calls[0]?.[0].spec.details).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Size', value: '3 bytes' })]));
  expect(publish.mock.calls.map(([input]) => input.relativePath)).toEqual(['cover.png', 'cover (2).png']);
  expect(contentScan.mock.invocationCallOrder[0]).toBeLessThan(publish.mock.invocationCallOrder[0]!);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh.mock.invocationCallOrder[0]).toBeGreaterThan(publish.mock.invocationCallOrder[1]!);
});

it('rejects traversal, disallowed MIME, and a sink refusal without publishing or refreshing', async () => {
  const unsafe = fixture();
  await expect(unsafe.handler(ctx({ kind: 'folder', destinationId: 'dest', relativePath: '../outside' }))).rejects.toThrow(/relative/i);
  expect(unsafe.confirm).not.toHaveBeenCalled();
  const blocked = fixture();
  blocked.setMime('application/zip');
  await expect(blocked.handler(ctx())).rejects.toThrow(/MIME/);
  expect(blocked.publish).not.toHaveBeenCalled();
  const refused = fixture();
  refused.contentScan.mockRejectedValueOnce(new Error('Not acceptable'));
  await expect(refused.handler(ctx())).rejects.toThrow('Not acceptable');
  expect(refused.publish).not.toHaveBeenCalled();
  const symlink = fixture();
  symlink.publish.mockRejectedValueOnce(new Error('Unsafe symlink'));
  await expect(symlink.handler(ctx())).rejects.toThrow('Unsafe symlink');
  expect(symlink.refresh).not.toHaveBeenCalled();
});
