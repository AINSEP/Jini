import { Validator } from '@cfworker/json-schema';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { assignElementHandles, createSourceAnalysis } from '../adapters/parse5/index.js';
import { describe, expect, it, vi } from 'vitest';
import { createCanvasHtmlPort, createDesignCanvas, designCommandSchemas, stepFlow, type CanvasSnapshot, type DesignCommandInput } from '../index.js';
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

  it('adds stable handles and moves a safe element without undoing component ownership or revision checks', async () => {
    const { seed, store, dependencies, call } = designFixture();
    const html = assignElementHandles({ html: '<section data-agent-element="element-1"><p>A</p><img src=x/></section><!-- keep -->' });
    expect(html).toBe('<section data-agent-element="element-1"><p data-agent-element="element-2">A</p><img src=x/ data-agent-element="element-3"></section><!-- keep -->');
    expect(assignElementHandles({ html })).toBe(html);
    const board = { ...seed, revision: 1, screens: [{ ...seed.screens[0]!, html }],
      components: [{ id: 'card', text: 'A' }],
      instances: [{ componentId: 'card', screenId: 'start', handle: 'element-1' }],
    };
    const put = (next: CanvasSnapshot, expectedRevision: number) =>
      store.commit({ boardId: seed.id, principal: dependencies.principal, run: { id: 'seed' }, expectedRevision, next });
    await put(board, 0);
    const canvas = createDesignCanvas({ ...dependencies,
      html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }) });
    const move = (expectedRevision: number, handle = 'element-2', targetHandle = 'element-1', position = 'before') =>
      call('design.screen.moveElement', { screenId: 'start', handle, targetHandle, position, expectedRevision }, canvas);
    await expect(move(1)).rejects.toMatchObject({ code: 'canvas.component.owned' });
    await put({ ...board, revision: 2, instances: [] }, 1);
    await expect(move(1)).rejects.toMatchObject({ code: 'canvas.revision.stale' });
    await expect(move(2, 'element-1', 'element-2', 'inside')).rejects.toMatchObject({ code: 'canvas.handle.unsafe' });
    await expect(move(2)).resolves.toEqual({ revision: 3 });
    await expect(move(3, 'element-3', 'element-1', 'after')).resolves.toEqual({ revision: 4 });
    await expect(move(4, 'element-2', 'element-1', 'inside')).resolves.toEqual({ revision: 5 });
    expect((await store.read({ boardId: seed.id }))?.screens[0]?.html).toBe(
      '<section data-agent-element="element-1"><p data-agent-element="element-2">A</p></section><img src=x/ data-agent-element="element-3"><!-- keep -->');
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

