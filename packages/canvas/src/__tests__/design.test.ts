import { Validator } from '@cfworker/json-schema';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, designCommandSchemas, stepFlow, type CanvasSnapshot, type DesignCommandInput } from '../index.js';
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
