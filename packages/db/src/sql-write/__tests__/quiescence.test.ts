import { expect, it, vi } from 'vitest';
import * as quiescence from '../quiescence.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it('drains admitted work and closes every connection before restore, then reopens before admitting more work', async () => {
  const events: string[] = [];
  const existingWork = deferred();
  const restored = deferred();
  const restoring = deferred();
  const lifecycle = quiescence.createDatabaseQuiescence({ connections: ['reader', 'writer'].map(name => ({
    close: () => { events.push(`close ${name}`); },
    reopen: () => { events.push(`reopen ${name}`); },
  })) });
  const current = lifecycle.runWithDatabase(async () => {
    await existingWork.promise;
    await lifecycle.runWithDatabase(() => { events.push('drained'); });
  });
  const restore = lifecycle.withDatabaseQuiesced(async () => {
    events.push('restore');
    restoring.resolve();
    await restored.promise;
    return 17;
  });
  const later = lifecycle.runWithDatabase(() => { events.push('later'); });
  expect(events).toEqual([]);
  existingWork.resolve();
  await restoring.promise;
  expect(events).toEqual(['drained', 'close reader', 'close writer', 'restore']);
  restored.resolve();
  await expect(restore).resolves.toBe(17);
  await Promise.all([current, later]);
  expect(events).toEqual(['drained', 'close reader', 'close writer', 'restore', 'reopen reader', 'reopen writer', 'later']);
});

it('reopens after a rejected restore and lets another restore proceed', async () => {
  const events: string[] = [];
  const lifecycle = quiescence.createDatabaseQuiescence({ connections: [{
    close: () => { events.push('close'); },
    reopen: () => { events.push('reopen'); },
  }] });
  const error = new Error('restore failed');
  const failed = lifecycle.withDatabaseQuiesced(async () => { throw error; });
  const next = lifecycle.withDatabaseQuiesced(async () => { events.push('next restore'); });
  await expect(failed).rejects.toBe(error);
  await next;
  expect(events).toEqual(['close', 'reopen', 'close', 'next restore', 'reopen']);
});

it('skips restore on a close failure and still reopens the connections that closed', async () => {
  const closeFailure = new Error('close failed');
  const reopen = vi.fn();
  const uncertainReopen = vi.fn();
  const restore = vi.fn(async () => undefined);
  const lifecycle = quiescence.createDatabaseQuiescence({ connections: [
    { close: () => { throw closeFailure; }, reopen: uncertainReopen },
    { close: () => undefined, reopen },
  ] });
  await expect(lifecycle.withDatabaseQuiesced(restore)).rejects.toMatchObject({ errors: [closeFailure] });
  expect(restore).not.toHaveBeenCalled();
  expect(reopen).toHaveBeenCalledOnce();
  expect(uncertainReopen).not.toHaveBeenCalled();
  await expect(lifecycle.runWithDatabase(restore)).rejects.toThrow('Database connections need recovery');
});

it('attempts every reopen and reports both the restore failure and the reopen failure', async () => {
  const restoreFailure = new Error('restore failed');
  const reopenFailure = new Error('reopen failed');
  const reopen = vi.fn();
  const lifecycle = quiescence.createDatabaseQuiescence({ connections: [
    { close: () => undefined, reopen: () => { throw reopenFailure; } },
    { close: () => undefined, reopen },
  ] });
  await expect(lifecycle.withDatabaseQuiesced(async () => { throw restoreFailure; })).rejects.toMatchObject({
    errors: [restoreFailure, expect.objectContaining({ errors: [reopenFailure] })],
  });
  expect(reopen).toHaveBeenCalledOnce();
  await expect(lifecycle.runWithDatabase(() => undefined)).rejects.toThrow('Database connections need recovery');
});

it('rejects nested restore and use of host connections from inside a restore', async () => {
  const lifecycle = quiescence.createDatabaseQuiescence({ connections: [] });
  await lifecycle.runWithDatabase(async () => {
    await expect(lifecycle.withDatabaseQuiesced(async () => undefined)).rejects.toThrow('active database work');
  });
  await lifecycle.withDatabaseQuiesced(async () => {
    await expect(lifecycle.runWithDatabase(() => undefined)).rejects.toThrow('while restoring');
    await expect(lifecycle.withDatabaseQuiesced(async () => undefined)).rejects.toThrow('active database work');
  });
});
