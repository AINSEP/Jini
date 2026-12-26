import { expect, it, vi } from 'vitest';
import type { ToolExecutionContext } from '@jini-ai/core';
import { expectCommandConformance } from '../../../__tests__/command-conformance.js';
import { createDownloadToolRegistrations, type DownloadBindings, type DownloadTarget } from '../download-tools.js';

const ctx = (target: DownloadTarget = { kind: 'folder', destinationId: 'dest' }): ToolExecutionContext => ({
  input: { source: { kind: 'browser', downloadId: 'ready' }, target, name: 'cover.png' },
  executionId: 'operation', principal: { id: 'owner' }, run: { id: 'run' }, signal: new AbortController().signal,
});

function fixture({ onlyScope, allowedMime = ['image/png'], body = Uint8Array.of(1, 2, 3), http }: {
  onlyScope?: string; allowedMime?: string[]; body?: Uint8Array; http?: DownloadBindings['http'];
} = {}) {
  let revision = '1';
  let mime = 'image/png';
  const publish = vi.fn<NonNullable<Extract<Awaited<ReturnType<DownloadBindings['resolveTarget']>>, { kind: 'folder' }>>['publish']>()
    .mockResolvedValueOnce({ status: 'exists' }).mockResolvedValue({ status: 'saved', id: 'item-1' });
  const contentScan = vi.fn(async () => {});
  const confirm = vi.fn<DownloadBindings['confirm']>().mockResolvedValue({ confirmed: true });
  const refresh = vi.fn(async () => {});
  const onRefreshError = vi.fn<NonNullable<DownloadBindings['onRefreshError']>>();
  const transfer = vi.fn();
  const bindings: DownloadBindings = {
    policy: { authorize: () => 'allow' }, confirm,
    listDestinations: async () => [], getReceipt: async () => null,
    resolveTarget: async ({ scope }) => !onlyScope || onlyScope === scope
      ? { id: 'dest', revision, kind: 'folder', label: 'Folder', allowedMime, maxBytes: Math.max(10, body.length), publish, contentScan }
      : null,
    inspectSource: async () => ({ identity: 'ready', name: 'cover.png', label: 'Browser file', bytes: body.length }),
    withSource: async ({ consume }) => { transfer(); return consume((async function* () { yield body; })()); },
    stage: async ({ chunks, consume }) => {
      let byteLength = 0;
      for await (const chunk of chunks) byteLength += chunk.length;
      return consume({ path: '/private/staged', root: '/private', byteLength, sha256: 'hash', contentType: mime, async *openChunks() {} });
    },
    ...(http ? { http } : {}), onSaved: refresh, onRefreshError,
  };
  const registrations = createDownloadToolRegistrations(bindings);
  const handler = registrations.find(tool => tool.descriptor.id === 'download.save')!.handler;
  return { registrations, handler, confirm, publish, refresh, onRefreshError, transfer, contentScan, setRevision: () => { revision = '2'; }, setMime: (value: string) => { mime = value; } };
}

it('publishes a validated authored example for every download command', () => {
  const { registrations } = fixture();
  expect(registrations.map(({ descriptor }) => descriptor.id)).toEqual(['download.destinations', 'download.get', 'download.save']);
  expectCommandConformance(registrations);
});

it('uses only the host-supplied stream to save a URL after confirmation', async () => {
  const sent = vi.fn();
  const { handler, transfer, confirm } = fixture({ http: {
    async withBody({ request, consume }) {
      sent(request);
      return consume({ status: 200, body: (async function* () { yield Uint8Array.of(1, 2, 3); })(), signal: request.signal });
    },
  } });
  const context = ctx();
  const url = 'https://example.test/cover.png';
  const request = { ...context, input: { ...context.input as object, source: { kind: 'url', url } } };
  await expect(fixture().handler(request)).rejects.toThrow('This host does not allow URL downloads.');
  await expect(handler(request)).resolves.toMatchObject({ id: 'item-1', bytes: 3 });
  expect(sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'GET', url, maxResponseBytes: 10, signal: context.signal }));
  expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(sent.mock.invocationCallOrder[0]!);
  expect(transfer).not.toHaveBeenCalled();
});

it('does not save to a foreign scope supplied by the model', async () => {
  const foreign = fixture({ onlyScope: 'library' });
  const context = ctx();
  await expect(foreign.handler({ ...context, input: { ...(context.input as object), scope: 'library' } }))
    .rejects.toThrow('Download destination is unavailable.');
  expect(foreign.transfer).not.toHaveBeenCalled();
  expect(foreign.confirm).not.toHaveBeenCalled();
});

