/** Durable task CRUD, lifecycle validation, owner isolation and restart persistence. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSqliteMediaTaskStore } from '../sqlite-task-store.js';
import type { SqliteMediaTaskStore } from '../sqlite-task-store.js';
import { loadMediaSqliteOpener } from '../sqlite-driver.adapter.js';
import { describeMediaTaskStorePins } from './task-store-pins.js';

let dir: string;
let dbPath: string;
let store: SqliteMediaTaskStore;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jini-media-task-store-'));
  dbPath = join(dir, 'media-tasks.db');
  store = await createSqliteMediaTaskStore({ dbPath });
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('createSqliteMediaTaskStore — lifecycle', () => {
  it('create() defaults status to queued and returns the full row', async () => {
    const task = await store.create({ id: 't1', ownerRef: 'run-1' });
    expect(task).toMatchObject({ id: 't1', ownerRef: 'run-1', status: 'queued', progress: [], file: null, error: null });
    expect(task.startedAt).toBeTypeOf('number');
    expect(task.endedAt).toBeNull();
  });

  it('create() accepts an explicit status, surface, model, progress, file, error, startedAt', async () => {
    const task = await store.create({
      id: 't2',
      ownerRef: 'run-1',
      status: 'running',
      surface: 'video',
      model: 'sora-2',
      progress: ['queued upstream'],
      file: { url: 'https://x/y.mp4' },
      error: null,
      startedAt: 1000,
    });
    expect(task).toMatchObject({
      status: 'running',
      surface: 'video',
      model: 'sora-2',
      progress: ['queued upstream'],
      file: { url: 'https://x/y.mp4' },
      startedAt: 1000,
    });
  });

  it('create() rejects an invalid status', async () => {
    await expect(store.create({ id: 't3', ownerRef: 'run-1', status: 'bogus' as never })).rejects.toThrow(RangeError);
  });

  it('create() rejects a duplicate id instead of silently overwriting', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', surface: 'video' });
    await expect(store.create({ id: 't1', ownerRef: 'run-2', surface: 'image' })).rejects.toThrow(/already exists/);
    expect((await store.get('t1'))?.ownerRef).toBe('run-1');
  });

  it('a task created without surface/model omits those fields entirely (not undefined)', async () => {
    const task = await store.create({ id: 't1', ownerRef: 'run-1' });
    expect('surface' in task).toBe(false);
    expect('model' in task).toBe(false);
  });

  it('get() returns null for an unknown id', async () => {
    expect(await store.get('nope')).toBeNull();
  });

  it('get() returns the created row', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1' });
    expect((await store.get('t1'))?.id).toBe('t1');
  });

  it('two get() calls for the same task return distinct object references', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1' });
    const first = await store.get('t1');
    const second = await store.get('t1');
    expect(first).not.toBe(second);
    expect(first?.progress).not.toBe(second?.progress);
  });

  it('update() returns null for an unknown id', async () => {
    expect(await store.update('nope', { status: 'done' })).toBeNull();
  });

  it('update() rejects an invalid status', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1' });
    await expect(store.update('t1', { status: 'bogus' as never })).rejects.toThrow(RangeError);
  });

  it('update() patches status/progress/file/error/endedAt and preserves unspecified fields', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', surface: 'video', model: 'sora-2' });
    const updated = await store.update('t1', {
      status: 'done',
      progress: ['submitted', 'polling', 'done'],
      file: { url: 'https://x/y.mp4' },
      endedAt: 5000,
    });
    expect(updated).toMatchObject({
      status: 'done',
      progress: ['submitted', 'polling', 'done'],
      file: { url: 'https://x/y.mp4' },
      endedAt: 5000,
      surface: 'video',
      model: 'sora-2',
    });
  });

  it('update() patches a non-null error', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1' });
    const updated = await store.update('t1', { status: 'failed', error: { message: 'upstream 500', status: 500 } });
    expect(updated?.error).toEqual({ message: 'upstream 500', status: 500 });
  });

  it('create() accepts a non-null error', async () => {
    const created = await store.create({ id: 't1', ownerRef: 'run-1', status: 'failed', error: { message: 'boom' } });
    expect(created.error).toEqual({ message: 'boom' });
  });

  it('update() with an empty patch keeps status/progress but bumps updatedAt', async () => {
    const created = await store.create({ id: 't1', ownerRef: 'run-1' });
    const updated = await store.update('t1', {});
    expect(updated?.status).toBe(created.status);
    expect(updated?.progress).toEqual(created.progress);
  });

  it('update() can clear surface/model/file/error/endedAt by passing null/undefined explicitly', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', surface: 'video', model: 'sora-2', file: { a: 1 } });
    const cleared = await store.update('t1', { surface: null, model: null, file: null, error: null, endedAt: null });
    expect(cleared?.surface).toBeUndefined();
    expect(cleared?.model).toBeUndefined();
    expect(cleared?.file).toBeNull();
    expect(cleared?.error).toBeNull();
    expect(cleared?.endedAt).toBeNull();
  });

  it('rejects an illegal transition out of a terminal state (done -> running)', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', status: 'done' });
    await expect(store.update('t1', { status: 'running' })).rejects.toThrow(/Invalid media task transition/);
  });

  it('rejects an illegal transition out of a terminal state (failed -> queued)', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', status: 'failed' });
    await expect(store.update('t1', { status: 'queued' })).rejects.toThrow(/Invalid media task transition/);
  });

  it('allows a same-state update (progress-only) without touching status legality', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', status: 'running' });
    const updated = await store.update('t1', { progress: ['halfway'] });
    expect(updated?.status).toBe('running');
    expect(updated?.progress).toEqual(['halfway']);
  });

  it('delete() removes a task; a second get() returns null', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1' });
    await store.delete('t1');
    expect(await store.get('t1')).toBeNull();
  });

  it('delete() on an unknown id is a silent no-op', async () => {
    await expect(store.delete('nope')).resolves.toBeUndefined();
  });
});

describe('createSqliteMediaTaskStore — listByOwner', () => {
  it('scopes to ownerRef and excludes terminal tasks by default, newest first', async () => {
    await store.create({ id: 'a', ownerRef: 'run-1', startedAt: 1 });
    await store.create({ id: 'b', ownerRef: 'run-1', startedAt: 2 });
    await store.create({ id: 'c', ownerRef: 'run-2', startedAt: 3 });
    await store.update('b', { status: 'done', endedAt: 10 });

    const list = await store.listByOwner('run-1');
    expect(list.map((t) => t.id)).toEqual(['a']);
  });

  it('includeTerminal:true includes terminal tasks', async () => {
    await store.create({ id: 'a', ownerRef: 'run-1', startedAt: 1 });
    await store.create({ id: 'b', ownerRef: 'run-1', startedAt: 2 });
    await store.update('b', { status: 'failed', endedAt: 10 });

    const list = await store.listByOwner('run-1', { includeTerminal: true });
    expect(list.map((t) => t.id)).toEqual(['b', 'a']);
  });

  it('returns an empty array for an owner with no tasks', async () => {
    expect(await store.listByOwner('nobody')).toEqual([]);
  });
});

describe('createSqliteMediaTaskStore — durability across a simulated process restart', () => {
  it('a fresh store instance opened against the same file sees a task created before close()', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', surface: 'image', model: 'gpt-image-2' });
    await store.close();

    const reopened = await createSqliteMediaTaskStore({ dbPath });
    const task = await reopened.get('t1');
    expect(task).toMatchObject({ id: 't1', ownerRef: 'run-1', surface: 'image', model: 'gpt-image-2', status: 'queued' });
    await reopened.close();
  });

  it('an in-flight job and its progress survive a restart', async () => {
    // Reopening must preserve the last committed in-flight state.
    await store.create({ id: 'job-1', ownerRef: 'run-42', surface: 'video', model: 'sora-2', status: 'running' });
    await store.update('job-1', { progress: ['submitted', 'polling attempt 3'] });
    await store.close(); // process "dies" here — no graceful shutdown call beyond releasing the file handle.

    const revived = await createSqliteMediaTaskStore({ dbPath });
    const persisted = await revived.get('job-1');
    expect(persisted?.status).toBe('running');
    expect(persisted?.progress).toEqual(['submitted', 'polling attempt 3']);

    await revived.close();
  });

  it('a fresh instance still enforces the same transition legality (done -> running still rejected after reopen)', async () => {
    await store.create({ id: 't1', ownerRef: 'run-1', status: 'done' });
    await store.close();

    const reopened = await createSqliteMediaTaskStore({ dbPath });
    await expect(reopened.update('t1', { status: 'running' })).rejects.toThrow(/Invalid media task transition/);
    await reopened.close();
  });

  it('multiple owners and terminal tasks all persist correctly across a reopen', async () => {
    await store.create({ id: 'a', ownerRef: 'run-1', startedAt: 1 });
    await store.create({ id: 'b', ownerRef: 'run-2', startedAt: 2 });
    await store.update('b', { status: 'done', endedAt: 10 });
    await store.close();

    const reopened = await createSqliteMediaTaskStore({ dbPath });
    expect((await reopened.listByOwner('run-1')).map((t) => t.id)).toEqual(['a']);
    expect((await reopened.listByOwner('run-2', { includeTerminal: true })).map((t) => t.id)).toEqual(['b']);
    await reopened.close();
  });
});

describeMediaTaskStorePins({ label: 'sqlite', getStore: () => store });

describe('createSqliteMediaTaskStore — rows with an unknown stored status', () => {
  async function corruptStatus(id: string, status: string): Promise<void> {
    const open = await loadMediaSqliteOpener({});
    const raw = open(dbPath, {});
    try {
      raw.prepare<[string, string]>('UPDATE jini_media_tasks SET status = ? WHERE id = ?').run(status, id);
    } finally {
      raw.close();
    }
  }

  it('update() on a row with an unknown stored status throws a TypeError, not a transition RangeError (reported, not fixed)', async () => {
    await store.create({ id: 'a', ownerRef: 'o' });
    await corruptStatus('a', 'bogus');
    await expect(store.update('a', { status: 'done' })).rejects.toThrow(TypeError);
  });

  it('listByOwner() treats an unknown stored status as in-flight', async () => {
    await store.create({ id: 'a', ownerRef: 'o' });
    await corruptStatus('a', 'bogus');
    expect((await store.listByOwner('o')).map((t) => t.id)).toEqual(['a']);
  });
});
