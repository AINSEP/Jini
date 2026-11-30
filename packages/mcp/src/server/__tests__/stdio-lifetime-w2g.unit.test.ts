import { PassThrough, Writable } from 'node:stream';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { createStdioHosting } from '../stdio-hosting.js';

test('a stream error before watch is retained, closes on connection, and dispose is idempotent', async () => {
  const stdin = new PassThrough();
  const stdout = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const hosting = createStdioHosting({ stdin, stdout, options: {} });
  const failure = new Error('host stdout failed');
  const close = vi.fn();
  stdout.emit('error', failure);
  hosting.watch({ close });
  expect(close).toHaveBeenCalledTimes(1);
  const disposed = hosting.dispose();
  expect(hosting.dispose()).toBe(disposed);
  expect(await disposed).toEqual({ error: failure });
  expect(stdout.listenerCount('error')).toBe(0);
  expect(stdin.destroyed).toBe(false);
  expect(stdout.destroyed).toBe(false);
  stdin.destroy(); stdout.destroy();
});

test('an aborted request and a queued request behind dispose never invoke their handlers', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const hosting = createStdioHosting({ stdin, stdout, options: { serial: true } });
  const task = vi.fn(async () => 'must not run');
  await expect(hosting.track({ task, signal: AbortSignal.abort() })).rejects.toThrow('MCP request cancelled');
  const pending = hosting.track({ task, signal: undefined });
  const rejected = expect(pending).rejects.toThrow('MCP request cancelled');
  const disposal = hosting.dispose();
  await rejected; await disposal;
  expect(task).not.toHaveBeenCalled();
  stdin.destroy(); stdout.destroy();
});

test('dispose releases a response waiting on backpressure without owning the borrowed streams', async () => {
  const stdin = new PassThrough();
  let completeWrite!: () => void;
  const stdout = new Writable({ write(_chunk, _encoding, callback) { completeWrite = () => callback(); } });
  const hosting = createStdioHosting({ stdin, stdout, options: { serial: true } });
  hosting.streams.stdout.write('pending response\n');
  let completed = false;
  const written = hosting.responseWritten({ result: Promise.resolve('handler completed') }).then(() => { completed = true; });
  try {
    // responseWritten first awaits the result, then yields to the SDK's write turn.
    await setImmediate();
    await setImmediate();
    expect(completed).toBe(false);
    expect(hosting.streams.stdout.listenerCount('drain')).toBe(1);
    expect(await hosting.dispose()).toBeUndefined();
    await written;
    expect(completed).toBe(true);
    expect(hosting.streams.stdout.listenerCount('drain')).toBe(0);
    expect(stdin.destroyed).toBe(false);
    expect(stdout.destroyed).toBe(false);
  } finally { completeWrite(); stdin.destroy(); stdout.destroy(); }
});

test('watching a fully consumed EOF still closes a drain host', async () => {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const hosting = createStdioHosting({ stdin, stdout, options: { eof: 'drain' } });
  const ended = once(hosting.streams.stdin, 'end');
  hosting.streams.stdin.resume();
  stdin.end();
  await ended;
  const close = vi.fn();
  hosting.watch({ close });
  try {
    await setImmediate();
    expect(close.mock.calls).toEqual([[]]);
    expect(await hosting.dispose()).toBeUndefined();
    expect(stdin.listenerCount('close')).toBe(0);
  } finally { await hosting.dispose(); stdin.destroy(); stdout.destroy(); }
});

test('an abrupt stdin close terminates a drain host before EOF', async () => {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const hosting = createStdioHosting({ stdin, stdout, options: { eof: 'drain' } });
  const close = vi.fn();
  hosting.watch({ close });
  const closed = once(stdin, 'close');
  stdin.destroy();
  try {
    await closed;
    expect(stdin.readableEnded).toBe(false);
    expect(close.mock.calls).toEqual([[]]);
    expect(await hosting.dispose()).toBeUndefined();
  } finally { await hosting.dispose(); stdout.destroy(); }
});

test('a failed write while EOF drains preserves the original error and releases listeners', async () => {
  const stdin = new PassThrough();
  let failWrite!: (error: Error) => void;
  const stdout = new Writable({ write(_chunk, _encoding, callback) { failWrite = callback; } });
  const hosting = createStdioHosting({ stdin, stdout, options: { eof: 'drain' } });
  const close = vi.fn();
  hosting.watch({ close });
  const failure = new Error('draining response failed');
  hosting.streams.stdout.write('pending response\n');
  stdin.end();
  try {
    // Allow EOF dispatch and its flush turn to install the pending-write wait before failing it.
    await setImmediate();
    await setImmediate();
    failWrite(failure);
    await setImmediate();
    expect(await hosting.dispose()).toEqual({ error: failure });
    expect(close).toHaveBeenCalledWith();
    expect(hosting.streams.stdout.listenerCount('drain')).toBe(0);
    expect(stdin.listenerCount('close')).toBe(0);
  } finally { await hosting.dispose(); stdin.destroy(); stdout.destroy(); }
});
