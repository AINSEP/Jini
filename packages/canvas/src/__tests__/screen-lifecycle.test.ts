import { placementDimensions } from '../commands/screen-create.js';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor, type ExecutionDelegate } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, type CanvasSnapshot } from '../index.js';
import { designFixture } from './design-fixture.js';

function approvalFixture({ delegate, now = () => 0, expectedRevision = 0, screenId = 'start' }: {
  delegate: ExecutionDelegate; now?: () => number; expectedRevision?: number; screenId?: string;
}) {
  const fixture = designFixture();
  const { dependencies, seed } = fixture;
  const registry = createToolRegistry({});
  const canvas = createDesignCanvas({ ...dependencies, now }, { restoreApprovalMs: 20 });
  canvas.register({ registry });
  const executor = createToolExecutor({ registry }, { delegate });
  const remove = (signal?: AbortSignal) => executor.execute({
    principal: dependencies.principal, run: { id: 'turn' }, toolId: 'design.screen.remove',
    input: { boardId: seed.id, screenId, expectedRevision },
  }, signal ? { signal } : {});
  return { ...fixture, canvas, remove };
}

describe('screen lifecycle commands', () => {
  it('creates a screen from validated HTML with board geometry and viewport defaults', async () => {
    const { call, store } = designFixture();
    await expect(call('design.screen.create', {
      html: '<h1 data-agent-element="title">New</h1>', x: 100_001, y: 0, expectedRevision: 0,
    })).rejects.toThrow();
    const created = await call('design.screen.create', {
      html: '<h1 data-agent-element="title">New</h1>', title: 'Hero', css: 'h1 { color: red }',
      viewportWidth: 390, x: 1200, y: -40, expectedRevision: 0,
    });
    expect(created).toMatchObject({ revision: 1, screenId: 'hero' });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.find(row => row.id === 'hero')).toMatchObject({
      title: 'Hero', css: 'h1 { color: red }', viewportWidth: 390, width: 390, height: 600, x: 1200, y: -40,
    });
  });

  it('rejects an unpaired position and a non-boolean re-target flag', async () => {
    const { call } = designFixture();
    await expect(call('design.screen.create', { html: '<p>x</p>', x: 0, expectedRevision: 0 }))
      .rejects.toThrow('both x and y');
    await expect(call('design.screen.duplicate', { screenId: 'start', retargetHotspots: 'yes', expectedRevision: 0 }))
      .rejects.toThrow('true or false');
  });

  it('falls back to a generic screen ID when the title has no usable characters', async () => {
    const { call } = designFixture();
    const created = await call('design.screen.create', {
      html: '<p>Blank</p>', title: '***', x: 0, y: 0, scale: 2, expectedRevision: 0,
    });
    expect(created).toMatchObject({ screenId: 'screen' });
  });

  it('refuses created or duplicated HTML with duplicate element handles', async () => {
    const fixture = designFixture();
    const canvas = createDesignCanvas({
      ...fixture.dependencies,
      html: { elements: () => [
        { handle: 'same', start: 0, openEnd: 1 },
        { handle: 'same', start: 1, openEnd: 2 },
      ] },
    });
    const call = (id: string, input: Record<string, unknown>) => fixture.call(id, input, canvas);
    await expect(call('design.screen.create', { html: '<p>x</p>', x: 0, y: 0, expectedRevision: 0 }))
      .rejects.toThrow('duplicate element handles');
    await expect(call('design.screen.duplicate', { screenId: 'start', expectedRevision: 0 }))
      .rejects.toThrow('duplicate element handles');
  });

  it('duplicates a screen under a new ID, keeps handles and optionally re-targets copied self-hotspots', async () => {
    const { call, store, seed } = designFixture();
    await call('design.flow.link', {
      screenId: 'start', handle: 'title', hotspotId: 'self', action: 'navigate', targetId: 'start', expectedRevision: 0,
    });
    const first = await call('design.screen.duplicate', { screenId: 'start', expectedRevision: 1 });
    expect(first).toMatchObject({ revision: 2, screenId: 'start-copy' });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.find(row => row.id === 'start-copy')).toMatchObject({ html: seed.screens[0]!.html, x: 1700, y: 0 });
    expect(board?.hotspots.find(row => row.id === 'self-copy')).toMatchObject({
      screenId: 'start-copy', handle: 'title', targetId: 'start',
    });
    const second = await call('design.screen.duplicate', {
      screenId: 'start', retargetHotspots: true, expectedRevision: 2,
    });
    expect(second).toMatchObject({ revision: 3, screenId: 'start-copy-2' });
    const saved = await store.read({ boardId: 'demo' });
    expect(saved?.hotspots.find(row => row.id === 'self-copy-2')).toMatchObject({
      screenId: 'start-copy-2', targetId: 'start-copy-2',
    });
  });

  it('duplicates a screen without hotspots and accepts title and frame overrides', async () => {
    const { call, store } = designFixture();
    const copy = await call('design.screen.duplicate', {
      screenId: 'detail', title: 'Detail copy', scale: 1.5, width: 400, height: 300, expectedRevision: 0,
    });
    expect(copy).toMatchObject({ revision: 1, screenId: 'detail-copy' });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.find(row => row.id === 'detail-copy')).toMatchObject({
      title: 'Detail copy', scale: 1.5, width: 400, height: 300,
    });
    expect(board?.hotspots).toEqual([]);
  });

  it('keeps the source scale when duplicating an arranged screen', async () => {
    const { call, store } = designFixture();
    await call('design.board.arrange', { items: [{ id: 'start', x: 0, y: 0, scale: 1.25 }], expectedRevision: 0 });
    const copy = await call('design.screen.duplicate', { screenId: 'start', expectedRevision: 1 });
    expect(copy).toMatchObject({ revision: 2, screenId: 'start-copy' });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.find(row => row.id === 'start-copy')).toMatchObject({ scale: 1.25, x: 1700 });
  });

  it('spaces variations using scaled source and sibling bounds', async () => {
    const { call, store } = designFixture();
    await call('design.board.arrange', { items: [
      { id: 'start', x: 0, y: 0, scale: 2 },
      { id: 'detail', x: 1650, y: 0, scale: 1.5 },
    ], expectedRevision: 0 });
    await call('design.screen.explore', { screenId: 'start', count: 2, expectedRevision: 1 });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.slice(2).map(row => row.x)).toEqual([2900, 4550]);
  });

  it('checks the scaled override against the available gap and respects explicit coordinates', async () => {
    const { call, store } = designFixture();
    await call('design.board.arrange', { items: [{ id: 'detail', x: 1800, y: 0 }], expectedRevision: 0 });
    const input = { screenId: 'start', width: 500, scale: 2 };
    await call('design.screen.duplicate', { ...input, expectedRevision: 1 });
    await call('design.screen.duplicate', { ...input, x: 10, y: -20, expectedRevision: 2 });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.slice(2)).toMatchObject([{ x: 2650, y: 0 }, { x: 10, y: -20 }]);
    await call('design.screen.duplicate', { ...input, scale: 1, expectedRevision: 3 });
    expect((await store.read({ boardId: 'demo' }))?.screens[4]?.x).toBe(1060);
  });

  it('reserves item and drawing IDs for creation, duplication and exploration', async () => {
    const { call, store, seed, dependencies } = designFixture();
    await store.commit({
      boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: {
        ...seed, revision: 1,
        items: [{ id: 'hero', kind: 'note', x: 0, y: 0, width: 20, height: 20 }],
        drawing: ['hero-2', 'start-copy', 'start-v1'].map(id => ({ id, type: 'line', x: 0, y: 0, version: 1 })),
      },
    });
    expect(await call('design.screen.create', {
      title: 'Hero', html: '<p>Hero</p>', x: 0, y: 900, expectedRevision: 1,
    })).toMatchObject({ screenId: 'hero-3' });
    expect(await call('design.screen.duplicate', { screenId: 'start', expectedRevision: 2 }))
      .toMatchObject({ screenId: 'start-copy-2' });
    expect(await call('design.screen.explore', { screenId: 'start', count: 1, expectedRevision: 3 }))
      .toMatchObject({ screenIds: ['start-v1-2'] });
  });

  it('keeps component links on copies and variations with independent overrides', async () => {
    const { call, store } = designFixture();
    await call('design.component.create', {
      componentId: 'heading', screenId: 'start', handle: 'title', text: 'Shared', expectedRevision: 0,
    });
    await call('design.screen.duplicate', { screenId: 'start', expectedRevision: 1 });
    await call('design.screen.patchElement', { screenId: 'start-copy', handle: 'title', text: 'Custom', expectedRevision: 2 });
    await call('design.screen.explore', { screenId: 'start-copy', count: 1, expectedRevision: 3 });
    await call('design.component.update', { componentId: 'heading', text: 'Updated', expectedRevision: 4 });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.instances).toEqual([
      { screenId: 'start', componentId: 'heading', handle: 'title' },
      { screenId: 'start-copy', componentId: 'heading', handle: 'title', override: 'Custom' },
      { screenId: 'start-copy-v1', componentId: 'heading', handle: 'title', override: 'Custom' },
    ]);
    expect(board?.screens[0]?.html).toContain('>Updated</h1>');
    expect(board?.screens[2]?.html).toContain('>Custom</h1>');
    expect(board?.screens[3]?.html).toContain('>Custom</h1>');
  });

  it('explores a screen into up to six side-by-side variations in one checkpoint', async () => {
    const { call, store } = designFixture();
    const explored = await call('design.screen.explore', { screenId: 'start', count: 3, expectedRevision: 0 });
    expect(explored).toMatchObject({ revision: 1, screenIds: ['start-v1', 'start-v2', 'start-v3'] });
    const board = await store.read({ boardId: 'demo' });
    const copies = board?.screens.filter(row => row.id.startsWith('start-v')) ?? [];
    expect(copies.map(row => row.x)).toEqual([1700, 2550, 3400]);
    expect(copies.every(row => row.html === board?.screens[0]?.html)).toBe(true);
    expect(await store.checkpoints({ boardId: 'demo' })).toHaveLength(1);
    await expect(call('design.screen.explore', { screenId: 'start', count: 7, expectedRevision: 1 })).rejects.toThrow();
    await expect(call('design.screen.explore', { screenId: 'missing', count: 1, expectedRevision: 1 })).rejects.toThrow();
  });

  it('removes a screen and its owned references only after a bound confirmation', async () => {
    const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(() => 'confirm');
    const { remove, store, seed, dependencies, canvas } = approvalFixture({ delegate: { onConfirm }, expectedRevision: 1 });
    expect(canvas.registrations.find(({ descriptor }) => descriptor.id === 'design.screen.remove')?.descriptor.requiresConfirmation).toBe(true);
    const previous: CanvasSnapshot = {
      ...seed, revision: 1,
      hotspots: [
        { id: 'from-start', screenId: 'start', handle: 'title', action: 'navigate', targetId: 'detail' },
        { id: 'to-start', screenId: 'detail', handle: 'title', action: 'navigate', targetId: 'start' },
        { id: 'unrelated', screenId: 'detail', handle: 'title', action: 'back' },
      ],
      instances: [{ screenId: 'start', handle: 'title', componentId: 'heading' }],
      components: [{ id: 'heading', text: 'Heading' }],
    };
    await store.commit({
      boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0, next: previous,
    });
    const result = await remove();
    expect(result).toMatchObject({ status: 'completed', output: { revision: 2 } });
    const request = onConfirm.mock.calls[0]![0];
    expect(request.input).toEqual({ boardId: 'demo', screenId: 'start', expectedRevision: 1 });
    expect(Object.isFrozen(request.input)).toBe(true);
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.map(row => row.id)).toEqual(['detail']);
    expect(board?.hotspots.map(row => row.id)).toEqual(['unrelated']);
    expect(board?.instances).toEqual([]);
    expect(board?.startScreenId).toBe('detail');
  });

  it('refuses a direct removal handler call without a bound approval', async () => {
    const { canvas, dependencies } = approvalFixture({ delegate: {} });
    const registration = canvas.registrations.find(({ descriptor }) => descriptor.id === 'design.screen.remove')!;
    await expect(registration.handler({
      principal: dependencies.principal, run: { id: 'turn' }, executionId: 'execution',
      signal: new AbortController().signal, input: { boardId: 'demo', screenId: 'start', expectedRevision: 0 },
    })).rejects.toThrow('does not match this approval principal');
  });

  it('keeps the start screen and other instances when a different screen is removed', async () => {
    const { remove, store, seed, dependencies } = approvalFixture({
      delegate: { onConfirm: () => 'confirm' }, expectedRevision: 1, screenId: 'detail',
    });
    const previous: CanvasSnapshot = {
      ...seed, revision: 1,
      instances: [{ screenId: 'start', handle: 'title', componentId: 'heading' }],
      components: [{ id: 'heading', text: 'Heading' }],
    };
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0, next: previous });
    await remove();
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens.map(row => row.id)).toEqual(['start']);
    expect(board?.startScreenId).toBe('start');
    expect(board?.instances).toHaveLength(1);
  });

  it('clears the start reference when the last screen is removed', async () => {
    const { remove, store, seed, dependencies } = approvalFixture({
      delegate: { onConfirm: () => 'confirm' }, expectedRevision: 1, screenId: 'detail',
    });
    const solo: CanvasSnapshot = {
      ...seed, revision: 1, screens: [seed.screens[1]!], startScreenId: 'detail',
      hotspots: [], instances: [{ screenId: 'detail', handle: 'title', componentId: 'heading' }],
      components: [{ id: 'heading', text: 'Heading' }],
    };
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0, next: solo });
    expect(await remove()).toMatchObject({ status: 'completed', output: { revision: 2 } });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens).toEqual([]);
    expect(board?.startScreenId).toBeUndefined();
    expect(board?.instances).toEqual([]);
  });

  it('keeps the screen when removal is denied, cancelled or its approval expires', async () => {
    const denied = await approvalFixture({ delegate: { onConfirm: () => 'deny' } }).remove();
    expect(denied.status).toBe('confirmation-denied');
    const controller = new AbortController();
    const cancelled = await approvalFixture({
      delegate: { onConfirm: () => { queueMicrotask(() => controller.abort()); } },
    }).remove(controller.signal);
    expect(cancelled.status).toBe('cancelled');
    let now = 0;
    const expired = await approvalFixture({
      delegate: { onConfirm: () => { now = 30; return 'confirm'; } }, now: () => now,
    }).remove();
    expect(expired.status).toBe('failed');
  });
});

it('inherits omitted placement dimensions and preserves explicit invalid values for validation', () => {
  const fallback = { id: 'source', x: 0, y: 0, width: 500, height: 300, scale: 2 };
  expect(placementDimensions({ width: 700, scale: undefined }, fallback)).toStrictEqual({
    scale: 2, width: 700, height: 300,
  });
  expect(placementDimensions({ scale: null, height: 0 })).toStrictEqual({ scale: null, height: 0 });
  expect(placementDimensions({})).toStrictEqual({});
});