it('names the invalid download ID field and what to supply', async () => {
  const { handler, transfer } = fixture();
  const context = ctx();
  await expect(handler({ ...context, input: { ...(context.input as object), source: { kind: 'browser', downloadId: '' } } }))
    .rejects.toThrow('source.downloadId must be text from 1 to 8192 characters.');
  expect(transfer).not.toHaveBeenCalled();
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

it('passes the typed refresh failure to host diagnostics and keeps the saved receipt', async () => {
  const { handler, refresh, onRefreshError } = fixture();
  const error = Object.assign(new Error('Index temporarily unavailable'), { code: 'INDEX_UNAVAILABLE' });
  refresh.mockRejectedValueOnce(error);
  onRefreshError.mockRejectedValueOnce(new Error('Diagnostics unavailable'));
  await expect(handler(ctx())).resolves.toMatchObject({ id: 'item-1' });
  expect(onRefreshError).toHaveBeenCalledExactlyOnceWith({ error });
  expect(onRefreshError.mock.calls[0]?.[0].error).toBe(error);
});

function withName(name: string): ToolExecutionContext {
  const context = ctx();
  return { ...context, input: { ...(context.input as object), name } };
}

it.each([
  ['a'.repeat(196), 'a'.repeat(192)],
  ['a'.repeat(191) + '🙂bbb', 'a'.repeat(191)],
])('keeps a long collision name within 200 characters without splitting Unicode', async (base, trimmed) => {
  const { handler, publish } = fixture();
  const original = `${base}.png`;
  const suffixed = `${trimmed} (2).png`;
  expect(original).toHaveLength(200);
  await expect(handler(withName(original))).resolves.toMatchObject({ name: suffixed, relativePath: suffixed });
  expect(publish.mock.calls.map(([value]) => value.relativePath)).toEqual([original, suffixed]);
});

it('requires SVG to be explicitly allowed even under an image wildcard', async () => {
  const blocked = fixture({ allowedMime: ['image/*'] });
  blocked.setMime('image/svg+xml');
  await expect(blocked.handler(withName('graphic.svg'))).rejects.toThrow(/MIME type is not allowed/);
  expect(blocked.contentScan).not.toHaveBeenCalled();
  expect(blocked.publish).not.toHaveBeenCalled();
  const allowed = fixture({ allowedMime: ['image/*', 'image/svg+xml'] });
  allowed.setMime('image/svg+xml');
  await expect(allowed.handler(withName('graphic.svg'))).resolves.toMatchObject({ name: 'graphic (2).svg' });
});

it.each(['x.html', 'x'])('refuses a file name without the sniffed MIME extension (%s)', async (name) => {
  const { handler, publish, contentScan } = fixture();
  await expect(handler(withName(name))).rejects.toThrow(/extension.*\.png/i);
  expect(contentScan).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it.each(['photo.jpg', 'photo.jpeg'])('allows JPEG alias %s only for registrations whose destination permits JPEG', async (name) => {
  const accepted = fixture({ allowedMime: ['image/jpeg'] });
  const blocked = fixture();
  accepted.setMime('image/jpeg');
  blocked.setMime('image/jpeg');
  await expect(accepted.handler(withName(name))).resolves.toMatchObject({ mime: 'image/jpeg' });
  await expect(blocked.handler(withName(name))).rejects.toThrow('The download MIME type is not allowed at this destination.');
  expect(accepted.publish.mock.calls[0]?.[0].relativePath).toBe(name);
  expect(blocked.publish).not.toHaveBeenCalled();
});

it('rejects unknown MIME types even when their names match object prototype keys', async () => {
  const { handler, contentScan, publish, setMime } = fixture({ allowedMime: ['constructor'] });
  setMime('constructor');
  await expect(handler(withName('file.bin'))).rejects.toThrow('No file extension is supported for the detected type constructor.');
  expect(contentScan).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it('refuses a dotfile name before prompting or transferring', async () => {
  const { handler, confirm, transfer } = fixture();
  await expect(handler(withName('.cover.png'))).rejects.toThrow(/safe relative path/);
  expect(confirm).not.toHaveBeenCalled();
  expect(transfer).not.toHaveBeenCalled();
});

it.each([
  ['application/zip', 'archive.zip', Uint8Array.of(0x50, 0x4b, 5, 6, ...Array<number>(18).fill(0))],
  ['application/json', 'data.json', new TextEncoder().encode('{"ok":true}')],
] as const)('refuses a staged %s body unless the destination names it explicitly', async (mime, name, body) => {
  const blocked = fixture({ allowedMime: ['image/*', 'application/*'], body });
  blocked.setMime(mime);
  await expect(blocked.handler(withName(name))).rejects.toThrow(/MIME type is not allowed at this destination/);
  expect(blocked.transfer).toHaveBeenCalledOnce();
  expect(blocked.contentScan).not.toHaveBeenCalled();
  expect(blocked.publish).not.toHaveBeenCalled();
  expect(blocked.refresh).not.toHaveBeenCalled();
  const allowed = fixture({ allowedMime: [mime], body });
  allowed.setMime(mime);
  await expect(allowed.handler(withName(name))).resolves.toMatchObject({ mime, bytes: body.length });
});

it('rejects traversal and a sink refusal without publishing or refreshing', async () => {
  const unsafe = fixture();
  await expect(unsafe.handler(ctx({ kind: 'folder', destinationId: 'dest', relativePath: '../outside' }))).rejects.toThrow(/relative/i);
  expect(unsafe.confirm).not.toHaveBeenCalled();
  const refused = fixture();
  refused.contentScan.mockRejectedValueOnce(new Error('Not acceptable'));
  await expect(refused.handler(ctx())).rejects.toThrow('Not acceptable');
  expect(refused.publish).not.toHaveBeenCalled();
  const symlink = fixture();
  symlink.publish.mockRejectedValueOnce(new Error('Unsafe symlink'));
  await expect(symlink.handler(ctx())).rejects.toThrow('Unsafe symlink');
  expect(symlink.refresh).not.toHaveBeenCalled();
});
