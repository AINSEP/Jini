import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createPreviewPortPicker, listenServer } from '../index.js';

const collision = Object.assign(new Error('Address is busy'), { code: 'EADDRINUSE' });
const stop = async (): Promise<void> => {};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it('tries the host order, skips reserved ports, and stops after the bounded candidates', async () => {
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5003 }, { reservedPorts: [5002] });
  const start = vi.fn(async () => { throw collision; });

  await expect(picker.bind({ start, stop }, { ports: [5003, 5002, 5001, 5003] }))
    .rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
  expect(start.mock.calls).toEqual([[5003], [5001]]);
  const next = await picker.bind({ start: (port) => port, stop }, { ports: [5003] });
  expect(next.port).toBe(5003);
  await next.stop();
});

it('holds an in-flight claim through startup and until asynchronous shutdown finishes', async () => {
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5001 });
  const starting = deferred<string>();
  const stopping = deferred<void>();
  const stopServer = vi.fn(() => stopping.promise);
  const pending = picker.bind({ start: () => starting.promise, stop: stopServer });
  const second = await picker.bind({ start: (port) => port, stop });
  expect(second.port).toBe(5001);
  starting.resolve('listener');
  const first = await pending;
  expect(first.port).toBe(5000);
  expect(first.value).toBe('listener');

  const stopped = first.stop();
  expect(first.stop()).toBe(stopped);
  await expect(picker.bind({ start: (port) => port, stop })).rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
  stopping.resolve();
  await stopped;
  await first.stop();
  expect(stopServer).toHaveBeenCalledExactlyOnceWith('listener');
  const restarted = await picker.bind({ start: (port) => port, stop });
  expect(restarted.port).toBe(5000);
  await Promise.all([second.stop(), restarted.stop()]);
});

it('keeps a claim on stop failure and releases it after a successful retry', async () => {
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5000 });
  const stopServer = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Still running'));
  const first = await picker.bind({ start: (port) => port, stop: stopServer });

  await expect(first.stop()).rejects.toThrow('Still running');
  await expect(picker.bind({ start: (port) => port, stop })).rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
  await first.stop();
  const restarted = await picker.bind({ start: (port) => port, stop });
  expect(restarted.port).toBe(5000);
  await restarted.stop();
});

it('allows an exact port on a different address without dropping another lease', async () => {
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5000 });
  const first = await picker.bind({ start: () => 'first address', stop });
  const exact = await picker.bind({ start: () => 'other address', stop }, { exactPort: 5000 });
  await exact.stop();
  await expect(picker.bind({ start: (port) => port, stop })).rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
  await first.stop();
});

it('uses a host collision classifier but propagates unrelated failures without retrying', async () => {
  const busy = new Error('Adapter-specific collision');
  const denied = new Error('Permission denied');
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5002 }, { isPortInUse: (error) => error === busy });
  const start = vi.fn(async () => 0).mockRejectedValueOnce(busy).mockRejectedValueOnce(denied);
  await expect(picker.bind({ start, stop })).rejects.toBe(denied);
  expect(start.mock.calls).toEqual([[5000], [5001]]);
  const next = await picker.bind({ start: (port) => port, stop });
  expect(next.port).toBe(5000);
  await next.stop();
});

it('validates ranges and all explicit candidates before calling the adapter', async () => {
  expect(() => createPreviewPortPicker({ firstPort: 0, lastPort: 2 })).toThrow(RangeError);
  expect(() => createPreviewPortPicker({ firstPort: 5001, lastPort: 5000 })).toThrow(RangeError);
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5001 });
  const start = vi.fn((port: number) => port);
  await expect(picker.bind({ start, stop }, { ports: [5000, 70000] })).rejects.toThrow(RangeError);
  await expect(picker.bind({ start, stop }, { exactPort: 4999 })).rejects.toThrow(RangeError);
  expect(start).not.toHaveBeenCalled();
});

it('keeps a real loopback listener occupied until stop closes it', async () => {
  const host = '127.0.0.1';
  const server = createServer();
  const contender = createServer();
  const close = (target: ReturnType<typeof createServer>): Promise<void> =>
    new Promise((resolve, reject) => target.close((error) => error ? reject(error) : resolve()));
  const port = await listenServer({ server, port: 0 }, { host });
  const picker = createPreviewPortPicker({ firstPort: port, lastPort: port });
  let lease;
  try {
    await expect(picker.bind({ start: () => listenServer({ server: contender, port }, { host }), stop }))
      .rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
    await close(server);
    lease = await picker.bind({ start: async () => {
      await listenServer({ server, port }, { host });
      return server;
    }, stop: close });
    await expect(listenServer({ server: contender, port }, { host })).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await lease.stop();
    expect(await listenServer({ server: contender, port }, { host })).toBe(port);
  } finally {
    if (server.listening) await (lease ? lease.stop() : close(server));
    if (contender.listening) await close(contender);
  }
});