describe('flow link options', () => {
  const boardId = 'demo';
  const address = { boardId, screenId: 'start', handle: 'title', hotspotId: 'open' };
  const legacy = { ...address, expectedRevision: 0, action: 'overlay', targetId: 'detail' } as const;
  const slide = { kind: 'slide', durationMs: 2000, easing: 'ease-out', direction: 'left' } as const;
  const stored = { id: 'open', screenId: 'start', handle: 'title', action: 'overlay', targetId: 'detail' };
  const timed = { ...legacy, expectedRevision: 1, trigger: 'after-delay', delayMs: 100, transition: slide } as const satisfies DesignCommandInput<'design.flow.link'>;

  function setup(allowed = true) {
    const fixture = designFixture();
    const canvas = createDesignCanvas({ ...fixture.dependencies, policy: { authorize: () => allowed ? 'allow' : 'deny' } });
    const turn = { boardId, principal: fixture.dependencies.principal, run: { id: 'flow' } };
    const registry = createToolRegistry({});
    canvas.register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
    return { ...fixture, canvas, turn, execute: (toolId: string, input: unknown, signal?: AbortSignal, run = turn.run) =>
      executor.execute({ ...turn, run, toolId, input }, signal ? { signal } : {}) };
  }

  it('advertises and enforces conditional link inputs through the normal registration', async () => {
    const { canvas, execute, store, seed, turn } = setup(false);
    const descriptor = canvas.registrations.find(entry => entry.descriptor.id === 'design.flow.link')?.descriptor;
    expect(descriptor).toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state' });
    expect(descriptor?.inputSchema).toBe(designCommandSchemas['design.flow.link']);
    const validator = new Validator(JSON.parse(JSON.stringify(designCommandSchemas['design.flow.link'])));
    for (const input of [legacy, timed, { ...timed, delayMs: 60000 }]) {
      expect(validator.validate(input).valid).toBe(true);
    }
    for (const input of [
      { ...legacy, trigger: 'after-delay' }, { ...legacy, targetId: '' }, { ...legacy, delayMs: 100 },
      { ...legacy, action: 'back' }, { ...legacy, unexpected: true }, { ...legacy, expectedRevision: -1 },
      { ...timed, delayMs: 60001 }, { ...timed, transition: { ...slide, kind: 'dissolve' } },
      { ...timed, transition: { ...slide, extra: true } },
    ]) {
      expect(validator.validate(input).valid, JSON.stringify(input)).toBe(false);
    }
    expect(await execute('design.flow.link', legacy)).toMatchObject({ status: 'denied' });
    await canvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.read({ boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId })).toEqual([]);
  });

  it('fences flow writes before lookup and preserves the snapshot on abort or store conflict', async () => {
    const { canvas, execute, store, seed, turn, dependencies } = setup();
    const elements = vi.spyOn(dependencies.html, 'elements');
    const commit = vi.spyOn(store, 'commit').mockResolvedValueOnce(false);
    expect(await execute('design.flow.link', timed)).toMatchObject({
      status: 'failed', errorKind: 'validation', error: expect.stringContaining('Details: canvas.revision.stale'),
    });
    const controller = new AbortController();
    vi.spyOn(store, 'read').mockImplementationOnce(async () => {
      controller.abort();
      return seed;
    });
    expect(await execute('design.flow.link', legacy, controller.signal)).toMatchObject({ status: 'cancelled' });
    expect(elements).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(await execute('design.flow.link', { ...timed, expectedRevision: 0 })).toMatchObject({
      status: 'failed', errorKind: 'validation', error: expect.stringContaining('Details: canvas.commit.conflict'),
    });
    expect(commit).toHaveBeenCalledOnce();
    await canvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.read({ boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId })).toEqual([]);
  });

  it('reads legacy clicks verbatim and replaces an ID in one revision with a restorable diff', async () => {
    const { execute, canvas, turn, store } = setup();
    const commit = vi.spyOn(store, 'commit');
    expect(await execute('design.flow.link', legacy)).toMatchObject({ status: 'completed', output: { revision: 1 } });
    await canvas.finishTurn({ ...turn, status: 'completed' });
    const initial = await execute('design.flow.read', { boardId });
    expect(initial.status).toBe('completed');
    expect(initial.output).toEqual({ revision: 1, startScreenId: 'start', hotspots: [stored] });
    expect(commit).toHaveBeenCalledTimes(1);
    const run = { id: 'flow-replacement' };
    expect(await execute('design.flow.link', timed, undefined, run)).toMatchObject({ status: 'completed', output: { revision: 2 } });
    await canvas.finishTurn({ ...turn, run, status: 'completed' });
    expect(commit).toHaveBeenCalledTimes(2);
    const expected = { ...stored, trigger: 'after-delay', delayMs: 100, transition: slide };
    const board = (await store.read({ boardId }))!;
    const state = { screenId: 'start', history: ['detail'] };
    const opened = stepFlow({ board, state, hotspotId: 'open' });
    expect(opened).toEqual({ ...state, overlayId: 'detail' });
    const back = { id: 'back', screenId: 'detail', handle: 'close', action: 'back' } as const;
    expect(stepFlow({ board: { ...board, hotspots: [...board.hotspots, back] }, state: opened, hotspotId: 'back' })).toEqual(state);
    expect(stepFlow({ board: { ...board, screens: board.screens.slice(0, 1) }, state, hotspotId: 'open' })).toBe(state);
    const read = await execute('design.flow.read', { boardId });
    expect(read.status).toBe('completed');
    expect(read.output).toEqual({ revision: 2, startScreenId: 'start', hotspots: [expected] });
    const history = await store.checkpoints({ boardId });
    expect(history.map(row => [row.before.revision, row.after.revision])).toEqual([[0, 1], [1, 2]]);
    const checkpointId = history[1]!.id;
    expect(await execute('design.checkpoint.diff', { boardId, checkpointId }))
      .toMatchObject({ status: 'completed', output: [{ kind: 'hotspot', id: 'open', change: 'updated' }] });
    expect(await execute('design.checkpoint.restore', { boardId, checkpointId, expectedRevision: 2 }))
      .toMatchObject({ status: 'completed', output: { revision: 3 } });
    expect((await store.read({ boardId }))?.hotspots).toEqual([stored]);
  });

  it.each([
    [{ trigger: 'after-delay' }, 'delayMs must be a finite number. Details: canvas.input.field'],
    [{ delayMs: 100 }, 'delayMs must be omitted unless trigger is after-delay. Details: canvas.input.field'],
    [{ trigger: 'after-delay', delayMs: 99 }, 'delayMs must be a safe integer from 100 to 60000. Details: canvas.input.field'],
    [{ trigger: 'after-delay', delayMs: 60001 }, 'delayMs must be a safe integer from 100 to 60000. Details: canvas.input.field'],
    [{ trigger: false }, 'trigger must be text of up to 16000 characters. Details: canvas.input.field'],
    [{ transition: { ...slide, kind: 'dissolve' } }, 'dissolve requires direction to be omitted. Details: canvas.flow.transition'],
    [{ transition: { kind: 'push', durationMs: 1, easing: 'linear' } }, 'push requires direction. Details: canvas.flow.transition'],
    [{ transition: { kind: 'instant', durationMs: 1 } }, 'transition.durationMs must be a declared field. Details: canvas.input.field'],
    [{ transition: { ...slide, durationMs: 2001 } }, 'transition.durationMs must be a safe integer from 1 to 2000. Details: canvas.input.field'],
    [{ action: 'back' }, 'back requires targetId to be omitted. Details: canvas.flow.target'],
    [{ targetId: undefined }, 'overlay requires targetId. Details: canvas.flow.target'],
    [{ transition: { ...slide, unknown: true } }, 'transition.unknown must be a declared field. Details: canvas.input.field'],
  ])('rejects %j without changing the board or checkpoint count', async (input, message) => {
    const { execute, canvas, turn, store, seed } = setup();
    expect(await execute('design.flow.link', { ...legacy, ...input })).toMatchObject({
      status: 'failed', errorKind: 'validation', error: expect.stringMatching(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')),
    });
    await canvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.read({ boardId })).toEqual(seed);
    expect(await store.checkpoints({ boardId })).toEqual([]);
  });

  it.each(['click', 'hover', 'after-delay'] as const)('rejects a repeated %s trigger but permits replacing its own ID', async trigger => {
    const { execute, canvas, turn, store } = setup();
    // A saved link from before the trigger field existed still reserves its click.
    const first = trigger === 'click' ? legacy : { ...legacy, trigger, ...(trigger === 'after-delay' ? { delayMs: 60000 } : {}) };
    const input = { ...first, trigger };
    expect(await execute('design.flow.link', first)).toMatchObject({ status: 'completed', output: { revision: 1 } });
    await canvas.finishTurn({ ...turn, status: 'completed' });
    const before = await store.read({ boardId });
    const run = { id: 'flow-conflict' };
    expect(await execute('design.flow.link', { ...input, expectedRevision: 1, hotspotId: 'duplicate' }, undefined, run)).toMatchObject({
      status: 'failed', errorKind: 'validation', error: 'Screen start already uses this trigger. Details: canvas.flow.trigger',
    });
    await canvas.finishTurn({ ...turn, run, status: 'failed' });
    expect(await store.read({ boardId })).toEqual(before);
    expect(await store.checkpoints({ boardId })).toHaveLength(1);
    expect(await execute('design.flow.link', { ...input, expectedRevision: 1 }, undefined, { id: 'flow-replace' })).toMatchObject({
      status: 'completed', output: { revision: 2 },
    });
  });

  it('limits timers per screen and click or hover per handle', async () => {
    const { execute, store, seed, turn, dependencies } = setup();
    const opening = '<button data-agent-element="second">';
    const first = seed.screens[0]!;
    const screens = [{ ...first, html: first.html + opening + 'Open</button>' }, seed.screens[1]!];
    const title = dependencies.html.elements({ html: first.html })[0]!;
    const secondContent = first.html.length + opening.length;
    vi.spyOn(dependencies.html, 'elements').mockReturnValue([
      title,
      { handle: 'second', start: first.html.length, openEnd: secondContent, text: { start: secondContent, end: secondContent + 'Open'.length } },
    ]);
    await store.commit({ ...turn, expectedRevision: 0, next: { ...seed, screens, revision: 1 } });
    expect(await execute('design.flow.link', timed)).toMatchObject({ status: 'completed', output: { revision: 2 } });
    const other = { ...timed, handle: 'second', hotspotId: 'other', expectedRevision: 2 };
    expect(await execute('design.flow.link', other)).toMatchObject({
      status: 'failed', error: 'Screen start already uses this trigger. Details: canvas.flow.trigger',
    });
    for (const [offset, handle] of ['title', 'second'].entries()) {
      expect(await execute('design.flow.link', {
        ...legacy, trigger: 'hover', handle, hotspotId: handle, expectedRevision: 2 + offset,
      })).toMatchObject({ status: 'completed', output: { revision: 3 + offset } });
    }
  });
});

