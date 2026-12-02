import { describe, expect, it } from 'vitest';
import { createMaintenanceMarker } from '../maintenance-marker.js';
import { describePartitionError, partitionErrorCode } from '../partition-errors.js';
import { MemoryFs } from './fakes.js';

describe('maintenance record recovery', () => {
  it.each(['{', 'null', '{"v":2,"partitions":{}}', '{"v":1,"partitions":null}'])
  ('re-measures after an invalid maintenance document %s', async data => {
    const fs = new MemoryFs();
    fs.mkdirSync({ path: '/profile' });
    fs.writeFileSync({ path: '/profile/maintenance.json', data });
    const marker = createMaintenanceMarker({ file: '/profile/maintenance.json', fs });
    expect(await marker.readCacheClear({ partition: 'site-a' }))
      .toEqual({ state: 'unknown', reason: 'corrupt maintenance record' });
    await marker.markCacheClear({ partition: 'site-a', capBytes: 17, outcome: { state: 'pending', reason: 'busy' } });
    expect(await marker.readCacheClear({ partition: 'site-a' }))
      .toEqual({ state: 'pending', capBytes: 17, attempts: 1, lastReason: 'busy' });
  });

  it.each([Object.assign(new Error('denied'), { code: 'EACCES' }), 'disk offline'])
  ('reports unreadable storage and recovers a later update: %s', async error => {
    const fs = new MemoryFs();
    fs.mkdirSync({ path: '/profile' });
    fs.gate = async op => { if (op === 'read') throw error; };
    const marker = createMaintenanceMarker({ file: '/profile/maintenance.json', fs });
    expect(await marker.readCodeCache()).toEqual({ state: 'unknown', reason: error === 'disk offline' ? 'disk offline' : 'EACCES' });
    await marker.writeLaunchVersion({ version: '3.2.1' });
    fs.gate = async () => {};
    expect(await marker.readCodeCache()).toEqual({ state: 'ok', lastLaunchVersion: '3.2.1', forVersion: null, pending: [] });
  });

  it('supplies a missing pending reason and preserves attempts on retry', async () => {
    const fs = new MemoryFs();
    fs.mkdirSync({ path: '/profile' });
    fs.writeFileSync({ path: '/profile/maintenance.json', data: JSON.stringify({
      v: 1, partitions: { 'site-a': { cacheClear: { state: 'pending', capBytes: 17, attempts: 3 } } },
    }) });
    const marker = createMaintenanceMarker({ file: '/profile/maintenance.json', fs });
    expect(await marker.readCacheClear({ partition: 'site-a' }))
      .toEqual({ state: 'pending', capBytes: 17, attempts: 3, lastReason: 'unknown' });
    await marker.markCacheClear({ partition: 'site-a', capBytes: 17, outcome: { state: 'pending', reason: 'held' } });
    expect(await marker.readCacheClear({ partition: 'site-a' }))
      .toEqual({ state: 'pending', capBytes: 17, attempts: 4, lastReason: 'held' });
  });
});

describe('partition error reporting', () => {
  it.each([
    [undefined, undefined, 'undefined'], [null, undefined, 'null'],
    [new Error('offline'), undefined, 'offline'], ['failed', undefined, 'failed'],
    [Object.assign(new Error('denied'), { code: 'EPERM' }), 'EPERM', 'EPERM'],
    [{ code: 7 }, 7, '7'],
  ])('preserves adapter code and describes opaque errors %s', (error, code, description) => {
    expect(partitionErrorCode({ error })).toBe(code);
    expect(describePartitionError({ error })).toBe(description);
  });
});
