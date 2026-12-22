import { expect, it, vi } from 'vitest';
import { createStorageFlush } from '../shutdown/storage-flush.js';

it('flushes each session once and keeps going past one that fails', () => {
  const failure = new Error('disk full');
  const broken = { flushStorageData: vi.fn(() => { throw failure; }) };
  const healthy = { flushStorageData: vi.fn() };
  const reportError = vi.fn();
  const storage = createStorageFlush({}, { reportError });
  for (const session of [broken, healthy, healthy, {}]) storage.add({ session });

  storage.flush();
  storage.flush();

  expect(broken.flushStorageData).toHaveBeenCalledTimes(1);
  expect(healthy.flushStorageData).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledExactlyOnceWith({ error: failure });
});
