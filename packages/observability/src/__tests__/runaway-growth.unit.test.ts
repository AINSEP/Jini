import { describe, expect, it, vi } from 'vitest';
import type { StorageSize } from '@jini-ai/core/contracts/observability-module';
import { createRunawayWatch } from '../runaway/watch.js';
import { createStorageReading } from '../server/storage-reading.js';

const MINUTE = 60_000;
const MB = 1_000_000;

/** A watch given one storage's size at minute 1 and every 10 minutes after, as the server does. */
function setup(sizeAt: (minute: number) => number) {
  const start = new Date(2026, 2, 10, 8).getTime();
  let time = start;
  const log: string[] = [];
  const add = (entry: string): void => { log.push(`${(time - start) / MINUTE} ${entry}`); };
  const watch = createRunawayWatch({
    now: () => time,
    sink: {
      show: ({ warning }) => add(`show ${'name' in warning ? warning.name : ''} ${warning.value / MB}`),
      interrupt: () => add('interrupt'),
      end: () => add('end'),
    },
  });
  function run(minutes: number): void {
    for (let minute = 1; minute <= minutes; minute++) {
      time += MINUTE;
      const storage = minute % 10 === 1 ? [{ name: 'records', bytes: sizeAt(minute) }] : undefined;
      watch.tick({ cpuCores: 0 }, { storage });
    }
  }
  return { log, run };
}

describe('storage growth warnings', () => {
  it('warns once a storage has added 5 MB or more in each of 3 hours', () => {
    const { log, run } = setup(minute => minute * 100_000);
    run(181);
    expect(log).toEqual(['181 show records 18']);
  });

  it('stays silent below the hourly growth', () => {
    const { log, run } = setup(minute => minute * 80_000);
    run(300);
    expect(log).toEqual([]);
  });

  it('warns at once about 100 MB within an hour, and ends when it has been flat for one', () => {
    const { log, run } = setup(minute => (minute < 11 ? 0 : 100 * MB));
    run(90);
    expect(log).toEqual(['11 show records 100', '41 interrupt', '75 end']);
  });
});

describe('createStorageReading', () => {
  const settled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

  it('asks every 10th tick, hands a reading over once and leaves out names that are not labels', async () => {
    const report = vi.fn();
    const read = vi.fn((): StorageSize[] => [{ name: 'records', bytes: 1 }, { name: '/data/a b.db', bytes: 2 }]);
    const tick = createStorageReading({ probe: { read }, report });
    expect(tick()).toBeUndefined();
    await settled();
    expect(tick()).toEqual([{ name: 'records', bytes: 1 }]);
    expect(tick()).toBeUndefined();
    for (let i = 3; i < 11; i++) tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalled();
  });

  it('reports a read that fails and asks again 10 ticks later', async () => {
    const report = vi.fn();
    const read = vi.fn(() => Promise.reject(new Error('closed')));
    const tick = createStorageReading({ probe: { read }, report });
    for (let i = 0; i < 11; i++) {
      expect(tick()).toBeUndefined();
      await settled();
    }
    expect(read).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'closed' }));
  });
});