const svgTool = 'design.export.svg';
const svgInput = { boardId: 'demo', screenId: 'start', expectedRevision: 0 } satisfies DesignCommandInput<typeof svgTool>;
const svgMime = 'image/svg+xml';

function svgFixture() {
  const fixture = designFixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const renderSvg = vi.fn(async (): Promise<{ bytes: Uint8Array; mime: typeof svgMime }> => ({ bytes, mime: svgMime }));
  const dependencies = { ...fixture.dependencies, render: { ...fixture.dependencies.render, renderSvg } };
  const canvas = createDesignCanvas(dependencies);
  const callSvg = (input: Record<string, unknown> = svgInput) => fixture.call(svgTool, input, canvas);
  return { ...fixture, bytes, renderSvg, dependencies, canvas, callSvg };
}

describe('screen snapshot SVG artifacts', () => {
  it('advertises SVG only with the SVG method and output, independently of PNG', () => {
    const { canvas, dependencies } = svgFixture();
    const pngOnly = designFixture().canvas;
    const { output: _output, ...renderOnly } = dependencies;
    const withoutOutput = createDesignCanvas(renderOnly);
    for (const unavailable of [pngOnly, withoutOutput]) {
      expect(unavailable.registrations.map(({ descriptor }) => descriptor.id)).not.toContain(svgTool);
    }
    expect(pngOnly.registrations.map(({ descriptor }) => descriptor.id)).toContain('design.export.png');
    const descriptor = canvas.registrations.find(entry => entry.descriptor.id === svgTool)?.descriptor;
    expect(descriptor).toMatchObject({
      description: expect.stringContaining('screen snapshot SVG'),
      readOnly: false, sideEffects: 'mutates-durable-state',
      inputSchema: {
        additionalProperties: false, required: ['boardId', 'screenId', 'expectedRevision'],
        properties: { screenId: { minLength: 1, maxLength: 300 }, expectedRevision: { minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 } },
      },
    });
  });

  it.each(['render', 'output'] as const)('rejects a host that withdraws its %s port', async port => {
    const { canvas, call, dependencies, renderSvg } = svgFixture();
    // Registrations are created once, while a host can withdraw a dependency before execution.
    Reflect.deleteProperty(dependencies, port);
    await expect(call(svgTool, svgInput, canvas)).rejects.toMatchObject({
      code: 'canvas.port.missing',
      message: `Bind ${port === 'render' ? 'renderSvg' : 'output'} to use screen snapshot SVG export. Details: canvas.port.missing`,
    });
    expect(renderSvg).not.toHaveBeenCalled();
  });

  it('pins both ports to the requested revision and execution principal without changing the board', async () => {
    const { canvas, seed, store, dependencies, bytes, renderSvg } = svgFixture();
    const entry = canvas.registrations.find(({ descriptor }) => descriptor.id === svgTool)!;
    const principal = { id: 'delegated-user', kind: 'user', roles: [] } as const;
    const turn = { boardId: seed.id, principal, run: { id: 'svg-export' } };
    const signal = new AbortController().signal;
    const pinned = { ...seed, revision: 4 };
    vi.spyOn(store, 'read').mockResolvedValue(pinned);
    const commit = vi.spyOn(store, 'commit');
    await expect(entry.handler({
      ...turn, executionId: 'svg-execution', signal, input: { ...svgInput, expectedRevision: 4 },
    })).resolves.toEqual({ ref: 'artifact-1', mime: svgMime, revision: 4 });
    expect(renderSvg).toHaveBeenCalledExactlyOnceWith({ board: pinned, principal, screenId: 'start' }, { signal });
    expect(dependencies.output.put).toHaveBeenCalledExactlyOnceWith({
      bytes, mime: svgMime, principal, boardId: seed.id, revision: 4,
    }, { signal });
    await canvas.finishTurn({ ...turn, status: 'completed' });
    expect(commit).not.toHaveBeenCalled();
    expect(await store.read({ boardId: seed.id })).toBe(pinned);
    expect(await store.checkpoints({ boardId: seed.id })).toEqual([]);
  });

  it.each([
    [{ screenId: undefined }, 'screenId'],
    [{ screenId: 4 }, 'screenId'],
    [{ screenId: 'x'.repeat(301) }, 'screenId'],
    [{ expectedRevision: Number.MAX_SAFE_INTEGER }, 'expectedRevision'],
    [{ scale: 2 }, 'scale'],
    [{ outputPath: '/destination' }, 'outputPath'],
  ])('rejects invalid input %j before rendering', async (patch, field) => {
    const { callSvg, renderSvg, dependencies } = svgFixture();
    await expect(callSvg({ ...svgInput, ...patch })).rejects.toMatchObject({
      code: 'canvas.input.field', message: expect.stringContaining(`${field} must be`),
    });
    expect(renderSvg).not.toHaveBeenCalled();
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong MIME', 'image/png', 1, 'canvas.export.mime', 'Expected image/svg+xml from the renderer.'],
    ['zero bytes', svgMime, 0, 'canvas.export.bytes', 'SVG must contain 1–8388608 bytes.'],
    ['oversize', svgMime, 8_388_609, 'canvas.export.bytes', 'SVG must contain 1–8388608 bytes.'],
  ])('does not publish %s', async (_name, mime, length, code, message) => {
    const { callSvg, renderSvg, dependencies } = svgFixture();
    // Exercise the runtime boundary with a renderer that can violate its declared MIME.
    renderSvg.mockResolvedValueOnce({ mime: mime as typeof svgMime, bytes: new Uint8Array(length) });
    await expect(callSvg()).rejects.toMatchObject({ code, message: `${message} Details: ${code}` });
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('rejects array-like values even when they claim a valid byte length', async () => {
    const { callSvg, renderSvg, dependencies } = svgFixture();
    renderSvg.mockResolvedValueOnce({ mime: svgMime, bytes: { byteLength: 1 } as Uint8Array });
    await expect(callSvg()).rejects.toMatchObject({
      code: 'canvas.export.bytes', message: 'SVG must contain 1–8388608 bytes. Details: canvas.export.bytes',
    });
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it.each([1, 8_388_608])('publishes the inclusive size boundary of %i bytes', async length => {
    const { callSvg, renderSvg, dependencies } = svgFixture();
    const bytes = new Uint8Array(length);
    renderSvg.mockResolvedValueOnce({ mime: svgMime, bytes });
    await expect(callSvg()).resolves.toEqual({ ref: 'artifact-1', mime: svgMime, revision: 0 });
    expect(dependencies.output.put.mock.calls).toHaveLength(1);
  });

  it('honors executor policy before reading the board or invoking either export port', async () => {
    const { dependencies, renderSvg, store } = svgFixture();
    const policy = { authorize: vi.fn(() => 'deny' as const) };
    const deniedCanvas = createDesignCanvas({ ...dependencies, policy });
    const registry = createToolRegistry({});
    deniedCanvas.register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: {} });
    const read = vi.spyOn(store, 'read');
    const turn = { boardId: svgInput.boardId, principal: dependencies.principal, run: { id: 'denied-svg' } };
    expect(await executor.execute({ ...turn, toolId: svgTool, input: svgInput })).toMatchObject({ status: 'denied' });
    expect(policy.authorize).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(renderSvg).not.toHaveBeenCalled();
    expect(dependencies.output.put).not.toHaveBeenCalled();
    await deniedCanvas.finishTurn({ ...turn, status: 'failed' });
    expect(await store.checkpoints({ boardId: turn.boardId })).toEqual([]);
  });

  it.each([
    [{ boardId: 'absent' }, 'canvas.board.missing', 'Board absent was not found.'],
    [{ screenId: 'absent' }, 'canvas.screen.missing', 'Screen absent is absent from this board.'],
    [{ expectedRevision: 1 }, 'canvas.revision.stale', 'Board demo changed. Read its revision again.'],
  ])('rejects an unavailable snapshot %j before rendering', async (patch, code, message) => {
    const { callSvg, renderSvg, dependencies } = svgFixture();
    await expect(callSvg({ ...svgInput, ...patch })).rejects.toMatchObject({
      code, message: expect.stringContaining(`${message} Details: ${code}`),
    });
    expect(renderSvg).not.toHaveBeenCalled();
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it('preserves the cancellation reason when rendering finishes after abort', async () => {
    const { canvas, dependencies, renderSvg, bytes } = svgFixture();
    const controller = new AbortController();
    const reason = new DOMException('Cancelled SVG render', 'AbortError');
    const entry = canvas.registrations.find(({ descriptor }) => descriptor.id === svgTool)!;
    renderSvg.mockImplementationOnce(async () => {
      controller.abort(reason);
      return { bytes, mime: svgMime };
    });
    await expect(entry.handler({
      principal: dependencies.principal, run: { id: 'svg-abort' },
      executionId: 'svg-execution', input: svgInput, signal: controller.signal,
    })).rejects.toBe(reason);
    expect(dependencies.output.put).not.toHaveBeenCalled();
  });

  it.each(['render', 'put'] as const)('withholds the reference when the board changes during %s', async port => {
    const { call, callSvg, renderSvg, dependencies, bytes } = svgFixture();
    async function advanceBoard() {
      await call('design.screen.setViewport', { screenId: 'start', width: 390, expectedRevision: 0 });
    }
    // Advance inside the selected port so the next freshness check observes the newer revision.
    if (port === 'render') renderSvg.mockImplementationOnce(async () => {
      await advanceBoard();
      return { mime: svgMime, bytes };
    });
    else dependencies.output.put.mockImplementationOnce(async () => {
      await advanceBoard();
      return 'stale-artifact';
    });
    await expect(callSvg()).rejects.toMatchObject({
      code: 'canvas.revision.stale', message: expect.stringContaining('Board demo changed. Read its revision again.'),
    });
    expect(dependencies.output.put).toHaveBeenCalledTimes(port === 'render' ? 0 : 1);
  });
});

describe('linked component variants', () => {
  it('selects exact rows, preserves false and empty overrides, and restores both checkpoint identities', async () => {
    const { canvas: scanOnly, store, dependencies } = designFixture();
    const boardId = 'demo';
    const registry = createToolRegistry({});
    let allowed = true;
    const canvas = createDesignCanvas({
      ...dependencies,
      html: createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() }),
      policy: { authorize: () => allowed ? 'allow' : 'deny' },
    });
    canvas.register({ registry });
    const executor = createToolExecutor({ registry }, { delegate: { onConfirm: () => 'confirm' } });
    const owner = { boardId, principal: dependencies.principal };
    const run = (id: string) => ({ ...owner, run: { id } });
    const execute = (turn: string, toolId: string, input: object) =>
      executor.execute({ ...run(turn), toolId, input: { boardId, ...input } });
    const finish = (turn: string) => canvas.finishTurn({ ...run(turn), status: 'completed' });
    const target = { screenId: 'start', handle: 'title' };
    const componentId = 'heading';
    const props = { label: '', badge: false };
    const markup = (kind: string) => `<span data-prop="label">${kind}</span><span data-prop="badge">${kind}</span>`;
    const rendered = (kind: string) => `<h1 data-agent-element="title"><span data-prop="label"></span><span data-prop="badge" hidden>${kind}</span></h1><!-- keep -->`;
    const key = { density: 'compact', tone: 'quiet' };
    const reversed = { tone: 'quiet', density: 'compact' };
    const add = {
      boardId, componentId, key: reversed, html: markup('Variant'), expectedRevision: 1,
    } satisfies DesignCommandInput<'design.component.addVariant'>;
    const select = { boardId, ...target, key, expectedRevision: 2 } satisfies DesignCommandInput<'design.component.setVariant'>;

    const tools = ['design.component.addVariant', 'design.component.removeVariant', 'design.component.setVariant'] as const;
    for (const toolId of tools) {
      expect(scanOnly.registrations.some(row => row.descriptor.id === toolId)).toBe(false);
      expect(canvas.registrations.find(row => row.descriptor.id === toolId)?.descriptor).toMatchObject({
        readOnly: false, sideEffects: 'mutates-durable-state', inputSchema: designCommandSchemas[toolId],
      });
    }

    expect(await execute('create', 'design.component.create', {
      ...target, componentId, html: markup('Base'), text: 'Heading',
      properties: { label: 'text', badge: 'boolean' }, props, expectedRevision: 0,
    })).toMatchObject({ status: 'completed', output: { revision: 1 } });
    await finish('create');

    allowed = false;
    expect(await execute('add', 'design.component.addVariant', add)).toMatchObject({ status: 'denied' });
    allowed = true;
    expect(await execute('add', 'design.component.addVariant', add)).toMatchObject({ status: 'completed', output: { revision: 2 } });
    await finish('add');

    const before = await store.read({ boardId });
    const other = { ...add, key: { density: 'roomy', tone: 'quiet' }, expectedRevision: 2 };
    expect(await execute('choose', 'design.component.addVariant', { ...add, key, expectedRevision: 2 }))
      .toMatchObject({ status: 'failed', error: expect.stringContaining('Details: canvas.component.variant') });
    expect(await execute('choose', 'design.component.addVariant', { ...other, key: { density: 'roomy' } }))
      .toMatchObject({ status: 'failed', error: expect.stringContaining('Choose the same axes') });
    expect(await execute('choose', 'design.component.addVariant', { ...other, html: '<span data-prop="label">Only</span>' }))
      .toMatchObject({ status: 'failed', error: expect.stringContaining('badge" but its HTML has no matching data-prop element. Details: canvas.component.unused-property') });
    expect(await store.read({ boardId })).toEqual(before);

    expect(await execute('choose', 'design.component.setVariant', select)).toMatchObject({ status: 'completed', output: { revision: 3 } });
    expect((await store.read({ boardId }))?.screens[0]?.html).toBe(rendered('Variant'));
    expect(await execute('choose', 'design.component.removeVariant', { componentId, key: reversed, expectedRevision: 3 }))
      .toMatchObject({ status: 'failed', error: expect.stringContaining('Detach or reset title before removing this variant. Details: canvas.component.in-use') });
    await finish('choose');

    expect(await execute('base', 'design.component.setVariant', { ...select, key: null, expectedRevision: 3 }))
      .toMatchObject({ status: 'completed', output: { revision: 4 } });
    await finish('base');
    const base = await store.read({ boardId });
    expect(base?.screens[0]?.html).toBe(rendered('Base'));
    expect(base?.instances).toEqual([{ ...target, componentId, props }]);

    expect(await execute('remove', 'design.component.removeVariant', { componentId, key, expectedRevision: 4 }))
      .toMatchObject({ status: 'completed', output: { revision: 5 } });
    await finish('remove');
    expect((await store.read({ boardId }))?.components[0]).not.toHaveProperty('variants');

    const checkpoints = await store.checkpoints({ boardId });
    expect(checkpoints.map(row => [row.before.revision, row.after.revision])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]]);
    const added = checkpoints[1]!.id;
    const reset = checkpoints[3]!.id;
    expect(await execute('read', 'design.checkpoint.diff', { checkpointId: added }))
      .toMatchObject({ status: 'completed', output: [{ kind: 'component', id: componentId, change: 'updated' }] });
    expect(await execute('read', 'design.checkpoint.diff', { checkpointId: reset }))
      .toMatchObject({ status: 'completed', output: [
        { kind: 'screen', id: target.screenId, change: 'updated' },
        { kind: 'instance', id: JSON.stringify([target.screenId, target.handle]), change: 'updated' },
      ] });

    expect(await execute('restore', 'design.checkpoint.restore', { checkpointId: reset, expectedRevision: 5 }))
      .toMatchObject({ status: 'completed', output: { revision: 6 } });
    await finish('restore');
    expect(await execute('read', 'design.component.list', {})).toMatchObject({ status: 'completed', output: {
      revision: 6,
      components: [{ id: componentId, variants: [{ key, html: markup('Variant') }] }],
      instances: [{ ...target, componentId, props, variant: key }],
    } });
    expect((await store.read({ boardId }))?.screens[0]?.html).toBe(rendered('Variant'));
  });
});

