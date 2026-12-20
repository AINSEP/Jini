// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { openPgliteKernel } from '@jini-ai/db/kernel/pglite';
import { runMigrations } from '@jini-ai/db/migrate';
import { PGlite } from '@electric-sql/pglite';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createDesignCanvas, diffCheckpoint, type CanvasStore, type CanvasVectorItem } from '../index.js';
import { appendVectorItem } from '../commands/board.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from '../__tests__/design-fixture.js';
import { canvasMigrations, createSqlBoardStore, createSqlCanvasStore, type CanvasSqlSchema } from './index.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())); });

async function sqlStore(db: KyselyKernel<CanvasSqlSchema>) {
  const { seed } = designFixture();
  closers.push(() => db.close());
  await runMigrations(db, canvasMigrations, { ledgerTable: 'canvas_migration_test' });
  const store = createSqlCanvasStore({ db });
  await store.insertBoard({ board: seed });
  return { store, reopen: () => createSqlCanvasStore({ db }) };
}

const factories = {
  memory: async () => {
    const { seed } = designFixture();
    const store = createMemoryCanvasStore({ boards: [seed] });
    return { store, reopen: () => store };
  },
  sqlite: () => sqlStore(sqliteKernel<CanvasSqlSchema>({ source: new Database(':memory:') })),
  postgres: () => sqlStore(openPgliteKernel<CanvasSqlSchema>({ PGlite })),
} satisfies Record<string, () => Promise<{ store: CanvasStore; reopen: () => CanvasStore }>>;

// PGlite starts a real PostgreSQL WASM instance for each conformance case.
const databaseTestTimeout = 60_000;

describe.each(Object.entries(factories))('%s canvas store', (_name, create) => {
  it('atomically writes one competing revision and retains before/after on failed turn restart', async () => {
    const { seed, dependencies } = designFixture();
    const { store, reopen } = await create();
    const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'durable' } };
    const results = await Promise.all([
      store.commit({ ...turn, expectedRevision: 0, next: { ...seed, revision: 1, screens: [] } }),
      store.commit({ ...turn, expectedRevision: 0, next: { ...seed, revision: 1 } }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await store.finishTurn({ ...turn, status: 'failed' });
    const reopened = reopen();
    const current = await reopened.read({ boardId: seed.id });
    expect(current?.revision).toBe(1);
    expect(await reopened.checkpoints({ boardId: seed.id })).toEqual([
      expect.objectContaining({ status: 'failed', before: seed, after: current }),
    ]);
  }, databaseTestTimeout);

  it('round-trips legacy and timed hotspots alongside the checkpoint', async () => {
    const { seed, dependencies, call } = designFixture();
    const { store, reopen } = await create();
    const canvas = createDesignCanvas({ ...dependencies, store });
    const address = { screenId: 'start', handle: 'title', action: 'overlay', targetId: 'detail' };
    await call('design.flow.link', { ...address, hotspotId: 'legacy', expectedRevision: 0 }, canvas);
    const options = { trigger: 'after-delay', delayMs: 60000, transition: { kind: 'smart', durationMs: 1, easing: 'linear' } };
    await call('design.flow.link', { ...address, ...options, hotspotId: 'timed', expectedRevision: 1 }, canvas);
    const boardId = seed.id;
    await canvas.finishTurn({ boardId, principal: dependencies.principal, run: { id: 'turn' }, status: 'completed' });
    const restarted = reopen();
    const expected = [
      { id: 'legacy', ...address },
      { id: 'timed', ...address, ...options },
    ];
    expect((await restarted.read({ boardId }))?.hotspots).toEqual(expected);
    const history = await restarted.checkpoints({ boardId });
    expect(history).toHaveLength(1);
    expect(history[0]?.after.hotspots).toEqual(expected);
  }, databaseTestTimeout);

  it('round-trips optional overlays in current screens and checkpoints', async () => {
    const { seed, dependencies, call } = designFixture();
    const { store, reopen } = await create();
    const canvas = createDesignCanvas({ ...dependencies, store });
    const base = { screenId: 'start', expectedRevision: 0 };
    const grids = [{ id: 'square', kind: 'square', step: 24 }];
    const guides = [{ id: 'baseline', axis: 'y', position: 90, color: '#112233' }];
    await expect(call('design.screen.setGrid', { ...base, grids }, canvas)).resolves.toEqual({ revision: 1 });
    await expect(call('design.screen.setGuides', { ...base, expectedRevision: 1, guides }, canvas)).resolves.toEqual({ revision: 2 });
    await canvas.finishTurn({ boardId: seed.id, principal: dependencies.principal, run: { id: 'turn' }, status: 'completed' });
    const reopened = reopen();
    const current = await reopened.read({ boardId: seed.id });
    expect(current?.screens).toEqual([{ ...seed.screens[0], grids, guides }, seed.screens[1]]);
    expect(await reopened.checkpoints({ boardId: seed.id })).toEqual([
      expect.objectContaining({ before: seed, after: current }),
    ]);
  }, databaseTestTimeout);

  it('round-trips compound vectors and restores their exact path after removal', async () => {
    const { seed, dependencies } = designFixture();
    const { store, reopen } = await create();
    const vector: CanvasVectorItem = {
      id: 'compound', kind: 'vector', x: 2, y: 4, width: 10, height: 10,
      path: { d: 'M 0 0 L 10 0 L 10 10 L 0 10 Z M 2 2 L 8 2 L 8 8 L 2 8 Z',
        fillRule: 'evenodd', viewWidth: 10, viewHeight: 10 },
      fill: '#112233', stroke: 'none',
    };
    const { principal } = dependencies;
    const turn = { boardId: seed.id, principal, run: { id: 'vector-seed' } };
    expect(await store.read({ boardId: seed.id })).toEqual(seed);
    const withVector = { ...appendVectorItem({ board: seed, item: vector }), revision: 1 };
    expect(await store.commit({ ...turn, expectedRevision: 0, next: withVector })).toBe(true);
    await store.finishTurn({ ...turn, status: 'completed' });
    expect(await reopen().read({ boardId: seed.id })).toEqual(withVector);

    const removal = { ...turn, run: { id: 'fixture-remove' } };
    expect(await store.commit({ ...removal, expectedRevision: 1, next: { ...seed, revision: 2 } })).toBe(true);
    await store.finishTurn({ ...removal, status: 'completed' });
    const history = await reopen().checkpoints({ boardId: seed.id });
    expect(history).toHaveLength(2);
    expect(history[0]?.before.items).toEqual([]);
    expect(history[1]?.before.items).toEqual([vector]);
    expect(diffCheckpoint(history[1]!)).toEqual([{ id: vector.id, kind: 'item', change: 'removed' }]);

    const registry = createToolRegistry({});
    createDesignCanvas({ ...dependencies, store: reopen() }).register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
    await expect(executor.execute({
      principal, run: { id: 'restore-vector' }, toolId: 'design.checkpoint.restore',
      input: { boardId: seed.id, checkpointId: history[1]!.id, expectedRevision: 2 },
    }, {})).resolves.toMatchObject({ status: 'completed', output: { revision: 3 } });
    expect(await reopen().read({ boardId: seed.id })).toEqual({ ...withVector, revision: 3 });
    expect(await store.checkpoints({ boardId: seed.id })).toHaveLength(3);
  }, databaseTestTimeout);

  it('does not save an aborted write or advance the revision', async () => {
    const { seed, dependencies } = designFixture();
    const { store } = await create();
    const controller = new AbortController();
    controller.abort();
    await expect(store.commit({
      boardId: seed.id, principal: dependencies.principal, run: { id: 'aborted' }, expectedRevision: 0, next: { ...seed, revision: 1 },
    }, { signal: controller.signal })).rejects.toThrow();
    expect(await store.read({ boardId: seed.id })).toEqual(seed);
    expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);
  }, databaseTestTimeout);
});

