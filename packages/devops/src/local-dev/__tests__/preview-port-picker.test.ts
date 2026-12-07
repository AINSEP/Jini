import { createServer, type Server } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createPreviewPortPicker, listenServer } from '../index.js';

const collision = Object.assign(new Error('Address is busy'), { code: 'EADDRINUSE' });
const stop = async (): Promise<void> => {};

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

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

it.each([true, false])('exact loopback binds bypass reservations and keep separate listeners (reserved: %s)', async (reserved) => {
  const ipv4 = createServer();
  const ipv6 = createServer();
  const start = vi.fn((candidate: number) => candidate);
  try {
    const port = await listenServer({ server: ipv4, port: 0 }, { host: '127.0.0.1' });
    await closeServer(ipv4);
    const picker = createPreviewPortPicker({ firstPort: port, lastPort: port }, { reservedPorts: reserved ? [port] : [] });
    if (reserved) {
      await expect(picker.bind({ start, stop })).rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
    }

    const bind = (server: Server, host: string) => picker.bind({ start: async (candidate) => {
      await listenServer({ server, port: candidate }, { host });
      return server;
    }, stop: closeServer }, { exactPort: port });
    const first = await bind(ipv4, '127.0.0.1');
    const second = await bind(ipv6, '::1');
    expect([first.port, second.port]).toEqual([port, port]);
    expect(ipv4.address()).toMatchObject({ address: '127.0.0.1', port });
    expect(ipv6.address()).toMatchObject({ address: '::1', port });

    await second.stop();
    expect(ipv6.listening).toBe(false);
    expect(ipv4.address()).toMatchObject({ address: '127.0.0.1', port });
    await expect(picker.bind({ start, stop })).rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
    expect(start).not.toHaveBeenCalled();
    await first.stop();
  } finally {
    if (ipv4.listening) await closeServer(ipv4);
    if (ipv6.listening) await closeServer(ipv6);
  }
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

it('rejects a sparse candidate array before invoking the starter', async () => {
  const picker = createPreviewPortPicker({ firstPort: 5000, lastPort: 5001 });
  const ports = new Array<number>(2);
  ports[1] = 5001;
  const start = vi.fn((port: number) => port);

  await expect(picker.bind({ start, stop }, { ports })).rejects.toThrow(RangeError);
  expect(start).not.toHaveBeenCalled();
});

it('keeps a real loopback listener occupied until stop closes it', async () => {
  const host = '127.0.0.1';
  const server = createServer();
  const contender = createServer();
  const port = await listenServer({ server, port: 0 }, { host });
  const picker = createPreviewPortPicker({ firstPort: port, lastPort: port });
  let lease;
  try {
    await expect(picker.bind({ start: () => listenServer({ server: contender, port }, { host }), stop }))
      .rejects.toMatchObject({ name: 'PreviewPortExhaustedError' });
    await closeServer(server);
    lease = await picker.bind({ start: async () => {
      await listenServer({ server, port }, { host });
      return server;
    }, stop: closeServer });
    await expect(listenServer({ server: contender, port }, { host })).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await lease.stop();
    expect(await listenServer({ server: contender, port }, { host })).toBe(port);
  } finally {
    if (server.listening) await (lease ? lease.stop() : closeServer(server));
    if (contender.listening) await closeServer(contender);
  }
});