describe('screen exploration', () => {
  const toolId = 'design.screen.explore';
  const input = { boardId: 'demo', expectedRevision: 0, screenId: 'start', screenRevision: 0, count: 6 } satisfies DesignCommandInput<typeof toolId>;

  function fixture(screens: (seed: CanvasSnapshot) => CanvasSnapshot['screens'] = seed => seed.screens,
    candidates = Array.from({ length: 6 }, (_, index) => 'copy-' + (index + 1))) {
    const { seed, dependencies } = designFixture();
    const board = { ...seed, screens: screens(seed) };
    const store = createMemoryCanvasStore({ boards: [board] });
    const commit = vi.spyOn(store, 'commit');
    const turn = { boardId: seed.id, principal: dependencies.principal, run: { id: 'explore' } };
    const ids = candidates.values();
    const newId = vi.fn(() => ids.next().value!);
    const authorize = vi.fn((): 'allow' | 'deny' => 'allow');
    const ports = { ...dependencies, store, policy: { authorize } };
    const canvas = createDesignCanvas(ports, { designCommands: { ids: { newId }, authorize: async () => turn } });
    const registry = createToolRegistry({});
    canvas.register({ registry });
    const executor = createToolExecutor({ registry });
    return { board, store, commit, turn, newId, authorize, canvas, ports, execute: (fields: unknown) =>
      executor.execute({ ...turn, toolId, input: fields }) };
  }

  it('projects six ordered copies from one commit and one turn checkpoint', async () => {
    const { execute, store, commit, canvas, turn, ports, authorize, newId } = fixture();
    expect(createDesignCanvas(ports).registrations.map(row => row.descriptor.id)).not.toContain(toolId);
    expect(canvas.registrations.find(row => row.descriptor.id === toolId)?.descriptor)
      .toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state' });
    authorize.mockReturnValueOnce('deny');
    expect(await execute(input)).toMatchObject({ status: 'denied' });
    expect(newId).not.toHaveBeenCalled();

    const screenIds = ['copy-1', 'copy-2', 'copy-3', 'copy-4', 'copy-5', 'copy-6'];
    expect(await execute(input)).toMatchObject({ status: 'completed', output: { revision: 1, screenIds } });
    const saved = await store.read(turn);
    expect(saved?.screens.slice(2)).toEqual(screenIds.map((id, index) => ({
      ...saved!.screens[0], id, revision: 0, title: 'Screen copy', x: 1682 + index * 832,
    })));
    expect(commit).toHaveBeenCalledTimes(1);
    await canvas.finishTurn({ ...turn, status: 'completed' });
    expect(await store.checkpoints(turn)).toMatchObject([{ before: { revision: 0 }, after: saved }]);
  });

  const crowded = (seed: CanvasSnapshot) => [seed.screens[0]!, ...Array.from({ length: 48 }, (_, index) => ({
    ...seed.screens[1]!, id: 'existing-' + index,
  }))];
  const noRoom = (seed: CanvasSnapshot) => [{ ...seed.screens[0]!, width: 100_000 }];
  it.each([
    { name: 'seven copies', count: 7, message: /count must be .+ Details: canvas.input.field$/u },
    { name: '49 active screens plus two', count: 2, screens: crowded, message: /2 copies would exceed 50 active screens\. Details: canvas.screen.capacity$/u },
    { name: 'collision on copy three', count: 3, ids: ['first', 'second', 'first'], message: /Allocated ID first is already reserved\. Details: canvas.screen.id$/u },
    { name: 'no room beside the source', count: 1, screens: noRoom, message: /No free position remains beside start\. Details: canvas.screen.space$/u },
  ])('leaves the board untouched for $name', async ({ count, screens, ids, message }) => {
    const { execute, board, store, commit, turn, canvas } = fixture(screens, ids);
    expect(await execute({ ...input, count })).toMatchObject({ status: 'failed', error: expect.stringMatching(message) });
    expect(commit).not.toHaveBeenCalled();
    expect(await store.read(turn)).toEqual(board);
    await canvas.finishTurn({ ...turn, status: 'completed' });
    expect(await store.checkpoints(turn)).toEqual([]);
  });
});
