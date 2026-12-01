import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { allocatePort } from '../index.js';

it('probes the requested occupied port and retains the host reservation set', async () => {
  const occupied = createServer();
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(0, '127.0.0.1', resolve);
  });
  const address = occupied.address();
  if (address === null || typeof address === 'string') throw new Error('expected TCP address');
  const reserved = new Set<number>();
  try {
    await expect(allocatePort({}, { port: address.port, host: '127.0.0.1', reserved })).rejects.toThrow(/not available/);
    expect(reserved.size).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
  }
  const allocation = await allocatePort({}, { port: address.port, host: '127.0.0.1', reserved });
  expect(allocation).toEqual({ port: address.port, source: 'forced' });
  expect(reserved.has(address.port)).toBe(true);
  await expect(allocatePort({}, { port: address.port, reserved })).rejects.toThrow(/conflicts with another managed port/);
});
