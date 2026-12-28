import { expect, it, vi } from 'vitest';
import type { HttpRequest, HttpResponse } from '@jini-ai/core/primitives';
import { bindHttpUpload } from '../executable/http-upload.js';
import { openCapabilitySession, type AgentPluginUploadCheckpoint } from '../../lifecycle/tools/capabilities.js';

const url = 'https://upload.example/files';
const fileRef = 'immutable-file';
const result = (status: number, headers: Record<string, string>): HttpResponse => ({ status, headers, bodyText: '' });

function fixture() {
  const close = vi.fn(async () => {});
  const read = vi.fn(async ({ offset, length }: { offset: number; length: number }) =>
    Uint8Array.of(0, 255, 17, 8, 77).slice(offset, offset + length));
  const open = vi.fn(async () => ({ size: 5, read, close }));
  const send = vi.fn(async ({ request }: { request: HttpRequest }, _options?: { redirect?: string }) => {
    if (request.method === 'POST') return result(201, { location: '/files/session' });
    if (request.method === 'HEAD') return result(200, { 'upload-length': '5', 'upload-offset': '2' });
    const next = Number(request.headers['upload-offset']) + (request.body as Uint8Array).byteLength;
    return result(204, { 'upload-offset': String(next) });
  });
  const upload = bindHttpUpload({
    files: { open }, http: { send }, scope: { pluginId: 'plugin', workspaceId: 'workspace', effect: 'write' },
    apiOrigins: async () => ['https://upload.example'], chunkBytes: 2,
  });
  return { upload, open, read, close, send };
}

it('uploads bounded binary chunks, reporting only acknowledged progress', async () => {
  const { upload, read, close, send, open } = fixture();
  const progress: number[] = [];
  const response = await upload({ url, fileRef }, { onProgress: ({ bytesSent }) => { progress.push(bytesSent); } });
  expect(response).toEqual({ bytesSent: 5, checkpoint: { url: url + '/session', endpoint: url, fileRef } });
  expect(progress).toEqual([0, 2, 4, 5]);
  expect(open.mock.calls).toHaveLength(1);
  expect(read.mock.calls.map(([{ offset, length }]) => [offset, length])).toEqual([[0, 2], [2, 2], [4, 1]]);
  expect(send.mock.calls.slice(1).map(([{ request }, options]) => [request.body, options?.redirect])).toEqual([
    [Uint8Array.of(0, 255), 'error'], [Uint8Array.of(17, 8), 'error'], [Uint8Array.of(77), 'error'],
  ]);
  expect(close).toHaveBeenCalledOnce();
});

it('cancels between chunks and resumes from the server offset without creating a second session', async () => {
  const { upload, close, send } = fixture();
  const cancel = new AbortController();
  let resume: AgentPluginUploadCheckpoint | undefined;
  await expect(upload({ url, fileRef }, { signal: cancel.signal, onProgress: progress => {
    resume = progress.checkpoint;
    if (progress.bytesSent === 2) cancel.abort();
  } })).rejects.toMatchObject({ name: 'AbortError' });
  expect(send.mock.calls.map(([{ request }]) => request.method)).toEqual(['POST', 'PATCH']);
  await expect(upload({ url, fileRef, resume: resume! })).resolves.toMatchObject({ bytesSent: 5 });
  expect(send.mock.calls.map(([{ request }]) => request.method)).toEqual(['POST', 'PATCH', 'HEAD', 'PATCH', 'PATCH']);
  expect(close).toHaveBeenCalledTimes(2);
});

it('refuses a cross-origin session URL before sending credentials or reading bytes', async () => {
  const { upload, read, send, close } = fixture();
  send.mockResolvedValueOnce(result(201, { location: 'https://other.example/session' }));
  await expect(upload({ url, fileRef }, { headers: { authorization: 'Bearer token' } })).rejects.toThrow('same origin');
  expect(send).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('reads an approved on-disk range by offset and rejects a changed file', async () => {
  const { mkdtemp, open, rm, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createNodePluginUploadFiles } = await import('../executable/upload-files.js');
  const dir = await mkdtemp(join(tmpdir(), 'plugin-upload-'));
  const path = join(dir, 'snapshot');
  try {
    await writeFile(path, Uint8Array.of(5, 6, 7, 8));
    const signal = new AbortController().signal;
    const openApprovedFile = vi.fn(async () => open(path, 'r'));
    const files = createNodePluginUploadFiles({ openApprovedFile });
    const file = await files.open({ fileRef, pluginId: 'p', workspaceId: 'w', signal });
    try {
      expect(openApprovedFile).toHaveBeenCalledExactlyOnceWith({ fileRef, pluginId: 'p', workspaceId: 'w', signal });
      await expect(file.read({ offset: 1, length: 2, signal })).resolves.toEqual(Buffer.from([6, 7]));
      await writeFile(path, Uint8Array.of(1, 2, 3, 4, 5));
      await expect(file.read({ offset: 1, length: 2, signal })).rejects.toThrow('changed during upload');
    } finally {
      await file.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('checks plugin revocation again after an in-flight disk read', async () => {
  const { upload, read, close, send } = fixture();
  let live = true;
  read.mockImplementationOnce(async () => {
    live = false;
    return Uint8Array.of(1, 2);
  });
  const session = openCapabilitySession({
    isLive: () => live, issued: new Set(), connections: [],
    capabilities: {
      connections: { getAccessToken: async () => '' },
      http: { fetch: async () => new Response(), upload },
      limiter: { check: async () => ({ allowed: true }) },
      state: { get: async () => null },
    },
  });
  await expect(session.capabilities.http.upload!({ url, fileRef })).rejects.toThrow('capabilities are revoked');
  expect(send.mock.calls.map(([{ request }]) => request.method)).toEqual(['POST']);
  expect(close).toHaveBeenCalledOnce();
});
