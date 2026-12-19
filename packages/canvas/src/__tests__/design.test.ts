import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, stepFlow, type CanvasSnapshot } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';
import { designFixture } from './design-fixture.js';

describe('design commands', () => {
  it('fences competing writes and persists cancelled turn snapshots across composition restart', async () => {
    const { canvas, store, call, dependencies } = designFixture();
    const changes = await Promise.allSettled([
      call('design.screen.setViewport', { screenId: 'start', width: 390, expectedRevision: 0 }),
      call('design.screen.setViewport', { screenId: 'start', width: 400, expectedRevision: 0 }),
    ]);
    expect(changes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await canvas.finishTurn({ boardId: 'demo', run: { id: 'turn' }, principal: dependencies.principal, status: 'cancelled' });
    const restarted = createDesignCanvas(dependencies);
    const history = await call('design.checkpoint.list', {}, restarted);
    expect(history).toMatchObject([{ status: 'cancelled', beforeRevision: 0, afterRevision: 1 }]);
    expect((await store.read({ boardId: 'demo' }))?.revision).toBe(1);
  });

  it('uses stable handles and escapes only the selected leaf without rewriting neighbors', async () => {
    const { call, store } = designFixture();
    await call('design.screen.patchElement', { screenId: 'start', handle: 'title', text: '<b>&', expectedRevision: 0 });
    expect((await store.read({ boardId: 'demo' }))?.screens[0]?.html).toBe('<h1 data-agent-element="title">&lt;b&gt;&amp;</h1><!-- keep -->');
    await expect(call('design.screen.patchElement', { screenId: 'start', handle: 'title', style: { background: 'url(x)' }, expectedRevision: 1 })).rejects.toThrow();
  });

  it('links by stable hotspot and models an overlay independently from history', async () => {
    const { call, store } = designFixture();
    await call('design.flow.link', { screenId: 'start', handle: 'title', hotspotId: 'open', action: 'overlay', targetId: 'detail', expectedRevision: 0 });
    const board = (await store.read({ boardId: 'demo' })) as CanvasSnapshot;
    const state = { screenId: 'start', history: [] };
    const opened = stepFlow({ board, state, hotspotId: 'open' });
    expect(opened).toEqual({ ...state, overlayId: 'detail' });
    expect(stepFlow({ board, state: opened, hotspotId: 'missing' })).toEqual(opened);
  });

  it('keeps explicit overrides after definition updates and materializes on detach', async () => {
    const { call, store } = designFixture();
    await call('design.component.create', { componentId: 'heading', screenId: 'start', handle: 'title', text: 'Reusable', override: 'Custom', expectedRevision: 0 });
    await call('design.component.update', { componentId: 'heading', text: 'Updated', expectedRevision: 1 });
    await call('design.component.detach', { screenId: 'start', handle: 'title', expectedRevision: 2 });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.instances).toEqual([]);
    expect(board?.screens[0]?.html).toContain('>Custom</h1>');
  });

  it('updates an unoverridden instance without changing the overridden sibling', async () => {
    const { seed, call, store, dependencies } = designFixture();
    const detail = { ...seed.screens[1]!, html: seed.screens[0]!.html };
    await store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
      next: { ...seed, revision: 1, screens: [seed.screens[0]!, detail] } });
    await call('design.component.create', { componentId: 'heading', screenId: 'start', handle: 'title', text: 'Reusable', override: 'Custom', expectedRevision: 1 });
    await call('design.component.bind', { componentId: 'heading', screenId: 'detail', handle: 'title', expectedRevision: 2 });
    await call('design.component.update', { componentId: 'heading', text: 'Updated', expectedRevision: 3 });
    const saved = await store.read({ boardId: seed.id });
    expect(saved?.screens[0]?.html).toContain('>Custom</h1>');
    expect(saved?.screens[1]?.html).toContain('>Updated</h1>');
  });

  it('keeps the current flow state for an existing hotspot with a deleted target', () => {
    const { seed } = designFixture();
    const board: CanvasSnapshot = { ...seed, hotspots: [{
      id: 'dangling', screenId: 'start', handle: 'title', action: 'navigate', targetId: 'no-longer-present',
    }] };
    const state = { screenId: 'start', history: ['detail'] };
    expect(stepFlow({ board, state, hotspotId: 'dangling' })).toBe(state);
  });

  it('rejects stale renders before publishing artifact bytes', async () => {
    const { call, dependencies } = designFixture();
    const render = async () => {
      await call('design.screen.setViewport', { screenId: 'start', width: 390, expectedRevision: 0 });
      return { bytes: Uint8Array.of(1), mime: 'image/png' as const };
    };
    const canvas = createDesignCanvas({ ...dependencies, render: { render } });
    await expect(call('design.export.png', { expectedRevision: 0 }, canvas)).rejects.toThrow();
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('exports pinned screen PNG, board PDF and markup without caller destinations', async () => {
    const { call, dependencies } = designFixture();
    const render = async (request: Parameters<NonNullable<import('../index.js').DesignCanvasDependencies['render']>['render']>[0]) => {
      expect(request.board.revision).toBe(0);
      expect(request.principal.id).toBe('owner');
      if (request.format === 'pdf') {
        expect(request.screenId).toBeUndefined();
        return { bytes: Uint8Array.of(2), mime: 'application/pdf' as const };
      }
      expect(request.screenId).toBe('start');
      return {
        bytes: Uint8Array.of(1), mime: 'image/png' as const,
        ...(request.fullPage ? { geometry: { x: 0, y: 0, width: 800, height: 1800, scale: 2, truncated: true } } : {}),
      };
    };
    const canvas = createDesignCanvas({ ...dependencies, render: { render } });
    await expect(call('design.export.png', { screenId: 'start', expectedRevision: 0 }, canvas)).resolves.toEqual({
      ref: 'artifact-1', revision: 0, mime: 'image/png',
    });
    await expect(call('design.export.pdf', { expectedRevision: 0 }, canvas)).resolves.toEqual({
      ref: 'artifact-1', revision: 0, mime: 'application/pdf',
    });
    await expect(call('design.markup.capture', { screenId: 'start', expectedRevision: 0 }, canvas)).resolves.toMatchObject({
      geometry: { x: 0, y: 0, height: 1800, scale: 2, truncated: true },
    });
    await expect(call('design.export.png', { screenId: 'start', expectedRevision: 0, outputPath: '/tmp/direct' }, canvas)).rejects.toThrow();
  });

  it('routes arrangement and drawing through the same fence and keeps stable IDs', async () => {
    const { call, store } = designFixture();
    const items = [{ id: 'start', x: 30, y: 10, scale: 1.25 }];
    await call('design.board.arrange', { expectedRevision: 0, items });
    const drawing = [{ id: 'stroke', type: 'rectangle', x: 0, y: 0, version: 2 }];
    await expect(call('design.board.saveLayout', { expectedRevision: 0, items, drawing })).rejects.toThrow();
    await call('design.board.saveLayout', { expectedRevision: 1, items, drawing });
    await expect(call('design.board.saveLayout', { expectedRevision: 2, items, drawing: [...drawing, ...drawing] })).rejects.toThrow();
    const board = await store.read({ boardId: 'demo' });
    expect(board?.drawing).toEqual(drawing);
    expect(board?.screens[0]).toMatchObject({ id: 'start', x: 30, y: 10, scale: 1.25, viewportWidth: 800 });
  });

  it('validates typed variable values and leaves frame geometry untouched by viewport edits', async () => {
    const { call, store } = designFixture();
    await call('design.token.set', { expectedRevision: 0, name: '--space', type: 'length', value: '12px' });
    await expect(call('design.token.set', { expectedRevision: 1, name: '--space', type: 'length', value: 'url(x)' })).rejects.toThrow();
    await call('design.screen.setViewport', { screenId: 'start', width: 390, expectedRevision: 1 });
    expect((await store.read({ boardId: 'demo' }))?.screens[0]).toMatchObject({ viewportWidth: 390, width: 800, height: 600 });
    expect(await call('design.token.list', {})).toMatchObject({ tokens: [{ name: '--space', type: 'length', value: '12px' }] });
  });

  it('does not expose mutable store state through seed or reads', async () => {
    const seed = designFixture().seed;
    const store = createMemoryCanvasStore({ boards: [seed] });
    const read = await store.read({ boardId: 'demo' });
    (read?.screens as unknown[]).pop();
    expect((await store.read({ boardId: 'demo' }))?.screens).toHaveLength(2);
  });
});

