import { ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { PDFDocument } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import type { AttachmentReader } from '../src/base/index.js';
import { createIsolatedFileReader, IsolatedFileReaderError } from '../src/isolated/index.js';
import { extractAttachment } from '../src/isolated/extract.js';

const input = { handle: 'private-handle' };
const file = { bytes: Buffer.from('!hello!').subarray(1, 6), size: 5, name: 'test.txt', mime: 'text/plain' };
const result = { kind: 'text', text: 'hello', truncated: false };

function fakeChild() {
  const child = new ChildProcess();
  child.stderr = new PassThrough();
  child.send = vi.fn(() => true);
  vi.spyOn(child, 'kill').mockReturnValue(true);
  return child;
}

function setup(maxConcurrent?: number) {
  const children: ChildProcess[] = [];
  const spawn = vi.fn(() => {
    const child = fakeChild();
    children.push(child);
    return child;
  });
  const openApprovedBytes = vi.fn(() => ({ ...file, path: '/private/host' }));
  const reader = createIsolatedFileReader({
    openApprovedBytes, spawn, maxOldSpaceMb: 96, ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
  return { reader, children, spawn, openApprovedBytes };
}

it('honors the AttachmentReader port and sends only an owned byte view and display hints over IPC', async () => {
  const { reader, children, spawn, openApprovedBytes } = setup();
  const port: AttachmentReader = reader;
  await expect(port.resolveAttachment({ id: 'other', maxBytes: 5 })).resolves.toEqual({
    bytes: new Uint8Array(file.bytes), name: file.name, mime: file.mime,
  });
  expect(openApprovedBytes).toHaveBeenCalledWith('other', { maxBytes: 5 });
  expect(spawn).not.toHaveBeenCalled();
  const pending = reader.read(input);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  expect(openApprovedBytes).toHaveBeenCalledWith(input.handle, { maxBytes: 64 * 1024 * 1024 });
  expect(spawn).toHaveBeenCalledWith(expect.any(URL), {
    execArgv: ['--max-old-space-size=96'], serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  expect(children[0]!.send).toHaveBeenCalledWith({
    bytes: new Uint8Array(file.bytes), mime: file.mime, name: file.name,
  }, expect.any(Function));
  children[0]!.emit('message', { ok: true, ...result });
  await expect(pending).resolves.toEqual(result);
});

it('starts two by default and admits waiting reads in order after a crash or success', async () => {
  const { reader, children, openApprovedBytes } = setup();
  const reads = ['a', 'b', 'c', 'd'].map(handle => reader.read({ handle }));
  await vi.waitFor(() => expect(children).toHaveLength(2));
  expect(openApprovedBytes).toHaveBeenCalledTimes(2);
  children[0]!.emit('close', 1, null);
  await expect(reads[0]).rejects.toMatchObject({ code: 'CRASHED', message: 'The file extraction process failed.' });
  await vi.waitFor(() => expect(children).toHaveLength(3));
  expect(openApprovedBytes).toHaveBeenLastCalledWith('c', expect.any(Object));
  children[1]!.emit('message', { ok: true, ...result });
  await vi.waitFor(() => expect(children).toHaveLength(4));
  for (const child of children.slice(2)) child.emit('message', { ok: true, ...result });
  await expect(Promise.all(reads.slice(1))).resolves.toEqual([result, result, result]);
});

it('skips pre-aborted and queued requests and kills an active worker', async () => {
  const { reader, children, openApprovedBytes } = setup(1);
  const active = new AbortController();
  const queued = new AbortController();
  const first = reader.read(input, active);
  const second = reader.read(input, queued);
  queued.abort();
  await expect(second).rejects.toBeInstanceOf(IsolatedFileReaderError);
  await expect(reader.read(input, queued)).rejects.toMatchObject({ code: 'ABORTED' });
  await vi.waitFor(() => expect(children).toHaveLength(1));
  active.abort();
  await expect(first).rejects.toMatchObject({ code: 'ABORTED', message: 'File extraction was cancelled.' });
  expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
  expect(openApprovedBytes).toHaveBeenCalledTimes(1);
});

it('cannot launch after cancellation while awaiting host approval', async () => {
  const controller = new AbortController();
  const spawn = vi.fn(fakeChild);
  let finish!: (value: typeof file) => void;
  const opening = new Promise<typeof file>(resolve => { finish = resolve; });
  const reader = createIsolatedFileReader({ spawn, openApprovedBytes: () => opening });
  const pending = reader.read(input, controller);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
  finish(file);
  await new Promise(resolve => setImmediate(resolve));
  expect(spawn).not.toHaveBeenCalled();
});

it('distinguishes V8 exhaustion across stderr chunks without leaking diagnostics', async () => {
  const { reader, children } = setup();
  const pending = reader.read(input);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  const child = children[0]!;
  child.stderr!.emit('data', 'sensitive: JavaScript heap out');
  child.stderr!.emit('data', ' of memory');
  child.emit('close', null, 'SIGABRT');
  await expect(pending).rejects.toMatchObject({ code: 'OOM', message: 'The file extraction process ran out of memory.' });
});

it('rejects oversized inputs and host paths before spawning', async () => {
  const { reader, openApprovedBytes, spawn } = setup();
  await expect(reader.resolveAttachment({ id: 'a', maxBytes: 4 })).rejects.toMatchObject({ code: 'too_large' });
  openApprovedBytes.mockReturnValueOnce({ ...file, size: 2 ** 27, path: '' });
  await expect(reader.read(input)).rejects.toMatchObject({ code: 'too_large' });
  openApprovedBytes.mockReturnValueOnce({ ...file, name: '/private/file.txt', path: '' });
  await expect(reader.read(input)).rejects.toMatchObject({ code: 'denied' });
  expect(spawn).not.toHaveBeenCalled();
});

it('retains format refusals and sanitizes spawn failures', async () => {
  const { reader, children, spawn } = setup();
  const pending = reader.read(input);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0]!.emit('message', { ok: false, code: 'unsupported_type', message: 'Unsupported format' });
  await expect(pending).rejects.toMatchObject({ name: 'FileProcessingError', code: 'unsupported_type' });
  spawn.mockImplementationOnce(() => { throw new Error('/private'); });
  await expect(reader.read(input)).rejects.toMatchObject({ code: 'CRASHED', message: 'The file extraction process failed.' });
});

it('extracts a disguised PDF and reports CSV pagination', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('First');
  pdf.addPage().drawText('Second');
  await expect(extractAttachment({ ...file, bytes: await pdf.save() })).resolves.toEqual({
    ok: true, kind: 'pages', text: 'First\n\nSecond', truncated: false,
  });
  const bytes = Buffer.from('a,b\n' + '1,2\n'.repeat(2_001));
  await expect(extractAttachment({ bytes, name: 'data.csv' })).resolves.toEqual({
    ok: true, kind: 'csv', text: 'a\tb' + '\n1\t2'.repeat(2_000), truncated: true,
  });
});

it('kills a real nonresponsive fork on timeout and observes its exit signal', async () => {
  let closed!: Promise<unknown[]>;
  const reader = createIsolatedFileReader({
    openApprovedBytes: () => file, timeoutMs: 250,
    spawn: (_, options) => {
      const child = fork(new URL('./hanging-worker.mjs', import.meta.url), options);
      closed = once(child, 'close');
      return child;
    },
  });
  await expect(reader.read(input)).rejects.toMatchObject({ code: 'TIMEOUT', message: 'File extraction exceeded the time limit.' });
  await expect(closed).resolves.toEqual([null, 'SIGKILL']);
});

it('unlinks queued jobs before a shared abort releases the active slot', async () => {
  const { reader, openApprovedBytes, children } = setup(1);
  const controller = new AbortController();
  const reads = [reader.read(input, controller), reader.read(input, controller)];
  await vi.waitFor(() => expect(children).toHaveLength(1));
  controller.abort();
  for (const read of reads) await expect(read).rejects.toMatchObject({ code: 'ABORTED' });
  expect(openApprovedBytes).toHaveBeenCalledTimes(1);
  expect(children).toHaveLength(1);
});

it('kills a worker even if the injected launcher cancels the read before returning', async () => {
  const controller = new AbortController();
  const child = fakeChild();
  const reader = createIsolatedFileReader({
    openApprovedBytes: () => file,
    spawn: () => {
      controller.abort();
      return child;
    },
  });
  await expect(reader.read(input, controller)).rejects.toMatchObject({ code: 'ABORTED' });
  expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  expect(child.send).not.toHaveBeenCalled();
});

it.each([null, { ok: false }, { ok: true, ...result, kind: 'unknown' }])(
  'terminates workers with malformed IPC replies (%j)', async reply => {
    const { reader, children } = setup();
    const pending = reader.read(input);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    children[0]!.emit('message', reply);
    await expect(pending).rejects.toMatchObject({ code: 'CRASHED' });
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL');
  },
);

it('terminates a worker when sending throws and frees the slot for another read', async () => {
  const { reader, spawn } = setup(1);
  const child = fakeChild();
  vi.mocked(child.send).mockImplementation(() => { throw new Error('broken pipe'); });
  spawn.mockReturnValueOnce(child);
  await expect(reader.read(input)).rejects.toMatchObject({ code: 'CRASHED' });
  expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  await expect(reader.resolveAttachment({ id: 'next', maxBytes: 5 })).resolves.toEqual({
    bytes: new Uint8Array(file.bytes), name: file.name, mime: file.mime,
  });
});