it('reads the cancelled checkpoint after physically closing and reopening a SQLite database', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'canvas-store-'));
  const path = join(directory, 'board.sqlite');
  const opened: KyselyKernel<CanvasSqlSchema>[] = [];
  const open = () => {
    const db = sqliteKernel<CanvasSqlSchema>({ source: new Database(path) });
    opened.push(db);
    return db;
  };
  try {
    const { seed, dependencies } = designFixture();
    const db = open();
    await runMigrations(db, canvasMigrations, { ledgerTable: 'canvas_migration_test' });
    const store = createSqlCanvasStore({ db });
    await store.insertBoard({ board: seed });
    const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'interrupted' } };
    await store.commit({ ...turn, expectedRevision: 0, next: { ...seed, revision: 1, screens: [] } });
    await store.finishTurn({ ...turn, status: 'cancelled' });
    await db.close();
    opened.pop();
    const afterRestart = createSqlCanvasStore({ db: open() });
    expect(await afterRestart.checkpoints({ boardId: seed.id })).toMatchObject([
      { status: 'cancelled', before: { revision: 0, screens: seed.screens }, after: { revision: 1, screens: [] } },
    ]);
  } finally {
    await Promise.all(opened.map(db => db.close()));
    await rm(directory, { recursive: true, force: true });
  }
});

it('adapts SQL board reads and fenced thumbnails without bypassing authorized layout execution', async () => {
  const { seed, dependencies } = designFixture();
  const db = sqliteKernel<CanvasSqlSchema>({ source: new Database(':memory:') });
  closers.push(() => db.close());
  await runMigrations(db, canvasMigrations, { ledgerTable: 'canvas_migration_test' });
  const store = createSqlCanvasStore({ db });
  await store.insertBoard({ board: seed });
  const execute = vi.fn(async () => ({ status: 'denied' }));
  const board = createSqlBoardStore({ db, executeLayout: execute, subscribe: () => () => undefined });
  const layout = { boardId: seed.id, expectedRevision: 0, items: [{ id: 'start', x: 20, y: 0 }], drawing: [] };
  expect(await board.saveLayout(layout)).toBe(false);
  expect(execute).toHaveBeenCalledWith({ toolId: 'design.board.saveLayout', input: layout }, {});
  expect(await board.read({ boardId: seed.id })).toEqual(seed);
  const thumbnail = { boardId: seed.id, screenId: 'start', expectedRevision: 0, ref: 'thumb-0' };
  expect(await board.saveThumbnail(thumbnail)).toBe(true);
  expect(await board.readThumbnail({ boardId: seed.id, screenId: 'start' })).toBe('thumb-0');
  await store.commit({
    boardId: seed.id, principal: dependencies.principal, run: { id: 'next' },
    expectedRevision: 0, next: { ...seed, revision: 1 },
  });
  expect(await board.saveThumbnail(thumbnail)).toBe(false);
  expect(await board.readThumbnail({ boardId: seed.id, screenId: 'start' })).toBe('thumb-0');
  await store.commit({
    boardId: seed.id, principal: dependencies.principal, run: { id: 'render-change' },
    expectedRevision: 1, next: { ...seed, revision: 2, screens: [{ ...seed.screens[0]!, viewportWidth: 420 }, seed.screens[1]!] },
  });
  expect(await board.readThumbnail({ boardId: seed.id, screenId: 'start' })).toBeUndefined();
});