describe('canvas command errors', () => {
  function setup() {
    const fixture = designFixture();
    const registry = createToolRegistry({});
    fixture.canvas.register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: {} });
    const turn = { boardId: fixture.seed.id, principal: fixture.dependencies.principal, run: { id: 'error-test' } };
    return {
      ...fixture,
      turn,
      patch: (input: Record<string, unknown>, signal?: AbortSignal) => executor.execute({
        ...turn, toolId: 'design.screen.patchElement',
        input: { boardId: turn.boardId, screenId: 'start', handle: 'title', expectedRevision: 0, text: 'New', ...input },
      }, signal ? { signal } : {}),
    };
  }

  it.each([
    [{ screenId: 'absent' }, 'The screen is not on the current board. Screen absent is absent from this board. Details: canvas.screen.missing'],
    [{ expectedRevision: 1 }, 'The design board changed. Read its current revision before trying again. Board demo changed. Read its revision again. Details: canvas.revision.stale'],
    [{ boardId: 'absent' }, 'The design board was not found. Board absent was not found. Details: canvas.board.missing'],
    [{ style: { background: '0' } }, 'Unsupported layout property or value. style.background must be a supported layout declaration. Details: canvas.input.field'],
    [{ style: { width: 'url(private-value)' } }, 'Unsupported layout property or value. style.width must be a supported layout declaration. Details: canvas.input.field'],
  ])('reports a specific validation error for %j through the executor', async (input, error) => {
    const { patch, canvas, turn, store, seed } = setup();
    expect(await patch(input)).toMatchObject({ status: 'failed', errorKind: 'validation', error });
    await canvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.read({ boardId: turn.boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId: turn.boardId })).toEqual([]);
  });

  it('preserves the original cancellation when the board read returns after abort', async () => {
    const { canvas, dependencies, store, seed } = designFixture();
    const controller = new AbortController();
    const reason = new DOMException('Board read cancelled', 'AbortError');
    const elements = vi.spyOn(dependencies.html, 'elements');
    vi.spyOn(store, 'read').mockImplementationOnce(async () => {
      controller.abort(reason);
      return undefined;
    });
    const entry = canvas.registrations.find(({ descriptor }) => descriptor.id === 'design.screen.patchElement')!;
    const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'cancelled-read' } };
    await expect(entry.handler({
      ...turn, executionId: 'execution', signal: controller.signal,
      input: { boardId: seed.id, screenId: 'start', handle: 'title', expectedRevision: 0, text: 'New' },
    })).rejects.toBe(reason);
    expect(elements).not.toHaveBeenCalled();
    await canvas.finishTurn({ ...turn, status: 'cancelled' });
    expect(await store.read({ boardId: seed.id })).toEqual(seed);
    expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);
  });

  it('reports a cancelled write through the executor when the signal aborts during lookup', async () => {
    const { canvas, patch, store, seed, turn } = setup();
    const controller = new AbortController();
    vi.spyOn(store, 'read').mockImplementationOnce(async () => {
      controller.abort();
      return seed;
    });

    expect(await patch({}, controller.signal)).toMatchObject({ status: 'cancelled' });
    await canvas.finishTurn({ ...turn, status: 'cancelled' });
    expect(await store.read({ boardId: seed.id })).toEqual(seed);
    expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);
  });

  it('reports a compare-and-swap miss without persisting the patch or a checkpoint', async () => {
    const { patch, canvas, turn, store, seed } = setup();
    const commit = vi.spyOn(store, 'commit').mockResolvedValueOnce(false);
    expect(await patch({})).toMatchObject({
      status: 'failed', errorKind: 'validation',
      error: 'The design revision or turn changed. Read the board again before making a new edit. The board revision or turn changed before the design edit could be saved. Details: canvas.commit.conflict',
    });
    expect(commit).toHaveBeenCalledOnce();
    await canvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.read({ boardId: turn.boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId: turn.boardId })).toEqual([]);
  });

  it('keeps a renderer rejection as a private cause and leaves the output port untouched', async () => {
    const { call, dependencies } = designFixture();
    const cause = new Error('private render diagnostics');
    const render = { render: vi.fn().mockRejectedValue(cause) };
    const canvas = createDesignCanvas({ ...dependencies, render });

    await expect(call('design.export.png', { expectedRevision: 0 }, canvas)).rejects.toMatchObject({
      code: 'canvas.port.failed', message: 'render could not complete design export. Details: canvas.port.failed', cause,
    });
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('passes an adapter AbortError through with its original identity', async () => {
    const { call, dependencies } = designFixture();
    const reason = new DOMException('Render cancelled', 'AbortError');
    const render = { render: vi.fn().mockRejectedValue(reason) };
    const canvas = createDesignCanvas({ ...dependencies, render });

    await expect(call('design.export.png', { expectedRevision: 0 }, canvas)).rejects.toBe(reason);
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('identifies an invalid renderer result without publishing its bytes', async () => {
    const { call, dependencies } = designFixture();
    const render = { render: async () => ({ bytes: Uint8Array.of(1), mime: 'application/pdf' as const }) };
    const canvas = createDesignCanvas({ ...dependencies, render });

    await expect(call('design.export.png', { expectedRevision: 0 }, canvas)).rejects.toMatchObject({
      code: 'canvas.port.invalid', message: 'The host returned no valid artifact in the requested format. render returned invalid artifact MIME or bytes. Details: canvas.port.invalid',
    });
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });
});
