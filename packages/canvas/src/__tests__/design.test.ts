import { describe, expect, it } from 'vitest';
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

  it('accepts a token reference for a layout property and still rejects arbitrary CSS', async () => {
    const { call } = designFixture();
    await expect(call('design.screen.patchElement', { screenId: 'start', handle: 'title', style: { padding: 'var(--space)' }, expectedRevision: 0 }))
      .resolves.toBeDefined();
    await expect(call('design.screen.patchElement', { screenId: 'start', handle: 'title', style: { padding: 'var(--space); color:red' }, expectedRevision: 1 }))
      .rejects.toThrow('Unsupported');
    await expect(call('design.screen.patchElement', { screenId: 'start', handle: 'title', style: { color: 'var(--space)' }, expectedRevision: 1 }))
      .rejects.toThrow('Unsupported');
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

  it('exports a pinned screen as a vector SVG artifact', async () => {
    const { call, dependencies, store } = designFixture();
    const render = async (request: Parameters<NonNullable<import('../index.js').DesignCanvasDependencies['render']>['render']>[0]) => {
      expect(request).toMatchObject({ format: 'svg', fullPage: false, screenId: 'start', principal: { id: 'owner' } });
      expect(request.board.revision).toBe(0);
      return { bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), mime: 'image/svg+xml' as const };
    };
    const canvas = createDesignCanvas({ ...dependencies, render: { render } });
    await expect(call('design.export.svg', { screenId: 'start', expectedRevision: 0 }, canvas)).resolves.toEqual({
      ref: 'artifact-1', revision: 0, mime: 'image/svg+xml',
    });
    expect(await store.read({ boardId: 'demo' })).toMatchObject({ revision: 0 });
  });

  it('names the requested format when the host returns the wrong SVG artifact', async () => {
    const { call, dependencies } = designFixture();
    const canvas = createDesignCanvas({
      ...dependencies,
      render: { render: async () => ({ bytes: Uint8Array.of(1), mime: 'image/png' as const }) },
    });
    await expect(call('design.export.svg', { expectedRevision: 0 }, canvas)).rejects.toThrow('image/svg+xml');
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('registers export commands only when the host supplies render and output', () => {
    const { dependencies } = designFixture();
    const without = createDesignCanvas({ store: dependencies.store, policy: dependencies.policy, html: dependencies.html });
    const ids = without.registrations.map(({ descriptor }) => descriptor.id);
    expect(ids).not.toContain('design.export.svg');
    expect(ids).toContain('design.screen.elements');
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
